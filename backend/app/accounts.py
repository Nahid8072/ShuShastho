"""User accounts: register / login / forgot + reset password / profile (GET, PUT /v1/users/me).

Users live in the MongoDB "users" collection (_id = canonical phone number). Passwords are never stored in
plain text: they are hashed with scrypt and a random salt. Login returns an opaque session token (collection
"sessions") that the app sends as `Authorization: Bearer <token>`.

Sign-up and password reset need a phone number verified by a one-time code (POST /v1/auth/otp/send + /otp/verify,
see otp.py): the verify step returns a single-use verification token that /register and /reset-password require.
While SMS is paused (OTP_MODE=screen, the default) the code is returned to the app and shown on screen, and a reset
first checks the account's name + date of birth / age.
Log in is phone/email + password only (no code).
"""
import hashlib
import hmac
import os
import re
import secrets
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field
from pymongo.errors import DuplicateKeyError

from . import otp, sms
from .catalog import ensure_doctor_for_user
from .db import get_db

Role = Literal["patient", "doctor", "receptionist", "hospitalAdmin"]
Gender = Literal["female", "male", "other", ""]

DEMO_PASSWORD = "demo123"
MIN_PASSWORD = 6

router = APIRouter(prefix="/v1/auth", tags=["accounts"])
users_router = APIRouter(prefix="/v1/users", tags=["users"])
admin_router = APIRouter(prefix="/v1", tags=["admin"])


def _err(status: int, message: str, code: str | None = None):
    error = {"message": message}
    if code:
        error["code"] = code
    return HTTPException(status, detail={"error": error})


# --------------------------------- hashing ---------------------------------

def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt_hex, digest_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=2**14, r=8, p=1, dklen=32)
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


# --------------------------------- models ----------------------------------

class ProfileFields(BaseModel):
    """Everything collected at sign-up. Same shape as `Profile` in src/services/data.ts."""
    name: str
    phone: str
    email: str = ""
    age: str = ""
    dob: str = ""
    gender: Gender = ""
    district: str = ""
    area: str = ""
    # patient: home address, where an ambulance is sent (optional map point from the phone's location)
    address: str = Field(default="", max_length=300)
    addressLat: float | None = Field(default=None, ge=-90, le=90)
    addressLng: float | None = Field(default=None, ge=-180, le=180)
    bloodGroup: str = ""
    allergies: str = ""
    chronic: list[str] = []
    emergencyContact: str = ""
    # doctor
    bmdc: str = ""
    departmentId: str = ""
    hospitalId: str = ""
    degrees: str = ""
    fee: str = ""
    # receptionist / hospital admin
    organization: str = ""
    staffId: str = ""
    designation: str = ""


class ProfileIn(ProfileFields):
    role: Role


class RegisterIn(BaseModel):
    password: str
    profile: ProfileIn


class LoginIn(BaseModel):
    identifier: str
    password: str


class SignupIn(RegisterIn):
    """Self sign-up: the profile's phone must have been verified by SMS (POST /v1/auth/otp/verify)."""
    verificationToken: str


class OtpSendIn(BaseModel):
    purpose: otp.Purpose
    # signup: the new mobile number; reset: the account's phone number or email (the code goes to its phone)
    identifier: str
    # Reset while SMS is paused: who the person says they are, checked against the account.
    name: str = ""
    dob: str = ""
    age: str = ""


class OtpVerifyIn(BaseModel):
    purpose: otp.Purpose
    identifier: str
    code: str


class ResetIn(BaseModel):
    verificationToken: str
    newPassword: str


