"""The bell: every role hears about its own bookings, serials and cancellations, and nobody else's."""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, clinic, db, main, notify
from app.seed import seed

from test_real_data import _book, _login, _register

FARHANA = "doctor-farhana"
PATIENT, DOCTOR, DESK, ADMIN, SUPER = "01711000001", "01711000002", "01711000003", "01711000005", "01711000006"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    notify.ensure_indexes()
    return TestClient(main.app)


def _notes(client, who):
    r = client.get("/v1/notifications", headers=who)
    assert r.status_code == 200, r.text
    return r.json()


def _types(client, who):
    return [n["type"] for n in _notes(client, who)["items"]]


def _staff(phone, role, name="Other Person", **profile):
    """A staff account written straight to the database, with a session."""
    database = db.get_db()
    database.users.insert_one({"_id": phone, "role": role, "passwordHash": "x",
                               "profile": {"role": role, "name": name, "phone": phone, **profile}})
    database.sessions.insert_one({"_id": f"token-{phone}", "userId": phone})
    return {"Authorization": f"Bearer token-{phone}"}


def test_booking_and_cancellation_reach_only_the_people_involved(client):
    patient = _register(client, "patient", "01999444001", "Rumana Islam")
    stranger = _register(client, "patient", "01999444002", "Someone Else")
    other_desk = _staff("01999444003", "receptionist", hospitalId="city-care", approval="approved")
    other_doctor = _staff("01999444004", "doctor", hospitalId="dhaka-medicare", approval="approved")
    booked, day = _book(client, patient, FARHANA)

    mine = _notes(client, patient)
    assert mine["unread"] == 1
    note = mine["items"][0]
    assert note["type"] == "booking_confirmed" and note["serial"] == 17 and note["date"] == day
    assert "userId" not in note and "expireAt" not in note

    staff = {phone: _login(client, phone) for phone in (DOCTOR, DESK, ADMIN, SUPER)}
    for phone, who in staff.items():
        [new] = _notes(client, who)["items"]
        assert new["type"] == "staff_booking_new" and new["serial"] == 17
        # The super admin sees that a booking was made, not whose it is.
        assert ("patientName" in new) is (phone != SUPER)
    outsiders = (stranger, other_desk, other_doctor, _login(client, PATIENT))
    assert all(_notes(client, who) == {"unread": 0, "items": []} for who in outsiders)

    url = f"/v1/appointments/{booked.json()['appointmentId']}/cancel"
    assert client.post(url, headers=patient).status_code == 200
    assert client.post(url, headers=patient).status_code == 200  # again: nothing new to tell
    assert _types(client, patient) == ["booking_cancelled", "booking_confirmed"]
    for who in staff.values():
        assert _types(client, who) == ["staff_booking_cancelled", "staff_booking_new"]
    assert all(_notes(client, who)["items"] == [] for who in outsiders)


def test_staff_cancellation_tells_the_patient_and_not_the_person_who_did_it(client):
    patient = _register(client, "patient", "01999444001", "Rumana Islam")
    booked, _ = _book(client, patient, FARHANA)
    desk = _login(client, DESK)
    assert client.post(f"/v1/appointments/{booked.json()['appointmentId']}/cancel", headers=desk).status_code == 200
    note = _notes(client, patient)["items"][0]
    assert note["type"] == "booking_cancelled" and note["by"] == "hospital"
    assert _types(client, desk) == ["staff_booking_new"]
    assert _types(client, _login(client, DOCTOR))[0] == "staff_booking_cancelled"


def test_pending_rejected_and_deactivated_staff_get_nothing(client):
    for phone, extra in (("01999444011", {"approval": "pending"}), ("01999444012", {"approval": "rejected"})):
        _staff(phone, "receptionist", hospitalId="dhaka-medicare", **extra)
    _staff("01999444013", "hospitalAdmin", hospitalId="dhaka-medicare", approval="approved")
    db.get_db().users.update_one({"_id": "01999444013"}, {"$set": {"active": False}})
    linked_by_name = _staff("01999444014", "receptionist", approval="approved",
                            organization=db.get_db().hospitals.find_one({"_id": "dhaka-medicare"})["name"]["en"])
    _book(client, _login(client, PATIENT), FARHANA)
    told = {d["userId"] for d in db.get_db().notifications.find()}
    assert told == {PATIENT, DOCTOR, DESK, ADMIN, SUPER, "01999444014"}
    assert _types(client, linked_by_name) == ["staff_booking_new"]


