"""Appointments and live queues.

Every booking is a real row in the "queue" collection with the patient's own details, linked to the signed-in
user (patientUserId). Serial numbers are per doctor per day and come from an atomic counter. Patients only see
their own rows of a queue; staff see the whole list for their doctors.
"""
from datetime import date as Date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Header, HTTPException, Query
from pydantic import BaseModel
from pymongo import ReturnDocument

from . import notify
from .accounts import current_user
from .catalog import bookable_doctor
from .db import get_db
from .schemas import AppointmentIn

router = APIRouter(prefix="/v1", tags=["clinic"])

DEFAULT_FEE = 800
MINUTES_PER_PATIENT = 5
STAFF_ROLES = {"doctor", "receptionist", "hospitalAdmin", "superAdmin"}


def _err(status: int, message: str, code: str | None = None):
    error = {"message": message}
    if code:
        error["code"] = code
    return HTTPException(status, detail={"error": error})


def _today() -> str:
    # Bangladesh time (UTC+6), so "today" matches the clinic's day on a UTC server.
    return (datetime.now(timezone.utc) + timedelta(hours=6)).date().isoformat()


def _valid_date(value: str) -> str:
    try:
        return Date.fromisoformat(value).isoformat()
    except ValueError:
        raise _err(400, "Invalid date", "date_invalid")


def _day_filter(doctor_id: str, day: str) -> dict:
    # Rows without a date are the seeded waiting room; they belong to every day's list.
    return {"doctorId": doctor_id, "$or": [{"date": day}, {"date": {"$exists": False}}]}


def _now_serving(doctor_id: str, day: str) -> int:
    state = get_db().queue_state.find_one({"_id": doctor_id})
    if state is None:
        return 0
    # A later day's queue has not started yet: nobody is being served there.
    if day > _today():
        return 0
    # nowServing belongs to one day; a state without a date is the seeded demo state.
    if state.get("date") not in (None, day):
        return 0
    return int(state.get("nowServing", 0))


def _status(doc: dict, now_serving: int) -> str:
    """Patients are not always called in serial order (urgent priority), so "done" means "was called" (calledAt)
    or "visit finished", never "serial below now serving"."""
    if doc.get("noShow"):
        return "no_show"
    if doc.get("visitDone"):
        return "done"
    if doc["serialNumber"] == now_serving:
        return "serving"
    if doc.get("calledAt"):
        return "done"
    return "waiting"


def _call_order(docs: list[dict], now_serving: int) -> list[dict]:
    """Who is called next: urgent patients first (in the order they were marked), then by serial."""
    waiting = [d for d in docs if _status(d, now_serving) == "waiting"]
    return sorted(waiting, key=lambda d: (0 if d.get("priority") else 1, d.get("priorityAt") or "", d["serialNumber"]))


def _item(doc: dict, now_serving: int) -> dict:
    return {
        "appointmentId": doc["_id"], "serialNumber": doc["serialNumber"], "patientName": doc["patientName"],
        "phone": doc.get("phone", ""), "age": doc.get("age", 0), "summary": doc.get("summary", {"en": "", "bn": ""}),
        "checkedIn": doc.get("checkedIn", False), "noShow": doc.get("noShow", False),
        "walkIn": doc.get("walkIn", False), "status": _status(doc, now_serving), "time": doc.get("time"),
        "priority": bool(doc.get("priority")), "priorityReason": doc.get("priorityReason"),
        "priorityAt": doc.get("priorityAt"),
        "paymentMethod": doc.get("paymentMethod", "cash_at_chamber"),
        "paymentStatus": doc.get("paymentStatus", "pay_at_chamber"),
        "transactionId": doc.get("transactionId"),
        "amount": doc.get("amount", DEFAULT_FEE),
    }


