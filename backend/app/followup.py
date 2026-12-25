"""After the visit: consultation history, sharing the prescription, and the patient-doctor chat.

- History: a finished visit stays in both histories, the patient's and the doctor's. The doctor always keeps the
  visit and their own diagnosis.
- Privacy: the prescription itself (medicines, tests, follow-up) belongs to the patient. The doctor sees it again,
  and can change it, only while the patient shares it in this chat. The patient can stop sharing at any time.
- Chat: one per visit, started by the patient ("the medicine is not working"), only between that patient and that
  doctor. Nobody else can read it: not the front desk, not the admins.
- Real time: GET /v1/consultations/{id}?since=<version>&wait=<seconds> answers as soon as the other side writes,
  shares or updates (long polling: works on serverless hosts, where a WebSocket server cannot stay up).

One `care_chats` document per visit (_id = appointment id) holds the messages, so adding a message and raising
`version` is one atomic write.
"""
import asyncio
import time
from datetime import date as Date, timedelta

from fastapi import APIRouter, Header, Query, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from . import ratelimit, redflags
from .accounts import current_user
from .care import RxItemIn, _doctor_of, _loc, _now, _rx_medicines, _rx_out, keep_translation
from .clinic import _err, _today
from .db import get_db

router = APIRouter(prefix="/v1/consultations", tags=["consultations"])

MAX_WAIT_S = 20
CHECK_EVERY_S = 0.7
HISTORY_LIMIT = 200
MESSAGES_SHOWN = 200
MESSAGES_PER_MINUTE = 30


# ---------------------------------- access ----------------------------------

def is_shared(appointment_id: str) -> bool:
    """The patient currently shares this visit's prescription with their doctor."""
    return bool((get_db().care_chats.find_one({"_id": appointment_id}, {"shared": 1}) or {}).get("shared"))


def _side(user: dict) -> tuple[str, dict]:
    """("patient" | "doctor", the filter for the visits this user took part in)."""
    if user.get("role") == "doctor":
        return "doctor", {"doctorId": _doctor_of(user)["_id"]}
    if user.get("role") == "patient":
        return "patient", {"patientUserId": user["_id"]}
    raise _err(403, "Only the patient and their doctor can open this", "forbidden")


def _visit_from(appt: dict | None, rx: dict | None) -> dict:
    """A finished visit, from its booking and/or its prescription (a seeded prescription has no booking)."""
    base = appt or rx or {}
    return {
        "id": appt["_id"] if appt else base["appointmentId"], "doctorId": base["doctorId"],
        "hospitalId": base.get("hospitalId", ""), "patientUserId": base.get("patientUserId"),
        "patientName": base.get("patientName", _loc("", "")),
        # The day the doctor finished the visit when there is a prescription, otherwise the booked day.
        "date": (rx or base).get("date", ""), "serial": appt.get("serialNumber") if appt else None, "rx": rx,
    }


def _visit(visit_id: str, user: dict) -> tuple[str, dict]:
    """The user's side and the visit; 404 for everyone who was not part of it (or while it is not finished)."""
    side, mine = _side(user)
    db = get_db()
    appt = db.queue.find_one({"_id": visit_id, "visitDone": True, "status": {"$ne": "cancelled"}, **mine})
    rx = db.prescriptions.find_one({"appointmentId": visit_id, **mine})
    if appt is None and rx is None:
        raise _err(404, "Consultation not found", "not_found")
    return side, _visit_from(appt, rx)


# ----------------------------------- output -----------------------------------

def _unread(chat: dict, side: str) -> int:
    seen = chat.get("read", {}).get(side, 0)
    return sum(1 for m in chat.get("messages", [])[seen:] if m["from"] != side)


def _out(visit: dict, chat: dict | None, side: str) -> dict:
    chat = chat or {}
    rx = visit["rx"]
    shared = bool(chat.get("shared"))
    messages = chat.get("messages", [])
    return {
        "id": visit["id"], "date": visit["date"], "serial": visit["serial"], "doctorId": visit["doctorId"],
        "hospitalId": visit["hospitalId"], "patientName": visit["patientName"],
        "diagnosis": rx.get("diagnosis", _loc("", "")) if rx else _loc("", ""),
        "hasPrescription": rx is not None, "shared": shared,
        # The privacy rule: the doctor gets the prescription only while the patient shares it.
        "prescription": _rx_out(rx) if rx and (side == "patient" or shared) else None,
        # A walk-in without an account in the app has nobody to chat with.
        "canChat": bool(visit["patientUserId"]), "open": bool(messages), "unread": _unread(chat, side),
        "lastMessage": messages[-1] if messages else None, "version": chat.get("version", 0),
    }


