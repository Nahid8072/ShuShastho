"""Demo login: a real session of the seeded account of a role, WITHOUT a password. For local demos only.

Off unless DEMO_LOGIN_ENABLED=true: on a public server it would let anyone become a hospital or super admin.
The app no longer uses it (demo accounts sign in with their password like everyone else).
"""
import os
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .accounts import demo_session

router = APIRouter(prefix="/v1/auth", tags=["auth"])

Role = Literal["patient", "receptionist", "doctor", "hospitalAdmin", "superAdmin"]


class DemoLogin(BaseModel):
    role: Role


def demo_login_enabled() -> bool:
    return os.environ.get("DEMO_LOGIN_ENABLED", "").strip().lower() == "true"


@router.post("/demo-login")
def demo_login(body: DemoLogin):
    if not demo_login_enabled():
        raise HTTPException(404, detail={"error": {"message": "Not found", "code": "not_found"}})
    session = demo_session(body.role)
    if session is None:
        raise HTTPException(404, detail={"error": {"message": "Demo account not found", "code": "not_found"}})
    profile = session["profile"]
    return {"token": session["token"], "role": body.role, "name": profile["name"], "profile": profile}
