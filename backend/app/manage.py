"""Hospital admin "Manage": their own hospital's doctors (and the doctors' logins), front desk accounts, temporary
passwords, bed holds, ambulance vehicles and ambulance requests.

Rules for every route here:
- Only an approved hospital admin who has set their own password (accounts.current_user + role check).
- The hospital is ALWAYS the admin's own, from the session (their profile's hospital). No route reads a hospital id
  from the body, and every body model forbids unknown fields, so a sent "hospitalId" is refused (422).
- A doctor, account, hold, vehicle or request of another hospital answers 404, as if it did not exist.
- Inputs are checked by the pydantic models below plus the account checks (phone, email, password, duplicates).
- Every create / update / (de)activate / password reset / release / dispatch is written to the audit log
  (audit.change -> agent_actions, with source "rest" or "agent").
- A temporary password is returned once, in the response that made it. It is stored only as a scrypt hash and is
  never logged; the login must change it before it can do anything else (accounts.current_user).
- Nothing is hard-deleted: doctors and accounts are deactivated, vehicles are set "off".
"""
import re
import secrets
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Header
from pydantic import BaseModel, ConfigDict, Field
from pymongo import ReturnDocument

from . import audit, beds
from .accounts import (ProfileIn, RegisterIn, _create_account, _err, _valid_email, current_user, hash_password,
                       normalize_phone, temporary_password)
from .ambulances import ACTIVE, AmbulanceType, VehicleStatus, _release_finished, _request_out, give_back, sync_fleet
from .care import _days_label
from .catalog import SPECIALTY, _initials, ensure_doctor_for_user
from .clinic import _hospital_for
from .db import get_db

router = APIRouter(prefix="/v1/admin/manage", tags=["admin"])

TIME = r"^([01]\d|2[0-3]):[0-5]\d$"
BMDC = re.compile(r"^[A-Za-z]{0,2}-?\d{3,8}$")
PLATE = re.compile(r"^[\w\u0980-\u09FF][\w\u0980-\u09FF .\-/]{2,24}$")
Weekday = Annotated[int, Field(ge=0, le=6)]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _admin(authorization: str | None) -> tuple[dict, str]:
    """The signed-in hospital admin and their hospital id (from their own profile, never from the request)."""
    user = current_user(authorization)
    if user.get("role") != "hospitalAdmin":
        raise _err(403, "Only a hospital admin can manage a hospital.", "forbidden")
    hospital_id = _hospital_for(user.get("profile", {}))
    if hospital_id is None:
        raise _err(409, "Your profile is not linked to a hospital yet.", "not_linked")
    return user, hospital_id


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ActiveIn(Strict):
    active: bool


# =================================== doctors ===================================

class ScheduleFields(Strict):
    weekdays: list[Weekday] | None = Field(default=None, min_length=1, max_length=7)
    startTime: str | None = Field(default=None, pattern=TIME)
    slotsPerDay: int | None = Field(default=None, ge=1, le=40)
    slotMinutes: int | None = Field(default=None, ge=5, le=120)


class DoctorIn(ScheduleFields):
    name: str = Field(min_length=3, max_length=80)
    nameBn: str = Field(default="", max_length=80)
    departmentId: str = Field(min_length=2, max_length=40)
    bmdc: str = Field(default="", max_length=12)
    degrees: str = Field(default="", max_length=120)
    fee: int = Field(ge=0, le=100000)
    room: str = Field(default="", max_length=40)
    weekdays: list[Weekday] = Field(min_length=1, max_length=7)
    startTime: str = Field(pattern=TIME)
    slotsPerDay: int = Field(ge=1, le=40)
    slotMinutes: int = Field(default=15, ge=5, le=120)
    # The doctor's login: phone (the login id) and an optional email.
    phone: str = Field(min_length=10, max_length=16)
    email: str = Field(default="", max_length=120)


