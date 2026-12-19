"""Every-day schedule, urgent priority (serials never change, only the calling order), delay notifications."""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, clinic, db, main
from app.seed import seed

from test_real_data import _book, _login, _register

FARHANA = "doctor-farhana"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _row(queue, serial):
    return next(i for i in queue["items"] if i["serialNumber"] == serial)


def test_every_doctor_is_open_every_day(client):
    for doctor in client.get("/v1/doctors").json():
        assert doctor["chambers"][0]["weekdays"] == [0, 1, 2, 3, 4, 5, 6]
    friday = "2030-01-04"  # a Friday: closed under the old Sat–Thu schedule
    assert client.get(f"/v1/doctors/{FARHANA}/slots", params={"date": friday}).json() != []


def test_later_day_queue_has_not_started(client):
    # The seeded state (now serving #12, no date) is today's; tomorrow nobody is being served yet.
    today = clinic._today()
    tomorrow = (clinic.Date.fromisoformat(today) + clinic.timedelta(days=1)).isoformat()
    patient = _register(client, "patient", "01999333009", "Tomorrow Patient")
    assert client.get(f"/v1/queue/{FARHANA}", params={"date": today}, headers=patient).json()["nowServing"] == 12
    assert client.get(f"/v1/queue/{FARHANA}", params={"date": tomorrow}, headers=patient).json()["nowServing"] == 0


def test_urgent_walk_in_goes_first_and_delayed_patient_is_told(client):
    patient = _register(client, "patient", "01999333001", "Rumana Islam")
    booked, day = _book(client, patient, FARHANA)
    assert day == clinic._today()
    assert booked.json()["serialNumber"] == "17"
    desk = _login(client, "01711000003")

    before = _row(client.get(f"/v1/queue/{FARHANA}", headers=patient).json(), 17)
    assert before["ahead"] == 4 and before["estimatedMinutes"] == 25 and before["delayMinutes"] == 0

    walk = client.post(f"/v1/queue/{FARHANA}/walk-in", headers=desk,
                       json={"name": "Urgent Person", "age": 70, "reason": "Fainted", "urgentReason": "very_weak"})
    assert walk.status_code == 201, walk.text
    assert walk.json()["serialNumber"] == 18
    assert _row(walk.json()["queue"], 18)["priority"] is True

    # The patient keeps serial #17; the wait is 5 minutes longer, and they are told.
    mine = client.get(f"/v1/queue/{FARHANA}", headers=patient).json()
    assert [i["serialNumber"] for i in mine["items"]] == [17]
    assert mine["items"][0]["ahead"] == 5 and mine["items"][0]["delayMinutes"] == 5
    notes = client.get("/v1/notifications/mine", headers=patient).json()
    assert len(notes) == 1
    assert notes[0]["serial"] == 17 and notes[0]["delayMinutes"] == 5 and notes[0]["estimatedMinutes"] == 30
    assert notes[0]["reason"] == "very_weak"

    # Only the patient can mark it read.
    other = _register(client, "patient", "01999333002", "Someone Else")
    assert client.post(f"/v1/notifications/{notes[0]['id']}/read", headers=other).status_code == 404
    assert client.post(f"/v1/notifications/{notes[0]['id']}/read", headers=patient).status_code == 200
    assert client.get("/v1/notifications/mine", headers=patient).json()[0]["read"] is True

    # Call next: the urgent #18 first, then back to serial order with #13 (not skipped, not "done").
    doctor = _login(client, "01711000002")
    q = client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor).json()
    assert q["nowServing"] == 18
    assert _row(q, 12)["status"] == "done" and _row(q, 13)["status"] == "waiting"
    q = client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor).json()
    assert q["nowServing"] == 13 and _row(q, 18)["status"] == "done"


def test_priority_rules(client):
    desk = _login(client, "01711000003")
    patient = _login(client, "01711000001")
    assert client.post("/v1/queue/appt-demo-14/priority", headers=patient, json={"reason": "other"}).status_code == 403
    assert client.post("/v1/queue/appt-demo-14/priority", headers=desk, json={"reason": "nope"}).status_code == 422
    # The patient already with the doctor cannot be made urgent.
    assert client.post("/v1/queue/appt-demo-12/priority", headers=desk, json={"reason": "other"}).status_code == 409

    q = client.post("/v1/queue/appt-demo-16/priority", headers=desk, json={"reason": "high_fever"}).json()
    sixteen = _row(q, 16)
    assert sixteen["priority"] and sixteen["checkedIn"] and sixteen["ahead"] == 0  # marking also checks them in
    assert _row(q, 13)["ahead"] == 1

    q = client.post("/v1/queue/appt-demo-16/priority/remove", headers=desk).json()
    assert not _row(q, 16)["priority"] and _row(q, 16)["ahead"] == 3

    for serial in (13, 14, 15, 16):
        assert client.post(f"/v1/queue/appt-demo-{serial}/priority", headers=desk, json={"reason": "other"}).status_code == 200
    walk = client.post(f"/v1/queue/{FARHANA}/walk-in", headers=desk, json={"name": "Fifth", "urgentReason": "breathing"})
    assert walk.status_code == 201
    sixth = client.post(f"/v1/queue/{FARHANA}/walk-in", headers=desk, json={"name": "Sixth"}).json()
    limit = client.post(f"/v1/queue/{sixth['appointmentId']}/priority", headers=desk, json={"reason": "other"})
    assert limit.status_code == 409 and limit.json()["error"]["code"] == "priority_limit"


def test_old_rows_below_now_serving_stay_done(client):
    database = db.get_db()
    database.migrations.delete_one({"_id": "called-at-2026-12"})
    database.queue_state.update_one({"_id": FARHANA}, {"$set": {"nowServing": 15}, "$unset": {"date": ""}})
    seed()
    q = client.get(f"/v1/queue/{FARHANA}", headers=_login(client, "01711000003")).json()
    assert [_row(q, s)["status"] for s in (12, 13, 14, 15, 16)] == ["done", "done", "done", "serving", "waiting"]


def test_booked_patients_are_called_without_check_in(client):
    patient = _register(client, "patient", "01999333010", "Nasrin Sultana")
    booked, _ = _book(client, patient, FARHANA)
    appt = booked.json()["appointmentId"]
    doctor = _login(client, "01711000002")
    # Seeded #16 and the new #17 never checked in: the doctor still reaches them in serial order.
    for expected in (13, 14, 15, 16, 17):
        q = client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor).json()
        assert q["nowServing"] == expected
    assert _row(q, 17)["checkedIn"] is False and _row(q, 17)["status"] == "serving"
    # Once called, the patient can no longer cancel from the app.
    r = client.post(f"/v1/appointments/{appt}/cancel", headers=patient)
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_called"
    assert client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor).json()["error"]["code"] == "queue_empty"