class ProfilePatch(BaseModel):
    """Editable fields only: role and phone cannot change."""
    name: str | None = None
    email: str | None = None
    age: str | None = None
    dob: str | None = None
    gender: Gender | None = None
    district: str | None = None
    area: str | None = None
    address: str | None = Field(default=None, max_length=300)
    # Sent as null to forget the map point (e.g. the address was retyped by hand).
    addressLat: float | None = Field(default=None, ge=-90, le=90)
    addressLng: float | None = Field(default=None, ge=-180, le=180)
    bloodGroup: str | None = None
    allergies: str | None = None
    chronic: list[str] | None = None
    emergencyContact: str | None = None
    bmdc: str | None = None
    departmentId: str | None = None
    hospitalId: str | None = None
    degrees: str | None = None
    fee: str | None = None
    organization: str | None = None
    staffId: str | None = None
    designation: str | None = None


class ChangePasswordIn(BaseModel):
    currentPassword: str
    newPassword: str


# --------------------------------- helpers ---------------------------------

def normalize_phone(value: str) -> str | None:
    """'01711000001', '1711000001', '+8801711000001' -> '01711000001'."""
    digits = re.sub(r"\D", "", value)
    if digits.startswith("880"):
        digits = digits[3:]
    if not digits.startswith("0"):
        digits = "0" + digits
    return digits if re.fullmatch(r"01\d{9}", digits) else None


def _valid_email(value: str) -> bool:
    return re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]{2,}", value.strip()) is not None


def _find_user(identifier: str) -> dict | None:
    users = get_db().users
    if "@" in identifier:
        return users.find_one({"emailLower": identifier.strip().lower()})
    phone = normalize_phone(identifier)
    return users.find_one({"_id": phone}) if phone else None


def _new_session(phone: str) -> str:
    token = secrets.token_urlsafe(32)
    get_db().sessions.insert_one({"_id": token, "userId": phone, "createdAt": datetime.now(timezone.utc)})
    return token


def _check_password(password: str):
    if len(password) < MIN_PASSWORD:
        raise _err(400, f"Password must be at least {MIN_PASSWORD} characters", "password_short")


def is_approved(user: dict) -> bool:
    """Staff who signed up themselves start "pending" until an admin approves them; everyone else is approved."""
    return user.get("profile", {}).get("approval", "approved") == "approved"


def account_user(authorization: str | None = Header(default=None)) -> dict:
    """Resolve `Authorization: Bearer <token>` to the user document, approved or not. Only for the user's own
    account routes (profile, password): a pending staff member may see and fix their own details, nothing else."""
    if not authorization or not authorization.lower().startswith("bearer "):
        raise _err(401, "Sign in to continue", "unauthorized")
    db = get_db()
    session = db.sessions.find_one({"_id": authorization[7:].strip()})
    user = db.users.find_one({"_id": session["userId"]}) if session else None
    if user is None:
        raise _err(401, "Your session has expired. Please log in again.", "unauthorized")
    if user.get("active") is False:
        raise _err(403, "This account has been deactivated by the hospital admin.", "account_inactive")
    return user


def must_change_password(user: dict) -> bool:
    """A login created by an admin has a one-time temporary password: it must be changed before anything else."""
    return bool(user.get("profile", {}).get("mustChangePassword"))


def current_user(authorization: str | None = Header(default=None)) -> dict:
    """The signed-in, approved user. Staff waiting for approval (or rejected) get 403 account_pending, so they
    never see a hospital's queue, patients or orders before an admin has checked them."""
    user = account_user(authorization)
    if not is_approved(user):
        raise _err(403, "Your account is waiting for approval by an admin.", "account_pending")
    if must_change_password(user):
        raise _err(403, "Please set your own password first.", "password_change_required")
    return user


def optional_user(authorization: str | None) -> dict | None:
    """Like current_user, but None instead of 401 (for routes that also work signed out)."""
    try:
        return current_user(authorization)
    except HTTPException:
        return None


def ensure_indexes():
    # One account per email (many accounts may have no email).
    get_db().users.create_index("emailLower", unique=True, partialFilterExpression={"emailLower": {"$type": "string"}})


# ------------------------------- auth routes -------------------------------

