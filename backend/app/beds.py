"""Emergency bed finder: free general beds, cabins, ICU, CCU and NICU at Dhaka hospitals, and short bed holds.

Data lives in the `bed_hospitals` collection: the catalog hospitals (catalog.HOSPITALS, which also have doctors)
plus the emergency-only hospitals below. All bed figures are fictional demo data; so are all hospital names except
BIRDEM (a real hospital, see catalog.py).

A bed request holds one bed for HOLD_MINUTES: `available` goes down by one at once (atomically, never below 0) and
comes back when the hold is cancelled or expires (expired holds are released on the next read).
"""
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from . import audit, notify
from .accounts import current_user, optional_user
from .catalog import HOSPITALS
from .clinic import _hospital_for
from .db import get_db

router = APIRouter(prefix="/v1/beds", tags=["beds"])

BedType = Literal["general", "cabin", "icu", "ccu", "nicu"]
HOLD_MINUTES = 30


def _beds(general, cabin, icu, ccu, nicu) -> dict:
    """Each argument is (total, available); total 0 = no such unit."""
    pairs = {"general": general, "cabin": cabin, "icu": icu, "ccu": ccu, "nicu": nicu}
    return {k: {"total": t, "available": a} for k, (t, a) in pairs.items()}


def _h(hid, en, bn, area_en, area_bn, addr_en, addr_bn, lat, lng, beds) -> dict:
    return {"_id": hid, "name": {"en": en, "bn": bn}, "area": {"en": area_en, "bn": area_bn},
            "address": {"en": addr_en, "bn": addr_bn}, "lat": lat, "lng": lng, "emergency24h": True, "beds": beds}


# Emergency-only hospitals across Dhaka (fictional). Bed tuples: general, cabin, ICU, CCU, NICU = (total, free).
EMERGENCY_HOSPITALS = [
    _h("gulshan-lakeview", "Gulshan Lakeview Hospital", "গুলশান লেকভিউ হাসপাতাল", "Gulshan 2, Dhaka", "গুলশান ২, ঢাকা",
       "Road 90, Gulshan 2", "রোড ৯০, গুলশান ২", 23.7935, 90.4148,
       _beds((150, 11), (60, 7), (24, 3), (12, 2), (14, 2))),
    _h("uttara-crescent", "Uttara Crescent Medical College Hospital", "উত্তরা ক্রিসেন্ট মেডিকেল কলেজ হাসপাতাল",
       "Uttara Sector 7, Dhaka", "উত্তরা সেক্টর ৭, ঢাকা", "Road 15, Sector 7", "রোড ১৫, সেক্টর ৭", 23.8710, 90.3980,
       _beds((220, 23), (50, 4), (20, 1), (10, 0), (16, 4))),
    _h("motijheel-central", "Motijheel Central General Hospital", "মতিঝিল সেন্ট্রাল জেনারেল হাসপাতাল",
       "Motijheel, Dhaka", "মতিঝিল, ঢাকা", "Dilkusha C/A", "দিলকুশা বা/এ", 23.7330, 90.4172,
       _beds((180, 17), (30, 2), (12, 0), (8, 1), (0, 0))),
    _h("banani-sobuj", "Banani Sobuj Clinic", "বনানী সবুজ ক্লিনিক", "Banani, Dhaka", "বনানী, ঢাকা",
       "Road 11, Banani", "রোড ১১, বনানী", 23.7937, 90.4043,
       _beds((40, 5), (25, 6), (6, 2), (0, 0), (0, 0))),
    _h("bashundhara-shishu-matri", "Bashundhara Mother & Child Hospital", "বসুন্ধরা মা ও শিশু হাসপাতাল",
       "Bashundhara R/A, Dhaka", "বসুন্ধরা আ/এ, ঢাকা", "Block C, Bashundhara", "ব্লক সি, বসুন্ধরা", 23.8190, 90.4290,
       _beds((80, 8), (30, 3), (8, 1), (0, 0), (24, 6))),
    _h("shyamoli-heart-chest", "Shyamoli Heart & Chest Institute", "শ্যামলী হার্ট অ্যান্ড চেস্ট ইনস্টিটিউট",
       "Shyamoli, Dhaka", "শ্যামলী, ঢাকা", "Ring Road, Shyamoli", "রিং রোড, শ্যামলী", 23.7740, 90.3650,
       _beds((90, 6), (20, 1), (18, 2), (20, 4), (0, 0))),
    _h("lalbagh-community", "Lalbagh Community Hospital", "লালবাগ কমিউনিটি হাসপাতাল", "Lalbagh, Old Dhaka",
       "লালবাগ, পুরান ঢাকা", "Lalbagh Road", "লালবাগ রোড", 23.7190, 90.3880,
       _beds((70, 12), (10, 0), (4, 0), (0, 0), (6, 1))),
    _h("badda-shanti", "Badda Shanti Hospital", "বাড্ডা শান্তি হাসপাতাল", "Middle Badda, Dhaka", "মধ্য বাড্ডা, ঢাকা",
       "Pragati Sarani, Badda", "প্রগতি সরণি, বাড্ডা", 23.7800, 90.4260,
       _beds((65, 4), (15, 2), (6, 1), (4, 0), (6, 0))),
    _h("jatrabari-trauma", "Jatrabari Highway Trauma Centre", "যাত্রাবাড়ী হাইওয়ে ট্রমা সেন্টার", "Jatrabari, Dhaka",
       "যাত্রাবাড়ী, ঢাকা", "Dhaka–Chattogram Highway", "ঢাকা–চট্টগ্রাম মহাসড়ক", 23.7100, 90.4340,
       _beds((100, 9), (12, 1), (14, 3), (0, 0), (0, 0))),
    _h("tejgaon-nagar", "Tejgaon Nagar General Hospital", "তেজগাঁও নগর জেনারেল হাসপাতাল", "Tejgaon, Dhaka",
       "তেজগাঁও, ঢাকা", "Tejgaon Link Road", "তেজগাঁও লিংক রোড", 23.7600, 90.3930,
       _beds((130, 0), (24, 0), (10, 1), (6, 1), (8, 2))),
    _h("khilgaon-nirapod", "Khilgaon Nirapod Maternity Centre", "খিলগাঁও নিরাপদ মাতৃসদন", "Khilgaon, Dhaka",
       "খিলগাঁও, ঢাকা", "Taltola, Khilgaon", "তালতলা, খিলগাঁও", 23.7510, 90.4250,
       _beds((35, 3), (12, 2), (0, 0), (0, 0), (10, 2))),
    _h("mohakhali-sebaghar", "Mohakhali Sebaghar Hospital", "মহাখালী সেবাঘর হাসপাতাল", "Mohakhali, Dhaka",
       "মহাখালী, ঢাকা", "Wireless Gate, Mohakhali", "ওয়্যারলেস গেট, মহাখালী", 23.7800, 90.4000,
       _beds((110, 15), (35, 5), (16, 4), (8, 2), (10, 1))),
]


