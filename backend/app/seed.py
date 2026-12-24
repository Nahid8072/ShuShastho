"""Seeds the starting data into MongoDB. Safe to run on every start: it only adds what is missing.

- Catalog (hospitals with bed / ICU / NICU availability, departments, the 15 catalog doctors): inserted if missing, so older databases that only
  had 2 doctors get the full catalog too. Existing documents are left as they are.
- Dr. Karim's waiting room (serials 12-16, now serving 12): only on a fresh database.
- Ambulance services (ambulances.py): inserted if missing.
- Medicines, pharmacy stock lists and the demo patient's lab reports (care.py): inserted if missing.
  Ezaz's #17 is no longer pre-seeded: the first real booking for Dr. Karim on a day gets the next serial.
"""
from .ambulances import seed_ambulances
from .beds import seed_beds
from .care import seed_care
from .catalog import EVERY_DAY, DEPARTMENTS, DOCTOR_USERS, DOCTORS, HOSPITALS, ensure_doctor_for_user
from .db import get_db

# Patients already in Dr. Karim's waiting room (no date: they appear on every day's list).
_PATIENTS = [
    (12, "Rafiq Mia", "রফিক মিয়া", "01711000012", 58, True,
     "Blood pressure review · no new symptoms", "রক্তচাপ পর্যালোচনা · নতুন উপসর্গ নেই"),
    (13, "Sultana Begum", "সুলতানা বেগম", "01711000013", 41, True,
     "Cough 5 days, mild fever · Low risk", "৫ দিনের কাশি, হালকা জ্বর · কম ঝুঁকি"),
    (14, "Jahid Hasan", "জাহিদ হাসান", "01711000014", 29, True,
     "Lower back pain 2 weeks · Low risk", "২ সপ্তাহ ধরে কোমরে ব্যথা · কম ঝুঁকি"),
    (15, "Mitu Akter", "মিতু আক্তার", "01711000015", 24, True,
     "Skin itching and rash · Low risk", "ত্বকে চুলকানি ও ফুসকুড়ি · কম ঝুঁকি"),
    (16, "Anwar Hossain", "আনোয়ার হোসেন", "01711000016", 63, False,
     "Diabetes follow-up · sugar chart attached", "ডায়াবেটিস ফলো-আপ · সুগারের চার্ট সংযুক্ত"),
]

def queue_docs() -> list[dict]:
    return [
        {
            "_id": f"appt-demo-{serial}", "doctorId": "doctor-farhana",
            "chamberId": "dhaka-medicare-hospital-dhanmondi", "serialNumber": serial,
            "patientName": {"en": en, "bn": bn}, "phone": phone, "age": age,
            "summary": {"en": s_en, "bn": s_bn}, "checkedIn": checked, "noShow": False,
            "paymentMethod": "cash_at_chamber", "paymentStatus": "pay_at_chamber", "status": "upcoming",
        }
        for serial, en, bn, phone, age, checked, s_en, s_bn in _PATIENTS
    ]


def _insert_missing(collection, docs: list[dict]) -> int:
    added = 0
    for d in docs:
        fields = {k: v for k, v in d.items() if k != "_id"}
        result = collection.update_one({"_id": d["_id"]}, {"$setOnInsert": fields}, upsert=True)
        added += 1 if result.upserted_id is not None else 0
    return added


def _open_every_day(db) -> bool:
    """One-time migration: every doctor (catalog and signed up) sees patients every day for now."""
    if db.migrations.find_one({"_id": "every-day-2026-12"}):
        return False
    for doctor in db.doctors.find({}, {"chambers": 1}):
        chambers = [{**c, **EVERY_DAY} for c in doctor.get("chambers", [])]
        db.doctors.update_one({"_id": doctor["_id"]}, {"$set": {"chambers": chambers}})
    db.migrations.insert_one({"_id": "every-day-2026-12"})
    return True


def _mark_called(db) -> bool:
    """One-time migration: "done" used to mean "serial below now serving". Now patients can be called out of
    order (urgent priority), so rows that were already passed get calledAt and stay done."""
    if db.migrations.find_one({"_id": "called-at-2026-12"}):
        return False
    for state in db.queue_state.find({"nowServing": {"$gt": 0}}):
        day = state.get("date")
        rows = {"doctorId": state["_id"], "serialNumber": {"$lt": state["nowServing"]}, "calledAt": {"$exists": False}}
        rows["date"] = day if day else {"$exists": False}
        db.queue.update_many(rows, {"$set": {"calledAt": "before-priority"}})
    db.migrations.insert_one({"_id": "called-at-2026-12"})
    return True


def _drop_pharmacists(db) -> bool:
    """One-time migration: the pharmacist role was removed from the app. Delete pharmacist accounts (the seeded
    demo one and any that signed up) and their sessions. Patients' pharmacy reservations are kept."""
    if db.migrations.find_one({"_id": "no-pharmacist-2026-12"}):
        return False
    ids = [u["_id"] for u in db.users.find({"role": "pharmacist"}, {"_id": 1})]
    if ids:
        db.sessions.delete_many({"userId": {"$in": ids}})
        db.users.delete_many({"_id": {"$in": ids}})
    db.migrations.insert_one({"_id": "no-pharmacist-2026-12"})
    return True


def seed() -> bool:
    """Add missing starting data. Returns True if anything was added."""
    db = get_db()
    fresh = db.doctors.estimated_document_count() == 0
    added = _insert_missing(db.hospitals, HOSPITALS) + _insert_missing(db.departments, DEPARTMENTS)
    # Older databases have hospitals without bed availability: add it (existing figures are left as they are).
    for hospital in HOSPITALS:
        for field in ("beds", "emergency24h"):
            result = db.hospitals.update_one({"_id": hospital["_id"], field: {"$exists": False}}, {"$set": {field: hospital[field]}})
            added += result.modified_count
    # Older databases have doctor-farhana/doctor-tanvir without the full catalog fields: fill only the missing ones.
    for doctor in DOCTORS:
        existing = db.doctors.find_one({"_id": doctor["_id"]})
        if existing is None:
            db.doctors.insert_one(dict(doctor))
            added += 1
        else:
            missing = {k: v for k, v in doctor.items() if k != "_id" and k not in existing}
            if missing:
                db.doctors.update_one({"_id": doctor["_id"]}, {"$set": missing})
                added += 1
    for phone, doctor_id in DOCTOR_USERS.items():
        db.doctors.update_one({"_id": doctor_id}, {"$set": {"userId": phone}})
    for doctor in DOCTORS:
        start = 12 if doctor["_id"] == "doctor-farhana" else 0
        db.queue_state.update_one({"_id": doctor["_id"]}, {"$setOnInsert": {"nowServing": start}}, upsert=True)
    if fresh:
        db.queue.insert_many(queue_docs())
        added += 1
    added += seed_care(_insert_missing)
    added += seed_beds(_insert_missing)
    added += seed_ambulances(_insert_missing)
    # The old seed pre-booked the demo patient as #17 (demoSlot); that placeholder is no longer used.
    db.queue.delete_many({"demoSlot": True})
    # Doctors who signed up before sign-up created a bookable doctor: create it now.
    for user in db.users.find({"role": "doctor"}):
        ensure_doctor_for_user(user)
    added += 1 if _open_every_day(db) else 0
    added += 1 if _mark_called(db) else 0
    added += 1 if _drop_pharmacists(db) else 0
    return added > 0