STAFF_SIGNUP_ROLES = ("doctor", "receptionist", "hospitalAdmin")


def _otp_error(error: otp.OtpError) -> HTTPException:
    detail = {"error": {"message": error.message, "code": error.code, **error.extra}}
    headers = {"Retry-After": str(error.extra["retryAfter"])} if "retryAfter" in error.extra else None
    return HTTPException(error.status, detail=detail, headers=headers)


def _otp_phone(purpose: str, identifier: str) -> str:
    """The phone number the code goes to: the new number (sign-up) or the account's own number (reset)."""
    if purpose == "signup":
        phone = normalize_phone(identifier)
        if phone is None:
            raise _err(400, "Enter a valid mobile number", "phone_invalid")
        if get_db().users.find_one({"_id": phone}):
            raise _err(409, "An account with this phone number already exists", "phone_taken")
        return phone
    user = _find_user(identifier)
    if user is None:
        raise _err(404, "No account found with these details", "not_found")
    return user["_id"]


IDENTITY_TRIES_PER_HOUR = 5


def _age_from_dob(dob: str) -> int | None:
    try:
        born = datetime.strptime(dob.strip(), "%d/%m/%Y").date()
    except ValueError:
        return None
    today = datetime.now(timezone.utc).date()
    return today.year - born.year - ((today.month, today.day) < (born.month, born.day))


def _identity_matches(profile: dict, name: str, dob: str, age: str) -> bool:
    """Name as saved (spacing / case ignored), plus the birth date or age when the account has one."""
    norm = lambda text: " ".join(text.split()).casefold()  # noqa: E731
    if not name.strip() or norm(name) != norm(profile.get("name", "")):
        return False
    saved_dob, saved_age = profile.get("dob", "").strip(), str(profile.get("age", "")).strip()
    if saved_dob:
        derived = _age_from_dob(saved_dob)
        return dob.strip() == saved_dob or (age.strip() != "" and derived is not None and age.strip() == str(derived))
    if saved_age:
        return age.strip() == saved_age
    return True  # nothing else on file: the name is all there is to check


def _check_identity(phone: str, body: OtpSendIn):
    """Reset while codes are shown on screen: the person must know the account's details. 5 wrong tries per hour."""
    db = get_db()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    record = db.otp_identity.find_one({"_id": phone}) or {}
    misses = [t for t in record.get("times", []) if (now - t).total_seconds() < 3600]
    if len(misses) >= IDENTITY_TRIES_PER_HOUR:
        raise _err(429, "Too many tries. Please try again in an hour.", "identity_locked")
    user = db.users.find_one({"_id": phone})
    if not _identity_matches(user.get("profile", {}), body.name, body.dob, body.age):
        db.otp_identity.replace_one({"_id": phone}, {"times": [*misses, now]}, upsert=True)
        raise _err(400, "These details do not match the account.", "identity_mismatch")
    db.otp_identity.delete_one({"_id": phone})


@router.post("/otp/send")
def send_otp(body: OtpSendIn):
    """A 6-digit code for sign-up or password reset: by SMS (OTP_MODE=sms), or for now returned to be shown on screen."""
    phone = _otp_phone(body.purpose, body.identifier)
    on_screen = otp.mode() == "screen"
    if on_screen and body.purpose == "reset":
        _check_identity(phone, body)
    try:
        code = otp.issue(body.purpose, phone)
    except otp.OtpError as error:
        raise _otp_error(error)
    if on_screen:
        # TEMPORARY while SMS is paused: the app shows this code to the user.
        return {"sent": True, "to": otp.mask(phone), "expiresIn": otp.CODE_TTL, "resendIn": otp.RESEND_AFTER,
                "delivery": "screen", "code": code}
    try:
        sms.send_sms(phone, f"ShuShastho code: {code}. Valid for {otp.CODE_TTL // 60} minutes. Do not share it with anyone.")
    except sms.SmsError:
        try:
            otp.cancel(body.purpose, phone)
        except otp.OtpError:
            pass
        raise _err(502, "Could not send the SMS. Please try again.", "sms_failed")
    return {"sent": True, "to": otp.mask(phone), "expiresIn": otp.CODE_TTL, "resendIn": otp.RESEND_AFTER, "delivery": "sms"}


