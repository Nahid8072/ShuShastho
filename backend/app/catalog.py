"""Catalog: hospitals, departments and doctors (MongoDB), plus slot availability.

The starting catalog below is seeded into MongoDB (see seed.py). After that the database is the only
source: doctors who sign up are added by `ensure_doctor_for_user` and appear here like any other doctor.
"""
import re
from datetime import date as Date

from fastapi import APIRouter, HTTPException, Query

from .db import get_db

router = APIRouter(prefix="/v1", tags=["catalog"])

SAT_THU = {"weekdays": [6, 0, 1, 2, 3, 4], "days": {"en": "Sat – Thu", "bn": "শনি – বৃহ"}}
SUN_THU = {"weekdays": [0, 1, 2, 3, 4], "days": {"en": "Sun – Thu", "bn": "রবি – বৃহ"}}
# For now every doctor sees patients every day (so a booking for "today" always works while testing).
# The per-doctor schedules above stay in the specs; doctors can still change theirs in "Edit visiting hours".
EVERY_DAY = {"weekdays": [0, 1, 2, 3, 4, 5, 6], "days": {"en": "Every day", "bn": "প্রতিদিন"}}
MORNING = ["10:00", "10:30", "11:00", "11:30", "12:00", "12:30"]
EVENING = ["17:00", "17:30", "18:00", "18:30", "19:00", "19:30"]

# Bed availability (fictional demo figures) for the emergency bed finder: per bed type, total and free now.
# total 0 = the hospital has no such unit. Types: general ward, cabin, ICU, CCU (cardiac), NICU (newborn).
BED_TYPES = ["general", "cabin", "icu", "ccu", "nicu"]

HOSPITALS = [
    {"_id": "dhaka-medicare", "name": {"en": "Dhaka Medicare Hospital, Dhanmondi", "bn": "ঢাকা মেডিকেয়ার হাসপাতাল, ধানমন্ডি"},
     "area": {"en": "Dhanmondi, Dhaka", "bn": "ধানমন্ডি, ঢাকা"},
     "address": {"en": "Road 27, Dhanmondi", "bn": "রোড ২৭, ধানমন্ডি"}, "lat": 23.7465, "lng": 90.376,
     "emergency24h": True, "beds": {"general": {"total": 120, "available": 14}, "cabin": {"total": 40, "available": 3}, "icu": {"total": 16, "available": 2}, "ccu": {"total": 10, "available": 1}, "nicu": {"total": 12, "available": 0}}},
    {"_id": "city-care", "name": {"en": "City Care Clinic, Mirpur", "bn": "সিটি কেয়ার ক্লিনিক, মিরপুর"},
     "area": {"en": "Mirpur 10, Dhaka", "bn": "মিরপুর ১০, ঢাকা"},
     "address": {"en": "Section 10, Mirpur", "bn": "সেকশন ১০, মিরপুর"}, "lat": 23.8069, "lng": 90.3687,
     "emergency24h": True, "beds": {"general": {"total": 60, "available": 9}, "cabin": {"total": 20, "available": 5}, "icu": {"total": 6, "available": 0}, "ccu": {"total": 0, "available": 0}, "nicu": {"total": 8, "available": 3}}},
    {"_id": "niramoy", "name": {"en": "Niramoy Health Centre, Mohammadpur", "bn": "নিরাময় হেলথ সেন্টার, মোহাম্মদপুর"},
     "area": {"en": "Mohammadpur, Dhaka", "bn": "মোহাম্মদপুর, ঢাকা"},
     "address": {"en": "Town Hall Road, Mohammadpur", "bn": "টাউন হল রোড, মোহাম্মদপুর"}, "lat": 23.764, "lng": 90.3586,
     "emergency24h": True, "beds": {"general": {"total": 45, "available": 6}, "cabin": {"total": 12, "available": 2}, "icu": {"total": 4, "available": 1}, "ccu": {"total": 0, "available": 0}, "nicu": {"total": 0, "available": 0}}},
    # A real hospital (name and address are real); its doctors, fees and bed figures below are fictional demo data.
    {"_id": "birdem", "name": {"en": "BIRDEM General Hospital, Shahbag", "bn": "বারডেম জেনারেল হাসপাতাল, শাহবাগ"},
     "area": {"en": "Shahbag, Dhaka", "bn": "শাহবাগ, ঢাকা"},
     "address": {"en": "122 Kazi Nazrul Islam Avenue, Shahbag", "bn": "১২২ কাজী নজরুল ইসলাম এভিনিউ, শাহবাগ"},
     "lat": 23.7386, "lng": 90.3960,
     "emergency24h": True, "beds": {"general": {"total": 300, "available": 21}, "cabin": {"total": 80, "available": 6}, "icu": {"total": 20, "available": 2}, "ccu": {"total": 12, "available": 1}, "nicu": {"total": 0, "available": 0}}},
]

