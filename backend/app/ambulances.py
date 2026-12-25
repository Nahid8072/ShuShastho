"""Ambulance booking: AC, non-AC and ICU (life-support) ambulances around Dhaka, and booking one to a pickup point.

Data lives in the `ambulances` collection (seeded from AMBULANCES below). Each provider has a number of vehicles
of one type; `available` is how many are free right now. Some providers belong to a hospital (`hospitalId`, the
same ids as the bed finder), the rest are private services. All names, phone numbers and figures are fictional.

A booking takes one vehicle at once (atomically, never below 0). It comes back when the booking is cancelled or
when the trip is over (TRIP_MINUTES after booking; released on the next read, like expired bed holds).

Each booking keeps where to send the vehicle: `pickup` (address text), `pickupLat` / `pickupLng` (a map point, when
known) and `pickupSource` ("home" = the patient's saved home address, "current" = the phone's location right now,
"area" = an area / address typed or picked by hand). Hospital staff see their fleet's bookings with that location
(GET /v1/ambulances/requests).

Hospital fleets managed vehicle by vehicle (collection `ambulance_vehicles`, added by the hospital admin in
manage.py): each vehicle has a type, plate, driver and status (available / busy / off). For such a hospital the
service counts are worked out from its vehicles (`sync_fleet`): units = vehicles not off, available = vehicles
available minus requests still waiting for one. A patient's request starts "booked" (waiting); the admin accepts it
by assigning a vehicle ("assigned": plate and driver are shown to the patient), then marks it done or cancels it.
The front desk can dispatch and cancel too (POST /requests/{id}/dispatch and /hospital-cancel), own hospital only.
Hospitals without a vehicle list keep the simple count (a booking takes one vehicle at once); dispatching there just
marks the request "assigned", without a plate or driver.
"""
import secrets
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from . import audit, notify
from .accounts import _err as _account_err, current_user, optional_user
from .clinic import _hospital_for
from .db import get_db

router = APIRouter(prefix="/v1/ambulances", tags=["ambulances"])

AmbulanceType = Literal["basic", "ac", "icu"]
AMBULANCE_TYPES = ("basic", "ac", "icu")
VehicleStatus = Literal["available", "busy", "off"]
# Requests that still hold a vehicle or a place in the line.
ACTIVE = ("booked", "assigned")
PickupSource = Literal["home", "current", "area"]
# Staff who dispatch: front desk and hospital admin see their own hospital's fleet; the super admin sees all.
DISPATCH_ROLES = ("receptionist", "hospitalAdmin", "doctor")
TRIP_MINUTES = 90
# Average Dhaka traffic speed for the arrival estimate, plus the time to get the crew on the road.
_KMH = 18
_DISPATCH_MIN = 5


def _a(aid, en, bn, area_en, area_bn, lat, lng, phone, kind, units, free, base, per_km, hospital_id=None,
       oxygen=True, paramedic=False) -> dict:
    return {
        "_id": aid, "name": {"en": en, "bn": bn}, "area": {"en": area_en, "bn": area_bn}, "lat": lat, "lng": lng,
        "phone": phone, "type": kind, "hospitalId": hospital_id, "units": units, "available": free,
        "baseFare": base, "farePerKm": per_km, "oxygen": oxygen, "paramedic": paramedic, "available24h": True,
    }


