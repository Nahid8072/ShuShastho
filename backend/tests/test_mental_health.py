"""Mental-health mode (app/mental_health.py): detection, the safety question, the verified faith line."""
import json
from pathlib import Path

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, mental_health, triage
from app.departments import detect_department, is_mental_health
from app.redflags import classify
from app.seed import seed

LOW_MOOD = [
    "কয়েক সপ্তাহ ধরে মন খারাপ, কিছুই ভালো লাগে না",
    "আমি খুব হতাশ, নিজেকে মূল্যহীন মনে হয়",
    "amar mon kharap thake sob somoy, kichu valo lage na",
    "ami onek depressed",
    "I have been feeling so low for a month and lost interest in everything",
    "My mood swings are terrible, one week I am on top of the world and then I crash",
    "অনেক দুশ্চিন্তা হয়, রাতে অস্থির লাগে",
    "আমার মেজাজ দিনে কয়েকবার ওঠানামা করে, কেউ ছেড়ে চলে যাবে এই ভয় সবসময়। আমার কি বিপিডি?",
    "do I have BPD?",
    "amar mejaj khub kharap thake",
]
NOT_MENTAL = ["৩ দিন ধরে জ্বর", "amar matha betha", "I have a cough and a cold", "হাঁটুতে ব্যথা",
              "I have borderline blood pressure"]


@pytest.mark.parametrize("message", LOW_MOOD)
def test_low_mood_is_detected_and_goes_to_psychiatry(message):
    assert is_mental_health(message)
    assert detect_department(message) == "psychiatry"
    assert classify(message)[0] is None  # low mood alone is not an emergency


@pytest.mark.parametrize("message", NOT_MENTAL)
def test_physical_symptoms_are_not_mental_health(message):
    assert not is_mental_health(message)


@pytest.mark.parametrize("message", ["হ্যাঁ", "হ্যাঁ, মাঝে মাঝে", "মাঝে মাঝে মনে হয়", "ji", "ha, mone hoy",
                                     "yes", "Sometimes, yes", "ache"])
def test_yes_to_the_safety_question(message):
    assert mental_health.answers_yes(message)


@pytest.mark.parametrize("message", ["না", "না, এমন কিছু না", "মনে হয় না", "na", "nai", "no", "never",
                                     "kokhono na", "ghum hoy na", "আমার ঘুম হয় না"])
def test_no_or_other_answer_is_not_yes(message):
    assert not mental_health.answers_yes(message)


@pytest.mark.parametrize("message", ["আমি কানে কথা শুনি, কেউ নেই তবু", "I keep hearing voices telling me things",
                                     "kane kotha shuni"])
def test_hearing_voices_is_urgent(message):
    assert classify(message)[0] == "urgent"


def test_faith_list_is_complete():
    items = json.loads((Path(mental_health.__file__).with_name("data") / "faith_support.json")
                       .read_text(encoding="utf-8"))["items"]
    assert len(items) >= 6
    for item in items:
        for field in ("intro", "text", "ref"):
            assert item[field]["bn"] and item[field]["en"], (item["id"], field)


def test_faith_pick_fits_the_message_and_does_not_repeat():
    assert mental_health.pick_faith("মন খারাপ", []) == "bukhari-5678"  # seeking treatment comes first
    assert mental_health.pick_faith("আমার মা মারা গেছে, খুব কষ্ট", []) in {"quran-12-86", "bukhari-1303"}
    assert mental_health.pick_faith("I feel hopeless", []) == "quran-39-53"
    assert mental_health.pick_faith("মন খারাপ", ["bukhari-5678"]) != "bukhari-5678"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _send(client, message, language="bn", cid="mh"):
    return client.post("/v1/ai/agents/symptom-triage/messages",
                       json={"conversationId": cid, "message": message, "language": language})


