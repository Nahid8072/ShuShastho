"""One-time codes for sign-up and password reset.

OTP_MODE picks how codes travel and where they live:
  "screen" (default, TEMPORARY while SMS is paused): codes in MongoDB, returned to the app to show on screen;
           verification tokens are signed JWTs (see otp_screen.py). Password reset also checks name + birth date/age.
  "sms":   the code is texted by BulkSMSBD and kept in Redis (this module). Needs REDIS_URL + BulkSMSBD keys.
The public functions below (issue / cancel / verify / consume) send each call to the active mode.

SMS mode, in detail:

Flow:
  1. send(purpose, phone)          -> a random 6-digit code goes out by SMS; Redis keeps only its hash (5 min).
  2. verify(purpose, phone, code)  -> right code: a single-use verification token (10 min) bound to phone + purpose.
  3. consume(token, purpose)       -> /register or /reset-password spends the token (GETDEL, so it works once).

Limits: 60 s before a new code can be sent, 5 codes per phone per hour, 5 wrong tries per code.
Redis: REDIS_URL (e.g. Upstash `rediss://default:<password>@<host>:6379`). OTP_SECRET (optional, recommended) is
mixed into the code hashes.
"""
import hashlib
import hmac
import json
import os
import secrets
from typing import Literal

import redis

Purpose = Literal["signup", "reset"]

CODE_LENGTH = 6
CODE_TTL = 5 * 60
TOKEN_TTL = 10 * 60
RESEND_AFTER = 60
MAX_SENDS_PER_HOUR = 5
MAX_TRIES = 5

_redis: redis.Redis | None = None


class OtpError(Exception):
    def __init__(self, status: int, code: str, message: str, **extra):
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, extra


def get_redis() -> redis.Redis:
    global _redis
    if _redis is None:
        url = os.environ.get("REDIS_URL")
        if not url:
            raise OtpError(503, "otp_unavailable", "Verification codes are not available right now. Please try later.")
        _redis = redis.Redis.from_url(url, decode_responses=True, socket_timeout=5, socket_connect_timeout=5)
    return _redis


def _hash(purpose: str, phone: str, code: str) -> str:
    secret = os.environ.get("OTP_SECRET", "").encode()
    return hmac.new(secret, f"{purpose}:{phone}:{code}".encode(), hashlib.sha256).hexdigest()


def _key(purpose: str, phone: str) -> str:
    return f"otp:code:{purpose}:{phone}"


def _call(action):
    """Run a Redis command; a Redis outage becomes a clear 503 instead of a crash."""
    try:
        return action(get_redis())
    except redis.RedisError as error:
        raise OtpError(503, "otp_unavailable", "Verification codes are not available right now. Please try later.") from error


def _sms_issue(purpose: Purpose, phone: str) -> str:
    """Create and store a new code (respecting the resend wait and the hourly cap). Returns the code to send."""
    def run(r: redis.Redis) -> str:
        cool = f"otp:cool:{purpose}:{phone}"
        if not r.set(cool, "1", ex=RESEND_AFTER, nx=True):
            wait = max(int(r.ttl(cool)), 1)
            raise OtpError(429, "otp_cooldown", f"Please wait {wait} seconds before asking for a new code.", retryAfter=wait)
        count_key = f"otp:count:{phone}"
        sent = r.incr(count_key)
        if sent == 1:
            r.expire(count_key, 3600)
        if sent > MAX_SENDS_PER_HOUR:
            raise OtpError(429, "otp_limit", "Too many codes requested for this number. Please try again in an hour.")
        code = f"{secrets.randbelow(10 ** CODE_LENGTH):0{CODE_LENGTH}d}"
        key = _key(purpose, phone)
        r.delete(key)
        r.hset(key, mapping={"hash": _hash(purpose, phone, code), "tries": 0})
        r.expire(key, CODE_TTL)
        return code
    return _call(run)


def _sms_cancel(purpose: Purpose, phone: str) -> None:
    """The SMS failed: forget the code and the resend wait so the user can retry at once."""
    def run(r: redis.Redis):
        r.delete(_key(purpose, phone), f"otp:cool:{purpose}:{phone}")
        r.decr(f"otp:count:{phone}")
    _call(run)


def _sms_verify(purpose: Purpose, phone: str, code: str) -> str:
    """Check the code. Returns a single-use verification token; raises OtpError otherwise."""
    def run(r: redis.Redis) -> str:
        key = _key(purpose, phone)
        stored = r.hgetall(key)
        if not stored:
            raise OtpError(400, "otp_expired", "This code has expired. Please ask for a new one.")
        if not hmac.compare_digest(stored["hash"], _hash(purpose, phone, code.strip())):
            tries = r.hincrby(key, "tries", 1)
            if tries >= MAX_TRIES:
                r.delete(key)
                raise OtpError(400, "otp_too_many", "Too many wrong tries. Please ask for a new code.")
            raise OtpError(400, "otp_wrong", "The code is not correct.", attemptsLeft=MAX_TRIES - tries)
        r.delete(key)
        token = secrets.token_urlsafe(32)
        r.set(f"otp:token:{token}", json.dumps({"phone": phone, "purpose": purpose}), ex=TOKEN_TTL)
        return token
    return _call(run)


def _sms_consume(token: str, purpose: Purpose) -> str:
    """Spend a verification token (works once). Returns the verified phone number."""
    raw = _call(lambda r: r.getdel(f"otp:token:{token}")) if token else None
    data = json.loads(raw) if raw else None
    if not data or data.get("purpose") != purpose:
        raise OtpError(400, "otp_token_invalid", "Your phone verification has expired. Please verify your number again.")
    return data["phone"]


def mask(phone: str) -> str:
    """01711000001 -> 017******01 (shown as "code sent to ...")."""
    return phone[:3] + "*" * (len(phone) - 5) + phone[-2:]


# ------------------------------- mode switch -------------------------------

def mode() -> str:
    """"sms" only when asked for; anything else is the temporary on-screen mode."""
    return "sms" if os.environ.get("OTP_MODE", "screen").strip().lower() == "sms" else "screen"


def issue(purpose: Purpose, phone: str) -> str:
    if mode() == "sms":
        return _sms_issue(purpose, phone)
    from . import otp_screen
    return otp_screen.issue(purpose, phone)


def cancel(purpose: Purpose, phone: str) -> None:
    if mode() == "sms":
        _sms_cancel(purpose, phone)


def verify(purpose: Purpose, phone: str, code: str) -> str:
    if mode() == "sms":
        return _sms_verify(purpose, phone, code)
    from . import otp_screen
    return otp_screen.verify(purpose, phone, code)


def consume(token: str, purpose: Purpose) -> str:
    if mode() == "sms":
        return _sms_consume(token, purpose)
    from . import otp_screen
    return otp_screen.consume(token, purpose)