# Fictional providers. Fares in taka: base fare (first 5 km) + per km after that.
AMBULANCES = [
    # Hospital fleets (same ids as catalog.HOSPITALS and beds.EMERGENCY_HOSPITALS)
    _a("amb-dhaka-medicare-icu", "Dhaka Medicare ICU Ambulance", "ঢাকা মেডিকেয়ার আইসিইউ অ্যাম্বুলেন্স",
       "Dhanmondi, Dhaka", "ধানমন্ডি, ঢাকা", 23.7465, 90.3760, "01700-110201", "icu", 2, 1, 4500, 120,
       "dhaka-medicare", paramedic=True),
    _a("amb-dhaka-medicare-ac", "Dhaka Medicare AC Ambulance", "ঢাকা মেডিকেয়ার এসি অ্যাম্বুলেন্স",
       "Dhanmondi, Dhaka", "ধানমন্ডি, ঢাকা", 23.7465, 90.3760, "01700-110202", "ac", 4, 2, 1800, 60,
       "dhaka-medicare"),
    _a("amb-city-care", "City Care Ambulance", "সিটি কেয়ার অ্যাম্বুলেন্স", "Mirpur 10, Dhaka", "মিরপুর ১০, ঢাকা",
       23.8069, 90.3687, "01700-110301", "ac", 3, 1, 1600, 55, "city-care"),
    _a("amb-niramoy", "Niramoy Ambulance", "নিরাময় অ্যাম্বুলেন্স", "Mohammadpur, Dhaka", "মোহাম্মদপুর, ঢাকা",
       23.7640, 90.3586, "01700-110401", "basic", 2, 2, 900, 40, "niramoy"),
    _a("amb-gulshan-lakeview", "Gulshan Lakeview Critical Care Ambulance", "গুলশান লেকভিউ ক্রিটিক্যাল কেয়ার অ্যাম্বুলেন্স",
       "Gulshan 2, Dhaka", "গুলশান ২, ঢাকা", 23.7935, 90.4148, "01700-110501", "icu", 3, 2, 5000, 130,
       "gulshan-lakeview", paramedic=True),
    _a("amb-uttara-crescent", "Uttara Crescent Ambulance", "উত্তরা ক্রিসেন্ট অ্যাম্বুলেন্স",
       "Uttara Sector 7, Dhaka", "উত্তরা সেক্টর ৭, ঢাকা", 23.8710, 90.3980, "01700-110601", "ac", 5, 3, 1700, 55,
       "uttara-crescent"),
    _a("amb-shyamoli-cardiac", "Shyamoli Heart Cardiac Ambulance", "শ্যামলী হার্ট কার্ডিয়াক অ্যাম্বুলেন্স",
       "Shyamoli, Dhaka", "শ্যামলী, ঢাকা", 23.7740, 90.3650, "01700-110701", "icu", 2, 0, 4800, 125,
       "shyamoli-heart-chest", paramedic=True),
    _a("amb-jatrabari-trauma", "Jatrabari Trauma Rescue Ambulance", "যাত্রাবাড়ী ট্রমা রেসকিউ অ্যাম্বুলেন্স",
       "Jatrabari, Dhaka", "যাত্রাবাড়ী, ঢাকা", 23.7100, 90.4340, "01700-110801", "icu", 2, 1, 4200, 115,
       "jatrabari-trauma", paramedic=True),
    _a("amb-bashundhara-shishu", "Bashundhara Mother & Child Ambulance", "বসুন্ধরা মা ও শিশু অ্যাম্বুলেন্স",
       "Bashundhara R/A, Dhaka", "বসুন্ধরা আ/এ, ঢাকা", 23.8190, 90.4290, "01700-110901", "ac", 2, 1, 1800, 60,
       "bashundhara-shishu-matri"),
    # Private services
    _a("amb-dhanmondi-rescue", "Dhanmondi Rescue Ambulance Service", "ধানমন্ডি রেসকিউ অ্যাম্বুলেন্স সার্ভিস",
       "Dhanmondi 15, Dhaka", "ধানমন্ডি ১৫, ঢাকা", 23.7440, 90.3700, "01800-220101", "basic", 6, 4, 800, 35),
    _a("amb-mirpur-seba", "Mirpur Seba Ambulance", "মিরপুর সেবা অ্যাম্বুলেন্স", "Mirpur 1, Dhaka", "মিরপুর ১, ঢাকা",
       23.7980, 90.3530, "01800-220201", "ac", 4, 2, 1500, 50),
    _a("amb-badda-alo", "Badda Alo Ambulance", "বাড্ডা আলো অ্যাম্বুলেন্স", "Middle Badda, Dhaka", "মধ্য বাড্ডা, ঢাকা",
       23.7800, 90.4260, "01800-220301", "basic", 3, 0, 850, 35, oxygen=False),
    _a("amb-motijheel-24", "Motijheel 24 Ambulance", "মতিঝিল ২৪ অ্যাম্বুলেন্স", "Motijheel, Dhaka", "মতিঝিল, ঢাকা",
       23.7330, 90.4172, "01800-220401", "ac", 3, 2, 1600, 55),
    _a("amb-old-dhaka-sheba", "Old Dhaka Sheba Ambulance", "পুরান ঢাকা সেবা অ্যাম্বুলেন্স", "Lalbagh, Old Dhaka",
       "লালবাগ, পুরান ঢাকা", 23.7190, 90.3880, "01800-220501", "basic", 4, 3, 750, 30),
    _a("amb-mohakhali-lifeline", "Mohakhali Lifeline ICU Ambulance", "মহাখালী লাইফলাইন আইসিইউ অ্যাম্বুলেন্স",
       "Mohakhali, Dhaka", "মহাখালী, ঢাকা", 23.7800, 90.4000, "01800-220601", "icu", 2, 1, 4600, 120,
       paramedic=True),
    _a("amb-uttara-dorshon", "Uttara Dorshon Ambulance", "উত্তরা দর্শন অ্যাম্বুলেন্স", "Uttara Sector 11, Dhaka",
       "উত্তরা সেক্টর ১১, ঢাকা", 23.8760, 90.3890, "01800-220701", "basic", 3, 2, 900, 38),
]


