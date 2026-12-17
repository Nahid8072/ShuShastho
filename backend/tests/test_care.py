"""Clinical records end to end (mongomock): prescription -> pharmacy order -> check-in, reports, walk-ins,
finishing a visit, the doctor's schedule and the super admin overview. Nothing here is mock data on the client.
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, clinic, db, main
from app.seed import seed

from test_real_data import _book, _login, _register, _staff

FARHANA = "doctor-farhana"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _patient_with_rx(client, medicine_ids=("paracetamol", "ors", "cetirizine")):
    patient = _register(client, "patient", "01999000001", "Jamal Ali", age="30")
    r, _ = _book(client, patient, FARHANA)
    assert r.status_code == 201, r.text
    appointment_id = r.json()["appointmentId"]
    doctor = _login(client, "01711000002")
    rx = client.post("/v1/prescriptions", headers=doctor, json={
        "appointmentId": appointment_id, "diagnosis": "Viral fever", "medicineIds": list(medicine_ids),
        "tests": ["CBC"], "followUpDays": 3})
    assert rx.status_code == 201, rx.text
    return patient, appointment_id, rx.json()


def test_prescription_reaches_only_that_patient(client):
    patient, appointment_id, rx = _patient_with_rx(client)
    assert [m["id"] for m in rx["medicines"]] == ["paracetamol", "ors", "cetirizine"]
    assert rx["courseDays"] == 7 and rx["followUpDate"]

    records = client.get("/v1/records/mine", headers=patient).json()
    assert [p["id"] for p in records["prescriptions"]] == [rx["id"]]
    # The visit is finished: the booking shows as completed.
    mine = client.get("/v1/appointments/mine", headers=patient).json()
    assert mine[0]["status"] == "completed"

    other = _register(client, "patient", "01999000002", "Someone Else")
    assert client.get("/v1/records/mine", headers=other).json()["prescriptions"] == []
    assert client.get(f"/v1/prescriptions/{rx['id']}/pharmacies", headers=other).status_code == 404


def test_only_the_appointments_doctor_can_prescribe(client):
    patient = _register(client, "patient", "01999000001", "Jamal Ali")
    r, _ = _book(client, patient, FARHANA)
    body = {"appointmentId": r.json()["appointmentId"], "medicineIds": ["ors"]}
    other_doctor = _staff(client, "doctor", "01999000009", "Dr. Other", hospitalId="city-care",
                             departmentId="medicine")
    assert client.post("/v1/prescriptions", headers=other_doctor, json=body).status_code == 404
    assert client.post("/v1/prescriptions", headers=patient, json=body).status_code == 403
    doctor = _login(client, "01711000002")
    assert client.post("/v1/prescriptions", headers=doctor,
                       json={**body, "medicineIds": ["not-a-medicine"]}).status_code == 400


def test_pharmacy_stock_and_order_flow(client):
    patient, _, rx = _patient_with_rx(client)
    options = {o["id"]: o for o in client.get(f"/v1/prescriptions/{rx['id']}/pharmacies", headers=patient).json()}
    assert options["hospital"]["price"] == 285 and options["hospital"]["inStock"] == 3
    assert options["seba"]["missing"] == ["cetirizine"] and options["seba"]["price"] == 190

    order = client.post("/v1/pharmacy-orders", headers=patient,
                        json={"prescriptionId": rx["id"], "pharmacyId": "rahman"})
    assert order.status_code == 201, order.text
    order_id = order.json()["id"]

    # The demo pharmacist works at Rahman Pharmacy (from their organization).
    pharmacist = _login(client, "01711000004")
    inbox = client.get("/v1/pharmacy/orders", headers=pharmacist).json()
    assert inbox["pharmacy"]["id"] == "rahman"
    assert [o["id"] for o in inbox["orders"]] == [order_id]
    assert inbox["orders"][0]["patientName"]["en"] == "Jamal Ali"

    # Not ready before it is accepted; a partial answer recomputes the price.
    assert client.post(f"/v1/pharmacy-orders/{order_id}/ready", headers=pharmacist).status_code == 409
    answered = client.post(f"/v1/pharmacy-orders/{order_id}/respond", headers=pharmacist,
                           json={"status": "partial", "unavailableIds": ["cetirizine"]}).json()
    assert answered["status"] == "partial" and answered["price"] == 190
    assert client.post(f"/v1/pharmacy-orders/{order_id}/respond", headers=pharmacist,
                       json={"status": "accepted"}).status_code == 409
    assert client.post(f"/v1/pharmacy-orders/{order_id}/ready", headers=pharmacist).json()["status"] == "ready"

    records = client.get("/v1/records/mine", headers=patient).json()
    assert records["orders"][0]["status"] == "ready"
    # Once a pharmacy is preparing it, the patient cannot reserve it elsewhere.
    again = client.post("/v1/pharmacy-orders", headers=patient, json={"prescriptionId": rx["id"], "pharmacyId": "seba"})
    assert again.status_code == 409


def test_a_new_request_replaces_a_waiting_one(client):
    patient, _, rx = _patient_with_rx(client)
    client.post("/v1/pharmacy-orders", headers=patient, json={"prescriptionId": rx["id"], "pharmacyId": "rahman"})
    client.post("/v1/pharmacy-orders", headers=patient, json={"prescriptionId": rx["id"], "pharmacyId": "hospital"})
    orders = client.get("/v1/records/mine", headers=patient).json()["orders"]
    assert [o["pharmacyId"] for o in orders] == ["hospital"]
    assert client.get("/v1/pharmacy/orders", headers=_login(client, "01711000004")).json()["orders"] == []


def test_checkin_is_saved_with_red_flag(client):
    patient, _, rx = _patient_with_rx(client)
    ok = client.post("/v1/checkins", headers=patient, json={
        "prescriptionId": rx["id"], "mood": "better", "tempF": 99.5, "symptoms": [], "tookMeds": True})
    assert ok.status_code == 201 and ok.json()["redFlag"] is False and ok.json()["day"] == 1
    bad = client.post("/v1/checkins", headers=patient, json={
        "prescriptionId": rx["id"], "mood": "worse", "tempF": 100, "symptoms": ["bleeding"], "tookMeds": True})
    assert bad.json()["redFlag"] is True
    assert len(client.get("/v1/records/mine", headers=patient).json()["checkins"]) == 2


def test_reports_belong_to_their_patient(client):
    demo = _login(client, "01711000001")
    reports = client.get("/v1/records/mine", headers=demo).json()["reports"]
    assert [r["id"] for r in reports] == ["report-demo-2", "report-demo-1"]
    assert client.post("/v1/reports/report-demo-2/viewed", headers=demo).json()["viewed"] is True
    # Shared with the doctor of the seeded demo prescription (Dr. Karim).
    shared = client.post("/v1/reports/report-demo-2/share", headers=demo).json()
    assert shared["sharedWithDoctorId"] == FARHANA

    newcomer = _register(client, "patient", "01999000003", "New Person")
    assert client.get("/v1/records/mine", headers=newcomer).json()["reports"] == []
    assert client.post("/v1/reports/report-demo-2/viewed", headers=newcomer).status_code == 404
    assert client.post("/v1/reports/report-demo-2/share", headers=newcomer).status_code == 404


def test_demo_patient_has_a_prescription_with_times(client):
    demo = _login(client, "01711000001")
    rx = client.get("/v1/records/mine", headers=demo).json()["prescriptions"]
    assert [p["id"] for p in rx] == ["rx-demo-1"]
    para = rx[0]["medicines"][0]
    assert para["dose"] == {"morning": 1, "noon": 1, "night": 1, "meal": "after"}
    assert para["schedule"]["bn"].startswith("সকাল · দুপুর · রাত · খাবারের পরে")
    assert rx[0]["medicines"][1]["dose"] is None and rx[0]["medicines"][1]["note"]["bn"] == "দিনে ৬ বার"


def test_doctor_writes_dose_and_a_medicine_not_in_the_list(client):
    patient = _register(client, "patient", "01999000001", "Jamal Ali")
    r, _ = _book(client, patient, FARHANA)
    doctor = _login(client, "01711000002")
    rx = client.post("/v1/prescriptions", headers=doctor, json={
        "appointmentId": r.json()["appointmentId"], "diagnosis": "Gastritis",
        "items": [
            {"id": "omeprazole", "dose": {"morning": 1, "noon": 0, "night": 1, "meal": "before"}, "days": 10},
            {"id": "", "name": "  Antacid   syrup ", "dose": {"morning": 0, "noon": 0, "night": 2, "meal": "after"},
             "days": 7, "note": "2 spoons"},
        ]})
    assert rx.status_code == 201, rx.text
    meds = rx.json()["medicines"]
    assert meds[0]["id"] == "omeprazole" and meds[0]["name"]["en"] == "Omeprazole 20 mg"
    assert meds[0]["schedule"]["en"] == "Morning · Night · Before meal · 10 days"
    assert meds[1]["id"] == "custom-2" and meds[1]["name"]["en"] == "Antacid syrup"
    assert meds[1]["schedule"]["bn"] == "রাত ×২ · খাবারের পরে · 2 spoons · ৭ দিন"
    assert rx.json()["courseDays"] == 10
    # The pharmacies do not stock a typed medicine: it shows as missing.
    options = {o["id"]: o for o in client.get(f"/v1/prescriptions/{rx.json()['id']}/pharmacies",
                                               headers=patient).json()}
    assert options["hospital"]["missing"] == ["custom-2"]
    # A line with an unknown id and no name is refused.
    bad = client.post("/v1/prescriptions", headers=doctor, json={
        "appointmentId": r.json()["appointmentId"], "items": [{"id": "not-a-medicine"}]})
    assert bad.status_code == 400


def test_walk_in_gets_next_serial_and_links_account(client):
    patient = _register(client, "patient", "01999000004", "Walk In Person")
    desk = _login(client, "01711000003")
    r = client.post(f"/v1/queue/{FARHANA}/walk-in", headers=desk,
                    json={"name": "Walk In Person", "phone": "01999000004", "age": 50, "reason": "Chest pain"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["serialNumber"] == 17  # after the seeded waiting room #12-16
    row = next(i for i in body["queue"]["items"] if i["serialNumber"] == 17)
    assert row["walkIn"] and row["checkedIn"]
    # The patient's own app sees the visit.
    assert client.get("/v1/appointments/mine", headers=patient).json()[0]["serial"] == 17
    assert client.post(f"/v1/queue/{FARHANA}/walk-in", headers=patient, json={"name": "x"}).status_code == 403


def test_finish_visit_and_call_next_skips_finished(client):
    desk = _login(client, "01711000003")
    doctor = _login(client, "01711000002")
    queue = client.get(f"/v1/queue/{FARHANA}", headers=desk).json()
    assert queue["nowServing"] == 12
    finished = client.post("/v1/queue/appt-demo-13/finish", headers=doctor).json()
    assert next(i for i in finished["items"] if i["serialNumber"] == 13)["status"] == "done"
    after = client.post(f"/v1/queue/{FARHANA}/call-next", headers=doctor).json()
    assert after["nowServing"] == 14


def test_doctor_edits_own_schedule(client):
    doctor = _login(client, "01711000002")
    r = client.put("/v1/doctors/me/schedule", headers=doctor,
                   json={"weekdays": [0, 2], "slotTimes": ["18:00", "09:30", "18:00"], "fee": 900})
    assert r.status_code == 200, r.text
    saved = client.get(f"/v1/doctors/{FARHANA}").json()
    assert saved["slotTimes"] == ["09:30", "18:00"] and saved["fee"] == 900
    assert saved["chambers"][0]["weekdays"] == [0, 2]
    assert saved["chambers"][0]["days"]["en"] == "Sun, Tue"
    # A Monday (weekday 1) is now closed.
    monday = next(d for d in (clinic.Date(2030, 1, 7 + i) for i in range(7)) if d.weekday() == 0)
    assert client.get(f"/v1/doctors/{FARHANA}/slots", params={"date": monday.isoformat()}).json() == []
    patient = _login(client, "01711000001")
    assert client.put("/v1/doctors/me/schedule", headers=patient,
                      json={"weekdays": [0], "slotTimes": ["10:00"]}).status_code == 403
    assert client.put("/v1/doctors/me/schedule", headers=doctor,
                      json={"weekdays": [0], "slotTimes": ["25:00"]}).status_code == 400


def test_super_admin_overview_is_counted(client):
    admin = _login(client, "01711000006")
    _register(client, "patient", "01999000005", "Counted Patient")
    overview = client.get("/v1/admin/overview", headers=admin).json()
    assert overview["totals"]["hospitals"] == 3
    assert overview["totals"]["doctors"] == 17
    assert overview["totals"]["patients"] == 2  # demo patient + the new one
    assert sum(h["doctors"] for h in overview["hospitals"]) == 17
    assert client.get("/v1/admin/overview", headers=_login(client, "01711000001")).status_code == 403
    assert client.post("/v1/admin/hospitals/niramoy/approve", headers=admin).status_code == 200
    assert client.post("/v1/admin/hospitals/nope/approve", headers=admin).status_code == 404


def test_medicine_list(client):
    body = client.get("/v1/medicines").json()
    assert {m["id"] for m in body["medicines"]} >= {"paracetamol", "ors", "cetirizine"}
    assert "CBC" in body["tests"]