def _queue(doctor_id: str, day: str, viewer: dict | None = None) -> dict:
    db = get_db()
    if db.doctors.find_one({"_id": doctor_id}) is None:
        raise _err(404, "Doctor not found", "doctor_not_found")
    now = _now_serving(doctor_id, day)
    docs = list(db.queue.find({**_day_filter(doctor_id, day), "status": {"$ne": "cancelled"}}).sort("serialNumber", 1))
    order = _call_order(docs, now)
    position = {d["_id"]: i for i, d in enumerate(order)}
    someone_inside = any(_status(d, now) == "serving" for d in docs)
    patient_view = viewer is not None and viewer.get("role") not in STAFF_ROLES
    items = []
    for d in docs:
        if patient_view and d.get("patientUserId") != viewer["_id"]:
            continue  # patients only see their own place in the line
        item = _item(d, now)
        ahead = position.get(d["_id"])
        if ahead is None:
            item.update(ahead=0, estimatedMinutes=0, delayMinutes=0)
        else:
            # Urgent patients with a later serial who are called before this one.
            jumped = sum(1 for o in order[:ahead] if o.get("priority") and o["serialNumber"] > d["serialNumber"])
            item.update(ahead=ahead, estimatedMinutes=(ahead + (1 if someone_inside else 0)) * MINUTES_PER_PATIENT,
                        delayMinutes=jumped * MINUTES_PER_PATIENT)
        items.append(item)
    return {"doctorId": doctor_id, "date": day, "nowServing": now, "items": items}


def _require_staff(user: dict):
    if user.get("role") not in STAFF_ROLES:
        raise _err(403, "Only clinic staff can do this", "forbidden")


def _require_doctor_access(user: dict, doctor_id: str):
    """Staff only work with the queue of their own doctor(s): a doctor their own, the front desk and hospital
    admin their hospital's doctors (GET /v1/users/me/workplace), the super admin every doctor."""
    _require_staff(user)
    if user.get("role") == "superAdmin":
        return
    if doctor_id not in _workplace(user)["doctorIds"]:
        raise _err(403, "This doctor's queue belongs to another workplace", "not_your_doctor")


def _staff_may_access(user: dict, doctor_id: str) -> bool:
    """Staff may act on another person's appointment only for a doctor of their own workplace."""
    try:
        _require_doctor_access(user, doctor_id)
    except HTTPException:
        return False
    return True


# ------------------------------- appointments -------------------------------

def _appointment_out(doc: dict) -> dict:
    """Same shape as `Appointment` in src/services/data.ts."""
    patient = doc.get("patient") or {
        "forSelf": True, "name": doc["patientName"]["en"], "age": str(doc.get("age", "")),
        "gender": "", "relation": "", "phone": doc.get("phone", ""),
    }
    payment = {"method": doc.get("paymentMethod", "cash_at_chamber"),
               "status": doc.get("paymentStatus", "pay_at_chamber"),
               "amount": doc.get("amount", DEFAULT_FEE)}
    if doc.get("transactionId"):
        payment["transactionId"] = doc["transactionId"]
    if doc.get("paidAt"):
        payment["paidAt"] = doc["paidAt"]
    return {
        "id": doc["_id"], "doctorId": doc["doctorId"], "hospitalId": doc.get("hospitalId", ""),
        "departmentId": doc.get("departmentId", ""), "chamberId": doc.get("chamberId", ""),
        "date": doc.get("date", _today()), "time": doc.get("time", ""), "serial": doc["serialNumber"],
        "fee": doc.get("amount", DEFAULT_FEE), "patient": patient, "reason": doc.get("reason", ""),
        "payment": payment,
        "status": "cancelled" if doc.get("status") == "cancelled" else "completed" if doc.get("visitDone") else "upcoming",
        "checkedIn": doc.get("checkedIn", False), "createdAt": doc.get("createdAt", ""),
    }


def _confirmation(doc: dict) -> dict:
    time = doc.get("time") or "10:30"
    base = datetime.strptime(time, "%H:%M")
    return {"appointmentId": doc["_id"], "serialNumber": str(doc["serialNumber"]),
            "estimatedTime": base.strftime("%I:%M %p").lstrip("0"), "appointment": _appointment_out(doc)}