DEPARTMENTS = [
    {"_id": "medicine", "name": {"en": "Medicine", "bn": "মেডিসিন"}},
    {"_id": "cardiology", "name": {"en": "Cardiology", "bn": "হৃদরোগ"}},
    {"_id": "gynaecology", "name": {"en": "Gynaecology", "bn": "গাইনি"}},
    {"_id": "paediatrics", "name": {"en": "Paediatrics", "bn": "শিশু"}},
    {"_id": "dermatology", "name": {"en": "Dermatology", "bn": "চর্মরোগ"}},
    {"_id": "orthopaedics", "name": {"en": "Orthopaedics", "bn": "অর্থোপেডিক্স"}},
    {"_id": "psychiatry", "name": {"en": "Psychiatry", "bn": "মানসিক স্বাস্থ্য"}},
]

SPECIALTY = {
    "medicine": {"en": "Medicine Specialist", "bn": "মেডিসিন বিশেষজ্ঞ"},
    "cardiology": {"en": "Cardiology Specialist", "bn": "হৃদরোগ বিশেষজ্ঞ"},
    "gynaecology": {"en": "Gynaecologist", "bn": "গাইনি বিশেষজ্ঞ"},
    "paediatrics": {"en": "Child Specialist", "bn": "শিশু বিশেষজ্ঞ"},
    "dermatology": {"en": "Skin Specialist", "bn": "চর্মরোগ বিশেষজ্ঞ"},
    "orthopaedics": {"en": "Orthopaedic Surgeon", "bn": "অর্থোপেডিক সার্জন"},
    "psychiatry": {"en": "Psychiatrist", "bn": "মানসিক রোগ বিশেষজ্ঞ"},
}