@router.post("/otp/verify")
def verify_otp(body: OtpVerifyIn):
    """Check the SMS code; returns a single-use verification token for /register or /reset-password."""
    phone = _otp_phone(body.purpose, body.identifier) if body.purpose == "reset" else normalize_phone(body.identifier)
    if phone is None:
        raise _err(400, "Enter a valid mobile number", "phone_invalid")
    try:
        token = otp.verify(body.purpose, phone, body.code)
    except otp.OtpError as error:
        raise _otp_error(error)
    return {"verificationToken": token, "expiresIn": otp.TOKEN_TTL}


@router.post("/register", status_code=201)
def register(body: SignupIn):
    """Anyone can sign up as a patient or a staff role. Staff accounts see other people's health data, so they
    start "pending": they can log in and see their own profile, but every staff route answers 403 until the super
    admin (or their hospital's admin) approves them. The super admin role cannot sign up (the model rejects it)."""
    phone = normalize_phone(body.profile.phone)
    if phone is None:
        raise _err(400, "Enter a valid mobile number", "phone_invalid")
    try:
        verified = otp.consume(body.verificationToken, "signup")
    except otp.OtpError as error:
        raise _otp_error(error)
    if verified != phone:
        raise _err(400, "Please verify this phone number first.", "otp_token_invalid")
    approval = "approved" if body.profile.role == "patient" else "pending"
    doc = _create_account(body, approval)
    return {"token": _new_session(doc["_id"]), "profile": doc["profile"]}


@admin_router.post("/admin/staff", status_code=201)
def create_staff(body: RegisterIn, authorization: str | None = Header(default=None)):
    """Super admin: create a doctor / front desk / hospital admin account."""
    if current_user(authorization).get("role") != "superAdmin":
        raise _err(403, "Only the super admin can create staff accounts", "forbidden")
    if body.profile.role not in STAFF_SIGNUP_ROLES:
        raise _err(400, "Choose a staff role", "role_invalid")
    return {"profile": _create_account(body, "approved")["profile"]}


def temporary_password() -> str:
    """A one-time password for a login an admin creates: 10 characters, no look-alikes (0/O, 1/l/I)."""
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"
    return "".join(secrets.choice(alphabet) for _ in range(10))


def _create_account(body: RegisterIn, approval: str, extra: dict | None = None) -> dict:
    """Validate and insert a new account. `extra` adds server-set profile fields (e.g. mustChangePassword)."""
    profile = {**body.profile.model_dump(), "approval": approval, **(extra or {})}
    phone = normalize_phone(profile["phone"])
    if phone is None:
        raise _err(400, "Enter a valid mobile number", "phone_invalid")
    if not profile["name"].strip():
        raise _err(400, "Name is required", "name_required")
    email = profile["email"].strip()
    if email and not _valid_email(email):
        raise _err(400, "Enter a valid email address", "email_invalid")
    _check_password(body.password)
    profile.update(phone=phone, name=profile["name"].strip(), email=email)

    users = get_db().users
    if users.find_one({"_id": phone}):
        raise _err(409, "An account with this phone number already exists", "phone_taken")
    if email and users.find_one({"emailLower": email.lower()}):
        raise _err(409, "An account with this email already exists", "email_taken")
    doc = {
        "_id": phone, "emailLower": email.lower() or None, "role": profile["role"],
        "passwordHash": hash_password(body.password), "profile": profile,
        "createdAt": datetime.now(timezone.utc),
    }
    try:
        users.insert_one(doc)
    except DuplicateKeyError:
        raise _err(409, "An account with these details already exists", "phone_taken")
    # A doctor becomes bookable right away (doctors collection + queue), not only a user account.
    ensure_doctor_for_user(doc)
    return doc


