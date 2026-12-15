"""Clinical records after the booking, all stored in MongoDB.

- Prescriptions: the doctor's e-Rx from the consultation ("Send & finish"), linked to the appointment and to
  the patient's account. Medicines come from the `medicines` list (never from AI text).
- Pharmacies: per-medicine stock and price; the price and stock for a prescription are computed from them.
- Pharmacy orders: the patient reserves a prescription at one pharmacy; that pharmacy's pharmacist accepts
  (all / part) or rejects it and marks it ready.
- Recovery check-ins and lab reports of the signed-in patient.
- Front desk walk-ins, finishing a visit, the doctor's own visiting days/times, and the super admin overview.
"""
import uuid
from datetime import date as Date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Header
from pydantic import BaseModel, Field
from pymongo import ReturnDocument

from .accounts import current_user
from .catalog import bookable_doctor
from .clinic import (DEFAULT_FEE, UrgentReason, _err, _next_serial, _queue, _require_doctor_access, _require_staff,
                     _today, apply_priority)
from .db import get_db

router = APIRouter(prefix="/v1", tags=["care"])


def _loc(en: str, bn: str) -> dict:
    return {"en": en, "bn": bn}


# Medicines a doctor can prescribe (seeded; the database is the source after that).
MEDICINES = [
    {"_id": "paracetamol", "name": _loc("Paracetamol 500 mg", "প্যারাসিটামল ৫০০ মি.গ্রা."),
     "schedule": _loc("Morning · Noon · Night · 5 days", "সকাল · দুপুর · রাত · ৫ দিন"), "days": 5},
    {"_id": "ors", "name": _loc("ORS saline", "ওআরএস স্যালাইন"),
     "schedule": _loc("6 times a day · 3 days", "দিনে ৬ বার · ৩ দিন"), "days": 3},
    {"_id": "cetirizine", "name": _loc("Cetirizine 10 mg", "সেটিরিজিন ১০ মি.গ্রা."),
     "schedule": _loc("Night · 7 days", "রাত · ৭ দিন"), "days": 7},
    {"_id": "omeprazole", "name": _loc("Omeprazole 20 mg", "ওমিপ্রাজল ২০ মি.গ্রা."),
     "schedule": _loc("Before breakfast · 14 days", "নাস্তার আগে · ১৪ দিন"), "days": 14},
    {"_id": "amoxicillin", "name": _loc("Amoxicillin 500 mg", "অ্যামোক্সিসিলিন ৫০০ মি.গ্রা."),
     "schedule": _loc("Morning · Noon · Night · 7 days", "সকাল · দুপুর · রাত · ৭ দিন"), "days": 7},
    {"_id": "metformin", "name": _loc("Metformin 500 mg", "মেটফরমিন ৫০০ মি.গ্রা."),
     "schedule": _loc("After breakfast and dinner · 30 days", "নাস্তা ও রাতের খাবারের পরে · ৩০ দিন"), "days": 30},
]

TESTS = ["CBC", "NS1", "Urine R/E", "Blood sugar", "Lipid profile", "Chest X-ray"]

# Price (৳) of each medicine a pharmacy has in stock. A medicine that is missing is out of stock there.
PHARMACIES = [
    {"_id": "hospital", "name": _loc("Hospital Pharmacy", "হাসপাতাল ফার্মেসি"),
     "detail": _loc("Dhaka Medicare · Same building", "ঢাকা মেডিকেয়ার · একই ভবনে"),
     "stock": {"paracetamol": 60, "ors": 150, "cetirizine": 75, "omeprazole": 120, "amoxicillin": 210,
               "metformin": 180}},
    {"_id": "rahman", "name": _loc("Rahman Pharmacy, Dhanmondi", "রহমান ফার্মেসি, ধানমন্ডি"),
     "detail": _loc("0.6 km · Open until 11 PM", "০.৬ কি.মি. · খোলা রাত ১১টা পর্যন্ত"),
     "stock": {"paracetamol": 50, "ors": 140, "cetirizine": 70, "omeprazole": 110, "amoxicillin": 200}},
    {"_id": "seba", "name": _loc("Seba Pharmacy, Kalabagan", "সেবা ফার্মেসি, কলাবাগান"),
     "detail": _loc("1.4 km · Open until 10 PM", "১.৪ কি.মি. · খোলা রাত ১০টা পর্যন্ত"),
     "stock": {"paracetamol": 45, "ors": 145, "metformin": 170}},
]