def _next_serial(doctor_id: str, day: str) -> int:
    """Atomic per-doctor, per-day counter that starts after the highest serial already on that day's list."""
    db = get_db()
    last = db.queue.find_one(_day_filter(doctor_id, day), sort=[("serialNumber", -1)])
    key = f"{doctor_id}|{day}"
    db.counters.update_one({"_id": key}, {"$max": {"seq": last["serialNumber"] if last else 0}}, upsert=True)
    counter = db.counters.find_one_and_update({"_id": key}, {"$inc": {"seq": 1}}, return_document=ReturnDocument.AFTER)
    return int(counter["seq"])


@router.post("/appointments", status_code=201)
def create_appointment(body: AppointmentIn, idempotency_key: str | None = Header(default=None),
                       authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    db = get_db()
    doctor = db.doctors.find_one({"_id": body.doctorId})
    if doctor is None or not bookable_doctor(doctor):
        raise _err(404, "Doctor not found", "doctor_not_found")
    chamber_ids = {c.get("chamberId") for c in doctor.get("chambers", [])}
    if body.chamberId not in chamber_ids:
        raise _err(404, "Chamber not found for this doctor", "chamber_not_found")
    day = _valid_date(body.date)
    if day < _today():
        raise _err(400, "This date has already passed", "date_past")
    if body.time not in doctor.get("slotTimes", []):
        raise _err(400, "The doctor does not see patients at this time", "slot_invalid")

    if idempotency_key:
        existing = db.queue.find_one({"idempotencyKey": idempotency_key, "patientUserId": user["_id"]})
        if existing:
            return _confirmation(existing)

    taken = db.queue.find_one({"doctorId": body.doctorId, "date": day, "time": body.time,
                               "status": {"$ne": "cancelled"}})
    if taken:
        raise _err(409, "This time was just booked. Please choose another time.", "slot_taken")

    amount = doctor.get("fee", DEFAULT_FEE)
    if body.amount is not None and body.amount != amount:
        raise _err(422, "Amount does not match the consultation fee", "amount_mismatch")
    payment = {"paymentMethod": body.paymentMethod, "paymentStatus": body.paymentStatus,
               "transactionId": body.transactionId, "amount": amount}
    if body.paymentStatus == "paid":
        payment["paidAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds")

    profile = user.get("profile", {})
    patient = body.patient.model_dump()
    if patient["forSelf"]:
        patient.update(name=profile.get("name", "") or patient["name"], phone=profile.get("phone", user["_id"]),
                       age=profile.get("age", "") or patient["age"], gender=profile.get("gender", "") or patient["gender"])
    name = patient["name"].strip()
    if not name:
        raise _err(400, "Patient name is required", "patient_name_required")
    try:
        age = int(str(patient["age"]).strip() or 0)
    except ValueError:
        age = 0
    reason = body.reason.strip()[:300]

    serial = _next_serial(body.doctorId, day)
    doc = {
        "_id": f"appt-{body.doctorId}-{day}-{serial}", "doctorId": body.doctorId, "chamberId": body.chamberId,
        "hospitalId": doctor.get("hospitalId", ""), "departmentId": doctor.get("departmentId", ""),
        "serialNumber": serial, "date": day, "time": body.time,
        "patientUserId": user["_id"], "patient": patient,
        "patientName": {"en": name, "bn": name}, "phone": patient.get("phone") or profile.get("phone", ""), "age": age,
        "summary": {"en": reason or "New booking", "bn": reason or "নতুন বুকিং"}, "reason": reason,
        "checkedIn": False, "noShow": False, "status": "upcoming",
        **payment, "idempotencyKey": idempotency_key, "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    db.queue.insert_one(doc)
    notify.booked(doc, user)
    return _confirmation(doc)


@router.get("/appointments/mine")
def my_appointments(authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    docs = get_db().queue.find({"patientUserId": user["_id"]}).sort([("date", -1), ("time", -1)])
    return [_appointment_out(d) for d in docs]


@router.post("/appointments/{appointment_id}/cancel")
def cancel_appointment(appointment_id: str, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    db = get_db()
    doc = db.queue.find_one({"_id": appointment_id})
    if doc is None or (doc.get("patientUserId") != user["_id"] and not _staff_may_access(user, doc["doctorId"])):
        raise _err(404, "Appointment not found", "not_found")
    if doc.get("calledAt") or doc.get("visitDone"):
        raise _err(409, "The doctor has already called you. Please talk to the front desk.", "already_called")
    before = db.queue.find_one_and_update({"_id": appointment_id}, {"$set": {"status": "cancelled"}},
                                          return_document=ReturnDocument.BEFORE)
    if before.get("status") != "cancelled":
        notify.booking_cancelled(before, user)
        _tell_next(doc["doctorId"])
    return _appointment_out({**before, "status": "cancelled"})


# ---------------------------------- queues ----------------------------------

@router.get("/queue/{doctor_id}")
def get_queue(doctor_id: str, date: str | None = Query(default=None),
              authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    if user.get("role") in STAFF_ROLES:
        _require_doctor_access(user, doctor_id)
    return _queue(doctor_id, _valid_date(date) if date else _today(), user)


@router.get("/queue/{doctor_id}/upcoming")
def upcoming_bookings(doctor_id: str, authorization: str | None = Header(default=None)):
    """Staff of this doctor: the bookings after today (the live queue only holds one day), soonest first."""
    user = current_user(authorization)
    _require_doctor_access(user, doctor_id)
    docs = (get_db().queue.find({"doctorId": doctor_id, "date": {"$gt": _today()}, "status": {"$ne": "cancelled"}})
            .sort([("date", 1), ("serialNumber", 1)]).limit(200))
    return [{**_item(d, 0), "date": d["date"]} for d in docs]


def _tell_next(doctor_id: str) -> None:
    """Today's queue moved: the patient who is now first in line hears "you are next" (once per booking)."""
    db = get_db()
    day = _today()
    now = _now_serving(doctor_id, day)
    if not now:
        return  # the doctor has not started yet
    docs = db.queue.find({**_day_filter(doctor_id, day), "status": {"$ne": "cancelled"}})
    first = next(iter(_call_order(list(docs), now)), None)
    if first:
        notify.serial_turn(first, "next")


def _set_flag(appointment_id: str, fields: dict, authorization: str | None) -> dict:
    user = current_user(authorization)
    _require_staff(user)
    row = get_db().queue.find_one({"_id": appointment_id}, {"doctorId": 1})
    if row is None:
        raise _err(404, "Appointment not found", "not_found")
    _require_doctor_access(user, row["doctorId"])
    doc = get_db().queue.find_one_and_update({"_id": appointment_id}, {"$set": fields},
                                             return_document=ReturnDocument.BEFORE)
    no_show_now = fields.get("noShow")
    if no_show_now is not None and bool(doc.get("noShow")) != no_show_now:
        notify.serial_update(doc, "no_show" if no_show_now else "restored", user)
        _tell_next(doc["doctorId"])
    return _queue(doc["doctorId"], doc.get("date", _today()), user)


@router.post("/queue/{appointment_id}/check-in")
def check_in(appointment_id: str, authorization: str | None = Header(default=None)):
    return _set_flag(appointment_id, {"checkedIn": True, "noShow": False}, authorization)


@router.post("/queue/{appointment_id}/no-show")
def no_show(appointment_id: str, authorization: str | None = Header(default=None)):
    return _set_flag(appointment_id, {"noShow": True}, authorization)


@router.post("/queue/{appointment_id}/restore")
def restore(appointment_id: str, authorization: str | None = Header(default=None)):
    return _set_flag(appointment_id, {"noShow": False}, authorization)


@router.post("/queue/{doctor_id}/call-next")
def call_next(doctor_id: str, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    _require_doctor_access(user, doctor_id)
    db = get_db()
    day = _today()
    now = _now_serving(doctor_id, day)
    docs = list(db.queue.find({**_day_filter(doctor_id, day), "status": {"$ne": "cancelled"}}))
    # Urgent patients first, then by serial. A booking is enough to be in line: no front-desk check-in needed.
    nxt = next(iter(_call_order(docs, now)), None)
    if nxt is None:
        raise _err(409, "No patients waiting", "queue_empty")
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if now:
        # The patient leaving the room counts as seen.
        db.queue.update_many({**_day_filter(doctor_id, day), "serialNumber": now, "calledAt": {"$exists": False}},
                             {"$set": {"calledAt": stamp}})
    db.queue.update_one({"_id": nxt["_id"]}, {"$set": {"calledAt": stamp}})
    db.queue_state.update_one({"_id": doctor_id}, {"$set": {"nowServing": nxt["serialNumber"], "date": day}},
                              upsert=True)
    notify.serial_turn(nxt, "called")
    _tell_next(doctor_id)
    return _queue(doctor_id, day, user)


# ------------------------------ urgent priority ------------------------------

UrgentReason = Literal["high_fever", "severe_pain", "breathing", "very_weak", "abnormal_report", "other"]
MAX_URGENT_PER_DAY = 5


class PriorityIn(BaseModel):
    reason: UrgentReason
    note: str = ""


def apply_priority(appointment_id: str, reason: str, note: str, user: dict) -> dict:
    """Front desk / doctor: see this patient before the others. Serial numbers never change; only the calling
    order. Every waiting patient whose wait gets longer receives an in-app notification with the new estimate."""
    _require_staff(user)
    db = get_db()
    doc = db.queue.find_one({"_id": appointment_id})
    if doc is None or doc.get("status") == "cancelled":
        raise _err(404, "Appointment not found", "not_found")
    _require_doctor_access(user, doc["doctorId"])
    day = doc.get("date") or _today()
    now = _now_serving(doc["doctorId"], day)
    if doc.get("priority"):
        return _queue(doc["doctorId"], day, user)
    if _status(doc, now) != "waiting":
        raise _err(409, "This patient is not waiting any more", "not_waiting")
    urgent_today = db.queue.count_documents({**_day_filter(doc["doctorId"], day), "priority": True,
                                             "status": {"$ne": "cancelled"}})
    if urgent_today >= MAX_URGENT_PER_DAY:
        raise _err(409, f"At most {MAX_URGENT_PER_DAY} urgent patients a day per doctor", "priority_limit")

    before = {i["appointmentId"]: i for i in _queue(doc["doctorId"], day, user)["items"]}
    stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
    db.queue.update_one({"_id": appointment_id}, {"$set": {
        "priority": True, "priorityReason": reason, "priorityNote": note.strip()[:120], "priorityAt": stamp,
        "priorityBy": user["_id"], "checkedIn": True, "noShow": False}})
    after = _queue(doc["doctorId"], day, user)
    notify.serial_update(doc, "urgent", user, reason)

    for item in after["items"]:
        old = before.get(item["appointmentId"])
        if item["status"] != "waiting" or old is None or item["estimatedMinutes"] <= old["estimatedMinutes"]:
            continue
        row = db.queue.find_one({"_id": item["appointmentId"]}, {"patientUserId": 1})
        if not row or not row.get("patientUserId"):
            continue  # walk-in without an account: the front desk tells them in person
        notify.send([row["patientUserId"]], "queue_delay", doctorId=doc["doctorId"],
                    appointmentId=item["appointmentId"], date=day, serial=item["serialNumber"], reason=reason,
                    delayMinutes=item["estimatedMinutes"] - old["estimatedMinutes"],
                    estimatedMinutes=item["estimatedMinutes"])
    return after


@router.post("/queue/{appointment_id}/priority")
def set_priority(appointment_id: str, body: PriorityIn, authorization: str | None = Header(default=None)):
    return apply_priority(appointment_id, body.reason, body.note, current_user(authorization))


@router.post("/queue/{appointment_id}/priority/remove")
def remove_priority(appointment_id: str, authorization: str | None = Header(default=None)):
    """Undo a mistaken urgent mark (only while the patient is still waiting)."""
    user = current_user(authorization)
    _require_staff(user)
    db = get_db()
    doc = db.queue.find_one({"_id": appointment_id})
    if doc is None:
        raise _err(404, "Appointment not found", "not_found")
    _require_doctor_access(user, doc["doctorId"])
    day = doc.get("date") or _today()
    if _status(doc, _now_serving(doc["doctorId"], day)) != "waiting":
        raise _err(409, "This patient is not waiting any more", "not_waiting")
    db.queue.update_one({"_id": appointment_id}, {"$unset": {"priority": "", "priorityReason": "", "priorityNote": "",
                                                             "priorityAt": "", "priorityBy": ""}})
    return _queue(doc["doctorId"], day, user)


# ------------------------------- delay notices -------------------------------
# The yellow cards on the patient's Home and Serials. Every other update is in the bell's list (notify.py); these
# routes keep returning delays only, because app versions without the bell show whatever they get as a delay.

def _note_out(doc: dict) -> dict:
    return {k: doc.get(k) for k in ("type", "doctorId", "appointmentId", "date", "serial", "reason", "delayMinutes",
                                    "estimatedMinutes", "read", "createdAt")} | {"id": doc["_id"]}


@router.get("/notifications/mine")
def my_notifications(authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    docs = get_db().notifications.find({"userId": user["_id"], "type": "queue_delay"}).sort("createdAt", -1).limit(20)
    return [_note_out(d) for d in docs]


@router.post("/notifications/{note_id}/read")
def read_notification(note_id: str, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    result = get_db().notifications.update_one({"_id": note_id, "userId": user["_id"]}, {"$set": {"read": True}})
    if result.matched_count == 0:
        raise _err(404, "Notification not found", "not_found")
    return {"ok": True}


# --------------------------- staff: where they work ---------------------------

class Workplace(BaseModel):
    role: str
    hospitalId: str | None
    doctorIds: list[str]


def _hospital_for(profile: dict) -> str | None:
    db = get_db()
    if profile.get("hospitalId") and db.hospitals.find_one({"_id": profile["hospitalId"]}):
        return profile["hospitalId"]
    org = (profile.get("organization") or "").strip().casefold()
    if not org:
        return None
    for h in db.hospitals.find():
        if org in (h["name"]["en"].casefold(), h["name"]["bn"].casefold()):
            return h["_id"]
    return None


@router.get("/users/me/workplace", response_model=Workplace)
def my_workplace(authorization: str | None = Header(default=None)):
    """The doctors whose queue this staff member works with: a doctor -> themself; front desk / hospital
    admin -> every doctor of their hospital; anyone else -> none."""
    return _workplace(current_user(authorization))


def _workplace(user: dict) -> dict:
    role: Literal["patient", "doctor", "receptionist", "hospitalAdmin", "superAdmin"] = user["role"]
    db = get_db()
    if role == "doctor":
        doc = db.doctors.find_one({"userId": user["_id"]})
        return {"role": role, "hospitalId": doc.get("hospitalId") if doc else None,
                "doctorIds": [doc["_id"]] if doc else []}
    if role in ("receptionist", "hospitalAdmin"):
        hospital = _hospital_for(user.get("profile", {}))
        ids = [d["_id"] for d in db.doctors.find({"hospitalId": hospital}).sort("_id", 1) if bookable_doctor(d)] if hospital else []
        return {"role": role, "hospitalId": hospital, "doctorIds": ids}
    return {"role": role, "hospitalId": None, "doctorIds": []}