def _ai(reply="শুনে খারাপ লাগছে।", risk="low"):
    calls = []

    def fake(history, language, extra_prompt=""):
        calls.append(extra_prompt)
        return triage.SymptomAgentReply(reply=reply, riskLevel=risk, requiresUrgentCare=False)
    return fake, calls


def test_first_reply_has_faith_line_and_safety_question(client, monkeypatch):
    fake, calls = _ai()
    monkeypatch.setattr(triage, "ask_gemini", fake)
    body = _send(client, "কয়েক সপ্তাহ ধরে মন খারাপ, কিছুই ভালো লাগে না").json()
    assert calls == [mental_health.PROMPT]
    assert body["reply"].startswith("শুনে খারাপ লাগছে।")
    assert body["reply"] == "শুনে খারাপ লাগছে।\n\n" + mental_health.TEXT["bn"]["safety"]  # no verse unasked
    assert body["sources"] == []  # the advice only, never where it comes from
    assert body["reply"].endswith(mental_health.TEXT["bn"]["safety"])
    assert body["riskLevel"] == "moderate"  # never "low" for low mood
    assert body["department"] == "psychiatry" and body["suggestedSpecialty"] == "মানসিক রোগ বিশেষজ্ঞ"
    assert body["mentalHealth"] is True and body["crisisLine"] == "16263"


def test_yes_to_safety_question_is_an_emergency(client, monkeypatch):
    fake, _ = _ai()
    monkeypatch.setattr(triage, "ask_gemini", fake)
    _send(client, "amar mon kharap, kichu valo lage na")
    body = _send(client, "হ্যাঁ, মাঝে মাঝে").json()
    assert body["riskLevel"] == "emergency" and body["emergencyNumber"] == "999"
    assert body["reply"] == triage.TEXT["bn"]["self_harm"]
    assert db.get_db().emergency_alerts.count_documents({}) == 1


def test_no_to_safety_question_continues_without_asking_again(client, monkeypatch):
    fake, calls = _ai()
    monkeypatch.setattr(triage, "ask_gemini", fake)
    _send(client, "ami onek depressed")
    body = _send(client, "না, এমন কিছু না").json()
    assert body["riskLevel"] == "moderate"
    assert mental_health.TEXT["bn"]["safety"] not in body["reply"]
    assert len(calls) == 2 and calls[1] == mental_health.PROMPT  # the mode stays on for the conversation
    # A later "yes" (e.g. to the AI's question about sleep) is not read as the safety answer.
    assert _send(client, "হ্যাঁ").json()["riskLevel"] == "moderate"


def test_verse_only_when_the_person_brings_up_faith(client, monkeypatch):
    fake, _ = _ai()
    monkeypatch.setattr(triage, "ask_gemini", fake)
    first = _send(client, "অনেক দিন মন খারাপ, নামাজ পড়েও শান্তি পাই না").json()["reply"]
    assert "সহিহ বুখারি ৫৬৭৮" in first  # seeking treatment is part of faith
    second = _send(client, "আল্লাহ কি আমার উপর রাগ করেছেন?").json()["reply"]
    assert "সূরা" in second or "সহিহ বুখারি" in second
    assert "সহিহ বুখারি ৫৬৭৮" not in second  # a different one the second time
    assert "সূরা" not in _send(client, "ঘুম হয় না রাতে").json()["reply"]  # faith not mentioned: no verse


@pytest.mark.parametrize("message", ["I am Hindu and I have been feeling so low, I pray every day",
                                     "I have been feeling so low for weeks"])
def test_no_verse_for_other_faith_or_unasked(client, monkeypatch, message):
    fake, _ = _ai("I'm sorry you feel this way.")
    monkeypatch.setattr(triage, "ask_gemini", fake)
    body = _send(client, message, "en").json()
    assert "Quran" not in body["reply"] and "Bukhari" not in body["reply"]


def test_wants_faith():
    assert mental_health.wants_faith("amar iman kome geche, mon kharap")
    assert mental_health.wants_faith("Is it because my faith is weak?")
    assert not mental_health.wants_faith("amar mon kharap")
    assert not mental_health.wants_faith("I am Hindu, I pray to God")