# The demo patient's lab reports (fictional), seeded once so the Report screen has something to show.
DEMO_PATIENT = "01711000001"


def demo_reports(today: str) -> list[dict]:
    latest_day = (Date.fromisoformat(today) - timedelta(days=1)).isoformat()
    return [
        {"_id": "report-demo-1", "patientUserId": DEMO_PATIENT, "lab": "Niramoy Diagnostics",
         "title": _loc("CBC report", "সিবিসি রিপোর্ট"), "date": "2026-03-14", "viewed": True,
         "rows": [
             {"id": "platelets", "test": _loc("Platelets", "প্লেটলেট"), "result": 180000, "resultText": None,
              "normal": _loc("1.5–4.5 lakh", "১.৫–৪.৫ লাখ"), "status": "normal"},
             {"id": "wbc", "test": _loc("WBC", "ডব্লিউবিসি"), "result": 6500, "resultText": None,
              "normal": _loc("4,000–11,000", "৪,০০০–১১,০০০"), "status": "normal"},
         ],
         "summary": _loc("All results are in the normal range.", "সব ফলাফল স্বাভাবিক সীমার মধ্যে আছে।")},
        {"_id": "report-demo-2", "patientUserId": DEMO_PATIENT, "lab": "Niramoy Diagnostics",
         "title": _loc("CBC & NS1 report", "সিবিসি ও এনএস১ রিপোর্ট"), "date": latest_day, "viewed": False,
         "rows": [
             {"id": "platelets", "test": _loc("Platelets", "প্লেটলেট"), "result": 95000, "resultText": None,
              "normal": _loc("1.5–4.5 lakh", "১.৫–৪.৫ লাখ"), "status": "low"},
             {"id": "wbc", "test": _loc("WBC", "ডব্লিউবিসি"), "result": 3800, "resultText": None,
              "normal": _loc("4,000–11,000", "৪,০০০–১১,০০০"), "status": "low"},
             {"id": "hb", "test": _loc("Hemoglobin", "হিমোগ্লোবিন"), "result": 13.8, "resultText": None,
              "normal": _loc("13–17 g/dL", "১৩–১৭ g/dL"), "status": "normal"},
             {"id": "ns1", "test": _loc("NS1 antigen", "এনএস১ অ্যান্টিজেন"), "result": None,
              "resultText": _loc("Positive", "পজিটিভ"), "normal": _loc("Negative", "নেগেটিভ"), "status": "positive"},
         ],
         "summary": _loc(
             "Platelets are a little low (95,000). This can happen in dengue. Drink plenty of fluids — "
             "your doctor will review this report.",
             "প্লেটলেট কিছুটা কম (৯৫,০০০)। ডেঙ্গুতে এমন হতে পারে। প্রচুর পানি পান করুন — ডাক্তার রিপোর্টটি দেখবেন।")},
    ]


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _doctor_of(user: dict) -> dict:
    if user.get("role") != "doctor":
        raise _err(403, "Only doctors can do this", "forbidden")
    doctor = get_db().doctors.find_one({"userId": user["_id"]})
    if doctor is None:
        raise _err(409, "Your profile is not linked to a hospital and department yet", "doctor_not_linked")
    return doctor


def _medicines(ids: list[str]) -> list[dict]:
    docs = {m["_id"]: m for m in get_db().medicines.find({"_id": {"$in": ids}})}
    unknown = [i for i in ids if i not in docs]
    if unknown:
        raise _err(400, f"Unknown medicine: {', '.join(unknown)}", "medicine_unknown")
    return [{"id": i, "name": docs[i]["name"], "schedule": docs[i]["schedule"], "days": docs[i].get("days", 0)}
            for i in dict.fromkeys(ids)]


# --------------------------------- medicines ---------------------------------

@router.get("/medicines")
def list_medicines():
    return {"medicines": [{"id": m["_id"], "name": m["name"], "schedule": m["schedule"], "days": m.get("days", 0)}
                          for m in get_db().medicines.find().sort("_id", 1)],
            "tests": TESTS}


# ------------------------------- prescriptions -------------------------------

