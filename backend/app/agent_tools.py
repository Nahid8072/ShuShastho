"""The AI agent's tools: one per task a signed-in user can do in the app, for every role.

Rules (see docs/AGENT_INVENTORY.md):
- A tool calls the SAME route function the manual screen calls (clinic.create_appointment, care.walk_in, ...),
  with the user's own `Authorization` header. Every role / ownership / workplace check therefore runs again on
  every call, exactly as for the screen; the agent adds no permission logic of its own that could drift.
- The tools offered to the model are filtered by the user's role (`tools_for`), and the agent loop refuses a call
  to any tool outside that list, whatever the model asks for.
- kind "read" runs at once. kind "write" never runs from the model: `prepare` validates the request against the
  live data and builds a confirm summary (Bangla + English); `run` executes it only after the same user confirms
  (POST /v1/agent/confirm/{id}).
- Every fact a tool returns comes from the database through those routes. Each result carries a `card` the app
  shows (doctor list, slots, serial, beds, prescription, ...), so numbers never depend on the model's text.
"""
import difflib
import re
import uuid
from dataclasses import dataclass, field
from datetime import date as Date, timedelta
from typing import Any, Callable, Literal

from fastapi import HTTPException

from . import accounts, ambulances, beds, care, catalog, clinic, emergency, staff
from .clinic import _today
from .db import get_db
from .departments import detect
from .redflags import classify
from .schemas import AppointmentIn, PatientIn

ROLES = ("patient", "receptionist", "doctor", "pharmacist", "hospitalAdmin", "superAdmin")
ALL = ROLES
PATIENT = ("patient",)
DESK = ("receptionist",)
DOCTOR = ("doctor",)
PHARMACIST = ("pharmacist",)
H_ADMIN = ("hospitalAdmin",)
SUPER = ("superAdmin",)
QUEUE_ROLES = ("receptionist", "doctor", "hospitalAdmin")
DESK_ROLES = ("receptionist", "hospitalAdmin")
ADMINS = ("hospitalAdmin", "superAdmin")
ALERT_ROLES = tuple(emergency.ALERT_STAFF)


class ToolError(Exception):
    """A request the tool cannot do as asked (missing detail, not found, not allowed). Shown to the model."""

    def __init__(self, en: str, bn: str | None = None, code: str = "invalid", **extra):
        super().__init__(en)
        self.en, self.bn, self.code, self.extra = en, bn or en, code, extra


@dataclass
class Ctx:
    user: dict
    authorization: str
    language: str = "bn"
    # This user's own messages in the conversation, newest last (the doctor's dictation guard reads them).
    user_texts: list[str] = field(default_factory=list)
    # Per-conversation memory (prescription drafts).
    state: dict = field(default_factory=dict)
    # Set on confirm: the pending action's id, sent as the booking's Idempotency-Key.
    idempotency_key: str | None = None

    @property
    def role(self) -> str:
        return self.user.get("role", "patient")


@dataclass
class Tool:
    name: str
    en: str
    bn: str
    parameters: dict
    roles: tuple
    kind: Literal["read", "write"]
    run: Callable[[Ctx, dict], dict]
    # write tools: (ctx, args) -> {"args": normalised args, "summary": {"en", "bn"}, "card": {...}}
    prepare: Callable[[Ctx, dict], dict] | None = None
    screen: str | None = None  # the manual screen for this task (offered when a tool fails)


# ------------------------------------ helpers ------------------------------------

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
_TO_BN = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")


def _bn(value: Any) -> str:
    return str(value).translate(_TO_BN)


def _loc(value: Any, lang: str = "en") -> str:
    if isinstance(value, dict):
        return value.get(lang) or value.get("en") or ""
    return str(value or "")


def _both(en: str, bn: str) -> dict:
    return {"en": en, "bn": bn}


def obj(properties: dict | None = None, required: list[str] | None = None) -> dict:
    schema: dict = {"type": "object", "properties": properties or {}}
    if required:
        schema["required"] = required
    return schema


def s(description: str, enum: list[str] | None = None) -> dict:
    out: dict = {"type": "string", "description": description}
    if enum:
        out["enum"] = enum
    return out


def i(description: str) -> dict:
    return {"type": "integer", "description": description}


def _call(fn: Callable, *args, **kwargs):
    """Run a route function; its HTTPException becomes a ToolError with the route's own message."""
    try:
        return fn(*args, **kwargs)
    except HTTPException as exc:
        detail = exc.detail if isinstance(exc.detail, dict) else {"error": {"message": str(exc.detail)}}
        error = detail.get("error", {})
        raise ToolError(error.get("message", "Request failed"), code=error.get("code") or f"http_{exc.status_code}",
                        status=exc.status_code)


def _day(value: Any) -> str:
    text = str(value or "today").strip().lower().translate(_BN_DIGITS)
    today = Date.fromisoformat(_today())
    words = {"today": 0, "aj": 0, "aaj": 0, "আজ": 0, "আজকে": 0, "tomorrow": 1, "kal": 1, "kalke": 1, "kaal": 1,
             "কাল": 1, "কালকে": 1, "আগামীকাল": 1, "day after tomorrow": 2, "porshu": 2, "porsu": 2, "পরশু": 2}
    if text in words:
        return (today + timedelta(days=words[text])).isoformat()
    try:
        return Date.fromisoformat(text).isoformat()
    except ValueError:
        raise ToolError("Give the date as YYYY-MM-DD, today or tomorrow", "তারিখটা ঠিকমতো বলুন (যেমন আজ বা কাল)",
                        "date_invalid")


def _time(value: Any) -> str:
    text = str(value or "").strip().lower().translate(_BN_DIGITS).replace(".", ":")
    m = re.match(r"^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$", text)
    if not m:
        raise ToolError("Give the time like 10:30", "সময়টা বলুন, যেমন ১০:৩০", "time_invalid")
    hour, minute, half = int(m.group(1)), int(m.group(2) or 0), m.group(3)
    if half == "pm" and hour < 12:
        hour += 12
    if half == "am" and hour == 12:
        hour = 0
    return f"{hour:02d}:{minute:02d}"


def _int(value: Any, name: str) -> int:
    try:
        return int(str(value).strip().lstrip("#").translate(_BN_DIGITS))
    except (TypeError, ValueError):
        raise ToolError(f"{name} must be a number", f"{name} একটি সংখ্যা হতে হবে", "number_invalid")


def _norm(text: str) -> str:
    text = text.lower().translate(_BN_DIGITS)
    text = re.sub(r"\b(dr|doctor|prof)\b\.?|ডা\.|ডাঃ|ডাক্তার", " ", text)
    return re.sub(r"[^\w\u0980-\u09FF]+", " ", text).strip()


def _fuzzy_in(query: str, haystack: str) -> bool:
    """Every word of the query appears in the haystack (exactly, as a prefix, or with a small spelling slip)."""
    words, hay = _norm(query).split(), _norm(haystack).split()
    if not words:
        return True
    for word in words:
        if not any(h.startswith(word) or difflib.SequenceMatcher(None, word, h).ratio() >= 0.75 for h in hay):
            return False
    return True


def _doctor(doctor_id: str) -> dict:
    doc = get_db().doctors.find_one({"_id": doctor_id})
    if doc is None or not catalog.bookable_doctor(doc):
        raise ToolError("Doctor not found. Search doctors first.", "ডাক্তার পাওয়া যায়নি। আগে ডাক্তার খুঁজুন।",
                        "doctor_not_found")
    return doc


def _hospital_name(hospital_id: str) -> dict:
    doc = get_db().hospitals.find_one({"_id": hospital_id}, {"name": 1}) or get_db().bed_hospitals.find_one(
        {"_id": hospital_id}, {"name": 1})
    return doc["name"] if doc else _both(hospital_id, hospital_id)


def _doctor_brief(doc: dict) -> dict:
    chamber = (doc.get("chambers") or [{}])[0]
    return {"doctorId": doc["_id"], "name": doc["name"], "specialty": doc.get("specialty"),
            "hospitalId": doc.get("hospitalId"), "hospital": _hospital_name(doc.get("hospitalId", "")),
            "fee": doc.get("fee"), "rating": doc.get("rating"), "usualTimes": doc.get("slotTimes", []),
            "days": chamber.get("days"), "room": chamber.get("room")}


def _result(data: Any, card: dict | None = None) -> dict:
    return {"result": data, "card": card}


def _pending(args: dict, en: str, bn: str, card: dict | None = None) -> dict:
    return {"args": args, "summary": _both(en, bn), "card": card}


# ------------------------------------ patient ------------------------------------

def t_symptom_triage(ctx: Ctx, a: dict) -> dict:
    text = str(a.get("symptoms", ""))[:1000]
    level, rules = classify(text)
    dept = detect(text)
    name = next((d["name"] for d in catalog.DEPARTMENTS if d["_id"] == dept["department"]), None)
    return _result({"redFlagLevel": level, "rules": rules, "departmentId": dept["department"],
                    "department": name, "specialist": dept["specialist"],
                    "note": "Department comes from ShuShastho's rules/model. Never diagnose or name medicines."})


def t_search_doctors(ctx: Ctx, a: dict) -> dict:
    docs = catalog.list_doctors(hospitalId=a.get("hospitalId") or None, departmentId=a.get("departmentId") or None)
    query = str(a.get("query") or "").strip()
    out = []
    for d in docs:
        full = get_db().doctors.find_one({"_id": d["id"]}) or {}
        hay = " ".join([_loc(d["name"]), _loc(d["name"], "bn"), _loc(d.get("specialty")), _loc(d.get("specialty"), "bn"),
                        _loc(_hospital_name(d.get("hospitalId", ""))), _loc(_hospital_name(d.get("hospitalId", "")), "bn")])
        if query and not _fuzzy_in(query, hay):
            continue
        out.append(_doctor_brief(full))
    out.sort(key=lambda d: -(d.get("rating") or 0))
    out = out[:8]
    return _result({"count": len(out), "doctors": out}, {"type": "doctors", "items": out})


def t_get_slots(ctx: Ctx, a: dict) -> dict:
    doc = _doctor(str(a.get("doctorId", "")))
    day = _day(a.get("date"))
    slots = _call(catalog.list_slots, doc["_id"], date=day)
    data = {"doctor": _doctor_brief(doc), "date": day, "slots": slots,
            "free": [x["time"] for x in slots if x["available"]]}
    return _result(data, {"type": "slots", **data})


