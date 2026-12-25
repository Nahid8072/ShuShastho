"""scripts/seed_demo_users.py: the five demo logins are real, approved, linked accounts (mongomock).

Each account logs in (01711…, +880…, 880…), gets a token for its role and its home API returns data; a booking
by the demo patient reaches the demo front desk's and doctor's queue. The script is idempotent, --dry-run writes
nothing, and nothing secret is printed.
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main
from app.seed import seed
from scripts import seed_demo_users as script

from test_real_data import _book, _open_day

FARHANA = "doctor-farhana"
PHONES = ["01711000001", "01711000002", "01711000003", "01711000005", "01711000006"]
ROLES = dict(zip(PHONES, ["patient", "doctor", "receptionist", "hospitalAdmin", "superAdmin"]))


@pytest.fixture
def database(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    return db.get_db()


@pytest.fixture
def client(database):
    return TestClient(main.app)


def _run(database, **kw):
    script.apply(database, script.plan(database, **kw))


def _counts(database) -> dict:
    return {name: database[name].count_documents({}) for name in database.list_collection_names()}


def _login(client, identifier, password="demo123"):
    r = client.post("/v1/auth/login", json={"identifier": identifier, "password": password})
    assert r.status_code == 200, (identifier, r.text)
    return r.json()


def _headers(client, phone):
    return {"Authorization": f"Bearer {_login(client, phone)['token']}"}


# The earlier demo cast still in the live database: phone -> (name, email, gender).
OLD_CAST = {
    "01711000001": ("Rahim Uddin", "rahim@example.com", "male"),
    "01711000002": ("Dr. Farhana Ahmed", "farhana@example.com", "female"),
    "01711000003": ("Nasrin Akter", "", "female"),
    "01711000005": ("Tanvir Rahman", "", "male"),
    "01711000006": ("Sabrina Chowdhury", "sabrina@example.com", "female"),
}


def _live_like(database):
    """The live database as found on 2026-12-16: accounts from an older seed with the earlier demo cast (no
    approval field, front desk and admin linked by name only), the doctor record
    still named Dr. Farhana Ahmed, and the patient's password changed."""
    seed()
    accounts.ensure_indexes()  # the live database has the email index (server start-up made it)
    database.doctors.update_one({"_id": FARHANA}, {"$set": {
        "name": {"en": "Dr. Farhana Ahmed", "bn": "ডা. ফারহানা আহমেদ"}, "initials": {"en": "FA", "bn": "ফা"}}})
    for demo in accounts.DEMO_USERS:
        name, email, gender = OLD_CAST[demo["phone"]]
        profile = dict(demo)
        profile.update(name=name, email=email, gender=gender)
        if demo["role"] in ("receptionist", "hospitalAdmin"):
            profile["hospitalId"] = ""
        database.users.insert_one({
            "_id": demo["phone"], "emailLower": email or None, "role": demo["role"],
            "profile": profile,
            "passwordHash": accounts.hash_password("changed-by-someone" if demo["role"] == "patient" else "demo123")})


def test_empty_database_gets_all_five_linked_accounts(database, client):
    _run(database)
    # The linked records were created from the fictional catalog.
    assert database.hospitals.find_one({"_id": "dhaka-medicare"})
    doctor = database.doctors.find_one({"_id": FARHANA})
    assert doctor["userId"] == "01711000002" and doctor["chambers"] and doctor["slotTimes"]
    for phone in PHONES:
        for identifier in (phone, "+88" + phone, "88" + phone):
            body = _login(client, identifier)
            assert body["profile"]["role"] == ROLES[phone]
            assert body["profile"]["approval"] == "approved"
    # The doctor is bookable: a free visiting time on an open day, from the database.
    day, time = _open_day(client, FARHANA)
    assert day and time


def test_each_account_home_returns_data(database, client):
    seed()  # what the server seeds on start-up (catalog, waiting room, demo reports)
    _run(database)
    patient = _headers(client, "01711000001")
    assert client.get("/v1/users/me", headers=patient).json()["role"] == "patient"
    assert client.get("/v1/records/mine", headers=patient).json()["reports"] != []

    for phone in ("01711000002", "01711000003", "01711000005"):
        staff = _headers(client, phone)
        workplace = client.get("/v1/users/me/workplace", headers=staff).json()
        assert workplace["role"] == ROLES[phone] and FARHANA in workplace["doctorIds"]
        assert workplace["hospitalId"] == "dhaka-medicare"
        assert client.get(f"/v1/queue/{FARHANA}", headers=staff).json()["items"] != []
    assert client.get("/v1/users/me/workplace", headers=_headers(client, "01711000002")).json()["doctorIds"] == [FARHANA]

    overview = client.get("/v1/admin/overview", headers=_headers(client, "01711000006")).json()
    assert overview["totals"]["hospitals"] >= 3 and overview["totals"]["doctors"] >= 1
    assert client.get("/v1/admin/staff/pending", headers=_headers(client, "01711000005")).status_code == 200


