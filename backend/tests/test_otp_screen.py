"""Temporary on-screen codes (OTP_MODE=screen, the default): MongoDB + JWT, no SMS, reset needs name + birth details."""
import jwt
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, otp_screen
from app.seed import seed

PHONE = "01999555001"
RAHIM = {"name": "Rahim Uddin", "age": "34"}  # the seeded demo patient 01711000001 (no birth date on file)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.delenv("OTP_MODE", raising=False)
    monkeypatch.setenv("JWT_SECRET", "test-secret")
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _send(client, purpose, identifier, **extra):
    return client.post("/v1/auth/otp/send", json={"purpose": purpose, "identifier": identifier, **extra})


def _verify(client, purpose, identifier, code):
    return client.post("/v1/auth/otp/verify", json={"purpose": purpose, "identifier": identifier, "code": code})


def _register(client, token, phone=PHONE):
    return client.post("/v1/auth/register", json={
        "password": "secret1", "verificationToken": token,
        "profile": {"role": "patient", "name": "Screen User", "phone": phone}})


def test_signup_code_on_screen_then_jwt(client, sms_outbox):
    r = _send(client, "signup", PHONE)
    body = r.json()
    assert r.status_code == 200 and body["delivery"] == "screen" and len(body["code"]) == 6
    assert sms_outbox == []  # no SMS while paused
    stored = db.get_db().otp_codes.find_one({"_id": f"signup:{PHONE}"})
    assert body["code"] not in str(stored)  # only a hash is kept

    token = _verify(client, "signup", PHONE, body["code"]).json()["verificationToken"]
    claims = jwt.decode(token, "test-secret", algorithms=["HS256"], issuer="shushastho")
    assert claims["sub"] == PHONE and claims["purpose"] == "signup"

    assert _register(client, token, phone="01999555002").json()["error"]["code"] == "otp_token_invalid"
    token = _verify(client, "signup", PHONE, _resend(client, PHONE)).json()["verificationToken"]
    assert _register(client, token).status_code == 201
    assert _register(client, token).json()["error"]["code"] == "otp_token_invalid"  # works once


def _resend(client, phone):
    db.get_db().otp_codes.delete_many({})  # skip the 60 s wait
    return _send(client, "signup", phone).json()["code"]


def test_forged_or_expired_jwt_is_refused(client):
    forged = jwt.encode({"iss": "shushastho", "typ": "phone_verification", "sub": PHONE, "purpose": "signup",
                         "jti": "x", "iat": 1, "exp": 4102444800}, "wrong-secret", algorithm="HS256")
    assert _register(client, forged).json()["error"]["code"] == "otp_token_invalid"
    expired = jwt.encode({"iss": "shushastho", "typ": "phone_verification", "sub": PHONE, "purpose": "signup",
                          "jti": "y", "iat": 1, "exp": 2}, "test-secret", algorithm="HS256")
    assert _register(client, expired).json()["error"]["code"] == "otp_token_invalid"


def test_wrong_codes_and_cooldown(client):
    code = _send(client, "signup", PHONE).json()["code"]
    wrong = "000000" if code != "000000" else "111111"
    r = _verify(client, "signup", PHONE, wrong)
    assert r.json()["error"]["code"] == "otp_wrong" and r.json()["error"]["attemptsLeft"] == 4
    for _ in range(4):
        r = _verify(client, "signup", PHONE, wrong)
    assert r.json()["error"]["code"] == "otp_too_many"
    assert _verify(client, "signup", PHONE, code).json()["error"]["code"] == "otp_expired"
    assert _send(client, "signup", PHONE).status_code == 200  # code was deleted, so no wait
    r = _send(client, "signup", PHONE)
    assert r.status_code == 429 and r.json()["error"]["code"] == "otp_cooldown"


def test_reset_needs_the_account_details(client):
    assert _send(client, "reset", "01711000001").json()["error"]["code"] == "identity_mismatch"
    assert _send(client, "reset", "01711000001", name="Rahim Uddin", age="35").json()["error"]["code"] == "identity_mismatch"
    r = _send(client, "reset", "rahim@example.com", name="  rahim   UDDIN ", age="34")
    assert r.status_code == 200 and r.json()["to"] == "017******01"
    token = _verify(client, "reset", "rahim@example.com", r.json()["code"]).json()["verificationToken"]
    assert client.post("/v1/auth/reset-password", json={"verificationToken": token, "newPassword": "newpass1"}).status_code == 200
    assert client.post("/v1/auth/login", json={"identifier": "01711000001", "password": "newpass1"}).status_code == 200


def test_reset_identity_checks_are_limited(client):
    for _ in range(5):
        assert _send(client, "reset", "01711000001", name="Someone", age="34").json()["error"]["code"] == "identity_mismatch"
    # Locked for an hour, even with the right details.
    assert _send(client, "reset", "01711000001", **RAHIM).json()["error"]["code"] == "identity_locked"


def test_birth_date_on_file_is_checked(client):
    db.get_db().users.update_one({"_id": "01711000001"}, {"$set": {"profile.dob": "15/03/1990"}})
    assert _send(client, "reset", "01711000001", name="Rahim Uddin", dob="16/03/1990").json()["error"]["code"] == "identity_mismatch"
    assert _send(client, "reset", "01711000001", name="Rahim Uddin", dob="15/03/1990").status_code == 200
    assert accounts._age_from_dob("15/03/1990") is not None


def test_signup_token_cannot_reset(client):
    token = _verify(client, "signup", PHONE, _send(client, "signup", PHONE).json()["code"]).json()["verificationToken"]
    r = client.post("/v1/auth/reset-password", json={"verificationToken": token, "newPassword": "newpass1"})
    assert r.json()["error"]["code"] == "otp_token_invalid"
    assert otp_screen.TOKEN_TYPE == "phone_verification"