class DoctorPatch(ScheduleFields):
    name: str | None = Field(default=None, min_length=3, max_length=80)
    nameBn: str | None = Field(default=None, max_length=80)
    departmentId: str | None = Field(default=None, min_length=2, max_length=40)
    bmdc: str | None = Field(default=None, max_length=12)
    degrees: str | None = Field(default=None, max_length=120)
    fee: int | None = Field(default=None, ge=0, le=100000)
    room: str | None = Field(default=None, max_length=40)


class LoginIn(Strict):
    phone: str = Field(min_length=10, max_length=16)
    email: str = Field(default="", max_length=120)


def slot_times(start: str, count: int, minutes: int) -> list[str]:
    """Visiting times: `count` serials from `start`, one every `minutes`; the last must start before midnight."""
    hour, minute = map(int, start.split(":"))
    first = hour * 60 + minute
    last = first + (count - 1) * minutes
    if last >= 24 * 60:
        raise _err(400, "The last visiting time must be before midnight.", "schedule_too_long")
    return [f"{t // 60:02d}:{t % 60:02d}" for t in range(first, last + 1, minutes)]


def _interval(times: list[str]) -> int:
    if len(times) < 2:
        return 15
    (h1, m1), (h2, m2) = (map(int, t.split(":")) for t in times[:2])
    return max(5, (h2 * 60 + m2) - (h1 * 60 + m1))


def _department(db, department_id: str) -> str:
    if db.departments.find_one({"_id": department_id}) is None and department_id not in SPECIALTY:
        raise _err(400, "Choose a department from the list.", "department_invalid")
    return department_id


def _bmdc(db, value: str, doctor_id: str | None = None) -> str:
    value = value.strip().upper()
    if not value:
        return ""
    if not BMDC.fullmatch(value):
        raise _err(400, "BMDC number looks wrong (e.g. A-12345).", "bmdc_invalid")
    own_login = (db.doctors.find_one({"_id": doctor_id}) or {}).get("userId") if doctor_id else None
    if db.doctors.find_one({"bmdc": value, "_id": {"$ne": doctor_id}}) or db.users.find_one(
            {"role": "doctor", "profile.bmdc": value, "_id": {"$ne": own_login}}):
        raise _err(409, "Another doctor already has this BMDC number.", "bmdc_taken")
    return value


def _own_doctor(db, hospital_id: str, doctor_id: str) -> dict:
    doc = db.doctors.find_one({"_id": doctor_id, "hospitalId": hospital_id})
    if doc is None:
        raise _err(404, "Doctor not found at your hospital.", "doctor_not_found")
    return doc


def _account_out(user: dict | None) -> dict | None:
    if user is None:
        return None
    profile = user.get("profile", {})
    return {"phone": user["_id"], "email": profile.get("email", ""), "active": user.get("active", True) is not False,
            "mustChangePassword": bool(profile.get("mustChangePassword"))}


def doctor_row(db, doc: dict) -> dict:
    chamber = (doc.get("chambers") or [{}])[0]
    user = db.users.find_one({"_id": doc["userId"]}) if doc.get("userId") else None
    times = doc.get("slotTimes") or []
    return {
        "id": doc["_id"], "name": doc.get("name"), "specialty": doc.get("specialty"),
        "departmentId": doc.get("departmentId", ""), "degrees": (doc.get("degrees") or {}).get("en", ""),
        "bmdc": doc.get("bmdc") or (user or {}).get("profile", {}).get("bmdc", ""), "fee": doc.get("fee", 0),
        "room": (chamber.get("room") or {}).get("en", ""), "weekdays": chamber.get("weekdays", []),
        "days": chamber.get("days"), "slotTimes": times, "startTime": times[0] if times else "",
        "slotsPerDay": len(times), "slotMinutes": _interval(times),
        "active": doc.get("active", True) is not False, "account": _account_out(user),
    }