def test_serial_updates_for_the_patient(client):
    patient = _register(client, "patient", "01999444001", "Rumana Islam")
    booked, _ = _book(client, patient, FARHANA)
    appt = booked.json()["appointmentId"]
    doctor, desk = _login(client, DOCTOR), _login(client, DESK)
    call = lambda: client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor)  # noqa: E731

    assert client.post(f"/v1/queue/{appt}/no-show", headers=desk).status_code == 200
    assert client.post(f"/v1/queue/{appt}/no-show", headers=desk).status_code == 200  # no change, no second note
    assert client.post(f"/v1/queue/{appt}/restore", headers=desk).status_code == 200
    assert _types(client, patient) == ["serial_restored", "serial_no_show", "booking_confirmed"]
    assert _types(client, doctor)[:2] == ["staff_serial_restored", "staff_serial_no_show"]
    assert _types(client, desk) == ["staff_booking_new"]  # not what the desk did itself

    for _ in range(3):
        call()  # 13, 14, 15
    assert "serial_next" not in _types(client, patient)
    call()  # 16: the patient (#17) is next
    assert _types(client, patient)[0] == "serial_next"
    call()  # 17
    assert _types(client, patient)[0] == "serial_called"
    assert _types(client, patient).count("serial_next") == 1


def test_urgent_mark_tells_that_patient_and_the_doctor(client):
    patient = _register(client, "patient", "01999444001", "Rumana Islam")
    booked, _ = _book(client, patient, FARHANA)
    r = client.post(f"/v1/queue/{booked.json()['appointmentId']}/priority", headers=_login(client, DESK),
                    json={"reason": "high_fever"})
    assert r.status_code == 200
    note = _notes(client, patient)["items"][0]
    assert note["type"] == "serial_urgent" and note["reason"] == "high_fever"
    assert _types(client, _login(client, DOCTOR))[0] == "staff_serial_urgent"
    assert "staff_serial_urgent" not in _types(client, _login(client, SUPER))
    # The delay cards on Home only ever get delays.
    assert client.get("/v1/notifications/mine", headers=patient).json() == []


def test_walk_in_tells_the_doctor_and_the_patients_account(client):
    patient = _register(client, "patient", "01999444001", "Rumana Islam")
    desk = _login(client, DESK)
    r = client.post(f"/v1/queue/{FARHANA}/walk-in", headers=desk, json={"name": "Rumana", "phone": "01999444001", "age": 30})
    assert r.status_code == 201, r.text
    assert _types(client, patient) == ["booking_confirmed"]
    [note] = _notes(client, _login(client, DOCTOR))["items"]
    assert note["type"] == "staff_booking_new" and note["walkIn"] is True
    assert _types(client, desk) == []


def test_ambulance_and_bed_updates(client):
    patient = _login(client, PATIENT)
    stranger = _register(client, "patient", "01999444002", "Someone Else")
    desk, admin = _login(client, DESK), _login(client, ADMIN)
    trip = client.post("/v1/ambulances/requests", headers=patient,
                       json={"ambulanceId": "amb-dhaka-medicare-ac", "pickup": "Road 7"}).json()["request"]
    assert client.post(f"/v1/ambulances/requests/{trip['id']}/dispatch", headers=desk, json={}).status_code == 200
    assert client.post(f"/v1/ambulances/requests/{trip['id']}/hospital-cancel", headers=desk).status_code == 200
    assert _types(client, patient) == ["ambulance_cancelled", "ambulance_sent", "ambulance_booked"]
    assert _notes(client, patient)["items"][0]["by"] == "hospital"
    assert _types(client, desk) == ["staff_ambulance_new"]
    assert _types(client, admin) == ["staff_ambulance_cancelled", "staff_ambulance_new"]
    assert _types(client, _login(client, DOCTOR)) == []

    hold = client.post("/v1/beds/requests", headers=patient,
                       json={"hospitalId": "dhaka-medicare", "bedType": "general"}).json()["request"]
    assert client.post(f"/v1/beds/holds/{hold['id']}/release", headers=admin).status_code == 200
    assert _types(client, patient)[:2] == ["bed_cancelled", "bed_held"]
    assert _types(client, desk)[:2] == ["staff_bed_cancelled", "staff_bed_new"]

    # A booking made signed out, with someone's phone typed in, notifies no patient account.
    client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhaka-medicare-ac", "phone": "01999444002"})
    assert _notes(client, stranger)["items"] == []


