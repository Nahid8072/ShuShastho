"""The core demo flow end to end against the API (mongomock), as the app runs it with a backend and no mock data:

new patient books -> the row is saved with their own account, a real doctor id and a server serial ->
the front desk and the doctor read it from the queue of *their* doctor (GET /v1/users/me/workplace) ->
the doctor calls next and sends the e-prescription -> the patient sees it in Records ->
the patient reserves it at a pharmacy -> that pharmacy's pharmacist sees, accepts and marks it ready.
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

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


def test_booking_saves_the_real_patient_with_a_server_serial(client):
    patient = _register(client, "patient", "01999000101", "Karim Ali", age="30", gender="male")
    r, day = _book(client, patient, FARHANA)
    assert r.status_code == 201, r.text
    body = r.json()
    appt = body["appointment"]
    assert appt["doctorId"] == FARHANA and appt["date"] == day
    assert appt["patient"]["name"] == "Karim Ali" and appt["patient"]["phone"] == "01999000101"
    # The serial comes from the server: after the seeded waiting room (#12-#16) the first booking is #17.
    assert body["serialNumber"] == "17" and appt["serial"] == 17

    # A second patient gets the next serial from the same atomic counter (a new row, not a copy).
    other = _register(client, "patient", "01999000102", "Nadia Islam", age="27")
    r2, _ = _book(client, other, FARHANA)
    assert r2.status_code == 201, r2.text
    assert r2.json()["appointment"]["serial"] == 18
    assert r2.json()["appointmentId"] != body["appointmentId"]

    # Each patient's own list holds only their own booking.
    mine = client.get("/v1/appointments/mine", headers=patient).json()
    assert [a["id"] for a in mine] == [body["appointmentId"]]


def test_staff_read_the_queue_of_their_own_doctor(client):
    patient = _register(client, "patient", "01999000103", "Karim Ali", age="30")
    r, day = _book(client, patient, FARHANA)
    appointment_id = r.json()["appointmentId"]

    for phone in ("01711000003", "01711000002"):  # front desk, doctor
        staff = _login(client, phone)
        workplace = client.get("/v1/users/me/workplace", headers=staff).json()
        assert FARHANA in workplace["doctorIds"]
        queue = client.get(f"/v1/queue/{FARHANA}", params={"date": day}, headers=staff).json()
        row = next(i for i in queue["items"] if i["appointmentId"] == appointment_id)
        assert row["patientName"]["en"] == "Karim Ali" and row["serialNumber"] == 17

    # The pharmacist has no queue; the patient only sees their own row of the same queue.
    pharmacist = _login(client, "01711000004")
    assert client.get("/v1/users/me/workplace", headers=pharmacist).json()["doctorIds"] == []
    own = client.get(f"/v1/queue/{FARHANA}", params={"date": day}, headers=patient).json()["items"]
    assert [i["appointmentId"] for i in own] == [appointment_id]

    # Staff actions need staff: a patient cannot mark a no-show.
    assert client.post(f"/v1/queue/{appointment_id}/no-show", headers=patient).status_code == 403
    desk = _login(client, "01711000003")
    after = client.post(f"/v1/queue/{appointment_id}/no-show", headers=desk).json()
    assert next(i for i in after["items"] if i["appointmentId"] == appointment_id)["status"] == "no_show"
    after = client.post(f"/v1/queue/{appointment_id}/restore", headers=desk).json()
    assert next(i for i in after["items"] if i["appointmentId"] == appointment_id)["status"] == "waiting"


def test_call_next_answers_with_the_server_queue(client):
    doctor = _login(client, "01711000002")
    queue = client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor)
    assert queue.status_code == 200, queue.text
    body = queue.json()
    serving = [i for i in body["items"] if i["status"] == "serving"]
    assert len(serving) == 1 and serving[0]["serialNumber"] == body["nowServing"]


def test_prescription_reaches_records_and_the_pharmacy(client):
    patient = _register(client, "patient", "01999000104", "Karim Ali", age="30")
    r, _ = _book(client, patient, FARHANA)
    appointment_id = r.json()["appointmentId"]

    doctor = _login(client, "01711000002")
    rx = client.post("/v1/prescriptions", headers=doctor, json={
        "appointmentId": appointment_id, "diagnosis": "Viral fever", "medicineIds": ["paracetamol", "ors"],
        "tests": ["CBC", "NS1"], "followUpDays": 3})
    assert rx.status_code == 201, rx.text
    rx_id = rx.json()["id"]

    records = client.get("/v1/records/mine", headers=patient).json()
    assert [p["id"] for p in records["prescriptions"]] == [rx_id]
    assert records["prescriptions"][0]["patientName"]["en"] == "Karim Ali"

    order = client.post("/v1/pharmacy-orders", headers=patient, json={"prescriptionId": rx_id, "pharmacyId": "rahman"})
    assert order.status_code == 201, order.text
    order_id = order.json()["id"]

    pharmacist = _login(client, "01711000004")
    inbox = client.get("/v1/pharmacy/orders", headers=pharmacist).json()
    assert [o["id"] for o in inbox["orders"]] == [order_id]
    assert inbox["orders"][0]["patientName"]["en"] == "Karim Ali"
    accepted = client.post(f"/v1/pharmacy-orders/{order_id}/respond", headers=pharmacist, json={"status": "accepted"})
    assert accepted.status_code == 200 and accepted.json()["status"] == "accepted"
    ready = client.post(f"/v1/pharmacy-orders/{order_id}/ready", headers=pharmacist)
    assert ready.status_code == 200 and ready.json()["status"] == "ready"

    # The patient sees the order status in their records.
    orders = client.get("/v1/records/mine", headers=patient).json()["orders"]
    assert orders[0]["id"] == order_id and orders[0]["status"] == "ready"


def test_role_switcher_session_reads_only_that_account(client):
    """POST /v1/auth/demo-login (the app's hidden switcher) is a real session of the seeded account."""
    session = client.post("/v1/auth/demo-login", json={"role": "patient"}).json()
    rahim = {"Authorization": f"Bearer {session['token']}"}
    assert session["profile"]["phone"] == "01711000001"
    r, _ = _book(client, rahim, FARHANA)
    assert r.status_code == 201
    assert r.json()["appointment"]["patient"]["name"] == "Rahim Uddin"

    # A brand-new patient sees none of it.
    new = _register(client, "patient", "01999000105", "New Person")
    assert client.get("/v1/appointments/mine", headers=new).json() == []


def test_requests_without_a_session_are_refused(client):
    assert client.get("/v1/appointments/mine").status_code == 401
    assert client.get("/v1/records/mine").status_code == 401
    assert client.get(f"/v1/queue/{FARHANA}").status_code == 401
    assert client.get("/v1/users/me/workplace").status_code == 401


def test_staff_cannot_use_another_workplace_queue(client):
    """The queue a staff member reads and changes is their own doctor's (same list as /v1/users/me/workplace)."""
    from test_real_data import _staff

    patient = _register(client, "patient", "01999000106", "Karim Ali")
    r, day = _book(client, patient, FARHANA)
    appointment_id = r.json()["appointmentId"]
    other_desk = _staff(client, "receptionist", "01999000107", "Other Desk", hospitalId="city-care",
                        organization="City Care General Hospital")
    workplace = client.get("/v1/users/me/workplace", headers=other_desk).json()
    assert FARHANA not in workplace["doctorIds"]
    assert client.get(f"/v1/queue/{FARHANA}", params={"date": day}, headers=other_desk).status_code == 403
    assert client.post(f"/v1/queue/{FARHANA}/call-next", headers=other_desk).status_code == 403
    assert client.post(f"/v1/queue/{appointment_id}/no-show", headers=other_desk).status_code == 403
    assert client.post(f"/v1/queue/{appointment_id}/priority", headers=other_desk,
                       json={"reason": "high_fever"}).status_code == 403
    assert client.post(f"/v1/queue/{FARHANA}/walk-in", headers=other_desk, json={"name": "X"}).status_code == 403
    # Their own hospital's doctors still work, and the super admin sees every queue.
    if workplace["doctorIds"]:
        assert client.get(f"/v1/queue/{workplace['doctorIds'][0]}", headers=other_desk).status_code == 200
    admin = _login(client, "01711000006")
    assert client.get(f"/v1/queue/{FARHANA}", headers=admin).status_code == 200