def _detail(visit_id: str, user: dict) -> dict:
    side, visit = _visit(visit_id, user)
    chat = get_db().care_chats.find_one({"_id": visit_id}) or {}
    other = "doctor" if side == "patient" else "patient"
    messages = chat.get("messages", [])
    return {**_out(visit, chat, side), "messages": messages[-MESSAGES_SHOWN:], "messageCount": len(messages),
            "readByOther": chat.get("read", {}).get(other, 0)}


# ---------------------------------- writing ----------------------------------

def _open_chat(visit: dict):
    if not visit["patientUserId"]:
        raise _err(409, "This patient has no account in the app", "no_account")
    get_db().care_chats.update_one({"_id": visit["id"]}, {"$setOnInsert": {
        "doctorId": visit["doctorId"], "patientUserId": visit["patientUserId"], "shared": False, "version": 0,
        "messages": [], "read": {"patient": 0, "doctor": 0}, "createdAt": _now()}}, upsert=True)


def _add(visit_id: str, message_id: str, side: str, kind: str, text: str = "", red_flag: str | None = None,
         only_if: dict | None = None, **fields) -> bool:
    """Append one message and raise the version in one atomic write. False when nothing changed: the same message
    id was already saved (a retry), or `only_if` no longer holds."""
    message = {"id": message_id, "from": side, "kind": kind, "text": text, "redFlag": red_flag, "createdAt": _now()}
    result = get_db().care_chats.update_one(
        {"_id": visit_id, "messages.id": {"$ne": message_id}, **(only_if or {})},
        {"$push": {"messages": message}, "$inc": {"version": 1}, "$set": {"updatedAt": message["createdAt"], **fields}})
    return result.modified_count > 0


# ----------------------------------- routes -----------------------------------

@router.get("/mine")
def my_consultations(authorization: str | None = Header(default=None)):
    """Finished visits of the signed-in patient or doctor, newest first, with the state of each chat."""
    side, mine = _side(current_user(authorization))
    db = get_db()
    done = {**mine, "visitDone": True, "status": {"$ne": "cancelled"}}
    appts = {a["_id"]: a for a in db.queue.find(done).sort("date", -1).limit(HISTORY_LIMIT)}
    rxs = {r["appointmentId"]: r for r in db.prescriptions.find(mine).sort("date", -1).limit(HISTORY_LIMIT)}
    ids = list({**appts, **rxs})
    chats = {c["_id"]: c for c in db.care_chats.find({"_id": {"$in": ids}})}
    rows = [_out(_visit_from(appts.get(i), rxs.get(i)), chats.get(i), side) for i in ids]
    rows.sort(key=lambda r: (r["date"], r["serial"] or 0), reverse=True)
    return rows[:HISTORY_LIMIT]


@router.get("/unread")
def unread(authorization: str | None = Header(default=None)):
    """How many new messages wait for this user, and in which chats (newest first). Light enough to poll."""
    side, mine = _side(current_user(authorization))
    chats = [(c["_id"], _unread(c, side)) for c in get_db().care_chats.find(mine).sort("updatedAt", -1)]
    waiting = [(chat_id, n) for chat_id, n in chats if n]
    return {"count": sum(n for _, n in waiting), "ids": [chat_id for chat_id, _ in waiting]}


@router.get("/{visit_id}")
async def read_consultation(visit_id: str, request: Request, since: int | None = Query(default=None, ge=0),
                            wait: int = Query(default=0, ge=0, le=MAX_WAIT_S),
                            authorization: str | None = Header(default=None)):
    """The visit and its chat. With `since` and `wait` the answer is held back until the version differs from
    `since` (a new message, share, update or "seen") or the time is up."""
    user = await run_in_threadpool(current_user, authorization)
    await run_in_threadpool(_visit, visit_id, user)  # access first: nobody waits on someone else's chat
    if since is not None and wait:
        def version() -> int:
            return (get_db().care_chats.find_one({"_id": visit_id}, {"version": 1}) or {}).get("version", 0)

        deadline = time.monotonic() + wait
        while await run_in_threadpool(version) == since and time.monotonic() < deadline:
            if await request.is_disconnected():
                break
            await asyncio.sleep(CHECK_EVERY_S)
    return await run_in_threadpool(_detail, visit_id, user)


class MessageIn(BaseModel):
    # Made by the app, so sending again after a lost answer does not post the message twice.
    id: str = Field(min_length=8, max_length=60)
    text: str = Field(min_length=1, max_length=1000)


@router.post("/{visit_id}/messages", status_code=201)
def send_message(visit_id: str, body: MessageIn, authorization: str | None = Header(default=None)):
    user = current_user(authorization)
    side, visit = _visit(visit_id, user)
    text = body.text.strip()
    if not text:
        raise _err(400, "Write a message first", "message_empty")
    ratelimit.hit(f"care-chat:{user['_id']}", limit=MESSAGES_PER_MINUTE)
    if side == "patient":
        _open_chat(visit)
    elif not get_db().care_chats.find_one({"_id": visit_id, "messages.0": {"$exists": True}}, {"_id": 1}):
        raise _err(409, "The patient has not started a chat about this visit", "chat_not_open")
    # The patient's warning signs show the 999 button at once, on both phones.
    level = redflags.classify(text)[0] if side == "patient" else None
    _add(visit_id, body.id, side, "text", text, level)
    return _detail(visit_id, user)


