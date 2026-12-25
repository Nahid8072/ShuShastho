"""End-to-end API checks against an in-memory MongoDB (mongomock): no real database, no Gemini.

Covers the problems from docs/MOCK_AUDIT.md:
(a) a booking reaches the receptionist, (b) a new doctor appears and can be booked,
(c) a new patient sees only their own data, (d) the AI never answers with a scripted reply.
"""
from datetime import date, timedelta

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, clinic, db, main, triage
from app.seed import seed
from conftest import signup


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _login(client, phone, password="demo123"):
    r = client.post("/v1/auth/login", json={"identifier": phone, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _register(client, role, phone, name, **extra):
    r = signup(client, {"role": role, "name": name, "phone": phone, **extra})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _staff(client, role, phone, name, **extra):
    """Staff accounts created (already approved) by the super admin; returns their headers."""
    admin = _login(client, "01711000006")
    profile = {"role": role, "name": name, "phone": phone, **extra}
    r = client.post("/v1/admin/staff", headers=admin, json={"password": "secret1", "profile": profile})
    assert r.status_code == 201, r.text
    return _login(client, phone, "secret1")


def _open_day(client, doctor_id):
    """The next date (from today) the doctor's chamber is open, and its first visiting time."""
    for offset in range(8):
        day = (clinic.Date.fromisoformat(clinic._today()) + timedelta(days=offset)).isoformat()
        slots = client.get(f"/v1/doctors/{doctor_id}/slots", params={"date": day}).json()
        free = [s["time"] for s in slots if s["available"]]
        if free:
            return day, free[0]
    raise AssertionError("no open day")


def _book(client, headers, doctor_id, **patient):
    doctor = client.get(f"/v1/doctors/{doctor_id}").json()
    day, time = _open_day(client, doctor_id)
    body = {"doctorId": doctor_id, "chamberId": doctor["chambers"][0]["chamberId"], "date": day, "time": time,
            "patient": {"forSelf": True, **patient}, "reason": "Headache 2 days",
            "paymentMethod": "cash_at_chamber", "paymentStatus": "pay_at_chamber"}
    return client.post("/v1/appointments", json=body, headers=headers), day


def test_catalog_comes_from_the_database(client):
    doctors = client.get("/v1/doctors").json()
    assert len(doctors) == 20
    assert {h["id"] for h in client.get("/v1/hospitals").json()} == {"dhaka-medicare", "city-care", "niramoy", "birdem"}
    assert len(client.get("/v1/departments").json()) == 7


def test_new_doctor_appears_and_can_be_booked(client):
    _staff(client, "doctor", "01999000001", "Dr. Test Doctor", hospitalId="city-care",
              departmentId="dermatology", degrees="MBBS", fee="700")
    ids = {d["id"] for d in client.get("/v1/doctors").json()}
    assert "doctor-01999000001" in ids

    patient = _register(client, "patient", "01999000002", "Nadia Islam", age="27")
    r, _ = _book(client, patient, "doctor-01999000001")
    assert r.status_code == 201, r.text
    assert r.json()["serialNumber"] == "1"


def test_booking_reaches_the_receptionist_with_the_real_patient(client):
    patient = _register(client, "patient", "01999000003", "Karim Mia", age="40")
    r, day = _book(client, patient, "doctor-farhana")
    assert r.status_code == 201, r.text
    serial = int(r.json()["serialNumber"])
    assert serial == 17  # seeded waiting room is #12-#16; no placeholder row is claimed

    desk = _login(client, "01711000003")
    workplace = client.get("/v1/users/me/workplace", headers=desk).json()
    assert "doctor-farhana" in workplace["doctorIds"]
    queue = client.get("/v1/queue/doctor-farhana", params={"date": day}, headers=desk).json()
    mine = [i for i in queue["items"] if i["serialNumber"] == serial]
    assert mine and mine[0]["patientName"]["en"] == "Karim Mia"
    assert all(i["patientName"]["en"] != "Ezaz" for i in queue["items"])

    # Check-in by the desk is saved on the server.
    r = client.post(f"/v1/queue/{mine[0]['appointmentId']}/check-in", headers=desk)
    assert r.status_code == 200
    assert any(i["checkedIn"] for i in r.json()["items"] if i["serialNumber"] == serial)


def test_patients_only_see_their_own_data(client):
    first = _register(client, "patient", "01999000004", "Rumana Akter")
    second = _register(client, "patient", "01999000005", "Sohel Rana")
    r, day = _book(client, first, "doctor-farhana")
    assert r.status_code == 201

    assert client.get("/v1/appointments/mine", headers=second).json() == []
    assert len(client.get("/v1/appointments/mine", headers=first).json()) == 1
    others_view = client.get("/v1/queue/doctor-farhana", params={"date": day}, headers=second).json()
    assert others_view["items"] == []  # a patient never sees other patients' names or phones

    # Patients cannot run the front desk.
    appt = r.json()["appointmentId"]
    assert client.post(f"/v1/queue/{appt}/check-in", headers=second).status_code == 403


def test_slot_taken_and_cancel(client):
    patient = _register(client, "patient", "01999000006", "Lima Khatun")
    r, day = _book(client, patient, "doctor-tanvir")
    assert r.status_code == 201
    appointment = r.json()["appointment"]
    slots = client.get("/v1/doctors/doctor-tanvir/slots", params={"date": day}).json()
    assert {"time": appointment["time"], "available": False} in slots

    r = client.post(f"/v1/appointments/{appointment['id']}/cancel", headers=patient)
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    slots = client.get("/v1/doctors/doctor-tanvir/slots", params={"date": day}).json()
    assert {"time": appointment["time"], "available": True} in slots


def test_booking_needs_sign_in(client):
    r = client.post("/v1/appointments", json={"doctorId": "doctor-farhana", "chamberId": "x",
                                               "date": date.today().isoformat(), "time": "10:30"})
    assert r.status_code == 401


def test_ai_failure_is_an_error_not_a_scripted_reply(client, monkeypatch):
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language: None)
    for _ in range(2):
        r = client.post("/v1/ai/agents/symptom-triage/messages",
                        json={"conversationId": "c1", "message": "I have a headache", "language": "en"})
        assert r.status_code == 503
        assert r.json()["error"]["code"] == "ai_unavailable"
        assert "dengue" not in r.text.lower()


def test_red_flag_alert_uses_the_signed_in_patient(client, monkeypatch):
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language: None)
    patient = _register(client, "patient", "01999000007", "Jamal Uddin")
    r = client.post("/v1/ai/agents/symptom-triage/messages", headers=patient,
                    json={"conversationId": "c2", "message": "I have chest pain", "language": "en"})
    assert r.status_code == 200 and r.json()["riskLevel"] == "emergency"
    alerts = client.get("/v1/emergency/alerts", headers=_login(client, "01711000003")).json()
    assert alerts[0]["patientName"] == "Jamal Uddin"


