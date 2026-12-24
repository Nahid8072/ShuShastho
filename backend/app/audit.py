"""Audit log: one entry per agent tool call and per admin change (create / update / deactivate / release / dispatch).

Everything goes to the `agent_actions` collection (the agent's existing log), so one place shows who changed what.
`source` says where the change came from: "rest" (a screen) or "agent" (a confirmed AI action; agent.confirm sets it).
Secrets are never written: any key that looks like a password, token or code is replaced by "[hidden]".
"""
import contextvars
import logging
import uuid
from datetime import datetime, timezone
from typing import Any

from .db import get_db

log = logging.getLogger("audit")

SECRET_KEYS = ("password", "token", "secret", "otp", "code", "authorization")
# "rest" unless a confirmed agent action is running (see agent.confirm).
SOURCE: contextvars.ContextVar[str] = contextvars.ContextVar("audit_source", default="rest")


def scrub(value: Any, depth: int = 0) -> Any:
    if depth > 4:
        return "…"
    if isinstance(value, dict):
        return {k: ("[hidden]" if any(s in k.lower() for s in SECRET_KEYS) else scrub(v, depth + 1))
                for k, v in list(value.items())[:30]}
    if isinstance(value, list):
        return [scrub(v, depth + 1) for v in value[:20]]
    if isinstance(value, str):
        return value[:200]
    return value


def write(user: dict, tool: str, args: dict | None, status: str, code: str | None = None, **extra) -> None:
    """One log entry. Never raises: the audit log must not break the user's request."""
    try:
        get_db().agent_actions.insert_one({
            "_id": uuid.uuid4().hex, "userId": user.get("_id"), "role": user.get("role"), "tool": tool,
            "args": scrub(args or {}), "status": status, "code": code,
            "at": datetime.now(timezone.utc).isoformat(), **extra})
    except Exception as exc:
        log.warning("audit failed: %s", type(exc).__name__)


def change(user: dict, action: str, hospital_id: str, target: str, args: dict | None = None) -> None:
    """An admin change made through a route (by a screen or by a confirmed agent action)."""
    write(user, action, args, "ok", source=SOURCE.get(), hospitalId=hospital_id, target=target)