# id, en, bn, initials, department, hospital, degrees en/bn, rating, fee, room en/bn, schedule, times
_SPECS = [
    ("doctor-farhana", "Dr. Karim", "ডা. করিম", ("K", "ক"), "medicine", "dhaka-medicare",
     "MBBS, FCPS (Medicine)", "এমবিবিএস, এফসিপিএস (মেডিসিন)", 4.9, 800, ("Room 304", "রুম ৩০৪"), SAT_THU,
     ["10:30", "11:00", "11:30", "12:00"]),
    ("doctor-imran", "Dr. Imran Hossain", "ডা. ইমরান হোসেন", ("IH", "ই"), "medicine", "city-care",
     "MBBS, MD (Medicine)", "এমবিবিএস, এমডি (মেডিসিন)", 4.7, 600, ("Room 12", "রুম ১২"), SUN_THU, EVENING),
    ("doctor-shirin", "Dr. Shirin Sultana", "ডা. শিরিন সুলতানা", ("SS", "শি"), "medicine", "niramoy",
     "MBBS, BCS (Health)", "এমবিবিএস, বিসিএস (স্বাস্থ্য)", 4.6, 500, ("Room 5", "রুম ৫"), SAT_THU, MORNING),
    ("doctor-tanvir", "Dr. Tanvir Karim", "ডা. তানভীর করিম", ("TK", "তা"), "cardiology", "dhaka-medicare",
     "MBBS, MD (Cardiology)", "এমবিবিএস, এমডি (কার্ডিওলজি)", 4.8, 1000, ("Room 410", "রুম ৪১০"), SAT_THU,
     ["12:00", "12:30", "13:00", "13:30"]),
    ("doctor-aminul", "Dr. Aminul Islam", "ডা. আমিনুল ইসলাম", ("AI", "আ"), "cardiology", "city-care",
     "MBBS, FCPS (Cardiology)", "এমবিবিএস, এফসিপিএস (কার্ডিওলজি)", 4.8, 1200, ("Room 21", "রুম ২১"), SUN_THU, EVENING),
    ("doctor-nusrat", "Dr. Nusrat Jahan", "ডা. নুসরাত জাহান", ("NJ", "নু"), "gynaecology", "dhaka-medicare",
     "MBBS, FCPS (Gynaecology)", "এমবিবিএস, এফসিপিএস (গাইনি)", 4.9, 900, ("Room 215", "রুম ২১৫"), SAT_THU, MORNING),
    ("doctor-rokeya", "Dr. Rokeya Begum", "ডা. রোকেয়া বেগম", ("RB", "রো"), "gynaecology", "niramoy",
     "MBBS, DGO", "এমবিবিএস, ডিজিও", 4.7, 700, ("Room 8", "রুম ৮"), SAT_THU, EVENING),
    ("doctor-mahbub", "Dr. Mahbub Alam", "ডা. মাহবুব আলম", ("MA", "মা"), "paediatrics", "city-care",
     "MBBS, DCH", "এমবিবিএস, ডিসিএইচ", 4.8, 700, ("Room 15", "রুম ১৫"), SAT_THU, MORNING),
    ("doctor-tasnim", "Dr. Tasnim Rahman", "ডা. তাসনিম রহমান", ("TR", "তা"), "paediatrics", "dhaka-medicare",
     "MBBS, FCPS (Paediatrics)", "এমবিবিএস, এফসিপিএস (শিশু)", 4.9, 800, ("Room 118", "রুম ১১৮"), SUN_THU, EVENING),
    ("doctor-sabbir", "Dr. Sabbir Ahmed", "ডা. সাব্বির আহমেদ", ("SA", "সা"), "paediatrics", "niramoy",
     "MBBS, DCH", "এমবিবিএস, ডিসিএইচ", 4.5, 500, ("Room 3", "রুম ৩"), SAT_THU, MORNING),
    ("doctor-lamia", "Dr. Lamia Haque", "ডা. লামিয়া হক", ("LH", "লা"), "dermatology", "city-care",
     "MBBS, MD (Dermatology)", "এমবিবিএস, এমডি (চর্মরোগ)", 4.8, 800, ("Room 30", "রুম ৩০"), SUN_THU, EVENING),
    ("doctor-arif", "Dr. Arif Chowdhury", "ডা. আরিফ চৌধুরী", ("AC", "আ"), "dermatology", "dhaka-medicare",
     "MBBS, DDV", "এমবিবিএস, ডিডিভি", 4.6, 900, ("Room 207", "রুম ২০৭"), SAT_THU, MORNING),
    ("doctor-kamrul", "Dr. Kamrul Hasan", "ডা. কামরুল হাসান", ("KH", "কা"), "orthopaedics", "dhaka-medicare",
     "MBBS, MS (Orthopaedics)", "এমবিবিএস, এমএস (অর্থোপেডিক্স)", 4.8, 1000, ("Room 502", "রুম ৫০২"), SAT_THU, EVENING),
    ("doctor-delwar", "Dr. Delwar Hossain", "ডা. দেলোয়ার হোসেন", ("DH", "দে"), "orthopaedics", "niramoy",
     "MBBS, D-Ortho", "এমবিবিএস, ডি-অর্থো", 4.5, 600, ("Room 9", "রুম ৯"), SAT_THU, MORNING),
    ("doctor-mizanur", "Dr. Mizanur Rahman", "ডা. মিজানুর রহমান", ("MR", "মি"), "orthopaedics", "city-care",
     "MBBS, FCPS (Orthopaedics)", "এমবিবিএস, এফসিপিএস (অর্থোপেডিক্স)", 4.7, 900, ("Room 40", "রুম ৪০"), SUN_THU, EVENING),
    ("doctor-nazia", "Dr. Nazia Karim", "ডা. নাজিয়া করিম", ("NK", "না"), "psychiatry", "dhaka-medicare",
     "MBBS, FCPS (Psychiatry)", "এমবিবিএস, এফসিপিএস (মনোরোগ)", 4.8, 1000, ("Room 312", "রুম ৩১২"), SUN_THU, EVENING),
    ("doctor-rafiq", "Dr. Rafiqul Bari", "ডা. রফিকুল বারী", ("RB", "র"), "psychiatry", "niramoy",
     "MBBS, MD (Psychiatry)", "এমবিবিএস, এমডি (মনোরোগ)", 4.6, 700, ("Room 11", "রুম ১১"), SAT_THU, MORNING),
    # BIRDEM (fictional doctors).
    ("doctor-rehana", "Dr. Rehana Parvin", "ডা. রেহানা পারভীন", ("RP", "রে"), "medicine", "birdem",
     "MBBS, FCPS (Medicine), CCD (Diabetology)", "এমবিবিএস, এফসিপিএস (মেডিসিন), সিসিডি (ডায়াবেটোলজি)", 4.8, 1000,
     ("Room 610", "রুম ৬১০"), SAT_THU, MORNING),
    ("doctor-saiful", "Dr. Saiful Islam", "ডা. সাইফুল ইসলাম", ("SI", "সা"), "cardiology", "birdem",
     "MBBS, MD (Cardiology)", "এমবিবিএস, এমডি (কার্ডিওলজি)", 4.7, 1200, ("Room 714", "রুম ৭১৪"), SUN_THU, EVENING),
    ("doctor-farida", "Dr. Farida Yasmin", "ডা. ফরিদা ইয়াসমিন", ("FY", "ফ"), "gynaecology", "birdem",
     "MBBS, FCPS (Gynaecology)", "এমবিবিএস, এফসিপিএস (গাইনি)", 4.8, 1000, ("Room 518", "রুম ৫১৮"), SAT_THU, MORNING),
]