def _set_account_active(db, phone: str, active: bool) -> None:
    db.users.update_one({"_id": phone}, {"$set": {"active": active}})
    if not active:
        db.sessions.delete_many({"userId": phone})  # signed out everywhere at once


def _hospital_name(db, hospital_id: str) -> str:
    hospital = db.hospitals.find_one({"_id": hospital_id}) or {}
    return (hospital.get("name") or {}).get("en", "")


@router.get("/doctors")
def list_doctors(authorization: str | None = Header(default=None)):
    """Every doctor of the admin's hospital, deactivated ones included."""
    _, hospital_id = _admin(authorization)
    db = get_db()
    return [doctor_row(db, d) for d in db.doctors.find({"hospitalId": hospital_id}).sort("_id", 1)]


@router.post("/doctors", status_code=201)
def add_doctor(body: DoctorIn, authorization: str | None = Header(default=None)):
    """Add a bookable doctor and create their login. The temporary password is in this response only."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    department = _department(db, body.departmentId)
    bmdc = _bmdc(db, body.bmdc)
    times = slot_times(body.startTime, body.slotsPerDay, body.slotMinutes)
    weekdays = sorted(set(body.weekdays))
    password = temporary_password()
    profile = ProfileIn(role="doctor", name=body.name, phone=body.phone, email=body.email, bmdc=bmdc,
                        departmentId=department, hospitalId=hospital_id, degrees=body.degrees, fee=str(body.fee),
                        organization=_hospital_name(db, hospital_id))
    account = _create_account(RegisterIn(password=password, profile=profile), "approved",
                              {"mustChangePassword": True, "createdBy": user["_id"]})
    doctor_id = ensure_doctor_for_user(account)
    doc = db.doctors.find_one({"_id": doctor_id})
    chamber = {**(doc.get("chambers") or [{}])[0], "room": {"en": body.room, "bn": body.room},
               "weekdays": weekdays, "days": _days_label(weekdays)}
    db.doctors.update_one({"_id": doctor_id}, {"$set": {
        "name": {"en": account["profile"]["name"], "bn": body.nameBn or account["profile"]["name"]},
        "chambers": [chamber], "slotTimes": times, "fee": body.fee, "bmdc": bmdc, "active": True}})
    audit.change(user, "add_doctor", hospital_id, doctor_id,
                 {**body.model_dump(), "phone": account["_id"]})
    return {"doctor": doctor_row(db, db.doctors.find_one({"_id": doctor_id})), "tempPassword": password}


@router.patch("/doctors/{doctor_id}")
def edit_doctor(doctor_id: str, body: DoctorPatch, authorization: str | None = Header(default=None)):
    """Change a doctor's details, fee, room and visiting days / times. Existing bookings are kept."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    doc = _own_doctor(db, hospital_id, doctor_id)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise _err(400, "Nothing to change.", "nothing_to_change")
    fields: dict = {}
    profile: dict = {}
    name = doc.get("name") or {"en": "", "bn": ""}
    if "name" in changes:
        bn = changes.get("nameBn") or (name.get("bn") if name.get("en") == changes["name"] else changes["name"])
        fields["name"] = {"en": changes["name"], "bn": bn}
        fields["initials"] = {"en": _initials(changes["name"]), "bn": _initials(bn)}
        profile["name"] = changes["name"]
    elif "nameBn" in changes:
        fields["name"] = {**name, "bn": changes["nameBn"] or name.get("en", "")}
    if "departmentId" in changes:
        department = _department(db, changes["departmentId"])
        fields.update(departmentId=department, specialty=SPECIALTY.get(department, {"en": department, "bn": department}))
        profile["departmentId"] = department
    if "bmdc" in changes:
        fields["bmdc"] = profile["bmdc"] = _bmdc(db, changes["bmdc"], doctor_id)
    if "degrees" in changes:
        fields["degrees"] = {"en": changes["degrees"], "bn": changes["degrees"]}
        profile["degrees"] = changes["degrees"]
    if "fee" in changes:
        fields["fee"] = changes["fee"]
        profile["fee"] = str(changes["fee"])
    chamber = dict((doc.get("chambers") or [{"hospitalId": hospital_id, "chamberId": f"{hospital_id}-{doctor_id}"}])[0])
    if "room" in changes:
        chamber["room"] = {"en": changes["room"], "bn": changes["room"]}
    if "weekdays" in changes:
        weekdays = sorted(set(changes["weekdays"]))
        chamber.update(weekdays=weekdays, days=_days_label(weekdays))
    if "room" in changes or "weekdays" in changes:
        fields["chambers"] = [chamber, *(doc.get("chambers") or [])[1:]]
    if {"startTime", "slotsPerDay", "slotMinutes"} & changes.keys():
        times = doc.get("slotTimes") or []
        start = changes.get("startTime") or (times[0] if times else None)
        count = changes.get("slotsPerDay") or len(times)
        if not start or not count:
            raise _err(400, "Give the first visiting time and the number of serials.", "schedule_incomplete")
        fields["slotTimes"] = slot_times(start, count, changes.get("slotMinutes") or _interval(times))
    db.doctors.update_one({"_id": doctor_id}, {"$set": fields})
    if profile and doc.get("userId"):  # keep the login's profile in step (ensure_doctor_for_user reads it)
        db.users.update_one({"_id": doc["userId"]}, {"$set": {f"profile.{k}": v for k, v in profile.items()}})
    audit.change(user, "update_doctor", hospital_id, doctor_id, changes)
    return doctor_row(db, db.doctors.find_one({"_id": doctor_id}))


