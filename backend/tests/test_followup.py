"""After the visit (followup.py): both sides keep the history, the patient decides who sees the prescription, the
doctor updates it only while it is shared, and the chat reaches the other side at once."""
import threading
import time
import uuid

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, agent_tools, db, main
from app.seed import seed

from test_care import FARHANA, _patient_with_rx
from test_real_data import _book, _login, _register, _staff

KARIM = "01711000002"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


@pytest.fixture
def visit(client):
    """(patient headers, doctor headers, consultation url, prescription) of a finished visit."""
    patient, appointment_id, rx = _patient_with_rx(client)
    return patient, _login(client, KARIM), f"/v1/consultations/{appointment_id}", rx


def _say(client, headers, url, text, message_id=None):
    return client.post(f"{url}/messages", headers=headers, json={"id": message_id or uuid.uuid4().hex, "text": text})


def _share(client, headers, url, shared=True):
    return client.post(f"{url}/share", headers=headers, json={"shared": shared})


def _change(client, headers, url, version=1, **extra):
    return client.put(f"{url}/prescription", headers=headers, json={
        "version": version, "diagnosis": "Viral fever", "followUpDays": 7, "tests": ["NS1"],
        "items": [{"id": "omeprazole", "dose": {"morning": 1, "meal": "before"}, "days": 14}], **extra})


def test_both_keep_the_visit_but_the_prescription_is_private(client, visit):
    patient, doctor, url, rx = visit
    mine = client.get("/v1/consultations/mine", headers=patient).json()
    assert len(mine) == 1 and mine[0]["prescription"]["id"] == rx["id"] and not mine[0]["shared"]

    row = next(r for r in client.get("/v1/consultations/mine", headers=doctor).json() if url.endswith(r["id"]))
    assert row["patientName"]["en"] == "Jamal Ali" and row["diagnosis"]["en"] == "Viral fever"
    assert row["hasPrescription"] and row["prescription"] is None
    assert "Cetirizine" not in client.get(url, headers=doctor).text


def test_visit_without_a_prescription_is_kept_too(client):
    patient = _register(client, "patient", "01999000001", "Jamal Ali")
    appointment_id = _book(client, patient, FARHANA)[0].json()["appointmentId"]
    url = f"/v1/consultations/{appointment_id}"
    assert client.get(url, headers=patient).status_code == 404  # not finished yet
    client.post(f"/v1/queue/{appointment_id}/finish", headers=_login(client, KARIM))
    assert client.get(url, headers=patient).json()["hasPrescription"] is False
    assert _say(client, patient, url, "One more question").status_code == 201
    assert _share(client, patient, url).status_code == 409


def test_only_the_two_of_them_can_open_it(client, visit):
    patient, doctor, url, _ = visit
    _say(client, patient, url, "The medicine is not working")
    stranger = _register(client, "patient", "01999000002", "Someone Else")
    other = _staff(client, "doctor", "01999000009", "Dr. Other", hospitalId="city-care", departmentId="medicine",
                   bmdc="A-1", fee="500")
    for headers, status in ((stranger, 404), (other, 404), (_login(client, "01711000003"), 403),
                            (_login(client, "01711000005"), 403), (_login(client, "01711000006"), 403), ({}, 401)):
        assert client.get(url, headers=headers).status_code == status
        assert _say(client, headers, url, "hi there").status_code == status
        assert _share(client, headers, url).status_code == status
        assert _change(client, headers, url).status_code == status
        assert client.post(f"{url}/read", headers=headers, json={"count": 1}).status_code == status
    assert client.get(url, headers=doctor).json()["messageCount"] == 1


def test_patient_starts_the_chat_and_both_talk(client, visit):
    patient, doctor, url, _ = visit
    assert _say(client, doctor, url, "How are you?").json()["error"]["code"] == "chat_not_open"
    assert _say(client, patient, url, "   ").status_code == 400

    message_id = uuid.uuid4().hex
    assert _say(client, patient, url, "The medicine is not working", message_id).json()["messageCount"] == 1
    assert _say(client, patient, url, "The medicine is not working", message_id).json()["messageCount"] == 1  # retry

    waiting = client.get("/v1/consultations/unread", headers=doctor).json()
    assert waiting["count"] == 1 and url.endswith(waiting["ids"][0])
    client.post(f"{url}/read", headers=doctor, json={"count": 1})
    assert client.get("/v1/consultations/unread", headers=doctor).json()["count"] == 0
    assert client.get(url, headers=patient).json()["readByOther"] == 1

    chat = _say(client, doctor, url, "Since when?").json()
    assert [(m["from"], m["text"]) for m in chat["messages"]] == [
        ("patient", "The medicine is not working"), ("doctor", "Since when?")]
    assert client.get("/v1/consultations/unread", headers=patient).json()["count"] == 1