def p_book_serial(ctx: Ctx, a: dict) -> dict:
    doc = _doctor(str(a.get("doctorId", "")))
    day = _day(a.get("date"))
    if day < _today():
        raise ToolError("This date has already passed", "এই তারিখ পার হয়ে গেছে", "date_past")
    if not a.get("time"):
        raise ToolError("Ask which time; call get_slots for the free times", "কোন সময়ে নেবেন জিজ্ঞেস করুন", "time_required")
    time = _time(a.get("time"))
    slots = _call(catalog.list_slots, doc["_id"], date=day)
    slot = next((x for x in slots if x["time"] == time), None)
    free = [x["time"] for x in slots if x["available"]]
    if slot is None:
        raise ToolError(f"The doctor does not see patients at {time} that day. Free times: {free}",
                        "ওই সময়ে ডাক্তার রোগী দেখেন না", "slot_invalid", free=free)
    if not slot["available"]:
        raise ToolError(f"{time} is already booked. Free times: {free}", "এই সময়টি আগেই বুক হয়ে গেছে",
                        "slot_taken", free=free)
    patient = {"forSelf": True}
    if a.get("patientName"):
        patient = {"forSelf": False, "name": str(a["patientName"])[:80], "age": str(a.get("patientAge") or ""),
                   "relation": str(a.get("relation") or "")[:40], "phone": ctx.user.get("profile", {}).get("phone", "")}
    brief = _doctor_brief(doc)
    args = {"doctorId": doc["_id"], "chamberId": doc["chambers"][0]["chamberId"], "date": day, "time": time,
            "reason": str(a.get("reason") or "")[:300], "patient": patient}
    who_en = f" for {patient['name']}" if not patient["forSelf"] else ""
    who_bn = f" ({patient['name']}-এর জন্য)" if not patient["forSelf"] else ""
    en = f"Book a serial{who_en} with {_loc(brief['name'])}, {_loc(brief['hospital'])}, on {day} at {time}. Fee ৳{brief['fee']} (pay at the chamber)."
    bn = (f"{_loc(brief['name'], 'bn')}, {_loc(brief['hospital'], 'bn')}-এ {_bn(day)} তারিখ {_bn(time)}-এ সিরিয়াল নেবেন{who_bn}। "
          f"ফি ৳{_bn(brief['fee'])} (চেম্বারে দেবেন)।")
    return _pending(args, en, bn, {"type": "booking", "doctor": brief, "date": day, "time": time})


def r_book_serial(ctx: Ctx, a: dict) -> dict:
    body = AppointmentIn(doctorId=a["doctorId"], chamberId=a["chamberId"], date=a["date"], time=a["time"],
                         patient=PatientIn(**a.get("patient", {})), reason=a.get("reason", ""),
                         paymentMethod="cash_at_chamber", paymentStatus="pay_at_chamber")
    out = _call(clinic.create_appointment, body, idempotency_key=ctx.idempotency_key, authorization=ctx.authorization)
    appt = out["appointment"]
    data = {"appointmentId": out["appointmentId"], "serial": appt["serial"], "estimatedTime": out["estimatedTime"],
            "date": appt["date"], "time": appt["time"], "doctor": _doctor_brief(_doctor(appt["doctorId"])),
            "fee": appt["fee"]}
    return _result(data, {"type": "serial", **data, "route": "/(tabs)/serials"})


def _my_appointments(ctx: Ctx) -> list[dict]:
    return _call(clinic.my_appointments, authorization=ctx.authorization)


def _pick_appointment(ctx: Ctx, a: dict, upcoming_only: bool = True) -> dict:
    mine = [x for x in _my_appointments(ctx) if not upcoming_only or x["status"] == "upcoming"]
    if a.get("appointmentId"):
        found = next((x for x in mine if x["id"] == a["appointmentId"]), None)
    elif a.get("serial") not in (None, ""):
        serial = _int(a["serial"], "serial")
        found = next((x for x in mine if x["serial"] == serial), None)
    elif len(mine) == 1:
        found = mine[0]
    else:
        found = None
        if mine:
            raise ToolError("Several serials: ask which one (call my_serials)", "কোন সিরিয়ালটি, জিজ্ঞেস করুন",
                            "which_serial")
    if found is None:
        raise ToolError("No such upcoming serial", "এমন কোনো আসন্ন সিরিয়াল পাওয়া যায়নি", "not_found")
    return found


def _appt_brief(x: dict) -> dict:
    doc = get_db().doctors.find_one({"_id": x["doctorId"]}) or {}
    return {"appointmentId": x["id"], "serial": x["serial"], "date": x["date"], "time": x["time"], "status": x["status"],
            "doctor": doc.get("name"), "hospital": _hospital_name(x.get("hospitalId", "")),
            "patient": x["patient"].get("name"), "checkedIn": x.get("checkedIn", False)}


def t_my_serials(ctx: Ctx, a: dict) -> dict:
    items = [_appt_brief(x) for x in _my_appointments(ctx)]
    items.sort(key=lambda x: (x["status"] != "upcoming", x["date"], x["time"] or ""))
    items = items[:10]
    return _result({"serials": items}, {"type": "serials", "items": items, "route": "/(tabs)/serials"})


def p_cancel_serial(ctx: Ctx, a: dict) -> dict:
    appt = _appt_brief(_pick_appointment(ctx, a))
    en = f"Cancel serial #{appt['serial']} with {_loc(appt['doctor'])} on {appt['date']} at {appt['time']}."
    bn = f"{_loc(appt['doctor'], 'bn')}-এর {_bn(appt['date'])} তারিখের #{_bn(appt['serial'])} সিরিয়াল বাতিল করবেন।"
    return _pending({"appointmentId": appt["appointmentId"]}, en, bn, {"type": "serial", **appt})


def r_cancel_serial(ctx: Ctx, a: dict) -> dict:
    out = _call(clinic.cancel_appointment, a["appointmentId"], authorization=ctx.authorization)
    data = _appt_brief(out)
    return _result(data, {"type": "serial", **data, "route": "/(tabs)/serials"})


def t_queue_status(ctx: Ctx, a: dict) -> dict:
    appt = _pick_appointment(ctx, a) if (a.get("appointmentId") or a.get("serial") not in (None, "")) else None
    if appt is None:
        upcoming = sorted([x for x in _my_appointments(ctx) if x["status"] == "upcoming"],
                          key=lambda x: (x["date"], x["time"] or ""))
        if not upcoming:
            raise ToolError("You have no upcoming serial", "আপনার কোনো আসন্ন সিরিয়াল নেই", "no_serial")
        appt = upcoming[0]
    queue = _call(clinic.get_queue, appt["doctorId"], date=appt["date"], authorization=ctx.authorization)
    row = next((x for x in queue["items"] if x["appointmentId"] == appt["id"]), None)
    if row is None:
        raise ToolError("Serial not in the queue", "লাইনে সিরিয়ালটি পাওয়া যায়নি", "not_found")
    data = {**_appt_brief(appt), "nowServing": queue["nowServing"], "ahead": row["ahead"],
            "estimatedMinutes": row["estimatedMinutes"], "queueStatus": row["status"],
            "notStarted": appt["date"] > _today()}
    return _result(data, {"type": "queue_position", **data, "route": "/(tabs)/serials"})


def t_find_beds(ctx: Ctx, a: dict) -> dict:
    kind = a.get("bedType") or None
    area = str(a.get("area") or "").strip()
    out = []
    for h in beds.list_beds():
        free = {k: v["available"] for k, v in h["beds"].items() if v["total"] > 0}
        if kind and free.get(kind, 0) <= 0:
            continue
        if area and not _fuzzy_in(area, " ".join(_loc(h[f], lang) for f in ("name", "area")
                                                for lang in ("en", "bn"))):
            continue
        out.append({"hospitalId": h["id"], "name": h["name"], "area": h["area"], "free": free})
    out.sort(key=lambda h: -(h["free"].get(kind, 0) if kind else sum(h["free"].values())))
    out = out[:6]
    return _result({"bedType": kind, "hospitals": out}, {"type": "beds", "bedType": kind, "items": out,
                                                          "route": "/beds"})


BED_TYPES = ["general", "cabin", "icu", "ccu", "nicu"]


def p_hold_bed(ctx: Ctx, a: dict) -> dict:
    kind = a.get("bedType")
    if kind not in BED_TYPES:
        raise ToolError("Ask which bed type: general, cabin, icu, ccu or nicu", "কোন ধরনের বেড লাগবে?", "bed_type")
    h = get_db().bed_hospitals.find_one({"_id": a.get("hospitalId")})
    if h is None:
        raise ToolError("Hospital not found: call find_beds", "হাসপাতাল পাওয়া যায়নি", "hospital_not_found")
    free = h["beds"].get(kind, {}).get("available", 0)
    if free <= 0:
        raise ToolError("No bed of this type is free there", "সেখানে এই ধরনের বেড খালি নেই", "no_bed_free")
    args = {"hospitalId": h["_id"], "bedType": kind, "patientName": str(a.get("patientName") or "")[:80]}
    en = f"Hold one {kind.upper()} bed at {_loc(h['name'])} for 30 minutes ({free} free now)."
    bn = f"{_loc(h['name'], 'bn')}-এ একটি {kind.upper()} বেড ৩০ মিনিটের জন্য ধরে রাখবেন (এখন {_bn(free)}টি খালি)।"
    return _pending(args, en, bn, {"type": "bed_hold", "hospital": h["name"], "bedType": kind, "free": free})


def r_hold_bed(ctx: Ctx, a: dict) -> dict:
    out = _call(beds.request_bed, beds.BedRequestIn(**a), authorization=ctx.authorization)
    req = out["request"]
    data = {"requestId": req["id"], "reference": req["reference"], "hospital": req["hospitalName"],
            "bedType": req["bedType"], "expiresAt": req["expiresAt"]}
    return _result(data, {"type": "bed_hold", **data, "route": "/beds"})


def p_cancel_bed_hold(ctx: Ctx, a: dict) -> dict:
    holds = _call(beds.my_bed_holds, authorization=ctx.authorization)
    hold = next((h for h in holds if h["id"] == a.get("requestId")), None) or (holds[0] if len(holds) == 1 else None)
    if hold is None:
        raise ToolError("No active bed hold of yours found", "আপনার কোনো চালু বেড হোল্ড নেই", "not_found")
    en = f"Cancel bed hold {hold['reference']} at {_loc(hold['hospitalName'])}."
    bn = f"{_loc(hold['hospitalName'], 'bn')}-এর বেড হোল্ড {hold['reference']} বাতিল করবেন।"
    return _pending({"requestId": hold["id"]}, en, bn, {"type": "bed_hold", "reference": hold["reference"],
                                                         "hospital": hold["hospitalName"], "bedType": hold["bedType"]})


