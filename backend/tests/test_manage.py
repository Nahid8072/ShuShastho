"""Hospital admin "Manage" (app/manage.py, mongomock): doctors + their logins, front desk accounts, temporary
passwords (shown once, must be changed), deactivation, bed holds, ambulance vehicles and dispatch, the audit log,
hospital scoping (admin of hospital A cannot touch hospital B) and role checks (front desk / patient / doctor /
super admin cannot call these routes). Also the agent's manage tools: same routes, confirm first, no password.
"""
import json

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, agent, agent_tools, ambulances, db, main
from app.seed import seed

from test_agent import Script, call, say, send
from test_real_data import _login, _staff

PATIENT, DOCTOR, DESK, ADMIN, SUPER = ("01711000001", "01711000002", "01711000003", "01711000005", "01711000006")
M = "/v1/admin/manage"

NEW_DOCTOR = {
    "name": "Dr. Rina Akter", "nameBn": "ডা. রিনা আক্তার", "departmentId": "paediatrics", "bmdc": "A-77001",
    "degrees": "MBBS, DCH", "fee": 700, "room": "Room 210", "weekdays": [6, 0, 1, 2], "startTime": "16:00",
    "slotsPerDay": 6, "slotMinutes": 20, "phone": "01999000801", "email": "rina@example.com",
}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    monkeypatch.setenv("AI_ACTIONS_ENABLED", "true")
    seed()
    accounts.seed_users()
    return TestClient(main.app)


@pytest.fixture
def admin(client):
    return _login(client, ADMIN)


@pytest.fixture
def city_admin(client):
    """Admin of another hospital (City Care, Mirpur)."""
    return _staff(client, "hospitalAdmin", "01999000701", "City Admin", hospitalId="city-care")


def _code(r):
    return r.json()["error"]["code"]


def _audit(tool, **query):
    return db.get_db().agent_actions.find_one({"tool": tool, **query})


def _all_text():
    """Everything the server keeps that a password must never end up in."""
    d = db.get_db()
    return json.dumps([list(d[c].find()) for c in ("agent_actions", "agent_pending", "conversations")], default=str)


# ------------------------------------------ doctors ------------------------------------------

def test_add_doctor_makes_a_bookable_doctor_and_a_one_time_login(client, admin):
    r = client.post(f"{M}/doctors", headers=admin, json=NEW_DOCTOR)
    assert r.status_code == 201, r.text
    body = r.json()
    temp, doctor = body["tempPassword"], body["doctor"]
    assert len(temp) == 10
    assert doctor["slotTimes"] == ["16:00", "16:20", "16:40", "17:00", "17:20", "17:40"]
    assert doctor["weekdays"] == [0, 1, 2, 6] and doctor["room"] == "Room 210" and doctor["fee"] == 700
    assert doctor["name"] == {"en": "Dr. Rina Akter", "bn": "ডা. রিনা আক্তার"} and doctor["bmdc"] == "A-77001"
    assert doctor["account"] == {"phone": "01999000801", "email": "rina@example.com", "active": True,
                                 "mustChangePassword": True}
    # Patients see the new doctor at once, at the admin's hospital.
    listed = next(d for d in client.get("/v1/doctors").json() if d["id"] == doctor["id"])
    assert listed["hospitalId"] == "dhaka-medicare" and listed["specialty"]["en"] == "Child Specialist"
    # The password is stored hashed only, and never logged.
    user = db.get_db().users.find_one({"_id": "01999000801"})
    assert temp not in user["passwordHash"] and accounts.verify_password(temp, user["passwordHash"])
    assert temp not in _all_text()
    entry = _audit("add_doctor", status="ok")
    assert entry["source"] == "rest" and entry["hospitalId"] == "dhaka-medicare" and entry["userId"] == ADMIN

    # First login: only the own-account routes work until the password is changed.
    r = client.post("/v1/auth/login", json={"identifier": "01999000801", "password": temp})
    assert r.status_code == 200 and r.json()["mustChangePassword"] is True
    doc_headers = {"Authorization": f"Bearer {r.json()['token']}"}
    assert client.get("/v1/users/me", headers=doc_headers).status_code == 200
    r = client.get("/v1/users/me/workplace", headers=doc_headers)
    assert r.status_code == 403 and _code(r) == "password_change_required"
    r = client.post("/v1/users/me/change-password", headers=doc_headers,
                    json={"currentPassword": temp, "newPassword": temp})
    assert r.status_code == 400 and _code(r) == "password_same"
    r = client.post("/v1/users/me/change-password", headers=doc_headers,
                    json={"currentPassword": temp, "newPassword": "rina-own-1"})
    assert r.status_code == 200
    assert client.get("/v1/users/me/workplace", headers=doc_headers).json()["doctorIds"] == [doctor["id"]]
    assert client.get("/v1/users/me", headers=doc_headers).json()["mustChangePassword"] is False


