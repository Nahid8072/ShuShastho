"""Shared test setup: in-memory Redis (SMS mode), a JWT secret (on-screen mode), and an SMS outbox."""
import fakeredis
import pytest

from app import otp, sms


@pytest.fixture(autouse=True)
def sms_outbox(monkeypatch):
    """Every test gets a fresh Redis; texts land in this list as (phone, message) instead of BulkSMSBD."""
    monkeypatch.setattr(otp, "_redis", fakeredis.FakeRedis(decode_responses=True))
    monkeypatch.setenv("JWT_SECRET", "test-secret")  # on-screen mode signs verification tokens
    outbox: list[tuple[str, str]] = []
    monkeypatch.setattr(sms, "send_sms", lambda phone, message: outbox.append((phone, message)))
    return outbox


def last_code(outbox) -> str:
    """The 6-digit code from the newest text."""
    return next(word.rstrip(".") for word in outbox[-1][1].split() if word.rstrip(".").isdigit())


def verified_token(client, outbox, purpose, identifier, **identity) -> str:
    """Run the code flow (send + verify) and return the verification token."""
    r = client.post("/v1/auth/otp/send", json={"purpose": purpose, "identifier": identifier, **identity})
    assert r.status_code == 200, r.text
    # On-screen mode returns the code; SMS mode texts it.
    code = r.json().get("code") or last_code(outbox)
    r = client.post("/v1/auth/otp/verify", json={"purpose": purpose, "identifier": identifier, "code": code})
    assert r.status_code == 200, r.text
    return r.json()["verificationToken"]


def signup(client, profile, password="secret1"):
    """POST /v1/auth/register after verifying the profile's phone. Returns the response."""
    outbox: list = []
    original = sms.send_sms
    sms.send_sms = lambda phone, message: outbox.append((phone, message))
    try:
        token = verified_token(client, outbox, "signup", profile["phone"])
    finally:
        sms.send_sms = original
    return client.post("/v1/auth/register", json={"password": password, "profile": profile, "verificationToken": token})
