from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware

from . import accounts, agent, ambulances, auth, beds, care, catalog, clinic, emergency, followup, geo, manage, mass_emergency, notify, staff, transcribe, triage
from .db import get_db
from .seed import seed


@asynccontextmanager
async def lifespan(_: FastAPI):
    try:
        print("Seeded demo data" if seed() else "Demo data already present")
    except Exception as exc:  # server still starts; /health reports the problem
        print(f"Seed skipped: {exc}")
    try:
        added = accounts.seed_users()
        print(f"Added {added} demo account(s)" if added else "Demo accounts already present")
    except Exception as exc:
        print(f"Demo accounts skipped: {exc}")
    try:
        notify.ensure_indexes()
    except Exception as exc:
        print(f"Notification indexes skipped: {exc}")
    yield


# FastAPI's built-in OpenTelemetry is off: we do not use it, and on Vercel (which configures OpenTelemetry)
# its logs call _logs.get_logger() with arguments the runtime's OpenTelemetry does not accept, so every
# request failed with 500 "Internal Server Error".
app = FastAPI(title="ShuShastho API", version="0.1.0", lifespan=lifespan,
              telemetry={"tracing": False, "metrics": False, "logs": False})
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    """Return {"error": {"message"}} at the top level, as src/services/api.ts expects."""
    body = exc.detail if isinstance(exc.detail, dict) and "error" in exc.detail else {"error": {"message": str(exc.detail)}}
    return JSONResponse(body, status_code=exc.status_code)


app.include_router(auth.router)
app.include_router(accounts.router)
app.include_router(accounts.users_router)
app.include_router(accounts.admin_router)
app.include_router(staff.router)
app.include_router(manage.router)
app.include_router(geo.router)
app.include_router(catalog.router)
app.include_router(beds.router)
app.include_router(ambulances.router)
app.include_router(clinic.router)
app.include_router(notify.router)
app.include_router(care.router)
app.include_router(followup.router)
app.include_router(emergency.router)
app.include_router(mass_emergency.router)
app.include_router(triage.router)
app.include_router(transcribe.router)
app.include_router(agent.router)


@app.get("/health")
def health():
    """Liveness + MongoDB ping. The app calls it on load to wake the server (Vercel cold start) and from Retry."""
    try:
        get_db().command("ping")
    except Exception as exc:
        raise HTTPException(
            503, detail={"ok": False, "error": {"message": f"MongoDB unreachable: {type(exc).__name__}"}}
        )
    return {"ok": True, "status": "ok", "mongo": "ok"}