@pytest.mark.parametrize("change, status, code", [
    ({"departmentId": "astrology"}, 400, "department_invalid"),
    ({"bmdc": "not a number"}, 400, "bmdc_invalid"),
    ({"bmdc": "A-48213"}, 409, "bmdc_taken"),  # Dr. Karim's
    ({"startTime": "23:00", "slotsPerDay": 10, "slotMinutes": 30}, 400, "schedule_too_long"),
    ({"phone": DESK}, 409, "phone_taken"),
    ({"phone": "12345"}, 422, None),
    ({"email": "karim@example.com"}, 409, "email_taken"),
    ({"weekdays": [7]}, 422, None),
    ({"fee": -5}, 422, None),
    ({"name": "D"}, 422, None),
    ({"hospitalId": "city-care"}, 422, None),  # the hospital is never taken from the body
])
def test_add_doctor_validates_every_input(client, admin, change, status, code):
    r = client.post(f"{M}/doctors", headers=admin, json={**NEW_DOCTOR, **change})
    assert r.status_code == status, r.text
    if code:
        assert _code(r) == code
    assert db.get_db().users.find_one({"_id": NEW_DOCTOR["phone"]}) is None


def test_edit_doctor_keeps_profile_and_listing_in_step(client, admin):
    r = client.patch(f"{M}/doctors/doctor-farhana", headers=admin,
                     json={"fee": 900, "room": "Room 305", "weekdays": [0, 2, 4], "startTime": "09:00", "slotsPerDay": 3})
    assert r.status_code == 200, r.text
    row = r.json()
    assert row["fee"] == 900 and row["room"] == "Room 305" and row["weekdays"] == [0, 2, 4]
    assert row["slotTimes"] == ["09:00", "09:30", "10:00"]  # Dr. Karim's 30-minute interval is kept
    public = client.get("/v1/doctors/doctor-farhana").json()
    assert public["fee"] == 900 and public["chambers"][0]["room"]["en"] == "Room 305"
    assert public["name"]["bn"] == "ডা. করিম"  # curated Bangla name untouched
    assert db.get_db().users.find_one({"_id": DOCTOR})["profile"]["fee"] == "900"
    assert _audit("update_doctor")["args"]["fee"] == 900
    assert client.patch(f"{M}/doctors/doctor-farhana", headers=admin, json={}).status_code == 400
    assert client.patch(f"{M}/doctors/doctor-farhana", headers=admin, json={"startTime": "25:00"}).status_code == 422


def test_deactivate_hides_doctor_and_blocks_their_login_then_reactivate(client, admin):
    doctor_headers = _login(client, DOCTOR)
    r = client.post(f"{M}/doctors/doctor-farhana/active", headers=admin, json={"active": False})
    assert r.status_code == 200 and r.json()["active"] is False and r.json()["account"]["active"] is False
    assert "doctor-farhana" not in {d["id"] for d in client.get("/v1/doctors").json()}
    assert "doctor-farhana" in {d["id"] for d in client.get(f"{M}/doctors", headers=admin).json()}  # not deleted
    r = client.get("/v1/users/me", headers=doctor_headers)  # signed out everywhere
    assert r.status_code == 401
    r = client.post("/v1/auth/login", json={"identifier": DOCTOR, "password": "demo123"})
    assert r.status_code == 403 and _code(r) == "account_inactive"
    assert _audit("deactivate_doctor")

    assert client.post(f"{M}/doctors/doctor-farhana/active", headers=admin, json={"active": True}).status_code == 200
    assert "doctor-farhana" in {d["id"] for d in client.get("/v1/doctors").json()}
    assert client.post("/v1/auth/login", json={"identifier": DOCTOR, "password": "demo123"}).status_code == 200