def test_reading_is_private(client):
    patient = _login(client, PATIENT)
    _book(client, patient, FARHANA)
    desk = _login(client, DESK)
    assert client.get("/v1/notifications").status_code == 401
    note = _notes(client, patient)["items"][0]
    assert client.post(f"/v1/notifications/{note['id']}/read", headers=desk).status_code == 404
    assert client.post("/v1/notifications/read-all", headers=desk).status_code == 200
    assert _notes(client, desk)["unread"] == 0 and _notes(client, patient)["unread"] == 1
    client.post("/v1/notifications/read-all", headers=patient)
    assert _notes(client, patient)["unread"] == 0


def test_a_notification_failure_never_breaks_the_booking(client, monkeypatch):
    def broken(*_args, **_kwargs):
        raise RuntimeError("database down")

    monkeypatch.setattr(notify, "_desk_ids", broken)
    booked, _ = _book(client, _login(client, PATIENT), FARHANA)
    assert booked.status_code == 201
    assert clinic.get_db().queue.find_one({"_id": booked.json()["appointmentId"]}) is not None


def test_a_booking_for_a_later_day_is_on_the_doctors_list(client):
    patient = _register(client, "patient", "01999444001", "Rumana Islam")
    tomorrow = (clinic.Date.fromisoformat(clinic._today()) + clinic.timedelta(days=1)).isoformat()
    doctor_row = next(d for d in client.get("/v1/doctors").json() if d["id"] == FARHANA)
    slot = next(s for s in client.get(f"/v1/doctors/{FARHANA}/slots", params={"date": tomorrow}).json() if s["available"])
    r = client.post("/v1/appointments", headers=patient, json={
        "doctorId": FARHANA, "chamberId": doctor_row["chambers"][0]["chamberId"], "date": tomorrow, "time": slot["time"],
        "patient": {"forSelf": True, "name": "Rumana Islam", "age": "30", "gender": "", "relation": "", "phone": "01999444001"},
        "reason": "Fever", "paymentMethod": "cash_at_chamber", "paymentStatus": "pay_at_chamber"})
    assert r.status_code == 201, r.text
    appt = r.json()["appointmentId"]
    doctor = _login(client, DOCTOR)
    [note] = _notes(client, doctor)["items"]
    assert note["appointmentId"] == appt and note["date"] == tomorrow
    # Not in today's live queue, but on the upcoming list.
    assert appt not in [i["appointmentId"] for i in client.get(f"/v1/queue/{FARHANA}", headers=doctor).json()["items"]]
    url = f"/v1/queue/{FARHANA}/upcoming"
    [item] = client.get(url, headers=doctor).json()
    assert (item["appointmentId"], item["date"], item["time"]) == (appt, tomorrow, slot["time"])

    outsider = _staff("01999444004", "doctor", hospitalId="dhaka-medicare", approval="approved")
    assert client.get(url, headers=patient).status_code == 403
    assert client.get(url, headers=outsider).status_code == 403
    # The front desk and the admin of the doctor's own hospital see it too, another hospital's desk does not.
    for phone in (DESK, ADMIN):
        assert [i["appointmentId"] for i in client.get(url, headers=_login(client, phone)).json()] == [appt]
    other_desk = _staff("01999444003", "receptionist", hospitalId="city-care", approval="approved")
    assert client.get(url, headers=other_desk).status_code == 403

    assert client.post(f"/v1/appointments/{appt}/cancel", headers=doctor).status_code == 200
    assert client.get(url, headers=doctor).json() == []
    assert _notes(client, patient)["items"][0]["by"] == "hospital"