def test_replies_never_name_sources(client, monkeypatch):
    reply = triage.SymptomAgentReply(reply="Rest and drink fluids.", riskLevel="moderate", requiresUrgentCare=False,
                                     sources=[{"title": "WHO Dengue Guidelines"}])
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language, extra_prompt="": reply)
    assert _send(client, "3 din dhore jor", cid="src").json()["sources"] == []


def test_ai_down_is_an_error_not_a_canned_reply(client, monkeypatch):
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language, extra_prompt="": None)
    r = _send(client, "I have been feeling so low and hopeless", "en")
    assert r.status_code == 503 and r.json()["error"]["code"] == "ai_unavailable"
    # the turn was undone, so the retry is the first mental-health reply (with the safety question)
    fake, _ = _ai("I'm sorry you feel this way.")
    monkeypatch.setattr(triage, "ask_gemini", fake)
    assert _send(client, "I have been feeling so low and hopeless", "en").json()["reply"].endswith(
        mental_health.TEXT["en"]["safety"])


def test_hearing_voices_without_ai_still_gets_the_urgent_reply(client, monkeypatch):
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language, extra_prompt="": None)
    body = _send(client, "I feel so low and I keep hearing voices telling me things", "en").json()
    assert body["reply"] == triage.TEXT["en"]["urgent"] and body["requiresUrgentCare"] is True


def test_self_harm_words_still_go_straight_to_emergency(client, monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("the AI must not be asked")
    monkeypatch.setattr(triage, "ask_gemini", boom)
    body = _send(client, "মন খারাপ, আর বাঁচতে চাই না").json()
    assert body["riskLevel"] == "emergency" and body["crisisLine"] == "16263"


def test_psychiatrists_are_bookable(client):
    doctors = client.get("/v1/doctors", params={"departmentId": "psychiatry"}).json()
    assert {d["id"] for d in doctors} == {"doctor-nazia", "doctor-rafiq"}


def test_added_lines_follow_the_reply_language(client, monkeypatch):
    fake, _ = _ai("আপনার কষ্টের কথা বলার জন্য ধন্যবাদ।")  # Bangla reply while the app is in English
    monkeypatch.setattr(triage, "ask_gemini", fake)
    body = _send(client, "amar mon kharap thake", "en", cid="lang").json()
    assert body["reply"].endswith(mental_health.TEXT["bn"]["safety"])
    assert body["suggestedSpecialty"] == "মানসিক রোগ বিশেষজ্ঞ"


def test_fallback_model_answers_when_the_main_model_is_overloaded(monkeypatch):
    import io
    import json as _json
    import urllib.error
    asked = []

    def fake_urlopen(req, timeout=None):
        model = req.full_url.split("/models/")[1].split(":")[0]
        asked.append((model, _json.loads(req.data)["generationConfig"]["thinkingConfig"]))
        if model == "gemini-2.5-flash":
            raise urllib.error.HTTPError(req.full_url, 503, "high demand", {}, io.BytesIO(b""))
        text = _json.dumps({"reply": "ok", "riskLevel": "low", "requiresUrgentCare": False})
        return io.BytesIO(_json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}).encode())

    monkeypatch.setenv("GEMINI_API_KEY", "test")
    monkeypatch.setattr(triage, "GEMINI_MODEL", "gemini-2.5-flash")
    monkeypatch.setattr(triage, "GEMINI_FALLBACK_MODELS", ["gemini-3.5-flash-lite", "never-asked"])
    monkeypatch.setattr(triage.urllib.request, "urlopen", fake_urlopen)
    assert triage.ask_gemini([{"role": "user", "parts": [{"text": "hi"}]}], "en").reply == "ok"
    assert asked == [("gemini-2.5-flash", {"thinkingBudget": 0}), ("gemini-3.5-flash-lite", {"thinkingLevel": "minimal"})]
