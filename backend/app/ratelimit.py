"""Fixed-window rate limits kept in MongoDB, so they hold across server instances (Vercel runs several).

`hit("agent:<user>", limit=20, window=60)` counts one request in the current window and raises 429 when the
key has used up its limit. Old windows are removed by a TTL index on `expiresAt`.
"""
import time
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

from .db import get_db

_indexed = False


def _ensure_index(db) -> None:
    global _indexed
    if not _indexed:
        try:
            db.rate_limits.create_index("expiresAt", expireAfterSeconds=0)
        except Exception:  # an index problem must never block a request
            pass
        _indexed = True


def hit(key: str, limit: int, window: int = 60) -> int:
    """Count one request for `key`; raise 429 (with Retry-After) past `limit` per `window` seconds."""
    db = get_db()
    _ensure_index(db)
    now = time.time()
    bucket = int(now // window)
    doc = db.rate_limits.find_one_and_update(
        {"_id": f"{key}|{window}|{bucket}"},
        {"$inc": {"count": 1},
         "$setOnInsert": {"expiresAt": datetime.now(timezone.utc) + timedelta(seconds=window * 2)}},
        upsert=True, return_document=True)
    count = int(doc["count"])
    if count > limit:
        retry = int((bucket + 1) * window - now) + 1
        raise HTTPException(429, detail={"error": {"message": "Too many requests. Please wait a moment.",
                                                   "code": "rate_limited", "retryAfter": retry}},
                            headers={"Retry-After": str(retry)})
    return count


def client_ip(request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"
