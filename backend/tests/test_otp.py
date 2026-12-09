"""SMS one-time codes (OTP_MODE=sms, Redis): sign-up and password reset need a verified phone; log in needs no code."""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, otp, sms
from app.seed import seed
from conftest import last_code, verified_token

PHONE = "01999444001"


@pytest.fixture(autouse=True)
def sms_mode(monkeypatch):
    """These tests cover the (paused) SMS + Redis mode."""
    monkeypatch.setenv("OTP_MODE", "sms")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _send(client, purpose, identifier):
    return client.post("/v1/auth/otp/send", json={"purpose": purpose, "identifier": identifier})


def _verify(client, purpose, identifier, code):
    return client.post("/v1/auth/otp/verify", json={"purpose": purpose, "identifier": identifier, "code": code})


def _register(client, token, phone=PHONE):
    return client.post("/v1/auth/register", json={
        "password": "secret1", "verificationToken": token,
        "profile": {"role": "patient", "name": "New Patient", "phone": phone}})


def test_signup_needs_a_verified_phone(client, sms_outbox):
    assert client.post("/v1/auth/register", json={
        "password": "secret1", "profile": {"role": "patient", "name": "X", "phone": PHONE}}).status_code == 422
    assert _register(client, "made-up-token").json()["error"]["code"] == "otp_token_invalid"

    r = _send(client, "signup", PHONE)
    assert r.status_code == 200 and r.json()["to"] == "019******01"
    assert sms_outbox[-1][0] == PHONE
    code = last_code(sms_outbox)
    assert len(code) == 6
    assert code not in str(otp._redis.hgetall(f"otp:code:signup:{PHONE}"))  # only a hash is stored

    token = _verify(client, "signup", PHONE, code).json()["verificationToken"]
    # A token for another number does not register this one, and a token works only once.
    assert _register(client, token, phone="01999444002").json()["error"]["code"] == "otp_token_invalid"


def test_token_is_single_use_and_bound_to_the_phone(client, sms_outbox):
    otp._redis.flushall()
    token = verified_token(client, sms_outbox, "signup", PHONE)
    assert _register(client, token).status_code == 201
    assert _register(client, token, phone="01999444003").json()["error"]["code"] == "otp_token_invalid"
    # The number now has an account: no new sign-up code for it.
    assert _send(client, "signup", PHONE).json()["error"]["code"] == "phone_taken"


def test_wrong_codes_cooldown_and_hourly_limit(client, sms_outbox):
    _send(client, "signup", PHONE)
    code = last_code(sms_outbox)
    wrong = "000000" if code != "000000" else "111111"
    r = _verify(client, "signup", PHONE, wrong)
    assert r.status_code == 400 and r.json()["error"]["code"] == "otp_wrong" and r.json()["error"]["attemptsLeft"] == 4
    for _ in range(4):
        r = _verify(client, "signup", PHONE, wrong)
    assert r.json()["error"]["code"] == "otp_too_many"
    assert _verify(client, "signup", PHONE, code).json()["error"]["code"] == "otp_expired"  # the code is gone

    r = _send(client, "signup", PHONE)  # within 60 s
    assert r.status_code == 429 and r.json()["error"]["code"] == "otp_cooldown" and r.json()["error"]["retryAfter"] > 0
    for _ in range(4):
        otp._redis.delete(f"otp:cool:signup:{PHONE}")
        assert _send(client, "signup", PHONE).status_code == 200
    otp._redis.delete(f"otp:cool:signup:{PHONE}")
    assert _send(client, "signup", PHONE).json()["error"]["code"] == "otp_limit"


def test_sms_failure_lets_the_user_retry(client, monkeypatch):
    def fail(phone, message):
        raise sms.SmsError("down")
    monkeypatch.setattr(sms, "send_sms", fail)
    r = _send(client, "signup", PHONE)
    assert r.status_code == 502 and r.json()["error"]["code"] == "sms_failed"
    assert not otp._redis.exists(f"otp:cool:signup:{PHONE}")  # no wait before trying again


def test_password_reset_by_email_sends_to_the_account_phone(client, sms_outbox):
    assert _send(client, "reset", "nobody@example.com").json()["error"]["code"] == "not_found"
    token = verified_token(client, sms_outbox, "reset", "rahim@example.com")
    assert sms_outbox[-1][0] == "01711000001"
    # A sign-up token cannot reset a password, and vice versa.
    signup_token = verified_token(client, sms_outbox, "signup", PHONE)
    assert client.post("/v1/auth/reset-password", json={"verificationToken": signup_token, "newPassword": "newpass1"}
                       ).json()["error"]["code"] == "otp_token_invalid"
    assert _register(client, token).json()["error"]["code"] == "otp_token_invalid"



def test_reset_password_and_login_without_code(client, sms_outbox):
    old = client.post("/v1/auth/login", json={"identifier": "01711000001", "password": "demo123"}).json()["token"]
    token = verified_token(client, sms_outbox, "reset", "01711000001")
    assert client.post("/v1/auth/reset-password", json={"verificationToken": token, "newPassword": "123"}
                       ).json()["error"]["code"] == "password_short"
    r = client.post("/v1/auth/reset-password", json={"verificationToken": token, "newPassword": "newpass1"})
    assert r.status_code == 200
    assert client.post("/v1/auth/reset-password", json={"verificationToken": token, "newPassword": "again12"}
                       ).json()["error"]["code"] == "otp_token_invalid"
    # Old sessions are logged out; login is password only (no code).
    assert client.get("/v1/users/me", headers={"Authorization": f"Bearer {old}"}).status_code == 401
    sent = len(sms_outbox)
    assert client.post("/v1/auth/login", json={"identifier": "01711000001", "password": "newpass1"}).status_code == 200
    assert len(sms_outbox) == sent


def test_no_redis_configured_is_a_clear_503(client, monkeypatch):
    monkeypatch.setattr(otp, "_redis", None)
    monkeypatch.delenv("REDIS_URL", raising=False)
    r = _send(client, "signup", PHONE)
    assert r.status_code == 503 and r.json()["error"]["code"] == "otp_unavailable"