def r_cancel_bed_hold(ctx: Ctx, a: dict) -> dict:
    _call(beds.cancel_bed, a["requestId"], authorization=ctx.authorization)
    return _result({"cancelled": True, "requestId": a["requestId"]})


def t_find_ambulances(ctx: Ctx, a: dict) -> dict:
    kind = a.get("type") or None
    out = [{"ambulanceId": x["id"], "name": x["name"], "area": x["area"], "type": x["type"],
            "available": x["available"], "baseFare": x["baseFare"], "farePerKm": x["farePerKm"],
            "oxygen": x["oxygen"], "paramedic": x["paramedic"]}
           for x in ambulances.list_ambulances() if x["available"] > 0 and (not kind or x["type"] == kind)]
    out.sort(key=lambda x: -x["available"])
    out = out[:6]
    return _result({"ambulances": out}, {"type": "ambulances", "items": out, "route": "/ambulance"})


def p_request_ambulance(ctx: Ctx, a: dict) -> dict:
    amb = get_db().ambulances.find_one({"_id": a.get("ambulanceId")})
    if amb is None:
        raise ToolError("Ambulance service not found: call find_ambulances", "অ্যাম্বুলেন্স সেবা পাওয়া যায়নি",
                        "ambulance_not_found")
    if amb.get("available", 0) <= 0:
        raise ToolError("No vehicle of this service is free", "এই সেবার কোনো গাড়ি এখন খালি নেই", "no_ambulance_free")
    pickup = str(a.get("pickup") or "").strip()[:200]
    if not pickup:
        raise ToolError("Ask for the pickup address", "কোথা থেকে নেবে, ঠিকানা জিজ্ঞেস করুন", "pickup_required")
    en = f"Book a {amb['type'].upper()} ambulance from {_loc(amb['name'])} to pick up at {pickup}. Base fare ৳{amb['baseFare']}."
    bn = f"{_loc(amb['name'], 'bn')}-এর {amb['type'].upper()} অ্যাম্বুলেন্স {pickup} থেকে নেবেন। শুরুর ভাড়া ৳{_bn(amb['baseFare'])}।"
    return _pending({"ambulanceId": amb["_id"], "pickup": pickup}, en, bn,
                    {"type": "ambulance_booking", "name": amb["name"], "pickup": pickup, "driverPhone": None})


def r_request_ambulance(ctx: Ctx, a: dict) -> dict:
    out = _call(ambulances.request_ambulance, ambulances.AmbulanceRequestIn(**a), authorization=ctx.authorization)
    req = out["request"]
    data = {"requestId": req["id"], "reference": req["reference"], "name": req["ambulanceName"],
            "driverPhone": req["driverPhone"], "etaMinutes": req["etaMinutes"], "pickup": req["pickup"]}
    return _result(data, {"type": "ambulance_booking", **data, "route": "/ambulance"})


def p_cancel_ambulance(ctx: Ctx, a: dict) -> dict:
    mine = _call(ambulances.my_ambulance_bookings, authorization=ctx.authorization)
    booking = next((b for b in mine if b["id"] == a.get("requestId")), None) or (mine[0] if len(mine) == 1 else None)
    if booking is None:
        raise ToolError("No active ambulance booking of yours found", "আপনার কোনো চালু অ্যাম্বুলেন্স বুকিং নেই", "not_found")
    en = f"Cancel ambulance booking {booking['reference']} ({_loc(booking['ambulanceName'])})."
    bn = f"অ্যাম্বুলেন্স বুকিং {booking['reference']} ({_loc(booking['ambulanceName'], 'bn')}) বাতিল করবেন।"
    return _pending({"requestId": booking["id"]}, en, bn, None)


def r_cancel_ambulance(ctx: Ctx, a: dict) -> dict:
    _call(ambulances.cancel_ambulance, a["requestId"], authorization=ctx.authorization)
    return _result({"cancelled": True, "requestId": a["requestId"]})


def _records(ctx: Ctx) -> dict:
    return _call(care.my_records, authorization=ctx.authorization)


def _rx_brief(rx: dict) -> dict:
    doc = get_db().doctors.find_one({"_id": rx["doctorId"]}) or {}
    return {"prescriptionId": rx["id"], "date": rx["date"], "doctor": doc.get("name"), "diagnosis": rx["diagnosis"],
            "medicines": [{"name": m["name"], "schedule": m.get("schedule")} for m in rx["medicines"]],
            "tests": rx["tests"], "followUpDate": rx.get("followUpDate")}


def t_my_prescriptions(ctx: Ctx, a: dict) -> dict:
    items = [_rx_brief(rx) for rx in _records(ctx)["prescriptions"][:5]]
    return _result({"prescriptions": items}, {"type": "prescriptions", "items": items, "route": "/prescription"})


def t_my_records(ctx: Ctx, a: dict) -> dict:
    rec = _records(ctx)
    reports = [{"reportId": r["id"], "title": r["title"], "date": r["date"], "summary": r.get("summary"),
                "rows": [{"test": x["test"], "result": x.get("result") if x.get("result") is not None else x.get("resultText"),
                          "normal": x["normal"], "status": x["status"]} for x in r["rows"]],
                "sharedWithDoctor": bool(r.get("sharedWithDoctorId"))} for r in rec["reports"][:3]]
    data = {"prescriptions": [_rx_brief(rx) for rx in rec["prescriptions"][:3]], "reports": reports,
            "checkins": [{k: c.get(k) for k in ("date", "mood", "tempF", "symptoms", "redFlag")} for c in rec["checkins"][:3]],
            "medicineOrders": [{k: o.get(k) for k in ("id", "pharmacyName", "status", "price")} for o in rec["orders"][:3]]}
    return _result(data, {"type": "records", **data, "route": "/(tabs)/records"})


def _latest_rx(ctx: Ctx, rx_id: str | None) -> dict:
    prescriptions = _records(ctx)["prescriptions"]
    rx = next((p for p in prescriptions if p["id"] == rx_id), None) if rx_id else (prescriptions[0] if prescriptions else None)
    if rx is None:
        raise ToolError("No prescription found", "কোনো প্রেসক্রিপশন পাওয়া যায়নি", "not_found")
    return rx


def t_pharmacies_for_prescription(ctx: Ctx, a: dict) -> dict:
    rx = _latest_rx(ctx, a.get("prescriptionId"))
    options = _call(care.rx_pharmacies, rx["id"], authorization=ctx.authorization)
    data = {"prescriptionId": rx["id"], "pharmacies": [{"pharmacyId": o["id"], "name": o["name"], "detail": o["detail"],
                                                         "price": o["price"], "inStock": o["inStock"], "total": o["total"]}
                                                        for o in options]}
    return _result(data, {"type": "pharmacies", **data, "route": "/prescription"})


def p_reserve_medicine(ctx: Ctx, a: dict) -> dict:
    rx = _latest_rx(ctx, a.get("prescriptionId"))
    options = _call(care.rx_pharmacies, rx["id"], authorization=ctx.authorization)
    option = next((o for o in options if o["id"] == a.get("pharmacyId")), None)
    if option is None:
        raise ToolError("Ask which pharmacy (call pharmacies_for_prescription)", "কোন ফার্মেসিতে, জিজ্ঞেস করুন",
                        "pharmacy_required")
    en = (f"Reserve your prescription of {rx['date']} at {_loc(option['name'])}: {option['inStock']} of "
          f"{option['total']} medicines in stock, ৳{option['price']}.")
    bn = (f"{_bn(rx['date'])} তারিখের প্রেসক্রিপশন {_loc(option['name'], 'bn')}-এ রিজার্ভ করবেন: "
          f"{_bn(option['total'])}টির মধ্যে {_bn(option['inStock'])}টি আছে, ৳{_bn(option['price'])}।")
    return _pending({"prescriptionId": rx["id"], "pharmacyId": option["id"]}, en, bn,
                    {"type": "pharmacy_choice", "pharmacy": option})


def r_reserve_medicine(ctx: Ctx, a: dict) -> dict:
    out = _call(care.create_order, care.OrderIn(**a), authorization=ctx.authorization)
    data = {k: out.get(k) for k in ("id", "pharmacyName", "price", "status", "unavailableMedicineIds")}
    return _result(data, {"type": "order", **data, "route": "/prescription"})


def p_recovery_checkin(ctx: Ctx, a: dict) -> dict:
    mood = a.get("mood")
    if mood not in ("better", "same", "worse"):
        raise ToolError("Ask whether they feel better, same or worse", "আগের চেয়ে ভালো, একই, নাকি খারাপ?", "mood_required")
    if a.get("tempF") in (None, ""):
        raise ToolError("Ask for the temperature in °F", "তাপমাত্রা কত (°F)?", "temp_required")
    temp = float(str(a["tempF"]).translate(_BN_DIGITS))
    symptoms = [x for x in a.get("symptoms") or [] if x in ("belly", "bleeding", "vomiting", "weakness")]
    args = {"mood": mood, "tempF": temp, "symptoms": symptoms, "tookMeds": bool(a.get("tookMeds", True))}
    try:
        args["prescriptionId"] = _latest_rx(ctx, a.get("prescriptionId"))["id"]
    except ToolError:
        pass
    en = f"Save today's check-in: {mood}, {temp}°F, symptoms: {', '.join(symptoms) or 'none'}."
    bn = f"আজকের চেক-ইন সেভ করবেন: অবস্থা {mood}, তাপমাত্রা {_bn(temp)}°F, উপসর্গ: {', '.join(symptoms) or 'নেই'}।"
    return _pending(args, en, bn, None)


def r_recovery_checkin(ctx: Ctx, a: dict) -> dict:
    out = _call(care.create_checkin, care.CheckInIn(**a), authorization=ctx.authorization)
    data = {k: out.get(k) for k in ("id", "date", "mood", "tempF", "symptoms", "redFlag")}
    if out.get("redFlag"):
        data["advice"] = "Red flag: tell them to book a doctor today, and to call 999 if it gets worse."
    return _result(data, {"type": "checkin", **data, "route": "/checkin"})


def p_share_report(ctx: Ctx, a: dict) -> dict:
    reports = _records(ctx)["reports"]
    report = next((r for r in reports if r["id"] == a.get("reportId")), None) or (reports[0] if reports else None)
    if report is None:
        raise ToolError("No report found", "কোনো রিপোর্ট পাওয়া যায়নি", "not_found")
    en = f"Share your {_loc(report['title'])} ({report['date']}) with your doctor."
    bn = f"আপনার {_loc(report['title'], 'bn')} ({_bn(report['date'])}) ডাক্তারের সাথে শেয়ার করবেন।"
    return _pending({"reportId": report["id"]}, en, bn, None)