def test_listed_doctor_without_login_gets_one_without_a_duplicate(client, admin):
    before = db.get_db().doctors.count_documents({})
    r = client.post(f"{M}/doctors/doctor-tanvir/login", headers=admin, json={"phone": "01999000802"})
    assert r.status_code == 201, r.text
    assert r.json()["doctor"]["account"]["phone"] == "01999000802"
    assert db.get_db().doctors.count_documents({}) == before
    assert db.get_db().doctors.find_one({"_id": "doctor-tanvir"})["userId"] == "01999000802"
    r = client.post("/v1/auth/login", json={"identifier": "01999000802", "password": r.json()["tempPassword"]})
    assert r.status_code == 200 and r.json()["mustChangePassword"] is True
    again = client.post(f"{M}/doctors/doctor-tanvir/login", headers=admin, json={"phone": "01999000803"})
    assert again.status_code == 409 and _code(again) == "login_exists"
    # A phone that is taken leaves the listing unlinked.
    r = client.post(f"{M}/doctors/doctor-nusrat/login", headers=admin, json={"phone": DESK})
    assert r.status_code == 409 and "userId" not in db.get_db().doctors.find_one({"_id": "doctor-nusrat"})


# ------------------------------------------- staff -------------------------------------------

def test_front_desk_account_add_edit_deactivate(client, admin):
    r = client.post(f"{M}/staff", headers=admin, json={"name": "Shirin Akter", "phone": "01999000811",
                                                      "staffId": "DMH-R-020", "designation": "Front desk"})
    assert r.status_code == 201, r.text
    temp = r.json()["tempPassword"]
    assert r.json()["staff"]["mustChangePassword"] is True
    phones = [s["phone"] for s in client.get(f"{M}/staff", headers=admin).json()]
    assert phones == [DESK, "01999000811"]
    user = db.get_db().users.find_one({"_id": "01999000811"})
    assert user["role"] == "receptionist" and user["profile"]["hospitalId"] == "dhaka-medicare"

    r = client.patch(f"{M}/staff/01999000811", headers=admin, json={"designation": "Senior front desk",
                                                                    "email": "shirin@example.com"})
    assert r.status_code == 200 and r.json()["designation"] == "Senior front desk"
    r = client.patch(f"{M}/staff/01999000811", headers=admin, json={"email": "ezaz@example.com"})
    assert r.status_code == 409 and _code(r) == "email_taken"

    assert client.post(f"{M}/staff/01999000811/active", headers=admin, json={"active": False}).json()["active"] is False
    r = client.post("/v1/auth/login", json={"identifier": "01999000811", "password": temp})
    assert r.status_code == 403 and _code(r) == "account_inactive"
    assert _audit("add_staff") and _audit("update_staff") and _audit("deactivate_staff")
    assert temp not in _all_text()


def test_new_temporary_password_signs_out_and_must_be_changed(client, admin):
    desk = _login(client, DESK)
    r = client.post(f"{M}/accounts/{DESK}/temp-password", headers=admin)
    assert r.status_code == 200
    temp = r.json()["tempPassword"]
    assert client.get("/v1/users/me", headers=desk).status_code == 401
    assert client.post("/v1/auth/login", json={"identifier": DESK, "password": "demo123"}).status_code == 401
    r = client.post("/v1/auth/login", json={"identifier": DESK, "password": temp})
    assert r.json()["mustChangePassword"] is True
    assert _audit("temp_password")["target"] == DESK and temp not in _all_text()
    # Only doctors and front desk of the own hospital: not patients, not the admin's own account.
    assert client.post(f"{M}/accounts/{PATIENT}/temp-password", headers=admin).status_code == 404
    assert client.post(f"{M}/accounts/{ADMIN}/temp-password", headers=admin).status_code == 404


# -------------------------------------------- beds --------------------------------------------

def _free_beds(client, kind):
    return next(h for h in client.get("/v1/beds").json() if h["id"] == "dhaka-medicare")["beds"][kind]


def test_bed_figures_are_the_patient_numbers_and_holds_can_be_released(client, admin):
    r = client.put("/v1/beds/mine", headers=admin, json={"bedType": "icu", "total": 6, "available": 2})
    assert r.status_code == 200
    assert _free_beds(client, "icu") == {"total": 6, "available": 2}  # the patient bed finder reads these
    entry = _audit("update_beds")
    assert entry["args"]["before"] == {"total": 16, "available": 2} and entry["source"] == "rest"

    hold = client.post("/v1/beds/requests", json={"hospitalId": "dhaka-medicare", "bedType": "icu",
                                                  "patientName": "Ezaz"}).json()["request"]
    assert _free_beds(client, "icu")["available"] == 1
    overview = client.get(f"{M}/beds", headers=admin).json()
    assert [h["reference"] for h in overview["holds"]] == [hold["reference"]]
    assert overview["hospital"]["beds"]["icu"]["available"] == 1

    r = client.post(f"{M}/beds/holds/{hold['id']}/release", headers=admin)
    assert r.status_code == 200 and r.json()["holds"] == [] and r.json()["hold"]["status"] == "released"
    assert _free_beds(client, "icu")["available"] == 2
    assert client.post(f"{M}/beds/holds/{hold['id']}/release", headers=admin).status_code == 404
    assert _audit("release_bed_hold")["args"]["reference"] == hold["reference"]