def seed_ambulances(insert_missing) -> int:
    return insert_missing(get_db().ambulances, AMBULANCES)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _err(status: int, message: str, code: str):
    return HTTPException(status, detail={"error": {"message": message, "code": code}})


# ------------------------------ hospital fleets (vehicles) ------------------------------

TYPE_NAME = {"basic": ("Non-AC", "নন-এসি"), "ac": ("AC", "এসি"), "icu": ("ICU", "আইসিইউ")}
# Fares for a service the admin's first vehicle of a type creates (taka: base fare + per km).
TYPE_FARE = {"basic": (900, 40), "ac": (1800, 60), "icu": (4500, 120)}


def managed(db, hospital_id: str | None) -> bool:
    """True when this hospital keeps a vehicle-by-vehicle list."""
    return bool(hospital_id) and db.ambulance_vehicles.count_documents({"hospitalId": hospital_id}, limit=1) > 0


def _new_service(db, hospital_id: str, kind: str, vehicle: dict) -> dict:
    """The bookable service for a vehicle type the hospital did not have yet (same shape as AMBULANCES)."""
    place = db.bed_hospitals.find_one({"_id": hospital_id}) or db.hospitals.find_one({"_id": hospital_id}) or {}
    name = place.get("name") or {"en": hospital_id, "bn": hospital_id}
    short = {lang: str(name.get(lang, "")).split(",")[0].strip() for lang in ("en", "bn")}
    en, bn = TYPE_NAME[kind]
    base, per_km = TYPE_FARE[kind]
    doc = _a(f"amb-{hospital_id}-{kind}", f"{short['en']} {en} Ambulance", f"{short['bn']} {bn} অ্যাম্বুলেন্স",
             place.get("area", {}).get("en", ""), place.get("area", {}).get("bn", ""), place.get("lat", 0),
             place.get("lng", 0), vehicle["driverPhone"], kind, 0, 0, base, per_km, hospital_id,
             paramedic=kind == "icu")
    db.ambulances.update_one({"_id": doc["_id"]}, {"$setOnInsert": doc}, upsert=True)
    return db.ambulances.find_one({"_id": doc["_id"]})


def sync_fleet(db, hospital_id: str | None) -> None:
    """Managed hospital: set each of its services' units / available from its vehicles and waiting requests."""
    if not managed(db, hospital_id):
        return
    vehicles = list(db.ambulance_vehicles.find({"hospitalId": hospital_id}))
    for kind in AMBULANCE_TYPES:
        mine = [v for v in vehicles if v["type"] == kind]
        service = db.ambulances.find_one({"hospitalId": hospital_id, "type": kind})
        if service is None:
            if not mine:
                continue
            service = _new_service(db, hospital_id, kind, mine[0])
        units = sum(1 for v in mine if v["status"] != "off")
        free = sum(1 for v in mine if v["status"] == "available")
        waiting = db.ambulance_requests.count_documents({"ambulanceId": service["_id"], "status": "booked"})
        db.ambulances.update_one({"_id": service["_id"]}, {"$set": {"units": units, "available": max(0, free - waiting)}})


def give_back(db, booking: dict) -> None:
    """A request ended (done, cancelled, trip over): free its vehicle and put the service's count right."""
    if booking.get("vehicleId"):
        db.ambulance_vehicles.update_one({"_id": booking["vehicleId"], "currentRequestId": booking["_id"]},
                                         {"$set": {"status": "available", "currentRequestId": None}})
    if managed(db, booking.get("hospitalId")):
        sync_fleet(db, booking["hospitalId"])
    else:
        db.ambulances.update_one({"_id": booking["ambulanceId"]}, {"$inc": {"available": 1}})