def r_share_report(ctx: Ctx, a: dict) -> dict:
    out = _call(care.share_report, a["reportId"], authorization=ctx.authorization)
    return _result({"reportId": out["id"], "shared": bool(out.get("sharedWithDoctorId"))},
                   {"type": "report_shared", "title": out["title"], "route": "/report"})


PROFILE_FIELDS = ("name", "email", "age", "gender", "district", "area", "bloodGroup", "allergies", "emergencyContact")


def p_update_profile(ctx: Ctx, a: dict) -> dict:
    changes = {k: str(v).strip() for k, v in a.items() if k in PROFILE_FIELDS and v not in (None, "")}
    if not changes:
        raise ToolError("Ask what to change", "কী পরিবর্তন করবেন?", "nothing_to_change")
    if "gender" in changes and changes["gender"] not in ("female", "male", "other"):
        raise ToolError("Gender must be female, male or other", "লিঙ্গ: নারী, পুরুষ বা অন্য", "gender_invalid")
    lines = ", ".join(f"{k}: {v}" for k, v in changes.items())
    return _pending(changes, f"Update your profile — {lines}.", f"প্রোফাইল আপডেট করবেন — {lines}।",
                    {"type": "profile", "changes": changes})


def r_update_profile(ctx: Ctx, a: dict) -> dict:
    out = _call(accounts.update_me, accounts.ProfilePatch(**a), authorization=ctx.authorization)
    data = {k: out.get(k) for k in PROFILE_FIELDS}
    return _result(data, {"type": "profile", "changes": a, "route": "/my-profile"})


# ------------------------------- open a manual screen -------------------------------

SCREENS: dict[str, dict[str, dict]] = {
    "patient": {
        "/(tabs)": _both("Home", "হোম"), "/(tabs)/doctors": _both("Doctors", "ডাক্তার"),
        "/(tabs)/serials": _both("My serials / live queue", "আমার সিরিয়াল"),
        "/(tabs)/records": _both("Health records", "স্বাস্থ্য রেকর্ড"), "/new-serial": _both("Book a serial", "সিরিয়াল নিন"),
        "/beds": _both("Emergency beds", "জরুরি বেড"), "/ambulance": _both("Ambulance", "অ্যাম্বুলেন্স"),
        "/emergency": _both("Emergency 999", "জরুরি ৯৯৯"), "/prescription": _both("Prescription & medicine", "প্রেসক্রিপশন"),
        "/report": _both("Lab report", "রিপোর্ট"), "/checkin": _both("Recovery check-in", "রিকভারি চেক-ইন"),
        "/my-profile": _both("My profile", "আমার প্রোফাইল"), "/edit-profile": _both("Edit profile", "প্রোফাইল এডিট"),
    },
    "receptionist": {"/(receptionist)": _both("Front desk", "ফ্রন্ট ডেস্ক"),
                     "/(receptionist)/walk-in": _both("Add walk-in", "ওয়াক-ইন যোগ")},
    "doctor": {"/(doctor)": _both("Today's patients", "আজকের রোগী"), "/(doctor)/consult": _both("Consultation", "পরামর্শ"),
               "/(doctor)/schedule": _both("Visiting hours", "ভিজিটিং সময়")},
    "pharmacist": {"/(pharmacist)": _both("Pharmacy orders", "ফার্মেসি অর্ডার")},
    "hospitalAdmin": {"/(hospital-admin)": _both("Hospital dashboard", "হাসপাতাল ড্যাশবোর্ড")},
    "superAdmin": {"/(super-admin)": _both("Platform dashboard", "প্ল্যাটফর্ম ড্যাশবোর্ড")},
}
COMMON_SCREENS = {"/my-profile": _both("My profile", "আমার প্রোফাইল"), "/edit-profile": _both("Edit profile", "প্রোফাইল এডিট"),
                  "/change-password": _both("Change password", "পাসওয়ার্ড বদল")}


def screens_for(role: str) -> dict[str, dict]:
    return {**SCREENS.get(role, {}), **COMMON_SCREENS}


def t_open_screen(ctx: Ctx, a: dict) -> dict:
    route = str(a.get("route", ""))
    screens = screens_for(ctx.role)
    if route not in screens:
        raise ToolError(f"Unknown screen. Choose one of {list(screens)}", "এই স্ক্রিন নেই", "screen_unknown")
    return _result({"route": route, "label": screens[route]}, {"type": "screen", "route": route, "label": screens[route]})


# ------------------------------------- staff -------------------------------------

def _workplace_ids(ctx: Ctx) -> list[str]:
    return _call(clinic.my_workplace, authorization=ctx.authorization)["doctorIds"]


def _doctor_names(ids: list[str]) -> list[dict]:
    return [{"doctorId": d, "name": (get_db().doctors.find_one({"_id": d}, {"name": 1}) or {}).get("name")} for d in ids]


def _pick_doctor(ctx: Ctx, a: dict) -> str:
    if a.get("doctorId"):
        return str(a["doctorId"])  # the route checks this doctor belongs to the user's workplace
    ids = _workplace_ids(ctx)
    if len(ids) == 1:
        return ids[0]
    if not ids:
        raise ToolError("You have no doctor's queue", "আপনার কোনো ডাক্তারের লাইন নেই", "no_workplace")
    raise ToolError("Ask which doctor", "কোন ডাক্তারের লাইন, জিজ্ঞেস করুন", "doctor_required",
                    doctors=_doctor_names(ids))


def _queue(ctx: Ctx, doctor_id: str, day: str | None = None) -> dict:
    return _call(clinic.get_queue, doctor_id, date=day, authorization=ctx.authorization)


def _row_brief(row: dict) -> dict:
    return {"appointmentId": row["appointmentId"], "serial": row["serialNumber"], "patientName": row["patientName"],
            "age": row.get("age"), "status": row["status"], "checkedIn": row["checkedIn"], "urgent": row["priority"],
            "walkIn": row["walkIn"], "time": row.get("time"), "reason": row.get("summary")}


def _find_row(ctx: Ctx, a: dict) -> tuple[str, dict]:
    """(doctorId, queue row) for an appointment id, or a serial number in a workplace doctor's queue today."""
    if a.get("appointmentId"):
        doc = get_db().queue.find_one({"_id": a["appointmentId"]}, {"doctorId": 1, "date": 1})
        if doc:
            row = next((r for r in _queue(ctx, doc["doctorId"], doc.get("date"))["items"]
                        if r["appointmentId"] == a["appointmentId"]), None)
            if row:
                return doc["doctorId"], row
        raise ToolError("Patient not found in your queue", "আপনার লাইনে এই রোগী নেই", "not_found")
    if a.get("serial") in (None, ""):
        raise ToolError("Ask for the serial number", "সিরিয়াল নম্বর কত?", "serial_required")
    serial = _int(a["serial"], "serial")
    ids = [str(a["doctorId"])] if a.get("doctorId") else _workplace_ids(ctx)
    matches = [(d, r) for d in ids for r in _queue(ctx, d)["items"] if r["serialNumber"] == serial]
    if not matches:
        raise ToolError(f"No serial #{serial} in today's queue", f"আজকের লাইনে #{_bn(serial)} নেই", "not_found")
    if len(matches) > 1:
        raise ToolError("Several doctors have this serial: ask which doctor", "কোন ডাক্তারের লাইনে?",
                        "doctor_required", doctors=_doctor_names([d for d, _ in matches]))
    return matches[0]


def t_today_queue(ctx: Ctx, a: dict) -> dict:
    ids = [str(a["doctorId"])] if a.get("doctorId") else _workplace_ids(ctx)
    if not ids:
        raise ToolError("You have no doctor's queue", "আপনার কোনো ডাক্তারের লাইন নেই", "no_workplace")
    queues = []
    for d in ids[:6]:
        q = _queue(ctx, d, _day(a["date"]) if a.get("date") else None)
        rows = [_row_brief(r) for r in q["items"]]
        # Counted here so the model never has to count rows itself (it miscounts, e.g. adds the one being seen).
        counts = {status: sum(1 for r in rows if r["status"] == status) for status in sorted({r["status"] for r in rows})}
        queues.append({"doctorId": d, "doctor": _doctor_names([d])[0]["name"], "nowServing": q["nowServing"],
                       "counts": {"total": len(rows), **counts}, "patients": rows})
    route = {"doctor": "/(doctor)", "receptionist": "/(receptionist)"}.get(ctx.role, "/(hospital-admin)")
    return _result({"queues": queues}, {"type": "queue_list", "queues": queues, "route": route})


def _row_action(label_en: str, label_bn: str, fn: Callable, extra: Callable[[dict], dict] | None = None):
    """A write tool on one queue row (check-in, no-show, restore, ...)."""
    def prepare(ctx: Ctx, a: dict) -> dict:
        doctor_id, row = _find_row(ctx, a)
        name = row["patientName"]
        doc_name = _doctor_names([doctor_id])[0]["name"]
        args = {"appointmentId": row["appointmentId"], **(extra(a) if extra else {})}
        en = f"{label_en}: #{row['serialNumber']} {_loc(name)} ({_loc(doc_name)})."
        bn = f"{label_bn}: #{_bn(row['serialNumber'])} {_loc(name, 'bn')} ({_loc(doc_name, 'bn')})।"
        return _pending(args, en, bn, {"type": "queue_row", "row": _row_brief(row), "doctor": doc_name})

    def run(ctx: Ctx, a: dict) -> dict:
        args = {k: v for k, v in a.items() if k != "appointmentId"}
        q = fn(a["appointmentId"], args, ctx) if extra else _call(fn, a["appointmentId"], authorization=ctx.authorization)
        row = next((r for r in q["items"] if r["appointmentId"] == a["appointmentId"]), None)
        data = {"nowServing": q["nowServing"], "row": _row_brief(row) if row else None}
        return _result(data, {"type": "queue_row", **data})
    return prepare, run


def _urgent(appointment_id: str, args: dict, ctx: Ctx) -> dict:
    return _call(clinic.set_priority, appointment_id, clinic.PriorityIn(reason=args["reason"], note=args.get("note", "")),
                 authorization=ctx.authorization)


URGENT_REASONS = ["high_fever", "severe_pain", "breathing", "very_weak", "abnormal_report", "other"]


