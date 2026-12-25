"""reset_demo.py gives a clean stage after a rehearsal: Dr. Karim serving #12, the next booking #17, no leftover
records, alerts, notices or bed holds; accounts (and their logins) are kept."""
import mongomock
import pytest
from fastapi.testclient import TestClient

import reset_demo
from app import accounts, db, main
from app.seed import seed

from test_real_data import _book, _login, _register

FARHANA = "doctor-farhana"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _rehearsal(client):
    """A full run-through: booking, call next, prescription, pharmacy order, red-flag alert."""
    rahim = _login(client, "01711000001")
    r, _ = _book(client, rahim, FARHANA)
    doctor = _login(client, "01711000002")
    client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor)
    rx = client.post("/v1/prescriptions", headers=doctor, json={
        "appointmentId": r.json()["appointmentId"], "medicineIds": ["paracetamol"], "diagnosis": "Viral fever"}).json()
    client.post("/v1/pharmacy-orders", headers=rahim, json={"prescriptionId": rx["id"], "pharmacyId": "rahman"})
    client.post("/v1/emergency/alerts", headers=rahim, json={"message": "chest pain", "source": "sos"})
    client.post(f"/v1/consultations/{rx['appointmentId']}/messages", headers=rahim, json={"id": "rehearsal-1", "text": "hi"})
    database = db.get_db()
    database.conversations.insert_one({"_id": "c-rahim", "userId": "01711000001", "messages": [{"role": "user", "text": "hi"}]})
    database.conversations.insert_one({"_id": "c-new", "userId": "01999000300", "messages": [{"role": "user", "text": "hi"}]})
    return rahim


def test_reset_gives_the_starting_state(client):
    new_patient = _register(client, "patient", "01999000300", "Rehearsal Person")
    rahim = _rehearsal(client)
    database = db.get_db()
    assert database.prescriptions.count_documents({}) == 2 and database.emergency_alerts.count_documents({}) == 1

    reset_demo.reset(database)

    # No leftover records, orders, alerts or notices.
    for name in ("pharmacy_orders", "checkins", "care_chats", "emergency_alerts", "notifications", "bed_requests"):
        assert database[name].count_documents({}) == 0, name

    # Queue back to the start: now serving #12, next booking #17.
    desk = _login(client, "01711000003")
    queue = client.get(f"/v1/queue/{FARHANA}", headers=desk).json()
    assert queue["nowServing"] == 12 and [i["serialNumber"] for i in queue["items"]] == [12, 13, 14, 15, 16]
    r, _ = _book(client, rahim, FARHANA)
    assert r.json()["appointment"]["serial"] == 17

    # Only the demo patient's seeded prescription and lab reports are back; the catalog is back.
    assert [d["_id"] for d in database.prescriptions.find()] == ["rx-demo-1"]
    assert client.get("/v1/records/mine", headers=rahim).json()["reports"] != []
    assert len(client.get("/v1/doctors").json()) == 20

    # Accounts and their sessions survive; chats are kept without --chats.
    assert client.get("/v1/users/me", headers=new_patient).status_code == 200
    assert database.conversations.count_documents({}) == 2


def test_reset_with_chats_clears_only_demo_accounts(client):
    _rehearsal(client)
    reset_demo.reset(db.get_db(), chats=True)
    assert [c["_id"] for c in db.get_db().conversations.find()] == ["c-new"]
