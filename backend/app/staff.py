"""Staff approvals: people who signed up as doctor / front desk / pharmacist / hospital admin start "pending".

- Super admin: sees and decides every pending staff account.
- Hospital admin: sees and decides doctors and front desk of their own hospital only.
Approving a doctor makes them bookable (doctors collection + queue), like a doctor created by the super admin.
"""
from datetime import datetime

from fastapi import APIRouter, Header
from pydantic import BaseModel

from .accounts import _err, current_user
from .catalog import ensure_doctor_for_user
from .clinic import _hospital_for
from .db import get_db

router = APIRouter(prefix="/v1/admin/staff", tags=["admin"])

STAFF_ROLES = ("doctor", "receptionist", "pharmacist", "hospitalAdmin")
# Roles a hospital admin may approve, and only for their own hospital.
HOSPITAL_SCOPED = ("doctor", "receptionist")


class Decision(BaseModel):
    approve: bool


def _scope(user: dict) -> str | None:
    """None = every hospital (super admin); otherwise the hospital admin's hospital id."""
    role = user.get("role")
    if role == "superAdmin":
        return None
    if role == "hospitalAdmin":
        hospital = _hospital_for(user.get("profile", {}))
        if hospital is None:
            raise _err(409, "Your profile is not linked to a hospital yet", "not_linked")
        return hospital
    raise _err(403, "Only admins can approve staff", "forbidden")


def _visible(doc: dict, hospital: str | None) -> bool:
    if doc.get("role") not in STAFF_ROLES:
        return False
    if hospital is None:
        return True
    return doc["role"] in HOSPITAL_SCOPED and _hospital_for(doc.get("profile", {})) == hospital


def _out(doc: dict) -> dict:
    profile = doc.get("profile", {})
    created = doc.get("createdAt")
    hospital_id = _hospital_for(profile) or ""
    hospital = get_db().hospitals.find_one({"_id": hospital_id}) if hospital_id else None
    return {
        "phone": doc["_id"], "role": doc["role"], "name": profile.get("name", ""),
        "approval": profile.get("approval", "approved"),
        "bmdc": profile.get("bmdc", ""), "departmentId": profile.get("departmentId", ""),
        "staffId": profile.get("staffId", ""), "designation": profile.get("designation", ""),
        "organization": profile.get("organization", ""), "hospitalId": hospital_id,
        "hospitalName": hospital["name"] if hospital else {"en": profile.get("organization", ""), "bn": profile.get("organization", "")},
        "requestedAt": created.isoformat() if isinstance(created, datetime) else "",
    }


@router.get("/pending")
def pending_staff(authorization: str | None = Header(default=None)):
    """Staff accounts waiting for a decision that this admin may approve (oldest first)."""
    hospital = _scope(current_user(authorization))
    docs = get_db().users.find({"role": {"$in": list(STAFF_ROLES)}, "profile.approval": "pending"}).sort("createdAt", 1)
    return [_out(doc) for doc in docs if _visible(doc, hospital)]


@router.post("/{phone}/decision")
def decide(phone: str, body: Decision, authorization: str | None = Header(default=None)):
    """Approve or reject a pending staff account. Returns the updated entry."""
    hospital = _scope(current_user(authorization))
    db = get_db()
    doc = db.users.find_one({"_id": phone})
    if doc is None or not _visible(doc, hospital):
        raise _err(404, "Staff account not found", "not_found")
    if doc.get("profile", {}).get("approval") != "pending":
        raise _err(409, "This account has already been decided", "already_decided")
    approval = "approved" if body.approve else "rejected"
    db.users.update_one({"_id": phone}, {"$set": {"profile.approval": approval}})
    doc["profile"]["approval"] = approval
    if body.approve:
        ensure_doctor_for_user(doc)  # a doctor becomes bookable now
    return _out(doc)
