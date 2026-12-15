"""Checklist items T05, T07, T10-T13, checked against the API (mongomock; Gemini is replaced by a stub, so these
tests check what the server does around the AI: rules, departments, risk display, no invented text).
"""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, triage
from app.departments import detect
from app.redflags import classify
from app.seed import seed
from app.small_talk import describes_nothing

from test_real_data import _book, _login, _register

FARHANA = "doctor-farhana"
CHAT = "/v1/ai/agents/symptom-triage/messages"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _ai(monkeypatch, reply="Tell me more, what is bothering you?", **fields):
    """Stub Gemini: returns this reply; records what it was asked."""
    calls: list[dict] = []

    def fake(history, language, extra_prompt=""):
        calls.append({"history": history, "language": language})
        return triage.SymptomAgentReply(reply=reply, **{"riskLevel": "low", "requiresUrgentCare": False, **fields})

    monkeypatch.setattr(triage, "ask_gemini", fake)
    return calls


def _chat(client, message, cid, language="en", headers=None):
    r = client.post(CHAT, headers=headers or {}, json={"conversationId": cid, "message": message, "language": language})
    assert r.status_code == 200, r.text
    return r.json()


# ---------------------------------------------------------------- T05 ----------------------------------------------

def test_t05_staff_sign_up_stays_pending_on_the_server(client):
    # Even if the app sent "approved", the server decides: a self-registered doctor is pending.
    doctor = _register(client, "doctor", "01999000201", "Dr. Pending", bmdc="A-9", departmentId="medicine",
                       hospitalId="dhaka-medicare", approval="approved")
    assert client.get("/v1/users/me", headers=doctor).json()["approval"] == "pending"
    # Logging in again does not change it.
    again = _login(client, "01999000201", "secret1")
    assert client.get("/v1/users/me", headers=again).json()["approval"] == "pending"
    # No staff data: no workplace, no queue, no prescriptions, not bookable.
    assert client.get("/v1/users/me/workplace", headers=doctor).status_code == 403
    assert client.get(f"/v1/queue/{FARHANA}", headers=doctor).status_code == 403
    patient = _register(client, "patient", "01999000202", "Karim Ali")
    r, _ = _book(client, patient, FARHANA)
    rx = client.post("/v1/prescriptions", headers=doctor,
                     json={"appointmentId": r.json()["appointmentId"], "medicineIds": ["ors"]})
    assert rx.status_code == 403
    assert not any(d["name"]["en"] == "Dr. Pending" for d in client.get("/v1/doctors").json())
    # A receptionist and a pharmacist are pending too; their routes are closed.
    desk = _register(client, "receptionist", "01999000203", "Desk Pending", hospitalId="dhaka-medicare",
                     organization="Dhaka Medicare Hospital, Dhanmondi")
    assert client.get("/v1/users/me", headers=desk).json()["approval"] == "pending"
    assert client.post(f"/v1/queue/{FARHANA}/call-next", headers=desk).status_code == 403
    pharmacist = _register(client, "pharmacist", "01999000204", "Pharm Pending", organization="Rahman Pharmacy, Dhanmondi")
    assert client.get("/v1/pharmacy/orders", headers=pharmacist).status_code == 403


# ---------------------------------------------------------------- T07 ----------------------------------------------

def test_t07_new_patient_starts_empty(client):
    # The demo patient has data, so an empty result is not just an empty database.
    rahim = _login(client, "01711000001")
    _book(client, rahim, FARHANA)
    assert client.get("/v1/appointments/mine", headers=rahim).json() != []
    assert client.get("/v1/records/mine", headers=rahim).json()["reports"] != []

    new = _register(client, "patient", "01999000210", "Brand New")
    # Home and Serials: no bookings, no queue notices.
    assert client.get("/v1/appointments/mine", headers=new).json() == []
    assert client.get("/v1/notifications/mine", headers=new).json() == []
    # Records: no prescriptions, orders, check-ins or lab reports.
    assert client.get("/v1/records/mine", headers=new).json() == {
        "prescriptions": [], "orders": [], "checkins": [], "reports": []}
    # The doctor's queue shows the new patient nobody else's row.
    assert client.get(f"/v1/queue/{FARHANA}", headers=new).json()["items"] == []
    # No saved AI chats.
    assert client.get("/v1/ai/agents/symptom-triage/conversations", headers=new).json() == []


# ------------------------------------------------------------ T10 / T11 --------------------------------------------

@pytest.mark.parametrize("message,language", [
    ("hello", "en"), ("Hello! What can you do?", "en"), ("হ্যালো", "bn"), ("assalamu alaikum", "bn"),
])
def test_t10_greeting_has_no_risk_and_no_symptoms(client, monkeypatch, message, language):
    calls = _ai(monkeypatch, reply="Hi! What is bothering you today?")
    assert classify(message) == (None, []) and detect(message)["department"] is None
    out = _chat(client, message, f"t10-{language}-{len(message)}", language)
    assert out["assessed"] is False and out["requiresUrgentCare"] is False
    assert "suggestedSpecialty" not in out and "department" not in out and "emergencyNumber" not in out
    # The reply is the AI's text only; nothing about symptoms is added by the server.
    assert out["reply"] == "Hi! What is bothering you today?"
    # The model only saw what the user wrote.
    assert [p["parts"][0]["text"] for p in calls[0]["history"] if p["role"] == "user"] == [message]