def test_demo_login_is_off_by_default(client, monkeypatch):
    """Without a password nobody becomes an admin on the public server."""
    monkeypatch.delenv("DEMO_LOGIN_ENABLED", raising=False)
    for role in ("patient", "receptionist", "doctor", "hospitalAdmin", "superAdmin"):
        r = client.post("/v1/auth/demo-login", json={"role": role})
        assert r.status_code == 404 and "token" not in r.json(), role


def test_demo_login_is_a_real_session(client, monkeypatch):
    monkeypatch.setenv("DEMO_LOGIN_ENABLED", "true")
    r = client.post("/v1/auth/demo-login", json={"role": "doctor"})
    assert r.status_code == 200
    headers = {"Authorization": f"Bearer {r.json()['token']}"}
    assert client.get("/v1/users/me/workplace", headers=headers).json()["doctorIds"] == ["doctor-farhana"]


def test_staff_sign_up_waits_for_approval(client):
    # The super admin role can never be self-registered.
    r = signup(client, {"role": "superAdmin", "name": "X", "phone": "01999000049"})
    assert r.status_code == 422

    # A doctor signs up: pending, can read their own profile, but no staff route and not bookable.
    doctor = _register(client, "doctor", "01999000050", "Dr. New Signup", bmdc="A-1", departmentId="medicine",
                       hospitalId="dhaka-medicare")
    me = client.get("/v1/users/me", headers=doctor).json()
    assert me["approval"] == "pending"
    r = client.get("/v1/users/me/workplace", headers=doctor)
    assert r.status_code == 403 and r.json()["error"]["code"] == "account_pending"
    assert not any(d.get("name", {}).get("en") == "Dr. New Signup" for d in client.get("/v1/doctors").json())
    # The approval flag cannot be changed through the profile.
    client.put("/v1/users/me", headers=doctor, json={"approval": "approved", "name": "Dr. New Signup"})
    assert client.get("/v1/users/me", headers=doctor).json()["approval"] == "pending"

    # A hospital admin of another hospital signs up too; patients are approved straight away.
    _register(client, "hospitalAdmin", "01999000051", "New Admin", hospitalId="city-care", organization="City Care",
              designation="Manager")
    patient = _register(client, "patient", "01999000052", "Real Patient")
    assert client.get("/v1/users/me", headers=patient).json()["approval"] == "approved"
    assert client.get("/v1/admin/staff/pending", headers=patient).status_code == 403

    # The hospital admin sees only their hospital's doctor / front desk; the super admin sees everyone.
    hospital_admin = _login(client, "01711000005")
    assert [s["phone"] for s in client.get("/v1/admin/staff/pending", headers=hospital_admin).json()] == ["01999000050"]
    super_admin = _login(client, "01711000006")
    phones = {s["phone"] for s in client.get("/v1/admin/staff/pending", headers=super_admin).json()}
    assert phones == {"01999000050", "01999000051"}
    r = client.post("/v1/admin/staff/01999000051/decision", headers=hospital_admin, json={"approve": True})
    assert r.status_code == 404  # hospital admins are only the super admin's to approve

    # Approve the doctor: staff routes open and the doctor is bookable.
    r = client.post("/v1/admin/staff/01999000050/decision", headers=hospital_admin, json={"approve": True})
    assert r.status_code == 200 and r.json()["approval"] == "approved"
    assert client.get("/v1/users/me/workplace", headers=doctor).status_code == 200
    assert any(d.get("name", {}).get("en") == "Dr. New Signup" for d in client.get("/v1/doctors").json())
    assert client.post("/v1/admin/staff/01999000050/decision", headers=hospital_admin,
                       json={"approve": False}).status_code == 409

    # Reject the new admin: still locked out.
    r = client.post("/v1/admin/staff/01999000051/decision", headers=super_admin, json={"approve": False})
    assert r.json()["approval"] == "rejected"
    rejected = _login(client, "01999000051", "secret1")
    assert client.get("/v1/admin/staff/pending", headers=rejected).status_code == 403

    # The pharmacist role no longer exists: such a sign-up is refused.
    assert signup(client, {"role": "pharmacist", "name": "Pharm", "phone": "01999000053"}).status_code == 422