class PrescriptionIn(BaseModel):
    appointmentId: str
    diagnosis: str = Field(default="", max_length=300)
    medicineIds: list[str] = Field(default_factory=list, max_length=20)
    tests: list[str] = Field(default_factory=list, max_length=20)
    followUpDays: int | None = Field(default=None, ge=1, le=90)


def _rx_out(doc: dict) -> dict:
    return {
        "id": doc["_id"], "appointmentId": doc["appointmentId"], "doctorId": doc["doctorId"],
        "hospitalId": doc.get("hospitalId", ""), "date": doc["date"], "diagnosis": doc.get("diagnosis", _loc("", "")),
        "medicines": doc.get("medicines", []), "tests": doc.get("tests", []),
        "followUpDate": doc.get("followUpDate"), "courseDays": doc.get("courseDays", 0),
        "patientName": doc.get("patientName", _loc("", "")), "createdAt": doc.get("createdAt", ""),
    }


def _finish(appointment: dict):
    get_db().queue.update_one({"_id": appointment["_id"]}, {"$set": {"visitDone": True, "finishedAt": _now()}})


@router.post("/prescriptions", status_code=201)
def create_prescription(body: PrescriptionIn, authorization: str | None = Header(default=None)):
    """The doctor's e-prescription for one of their own appointments. Also finishes the visit."""
    user = current_user(authorization)
    doctor = _doctor_of(user)
    db = get_db()
    appt = db.queue.find_one({"_id": body.appointmentId})
    if appt is None or appt.get("doctorId") != doctor["_id"] or appt.get("status") == "cancelled":
        raise _err(404, "Appointment not found", "not_found")
    tests = [t.strip()[:60] for t in body.tests if t.strip()]
    diagnosis = body.diagnosis.strip()
    if not body.medicineIds and not tests and not diagnosis:
        raise _err(400, "Add a diagnosis, a medicine or a test", "prescription_empty")
    medicines = _medicines(body.medicineIds)
    day = _today()
    course = max([m["days"] for m in medicines] or [0])
    follow = body.followUpDays
    doc = {
        "_id": f"rx-{appt['_id']}", "appointmentId": appt["_id"], "doctorId": doctor["_id"],
        "hospitalId": doctor.get("hospitalId", ""), "patientUserId": appt.get("patientUserId"),
        "patientName": appt.get("patientName", _loc("", "")), "date": day,
        "diagnosis": _loc(diagnosis, diagnosis), "medicines": medicines, "tests": tests, "courseDays": course,
        "followUpDate": (Date.fromisoformat(day) + timedelta(days=follow)).isoformat() if follow else None,
        "createdAt": _now(),
    }
    # One prescription per visit: sending again replaces it.
    db.prescriptions.replace_one({"_id": doc["_id"]}, doc, upsert=True)
    _finish(appt)
    return _rx_out(doc)


def _own_rx(rx_id: str, user: dict) -> dict:
    doc = get_db().prescriptions.find_one({"_id": rx_id})
    if doc is None or doc.get("patientUserId") != user["_id"]:
        raise _err(404, "Prescription not found", "not_found")
    return doc


def _option(pharmacy: dict, medicines: list[dict]) -> dict:
    stock = pharmacy.get("stock", {})
    have = [m["id"] for m in medicines if m["id"] in stock]
    return {"id": pharmacy["_id"], "name": pharmacy["name"], "detail": pharmacy.get("detail", _loc("", "")),
            "price": sum(stock[i] for i in have), "inStock": len(have), "total": len(medicines),
            "missing": [m["id"] for m in medicines if m["id"] not in stock]}


@router.get("/prescriptions/{rx_id}/pharmacies")
def rx_pharmacies(rx_id: str, authorization: str | None = Header(default=None)):
    """Stock and price of this prescription at each pharmacy (from the pharmacies' own stock lists)."""
    rx = _own_rx(rx_id, current_user(authorization))
    return [_option(p, rx.get("medicines", [])) for p in get_db().pharmacies.find().sort("_id", 1)]


@router.post("/queue/{appointment_id}/finish")
def finish_visit(appointment_id: str, authorization: str | None = Header(default=None)):
    """The doctor ends a visit without a prescription."""
    user = current_user(authorization)
    _require_staff(user)
    db = get_db()
    appt = db.queue.find_one({"_id": appointment_id})
    if appt is None:
        raise _err(404, "Appointment not found", "not_found")
    if user["role"] == "doctor" and appt.get("doctorId") != _doctor_of(user)["_id"]:
        raise _err(404, "Appointment not found", "not_found")
    _require_doctor_access(user, appt["doctorId"])
    _finish(appt)
    return _queue(appt["doctorId"], appt.get("date", _today()), user)