def bed_hospitals() -> list[dict]:
    """Starting data: catalog hospitals (with their bed figures) + emergency-only hospitals."""
    catalog = [{k: h[k] for k in ("_id", "name", "area", "address", "lat", "lng", "emergency24h", "beds")}
               for h in HOSPITALS if "beds" in h]
    return catalog + EMERGENCY_HOSPITALS


def seed_beds(insert_missing) -> int:
    return insert_missing(get_db().bed_hospitals, bed_hospitals())


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _err(status: int, message: str, code: str):
    return HTTPException(status, detail={"error": {"message": message, "code": code}})


def _release_expired(db) -> None:
    now = _now().isoformat()
    for hold in db.bed_requests.find({"status": "held", "expiresAt": {"$lt": now}}):
        claimed = db.bed_requests.update_one({"_id": hold["_id"], "status": "held"}, {"$set": {"status": "expired"}})
        if claimed.modified_count:
            db.bed_hospitals.update_one({"_id": hold["hospitalId"]}, {"$inc": {f"beds.{hold['bedType']}.available": 1}})


def _hospital_out(doc: dict) -> dict:
    return {**{k: v for k, v in doc.items() if k != "_id"}, "id": doc["_id"]}


def _request_out(doc: dict) -> dict:
    return {**{k: v for k, v in doc.items() if k not in ("_id", "userId")}, "id": doc["_id"]}


@router.get("")
def list_beds():
    db = get_db()
    _release_expired(db)
    return [_hospital_out(h) for h in db.bed_hospitals.find().sort("_id", 1)]


class BedRequestIn(BaseModel):
    hospitalId: str
    bedType: BedType
    patientName: str = ""
    phone: str | None = None


