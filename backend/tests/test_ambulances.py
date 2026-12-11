"""Ambulance booking (mongomock): list, book one vehicle, sold out, cancel gives it back, finished trips are released."""
from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import ambulances, db, main
from app.seed import seed


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    return TestClient(main.app)


def _free(client, aid):
    return next(a for a in client.get("/v1/ambulances").json() if a["id"] == aid)["available"]


def test_seed_data_is_consistent():
    ids = [a["_id"] for a in ambulances.AMBULANCES]
    assert len(ids) == len(set(ids))
    for a in ambulances.AMBULANCES:
        assert a["type"] in ("basic", "ac", "icu")
        assert 0 <= a["available"] <= a["units"]
        assert a["name"]["en"] and a["name"]["bn"] and a["phone"].startswith("01")


def test_list_and_book_and_cancel(client):
    listed = client.get("/v1/ambulances").json()
    assert len(listed) == len(ambulances.AMBULANCES)
    before = _free(client, "amb-dhaka-medicare-ac")
    r = client.post("/v1/ambulances/requests", json={
        "ambulanceId": "amb-dhaka-medicare-ac", "pickup": "Road 27, Dhanmondi", "patientName": "Rahim Uddin",
        "distanceKm": 3})
    assert r.status_code == 201, r.text
    booking = r.json()["request"]
    assert booking["reference"].startswith("AMB-") and booking["status"] == "booked"
    assert booking["etaMinutes"] == ambulances.eta_minutes(3)
    assert _free(client, "amb-dhaka-medicare-ac") == before - 1
    assert client.post(f"/v1/ambulances/requests/{booking['id']}/cancel").status_code == 200
    assert _free(client, "amb-dhaka-medicare-ac") == before
    assert client.post(f"/v1/ambulances/requests/{booking['id']}/cancel").status_code == 404


def test_none_free_and_unknown(client):
    r = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-shyamoli-cardiac"})  # seeded with 0 free
    assert r.status_code == 409 and r.json()["error"]["code"] == "no_ambulance_free"
    assert client.post("/v1/ambulances/requests", json={"ambulanceId": "nope"}).status_code == 404


def test_finished_trip_releases_vehicle(client):
    before = _free(client, "amb-niramoy")
    booking = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-niramoy"}).json()["request"]
    past = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    db.get_db().ambulance_requests.update_one({"_id": booking["id"]}, {"$set": {"endsAt": past}})
    assert _free(client, "amb-niramoy") == before