# ------------------------------------------ ambulances ------------------------------------------

VEHICLES = [
    {"type": "ac", "plate": "Dhaka Metro-Chha 71-0001", "driverName": "Driver One", "driverPhone": "01999000901"},
    {"type": "basic", "plate": "Dhaka Metro-Chha 71-0002", "driverName": "Driver Two", "driverPhone": "01999000902"},
    {"type": "icu", "plate": "Dhaka Metro-Chha 71-0003", "driverName": "Driver Three", "driverPhone": "01999000903"},
]


def _service(client, aid):
    return next(a for a in client.get("/v1/ambulances").json() if a["id"] == aid)


def _add_fleet(client, admin):
    return [client.post(f"{M}/ambulances", headers=admin, json=v).json() for v in VEHICLES]


def test_vehicles_set_the_patient_counts(client, admin):
    ac, basic, icu = _add_fleet(client, admin)
    assert ac["status"] == "available" and ac["id"].startswith("veh-")
    assert {k: _service(client, "amb-dhaka-medicare-ac")[k] for k in ("units", "available")} == {"units": 1, "available": 1}
    new = _service(client, "amb-dhaka-medicare-basic")  # first non-AC vehicle creates the bookable service
    assert new["units"] == 1 and new["available"] == 1 and new["hospitalId"] == "dhaka-medicare"
    assert new["name"]["en"] == "Dhaka Medicare Hospital Non-AC Ambulance"

    r = client.patch(f"{M}/ambulances/{icu['id']}", headers=admin, json={"status": "off"})
    assert r.status_code == 200
    assert {k: _service(client, "amb-dhaka-medicare-icu")[k] for k in ("units", "available")} == {"units": 0, "available": 0}

    r = client.post(f"{M}/ambulances", headers=admin, json={**VEHICLES[0], "plate": "dhaka metro chha 71 0001"})
    assert r.status_code == 409 and _code(r) == "plate_taken"
    r = client.post(f"{M}/ambulances", headers=admin, json={**VEHICLES[0], "plate": "Other 1", "driverPhone": "123"})
    assert r.status_code == 422 or _code(r) == "phone_invalid"
    r = client.post(f"{M}/ambulances", headers=admin, json={**VEHICLES[0], "plate": "Other 2", "type": "helicopter"})
    assert r.status_code == 422
    assert _audit("add_ambulance") and _audit("update_ambulance")


def test_request_accept_assign_done_and_cancel(client, admin):
    ac, basic, _ = _add_fleet(client, admin)
    booking = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhaka-medicare-ac",
                                                           "pickup": "Road 7, Dhanmondi", "patientName": "Ezaz"}).json()["request"]
    assert booking["status"] == "booked" and _service(client, "amb-dhaka-medicare-ac")["available"] == 0
    # Second patient: nothing free any more.
    r = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhaka-medicare-ac"})
    assert r.status_code == 409

    r = client.post(f"{M}/ambulances/requests/{booking['id']}/done", headers=admin)
    assert r.status_code == 409 and _code(r) == "request_not_assigned"
    r = client.post(f"{M}/ambulances/requests/{booking['id']}/accept", headers=admin, json={"vehicleId": basic["id"]})
    assert r.status_code == 409 and _code(r) == "vehicle_type_mismatch"
    r = client.post(f"{M}/ambulances/requests/{booking['id']}/accept", headers=admin, json={"vehicleId": ac["id"]})
    assert r.status_code == 200, r.text
    assigned = r.json()
    assert assigned["status"] == "assigned" and assigned["plate"] == VEHICLES[0]["plate"]
    assert assigned["driverName"] == "Driver One" and assigned["driverPhone"] == "01999000901"
    fleet = client.get(f"{M}/ambulances", headers=admin).json()
    assert next(v for v in fleet["vehicles"] if v["id"] == ac["id"])["status"] == "busy"
    r = client.patch(f"{M}/ambulances/{ac['id']}", headers=admin, json={"status": "off"})
    assert r.status_code == 409 and _code(r) == "vehicle_on_trip"
    r = client.post(f"{M}/ambulances/requests/{booking['id']}/accept", headers=admin, json={"vehicleId": ac["id"]})
    assert r.status_code == 409 and _code(r) == "request_not_waiting"

    r = client.post(f"{M}/ambulances/requests/{booking['id']}/done", headers=admin)
    assert r.status_code == 200 and r.json()["status"] == "completed"
    assert _service(client, "amb-dhaka-medicare-ac")["available"] == 1
    assert next(v for v in client.get(f"{M}/ambulances", headers=admin).json()["vehicles"] if v["id"] == ac["id"])["status"] == "available"

    second = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhaka-medicare-ac"}).json()["request"]
    client.post(f"{M}/ambulances/requests/{second['id']}/accept", headers=admin, json={"vehicleId": ac["id"]})
    r = client.post(f"{M}/ambulances/requests/{second['id']}/cancel", headers=admin)
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert _service(client, "amb-dhaka-medicare-ac")["available"] == 1
    assert client.post(f"{M}/ambulances/requests/{second['id']}/cancel", headers=admin).status_code == 409
    for tool in ("assign_ambulance", "finish_ambulance", "cancel_ambulance_request"):
        assert _audit(tool), tool