def test_super_admin_creates_approved_staff(client):
    patient = _register(client, "patient", "01999000060", "Real Patient")
    staff_body = {"password": "secret1", "profile": {"role": "receptionist", "name": "Desk", "phone": "01999000061"}}
    assert client.post("/v1/admin/staff", headers=patient, json=staff_body).status_code == 403
    admin = _login(client, "01711000006")
    bad = {"password": "secret1", "profile": {"role": "patient", "name": "X", "phone": "01999000062"}}
    assert client.post("/v1/admin/staff", headers=admin, json=bad).status_code == 400
    r = client.post("/v1/admin/staff", headers=admin, json=staff_body)
    assert r.status_code == 201 and r.json()["profile"]["approval"] == "approved"


def test_staff_moving_hospital_needs_new_approval(client):
    desk = _login(client, "01711000003")  # seeded front desk, Dhaka Medicare
    assert client.get("/v1/users/me/workplace", headers=desk).status_code == 200
    # Editing other details keeps the approval.
    client.put("/v1/users/me", headers=desk, json={"name": "Mokhles"})
    assert client.get("/v1/users/me", headers=desk).json().get("approval", "approved") == "approved"
    assert client.get("/v1/users/me/workplace", headers=desk).status_code == 200
    # Moving to another hospital locks staff routes until an admin approves again.
    r = client.put("/v1/users/me", headers=desk, json={"hospitalId": "other-hospital", "organization": "Other"})
    assert r.status_code == 200 and r.json()["approval"] == "pending"
    assert client.get("/v1/users/me/workplace", headers=desk).status_code == 403
    admin = _login(client, "01711000006")
    assert client.post("/v1/admin/staff/01711000003/decision", headers=admin, json={"approve": True}).status_code == 200
    assert client.get("/v1/users/me/workplace", headers=desk).status_code == 200