def _urgent_args(a: dict) -> dict:
    reason = a.get("reason") if a.get("reason") in URGENT_REASONS else "other"
    return {"reason": reason, "note": str(a.get("note") or "")[:120]}


p_check_in, r_check_in = _row_action("Check in", "চেক-ইন", clinic.check_in)
p_no_show, r_no_show = _row_action("Mark no-show", "নো-শো করবেন", clinic.no_show)
p_restore, r_restore = _row_action("Restore to the queue", "লাইনে ফিরিয়ে আনবেন", clinic.restore)
p_clear_urgent, r_clear_urgent = _row_action("Remove urgent priority", "জরুরি অগ্রাধিকার সরাবেন", clinic.remove_priority)
p_mark_urgent, r_mark_urgent = _row_action("See first (urgent)", "আগে দেখাবেন (জরুরি)", _urgent, _urgent_args)


def p_finish_visit(ctx: Ctx, a: dict) -> dict:
    return _row_action("Finish the visit without a prescription", "প্রেসক্রিপশন ছাড়া ভিজিট শেষ করবেন", care.finish_visit)[0](ctx, a)


def r_finish_visit(ctx: Ctx, a: dict) -> dict:
    return _row_action("", "", care.finish_visit)[1](ctx, a)


def p_add_walk_in(ctx: Ctx, a: dict) -> dict:
    doctor_id = _pick_doctor(ctx, a)
    name = str(a.get("name") or "").strip()[:80]
    if not name:
        raise ToolError("Ask for the patient's name", "রোগীর নাম কী?", "name_required")
    urgent = a.get("urgentReason") if a.get("urgentReason") in URGENT_REASONS else None
    args = {"doctorId": doctor_id, "name": name, "phone": str(a.get("phone") or "")[:20],
            "age": _int(a["age"], "age") if a.get("age") not in (None, "") else 0,
            "reason": str(a.get("reason") or "")[:300], "urgentReason": urgent}
    doc_name = _doctor_names([doctor_id])[0]["name"]
    en = f"Add walk-in {name} to {_loc(doc_name)}'s queue today{' as urgent' if urgent else ''}."
    bn = f"আজ {_loc(doc_name, 'bn')}-এর লাইনে ওয়াক-ইন {name} যোগ করবেন{' (জরুরি)' if urgent else ''}।"
    return _pending(args, en, bn, {"type": "walk_in", "name": name, "doctor": doc_name})


def r_add_walk_in(ctx: Ctx, a: dict) -> dict:
    body = care.WalkInIn(name=a["name"], phone=a["phone"], age=a["age"], reason=a["reason"], urgentReason=a["urgentReason"])
    out = _call(care.walk_in, a["doctorId"], body, authorization=ctx.authorization)
    data = {"serial": out["serialNumber"], "appointmentId": out["appointmentId"], "name": a["name"],
            "doctor": _doctor_names([a["doctorId"]])[0]["name"]}
    return _result(data, {"type": "serial", **data, "route": "/(receptionist)"})


def p_call_next(ctx: Ctx, a: dict) -> dict:
    doctor_id = _pick_doctor(ctx, a)
    q = _queue(ctx, doctor_id)
    waiting = sorted([r for r in q["items"] if r["status"] == "waiting"], key=lambda r: r["ahead"])
    if not waiting:
        raise ToolError("No patients waiting", "কেউ অপেক্ষায় নেই", "queue_empty")
    nxt = waiting[0]
    doc_name = _doctor_names([doctor_id])[0]["name"]
    en = f"Call the next patient for {_loc(doc_name)}: #{nxt['serialNumber']} {_loc(nxt['patientName'])} (now serving #{q['nowServing']})."
    bn = f"{_loc(doc_name, 'bn')}-এর পরের রোগী ডাকবেন: #{_bn(nxt['serialNumber'])} {_loc(nxt['patientName'], 'bn')} (এখন চলছে #{_bn(q['nowServing'])})।"
    return _pending({"doctorId": doctor_id}, en, bn, {"type": "queue_row", "row": _row_brief(nxt), "doctor": doc_name})


def r_call_next(ctx: Ctx, a: dict) -> dict:
    q = _call(clinic.call_next, a["doctorId"], authorization=ctx.authorization)
    row = next((r for r in q["items"] if r["serialNumber"] == q["nowServing"]), None)
    data = {"nowServing": q["nowServing"], "row": _row_brief(row) if row else None}
    return _result(data, {"type": "queue_row", **data, "route": "/(doctor)" if ctx.role == "doctor" else "/(receptionist)"})


def t_daily_report(ctx: Ctx, a: dict) -> dict:
    out = _call(care.daily_report, _day(a["date"]) if a.get("date") else None, authorization=ctx.authorization)
    return _result(out, {"type": "daily_report", **out})


def t_alerts(ctx: Ctx, a: dict) -> dict:
    alerts = _call(emergency.list_alerts, authorization=ctx.authorization)
    show = [x for x in alerts if a.get("includeClosed") or x["status"] != "resolved"][:10]
    items = [{k: x.get(k) for k in ("id", "patientName", "phone", "message", "location", "source", "status", "createdAt")}
             for x in show]
    return _result({"alerts": items}, {"type": "alerts", "items": items})


def p_update_alert(ctx: Ctx, a: dict) -> dict:
    status = a.get("status")
    if status not in ("acknowledged", "resolved"):
        raise ToolError("Status must be acknowledged or resolved", "স্ট্যাটাস: acknowledged বা resolved", "status_invalid")
    alerts = _call(emergency.list_alerts, authorization=ctx.authorization)
    alert = next((x for x in alerts if x["id"] == a.get("alertId")), None)
    if alert is None:
        raise ToolError("Alert not found: call alerts", "অ্যালার্ট পাওয়া যায়নি", "not_found")
    en = f"Mark the alert from {alert['patientName']} ({alert['message'][:60]}) as {status}."
    bn = f"{alert['patientName']}-এর অ্যালার্ট ({alert['message'][:60]}) {status} করবেন।"
    return _pending({"alertId": alert["id"], "status": status}, en, bn, None)


def r_update_alert(ctx: Ctx, a: dict) -> dict:
    out = _call(emergency.patch_alert, a["alertId"], emergency.AlertPatch(status=a["status"]),
                authorization=ctx.authorization)
    return _result({"alertId": out["id"], "status": out["status"]})


# ------------------------------------- doctor -------------------------------------

def t_my_queue(ctx: Ctx, a: dict) -> dict:
    return t_today_queue(ctx, {"date": a.get("date")})


def t_patient_summary(ctx: Ctx, a: dict) -> dict:
    doctor_id, row = _find_row(ctx, a)
    raw = get_db().queue.find_one({"_id": row["appointmentId"]}) or {}
    previous, shared = [], []
    if raw.get("patientUserId"):
        db = get_db()
        for rx in db.prescriptions.find({"patientUserId": raw["patientUserId"], "doctorId": doctor_id}).sort("createdAt", -1).limit(3):
            previous.append({"date": rx["date"], "diagnosis": rx.get("diagnosis"),
                             "medicines": [m["name"] for m in rx.get("medicines", [])]})
        for rep in db.reports.find({"patientUserId": raw["patientUserId"], "sharedWithDoctorId": doctor_id}).limit(3):
            shared.append({"title": rep["title"], "date": rep["date"],
                           "notNormal": [{"test": x["test"], "status": x["status"]} for x in rep.get("rows", [])
                                         if x.get("status") != "normal"]})
    data = {**_row_brief(row), "previousPrescriptions": previous, "sharedReports": shared}
    return _result(data, {"type": "patient", **data, "route": "/(doctor)"})


_UNIT_WORDS = {"mg", "ml", "gm", "g", "mcg", "tab", "tablet", "cap", "capsule", "syrup", "syp", "inj", "injection",
               "drop", "drops", "cream", "ointment", "মি", "গ্রা", "ট্যাবলেট", "ক্যাপসুল", "সিরাপ"}


def _key_words(name: str) -> list[str]:
    words = re.findall(r"[a-z\u0980-\u09FF]+", name.lower())
    return [w for w in words if w not in _UNIT_WORDS and len(w) >= 3]


def _dictated(name: str, said: str, also: list[str] | None = None) -> bool:
    """True when the medicine's name (or its catalog name in the other script) is in the doctor's own words."""
    said_words = re.findall(r"[a-z\u0980-\u09FF]+", said.lower())
    for candidate in [name, *(also or [])]:
        keys = _key_words(candidate)
        if keys and all(any(w == k or (len(k) >= 5 and difflib.SequenceMatcher(None, w, k).ratio() >= 0.85)
                            for w in said_words) for k in keys[:1]):
            return True
    return False


def t_draft_prescription(ctx: Ctx, a: dict) -> dict:
    """A draft from the doctor's own dictation only. A medicine the doctor did not say is never added."""
    doctor_id, row = _find_row(ctx, a)
    said = " ".join(ctx.user_texts).translate(_BN_DIGITS)
    catalog_meds = list(get_db().medicines.find())
    items, rejected, display = [], [], []
    for med in (a.get("medicines") or [])[:20]:
        name = " ".join(str(med.get("name", "")).split())[:80]
        if not name:
            continue
        known = next((m for m in catalog_meds if _key_words(m["name"]["en"])[:1] == _key_words(name)[:1]
                      or _key_words(m["name"]["bn"])[:1] == _key_words(name)[:1]), None)
        alt = [known["name"]["en"], known["name"]["bn"]] if known else []
        if not _dictated(name, said, alt):
            rejected.append(name)
            continue
        dose = {k: max(0, min(4, int(med.get(k) or 0))) for k in ("morning", "noon", "night")}
        meal = med.get("meal") if med.get("meal") in ("before", "after", "any") else "after"
        days = int(med.get("days") or 0)
        if days and str(days) not in re.findall(r"\d+", said):
            days = 0  # a number the doctor did not say is left out, not guessed
        item = {"id": known["_id"] if known else "", "name": "" if known else name,
                "dose": {**dose, "meal": meal} if any(dose.values()) else None, "days": days,
                "note": str(med.get("note") or "")[:120]}
        items.append(item)
        display.append({"name": known["name"] if known else _both(name, name), "dose": item["dose"], "days": days,
                        "note": item["note"]})
    tests = [str(t).strip()[:60] for t in (a.get("tests") or []) if str(t).strip()][:20]
    tests_rejected = [t for t in tests if not _dictated(t, said) and t.lower() not in said.lower()]
    tests = [t for t in tests if t not in tests_rejected]
    follow = a.get("followUpDays")
    follow = int(follow) if follow not in (None, "") and str(follow) in re.findall(r"\d+", said) else None
    diagnosis = str(a.get("diagnosis") or "").strip()[:300]
    if not items and not tests and not diagnosis:
        raise ToolError("Nothing to prescribe from the doctor's words", "ডাক্তারের কথায় কোনো ওষুধ/টেস্ট/রোগনির্ণয় পাওয়া যায়নি",
                        "prescription_empty", rejected=rejected)
    draft_id = uuid.uuid4().hex[:8]
    payload = {"appointmentId": row["appointmentId"], "diagnosis": diagnosis, "items": items, "tests": tests,
               "followUpDays": follow}
    ctx.state.setdefault("drafts", {})[draft_id] = {"payload": payload, "display": display,
                                                    "patient": _row_brief(row)}
    data = {"draftId": draft_id, "patient": _row_brief(row), "diagnosis": diagnosis, "medicines": display,
            "tests": tests, "followUpDays": follow, "notAdded": rejected + tests_rejected}
    if rejected or tests_rejected:
        data["notice"] = "Items in notAdded were NOT in the doctor's own words and were left out. Never add them."
    return _result(data, {"type": "rx_draft", **data, "route": "/(doctor)/consult"})


