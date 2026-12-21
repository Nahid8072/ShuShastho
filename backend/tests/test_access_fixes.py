"""Step 1a: gaps closed before the AI agent reuses these routes (each agent call is re-checked here).

- Emergency alerts (names, phones, places) are front desk / admin only.
- A bed hold or ambulance booking made while signed in can only be cancelled by that account.
- Staff can cancel another person's appointment only for a doctor of their own workplace.
- Hospital admin sets their own hospital's free beds; the daily report is scoped to the viewer's hospital.
- Voice transcription is rate limited per caller.
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main
from app.seed import seed

from test_real_data import _book, _login, _register, _staff

DESK, DOCTOR, PHARMACIST, ADMIN, SUPER, PATIENT = ("01711000003", "01711000002", "01711000004", "01711000005",
                                                   "01711000006", "01711000001")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def test_alerts_are_for_front_desk_and_admins_only(client):
    created = client.post("/v1/emergency/alerts", json={"message": "chest pain", "source": "sos"})
    assert created.status_code == 201  # SOS never needs a sign-in
    alert_id = created.json()["id"]
    assert client.get("/v1/emergency/alerts").status_code == 401
    for phone in (PATIENT, DOCTOR, PHARMACIST):
        assert client.get("/v1/emergency/alerts", headers=_login(client, phone)).status_code == 403
        r = client.patch(f"/v1/emergency/alerts/{alert_id}", json={"status": "resolved"}, headers=_login(client, phone))
        assert r.status_code == 403
    for phone in (DESK, ADMIN, SUPER):
        assert [a["id"] for a in client.get("/v1/emergency/alerts", headers=_login(client, phone)).json()] == [alert_id]
    r = client.patch(f"/v1/emergency/alerts/{alert_id}", json={"status": "acknowledged"}, headers=_login(client, DESK))
    assert r.status_code == 200 and r.json()["status"] == "acknowledged"


def _first_free_bed(client):
    for h in client.get("/v1/beds").json():
        for kind, b in h["beds"].items():
            if b["available"] > 0:
                return h["id"], kind
    raise AssertionError("no free bed in the seed")


def test_signed_in_bed_hold_is_cancelled_only_by_its_owner(client):
    hospital, kind = _first_free_bed(client)
    owner = _login(client, PATIENT)
    hold = client.post("/v1/beds/requests", json={"hospitalId": hospital, "bedType": kind}, headers=owner).json()
    hid = hold["request"]["id"]
    assert [h["id"] for h in client.get("/v1/beds/requests/mine", headers=owner).json()] == [hid]
    other = _register(client, "patient", "01999000501", "Other Person")
    assert client.post(f"/v1/beds/requests/{hid}/cancel", headers=other).status_code == 404
    assert client.post(f"/v1/beds/requests/{hid}/cancel").status_code == 404
    assert client.post(f"/v1/beds/requests/{hid}/cancel", headers=owner).status_code == 200


def test_signed_out_bed_hold_still_cancels_by_id(client):
    hospital, kind = _first_free_bed(client)
    hold = client.post("/v1/beds/requests", json={"hospitalId": hospital, "bedType": kind}).json()
    assert client.post(f"/v1/beds/requests/{hold['request']['id']}/cancel").status_code == 200


def test_signed_in_ambulance_booking_is_cancelled_only_by_its_owner(client):
    free = next(a for a in client.get("/v1/ambulances").json() if a["available"] > 0)
    owner = _login(client, PATIENT)
    booking = client.post("/v1/ambulances/requests", json={"ambulanceId": free["id"], "pickup": "Dhanmondi"},
                          headers=owner).json()["request"]
    assert [b["id"] for b in client.get("/v1/ambulances/requests/mine", headers=owner).json()] == [booking["id"]]
    other = _register(client, "patient", "01999000502", "Other Person")
    assert client.post(f"/v1/ambulances/requests/{booking['id']}/cancel", headers=other).status_code == 404
    assert client.post(f"/v1/ambulances/requests/{booking['id']}/cancel", headers=owner).status_code == 200


def test_staff_cannot_cancel_another_hospitals_appointment(client):
    patient = _register(client, "patient", "01999000503", "Rina Akter", age="28")
    r, _ = _book(client, patient, "doctor-imran")  # City Care, not the demo desk's hospital
    appt = r.json()["appointmentId"]
    assert client.post(f"/v1/appointments/{appt}/cancel", headers=_login(client, DESK)).status_code == 404
    city_desk = _staff(client, "receptionist", "01999000504", "City Desk", hospitalId="city-care")
    assert client.post(f"/v1/appointments/{appt}/cancel", headers=city_desk).status_code == 200


def test_hospital_admin_updates_only_their_own_beds(client):
    admin = _login(client, ADMIN)
    mine = client.get("/v1/beds/mine", headers=admin).json()
    assert mine["id"] == "dhaka-medicare"
    r = client.put("/v1/beds/mine", json={"bedType": "icu", "available": 5, "total": 16}, headers=admin)
    assert r.status_code == 200 and r.json()["beds"]["icu"] == {"total": 16, "available": 5}
    assert client.put("/v1/beds/mine", json={"bedType": "icu", "available": 99}, headers=admin).status_code == 400
    for phone in (DESK, PATIENT, SUPER):
        r = client.put("/v1/beds/mine", json={"bedType": "icu", "available": 1}, headers=_login(client, phone))
        assert r.status_code == 403


def test_daily_report_is_scoped_to_the_viewers_hospital(client):
    patient = _register(client, "patient", "01999000505", "Jamal Ali", age="30")
    r, day = _book(client, patient, "doctor-farhana")
    assert r.status_code == 201
    report = client.get("/v1/admin/daily-report", params={"date": day}, headers=_login(client, ADMIN)).json()
    ids = {row["doctorId"] for row in report["doctors"]}
    assert "doctor-farhana" in ids and "doctor-imran" not in ids
    assert report["totals"]["booked"] >= 1 and report["hospitalId"] == "dhaka-medicare"
    everyone = client.get("/v1/admin/daily-report", params={"date": day}, headers=_login(client, SUPER)).json()
    assert "doctor-imran" in {row["doctorId"] for row in everyone["doctors"]}
    assert client.get("/v1/admin/daily-report", headers=patient).status_code == 403


def test_transcription_is_rate_limited(client, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)  # 503 "not configured" still counts as a call
    codes = [client.post("/v1/ai/transcribe", json={"audioBase64": "AAAA", "mimeType": "audio/mp4"}).status_code
             for _ in range(14)]
    assert codes[:12] == [503] * 12 and codes[-1] == 429