class ShareIn(BaseModel):
    shared: bool


@router.post("/{visit_id}/share")
def share_prescription(visit_id: str, body: ShareIn, authorization: str | None = Header(default=None)):
    """Only the patient decides whether the doctor can see (and update) this prescription."""
    user = current_user(authorization)
    side, visit = _visit(visit_id, user)
    if side != "patient":
        raise _err(403, "Only the patient can share the prescription", "forbidden")
    if visit["rx"] is None:
        raise _err(409, "This visit has no prescription", "no_prescription")
    _open_chat(visit)
    _add(visit_id, f"share-{time.time_ns()}", side, "shared" if body.shared else "unshared",
         only_if={"shared": not body.shared}, shared=body.shared)
    return _detail(visit_id, user)


class ReadIn(BaseModel):
    count: int = Field(ge=0)


@router.post("/{visit_id}/read")
def mark_read(visit_id: str, body: ReadIn, authorization: str | None = Header(default=None)):
    """The user has seen the first `count` messages (never goes backwards, never past the last message)."""
    user = current_user(authorization)
    side, _ = _visit(visit_id, user)
    db = get_db()
    chat = db.care_chats.find_one({"_id": visit_id}) or {}
    count = min(body.count, len(chat.get("messages", [])))
    db.care_chats.update_one({"_id": visit_id, f"read.{side}": {"$lt": count}},
                             {"$set": {f"read.{side}": count}, "$inc": {"version": 1}})
    return {"ok": True}


class RevisionIn(BaseModel):
    # The prescription version the doctor was looking at: an update from another device is never overwritten.
    version: int = Field(ge=1)
    diagnosis: str = Field(default="", max_length=300)
    items: list[RxItemIn] = Field(default_factory=list, max_length=20)
    tests: list[str] = Field(default_factory=list, max_length=20)
    followUpDays: int | None = Field(default=None, ge=1, le=90)


@router.put("/{visit_id}/prescription")
def update_prescription(visit_id: str, body: RevisionIn, authorization: str | None = Header(default=None)):
    """The doctor changes the prescription the patient shared. The earlier version is kept in `revisions`."""
    user = current_user(authorization)
    side, visit = _visit(visit_id, user)
    if side != "doctor":
        raise _err(403, "Only the doctor can change a prescription", "forbidden")
    rx = visit["rx"]
    if rx is None:
        raise _err(409, "This visit has no prescription", "no_prescription")
    if not is_shared(visit_id):
        raise _err(403, "The patient has not shared this prescription with you", "not_shared")
    diagnosis = body.diagnosis.strip()
    tests = [t.strip()[:60] for t in body.tests if t.strip()]
    if not body.items and not tests and not diagnosis:
        raise _err(400, "Add a diagnosis, a medicine or a test", "prescription_empty")

    db = get_db()
    old = {m["id"]: m for m in rx.get("medicines", [])}
    medicines = _rx_medicines(body.items, old)
    today, now, version = Date.fromisoformat(_today()), _now(), rx.get("version", 1)
    longest = max([m["days"] for m in medicines] or [0])
    changes = {
        "diagnosis": keep_translation(diagnosis, rx.get("diagnosis")) or _loc("", ""),
        "medicines": medicines, "tests": tests,
        # Counted from the visit day (like the recovery check-in), so a new course runs from today.
        "courseDays": (today - Date.fromisoformat(rx["date"])).days + longest if longest else 0,
        "followUpDate": (today + timedelta(days=body.followUpDays)).isoformat() if body.followUpDays else None,
        "version": version + 1, "updatedAt": now,
    }
    before = {k: rx.get(k) for k in ("diagnosis", "medicines", "tests", "courseDays", "followUpDate")}
    # Prescriptions from before this feature have no version: they count as version 1.
    same = {"version": body.version} if body.version > 1 else {"version": {"$in": [1, None]}}
    saved = db.prescriptions.update_one(
        {"_id": rx["_id"], **same},
        {"$set": changes, "$push": {"revisions": {**before, "version": version, "replacedAt": now}}})
    if saved.matched_count == 0:
        raise _err(409, "This prescription was changed meanwhile. Open it again.", "prescription_changed")
    # A pharmacy must not hand out the old medicines: a waiting reservation is cancelled, the patient reserves again.
    db.pharmacy_orders.update_many({"prescriptionId": rx["_id"], "status": "requested"},
                                   {"$set": {"status": "cancelled", "updatedAt": now}})
    _add(visit_id, f"rx-v{version + 1}", side, "rx_updated")
    return _detail(visit_id, user)
