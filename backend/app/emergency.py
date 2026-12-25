import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel

from .accounts import current_user, optional_user
from .db import get_db

router = APIRouter(prefix="/v1/emergency", tags=["emergency"])


UNKNOWN_PATIENT = "Unknown patient"


class AlertIn(BaseModel):
    # Filled from the signed-in user when empty; never a made-up name.
    patientName: str = ""
    phone: str | None = None
    message: str = "Emergency help requested"
    location: str | None = None
    source: Literal["sos", "ai-triage", "checkin"] = "sos"


class AlertPatch(BaseModel):
    status: Literal["acknowledged", "resolved"]


def _out(doc: dict) -> dict:
    return {**{k: v for k, v in doc.items() if k != "_id"}, "id": doc["_id"]}


def create_alert(data: AlertIn, user: dict | None = None) -> dict:
    values = data.model_dump()
    profile = (user or {}).get("profile", {})
    values["patientName"] = values["patientName"].strip() or profile.get("name") or UNKNOWN_PATIENT
    values["phone"] = values["phone"] or profile.get("phone") or None
    doc = {"_id": uuid.uuid4().hex[:12], **values, "status": "open",
           "createdAt": datetime.now(timezone.utc).isoformat(), "updatedAt": None}
    get_db().emergency_alerts.insert_one(doc)
    return _out(doc)


@router.post("/alerts", status_code=201)
def post_alert(body: AlertIn, authorization: str | None = Header(default=None)):
    return create_alert(body, optional_user(authorization))


# Not the hospital admin: alerts go to the front desk (the admin sees emergency bed bookings and ambulance requests).
ALERT_STAFF = ("receptionist", "superAdmin")


def require_alert_staff(user: dict) -> dict:
    """Alerts hold patients' names, phones and locations: the front desk and the super admin only."""
    if user.get("role") not in ALERT_STAFF:
        raise HTTPException(403, detail={"error": {"message": "Only the front desk can see alerts",
                                                   "code": "forbidden"}})
    return user


def list_alert_docs() -> list[dict]:
    return [_out(d) for d in get_db().emergency_alerts.find().sort("createdAt", -1).limit(100)]


def set_alert_status(alert_id: str, status: str) -> dict:
    doc = get_db().emergency_alerts.find_one_and_update(
        {"_id": alert_id},
        {"$set": {"status": status, "updatedAt": datetime.now(timezone.utc).isoformat()}},
        return_document=True,
    )
    if doc is None:
        raise HTTPException(404, detail={"error": {"message": "Alert not found", "code": "not_found"}})
    return _out(doc)


@router.get("/alerts")
def list_alerts(authorization: str | None = Header(default=None)):
    require_alert_staff(current_user(authorization))
    return list_alert_docs()


@router.patch("/alerts/{alert_id}")
def patch_alert(alert_id: str, body: AlertPatch, authorization: str | None = Header(default=None)):
    require_alert_staff(current_user(authorization))
    return set_alert_status(alert_id, body.status)
