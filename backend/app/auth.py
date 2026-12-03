"""Demo role switcher login: signs in as the seeded demo account of a role (a real session token)."""
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .accounts import demo_session

router = APIRouter(prefix="/v1/auth", tags=["auth"])

Role = Literal["patient", "receptionist", "doctor", "pharmacist", "hospitalAdmin", "superAdmin"]


class DemoLogin(BaseModel):
    role: Role


@router.post("/demo-login")
def demo_login(body: DemoLogin):
    session = demo_session(body.role)
    if session is None:
        raise HTTPException(404, detail={"error": {"message": "Demo account not found", "code": "not_found"}})
    profile = session["profile"]
    return {"token": session["token"], "role": body.role, "name": profile["name"], "profile": profile}
