"""Emergency bed bookings (30-minute holds) for the front desk and the hospital admin (app/beds.py, mongomock):
own hospital only, "arrived" keeps the bed taken, "release" frees it, every change in the audit log, other roles
refused. Also: emergency alerts go to the front desk, not to the hospital admin.
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main
from app.seed import seed

from test_real_data import _login, _staff

PATIENT, DOCTOR, DESK, ADMIN, SUPER = ("01711000001", "01711000002", "01711000003", "01711000005", "01711000006")
HOLDS = "/v1/beds/holds"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _free(client, kind, hospital="dhaka-medicare"):
    return next(h for h in client.get("/v1/beds").json() if h["id"] == hospital)["beds"][kind]["available"]


def _hold(client, kind="icu", hospital="dhaka-medicare", **extra):
    r = client.post("/v1/beds/requests", json={"hospitalId": hospital, "bedType": kind, "patientName": "Ezaz", **extra})
    assert r.status_code == 201
    return r.json()["request"]


def _audit(action):
    return db.get_db().agent_actions.find_one({"tool": action})


@pytest.mark.parametrize("phone", [DESK, ADMIN])
def test_front_desk_and_admin_see_their_hospital_bookings(client, phone):
    ours = _hold(client)
    _hold(client, hospital="city-care", kind="general")  # another hospital: never in this list
    rows = client.get(HOLDS, headers=_login(client, phone)).json()
    assert [r["reference"] for r in rows] == [ours["reference"]]
    assert rows[0]["patientName"] == "Ezaz" and rows[0]["bedType"] == "icu" and rows[0]["expiresAt"]


def test_arrived_keeps_the_bed_taken_and_ends_the_hold(client):
    desk = _login(client, DESK)
    before = _free(client, "icu")
    hold = _hold(client)
    assert _free(client, "icu") == before - 1
    r = client.post(f"{HOLDS}/{hold['id']}/arrived", headers=desk)
    assert r.status_code == 200 and r.json()["status"] == "arrived"
    assert _free(client, "icu") == before - 1  # the patient is in the bed: it is not given back
    assert client.get(HOLDS, headers=desk).json() == []
    assert client.post(f"{HOLDS}/{hold['id']}/arrived", headers=desk).status_code == 404
    assert client.post(f"{HOLDS}/{hold['id']}/release", headers=desk).status_code == 404
    entry = _audit("bed_hold_arrived")
    assert entry["args"]["reference"] == hold["reference"] and entry["hospitalId"] == "dhaka-medicare"


def test_release_frees_the_bed(client):
    admin = _login(client, ADMIN)
    before = _free(client, "general")
    hold = _hold(client, kind="general")
    r = client.post(f"{HOLDS}/{hold['id']}/release", headers=admin)
    assert r.status_code == 200 and r.json()["status"] == "released"
    assert _free(client, "general") == before
    assert _audit("release_bed_hold")["args"]["reference"] == hold["reference"]


def test_staff_of_another_hospital_cannot_see_or_change_a_booking(client):
    hold = _hold(client)
    city_desk = _staff(client, "receptionist", "01999000702", "City Desk", hospitalId="city-care")
    assert client.get(HOLDS, headers=city_desk).json() == []
    for action in ("arrived", "release"):
        assert client.post(f"{HOLDS}/{hold['id']}/{action}", headers=city_desk).status_code == 404
    assert client.get(HOLDS, headers=_login(client, DESK)).json()[0]["id"] == hold["id"]  # untouched


@pytest.mark.parametrize("phone", [PATIENT, DOCTOR, SUPER])
def test_other_roles_are_refused(client, phone):
    hold = _hold(client)
    who = _login(client, phone)
    assert client.get(HOLDS, headers=who).status_code == 403
    assert client.post(f"{HOLDS}/{hold['id']}/arrived", headers=who).status_code == 403
    assert client.post(f"{HOLDS}/{hold['id']}/release", headers=who).status_code == 403


def test_signed_out_is_refused(client):
    assert client.get(HOLDS).status_code == 401


def test_hospital_id_cannot_come_from_the_request(client):
    """The hospital is the caller's own: a hospitalId in the query or body changes nothing."""
    _hold(client)
    desk = _login(client, DESK)
    assert len(client.get(HOLDS, params={"hospitalId": "city-care"}, headers=desk).json()) == 1


def test_alerts_go_to_the_front_desk_not_the_admin(client):
    client.post("/v1/emergency/alerts", json={"message": "chest pain", "source": "sos"})
    assert client.get("/v1/emergency/alerts", headers=_login(client, ADMIN)).status_code == 403
    assert len(client.get("/v1/emergency/alerts", headers=_login(client, DESK)).json()) == 1