def p_send_prescription(ctx: Ctx, a: dict) -> dict:
    draft = ctx.state.get("drafts", {}).get(str(a.get("draftId", "")))
    if draft is None:
        raise ToolError("Draft not found: call draft_prescription first", "আগে প্রেসক্রিপশনের খসড়া করুন", "draft_not_found")
    p = draft["payload"]
    meds_en = "; ".join(f"{_loc(m['name'])}" + (f" {m['days']}d" if m["days"] else "") for m in draft["display"]) or "no medicine"
    meds_bn = "; ".join(f"{_loc(m['name'], 'bn')}" + (f" {_bn(m['days'])} দিন" if m["days"] else "") for m in draft["display"]) or "কোনো ওষুধ নেই"
    patient = draft["patient"]
    en = (f"Send the prescription to #{patient['serial']} {_loc(patient['patientName'])} and finish the visit. "
          f"Diagnosis: {p['diagnosis'] or '-'}. Medicines: {meds_en}. Tests: {', '.join(p['tests']) or '-'}.")
    bn = (f"#{_bn(patient['serial'])} {_loc(patient['patientName'], 'bn')}-কে প্রেসক্রিপশন পাঠিয়ে ভিজিট শেষ করবেন। "
          f"রোগনির্ণয়: {p['diagnosis'] or '-'}। ওষুধ: {meds_bn}। টেস্ট: {', '.join(p['tests']) or '-'}।")
    return _pending(p, en, bn, {"type": "rx_draft", "patient": patient, "diagnosis": p["diagnosis"],
                                "medicines": draft["display"], "tests": p["tests"], "followUpDays": p["followUpDays"]})


def r_send_prescription(ctx: Ctx, a: dict) -> dict:
    body = care.PrescriptionIn(appointmentId=a["appointmentId"], diagnosis=a["diagnosis"],
                               items=[care.RxItemIn(**x) for x in a["items"]], tests=a["tests"],
                               followUpDays=a.get("followUpDays"))
    out = _call(care.create_prescription, body, authorization=ctx.authorization)
    data = {"prescriptionId": out["id"], "patientName": out["patientName"], "medicines": len(out["medicines"]),
            "tests": out["tests"], "followUpDate": out.get("followUpDate")}
    return _result(data, {"type": "rx_sent", **data, "route": "/(doctor)"})


def p_update_schedule(ctx: Ctx, a: dict) -> dict:
    days = sorted({_int(d, "weekday") for d in a.get("weekdays") or []})
    times = sorted({_time(t) for t in a.get("slotTimes") or []})
    if not days or not times:
        raise ToolError("Ask for the days (0=Sun..6=Sat) and the times", "কোন দিন আর কোন সময়ে বসবেন?", "schedule_required")
    fee = _int(a["fee"], "fee") if a.get("fee") not in (None, "") else None
    names = [care.DAY_NAMES["en"][d] for d in days]
    en = f"Set your visiting days to {', '.join(names)} at {', '.join(times)}" + (f", fee ৳{fee}." if fee else ".")
    bn = f"ভিজিটিং দিন {', '.join(care.DAY_NAMES['bn'][d] for d in days)}, সময় {', '.join(_bn(t) for t in times)}" + (
        f", ফি ৳{_bn(fee)}।" if fee else "।")
    return _pending({"weekdays": days, "slotTimes": times, "fee": fee}, en, bn, None)


def r_update_schedule(ctx: Ctx, a: dict) -> dict:
    out = _call(care.save_schedule, care.ScheduleIn(**a), authorization=ctx.authorization)
    return _result({"slotTimes": out.get("slotTimes"), "fee": out.get("fee")}, {"type": "schedule", "route": "/(doctor)/schedule"})


# ----------------------------------- pharmacist -----------------------------------

def _orders(ctx: Ctx) -> dict:
    return _call(care.pharmacy_orders, authorization=ctx.authorization)


def t_incoming_prescriptions(ctx: Ctx, a: dict) -> dict:
    inbox = _orders(ctx)
    open_ = [o for o in inbox["orders"] if a.get("includeDone") or o["status"] in ("requested", "accepted", "partial")]
    items = [{"orderId": o["id"], "patientName": o["patientName"], "status": o["status"], "price": o["price"],
              "medicines": [{"id": m["id"], "name": m["name"]} for m in o.get("medicines", [])],
              "missing": o.get("unavailableMedicineIds"), "createdAt": o["createdAt"]} for o in open_[:10]]
    return _result({"pharmacy": inbox["pharmacy"], "orders": items}, {"type": "orders", "items": items, "route": "/(pharmacist)"})


def _order(ctx: Ctx, a: dict, statuses: tuple) -> dict:
    orders = [o for o in _orders(ctx)["orders"] if o["status"] in statuses]
    order = next((o for o in orders if o["id"] == a.get("orderId")), None) or (orders[0] if len(orders) == 1 and not a.get("orderId") else None)
    if order is None:
        raise ToolError("Order not found: call incoming_prescriptions", "অর্ডার পাওয়া যায়নি", "not_found")
    return order


def p_reserve_stock(ctx: Ctx, a: dict) -> dict:
    order = _order(ctx, a, ("requested",))
    meds = order.get("medicines", [])
    missing = []
    for want in a.get("unavailable") or []:
        hit_ = next((m for m in meds if m["id"] == want or _fuzzy_in(str(want), _loc(m["name"]) + " " + _loc(m["name"], "bn"))), None)
        if hit_ and hit_["id"] not in missing:
            missing.append(hit_["id"])
    status = "partial" if missing else "accepted"
    names = [_loc(m["name"]) for m in meds if m["id"] in missing]
    en = f"Accept the order for {_loc(order['patientName'])}" + (f" without {', '.join(names)}." if names else " in full.")
    bn = f"{_loc(order['patientName'], 'bn')}-এর অর্ডার গ্রহণ করবেন" + (f" ({', '.join(names)} ছাড়া)।" if names else " (সব ওষুধসহ)।")
    return _pending({"orderId": order["id"], "status": status, "unavailableIds": missing}, en, bn,
                    {"type": "order", "id": order["id"], "patientName": order["patientName"], "status": status})


def r_reserve_stock(ctx: Ctx, a: dict) -> dict:
    out = _call(care.respond_order, a["orderId"], care.RespondIn(status=a["status"], unavailableIds=a["unavailableIds"]),
                authorization=ctx.authorization)
    data = {k: out.get(k) for k in ("id", "status", "price", "unavailableMedicineIds")}
    return _result(data, {"type": "order", **data, "route": "/(pharmacist)"})


def p_reject_order(ctx: Ctx, a: dict) -> dict:
    order = _order(ctx, a, ("requested",))
    return _pending({"orderId": order["id"], "status": "rejected", "unavailableIds": []},
                    f"Reject the order for {_loc(order['patientName'])}.",
                    f"{_loc(order['patientName'], 'bn')}-এর অর্ডার বাতিল (reject) করবেন।", None)


def p_mark_ready(ctx: Ctx, a: dict) -> dict:
    order = _order(ctx, a, ("accepted", "partial"))
    return _pending({"orderId": order["id"]}, f"Mark the order for {_loc(order['patientName'])} as ready for pickup.",
                    f"{_loc(order['patientName'], 'bn')}-এর অর্ডার প্রস্তুত (ready) করবেন।", None)


def r_mark_ready(ctx: Ctx, a: dict) -> dict:
    out = _call(care.order_ready, a["orderId"], authorization=ctx.authorization)
    return _result({"id": out["id"], "status": out["status"]}, {"type": "order", "id": out["id"], "status": out["status"],
                                                                 "patientName": out["patientName"], "route": "/(pharmacist)"})


# ---------------------------------- admins ----------------------------------

def t_pending_staff(ctx: Ctx, a: dict) -> dict:
    items = _call(staff.pending_staff, authorization=ctx.authorization)
    items = [{k: x.get(k) for k in ("phone", "name", "role", "hospitalName", "bmdc", "departmentId", "staffId",
                                    "designation", "requestedAt")} for x in items[:15]]
    return _result({"pending": items}, {"type": "staff", "items": items})


def _decision(approve: bool):
    def prepare(ctx: Ctx, a: dict) -> dict:
        pending = _call(staff.pending_staff, authorization=ctx.authorization)
        who = str(a.get("phone") or a.get("name") or "")
        person = next((p for p in pending if p["phone"] == who), None) or next(
            (p for p in pending if who and _fuzzy_in(who, p["name"])), None)
        if person is None:
            raise ToolError("No such pending staff: call pending_staff", "এমন কোনো অপেক্ষমাণ স্টাফ নেই", "not_found")
        verb_en, verb_bn = ("Approve", "অনুমোদন দেবেন") if approve else ("Reject", "প্রত্যাখ্যান করবেন")
        en = f"{verb_en} {person['name']} ({person['role']}, {_loc(person['hospitalName'])})."
        bn = f"{person['name']} ({person['role']}, {_loc(person['hospitalName'], 'bn')})-কে {verb_bn}।"
        return _pending({"phone": person["phone"]}, en, bn, {"type": "staff", "items": [person]})

    def run(ctx: Ctx, a: dict) -> dict:
        out = _call(staff.decide, a["phone"], staff.Decision(approve=approve), authorization=ctx.authorization)
        return _result({"phone": out["phone"], "name": out["name"], "approval": out["approval"]},
                       {"type": "staff", "items": [out]})
    return prepare, run