def _release_finished(db) -> None:
    now = _now().isoformat()
    for booking in db.ambulance_requests.find({"status": {"$in": list(ACTIVE)}, "endsAt": {"$lt": now}}):
        claimed = db.ambulance_requests.update_one({"_id": booking["_id"], "status": booking["status"]},
                                                   {"$set": {"status": "completed"}})
        if claimed.modified_count:
            give_back(db, booking)


def _ambulance_out(doc: dict) -> dict:
    return {**{k: v for k, v in doc.items() if k != "_id"}, "id": doc["_id"]}


def _request_out(doc: dict) -> dict:
    """Without account ids (they are phone numbers): patients read this too."""
    return {**{k: v for k, v in doc.items() if k not in ("_id", "userId", "assignedBy", "closedBy")}, "id": doc["_id"]}


def eta_minutes(km: float | None) -> int:
    """Rough arrival time in Dhaka traffic; without a distance, a typical city-wide estimate."""
    if km is None:
        return 25
    return _DISPATCH_MIN + round(km / _KMH * 60)


@router.get("")
def list_ambulances():
    db = get_db()
    _release_finished(db)
    return [_ambulance_out(a) for a in db.ambulances.find().sort("_id", 1)]


class AmbulanceRequestIn(BaseModel):
    ambulanceId: str
    pickup: str = Field(default="", max_length=300)
    patientName: str = ""
    phone: str | None = None
    distanceKm: float | None = Field(default=None, ge=0, le=200)
    pickupLat: float | None = Field(default=None, ge=-90, le=90)
    pickupLng: float | None = Field(default=None, ge=-180, le=180)
    pickupSource: PickupSource = "area"


@router.post("/requests", status_code=201)
def request_ambulance(body: AmbulanceRequestIn, authorization: str | None = Header(default=None)):
    if (body.pickupLat is None) != (body.pickupLng is None):
        raise _err(400, "Send both latitude and longitude of the pickup, or neither.", "pickup_point_invalid")
    db = get_db()
    _release_finished(db)
    taken = db.ambulances.find_one_and_update(
        {"_id": body.ambulanceId, "available": {"$gt": 0}}, {"$inc": {"available": -1}}, return_document=True)
    if taken is None:
        if db.ambulances.find_one({"_id": body.ambulanceId}) is None:
            raise _err(404, "Ambulance service not found.", "ambulance_not_found")
        raise _err(409, "No ambulance of this service is free right now.", "no_ambulance_free")
    user = optional_user(authorization) or {}
    profile = user.get("profile", {})
    now = _now()
    doc = {
        "_id": secrets.token_hex(6), "reference": f"AMB-{secrets.randbelow(9000) + 1000}",
        "ambulanceId": body.ambulanceId, "ambulanceName": taken["name"], "type": taken["type"],
        "hospitalId": taken.get("hospitalId"), "driverPhone": taken["phone"], "pickup": body.pickup.strip(),
        "pickupLat": body.pickupLat, "pickupLng": body.pickupLng, "pickupSource": body.pickupSource,
        "patientName": body.patientName.strip() or profile.get("name") or "", "phone": body.phone or profile.get("phone"),
        "userId": user.get("_id"), "status": "booked", "vehicleId": None, "etaMinutes": eta_minutes(body.distanceKm),
        "createdAt": now.isoformat(), "endsAt": (now + timedelta(minutes=TRIP_MINUTES)).isoformat(),
    }
    db.ambulance_requests.insert_one(doc)
    sync_fleet(db, taken.get("hospitalId"))
    notify.ambulance_booked(doc, user or None)
    return {"request": _request_out(doc), "ambulance": _ambulance_out(taken)}


@router.get("/requests")
def list_requests(authorization: str | None = Header(default=None)):
    """Dispatch list for hospital staff: bookings of their hospital's ambulances (newest first, last 50), each with
    the patient, phone and pickup location. The super admin sees every booking, private services included."""
    user = current_user(authorization)
    role = user.get("role")
    query: dict = {}
    if role in DISPATCH_ROLES:
        hospital = _hospital_for(user.get("profile", {}))
        if hospital is None:
            raise _account_err(409, "Your profile is not linked to a hospital yet", "not_linked")
        query["hospitalId"] = hospital
    elif role != "superAdmin":
        raise _account_err(403, "Only hospital staff can see ambulance requests", "forbidden")
    db = get_db()
    _release_finished(db)
    return [_request_out(doc) for doc in db.ambulance_requests.find(query).sort("createdAt", -1).limit(50)]