@router.post("/doctors/{doctor_id}/active")
def set_doctor_active(doctor_id: str, body: ActiveIn, authorization: str | None = Header(default=None)):
    """Deactivate (hidden from patients, cannot book, login stops working) or reactivate a doctor."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    doc = _own_doctor(db, hospital_id, doctor_id)
    db.doctors.update_one({"_id": doctor_id}, {"$set": {"active": body.active}})
    if doc.get("userId"):
        _set_account_active(db, doc["userId"], body.active)
    audit.change(user, "activate_doctor" if body.active else "deactivate_doctor", hospital_id, doctor_id,
                 {"active": body.active})
    return doctor_row(db, db.doctors.find_one({"_id": doctor_id}))


@router.post("/doctors/{doctor_id}/login", status_code=201)
def create_doctor_login(doctor_id: str, body: LoginIn, authorization: str | None = Header(default=None)):
    """Give a listed doctor who has no login yet their own login. The temporary password is in this response only."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    doc = _own_doctor(db, hospital_id, doctor_id)
    if doc.get("userId"):
        raise _err(409, "This doctor already has a login.", "login_exists")
    phone = normalize_phone(body.phone)
    if phone is None:
        raise _err(400, "Enter a valid mobile number", "phone_invalid")
    password = temporary_password()
    profile = ProfileIn(role="doctor", name=(doc.get("name") or {}).get("en", ""), phone=phone, email=body.email,
                        bmdc=doc.get("bmdc", ""), departmentId=doc.get("departmentId", ""), hospitalId=hospital_id,
                        degrees=(doc.get("degrees") or {}).get("en", ""), fee=str(doc.get("fee", "")),
                        organization=_hospital_name(db, hospital_id))
    # Link first, so the new account updates this listing instead of creating a second doctor.
    db.doctors.update_one({"_id": doctor_id}, {"$set": {"userId": phone}})
    try:
        _create_account(RegisterIn(password=password, profile=profile), "approved",
                        {"mustChangePassword": True, "createdBy": user["_id"]})
    except Exception:
        db.doctors.update_one({"_id": doctor_id, "userId": phone}, {"$unset": {"userId": ""}})
        raise
    if doc.get("active", True) is False:
        _set_account_active(db, phone, False)
    audit.change(user, "create_doctor_login", hospital_id, doctor_id, {"phone": phone, "email": body.email})
    return {"doctor": doctor_row(db, db.doctors.find_one({"_id": doctor_id})), "tempPassword": password}