# The demo doctor keeps the chamber id the app and older databases already use.
_CHAMBER_IDS = {"doctor-farhana": "dhaka-medicare-hospital-dhanmondi"}


def _doctor(spec) -> dict:
    did, en, bn, init, dept, hospital, deg_en, deg_bn, rating, fee, room, _schedule, times = spec
    return {
        "_id": did, "name": {"en": en, "bn": bn}, "initials": {"en": init[0], "bn": init[1]},
        "specialty": SPECIALTY[dept], "degrees": {"en": deg_en, "bn": deg_bn}, "rating": rating, "fee": fee,
        "hospitalId": hospital, "departmentId": dept,
        "chambers": [{"hospitalId": hospital, "chamberId": _CHAMBER_IDS.get(did, f"{hospital}-{did}"),
                      "room": {"en": room[0], "bn": room[1]}, **EVERY_DAY}],
        "slotTimes": times,
    }


DOCTORS = [_doctor(spec) for spec in _SPECS]
# Seeded demo accounts that are doctors in the catalog (phone -> doctor id).
DOCTOR_USERS = {"01711000002": "doctor-farhana"}


def _out(doc: dict) -> dict:
    return {**{k: v for k, v in doc.items() if k not in ("_id", "userId")}, "id": doc["_id"]}


def bookable_doctor(doc: dict) -> bool:
    """Listed and bookable: linked to a hospital + department, has a schedule, and not deactivated by the admin."""
    return bool(doc.get("hospitalId") and doc.get("departmentId") and doc.get("chambers") and doc.get("slotTimes")
                and doc.get("active", True) is not False)


def _err(status: int, message: str, code: str | None = None):
    error = {"message": message}
    if code:
        error["code"] = code
    return HTTPException(status, detail={"error": error})


@router.get("/hospitals")
def list_hospitals():
    return [_out(h) for h in get_db().hospitals.find().sort("_id", 1)]


@router.get("/departments")
def list_departments():
    order = [d["_id"] for d in DEPARTMENTS]
    docs = list(get_db().departments.find())
    docs.sort(key=lambda d: order.index(d["_id"]) if d["_id"] in order else len(order))
    return [_out(d) for d in docs]


@router.get("/doctors")
def list_doctors(hospitalId: str | None = None, departmentId: str | None = None):
    query: dict = {}
    if hospitalId:
        query["hospitalId"] = hospitalId
    if departmentId:
        query["departmentId"] = departmentId
    return [_out(d) for d in get_db().doctors.find(query).sort("_id", 1) if bookable_doctor(d)]


@router.get("/doctors/{doctor_id}")
def get_doctor(doctor_id: str):
    doc = get_db().doctors.find_one({"_id": doctor_id})
    if doc is None:
        raise _err(404, "Doctor not found", "doctor_not_found")
    return _out(doc)