@router.post("/requests/{request_id}/cancel")
def cancel_ambulance(request_id: str, authorization: str | None = Header(default=None)):
    """Give the vehicle back. A booking made while signed in can only be cancelled by that same account; one made
    signed out is cancelled with its (random, never listed) id, as the ambulance screen does."""
    db = get_db()
    booking = db.ambulance_requests.find_one({"_id": request_id})
    if booking is None or booking.get("status") not in ACTIVE or not _may_change(booking, authorization):
        raise _err(404, "This ambulance booking is no longer active.", "booking_not_active")
    booking = db.ambulance_requests.find_one_and_update(
        {"_id": request_id, "status": {"$in": list(ACTIVE)}}, {"$set": {"status": "cancelled"}})
    if booking is None:
        raise _err(404, "This ambulance booking is no longer active.", "booking_not_active")
    give_back(db, booking)
    notify.ambulance_cancelled(booking, optional_user(authorization), "patient")
    return {"ok": True}


def _may_change(doc: dict, authorization: str | None) -> bool:
    if not doc.get("userId"):
        return True
    user = optional_user(authorization)
    return user is not None and user["_id"] == doc["userId"]


@router.get("/requests/{request_id}/status")
def booking_status(request_id: str, authorization: str | None = Header(default=None)):
    """One booking for the patient who made it, also after it ended (`cancelledBy` "hospital" = the hospital
    cancelled it). Same access as cancelling: the same account, or the random id when it was made signed out."""
    db = get_db()
    _release_finished(db)
    booking = db.ambulance_requests.find_one({"_id": request_id})
    if booking is None or not _may_change(booking, authorization):
        raise _err(404, "Ambulance booking not found.", "booking_not_found")
    return _request_out(booking)


@router.get("/requests/mine")
def my_ambulance_bookings(authorization: str | None = Header(default=None)):
    """The signed-in user's active ambulance bookings (newest first)."""
    user = current_user(authorization)
    db = get_db()
    _release_finished(db)
    return [_request_out(d) for d in db.ambulance_requests.find({"userId": user["_id"], "status": {"$in": list(ACTIVE)}})
            .sort("createdAt", -1)]


# ------------------- dispatch: assign a vehicle, finish, cancel (one hospital's requests) -------------------
# Used by the hospital admin's Manage routes (manage.py) and by the front desk routes below. The hospital id always
# comes from the caller's own profile; another hospital's request or vehicle answers 404.

def own_vehicle(db, hospital_id: str, vehicle_id: str) -> dict:
    doc = db.ambulance_vehicles.find_one({"_id": vehicle_id, "hospitalId": hospital_id})
    if doc is None:
        raise _err(404, "Vehicle not found at your hospital.", "vehicle_not_found")
    return doc


def _own_request(db, hospital_id: str, request_id: str) -> dict:
    doc = db.ambulance_requests.find_one({"_id": request_id, "hospitalId": hospital_id})
    if doc is None:
        raise _err(404, "Ambulance request not found at your hospital.", "request_not_found")
    return doc


def assign_vehicle(user: dict, hospital_id: str, request_id: str, vehicle_id: str | None) -> dict:
    """Send a free vehicle of the requested type to a waiting request. Only a hospital without a vehicle list may
    leave the vehicle out: its count already went down when the patient booked."""
    db = get_db()
    req = _own_request(db, hospital_id, request_id)
    if req.get("status") != "booked":
        raise _err(409, "This request is not waiting for a vehicle.", "request_not_waiting")
    fields = {"status": "assigned", "assignedAt": _now().isoformat(), "assignedBy": user["_id"]}
    vehicle = None
    if vehicle_id is not None:
        vehicle = own_vehicle(db, hospital_id, vehicle_id)
        if vehicle["type"] != req.get("type"):
            raise _err(409, "Assign a vehicle of the requested type.", "vehicle_type_mismatch")
        claimed = db.ambulance_vehicles.find_one_and_update(
            {"_id": vehicle["_id"], "status": "available", "currentRequestId": None},
            {"$set": {"status": "busy", "currentRequestId": request_id}})
        if claimed is None:
            raise _err(409, "This vehicle is not free right now.", "vehicle_not_available")
        fields |= {"vehicleId": vehicle["_id"], "plate": vehicle["plate"], "driverName": vehicle["driverName"],
                   "driverPhone": vehicle["driverPhone"]}
    elif managed(db, hospital_id):
        raise _err(400, "Choose which vehicle to send.", "vehicle_required")
    updated = db.ambulance_requests.find_one_and_update(
        {"_id": request_id, "status": "booked"}, {"$set": fields}, return_document=True)
    if updated is None:  # the patient cancelled at the same moment: give the vehicle back
        if vehicle:
            db.ambulance_vehicles.update_one({"_id": vehicle["_id"], "currentRequestId": request_id},
                                             {"$set": {"status": "available", "currentRequestId": None}})
        raise _err(409, "This request is not waiting for a vehicle.", "request_not_waiting")
    sync_fleet(db, hospital_id)
    notify.ambulance_sent(updated)
    audit.change(user, "assign_ambulance", hospital_id, request_id,
                 {"reference": req.get("reference"), "vehicleId": fields.get("vehicleId"), "plate": fields.get("plate")})
    return _request_out(updated)