# ================================ front desk staff ================================

class StaffIn(Strict):
    name: str = Field(min_length=3, max_length=80)
    phone: str = Field(min_length=10, max_length=16)
    email: str = Field(default="", max_length=120)
    staffId: str = Field(default="", max_length=20)
    designation: str = Field(default="", max_length=60)


class StaffPatch(Strict):
    name: str | None = Field(default=None, min_length=3, max_length=80)
    email: str | None = Field(default=None, max_length=120)
    staffId: str | None = Field(default=None, max_length=20)
    designation: str | None = Field(default=None, max_length=60)


def _staff_row(user: dict) -> dict:
    profile = user.get("profile", {})
    created = user.get("createdAt")
    return {
        "phone": user["_id"], "name": profile.get("name", ""), "email": profile.get("email", ""),
        "staffId": profile.get("staffId", ""), "designation": profile.get("designation", ""),
        "approval": profile.get("approval", "approved"), "active": user.get("active", True) is not False,
        "mustChangePassword": bool(profile.get("mustChangePassword")),
        "createdAt": created.isoformat() if isinstance(created, datetime) else str(created or ""),
    }


def _own_account(db, hospital_id: str, phone: str, roles: tuple[str, ...]) -> dict:
    user = db.users.find_one({"_id": phone})
    if user is None or user.get("role") not in roles or _hospital_for(user.get("profile", {})) != hospital_id:
        raise _err(404, "Account not found at your hospital.", "account_not_found")
    return user


@router.get("/staff")
def list_staff(authorization: str | None = Header(default=None)):
    """Front desk accounts of the admin's hospital (deactivated and pending ones included)."""
    _, hospital_id = _admin(authorization)
    db = get_db()
    rows = [u for u in db.users.find({"role": "receptionist"}).sort("_id", 1)
            if _hospital_for(u.get("profile", {})) == hospital_id]
    return [_staff_row(u) for u in rows]


@router.post("/staff", status_code=201)
def add_staff(body: StaffIn, authorization: str | None = Header(default=None)):
    """Create a front desk (receptionist) login. The temporary password is in this response only."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    password = temporary_password()
    profile = ProfileIn(role="receptionist", name=body.name, phone=body.phone, email=body.email, staffId=body.staffId,
                        designation=body.designation, hospitalId=hospital_id,
                        organization=_hospital_name(db, hospital_id))
    account = _create_account(RegisterIn(password=password, profile=profile), "approved",
                              {"mustChangePassword": True, "createdBy": user["_id"]})
    audit.change(user, "add_staff", hospital_id, account["_id"], {**body.model_dump(), "phone": account["_id"]})
    return {"staff": _staff_row(account), "tempPassword": password}


@router.patch("/staff/{phone}")
def edit_staff(phone: str, body: StaffPatch, authorization: str | None = Header(default=None)):
    user, hospital_id = _admin(authorization)
    db = get_db()
    target = _own_account(db, hospital_id, phone, ("receptionist",))
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise _err(400, "Nothing to change.", "nothing_to_change")
    update: dict = {f"profile.{k}": v for k, v in changes.items()}
    if "email" in changes:
        email = changes["email"]
        if email and not _valid_email(email):
            raise _err(400, "Enter a valid email address", "email_invalid")
        if email and db.users.find_one({"emailLower": email.lower(), "_id": {"$ne": phone}}):
            raise _err(409, "An account with this email already exists", "email_taken")
        update["emailLower"] = email.lower() or None
    db.users.update_one({"_id": target["_id"]}, {"$set": update})
    audit.change(user, "update_staff", hospital_id, phone, changes)
    return _staff_row(db.users.find_one({"_id": phone}))


@router.post("/staff/{phone}/active")
def set_staff_active(phone: str, body: ActiveIn, authorization: str | None = Header(default=None)):
    user, hospital_id = _admin(authorization)
    db = get_db()
    _own_account(db, hospital_id, phone, ("receptionist",))
    _set_account_active(db, phone, body.active)
    audit.change(user, "activate_staff" if body.active else "deactivate_staff", hospital_id, phone,
                 {"active": body.active})
    return _staff_row(db.users.find_one({"_id": phone}))


@router.post("/accounts/{phone}/temp-password")
def new_temp_password(phone: str, authorization: str | None = Header(default=None)):
    """A new one-time password for a doctor or front desk login of this hospital (e.g. they forgot it, or the
    login was made by the assistant). Signs them out everywhere; they must change it at the next login."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    target = _own_account(db, hospital_id, phone, ("doctor", "receptionist"))
    password = temporary_password()
    db.users.update_one({"_id": target["_id"]}, {"$set": {"passwordHash": hash_password(password),
                                                          "profile.mustChangePassword": True}})
    db.sessions.delete_many({"userId": target["_id"]})
    audit.change(user, "temp_password", hospital_id, phone, {"role": target["role"]})
    return {"phone": phone, "tempPassword": password}


