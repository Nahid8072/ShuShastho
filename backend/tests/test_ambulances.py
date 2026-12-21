"""Ambulance booking (mongomock): list, book one vehicle, sold out, cancel gives it back, finished trips are released."""
from datetime import datetime, timedelta, timezone

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, ambulances, db, main
from app.seed import seed


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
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
        "ambulanceId": "amb-dhaka-medicare-ac", "pickup": "Road 27, Dhanmondi", "patientName": "Ezaz",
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


def _login(client, phone):
    r = client.post("/v1/auth/login", json={"identifier": phone, "password": "demo123"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def test_pickup_location_is_saved_and_shown_to_the_hospital(client):
    r = client.post("/v1/ambulances/requests", json={
        "ambulanceId": "amb-dhaka-medicare-ac", "pickup": "House 12, Road 7, Dhanmondi", "patientName": "Ezaz",
        "phone": "01711000001", "pickupLat": 23.7443, "pickupLng": 90.3762, "pickupSource": "home"})
    assert r.status_code == 201, r.text
    booking = r.json()["request"]
    assert (booking["pickupLat"], booking["pickupLng"], booking["pickupSource"]) == (23.7443, 90.3762, "home")
    assert booking["hospitalId"] == "dhaka-medicare"
    # A private service's booking is not this hospital's to dispatch.
    client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhanmondi-rescue", "pickup": "Somewhere"})

    desk = client.get("/v1/ambulances/requests", headers=_login(client, "01711000003"))  # Dhaka Medicare front desk
    assert desk.status_code == 200, desk.text
    assert [x["id"] for x in desk.json()] == [booking["id"]]
    shown = desk.json()[0]
    assert shown["pickup"] == "House 12, Road 7, Dhanmondi" and shown["phone"] == "01711000001"
    assert "userId" not in shown
    everyone = client.get("/v1/ambulances/requests", headers=_login(client, "01711000006")).json()  # super admin
    assert len(everyone) == 2


def test_pickup_point_needs_both_coordinates_and_staff_only_list(client):
    r = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-niramoy", "pickupLat": 23.7})
    assert r.status_code == 400 and r.json()["error"]["code"] == "pickup_point_invalid"
    assert client.get("/v1/ambulances/requests").status_code == 401
    assert client.get("/v1/ambulances/requests", headers=_login(client, "01711000001")).status_code == 403


def test_patient_home_address_in_profile(client):
    patient = _login(client, "01711000001")
    me = client.get("/v1/users/me", headers=patient).json()
    assert me["address"] and me["addressLat"] is not None  # the demo patient has a home address
    r = client.put("/v1/users/me", headers=patient, json={"address": "  Flat 3B, Road 2, Mirpur  ",
                                                         "addressLat": 23.8, "addressLng": 90.36})
    assert r.status_code == 200 and r.json()["address"] == "Flat 3B, Road 2, Mirpur"
    # Typed again by hand: the map point is cleared with null.
    r = client.put("/v1/users/me", headers=patient, json={"address": "Mirpur 10", "addressLat": None, "addressLng": None})
    assert r.status_code == 200 and r.json()["addressLat"] is None and r.json()["addressLng"] is None
    assert client.put("/v1/users/me", headers=patient, json={"addressLat": 23.8}).status_code == 400
    assert client.put("/v1/users/me", headers=patient, json={"addressLat": 123, "addressLng": 90}).status_code == 422