@router.post("/login")
def login(body: LoginIn):
    user = _find_user(body.identifier)
    if user is None or not verify_password(body.password, user["passwordHash"]):
        raise _err(401, "Wrong phone number, email or password", "invalid_credentials")
    if user.get("active") is False:
        raise _err(403, "This account has been deactivated by the hospital admin.", "account_inactive")
    return {"token": _new_session(user["_id"]), "profile": user["profile"],
            "mustChangePassword": must_change_password(user)}


@router.post("/reset-password")
def reset_password(body: ResetIn):
    """Set a new password with the token from /otp/verify (purpose "reset")."""
    _check_password(body.newPassword)  # before spending the token, so a short password can be retried
    try:
        phone = otp.consume(body.verificationToken, "reset")
    except otp.OtpError as error:
        raise _otp_error(error)
    db = get_db()
    user = db.users.find_one({"_id": phone})
    if user is None:
        raise _err(404, "No account found with these details", "not_found")
    db.users.update_one({"_id": user["_id"]}, {"$set": {"passwordHash": hash_password(body.newPassword)}})
    db.sessions.delete_many({"userId": user["_id"]})  # log out everywhere
    return {"ok": True}


# ------------------------------- users routes ------------------------------

@users_router.get("/me")
def get_me(authorization: str | None = Header(default=None)):
    return account_user(authorization)["profile"]


@users_router.put("/me")
def update_me(body: ProfilePatch, authorization: str | None = Header(default=None)):
    user = account_user(authorization)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    # The map point may be cleared on purpose (null), unlike the other fields where null means "unchanged".
    for key in ("addressLat", "addressLng"):
        if key in body.model_fields_set:
            changes[key] = getattr(body, key)
    if (changes.get("addressLat") is None) != (changes.get("addressLng") is None) and (
            "addressLat" in changes or "addressLng" in changes):
        raise _err(400, "Send both latitude and longitude, or neither", "address_point_invalid")
    if "address" in changes:
        changes["address"] = changes["address"].strip()
    if "name" in changes and not changes["name"].strip():
        raise _err(400, "Name is required", "name_required")
    email = changes.get("email", user["profile"]["email"]).strip()
    if email and not _valid_email(email):
        raise _err(400, "Enter a valid email address", "email_invalid")
    other = get_db().users.find_one({"emailLower": email.lower(), "_id": {"$ne": user["_id"]}}) if email else None
    if other:
        raise _err(409, "An account with this email already exists", "email_taken")
    profile = {**user["profile"], **changes, "email": email}
    # The workplace decides whose patients a staff member sees, so moving to another hospital
    # needs a fresh approval (the new hospital's admin or the super admin).
    if user["role"] in STAFF_SIGNUP_ROLES and any(
            profile.get(k, "") != user["profile"].get(k, "") for k in ("hospitalId", "organization")):
        profile["approval"] = "pending"
    get_db().users.update_one({"_id": user["_id"]}, {"$set": {"profile": profile, "emailLower": email.lower() or None}})
    ensure_doctor_for_user({**user, "profile": profile})  # keep the doctor's listing in step with the profile
    return profile


@users_router.post("/me/change-password")
def change_password(body: ChangePasswordIn, authorization: str | None = Header(default=None)):
    user = account_user(authorization)
    if not verify_password(body.currentPassword, user["passwordHash"]):
        raise _err(400, "The current password is wrong", "wrong_password")
    _check_password(body.newPassword)
    if body.newPassword == body.currentPassword:
        raise _err(400, "Choose a password different from the current one", "password_same")
    # Setting their own password ends the one-time temporary password.
    get_db().users.update_one({"_id": user["_id"]}, {"$set": {"passwordHash": hash_password(body.newPassword),
                                                             "profile.mustChangePassword": False}})
    return {"ok": True}