# ===================================== beds =====================================

@router.get("/beds")
def bed_overview(authorization: str | None = Header(default=None)):
    """The hospital's bed figures (the same numbers the patient bed finder shows) and its active holds.
    Change the figures with PUT /v1/beds/mine."""
    _, hospital_id = _admin(authorization)
    hospital = beds.my_hospital_beds(authorization)
    return {"hospital": hospital, "holds": beds.hospital_holds(hospital_id)}


@router.post("/beds/holds/{hold_id}/release")
def release_bed_hold(hold_id: str, authorization: str | None = Header(default=None)):
    user, hospital_id = _admin(authorization)
    hold = beds.release_hold(hospital_id, hold_id)
    audit.change(user, "release_bed_hold", hospital_id, hold_id,
                 {"reference": hold["reference"], "bedType": hold["bedType"]})
    return {"hold": hold, **bed_overview(authorization)}


# ================================== ambulances ==================================

class VehicleIn(Strict):
    type: AmbulanceType
    plate: str = Field(min_length=3, max_length=25)
    driverName: str = Field(min_length=2, max_length=60)
    driverPhone: str = Field(min_length=10, max_length=16)
    status: VehicleStatus = "available"


class VehiclePatch(Strict):
    type: AmbulanceType | None = None
    plate: str | None = Field(default=None, min_length=3, max_length=25)
    driverName: str | None = Field(default=None, min_length=2, max_length=60)
    driverPhone: str | None = Field(default=None, min_length=10, max_length=16)
    status: VehicleStatus | None = None


class AssignIn(Strict):
    vehicleId: str = Field(min_length=3, max_length=40)


def _plate_key(plate: str) -> str:
    return re.sub(r"[\s\-./]", "", plate).upper()


def _check_plate(db, plate: str, vehicle_id: str | None = None) -> str:
    plate = " ".join(plate.split())
    if not PLATE.fullmatch(plate):
        raise _err(400, "Plate number looks wrong (e.g. Dhaka Metro-Chha 71-0000).", "plate_invalid")
    if db.ambulance_vehicles.find_one({"plateKey": _plate_key(plate), "_id": {"$ne": vehicle_id}}):
        raise _err(409, "A vehicle with this plate number already exists.", "plate_taken")
    return plate


def _driver_phone(value: str) -> str:
    phone = normalize_phone(value)
    if phone is None:
        raise _err(400, "Enter the driver's mobile number (11 digits).", "phone_invalid")
    return phone


def vehicle_out(doc: dict) -> dict:
    keys = ("type", "plate", "driverName", "driverPhone", "status", "currentRequestId")
    return {"id": doc["_id"], **{k: doc.get(k) for k in keys}}


