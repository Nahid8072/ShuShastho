"""Approximate location from the visitor's IP address (ip-api.com), for "doctors / hospitals near you".

GET /v1/geo/ip -> { city, district, region, country, countryCode, lat, lng, approximate: true }

Why on the server: ip-api's free endpoint is plain HTTP, which browsers block on an HTTPS page and phones block in
release builds. The server asks for the caller's IP (first X-Forwarded-For hop on Vercel), caches each answer for a
day in MongoDB ("geo_cache", keyed by a hash of the IP, never the IP itself), and honours ip-api's limit of 45 requests
a minute: when X-Rl reaches 0 it stops asking for X-Ttl seconds instead of getting the server banned.
IP location is city-level and often only the ISP's city, so the app treats it as approximate.
Note: the free ip-api endpoint is for non-commercial use only (the Pro plan allows commercial use, with HTTPS).
"""
import hashlib
import ipaddress
import json
import logging
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, Request

from .db import get_db

log = logging.getLogger("shushastho.geo")
router = APIRouter(prefix="/v1/geo", tags=["geo"])

IP_API = "http://ip-api.com/json/{ip}?fields=status,message,country,countryCode,regionName,city,district,lat,lon"
TIMEOUT_SECONDS = 5
CACHE_HOURS = 24
_blocked_until = 0.0  # ip-api asked us to pause (rate limit)
_indexed = False


def _err(status: int, message: str, code: str):
    return HTTPException(status, detail={"error": {"message": message, "code": code}})


def client_ip(request: Request) -> str | None:
    """The caller's public IP, or None for a private / local one (then ip-api uses the server's own address)."""
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    candidate = forwarded or request.headers.get("x-real-ip", "").strip() or (request.client.host if request.client else "")
    try:
        ip = ipaddress.ip_address(candidate)
    except ValueError:
        return None
    return None if (ip.is_private or ip.is_loopback or ip.is_reserved or ip.is_link_local) else str(ip)


def _lookup(ip: str | None) -> dict:
    """Ask ip-api. Raises HTTPException 503 when it is unreachable, rate limited or cannot place the IP."""
    global _blocked_until
    if time.time() < _blocked_until:
        raise _err(503, "Location lookup is busy. Please try again in a minute.", "geo_unavailable")
    try:
        with urllib.request.urlopen(IP_API.format(ip=ip or ""), timeout=TIMEOUT_SECONDS) as response:
            remaining, ttl = response.headers.get("X-Rl"), response.headers.get("X-Ttl")
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        if error.code == 429:
            _blocked_until = time.time() + 60
        log.warning("ip-api answered HTTP %s", error.code)
        raise _err(503, "Location lookup is not available right now.", "geo_unavailable") from error
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
        log.warning("ip-api unreachable: %s", type(error).__name__)
        raise _err(503, "Location lookup is not available right now.", "geo_unavailable") from error
    if remaining == "0" and ttl and ttl.isdigit():
        _blocked_until = time.time() + int(ttl)
    if body.get("status") != "success":
        # "private range", "reserved range" or "invalid query": nothing to place.
        raise _err(404, "Could not find a location for this connection.", "geo_not_found")
    return {
        "city": body.get("city", ""), "district": body.get("district", ""), "region": body.get("regionName", ""),
        "country": body.get("country", ""), "countryCode": body.get("countryCode", ""),
        "lat": float(body["lat"]), "lng": float(body["lon"]), "approximate": True,
    }


@router.get("/ip")
def ip_location(request: Request):
    """Approximate location of the caller from their IP address (cached for a day)."""
    global _indexed
    ip = client_ip(request)
    key = hashlib.sha256(f"geo:{ip or 'server'}".encode()).hexdigest()
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    cache = None
    try:
        cache = get_db().geo_cache
        if not _indexed:
            cache.create_index("expiresAt", expireAfterSeconds=0)
            _indexed = True
        hit = cache.find_one({"_id": key})
        if hit and hit["expiresAt"] > now:
            return hit["location"]
    except Exception as error:  # the cache is optional: still answer without it
        log.warning("geo cache unavailable: %s", type(error).__name__)
        cache = None
    location = _lookup(ip)
    if cache is not None:
        try:
            cache.replace_one({"_id": key}, {"location": location, "expiresAt": now + timedelta(hours=CACHE_HOURS)}, upsert=True)
        except Exception:
            pass
    return location