@router.post("/requests", status_code=201)
def request_bed(body: BedRequestIn, authorization: str | None = Header(default=None)):
    db = get_db()
    _release_expired(db)
    field = f"beds.{body.bedType}.available"
    taken = db.bed_hospitals.find_one_and_update(
        {"_id": body.hospitalId, field: {"$gt": 0}}, {"$inc": {field: -1}}, return_document=True)
    if taken is None:
        if db.bed_hospitals.find_one({"_id": body.hospitalId}) is None:
            raise _err(404, "Hospital not found.", "hospital_not_found")
        raise _err(409, "No bed of this type is free here any more.", "no_bed_free")
    user = optional_user(authorization) or {}
    profile = user.get("profile", {})
    now = _now()
    doc = {
        "_id": secrets.token_hex(6), "reference": f"BED-{secrets.randbelow(9000) + 1000}",
        "hospitalId": body.hospitalId, "hospitalName": taken["name"], "bedType": body.bedType,
        "patientName": body.patientName.strip() or profile.get("name") or "", "phone": body.phone or profile.get("phone"),
        "userId": user.get("_id"), "status": "held",
        "createdAt": now.isoformat(), "expiresAt": (now + timedelta(minutes=HOLD_MINUTES)).isoformat(),
    }
    db.bed_requests.insert_one(doc)
    notify.bed_held(doc, user or None)
    return {"request": _request_out(doc), "hospital": _hospital_out(taken)}


@router.post("/requests/{request_id}/cancel")
def cancel_bed(request_id: str, authorization: str | None = Header(default=None)):
    """Give a held bed back. A hold made while signed in can only be cancelled by that same account; a hold made
    signed out is cancelled with its (random, never listed) id, as the bed finder does."""
    db = get_db()
    hold = db.bed_requests.find_one({"_id": request_id})
    if hold is None or hold.get("status") != "held" or not _may_change(hold, authorization):
        raise _err(404, "This bed hold is no longer active.", "hold_not_active")
    hold = db.bed_requests.find_one_and_update(
        {"_id": request_id, "status": "held"}, {"$set": {"status": "cancelled"}})
    if hold is None:
        raise _err(404, "This bed hold is no longer active.", "hold_not_active")
    db.bed_hospitals.update_one({"_id": hold["hospitalId"]}, {"$inc": {f"beds.{hold['bedType']}.available": 1}})
    notify.bed_cancelled(hold, optional_user(authorization), "patient")
    return {"ok": True}


def _may_change(doc: dict, authorization: str | None) -> bool:
    if not doc.get("userId"):
        return True
    user = optional_user(authorization)
    return user is not None and user["_id"] == doc["userId"]


@router.get("/requests/mine")
def my_bed_holds(authorization: str | None = Header(default=None)):
    """The signed-in user's active bed holds (newest first)."""
    user = current_user(authorization)
    db = get_db()
    _release_expired(db)
    return [_request_out(d) for d in db.bed_requests.find({"userId": user["_id"], "status": "held"})
            .sort("createdAt", -1)]


# --------------------------- hospital admin: own beds ---------------------------

class BedUpdateIn(BaseModel):
    bedType: BedType
    available: int = Field(ge=0, le=5000)
    total: int | None = Field(default=None, ge=0, le=5000)


def _admin_beds(user: dict) -> dict:
    if user.get("role") != "hospitalAdmin":
        raise _err(403, "Only a hospital admin can change bed figures.", "forbidden")
    hospital_id = _hospital_for(user.get("profile", {}))
    if hospital_id is None:
        raise _err(409, "Your profile is not linked to a hospital yet.", "not_linked")
    doc = get_db().bed_hospitals.find_one({"_id": hospital_id})
    if doc is None:
        raise _err(404, "Your hospital is not in the bed finder.", "hospital_not_found")
    return doc


@router.get("/mine")
def my_hospital_beds(authorization: str | None = Header(default=None)):
    """Hospital admin: their own hospital's bed figures."""
    db = get_db()
    _release_expired(db)
    return _hospital_out(_admin_beds(current_user(authorization)))


