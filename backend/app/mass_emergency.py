"""Mass emergency ("Many victims"): one report sent to several nearby hospitals at once, inside the app.

- The report (what happened, how many people, where) is REAL: the front desk of each chosen hospital sees it and
  answers with its free beds and ambulances, and the reporter sees the answers.
- The group phone call shown next to it is simulated in the app (src/services/conference.ts). No server or phone
  network connects a call, and nothing here says one did.

999 stays the emergency line: the app shows it on the same screen and never waits for this route.
"""
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from .accounts import current_user
from .clinic import _hospital_for
from .db import get_db
from .ratelimit import hit

router = APIRouter(prefix="/v1/emergency/mass", tags=["emergency"])

MAX_HOSPITALS = 8
# Reporting again within this time updates the open report, so hospitals never see the same accident twice.
SAME_INCIDENT = timedelta(hours=1)
# The front desk stops seeing a report after this time.
DESK_WINDOW = timedelta(hours=12)
NEW_REPORTS_PER_HOUR = 3


class MassIn(BaseModel):
    type: Literal["collapse", "fire", "road", "other"]
    victims: Literal["unknown", "under10", "10to50", "over50"] = "unknown"
    place: str = Field(default="", max_length=200)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)
    hospitalIds: list[str] = Field(min_length=1, max_length=MAX_HOSPITALS)


class ReplyIn(BaseModel):
    beds: int = Field(ge=0, le=500)
    ambulances: int = Field(ge=0, le=100)


def _err(status: int, message: str, code: str) -> HTTPException:
    return HTTPException(status, detail={"error": {"message": message, "code": code}})


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _out(doc: dict) -> dict:
    """What the reporter sees (not the internal user id)."""
    return {**{k: v for k, v in doc.items() if k not in ("_id", "userId")}, "id": doc["_id"]}


def _desk_out(doc: dict, hospital_id: str) -> dict:
    """What one hospital's front desk sees: its own answer, not the other hospitals'."""
    out = _out(doc)
    hospitals = out.pop("hospitals")
    return {**out, "hospitalCount": len(hospitals),
            "reply": next(h["reply"] for h in hospitals if h["hospitalId"] == hospital_id)}


def _desk_hospital(user: dict) -> str:
    hospital_id = _hospital_for(user.get("profile", {})) if user["role"] == "receptionist" else None
    if not hospital_id:
        raise _err(403, "Only a hospital's front desk can see mass emergency reports", "forbidden")
    return hospital_id


@router.post("", status_code=201)
def report(body: MassIn, authorization: str | None = Header(default=None)):
    """Send (or update) a report. Signed in only, so a false alarm can be traced; 999 needs no sign-in."""
    user = current_user(authorization)
    db = get_db()
    ids = list(dict.fromkeys(body.hospitalIds))
    names = {h["_id"]: h["name"] for h in db.hospitals.find({"_id": {"$in": ids}})}
    if len(names) != len(ids):
        raise _err(404, "Hospital not found", "hospital_not_found")
    details = body.model_dump(exclude={"hospitalIds"})
    details["place"] = details["place"].strip()
    now = _now()

    current = db.mass_incidents.find_one(
        {"userId": user["_id"], "status": "active", "createdAt": {"$gte": (now - SAME_INCIDENT).isoformat()}},
        sort=[("createdAt", -1)])
    if current:
        known = {h["hospitalId"] for h in current["hospitals"]}
        added = [{"hospitalId": i, "name": names[i], "reply": None} for i in ids if i not in known]
        return _out(db.mass_incidents.find_one_and_update(
            {"_id": current["_id"]},
            {"$set": {**details, "updatedAt": now.isoformat()}, "$push": {"hospitals": {"$each": added}}},
            return_document=True))

    hit(f"mass:{user['_id']}", limit=NEW_REPORTS_PER_HOUR, window=3600)
    profile = user.get("profile", {})
    doc = {"_id": uuid.uuid4().hex[:12], "userId": user["_id"], **details,
           "reporterName": profile.get("name") or "", "phone": profile.get("phone") or None,
           "hospitals": [{"hospitalId": i, "name": names[i], "reply": None} for i in ids],
           "status": "active", "createdAt": now.isoformat(), "updatedAt": None}
    db.mass_incidents.insert_one(doc)
    return _out(doc)


@router.get("")
def desk_list(authorization: str | None = Header(default=None)):
    """Front desk: the reports sent to this hospital in the last 12 hours, newest first."""
    hospital_id = _desk_hospital(current_user(authorization))
    rows = get_db().mass_incidents.find(
        {"hospitals.hospitalId": hospital_id, "createdAt": {"$gte": (_now() - DESK_WINDOW).isoformat()}},
    ).sort("createdAt", -1).limit(20)
    return [_desk_out(d, hospital_id) for d in rows]


def _own(incident_id: str, user: dict) -> dict:
    doc = get_db().mass_incidents.find_one({"_id": incident_id, "userId": user["_id"]})
    if doc is None:
        raise _err(404, "Report not found", "not_found")
    return doc


@router.get("/{incident_id}")
def my_report(incident_id: str, authorization: str | None = Header(default=None)):
    """The reporter: the report with every hospital's answer."""
    return _out(_own(incident_id, current_user(authorization)))


@router.post("/{incident_id}/cancel")
def cancel(incident_id: str, authorization: str | None = Header(default=None)):
    """The reporter: it was a false alarm. The hospitals see it as cancelled."""
    doc = _own(incident_id, current_user(authorization))
    return _out(get_db().mass_incidents.find_one_and_update(
        {"_id": doc["_id"]}, {"$set": {"status": "cancelled", "updatedAt": _now().isoformat()}}, return_document=True))


@router.post("/{incident_id}/reply")
def reply(incident_id: str, body: ReplyIn, authorization: str | None = Header(default=None)):
    """Front desk: how many patients and ambulances this hospital can offer. Sending again replaces the answer."""
    hospital_id = _desk_hospital(current_user(authorization))
    db = get_db()
    doc = db.mass_incidents.find_one({"_id": incident_id, "hospitals.hospitalId": hospital_id})
    if doc is None:
        raise _err(404, "Report not found", "not_found")
    # The hospital's own position, named explicitly: one hospital's answer must never land on another. Positions do
    # not change (hospitals are only ever added at the end), and the filter checks it again.
    slot = f"hospitals.{next(i for i, h in enumerate(doc['hospitals']) if h['hospitalId'] == hospital_id)}"
    doc = db.mass_incidents.find_one_and_update(
        {"_id": incident_id, "status": "active", f"{slot}.hospitalId": hospital_id},
        {"$set": {f"{slot}.reply": {**body.model_dump(), "at": _now().isoformat()}}}, return_document=True)
    if doc is None:
        raise _err(409, "This report was cancelled", "cancelled")
    return _desk_out(doc, hospital_id)
