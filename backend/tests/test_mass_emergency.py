"""Mass emergency: one report reaches several hospitals' front desks; each answers for itself only."""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, ratelimit
from app.seed import seed

from test_real_data import _login, _register

DESK, DOCTOR, ADMIN, PATIENT = "01711000003", "01711000002", "01711000005", "01711000001"
URL = "/v1/emergency/mass"
BODY = {"type": "fire", "victims": "10to50", "place": " Road 7, Dhanmondi ", "lat": 23.7461, "lng": 90.3742,
        "hospitalIds": ["dhaka-medicare", "niramoy"]}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _send(client, headers, **changes):
    return client.post(URL, json={**BODY, **changes}, headers=headers)


def test_report_reaches_the_desk_and_the_answer_reaches_the_reporter(client):
    me, desk = _login(client, PATIENT), _login(client, DESK)
    r = _send(client, me)
    assert r.status_code == 201, r.text
    sent = r.json()
    assert sent["place"] == "Road 7, Dhanmondi" and sent["phone"] == PATIENT and "userId" not in sent
    assert [(h["hospitalId"], h["reply"]) for h in sent["hospitals"]] == [("dhaka-medicare", None), ("niramoy", None)]

    seen = client.get(URL, headers=desk).json()
    assert [i["id"] for i in seen] == [sent["id"]] and seen[0]["reply"] is None and seen[0]["hospitalCount"] == 2
    assert "hospitals" not in seen[0] and "userId" not in seen[0]

    r = client.post(f"{URL}/{sent['id']}/reply", json={"beds": 8, "ambulances": 2}, headers=desk)
    assert r.status_code == 200 and r.json()["reply"]["beds"] == 8
    first, second = client.get(f"{URL}/{sent['id']}", headers=me).json()["hospitals"]
    assert (first["reply"]["beds"], first["reply"]["ambulances"]) == (8, 2) and second["reply"] is None


def test_an_answer_is_stored_under_the_hospital_that_sent_it(client):
    """The answering desk is not the first hospital in the report."""
    me, desk = _login(client, PATIENT), _login(client, DESK)
    iid = _send(client, me, hospitalIds=["birdem", "city-care", "dhaka-medicare", "niramoy"]).json()["id"]
    r = client.post(f"{URL}/{iid}/reply", json={"beds": 12, "ambulances": 3}, headers=desk)
    assert r.json()["reply"]["beds"] == 12
    replies = {h["hospitalId"]: h["reply"] and h["reply"]["beds"]
               for h in client.get(f"{URL}/{iid}", headers=me).json()["hospitals"]}
    assert replies == {"birdem": None, "city-care": None, "dhaka-medicare": 12, "niramoy": None}


def test_sign_in_and_roles(client):
    assert client.post(URL, json=BODY).status_code == 401
    me = _login(client, PATIENT)
    iid = _send(client, me).json()["id"]
    for phone in (PATIENT, DOCTOR, ADMIN):
        assert client.get(URL, headers=_login(client, phone)).status_code == 403
        r = client.post(f"{URL}/{iid}/reply", json={"beds": 1, "ambulances": 0}, headers=_login(client, phone))
        assert r.status_code == 403
    other = _register(client, "patient", "01999000601", "Other Person")
    assert client.get(f"{URL}/{iid}", headers=other).status_code == 404
    assert client.post(f"{URL}/{iid}/cancel", headers=other).status_code == 404


def test_a_hospital_that_was_not_alerted_sees_and_answers_nothing(client):
    desk = _login(client, DESK)
    iid = _send(client, _login(client, PATIENT), hospitalIds=["niramoy"]).json()["id"]
    assert client.get(URL, headers=desk).json() == []
    assert client.post(f"{URL}/{iid}/reply", json={"beds": 1, "ambulances": 0}, headers=desk).status_code == 404


def test_reporting_again_updates_the_same_report_and_keeps_answers(client):
    me, desk = _login(client, PATIENT), _login(client, DESK)
    first = _send(client, me).json()
    client.post(f"{URL}/{first['id']}/reply", json={"beds": 3, "ambulances": 1}, headers=desk)
    again = _send(client, me, victims="over50", hospitalIds=["dhaka-medicare", "city-care"]).json()
    assert again["id"] == first["id"] and again["victims"] == "over50"
    assert [h["hospitalId"] for h in again["hospitals"]] == ["dhaka-medicare", "niramoy", "city-care"]
    assert again["hospitals"][0]["reply"]["beds"] == 3
    assert len(client.get(URL, headers=desk).json()) == 1


def test_false_alarm(client):
    me, desk = _login(client, PATIENT), _login(client, DESK)
    iid = _send(client, me).json()["id"]
    assert client.post(f"{URL}/{iid}/cancel", headers=me).json()["status"] == "cancelled"
    assert client.get(URL, headers=desk).json()[0]["status"] == "cancelled"
    r = client.post(f"{URL}/{iid}/reply", json={"beds": 1, "ambulances": 0}, headers=desk)
    assert r.status_code == 409 and r.json()["error"]["code"] == "cancelled"
    assert _send(client, me).json()["id"] != iid  # a later real emergency is a new report


def test_new_reports_are_limited(client, monkeypatch):
    monkeypatch.setattr(ratelimit.time, "time", lambda: 1_800_000_100.0)  # stay inside one window
    me = _login(client, PATIENT)
    codes = []
    for _ in range(4):
        r = _send(client, me)
        codes.append(r.status_code)
        if r.status_code == 201:
            client.post(f"{URL}/{r.json()['id']}/cancel", headers=me)
    assert codes == [201, 201, 201, 429]


@pytest.mark.parametrize("changes, status", [
    ({"hospitalIds": []}, 422), ({"hospitalIds": ["nope"]}, 404), ({"type": "party"}, 422), ({"lat": 200}, 422),
])
def test_bad_reports(client, changes, status):
    assert _send(client, _login(client, PATIENT), **changes).status_code == status