p_approve_staff, r_approve_staff = _decision(True)
p_reject_staff, r_reject_staff = _decision(False)


def t_my_beds(ctx: Ctx, a: dict) -> dict:
    out = _call(beds.my_hospital_beds, authorization=ctx.authorization)
    return _result({"hospital": out["name"], "beds": out["beds"]}, {"type": "beds_mine", "hospital": out["name"], "beds": out["beds"]})


def p_update_beds(ctx: Ctx, a: dict) -> dict:
    kind = a.get("bedType")
    if kind not in BED_TYPES:
        raise ToolError("Ask which bed type", "কোন ধরনের বেড?", "bed_type")
    mine = _call(beds.my_hospital_beds, authorization=ctx.authorization)
    current = mine["beds"].get(kind, {"total": 0, "available": 0})
    available = _int(a.get("available"), "available")
    total = _int(a["total"], "total") if a.get("total") not in (None, "") else current["total"]
    if available > total:
        raise ToolError("Free beds cannot be more than the total", "খালি বেড মোটের চেয়ে বেশি হতে পারে না", "beds_over_total")
    args = {"bedType": kind, "available": available, "total": total}
    en = f"Set free {kind.upper()} beds at {_loc(mine['name'])} from {current['available']} to {available} (total {total})."
    bn = f"{_loc(mine['name'], 'bn')}-এ খালি {kind.upper()} বেড {_bn(current['available'])} থেকে {_bn(available)} করবেন (মোট {_bn(total)})।"
    return _pending(args, en, bn, {"type": "beds_mine", "hospital": mine["name"], "beds": {kind: {"total": total, "available": available}}})


def r_update_beds(ctx: Ctx, a: dict) -> dict:
    out = _call(beds.update_my_beds, beds.BedUpdateIn(**a), authorization=ctx.authorization)
    return _result({"beds": out["beds"]}, {"type": "beds_mine", "hospital": out["name"], "beds": out["beds"]})


def t_system_summary(ctx: Ctx, a: dict) -> dict:
    out = _call(care.admin_overview, authorization=ctx.authorization)
    return _result(out, {"type": "system", **out, "route": "/(super-admin)"})


def t_approvals(ctx: Ctx, a: dict) -> dict:
    overview = _call(care.admin_overview, authorization=ctx.authorization)
    hospitals = [{"hospitalId": h["id"], "name": h["name"]} for h in overview["hospitals"] if not h["approved"]]
    staff_items = t_pending_staff(ctx, a)["result"]["pending"]
    data = {"hospitals": hospitals, "staff": staff_items}
    return _result(data, {"type": "approvals", **data, "route": "/(super-admin)"})


def p_approve_hospital(ctx: Ctx, a: dict) -> dict:
    overview = _call(care.admin_overview, authorization=ctx.authorization)
    h = next((x for x in overview["hospitals"] if x["id"] == a.get("hospitalId")), None)
    if h is None:
        raise ToolError("Hospital not found: call approvals", "হাসপাতাল পাওয়া যায়নি", "not_found")
    return _pending({"hospitalId": h["id"]}, f"Approve {_loc(h['name'])} on the platform.",
                    f"{_loc(h['name'], 'bn')}-কে প্ল্যাটফর্মে অনুমোদন দেবেন।", None)


def r_approve_hospital(ctx: Ctx, a: dict) -> dict:
    _call(care.approve_hospital, a["hospitalId"], authorization=ctx.authorization)
    return _result({"hospitalId": a["hospitalId"], "approved": True})


# ------------------------------------ registry ------------------------------------

DEPT_IDS = [d["_id"] for d in catalog.DEPARTMENTS]
APPT = {"appointmentId": s("Appointment id from a queue or serial list"), "serial": i("Serial number, e.g. 17"),
        "doctorId": s("Doctor id (only when the user has several doctors)")}

