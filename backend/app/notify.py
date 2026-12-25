"""In-app notifications: booking, serial and cancellation updates behind the bell button of every role.

One row per recipient in the `notifications` collection. `userId` decides who can read it: every route below filters on
the signed-in account, so nobody can list or change another person's rows. Who gets what:
- patient: updates of their own bookings only (the account that booked, never a phone number typed in a form);
- doctor: bookings, cancellations and serial changes of their own patients;
- front desk / hospital admin: the same for their own hospital, plus its ambulance and bed bookings;
- super admin: bookings and cancellations of every hospital, without the patient's name.
Staff who are pending, rejected or deactivated get nothing, and staff are not told about what they did themselves.

A notification must never break the booking it is about: `send` logs a failure and goes on.
"""
import hashlib
import logging
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Header
from pymongo.errors import BulkWriteError

from .accounts import current_user
from .db import get_db

log = logging.getLogger("notify")
router = APIRouter(prefix="/v1/notifications", tags=["notifications"])

KEEP_DAYS = 30
LIST_LIMIT = 50
DUPLICATE_KEY = 11000
DESK_ROLES = ("receptionist", "hospitalAdmin")
HIDDEN = ("_id", "userId", "expireAt")


def ensure_indexes():
    notes = get_db().notifications
    notes.create_index([("userId", 1), ("createdAt", -1)])
    notes.create_index("expireAt", expireAfterSeconds=0)  # rows without expireAt are kept


# --------------------------------- recipients ---------------------------------

def _may_receive(user: dict) -> bool:
    return user.get("active") is not False and user.get("profile", {}).get("approval", "approved") == "approved"


def _desk_ids(hospital_id: str | None) -> list[str]:
    """Front desk and hospital admins of one hospital, linked by the same rule as their screens (_hospital_for)."""
    from .clinic import _hospital_for  # clinic imports this module

    if not hospital_id:
        return []
    db = get_db()
    known = [h["_id"] for h in db.hospitals.find({}, {"_id": 1})]
    # The hospital itself, or no usable hospital id (then _hospital_for goes by the organization's name).
    users = db.users.find({"role": {"$in": list(DESK_ROLES)}, "$or": [
        {"profile.hospitalId": hospital_id}, {"profile.hospitalId": {"$nin": known}}]})
    return [u["_id"] for u in users if _may_receive(u) and _hospital_for(u.get("profile", {})) == hospital_id]


def _doctor_ids(doctor: dict | None) -> list[str]:
    account = get_db().users.find_one({"_id": doctor["userId"], "role": "doctor"}) if doctor and doctor.get("userId") else None
    return [account["_id"]] if account and _may_receive(account) else []


def _super_admin_ids() -> list[str]:
    return [u["_id"] for u in get_db().users.find({"role": "superAdmin"}) if _may_receive(u)]


# ----------------------------------- writing -----------------------------------

def _loc(value) -> dict | None:
    """Names are stored in both languages; a name typed once is the same in both."""
    if isinstance(value, dict):
        return value
    return {"en": value, "bn": value} if value else None


def send(user_ids: list[str], kind: str, once: str | None = None, **fields) -> None:
    """One row per user. `once` names an event that may be told only once per user (e.g. "you are next")."""
    try:
        now = datetime.now(timezone.utc)
        rows = [{
            "_id": "note-" + (hashlib.sha256(f"{kind}|{once}|{uid}".encode()).hexdigest()[:24] if once else uuid.uuid4().hex[:24]),
            "userId": uid, "type": kind, **{k: v for k, v in fields.items() if v is not None},
            "read": False, "createdAt": now.isoformat(), "expireAt": now + timedelta(days=KEEP_DAYS),
        } for uid in dict.fromkeys(user_ids) if uid]
        if rows:
            get_db().notifications.insert_many(rows, ordered=False)
    except BulkWriteError as exc:
        if any(e.get("code") != DUPLICATE_KEY for e in exc.details.get("writeErrors", [])):
            log.warning("notification %s not saved: BulkWriteError", kind)
    except Exception as exc:
        log.warning("notification %s not saved: %s", kind, type(exc).__name__)


def _staff(kind: str, actor: dict | None, *, hospital_id: str | None, doctor: dict | None = None,
           supers: bool = True, patient_name=None, **fields) -> None:
    """Tell the doctor, the hospital's desk and (without the patient's name) the super admin; never the actor."""
    actor_id = (actor or {}).get("_id")
    try:
        involved = [u for u in _doctor_ids(doctor) + _desk_ids(hospital_id) if u != actor_id]
        above = [u for u in _super_admin_ids() if u != actor_id] if supers else []
    except Exception as exc:
        log.warning("recipients of %s not found: %s", kind, type(exc).__name__)
        return
    send(involved, kind, patientName=_loc(patient_name), **fields)
    send(above, kind, **fields)


def _doctor(appt: dict) -> dict | None:
    try:
        return get_db().doctors.find_one({"_id": appt["doctorId"]})
    except Exception as exc:
        log.warning("doctor of a notification not found: %s", type(exc).__name__)
        return None