def close_request(user: dict, hospital_id: str, request_id: str, outcome: Literal["completed", "cancelled"]) -> dict:
    db = get_db()
    req = _own_request(db, hospital_id, request_id)
    allowed = ("assigned",) if outcome == "completed" else ACTIVE
    if req.get("status") not in allowed:
        code = "request_not_assigned" if outcome == "completed" else "request_not_active"
        raise _err(409, "This request cannot be changed any more." if outcome == "cancelled"
                   else "Only a request with a vehicle assigned can be marked done.", code)
    stamp = "completedAt" if outcome == "completed" else "cancelledAt"
    # The patient's app shows a notice for a request the hospital cancelled (not for one they cancelled themselves).
    by = {"cancelledBy": "hospital"} if outcome == "cancelled" else {}
    closed = db.ambulance_requests.find_one_and_update(
        {"_id": request_id, "status": {"$in": list(allowed)}},
        {"$set": {"status": outcome, stamp: _now().isoformat(), "closedBy": user["_id"], **by}}, return_document=True)
    if closed is None:
        raise _err(409, "This request cannot be changed any more.", "request_not_active")
    give_back(db, closed)
    if outcome == "cancelled":
        notify.ambulance_cancelled(closed, user, "hospital")
    audit.change(user, "finish_ambulance" if outcome == "completed" else "cancel_ambulance_request", hospital_id,
                 request_id, {"reference": req.get("reference"), "vehicleId": closed.get("vehicleId")})
    return _request_out(closed)


# ------------------------------ front desk + hospital admin: dispatch ------------------------------

DESK_ROLES = ("receptionist", "hospitalAdmin")


class DispatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    vehicleId: str | None = Field(default=None, min_length=3, max_length=40)


def _desk_staff(authorization: str | None) -> tuple[dict, str]:
    """The signed-in receptionist or hospital admin, and their hospital id (from their own profile)."""
    user = current_user(authorization)
    if user.get("role") not in DESK_ROLES:
        raise _err(403, "Only the front desk and the hospital admin can dispatch ambulances.", "forbidden")
    hospital_id = _hospital_for(user.get("profile", {}))
    if hospital_id is None:
        raise _err(409, "Your profile is not linked to a hospital yet.", "not_linked")
    return user, hospital_id


@router.get("/vehicles/free")
def free_vehicles(authorization: str | None = Header(default=None)):
    """The vehicles the caller's hospital can send right now. `managed` is false when it keeps no vehicle list
    (then a request is dispatched without choosing a vehicle)."""
    _, hospital_id = _desk_staff(authorization)
    db = get_db()
    _release_finished(db)
    free = db.ambulance_vehicles.find({"hospitalId": hospital_id, "status": "available", "currentRequestId": None})
    return {"managed": managed(db, hospital_id),
            "vehicles": [{"id": v["_id"], **{k: v[k] for k in ("type", "plate", "driverName")}}
                         for v in sorted(free, key=lambda v: v["plate"])]}


@router.post("/requests/{request_id}/dispatch")
def dispatch_request(request_id: str, body: DispatchIn, authorization: str | None = Header(default=None)):
    """Send an ambulance to a waiting request."""
    user, hospital_id = _desk_staff(authorization)
    return assign_vehicle(user, hospital_id, request_id, body.vehicleId)


@router.post("/requests/{request_id}/hospital-cancel")
def hospital_cancel_request(request_id: str, authorization: str | None = Header(default=None)):
    """The hospital cancels a waiting or dispatched request; its vehicle is free again."""
    user, hospital_id = _desk_staff(authorization)
    return close_request(user, hospital_id, request_id, "cancelled")