def test_doctor_updates_only_while_shared(client, visit):
    patient, doctor, url, rx = visit
    client.post("/v1/pharmacy-orders", headers=patient, json={"prescriptionId": rx["id"], "pharmacyId": "rahman"})
    _say(client, patient, url, "The medicine is not working")
    assert _change(client, doctor, url).json()["error"]["code"] == "not_shared"
    assert _share(client, doctor, url).status_code == 403  # the doctor cannot share it with themself

    assert _share(client, patient, url).json()["shared"] is True
    version = client.get(url, headers=patient).json()["version"]
    assert _share(client, patient, url).json()["version"] == version  # pressing twice adds nothing
    seen = client.get(url, headers=doctor).json()
    assert [m["id"] for m in seen["prescription"]["medicines"]] == ["paracetamol", "ors", "cetirizine"]

    updated = _change(client, doctor, url)
    assert updated.status_code == 200, updated.text
    assert updated.json()["messages"][-1]["kind"] == "rx_updated"
    records = client.get("/v1/records/mine", headers=patient).json()
    new = records["prescriptions"][0]
    assert new["id"] == rx["id"] and new["version"] == 2 and [m["id"] for m in new["medicines"]] == ["omeprazole"]
    assert records["orders"] == []  # the reservation of the old medicines is gone
    kept = db.get_db().prescriptions.find_one({"_id": rx["id"]})["revisions"]
    assert len(kept) == 1 and [m["id"] for m in kept[0]["medicines"]] == ["paracetamol", "ors", "cetirizine"]

    assert _change(client, doctor, url).json()["error"]["code"] == "prescription_changed"  # version 1 is old
    assert _change(client, patient, url, version=2).status_code == 403
    assert _change(client, doctor, url, version=2, items=[], tests=[], diagnosis="").status_code == 400

    _share(client, patient, url, False)
    assert client.get(url, headers=doctor).json()["prescription"] is None
    assert _change(client, doctor, url, version=2).status_code == 403


def test_the_consultation_form_cannot_go_around_the_patient(client, visit):
    patient, doctor, url, rx = visit
    body = {"appointmentId": rx["appointmentId"], "diagnosis": "Other", "medicineIds": ["amoxicillin"]}
    assert client.post("/v1/prescriptions", headers=doctor, json=body).status_code == 201  # same-day correction
    _say(client, patient, url, "The medicine is not working")
    assert client.post("/v1/prescriptions", headers=doctor, json=body).json()["error"]["code"] == "visit_closed"


def test_ai_patient_summary_respects_the_choice(client, visit):
    patient, doctor, url, _ = visit
    again = _book(client, patient, FARHANA)[0].json()["appointmentId"]
    row = db.get_db().queue.find_one({"_id": again})

    def summary():
        ctx = agent_tools.Ctx(user=db.get_db().users.find_one({"_id": KARIM}), authorization=doctor["Authorization"],
                              language="en", user_texts=[])
        out = agent_tools.t_patient_summary(ctx, {"appointmentId": again, "date": row["date"]})
        return out["result"]["previousPrescriptions"][0]

    assert summary()["medicines"] == [] and summary()["sharedByPatient"] is False
    _share(client, patient, url)
    assert len(summary()["medicines"]) == 3


def test_seeded_prescription_keeps_its_bangla_notes_and_restarts_the_course(client):
    ezaz, doctor = _login(client, "01711000001"), _login(client, KARIM)
    url = "/v1/consultations/demo-visit-1"
    rx = _share(client, ezaz, url).json()["prescription"]
    first = rx["medicines"][0]
    r = client.put(f"{url}/prescription", headers=doctor, json={
        "version": rx["version"], "diagnosis": rx["diagnosis"]["bn"],
        "items": [{"id": first["id"], "dose": first["dose"], "days": 5, "note": first["note"]["bn"]}]})
    new = r.json()["prescription"]
    assert new["diagnosis"] == rx["diagnosis"] and new["medicines"][0]["note"] == first["note"]
    assert new["date"] == rx["date"] and new["courseDays"] == 7  # visit 2 days ago + 5 more days


def test_warning_signs_are_flagged_at_once(client, visit):
    patient, doctor, url, _ = visit
    chat = _say(client, patient, url, "বুকে অনেক ব্যথা হচ্ছে").json()
    assert chat["messages"][-1]["redFlag"] == "emergency"
    assert _say(client, doctor, url, "chest pain?").json()["messages"][-1]["redFlag"] is None


def test_waiting_reader_gets_the_message_at_once(client, visit):
    patient, doctor, url, _ = visit
    version = _say(client, patient, url, "Hello doctor").json()["version"]
    # Nothing new: answers with the same version when the time is up.
    assert client.get(url, headers=patient, params={"since": version, "wait": 1}).json()["version"] == version
    # An old version does not wait at all.
    start = time.monotonic()
    client.get(url, headers=patient, params={"since": 0, "wait": 20})
    assert time.monotonic() - start < 3

    timer = threading.Timer(1.0, lambda: _say(client, doctor, url, "I am here"))
    start = time.monotonic()
    timer.start()
    got = client.get(url, headers=patient, params={"since": version, "wait": 20}).json()
    timer.join()
    assert got["messages"][-1]["text"] == "I am here" and time.monotonic() - start < 10
