"""IP location proxy (ip-api.com): client IP from the proxy header, day cache, rate-limit pause, failures."""
import json

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import db, geo, main

DHAKA = {"status": "success", "country": "Bangladesh", "countryCode": "BD", "regionName": "Dhaka Division",
         "city": "Dhaka", "district": "", "lat": 23.7104, "lon": 90.4074}


class FakeResponse:
    def __init__(self, body, remaining="44", ttl="60"):
        self.body, self.headers = json.dumps(body).encode(), {"X-Rl": remaining, "X-Ttl": ttl}

    def read(self):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    monkeypatch.setattr(geo, "_blocked_until", 0.0)
    return TestClient(main.app)


def test_uses_the_forwarded_client_ip_and_caches(client, monkeypatch):
    calls = []
    monkeypatch.setattr(geo.urllib.request, "urlopen", lambda url, timeout: calls.append(url) or FakeResponse(DHAKA))
    headers = {"X-Forwarded-For": "103.4.145.10, 10.0.0.1"}
    r = client.get("/v1/geo/ip", headers=headers)
    assert r.status_code == 200
    assert r.json() == {"city": "Dhaka", "district": "", "region": "Dhaka Division", "country": "Bangladesh",
                        "countryCode": "BD", "lat": 23.7104, "lng": 90.4074, "approximate": True}
    assert "/json/103.4.145.10?" in calls[0]
    assert client.get("/v1/geo/ip", headers=headers).status_code == 200
    assert len(calls) == 1  # second answer from the cache
    assert "103.4.145.10" not in str(list(db.get_db().geo_cache.find()))  # only a hash of the IP is stored


def test_private_ip_asks_without_an_address(client, monkeypatch):
    calls = []
    monkeypatch.setattr(geo.urllib.request, "urlopen", lambda url, timeout: calls.append(url) or FakeResponse(DHAKA))
    client.get("/v1/geo/ip", headers={"X-Forwarded-For": "192.168.1.5"})
    assert "/json/?" in calls[0]


def test_rate_limit_pauses_lookups(client, monkeypatch):
    calls = []
    monkeypatch.setattr(geo.urllib.request, "urlopen",
                        lambda url, timeout: calls.append(url) or FakeResponse(DHAKA, remaining="0", ttl="30"))
    assert client.get("/v1/geo/ip", headers={"X-Forwarded-For": "103.4.145.11"}).status_code == 200
    r = client.get("/v1/geo/ip", headers={"X-Forwarded-For": "103.4.145.12"})
    assert r.status_code == 503 and r.json()["error"]["code"] == "geo_unavailable"
    assert len(calls) == 1  # did not call ip-api again while paused


def test_failures(client, monkeypatch):
    monkeypatch.setattr(geo.urllib.request, "urlopen",
                        lambda url, timeout: FakeResponse({"status": "fail", "message": "reserved range"}))
    assert client.get("/v1/geo/ip", headers={"X-Forwarded-For": "103.4.145.13"}).json()["error"]["code"] == "geo_not_found"

    def down(url, timeout):
        raise geo.urllib.error.URLError("down")
    monkeypatch.setattr(geo.urllib.request, "urlopen", down)
    assert client.get("/v1/geo/ip", headers={"X-Forwarded-For": "103.4.145.14"}).json()["error"]["code"] == "geo_unavailable"