def test_patient_booking_reaches_the_demo_front_desk_and_doctor(database, client):
    seed()
    _run(database)
    patient = _headers(client, "01711000001")
    r, day = _book(client, patient, FARHANA)
    assert r.status_code == 201, r.text
    appointment_id = r.json()["appointmentId"]
    for phone in ("01711000003", "01711000002"):
        items = client.get(f"/v1/queue/{FARHANA}", params={"date": day}, headers=_headers(client, phone)).json()["items"]
        row = next(i for i in items if i["appointmentId"] == appointment_id)
        assert row["patientName"]["en"] == "Ezaz"


def test_fixes_the_live_database_state(database, client):
    _live_like(database)
    assert client.post("/v1/auth/login", json={"identifier": "01711000001", "password": "demo123"}).status_code == 401
    actions = script.plan(database)
    by_phone = {a["id"]: a for a in actions if a["collection"] == "users"}
    assert by_phone["01711000001"]["password"] is True
    assert by_phone["01711000003"]["set"]["profile.hospitalId"] == "dhaka-medicare"
    assert all(a["set"].get("profile.approval") == "approved" for a in by_phone.values())

    script.apply(database, actions)
    _login(client, "01711000001")
    assert script.plan(database) == []


def test_renames_the_earlier_demo_cast(database, client):
    _live_like(database)
    _run(database)
    names = {u["_id"]: u["profile"]["name"] for u in database.users.find({"_id": {"$in": PHONES}})}
    assert names == dict(zip(PHONES, ["Ezaz", "Dr. Karim", "Mokhles", "Habibur Rahman", "Nusrat Jahan"]))
    karim = database.users.find_one({"_id": "01711000002"})
    assert karim["profile"]["gender"] == "male" and karim["emailLower"] == "karim@example.com"
    # Login by the new email works; the retired one is gone.
    assert _login(client, "ezaz@example.com")["profile"]["role"] == "patient"
    assert client.post("/v1/auth/login", json={"identifier": "rahim@example.com", "password": "demo123"}).status_code == 401
    # The doctor card patients see is Dr. Karim.
    doctor = database.doctors.find_one({"_id": FARHANA})
    assert doctor["name"] == {"en": "Dr. Karim", "bn": "ডা. করিম"} and doctor["initials"]["en"] == "K"
    listed = client.get("/v1/doctors").json()
    assert any(d["name"]["en"] == "Dr. Karim" for d in listed)


def test_a_personal_email_is_not_replaced(database):
    _live_like(database)
    database.users.update_one({"_id": "01711000001"}, {"$set": {"profile.email": "own@mail.test",
                                                                "emailLower": "own@mail.test"}})
    _run(database)
    assert database.users.find_one({"_id": "01711000001"})["emailLower"] == "own@mail.test"


def test_keep_passwords_leaves_a_changed_password(database, client):
    _live_like(database)
    _run(database, keep_passwords=True)
    assert client.post("/v1/auth/login", json={"identifier": "01711000001", "password": "demo123"}).status_code == 401
    _login(client, "01711000001", "changed-by-someone")


def test_idempotent(database):
    seed()
    _run(database)
    before = _counts(database)
    hashes = {u["_id"]: u["passwordHash"] for u in database.users.find()}
    assert script.plan(database) == []
    _run(database)
    assert _counts(database) == before and database.users.count_documents({}) == 5
    # Nothing rewritten: not even the password hashes (fresh salt) of accounts already correct.
    assert {u["_id"]: u["passwordHash"] for u in database.users.find()} == hashes


def test_other_profile_edits_are_kept(database):
    seed()
    _run(database)
    database.users.update_one({"_id": "01711000001"}, {"$set": {"profile.bloodGroup": "O+", "profile.area": "Mirpur"}})
    _run(database)
    profile = database.users.find_one({"_id": "01711000001"})["profile"]
    assert profile["bloodGroup"] == "O+" and profile["area"] == "Mirpur"


def test_dry_run_writes_nothing_and_prints_no_secrets(database, capsys):
    _live_like(database)
    before = _counts(database)
    hashes = {u["_id"]: u["passwordHash"] for u in database.users.find()}
    assert script.main(["--dry-run"]) == 0
    out = capsys.readouterr().out
    assert _counts(database) == before
    assert {u["_id"]: u["passwordHash"] for u in database.users.find()} == hashes
    assert "DRY RUN" in out and "01711000001" in out and "reset to the demo password" in out
    for secret in ("demo123", "scrypt", *hashes.values()):
        assert secret not in out


def test_main_applies_and_verifies(database, capsys):
    assert script.main([]) == 0
    assert "Verified." in capsys.readouterr().out
    assert script.main([]) == 0
    assert "Nothing to do" in capsys.readouterr().out


def test_pharmacist_accounts_are_removed_once(database):
    """The pharmacist role was removed: start-up deletes old pharmacist accounts and their sessions, once."""
    database.users.insert_one({"_id": "01711000004", "role": "pharmacist", "profile": {"role": "pharmacist"}})
    database.sessions.insert_one({"_id": "tok-pharm", "userId": "01711000004"})
    database.users.insert_one({"_id": "01711000001", "role": "patient", "profile": {"role": "patient"}})
    seed()
    assert database.users.find_one({"_id": "01711000004"}) is None
    assert database.sessions.find_one({"_id": "tok-pharm"}) is None
    assert database.users.find_one({"_id": "01711000001"})
    assert database.migrations.find_one({"_id": "no-pharmacist-2026-12"})