def test_patient_sees_assigned_vehicle_and_can_cancel_it(client, admin):
    ac, _, _ = _add_fleet(client, admin)
    patient = _login(client, PATIENT)
    booking = client.post("/v1/ambulances/requests", headers=patient,
                          json={"ambulanceId": "amb-dhaka-medicare-ac"}).json()["request"]
    client.post(f"{M}/ambulances/requests/{booking['id']}/accept", headers=admin, json={"vehicleId": ac["id"]})
    mine = client.get("/v1/ambulances/requests/mine", headers=patient).json()
    assert mine[0]["status"] == "assigned" and mine[0]["plate"] == VEHICLES[0]["plate"]
    assert client.post(f"/v1/ambulances/requests/{booking['id']}/cancel", headers=patient).status_code == 200
    assert _service(client, "amb-dhaka-medicare-ac")["available"] == 1
    vehicle = db.get_db().ambulance_vehicles.find_one({"_id": ac["id"]})
    assert vehicle["status"] == "available" and vehicle["currentRequestId"] is None


def test_hospital_without_vehicles_keeps_simple_counts(client):
    before = _service(client, "amb-city-care")["available"]
    booking = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-city-care"}).json()["request"]
    assert _service(client, "amb-city-care")["available"] == before - 1
    client.post(f"/v1/ambulances/requests/{booking['id']}/cancel")
    assert _service(client, "amb-city-care")["available"] == before
    assert not ambulances.managed(db.get_db(), "city-care")


# ------------------------------------- front desk dispatch -------------------------------------

A = "/v1/ambulances"


def _book(client, aid="amb-dhaka-medicare-ac"):
    return client.post(f"{A}/requests", json={"ambulanceId": aid, "patientName": "Ezaz"}).json()["request"]