TOOLS: list[Tool] = [
    # patient
    Tool("symptom_triage", "Check the user's described symptoms with ShuShastho's red-flag rules and department model. "
         "Use the department to suggest which specialist to see. Never diagnose or name a medicine.",
         "উপসর্গ থেকে কোন বিভাগের ডাক্তার দেখাবেন তা বের করে", obj({"symptoms": s("The symptoms in the user's words")}, ["symptoms"]),
         PATIENT, "read", t_symptom_triage),
    Tool("search_doctors", "Find bookable doctors by name, department or hospital. Returns doctorId, fee and usual visiting times "
         "(not whether they are free: call get_slots for that).",
         "নাম, বিভাগ বা হাসপাতাল দিয়ে ডাক্তার খোঁজে",
         obj({"query": s("Doctor name or words, e.g. 'Karim'"), "departmentId": s("Department", DEPT_IDS),
              "hospitalId": s("Hospital id")}), PATIENT, "read", t_search_doctors, screen="/(tabs)/doctors"),
    Tool("get_slots", "Visiting times of a doctor on a date and which are free.", "ডাক্তারের খালি সময়",
         obj({"doctorId": s("Doctor id"), "date": s("YYYY-MM-DD, 'today' or 'tomorrow'")}, ["doctorId"]),
         PATIENT, "read", t_get_slots, screen="/new-serial"),
    Tool("book_serial", "Book a serial (appointment). Needs the user's confirmation in the app before it happens.",
         "সিরিয়াল বুক করে (ব্যবহারকারী নিশ্চিত করলে)",
         obj({"doctorId": s("Doctor id"), "date": s("YYYY-MM-DD, 'today' or 'tomorrow'"), "time": s("HH:MM, a free time"),
              "reason": s("Short reason in the user's words"), "patientName": s("Only when booking for someone else"),
              "patientAge": s("Age of that person"), "relation": s("Relation to the user")}, ["doctorId", "date", "time"]),
         PATIENT, "write", r_book_serial, p_book_serial, "/new-serial"),
    Tool("cancel_serial", "Cancel one of the user's upcoming serials.", "সিরিয়াল বাতিল করে",
         obj({"appointmentId": s("Appointment id"), "serial": i("Serial number")}), PATIENT, "write", r_cancel_serial,
         p_cancel_serial, "/(tabs)/serials"),
    Tool("my_serials", "The user's serials (upcoming first).", "আমার সিরিয়ালগুলো", obj(), PATIENT, "read", t_my_serials,
         screen="/(tabs)/serials"),
    Tool("queue_status", "Live position in the doctor's queue: now serving, patients ahead, minutes left.",
         "লাইনে আমার অবস্থান", obj({"appointmentId": s("Appointment id"), "serial": i("Serial number")}), PATIENT, "read",
         t_queue_status, screen="/(tabs)/serials"),
    Tool("find_beds", "Hospitals with free emergency beds (general, cabin, icu, ccu, nicu).", "খালি জরুরি বেড খোঁজে",
         obj({"bedType": s("Bed type", BED_TYPES), "area": s("Area, e.g. Dhanmondi")}), PATIENT, "read", t_find_beds,
         screen="/beds"),
    Tool("hold_bed", "Hold one bed for 30 minutes (after confirmation).", "৩০ মিনিটের জন্য বেড ধরে রাখে",
         obj({"hospitalId": s("Hospital id from find_beds"), "bedType": s("Bed type", BED_TYPES),
              "patientName": s("Patient's name if not the user")}, ["hospitalId", "bedType"]),
         PATIENT, "write", r_hold_bed, p_hold_bed, "/beds"),
    Tool("cancel_bed_hold", "Cancel the user's bed hold.", "বেড হোল্ড বাতিল", obj({"requestId": s("Hold id")}),
         PATIENT, "write", r_cancel_bed_hold, p_cancel_bed_hold, "/beds"),
    Tool("find_ambulances", "Ambulance services with a free vehicle (basic, ac, icu).", "খালি অ্যাম্বুলেন্স খোঁজে",
         obj({"type": s("Type", ["basic", "ac", "icu"])}), PATIENT, "read", t_find_ambulances, screen="/ambulance"),
    Tool("request_ambulance", "Book an ambulance to a pickup address (after confirmation).", "অ্যাম্বুলেন্স বুক করে",
         obj({"ambulanceId": s("Ambulance id from find_ambulances"), "pickup": s("Pickup address")}, ["ambulanceId", "pickup"]),
         PATIENT, "write", r_request_ambulance, p_request_ambulance, "/ambulance"),
    Tool("cancel_ambulance", "Cancel the user's ambulance booking.", "অ্যাম্বুলেন্স বুকিং বাতিল",
         obj({"requestId": s("Booking id")}), PATIENT, "write", r_cancel_ambulance, p_cancel_ambulance, "/ambulance"),
    Tool("my_prescriptions", "The user's prescriptions from their doctors (read them out exactly; never add advice).",
         "আমার প্রেসক্রিপশন", obj(), PATIENT, "read", t_my_prescriptions, screen="/prescription"),
    Tool("my_records", "The user's records: prescriptions, lab reports with results, check-ins, medicine orders.",
         "আমার স্বাস্থ্য রেকর্ড", obj(), PATIENT, "read", t_my_records, screen="/(tabs)/records"),
    Tool("pharmacies_for_prescription", "Pharmacies with stock and price for a prescription (latest by default).",
         "প্রেসক্রিপশনের ওষুধ কোন ফার্মেসিতে কত দামে আছে", obj({"prescriptionId": s("Prescription id")}),
         PATIENT, "read", t_pharmacies_for_prescription, screen="/prescription"),
    Tool("reserve_medicine", "Reserve the prescription's medicines at a pharmacy (after confirmation).",
         "ফার্মেসিতে ওষুধ রিজার্ভ করে", obj({"prescriptionId": s("Prescription id"), "pharmacyId": s("Pharmacy id")}, ["pharmacyId"]),
         PATIENT, "write", r_reserve_medicine, p_reserve_medicine, "/prescription"),
    Tool("recovery_checkin", "Save today's recovery check-in (after confirmation).", "রিকভারি চেক-ইন",
         obj({"mood": s("How they feel", ["better", "same", "worse"]), "tempF": {"type": "number", "description": "Temperature °F"},
              "symptoms": {"type": "array", "items": s("Warning sign", ["belly", "bleeding", "vomiting", "weakness"])},
              "tookMeds": {"type": "boolean", "description": "Took the medicines"}}, ["mood", "tempF"]),
         PATIENT, "write", r_recovery_checkin, p_recovery_checkin, "/checkin"),
    Tool("share_report", "Share a lab report with the user's doctor (after confirmation).", "রিপোর্ট ডাক্তারকে শেয়ার",
         obj({"reportId": s("Report id")}), PATIENT, "write", r_share_report, p_share_report, "/report"),
    Tool("update_profile", "Change the user's own profile details (after confirmation).", "প্রোফাইল আপডেট",
         obj({k: s(k) for k in PROFILE_FIELDS}), ALL, "write", r_update_profile, p_update_profile, "/edit-profile"),
    Tool("open_screen", "Open a screen of the app for the user (the manual way to do a task).", "অ্যাপের স্ক্রিন খোলে",
         obj({"route": s("Route of the screen")}, ["route"]), ALL, "read", t_open_screen),
    # front desk / queue staff
    Tool("today_queue", "Today's queue of the user's doctor(s): serials, names, status, urgent, walk-ins.",
         "আজকের রোগীর লাইন", obj({"doctorId": s("Doctor id"), "date": s("YYYY-MM-DD or today")}),
         DESK_ROLES, "read", t_today_queue, screen="/(receptionist)"),
    Tool("check_in", "Mark a patient as arrived (after confirmation).", "রোগী এসেছে (চেক-ইন)", obj(APPT), DESK,
         "write", r_check_in, p_check_in, "/(receptionist)"),
    Tool("add_walk_in", "Add a walk-in patient to today's queue (after confirmation).", "ওয়াক-ইন রোগী যোগ",
         obj({"name": s("Patient name"), "phone": s("Phone"), "age": i("Age"), "reason": s("Reason"),
              "urgentReason": s("Only if urgent", URGENT_REASONS), "doctorId": s("Doctor id")}, ["name"]),
         DESK, "write", r_add_walk_in, p_add_walk_in, "/(receptionist)/walk-in"),
    Tool("call_next", "Call the next patient into the doctor's room (after confirmation).", "পরের রোগী ডাকে",
         obj({"doctorId": s("Doctor id")}), ("receptionist", "doctor"), "write", r_call_next, p_call_next, "/(doctor)"),
    Tool("mark_no_show", "Mark a patient as not present (after confirmation).", "নো-শো", obj(APPT), DESK, "write",
         r_no_show, p_no_show, "/(receptionist)"),
    Tool("restore_patient", "Bring a no-show patient back into the queue (after confirmation).", "নো-শো ফেরত",
         obj(APPT), DESK, "write", r_restore, p_restore, "/(receptionist)"),
    Tool("mark_urgent", "See a waiting patient first because it is urgent (after confirmation).", "জরুরি অগ্রাধিকার",
         obj({**APPT, "reason": s("Why", URGENT_REASONS), "note": s("Short note")}), ("receptionist", "doctor"),
         "write", r_mark_urgent, p_mark_urgent, "/(receptionist)"),
    Tool("clear_urgent", "Remove a mistaken urgent mark (after confirmation).", "জরুরি অগ্রাধিকার সরানো", obj(APPT),
         ("receptionist", "doctor"), "write", r_clear_urgent, p_clear_urgent, "/(receptionist)"),
    Tool("queue_summary", "Today's numbers for the front desk: booked, waiting, seen, no-show, urgent, walk-ins.",
         "আজকের লাইনের হিসাব", obj({"date": s("YYYY-MM-DD or today")}), DESK, "read", t_daily_report, screen="/(receptionist)"),
    Tool("alerts", "Open emergency alerts (SOS and AI red flags) with name, phone and place.", "জরুরি অ্যালার্ট",
         obj({"includeClosed": {"type": "boolean", "description": "Also resolved ones"}}), ALERT_ROLES, "read", t_alerts),
    Tool("update_alert", "Mark an emergency alert acknowledged or resolved (after confirmation).", "অ্যালার্ট আপডেট",
         obj({"alertId": s("Alert id"), "status": s("New status", ["acknowledged", "resolved"])}, ["alertId", "status"]),
         ALERT_ROLES, "write", r_update_alert, p_update_alert),
    # doctor
    Tool("my_queue", "The doctor's own patients today.", "আমার আজকের রোগী", obj({"date": s("YYYY-MM-DD or today")}),
         DOCTOR, "read", t_my_queue, screen="/(doctor)"),
    Tool("patient_summary", "Pre-visit summary of a patient in the doctor's queue: reason, urgent flag, this doctor's "
         "earlier prescriptions for them, and reports they shared.", "রোগীর সংক্ষিপ্ত তথ্য", obj(APPT), DOCTOR, "read",
         t_patient_summary, screen="/(doctor)"),
    Tool("draft_prescription", "Draft a prescription ONLY from what the doctor said in their own messages: every "
         "medicine, dose, day count and test must be the doctor's words. Never add, choose or change a drug. "
         "Write each medicine name exactly as the doctor said it.", "ডাক্তারের বলা কথা থেকে প্রেসক্রিপশনের খসড়া",
         obj({**APPT, "diagnosis": s("Diagnosis as the doctor said it"),
              "medicines": {"type": "array", "items": obj({"name": s("Medicine name as the doctor said it"),
                                                           "morning": i("Morning count"), "noon": i("Noon count"),
                                                           "night": i("Night count"),
                                                           "meal": s("Before/after food", ["before", "after", "any"]),
                                                           "days": i("Days"), "note": s("Note")}, ["name"])},
              "tests": {"type": "array", "items": s("Test name")}, "followUpDays": i("Follow-up after days")}),
         DOCTOR, "read", t_draft_prescription, screen="/(doctor)/consult"),
    Tool("send_prescription", "Send a drafted prescription to the patient and finish the visit (the doctor confirms).",
         "প্রেসক্রিপশন পাঠায় (ডাক্তার নিশ্চিত করলে)", obj({"draftId": s("Draft id from draft_prescription")}, ["draftId"]),
         DOCTOR, "write", r_send_prescription, p_send_prescription, "/(doctor)/consult"),
    Tool("finish_visit", "Finish a visit without a prescription (after confirmation).", "প্রেসক্রিপশন ছাড়া ভিজিট শেষ",
         obj(APPT), DOCTOR, "write", r_finish_visit, p_finish_visit, "/(doctor)"),
    Tool("update_schedule", "Change the doctor's visiting days, times and fee (after confirmation).", "ভিজিটিং সময় বদল",
         obj({"weekdays": {"type": "array", "items": i("0=Sun ... 6=Sat")}, "slotTimes": {"type": "array", "items": s("HH:MM")},
              "fee": i("Fee in taka")}, ["weekdays", "slotTimes"]), DOCTOR, "write", r_update_schedule, p_update_schedule,
         "/(doctor)/schedule"),
    # pharmacist
    Tool("incoming_prescriptions", "Medicine orders sent to the pharmacist's own pharmacy.", "আসা প্রেসক্রিপশন/অর্ডার",
         obj({"includeDone": {"type": "boolean", "description": "Also finished ones"}}), PHARMACIST, "read",
         t_incoming_prescriptions, screen="/(pharmacist)"),
    Tool("reserve_stock", "Accept an order (in full, or without the medicines that are not available) (after confirmation).",
         "অর্ডার গ্রহণ ও স্টক রিজার্ভ", obj({"orderId": s("Order id"), "unavailable": {"type": "array", "items": s("Medicine not available")}}),
         PHARMACIST, "write", r_reserve_stock, p_reserve_stock, "/(pharmacist)"),
    Tool("reject_order", "Reject an order (after confirmation).", "অর্ডার প্রত্যাখ্যান", obj({"orderId": s("Order id")}),
         PHARMACIST, "write", r_reserve_stock, p_reject_order, "/(pharmacist)"),
    Tool("mark_ready", "Mark an accepted order ready for pickup (after confirmation).", "অর্ডার প্রস্তুত",
         obj({"orderId": s("Order id")}), PHARMACIST, "write", r_mark_ready, p_mark_ready, "/(pharmacist)"),
    # hospital admin
    Tool("pending_staff", "Staff sign-ups waiting for this admin's approval.", "অনুমোদনের অপেক্ষায় স্টাফ", obj(),
         ADMINS, "read", t_pending_staff),
    Tool("approve_staff", "Approve a pending staff account (after confirmation).", "স্টাফ অনুমোদন",
         obj({"phone": s("Phone from pending_staff"), "name": s("Name")}), ADMINS, "write", r_approve_staff, p_approve_staff),
    Tool("reject_staff", "Reject a pending staff account (after confirmation).", "স্টাফ প্রত্যাখ্যান",
         obj({"phone": s("Phone from pending_staff"), "name": s("Name")}), ADMINS, "write", r_reject_staff, p_reject_staff),
    Tool("my_beds", "Bed figures of the admin's own hospital.", "আমার হাসপাতালের বেড", obj(), H_ADMIN, "read", t_my_beds),
    Tool("update_beds", "Set how many beds of one type are free at the admin's hospital (after confirmation).",
         "খালি বেডের সংখ্যা আপডেট", obj({"bedType": s("Bed type", BED_TYPES), "available": i("Free beds"), "total": i("Total beds")},
                                     ["bedType", "available"]), H_ADMIN, "write", r_update_beds, p_update_beds),
    Tool("daily_report", "One day at a glance: per doctor booked, waiting, seen, no-show, urgent, walk-ins; open alerts; free beds.",
         "দৈনিক রিপোর্ট", obj({"date": s("YYYY-MM-DD or today")}), ADMINS, "read", t_daily_report),
    # super admin
    Tool("system_summary", "Platform totals: hospitals, doctors, patients, AI chats today, patients per hospital.",
         "প্ল্যাটফর্মের সারাংশ", obj(), SUPER, "read", t_system_summary, screen="/(super-admin)"),
    Tool("approvals", "Everything waiting for the platform admin: hospitals and staff.", "অনুমোদনের তালিকা", obj(),
         SUPER, "read", t_approvals, screen="/(super-admin)"),
    Tool("approve_hospital", "Approve a hospital on the platform (after confirmation).", "হাসপাতাল অনুমোদন",
         obj({"hospitalId": s("Hospital id")}, ["hospitalId"]), SUPER, "write", r_approve_hospital, p_approve_hospital,
         "/(super-admin)"),
]

BY_NAME = {t.name: t for t in TOOLS}
assert len(BY_NAME) == len(TOOLS), "duplicate tool name"


def tools_for(role: str) -> list[Tool]:
    """The tools the model is offered for this role (and the only ones the agent will run for it)."""
    return [t for t in TOOLS if role in t.roles]


def allowed(role: str, name: str) -> Tool | None:
    tool = BY_NAME.get(name)
    return tool if tool is not None and role in tool.roles else None
