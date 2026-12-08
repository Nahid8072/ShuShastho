"""TEMPORARY one-time codes while SMS is paused (OTP_MODE=screen, the default).

Same rules as SMS mode (otp.py), but no Redis and no SMS:
- Codes live in MongoDB ("otp_codes", only an HMAC of the code, 5 minutes, 5 wrong tries); the API returns the code
  so the app can show it on screen. A new code after 60 s, at most 5 per phone per hour ("otp_sends").
- The verification token is a signed JWT (HS256, 10 minutes) bound to the phone and purpose. Its id (jti) is written
  to "otp_used_tokens" when /register or /reset-password spends it, so each token works once.
- Password reset is guarded by an identity check in accounts.py (name + birth date / age), because anyone could
  read an on-screen code.

JWT_SECRET (recommended): a long random string. Without it the key is derived from MONGODB_URI, so every
server instance agrees, but set JWT_SECRET before real users sign up.
"""
import hashlib
import hmac
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone

import jwt
from pymongo.errors import DuplicateKeyError

from .db import get_db
from .otp import CODE_LENGTH, CODE_TTL, MAX_SENDS_PER_HOUR, MAX_TRIES, RESEND_AFTER, TOKEN_TTL, OtpError, Purpose, _hash

ISSUER = "shushastho"
TOKEN_TYPE = "phone_verification"
_indexed = False


def _now() -> datetime:
    """Naive UTC: what MongoDB hands back, so comparisons work."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _secret() -> str:
    secret = os.environ.get("JWT_SECRET")
    if secret:
        return secret
    uri = os.environ.get("MONGODB_URI")
    if not uri:
        raise OtpError(503, "otp_unavailable", "Verification codes are not available right now. Please try later.")
    return hashlib.sha256(f"shushastho-jwt:{uri}".encode()).hexdigest()


def _db():
    """The database, with expiry indexes so old codes and spent token ids clean themselves up."""
    global _indexed
    db = get_db()
    if not _indexed:
        db.otp_codes.create_index("expiresAt", expireAfterSeconds=0)
        db.otp_used_tokens.create_index("expiresAt", expireAfterSeconds=0)
        db.otp_sends.create_index("expiresAt", expireAfterSeconds=0)
        _indexed = True
    return db


def _recent(times: list, now: datetime) -> list:
    return [t for t in times if t > now - timedelta(hours=1)]


def issue(purpose: Purpose, phone: str) -> str:
    db, now = _db(), _now()
    key = f"{purpose}:{phone}"
    current = db.otp_codes.find_one({"_id": key})
    if current and current["createdAt"] > now - timedelta(seconds=RESEND_AFTER):
        wait = max(int((current["createdAt"] + timedelta(seconds=RESEND_AFTER) - now).total_seconds()), 1)
        raise OtpError(429, "otp_cooldown", f"Please wait {wait} seconds before asking for a new code.", retryAfter=wait)
    sends = _recent((db.otp_sends.find_one({"_id": phone}) or {}).get("times", []), now)
    if len(sends) >= MAX_SENDS_PER_HOUR:
        raise OtpError(429, "otp_limit", "Too many codes requested for this number. Please try again in an hour.")
    db.otp_sends.replace_one({"_id": phone}, {"times": [*sends, now], "expiresAt": now + timedelta(hours=1)}, upsert=True)
    code = f"{secrets.randbelow(10 ** CODE_LENGTH):0{CODE_LENGTH}d}"
    db.otp_codes.replace_one({"_id": key}, {
        "hash": _hash(purpose, phone, code), "tries": 0, "createdAt": now, "expiresAt": now + timedelta(seconds=CODE_TTL),
    }, upsert=True)
    return code


def verify(purpose: Purpose, phone: str, code: str) -> str:
    db, now = _db(), _now()
    key = f"{purpose}:{phone}"
    stored = db.otp_codes.find_one({"_id": key})
    if not stored or stored["expiresAt"] <= now:
        db.otp_codes.delete_one({"_id": key})
        raise OtpError(400, "otp_expired", "This code has expired. Please ask for a new one.")
    if not hmac.compare_digest(stored["hash"], _hash(purpose, phone, code.strip())):
        tries = stored.get("tries", 0) + 1
        if tries >= MAX_TRIES:
            db.otp_codes.delete_one({"_id": key})
            raise OtpError(400, "otp_too_many", "Too many wrong tries. Please ask for a new code.")
        db.otp_codes.update_one({"_id": key}, {"$set": {"tries": tries}})
        raise OtpError(400, "otp_wrong", "The code is not correct.", attemptsLeft=MAX_TRIES - tries)
    db.otp_codes.delete_one({"_id": key})
    issued = datetime.now(timezone.utc)
    claims = {
        "iss": ISSUER, "typ": TOKEN_TYPE, "sub": phone, "purpose": purpose, "jti": uuid.uuid4().hex,
        "iat": issued, "exp": issued + timedelta(seconds=TOKEN_TTL),
    }
    return jwt.encode(claims, _secret(), algorithm="HS256")


def consume(token: str, purpose: Purpose) -> str:
    invalid = OtpError(400, "otp_token_invalid", "Your phone verification has expired. Please verify your number again.")
    if not token:
        raise invalid
    try:
        claims = jwt.decode(token, _secret(), algorithms=["HS256"], issuer=ISSUER,
                            options={"require": ["exp", "iat", "sub", "jti"]})
    except jwt.PyJWTError:
        raise invalid
    if claims.get("typ") != TOKEN_TYPE or claims.get("purpose") != purpose:
        raise invalid
    try:
        # Spend it: a second use finds the id already there.
        _db().otp_used_tokens.insert_one({
            "_id": claims["jti"], "expiresAt": datetime.fromtimestamp(claims["exp"], timezone.utc).replace(tzinfo=None),
        })
    except DuplicateKeyError:
        raise invalid
    return claims["sub"]