def _own_vehicle(db, hospital_id: str, vehicle_id: str) -> dict:
    doc = db.ambulance_vehicles.find_one({"_id": vehicle_id, "hospitalId": hospital_id})
    if doc is None:
        raise _err(404, "Vehicle not found at your hospital.", "vehicle_not_found")
    return doc


def _own_request(db, hospital_id: str, request_id: str) -> dict:
    doc = db.ambulance_requests.find_one({"_id": request_id, "hospitalId": hospital_id})
    if doc is None:
        raise _err(404, "Ambulance request not found at your hospital.", "request_not_found")
    return doc


def fleet(hospital_id: str) -> dict:
    """Vehicles (by type, then plate) and the latest 50 requests (newest first) of one hospital."""
    db = get_db()
    _release_finished(db)
    vehicles = sorted(db.ambulance_vehicles.find({"hospitalId": hospital_id}), key=lambda v: (v["type"], v["plate"]))
    requests = db.ambulance_requests.find({"hospitalId": hospital_id}).sort("createdAt", -1).limit(50)
    return {"vehicles": [vehicle_out(v) for v in vehicles], "requests": [_request_out(r) for r in requests]}


@router.get("/ambulances")
def list_fleet(authorization: str | None = Header(default=None)):
    _, hospital_id = _admin(authorization)
    return fleet(hospital_id)


@router.post("/ambulances", status_code=201)
def add_vehicle(body: VehicleIn, authorization: str | None = Header(default=None)):
    """Add a vehicle to the hospital's fleet. Patients see it at once in the service's free count."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    plate = _check_plate(db, body.plate)
    doc = {"_id": f"veh-{secrets.token_hex(5)}", "hospitalId": hospital_id, "type": body.type, "plate": plate,
           "plateKey": _plate_key(plate), "driverName": body.driverName, "driverPhone": _driver_phone(body.driverPhone),
           "status": body.status, "currentRequestId": None, "createdAt": _now(), "createdBy": user["_id"]}
    db.ambulance_vehicles.insert_one(doc)
    sync_fleet(db, hospital_id)
    audit.change(user, "add_ambulance", hospital_id, doc["_id"], body.model_dump())
    return vehicle_out(doc)


@router.patch("/ambulances/{vehicle_id}")
def edit_vehicle(vehicle_id: str, body: VehiclePatch, authorization: str | None = Header(default=None)):
    """Change a vehicle's details or status (available / busy / off). A vehicle on a trip keeps its type and status
    until that request is done or cancelled."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    doc = _own_vehicle(db, hospital_id, vehicle_id)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if not changes:
        raise _err(400, "Nothing to change.", "nothing_to_change")
    on_trip = doc.get("currentRequestId") is not None
    if on_trip and ((changes.get("status") not in (None, doc["status"])) or (changes.get("type") not in (None, doc["type"]))):
        raise _err(409, "This vehicle is on a trip. Mark the request done or cancel it first.", "vehicle_on_trip")
    fields = dict(changes)
    if "plate" in changes:
        fields["plate"] = _check_plate(db, changes["plate"], vehicle_id)
        fields["plateKey"] = _plate_key(fields["plate"])
    if "driverPhone" in changes:
        fields["driverPhone"] = _driver_phone(changes["driverPhone"])
    db.ambulance_vehicles.update_one({"_id": vehicle_id}, {"$set": fields})
    if on_trip and {"plate", "driverName", "driverPhone"} & fields.keys():  # the patient sees the new details
        db.ambulance_requests.update_one({"_id": doc["currentRequestId"]}, {"$set": {
            k: fields[k] for k in ("plate", "driverName", "driverPhone") if k in fields}})
    sync_fleet(db, hospital_id)
    audit.change(user, "update_ambulance", hospital_id, vehicle_id, changes)
    return vehicle_out(db.ambulance_vehicles.find_one({"_id": vehicle_id}))