# ------------------------------ pharmacy orders ------------------------------

OrderStatus = Literal["requested", "accepted", "partial", "rejected", "ready"]


class OrderIn(BaseModel):
    prescriptionId: str
    pharmacyId: str


class RespondIn(BaseModel):
    status: Literal["accepted", "partial", "rejected"]
    unavailableIds: list[str] = Field(default_factory=list)


def _order_out(doc: dict) -> dict:
    return {k: doc.get(k) for k in ("prescriptionId", "pharmacyId", "pharmacyName", "patientName", "phone",
                                    "medicines", "price", "status", "unavailableMedicineIds", "createdAt",
                                    "updatedAt")} | {"id": doc["_id"]}


@router.post("/pharmacy-orders", status_code=201)
def create_order(body: OrderIn, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    rx = _own_rx(body.prescriptionId, user)
    db = get_db()
    pharmacy = db.pharmacies.find_one({"_id": body.pharmacyId})
    if pharmacy is None:
        raise _err(404, "Pharmacy not found", "pharmacy_not_found")
    active = db.pharmacy_orders.find_one({"prescriptionId": rx["_id"], "status": {"$in": ["accepted", "partial", "ready"]}})
    if active:
        raise _err(409, "This prescription is already being prepared at a pharmacy", "order_in_progress")
    # A waiting request at another pharmacy is replaced by the new one.
    db.pharmacy_orders.update_many({"prescriptionId": rx["_id"], "status": "requested"},
                                   {"$set": {"status": "cancelled", "updatedAt": _now()}})
    option = _option(pharmacy, rx.get("medicines", []))
    profile = user.get("profile", {})
    doc = {
        "_id": f"order-{uuid.uuid4().hex[:10]}", "prescriptionId": rx["_id"], "patientUserId": user["_id"],
        "patientName": rx.get("patientName") or _loc(profile.get("name", ""), profile.get("name", "")),
        "phone": profile.get("phone", user["_id"]), "pharmacyId": pharmacy["_id"], "pharmacyName": pharmacy["name"],
        "medicines": rx.get("medicines", []), "price": option["price"], "status": "requested",
        "unavailableMedicineIds": option["missing"], "createdAt": _now(), "updatedAt": _now(),
    }
    db.pharmacy_orders.insert_one(doc)
    return _order_out(doc)


def _pharmacy_for(user: dict) -> dict | None:
    if user.get("role") != "pharmacist":
        raise _err(403, "Only pharmacists can do this", "forbidden")
    profile = user.get("profile", {})
    db = get_db()
    if profile.get("pharmacyId"):
        found = db.pharmacies.find_one({"_id": profile["pharmacyId"]})
        if found:
            return found
    org = (profile.get("organization") or "").strip().casefold()
    if not org:
        return None
    for p in db.pharmacies.find():
        if org in (p["name"]["en"].casefold(), p["name"]["bn"].casefold()):
            return p
    return None


@router.get("/pharmacy/orders")
def pharmacy_orders(authorization: str | None = Header(default=None)):
    """The pharmacist's own pharmacy and its open and recent orders (newest first)."""
    pharmacy = _pharmacy_for(current_user(authorization))
    if pharmacy is None:
        return {"pharmacy": None, "orders": []}
    docs = get_db().pharmacy_orders.find({"pharmacyId": pharmacy["_id"], "status": {"$ne": "cancelled"}}) \
        .sort("createdAt", -1).limit(50)
    return {"pharmacy": {"id": pharmacy["_id"], "name": pharmacy["name"]}, "orders": [_order_out(d) for d in docs]}


def _pharmacist_order(order_id: str, user: dict) -> dict:
    pharmacy = _pharmacy_for(user)
    doc = get_db().pharmacy_orders.find_one({"_id": order_id})
    if doc is None or pharmacy is None or doc["pharmacyId"] != pharmacy["_id"]:
        raise _err(404, "Order not found", "not_found")
    return doc


@router.post("/pharmacy-orders/{order_id}/respond")
def respond_order(order_id: str, body: RespondIn, authorization: str | None = Header(default=None)):
    doc = _pharmacist_order(order_id, current_user(authorization))
    if doc["status"] != "requested":
        raise _err(409, "This order was already answered", "order_answered")
    ids = [m["id"] for m in doc.get("medicines", [])]
    stock = (get_db().pharmacies.find_one({"_id": doc["pharmacyId"]}) or {}).get("stock", {})
    status = body.status
    unavailable: list[str] = []
    if status == "partial":
        unavailable = [i for i in dict.fromkeys(body.unavailableIds) if i in ids]
        if not unavailable:
            status = "accepted"  # nothing missing: a full accept
        elif len(unavailable) == len(ids):
            status = "rejected"
    price = sum(stock.get(i, 0) for i in ids if i not in unavailable)
    doc = get_db().pharmacy_orders.find_one_and_update(
        {"_id": order_id, "status": "requested"},
        {"$set": {"status": status, "unavailableMedicineIds": unavailable, "price": price, "updatedAt": _now()}},
        return_document=ReturnDocument.AFTER)
    if doc is None:
        raise _err(409, "This order was already answered", "order_answered")
    return _order_out(doc)


@router.post("/pharmacy-orders/{order_id}/ready")
def order_ready(order_id: str, authorization: str | None = Header(default=None)):
    _pharmacist_order(order_id, current_user(authorization))
    doc = get_db().pharmacy_orders.find_one_and_update(
        {"_id": order_id, "status": {"$in": ["accepted", "partial"]}},
        {"$set": {"status": "ready", "updatedAt": _now()}}, return_document=ReturnDocument.AFTER)
    if doc is None:
        raise _err(409, "Only an accepted order can be marked ready", "order_not_accepted")
    return _order_out(doc)


# --------------------------------- check-ins ---------------------------------

RED_FLAG_TEMP_F = 103.0


class CheckInIn(BaseModel):
    prescriptionId: str | None = None
    mood: Literal["better", "same", "worse"]
    tempF: float = Field(ge=90, le=110)
    symptoms: list[Literal["belly", "bleeding", "vomiting", "weakness"]] = Field(default_factory=list)
    tookMeds: bool


def _checkin_out(doc: dict) -> dict:
    return {k: doc.get(k) for k in ("prescriptionId", "date", "day", "mood", "tempF", "symptoms", "tookMeds",
                                    "redFlag", "createdAt")} | {"id": doc["_id"]}


@router.post("/checkins", status_code=201)
def create_checkin(body: CheckInIn, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    today = _today()
    day = None
    if body.prescriptionId:
        rx = _own_rx(body.prescriptionId, user)
        day = (Date.fromisoformat(today) - Date.fromisoformat(rx["date"])).days + 1
    doc = {
        "_id": f"checkin-{uuid.uuid4().hex[:10]}", "patientUserId": user["_id"], "prescriptionId": body.prescriptionId,
        "date": today, "day": day, "mood": body.mood, "tempF": body.tempF, "symptoms": list(dict.fromkeys(body.symptoms)),
        "tookMeds": body.tookMeds, "redFlag": bool(body.symptoms) or body.tempF >= RED_FLAG_TEMP_F,
        "createdAt": _now(),
    }
    get_db().checkins.insert_one(doc)
    return _checkin_out(doc)


# ---------------------------------- reports ----------------------------------

def _report_out(doc: dict) -> dict:
    return {"id": doc["_id"], "lab": doc.get("lab", ""), "title": doc.get("title", _loc("", "")),
            "date": doc.get("date", ""), "rows": doc.get("rows", []), "summary": doc.get("summary"),
            "viewed": bool(doc.get("viewed")), "sharedWithDoctorId": doc.get("sharedWithDoctorId")}


def _own_report(report_id: str, user: dict) -> dict:
    doc = get_db().reports.find_one({"_id": report_id})
    if doc is None or doc.get("patientUserId") != user["_id"]:
        raise _err(404, "Report not found", "not_found")
    return doc


@router.post("/reports/{report_id}/viewed")
def report_viewed(report_id: str, authorization: str | None = Header(default=None)):
    _own_report(report_id, current_user(authorization))
    doc = get_db().reports.find_one_and_update({"_id": report_id}, {"$set": {"viewed": True}},
                                               return_document=ReturnDocument.AFTER)
    return _report_out(doc)


@router.post("/reports/{report_id}/share")
def share_report(report_id: str, authorization: str | None = Header(default=None)):
    """Shares the report with the doctor of the patient's latest prescription (or latest booking)."""
    user = current_user(authorization)
    _own_report(report_id, user)
    db = get_db()
    latest = next(iter(db.prescriptions.find({"patientUserId": user["_id"]}).sort("createdAt", -1).limit(1)), None) \
        or next(iter(db.queue.find({"patientUserId": user["_id"], "status": {"$ne": "cancelled"}})
                     .sort("date", -1).limit(1)), None)
    if latest is None:
        raise _err(409, "You have no doctor to share this with yet. Book a visit first.", "no_doctor")
    doc = db.reports.find_one_and_update(
        {"_id": report_id}, {"$set": {"sharedWithDoctorId": latest["doctorId"], "sharedAt": _now()}},
        return_document=ReturnDocument.AFTER)
    return _report_out(doc)


# ------------------------------ patient records ------------------------------

@router.get("/records/mine")
def my_records(authorization: str | None = Header(default=None)):
    """Everything after the booking for the signed-in patient, newest first (the timeline is built from it)."""
    user = current_user(authorization)
    db = get_db()
    me = {"patientUserId": user["_id"]}
    return {
        "prescriptions": [_rx_out(d) for d in db.prescriptions.find(me).sort("createdAt", -1)],
        "orders": [_order_out(d) for d in db.pharmacy_orders.find({**me, "status": {"$ne": "cancelled"}})
                   .sort("createdAt", -1)],
        "checkins": [_checkin_out(d) for d in db.checkins.find(me).sort("createdAt", -1)],
        "reports": [_report_out(d) for d in db.reports.find(me).sort("date", -1)],
    }


# --------------------------------- walk-ins ---------------------------------

class WalkInIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    phone: str = Field(default="", max_length=20)
    age: int = Field(default=0, ge=0, le=130)
    reason: str = Field(default="", max_length=300)
    # Set when the patient must be seen before the others (urgent priority).
    urgentReason: UrgentReason | None = None


@router.post("/queue/{doctor_id}/walk-in", status_code=201)
def walk_in(doctor_id: str, body: WalkInIn, authorization: str | None = Header(default=None)):
    """Front desk registers a walk-in for today: next serial, already checked in. Linked to the patient's
    account when one exists for that phone number."""
    user = current_user(authorization)
    _require_staff(user)
    db = get_db()
    doctor = db.doctors.find_one({"_id": doctor_id})
    if doctor is None or not bookable_doctor(doctor):
        raise _err(404, "Doctor not found", "doctor_not_found")
    _require_doctor_access(user, doctor_id)
    name = body.name.strip()
    if not name:
        raise _err(400, "Patient name is required", "patient_name_required")
    day = _today()
    phone = "".join(ch for ch in body.phone if ch.isdigit())
    account = db.users.find_one({"_id": phone, "role": "patient"}) if phone else None
    reason = body.reason.strip()
    serial = _next_serial(doctor_id, day)
    doc = {
        "_id": f"appt-{doctor_id}-{day}-{serial}", "doctorId": doctor_id,
        "chamberId": (doctor.get("chambers") or [{}])[0].get("chamberId", ""),
        "hospitalId": doctor.get("hospitalId", ""), "departmentId": doctor.get("departmentId", ""),
        "serialNumber": serial, "date": day, "time": None, "walkIn": True,
        "patientUserId": account["_id"] if account else None,
        "patientName": _loc(name, name), "phone": phone, "age": body.age,
        "summary": _loc(reason or "Walk-in visit", reason or "ওয়াক-ইন ভিজিট"), "reason": reason,
        "checkedIn": True, "noShow": False, "status": "upcoming",
        "paymentMethod": "cash_at_chamber", "paymentStatus": "pay_at_chamber",
        "amount": doctor.get("fee", DEFAULT_FEE), "createdAt": _now(),
    }
    db.queue.insert_one(doc)
    queue = apply_priority(doc["_id"], body.urgentReason, "", user) if body.urgentReason else _queue(doctor_id, day, user)
    return {"serialNumber": serial, "appointmentId": doc["_id"], "queue": queue}


# ------------------------------ doctor schedule ------------------------------

DAY_NAMES = {"en": ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
             "bn": ["রবি", "সোম", "মঙ্গল", "বুধ", "বৃহ", "শুক্র", "শনি"]}
WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5]  # Bangladesh week starts on Saturday


class ScheduleIn(BaseModel):
    weekdays: list[int] = Field(min_length=1, max_length=7)
    slotTimes: list[str] = Field(min_length=1, max_length=24)
    fee: int | None = Field(default=None, ge=0, le=100000)


def _days_label(weekdays: list[int]) -> dict:
    ordered = [d for d in WEEK_ORDER if d in weekdays]
    return {lang: ", ".join(names[d] for d in ordered) for lang, names in DAY_NAMES.items()}


@router.put("/doctors/me/schedule")
def save_schedule(body: ScheduleIn, authorization: str | None = Header(default=None)):
    """The signed-in doctor's visiting days, times and fee. Existing bookings are kept."""
    doctor = _doctor_of(current_user(authorization))
    weekdays = sorted(set(body.weekdays))
    if any(d < 0 or d > 6 for d in weekdays):
        raise _err(400, "Invalid weekday", "weekday_invalid")
    times = []
    for value in body.slotTimes:
        try:
            times.append(datetime.strptime(value, "%H:%M").strftime("%H:%M"))
        except ValueError:
            raise _err(400, f"Invalid time: {value}", "time_invalid")
    times = sorted(set(times))
    chambers = doctor.get("chambers") or []
    if not chambers:
        raise _err(409, "Your profile is not linked to a hospital yet", "doctor_not_linked")
    chambers = [{**chambers[0], "weekdays": weekdays, "days": _days_label(weekdays)}, *chambers[1:]]
    fields: dict = {"chambers": chambers, "slotTimes": times}
    if body.fee is not None:
        fields["fee"] = body.fee
    doc = get_db().doctors.find_one_and_update({"_id": doctor["_id"]}, {"$set": fields},
                                               return_document=ReturnDocument.AFTER)
    return {**{k: v for k, v in doc.items() if k not in ("_id", "userId")}, "id": doc["_id"]}


# ------------------------------- super admin -------------------------------

def _require_super(user: dict):
    if user.get("role") != "superAdmin":
        raise _err(403, "Only the platform admin can do this", "forbidden")


@router.get("/admin/overview")
def admin_overview(authorization: str | None = Header(default=None)):
    """Live platform figures from the database."""
    _require_super(current_user(authorization))
    db = get_db()
    today = _today()
    doctors = [d for d in db.doctors.find() if bookable_doctor(d)]
    hospitals = []
    for h in db.hospitals.find().sort("_id", 1):
        hospitals.append({
            "id": h["_id"], "name": h["name"], "approved": h.get("approved", True),
            "doctors": sum(1 for d in doctors if d.get("hospitalId") == h["_id"]),
            "patientsToday": db.queue.count_documents({"hospitalId": h["_id"], "date": today,
                                                       "status": {"$ne": "cancelled"}}),
        })
    return {
        "totals": {"hospitals": len(hospitals), "doctors": len(doctors),
                   "patients": db.users.count_documents({"role": "patient"}),
                   "aiChatsToday": db.conversations.count_documents({"day": today})},
        "hospitals": hospitals,
    }


@router.post("/admin/hospitals/{hospital_id}/approve")
def approve_hospital(hospital_id: str, authorization: str | None = Header(default=None)):
    _require_super(current_user(authorization))
    result = get_db().hospitals.update_one({"_id": hospital_id}, {"$set": {"approved": True}})
    if result.matched_count == 0:
        raise _err(404, "Hospital not found", "not_found")
    return admin_overview(authorization)


# ------------------------------------ seed ------------------------------------

def seed_care(insert_missing) -> int:
    """Medicines, pharmacy stock and the demo patient's reports. Only adds what is missing."""
    db = get_db()
    added = insert_missing(db.medicines, MEDICINES) + insert_missing(db.pharmacies, PHARMACIES)
    # Older databases have pharmacies with one fixed price: give them the stock list.
    for p in PHARMACIES:
        db.pharmacies.update_one({"_id": p["_id"], "stock": {"$exists": False}},
                                 {"$set": {"stock": p["stock"], "detail": p["detail"]},
                                  "$unset": {"price": "", "inStock": "", "missing": ""}})
    added += insert_missing(db.reports, demo_reports(_today()))
    return added