def test_t10_greeting_even_if_the_model_suggests_a_specialty(client, monkeypatch):
    _ai(monkeypatch, reply="Hello! How can I help?", suggestedSpecialty="Medicine")
    out = _chat(client, "hi", "t10-spec")
    assert out["assessed"] is False and "suggestedSpecialty" not in out


@pytest.mark.parametrize("message,language", [
    ("I'm pregnant", "en"), ("I am 5 months pregnant", "en"), ("আমি গর্ভবতী", "bn"), ("ami 3 maser pregnant", "bn"),
])
def test_t11_pregnant_only_has_no_risk_and_no_symptoms(client, monkeypatch, message, language):
    _ai(monkeypatch, reply="Congratulations! Is anything bothering you, or do you have a question?")
    assert classify(message) == (None, [])
    out = _chat(client, message, f"t11-{language}-{len(message)}", language)
    assert out["assessed"] is False and out["requiresUrgentCare"] is False and "emergencyNumber" not in out
    # Gynaecology stays, so the app can still offer to book a check-up.
    assert out["department"] == "gynaecology"
    assert out["reply"] == "Congratulations! Is anything bothering you, or do you have a question?"


def test_t11_saved_chat_has_no_risk_for_unassessed_turns(client, monkeypatch):
    _ai(monkeypatch, reply="What is bothering you?")
    patient = _register(client, "patient", "01999000220", "Mina")
    _chat(client, "I'm pregnant", "t11-saved", headers=patient)
    saved = client.get("/v1/ai/agents/symptom-triage/conversations/t11-saved", headers=patient).json()
    assert "risk" not in saved["messages"][1]


def test_t10_t11_a_real_symptom_is_assessed(client, monkeypatch):
    _ai(monkeypatch, reply="How high is the fever?", riskLevel="moderate")
    out = _chat(client, "I'm pregnant and have a headache", "t11-symptom")
    assert out.get("assessed", True) is True and out["riskLevel"] == "moderate"
    # A greeting first, then a symptom: the second turn is assessed.
    _ai(monkeypatch, reply="Since when?", riskLevel="low")
    _chat(client, "hello", "t10-then")
    out = _chat(client, "I have fever since 2 days", "t10-then")
    assert out.get("assessed", True) is True and out["riskLevel"] == "low"


def test_t10_t11_red_flags_are_never_hidden(client, monkeypatch):
    _ai(monkeypatch)
    out = _chat(client, "I'm pregnant and bleeding", "t11-red")
    assert out["riskLevel"] == "emergency" and out["emergencyNumber"] == "999" and "assessed" not in out


def test_t10_t11_the_model_says_nothing_was_described(client, monkeypatch):
    """Small talk the server rule does not know ("can you help me?"): the model's symptomsDescribed=false."""
    _ai(monkeypatch, reply="Of course. What is bothering you?", symptomsDescribed=False)
    out = _chat(client, "can you help me?", "t10-model")
    assert out["assessed"] is False
    # But the model can never hide an urgent rating.
    _ai(monkeypatch, reply="Please see a doctor today.", symptomsDescribed=False, riskLevel="high", requiresUrgentCare=True)
    out = _chat(client, "can you help me?", "t10-model-2")
    assert out.get("assessed", True) is True and out["riskLevel"] == "high"


def test_t10_t11_prompt_forbids_invented_symptoms():
    assert "do not assume any symptom" in triage.SYSTEM_PROMPT
    assert "never mention a symptom they did not write" in triage.SYSTEM_PROMPT
    assert describes_nothing("hello") and describes_nothing("I'm pregnant")
    assert not describes_nothing("I'm pregnant and have a headache") and not describes_nothing("hello I have fever")


# ------------------------------------------------------------ T12 / T13 --------------------------------------------

@pytest.mark.parametrize("message,language", [
    ("I have a rash on my arm", "en"), ("itchy skin rash", "en"), ("গায়ে চুলকানি আর ফুসকুড়ি", "bn"),
    ("shorir e rash uthse", "bn"),
])
def test_t12_rash_goes_to_dermatology_with_book_button(client, monkeypatch, message, language):
    _ai(monkeypatch, reply="Does it itch? Since when?", riskLevel="low")
    out = _chat(client, message, f"t12-{len(message)}", language)
    assert out["department"] == "dermatology"
    # The app shows "Book a doctor" when there is a department and the case is not urgent.
    assert out["requiresUrgentCare"] is False and out.get("assessed", True) is True


@pytest.mark.parametrize("message,language", [
    ("my 5 year old son has fever", "en"), ("baby has cough", "en"), ("আমার ৩ বছরের বাচ্চার জ্বর", "bn"),
    ("amar 2 bochorer bachar kashi", "bn"),
])
def test_t13_child_goes_to_paediatrics_with_book_button(client, monkeypatch, message, language):
    _ai(monkeypatch, reply="How high is the fever? Is the child drinking?", riskLevel="moderate")
    out = _chat(client, message, f"t13-{len(message)}", language)
    assert out["department"] == "paediatrics"
    assert out["requiresUrgentCare"] is False and out.get("assessed", True) is True
    # Paediatrics has doctors to book.
    assert any(d["departmentId"] == "paediatrics" for d in client.get("/v1/doctors").json())