def test_receptionist_dispatches_and_cancels(client, admin):
    ac, basic, _ = _add_fleet(client, admin)
    desk = _login(client, DESK)
    booking = _book(client)
    free = client.get(f"{A}/vehicles/free", headers=desk).json()
    assert free["managed"] is True and {v["id"] for v in free["vehicles"]} >= {ac["id"], basic["id"]}

    url = f"{A}/requests/{booking['id']}"
    r = client.post(f"{url}/dispatch", headers=desk, json={})
    assert r.status_code == 400 and _code(r) == "vehicle_required"
    r = client.post(f"{url}/dispatch", headers=desk, json={"vehicleId": basic["id"]})
    assert r.status_code == 409 and _code(r) == "vehicle_type_mismatch"
    r = client.post(f"{url}/dispatch", headers=desk, json={"vehicleId": ac["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "assigned" and r.json()["plate"] == ac["plate"]
    assert ac["id"] not in {v["id"] for v in client.get(f"{A}/vehicles/free", headers=desk).json()["vehicles"]}
    r = client.post(f"{url}/dispatch", headers=desk, json={"vehicleId": ac["id"]})
    assert r.status_code == 409 and _code(r) == "request_not_waiting"

    r = client.post(f"{url}/hospital-cancel", headers=desk)
    assert r.status_code == 200 and r.json()["status"] == "cancelled"
    assert ac["id"] in {v["id"] for v in client.get(f"{A}/vehicles/free", headers=desk).json()["vehicles"]}
    assert _service(client, "amb-dhaka-medicare-ac")["available"] == 1
    r = client.post(f"{url}/hospital-cancel", headers=desk)
    assert r.status_code == 409 and _code(r) == "request_not_active"
    for tool in ("assign_ambulance", "cancel_ambulance_request"):
        assert _audit(tool, role="receptionist"), tool


def test_dispatch_without_a_vehicle_list(client):
    """A hospital that keeps no vehicle list: dispatch needs no vehicle, and cancelling gives the count back."""
    desk = _staff(client, "receptionist", "01999000702", "City Desk", hospitalId="city-care")
    before = _service(client, "amb-city-care")["available"]
    booking = _book(client, "amb-city-care")
    assert client.get(f"{A}/vehicles/free", headers=desk).json() == {"managed": False, "vehicles": []}
    r = client.post(f"{A}/requests/{booking['id']}/dispatch", headers=desk, json={})
    assert r.status_code == 200 and r.json()["status"] == "assigned"
    assert _service(client, "amb-city-care")["available"] == before - 1
    assert client.post(f"{A}/requests/{booking['id']}/hospital-cancel", headers=desk).status_code == 200
    assert _service(client, "amb-city-care")["available"] == before


def test_patient_can_see_that_the_hospital_cancelled(client, admin):
    _add_fleet(client, admin)
    desk, patient = _login(client, DESK), _login(client, PATIENT)
    for headers in (patient, {}):  # booked signed in, and signed out
        booking = client.post(f"{A}/requests", headers=headers, json={"ambulanceId": "amb-dhaka-medicare-ac"}).json()["request"]
        url = f"{A}/requests/{booking['id']}"
        assert client.get(f"{url}/status", headers=headers).json()["status"] == "booked"
        assert client.post(f"{url}/hospital-cancel", headers=desk).status_code == 200
        seen = client.get(f"{url}/status", headers=headers).json()
        assert seen["status"] == "cancelled" and seen["cancelledBy"] == "hospital"
        assert not {"userId", "assignedBy", "closedBy"} & seen.keys()
    # Cancelled by the patient: no "hospital" mark. Someone else's booking: 404.
    mine = client.post(f"{A}/requests", headers=patient, json={"ambulanceId": "amb-dhaka-medicare-ac"}).json()["request"]
    client.post(f"{A}/requests/{mine['id']}/cancel", headers=patient)
    assert "cancelledBy" not in client.get(f"{A}/requests/{mine['id']}/status", headers=patient).json()
    r = client.get(f"{A}/requests/{mine['id']}/status")
    assert r.status_code == 404 and _code(r) == "booking_not_found"


def test_dispatch_is_for_the_own_hospitals_desk_only(client, admin):
    ac, _, _ = _add_fleet(client, admin)
    booking = _book(client)
    url = f"{A}/requests/{booking['id']}"
    other = _staff(client, "receptionist", "01999000702", "City Desk", hospitalId="city-care")
    assert client.post(f"{url}/dispatch", headers=other, json={"vehicleId": ac["id"]}).status_code == 404
    assert client.post(f"{url}/hospital-cancel", headers=other).status_code == 404
    for who in (PATIENT, DOCTOR, SUPER):
        headers = _login(client, who)
        assert client.get(f"{A}/vehicles/free", headers=headers).status_code == 403
        assert client.post(f"{url}/dispatch", headers=headers, json={"vehicleId": ac["id"]}).status_code == 403
        assert client.post(f"{url}/hospital-cancel", headers=headers).status_code == 403
    assert client.post(f"{url}/hospital-cancel").status_code == 401
    assert db.get_db().ambulance_requests.find_one({"_id": booking["id"]})["status"] == "booked"


# ------------------------------------- hospital scoping -------------------------------------

def test_admin_of_hospital_a_cannot_touch_hospital_b(client, admin, city_admin):
    ac, _, _ = _add_fleet(client, admin)
    booking = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhaka-medicare-ac"}).json()["request"]
    hold = client.post("/v1/beds/requests", json={"hospitalId": "dhaka-medicare", "bedType": "general"}).json()["request"]

    # Lists only show the own hospital.
    city_doctors = {d["id"] for d in client.get(f"{M}/doctors", headers=city_admin).json()}
    assert city_doctors and "doctor-farhana" not in city_doctors
    assert client.get(f"{M}/staff", headers=city_admin).json() == []
    assert client.get(f"{M}/ambulances", headers=city_admin).json() == {"vehicles": [], "requests": []}
    assert client.get(f"{M}/beds", headers=city_admin).json()["holds"] == []

    attempts = [
        ("patch", f"{M}/doctors/doctor-farhana", {"fee": 1}),
        ("post", f"{M}/doctors/doctor-farhana/active", {"active": False}),
        ("post", f"{M}/doctors/doctor-tanvir/login", {"phone": "01999000804"}),
        ("patch", f"{M}/staff/{DESK}", {"designation": "x"}),
        ("post", f"{M}/staff/{DESK}/active", {"active": False}),
        ("post", f"{M}/accounts/{DESK}/temp-password", None),
        ("post", f"{M}/accounts/{DOCTOR}/temp-password", None),
        ("post", f"{M}/beds/holds/{hold['id']}/release", None),
        ("patch", f"{M}/ambulances/{ac['id']}", {"status": "off"}),
        ("post", f"{M}/ambulances/requests/{booking['id']}/accept", {"vehicleId": ac["id"]}),
        ("post", f"{M}/ambulances/requests/{booking['id']}/done", None),
        ("post", f"{M}/ambulances/requests/{booking['id']}/cancel", None),
    ]
    for method, url, body in attempts:
        r = getattr(client, method)(url, headers=city_admin, **({"json": body} if body is not None else {}))
        assert r.status_code == 404, (url, r.status_code, r.text)

    # Nothing at hospital A changed.
    d = db.get_db()
    assert d.doctors.find_one({"_id": "doctor-farhana"})["fee"] == 800
    assert d.doctors.find_one({"_id": "doctor-farhana"}).get("active", True) is True
    assert "userId" not in d.doctors.find_one({"_id": "doctor-tanvir"})
    assert d.users.find_one({"_id": DESK}).get("active", True) is True
    assert d.bed_requests.find_one({"_id": hold["id"]})["status"] == "held"
    assert d.ambulance_vehicles.find_one({"_id": ac["id"]})["status"] == "available"
    assert d.ambulance_requests.find_one({"_id": booking["id"]})["status"] == "booked"
    # A new doctor / vehicle always lands at the admin's own hospital, whatever the body says.
    r = client.post(f"{M}/ambulances", headers=city_admin, json={**VEHICLES[0], "plate": "Dhaka Metro-Ga 11-1111",
                                                                 "hospitalId": "dhaka-medicare"})
    assert r.status_code == 422
    r = client.post(f"{M}/ambulances", headers=city_admin, json={**VEHICLES[0], "plate": "Dhaka Metro-Ga 11-1111"})
    assert d.ambulance_vehicles.find_one({"_id": r.json()["id"]})["hospitalId"] == "city-care"


ROUTES = [
    ("get", f"{M}/doctors", None), ("post", f"{M}/doctors", NEW_DOCTOR),
    ("patch", f"{M}/doctors/doctor-farhana", {"fee": 1}), ("post", f"{M}/doctors/doctor-farhana/active", {"active": False}),
    ("post", f"{M}/doctors/doctor-tanvir/login", {"phone": "01999000805"}),
    ("get", f"{M}/staff", None), ("post", f"{M}/staff", {"name": "Some One", "phone": "01999000812"}),
    ("patch", f"{M}/staff/{DESK}", {"designation": "x"}), ("post", f"{M}/staff/{DESK}/active", {"active": False}),
    ("post", f"{M}/accounts/{DESK}/temp-password", None),
    ("get", f"{M}/beds", None), ("post", f"{M}/beds/holds/anything/release", None),
    ("get", f"{M}/ambulances", None), ("post", f"{M}/ambulances", VEHICLES[0]),
    ("patch", f"{M}/ambulances/veh-x", {"status": "off"}),
    ("post", f"{M}/ambulances/requests/x/accept", {"vehicleId": "veh-x"}),
    ("post", f"{M}/ambulances/requests/x/done", None), ("post", f"{M}/ambulances/requests/x/cancel", None),
]


@pytest.mark.parametrize("who", [PATIENT, DESK, DOCTOR, SUPER])
def test_other_roles_cannot_call_admin_routes(client, who):
    headers = _login(client, who)
    for method, url, body in ROUTES:
        r = getattr(client, method)(url, headers=headers, **({"json": body} if body is not None else {}))
        assert r.status_code == 403, (who, url, r.status_code, r.text)
        assert _code(r) == "forbidden"
    assert db.get_db().users.find_one({"_id": NEW_DOCTOR["phone"]}) is None
    assert db.get_db().users.find_one({"_id": DESK}).get("active", True) is True


def test_signed_out_and_pending_or_unchanged_password_admins_are_refused(client):
    for method, url, body in ROUTES[:3]:
        r = getattr(client, method)(url, **({"json": body} if body is not None else {}))
        assert r.status_code == 401
    # An admin whose own login still has its temporary password must change it first.
    db.get_db().users.update_one({"_id": ADMIN}, {"$set": {"profile.mustChangePassword": True}})
    r = client.get(f"{M}/doctors", headers=_login(client, ADMIN))
    assert r.status_code == 403 and _code(r) == "password_change_required"
    db.get_db().users.update_one({"_id": ADMIN}, {"$set": {"profile.mustChangePassword": False,
                                                           "profile.approval": "pending"}})
    r = client.get(f"{M}/doctors", headers=_login(client, ADMIN))
    assert r.status_code == 403 and _code(r) == "account_pending"


# ------------------------------------------ the agent ------------------------------------------

def test_admin_has_the_manage_tools_and_others_do_not():
    names = {r: {t.name for t in agent_tools.tools_for(r)} for r in agent_tools.ROLES}
    manage_tools = {"manage_doctors", "add_doctor", "update_doctor", "set_doctor_active", "manage_staff",
                    "add_receptionist", "set_staff_active", "bed_holds", "release_bed_hold", "ambulance_fleet",
                    "add_ambulance", "update_ambulance", "assign_ambulance", "close_ambulance_request"}
    assert manage_tools <= names["hospitalAdmin"]
    for role in ("patient", "receptionist", "doctor", "superAdmin"):
        assert not manage_tools & names[role], role


def test_agent_add_doctor_needs_confirm_and_never_sees_the_password(client, admin, monkeypatch):
    args = {k: v for k, v in NEW_DOCTOR.items() if k != "bmdc"}
    add_call = {"role": "model", "parts": [{"functionCall": {"name": "add_doctor", "args": args}}]}
    script = Script(add_call, lambda c: say("কার্ডে নিশ্চিত করুন।"))
    monkeypatch.setattr(agent, "call_model", script)
    r = send(client, admin, "Dr. Rina Akter ke add koro")
    assert r.status_code == 200, r.text
    action = r.json()["actions"][0]
    assert action["tool"] == "add_doctor" and "Rina Akter" in action["summary"]["en"]
    assert db.get_db().users.find_one({"_id": NEW_DOCTOR["phone"]}) is None  # nothing happens before the confirm

    r = client.post(f"/v1/agent/confirm/{action['id']}", headers=admin)
    assert r.status_code == 200, r.text
    assert "tempPassword" not in json.dumps(r.json())
    user = db.get_db().users.find_one({"_id": NEW_DOCTOR["phone"]})
    assert user["profile"]["mustChangePassword"] is True and user["profile"]["hospitalId"] == "dhaka-medicare"
    assert _audit("add_doctor", status="ok", source="agent")
    assert "tempPassword" not in _all_text()
    # The admin gets a password from the Manage screen.
    temp = client.post(f"{M}/accounts/{NEW_DOCTOR['phone']}/temp-password", headers=admin).json()["tempPassword"]
    assert client.post("/v1/auth/login", json={"identifier": NEW_DOCTOR["phone"], "password": temp}).status_code == 200


def test_agent_assigns_the_first_free_vehicle_of_the_requested_type(client, admin, monkeypatch):
    ac, _, _ = _add_fleet(client, admin)
    booking = client.post("/v1/ambulances/requests", json={"ambulanceId": "amb-dhaka-medicare-ac"}).json()["request"]
    monkeypatch.setattr(agent, "call_model", Script(call("assign_ambulance", reference=booking["reference"]), say("ok")))
    action = send(client, admin, "ambulance pathao").json()["actions"][0]
    assert VEHICLES[0]["plate"] in action["summary"]["en"]
    assert client.post(f"/v1/agent/confirm/{action['id']}", headers=admin).status_code == 200
    assert db.get_db().ambulance_requests.find_one({"_id": booking["id"]})["vehicleId"] == ac["id"]
    assert _audit("assign_ambulance", status="ok", source="agent")