@router.put("/mine")
def update_my_beds(body: BedUpdateIn, authorization: str | None = Header(default=None)):
    """Hospital admin: set how many beds of one type are free (and optionally the total) at their own hospital.
    The patient bed finder (GET /v1/beds) reads these same figures."""
    user = current_user(authorization)
    doc = _admin_beds(user)
    current = doc.get("beds", {}).get(body.bedType, {"total": 0, "available": 0})
    total = body.total if body.total is not None else current.get("total", 0)
    if body.available > total:
        raise _err(400, "Free beds cannot be more than the total.", "beds_over_total")
    updated = get_db().bed_hospitals.find_one_and_update(
        {"_id": doc["_id"]},
        {"$set": {f"beds.{body.bedType}": {"total": total, "available": body.available}}}, return_document=True)
    audit.change(user, "update_beds", doc["_id"], body.bedType,
                 {"bedType": body.bedType, "total": total, "available": body.available,
                  "before": {"total": current.get("total", 0), "available": current.get("available", 0)}})
    return _hospital_out(updated)


# ------------------------- hospital admin: holds at their hospital -------------------------

def _hold_out(doc: dict) -> dict:
    keys = ("reference", "bedType", "patientName", "phone", "status", "createdAt", "expiresAt")
    return {"id": doc["_id"], **{k: doc.get(k) for k in keys}}


def hospital_holds(hospital_id: str) -> list[dict]:
    """Active 30-minute holds at one hospital (soonest to expire first). Expired ones are released first."""
    db = get_db()
    _release_expired(db)
    return [_hold_out(d) for d in db.bed_requests.find({"hospitalId": hospital_id, "status": "held"}).sort("expiresAt", 1)]


def release_hold(user: dict, hospital_id: str, hold_id: str) -> dict:
    """Give a held bed back (the admin's own hospital only): the hold ends and the bed is free again."""
    db = get_db()
    hold = db.bed_requests.find_one_and_update(
        {"_id": hold_id, "hospitalId": hospital_id, "status": "held"},
        {"$set": {"status": "released", "releasedAt": _now().isoformat()}})
    if hold is None:
        raise _err(404, "This bed hold is no longer active.", "hold_not_active")
    db.bed_hospitals.update_one({"_id": hospital_id}, {"$inc": {f"beds.{hold['bedType']}.available": 1}})
    notify.bed_cancelled(hold, user, "hospital")
    return _hold_out({**hold, "status": "released"})


def arrive_hold(hospital_id: str, hold_id: str) -> dict:
    """The patient of a hold came in (own hospital only): the hold ends and the bed stays taken (never freed again)."""
    hold = get_db().bed_requests.find_one_and_update(
        {"_id": hold_id, "hospitalId": hospital_id, "status": "held"},
        {"$set": {"status": "arrived", "arrivedAt": _now().isoformat()}})
    if hold is None:
        raise _err(404, "This bed hold is no longer active.", "hold_not_active")
    return _hold_out({**hold, "status": "arrived"})


# ------------------- front desk + hospital admin: emergency bed bookings -------------------

HOLD_STAFF = ("receptionist", "hospitalAdmin")


def _hold_staff(authorization: str | None) -> tuple[dict, str]:
    """The signed-in front desk / hospital admin and their hospital (from their own profile, never the request)."""
    user = current_user(authorization)
    if user.get("role") not in HOLD_STAFF:
        raise _err(403, "Only the front desk and the hospital admin see emergency bed bookings.", "forbidden")
    hospital_id = _hospital_for(user.get("profile", {}))
    if hospital_id is None:
        raise _err(409, "Your profile is not linked to a hospital yet.", "not_linked")
    return user, hospital_id


@router.get("/holds")
def hospital_bed_holds(authorization: str | None = Header(default=None)):
    """Emergency bed bookings (active 30-minute holds) at the caller's own hospital, soonest to expire first."""
    _, hospital_id = _hold_staff(authorization)
    return hospital_holds(hospital_id)


@router.post("/holds/{hold_id}/arrived")
def mark_hold_arrived(hold_id: str, authorization: str | None = Header(default=None)):
    user, hospital_id = _hold_staff(authorization)
    hold = arrive_hold(hospital_id, hold_id)
    audit.change(user, "bed_hold_arrived", hospital_id, hold_id, {"reference": hold["reference"], "bedType": hold["bedType"]})
    return hold


@router.post("/holds/{hold_id}/release")
def release_hospital_hold(hold_id: str, authorization: str | None = Header(default=None)):
    """The patient did not come: the hold ends and the bed is free again."""
    user, hospital_id = _hold_staff(authorization)
    hold = release_hold(user, hospital_id, hold_id)
    audit.change(user, "release_bed_hold", hospital_id, hold_id, {"reference": hold["reference"], "bedType": hold["bedType"]})
    return hold