def _visit(appt: dict, doctor: dict | None) -> dict:
    return {"doctorId": appt["doctorId"], "doctorName": (doctor or {}).get("name"), "appointmentId": appt["_id"],
            "date": appt.get("date"), "time": appt.get("time"), "serial": appt["serialNumber"]}


def _is_patient(appt: dict, actor: dict) -> bool:
    return appt.get("patientUserId") == actor["_id"]


# ------------------------------------ events ------------------------------------

def booked(appt: dict, actor: dict) -> None:
    """A serial was booked by the patient, or a walk-in was added by the staff."""
    doctor = _doctor(appt)
    visit = _visit(appt, doctor)
    send([appt.get("patientUserId")], "booking_confirmed", **visit)
    _staff("staff_booking_new", actor, hospital_id=appt.get("hospitalId"), doctor=doctor,
           patient_name=appt.get("patientName"), walkIn=bool(appt.get("walkIn")), **visit)


def booking_cancelled(appt: dict, actor: dict) -> None:
    doctor = _doctor(appt)
    visit = _visit(appt, doctor)
    by = "patient" if _is_patient(appt, actor) else "hospital"
    send([appt.get("patientUserId")], "booking_cancelled", by=by, **visit)
    hospital_id = appt.get("hospitalId") or (doctor or {}).get("hospitalId")
    _staff("staff_booking_cancelled", actor, hospital_id=hospital_id, doctor=doctor,
           patient_name=appt.get("patientName"), by=by, **visit)


def serial_update(appt: dict, kind: str, actor: dict, reason: str | None = None) -> None:
    """The patient's place in the line changed: kind is "no_show", "restored" or "urgent"."""
    doctor = _doctor(appt)
    visit = _visit(appt, doctor)
    send([appt.get("patientUserId")], f"serial_{kind}", reason=reason, **visit)
    hospital_id = appt.get("hospitalId") or (doctor or {}).get("hospitalId")
    _staff(f"staff_serial_{kind}", actor, hospital_id=hospital_id, doctor=doctor, supers=False,
           patient_name=appt.get("patientName"), reason=reason, **visit)


def serial_turn(appt: dict, kind: str) -> None:
    """Patient only: kind is "called" (their turn now) or "next" (they are the next one). Told once per booking."""
    if appt.get("patientUserId"):
        send([appt["patientUserId"]], f"serial_{kind}", once=appt["_id"], **_visit(appt, _doctor(appt)))


def _trip(booking: dict) -> dict:
    return {"requestId": booking["_id"], "reference": booking.get("reference"), "ambulanceType": booking.get("type"),
            "placeName": booking.get("ambulanceName")}


def ambulance_booked(booking: dict, actor: dict | None) -> None:
    send([booking.get("userId")], "ambulance_booked", **_trip(booking))
    _staff("staff_ambulance_new", actor, hospital_id=booking.get("hospitalId"),
           patient_name=booking.get("patientName"), **_trip(booking))


def ambulance_sent(booking: dict) -> None:
    send([booking.get("userId")], "ambulance_sent", plate=booking.get("plate"), **_trip(booking))


def ambulance_cancelled(booking: dict, actor: dict | None, by: str) -> None:
    send([booking.get("userId")], "ambulance_cancelled", by=by, **_trip(booking))
    _staff("staff_ambulance_cancelled", actor, hospital_id=booking.get("hospitalId"),
           patient_name=booking.get("patientName"), by=by, **_trip(booking))


def _bed(hold: dict) -> dict:
    return {"requestId": hold["_id"], "reference": hold.get("reference"), "bedType": hold.get("bedType"),
            "placeName": hold.get("hospitalName")}


def bed_held(hold: dict, actor: dict | None) -> None:
    send([hold.get("userId")], "bed_held", **_bed(hold))
    _staff("staff_bed_new", actor, hospital_id=hold.get("hospitalId"), patient_name=hold.get("patientName"), **_bed(hold))


def bed_cancelled(hold: dict, actor: dict | None, by: str) -> None:
    send([hold.get("userId")], "bed_cancelled", by=by, **_bed(hold))
    _staff("staff_bed_cancelled", actor, hospital_id=hold.get("hospitalId"),
           patient_name=hold.get("patientName"), by=by, **_bed(hold))


# ------------------------------------ routes ------------------------------------

def _out(doc: dict) -> dict:
    return {**{k: v for k, v in doc.items() if k not in HIDDEN}, "id": doc["_id"]}


@router.get("")
def list_notifications(authorization: str | None = Header(default=None)):
    """The signed-in user's own notifications, newest first, and how many are unread."""
    mine = {"userId": current_user(authorization)["_id"]}
    notes = get_db().notifications
    return {"unread": notes.count_documents({**mine, "read": False}),
            "items": [_out(d) for d in notes.find(mine).sort("createdAt", -1).limit(LIST_LIMIT)]}


@router.post("/read-all")
def read_all(authorization: str | None = Header(default=None)):
    """Everything the signed-in user has so far is read (they opened the list)."""
    user = current_user(authorization)
    get_db().notifications.update_many({"userId": user["_id"], "read": False}, {"$set": {"read": True}})
    return {"ok": True}