@router.post("/ambulances/requests/{request_id}/accept")
def accept_request(request_id: str, body: AssignIn, authorization: str | None = Header(default=None)):
    """Accept a waiting request by assigning a free vehicle of the requested type."""
    user, hospital_id = _admin(authorization)
    db = get_db()
    req = _own_request(db, hospital_id, request_id)
    if req.get("status") != "booked":
        raise _err(409, "This request is not waiting for a vehicle.", "request_not_waiting")
    vehicle = _own_vehicle(db, hospital_id, body.vehicleId)
    if vehicle["type"] != req.get("type"):
        raise _err(409, "Assign a vehicle of the requested type.", "vehicle_type_mismatch")
    claimed = db.ambulance_vehicles.find_one_and_update(
        {"_id": vehicle["_id"], "status": "available", "currentRequestId": None},
        {"$set": {"status": "busy", "currentRequestId": request_id}})
    if claimed is None:
        raise _err(409, "This vehicle is not free right now.", "vehicle_not_available")
    updated = db.ambulance_requests.find_one_and_update(
        {"_id": request_id, "status": "booked"},
        {"$set": {"status": "assigned", "vehicleId": vehicle["_id"], "plate": vehicle["plate"],
                  "driverName": vehicle["driverName"], "driverPhone": vehicle["driverPhone"],
                  "assignedAt": _now(), "assignedBy": user["_id"]}}, return_document=ReturnDocument.AFTER)
    if updated is None:  # the patient cancelled at the same moment: give the vehicle back
        db.ambulance_vehicles.update_one({"_id": vehicle["_id"], "currentRequestId": request_id},
                                         {"$set": {"status": "available", "currentRequestId": None}})
        raise _err(409, "This request is not waiting for a vehicle.", "request_not_waiting")
    sync_fleet(db, hospital_id)
    audit.change(user, "assign_ambulance", hospital_id, request_id,
                 {"reference": req.get("reference"), "vehicleId": vehicle["_id"], "plate": vehicle["plate"]})
    return _request_out(updated)


def _close(request_id: str, authorization: str | None, outcome: Literal["completed", "cancelled"]) -> dict:
    user, hospital_id = _admin(authorization)
    db = get_db()
    req = _own_request(db, hospital_id, request_id)
    allowed = ("assigned",) if outcome == "completed" else ACTIVE
    if req.get("status") not in allowed:
        code = "request_not_assigned" if outcome == "completed" else "request_not_active"
        raise _err(409, "This request cannot be changed any more." if outcome == "cancelled"
                   else "Only a request with a vehicle assigned can be marked done.", code)
    stamp = "completedAt" if outcome == "completed" else "cancelledAt"
    closed = db.ambulance_requests.find_one_and_update(
        {"_id": request_id, "status": {"$in": list(allowed)}},
        {"$set": {"status": outcome, stamp: _now(), "closedBy": user["_id"]}})
    if closed is None:
        raise _err(409, "This request cannot be changed any more.", "request_not_active")
    give_back(db, closed)
    audit.change(user, "finish_ambulance" if outcome == "completed" else "cancel_ambulance_request", hospital_id,
                 request_id, {"reference": req.get("reference"), "vehicleId": req.get("vehicleId")})
    return _request_out(db.ambulance_requests.find_one({"_id": request_id}))


@router.post("/ambulances/requests/{request_id}/done")
def finish_request(request_id: str, authorization: str | None = Header(default=None)):
    """The trip is over: the request is completed and the vehicle is free again."""
    return _close(request_id, authorization, "completed")


@router.post("/ambulances/requests/{request_id}/cancel")
def cancel_request(request_id: str, authorization: str | None = Header(default=None)):
    """Cancel a waiting or assigned request (e.g. the patient no longer needs it); any vehicle is freed."""
    return _close(request_id, authorization, "cancelled")