# ---------------------------------- seeding --------------------------------

_BASE = {
    "email": "", "age": "", "dob": "", "gender": "", "district": "Dhaka", "area": "Dhanmondi",
    "address": "", "addressLat": None, "addressLng": None, "bloodGroup": "",
    "allergies": "", "chronic": [], "emergencyContact": "", "bmdc": "", "departmentId": "", "hospitalId": "",
    "degrees": "", "fee": "", "organization": "", "staffId": "", "designation": "",
}
HOSPITAL = "Dhaka Medicare Hospital, Dhanmondi"
# Fictional home address of the demo patient (a point in Dhanmondi), so "Home address" works in the ambulance demo.
DEMO_PATIENT_ADDRESS = {"address": "House 12, Road 7, Dhanmondi, Dhaka", "addressLat": 23.7443, "addressLng": 90.3762}

# (superAdmin is seeded only: it cannot be created through /register.)
# Same phone numbers / names as DEMO_ACCOUNTS in src/services/data.ts (password demo123).
DEMO_USERS = [
    {**_BASE, "role": "patient", "name": "Ezaz", "phone": "01711000001", "email": "ezaz@example.com",
     "age": "34", "gender": "male", "bloodGroup": "B+", "emergencyContact": "01811234567",
     **DEMO_PATIENT_ADDRESS},
    {**_BASE, "role": "doctor", "name": "Dr. Karim", "phone": "01711000002", "email": "karim@example.com",
     "age": "41", "gender": "male", "bmdc": "A-48213", "departmentId": "medicine", "hospitalId": "dhaka-medicare",
     "degrees": "MBBS, FCPS (Medicine)", "fee": "800"},
    {**_BASE, "role": "receptionist", "name": "Mokhles", "phone": "01711000003", "age": "29", "gender": "male",
     "organization": HOSPITAL, "hospitalId": "dhaka-medicare", "staffId": "DMH-R-014"},
    {**_BASE, "role": "hospitalAdmin", "name": "Habibur Rahman", "phone": "01711000005", "age": "45", "gender": "male",
     "organization": HOSPITAL, "hospitalId": "dhaka-medicare", "designation": "Hospital Manager"},
    {**_BASE, "role": "superAdmin", "name": "Nusrat Jahan", "phone": "01711000006", "email": "nusrat@example.com",
     "age": "39", "gender": "female", "area": "Gulshan", "organization": "ShuShastho Platform",
     "designation": "Platform Administrator"},
]


def seed_users() -> int:
    """Add the demo accounts that are missing (safe to run on every start). Returns how many were added."""
    ensure_indexes()
    users = get_db().users
    added = 0
    for profile in DEMO_USERS:
        if users.find_one({"_id": profile["phone"]}) is None:
            users.insert_one({
                "_id": profile["phone"], "emailLower": profile["email"].lower() or None, "role": profile["role"],
                "passwordHash": hash_password(DEMO_PASSWORD), "profile": profile,
                "createdAt": datetime.now(timezone.utc),
            })
            added += 1
    # Accounts seeded before home addresses existed: give the demo patient theirs (only if they have none yet).
    users.update_one({"_id": DEMO_USERS[0]["phone"], "profile.address": {"$in": [None, ""]}},
                     {"$set": {f"profile.{k}": v for k, v in DEMO_PATIENT_ADDRESS.items()}})
    return added


def demo_session(role: str) -> dict | None:
    """Role switcher: a real session for the seeded demo account of this role (or None if it is missing)."""
    profile = next((p for p in DEMO_USERS if p["role"] == role), None)
    if profile is None:
        return None
    user = get_db().users.find_one({"_id": profile["phone"]})
    if user is None:
        return None
    return {"token": _new_session(user["_id"]), "profile": user["profile"]}