@router.get("/doctors/{doctor_id}/slots")
def list_slots(doctor_id: str, date: str = Query(pattern=r"^\d{4}-\d{2}-\d{2}$")):
    """The doctor's visiting times on `date`; a time already booked (not cancelled) is unavailable."""
    db = get_db()
    doc = db.doctors.find_one({"_id": doctor_id})
    if doc is None:
        raise _err(404, "Doctor not found", "doctor_not_found")
    try:
        weekday = (Date.fromisoformat(date).weekday() + 1) % 7  # Python Monday=0 -> JS Sunday=0
    except ValueError:
        raise _err(400, "Invalid date", "date_invalid")
    open_days = (doc.get("chambers") or [{}])[0].get("weekdays")
    if open_days is not None and weekday not in open_days:
        return []
    taken = {a.get("time") for a in db.queue.find(
        {"doctorId": doctor_id, "date": date, "status": {"$ne": "cancelled"}}, {"time": 1})}
    return [{"time": t, "available": t not in taken} for t in doc.get("slotTimes", [])]


# ------------------------- doctors who sign up -------------------------

def _initials(name: str) -> str:
    words = [w for w in re.sub(r"^(dr\.?|ডা\.?)\s*", "", name.strip(), flags=re.I).split() if w]
    return "".join(w[0] for w in words[:2]).upper() or "Dr"


def ensure_doctor_for_user(user: dict) -> str | None:
    """Create or update the bookable doctor for a doctor account. Returns the doctor id, or None when the
    profile does not say yet where they work (hospital + department)."""
    if user.get("role") != "doctor":
        return None
    profile = user.get("profile", {})
    if profile.get("approval", "approved") != "approved":
        return None  # a doctor waiting for approval is not bookable yet
    db = get_db()
    existing = db.doctors.find_one({"userId": user["_id"]})
    doctor_id = existing["_id"] if existing else DOCTOR_USERS.get(user["_id"], f"doctor-{user['_id']}")
    hospital_id, dept = profile.get("hospitalId", ""), profile.get("departmentId", "")
    if not hospital_id or not dept or db.hospitals.find_one({"_id": hospital_id}) is None:
        return existing["_id"] if existing else None
    name = profile.get("name", "").strip()
    try:
        fee = int(str(profile.get("fee", "")).strip() or 0)
    except ValueError:
        fee = 0
    degrees = profile.get("degrees", "").strip()
    current = db.doctors.find_one({"_id": doctor_id}) or {}
    fields: dict = {
        "userId": user["_id"],
        "specialty": SPECIALTY.get(dept, {"en": dept, "bn": dept}),
        "fee": fee or current.get("fee") or 500,
        "hospitalId": hospital_id,
        "departmentId": dept,
    }
    if doctor_id not in DOCTOR_USERS.values():
        # Catalog doctors keep their curated bilingual name, initials and degrees; others use their profile.
        # A Bangla name set by the hospital admin is kept while the English name stays the same.
        saved = current.get("name") or {}
        fields["name"] = {"en": name, "bn": saved.get("bn") if saved.get("en") == name and saved.get("bn") else name}
        fields["initials"] = {"en": _initials(name), "bn": _initials(name)}
        fields["degrees"] = {"en": degrees, "bn": degrees}
    chamber = (current.get("chambers") or [None])[0]
    if chamber is None:
        fields["chambers"] = [{"hospitalId": hospital_id, "chamberId": f"{hospital_id}-{doctor_id}",
                               "room": {"en": "", "bn": ""}, **EVERY_DAY}]
    elif chamber.get("hospitalId") != hospital_id:
        # Keep the schedule; move the chamber to the new hospital.
        fields["chambers"] = [{**chamber, "hospitalId": hospital_id, "chamberId": f"{hospital_id}-{doctor_id}"}]
    if not current.get("slotTimes"):
        fields["slotTimes"] = MORNING
    db.doctors.update_one({"_id": doctor_id}, {"$set": fields, "$setOnInsert": {"rating": 0}}, upsert=True)
    db.queue_state.update_one({"_id": doctor_id}, {"$setOnInsert": {"nowServing": 0}}, upsert=True)
    return doctor_id
