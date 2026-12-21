"""Red-flag rules (app/redflags.py) checked against real patient sentences.

The BUBT colloquial dataset (ml/data/processed/cases.jsonl, 636 Bangla sentences) is run through the rules
and the result must equal the reviewed list below exactly, so a rule change that misses a dangerous
sentence, or starts flagging ordinary ones, fails here. The levels are a draft until a doctor reviews them.
"""
import json
from pathlib import Path

import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, triage
from app.redflags import classify
from app.seed import seed

CASES = Path(__file__).resolve().parents[2] / "ml" / "data" / "processed" / "cases.jsonl"

EMERGENCY_IDS = {
    # chest pain, any kind (as before), and breathlessness
    "26", "27", "28", "29", "30", "48", "95", "135", "136", "139", "140", "150", "231", "235", "265", "335",
    "366", "395", "404", "439", "480", "484", "529", "534", "541", "562", "578", "603", "608", "642", "648",
    "665", "80", "90", "91", "92", "93", "138", "282", "374", "415", "435", "482", "487",
    # fainting / unconscious, seizure, breathing stopped
    "132", "234", "363", "364", "401", "405", "431", "467",
    # sudden weakness or numbness (stroke signs)
    "393", "485", "531", "538", "545", "581",
    # pregnancy: bleeding, baby not moving
    "238", "563",
    # sudden severe headache with vomiting
    "479",
}
URGENT_IDS = {
    "31", "40",                 # coughing blood
    "133", "206", "211", "516", "700",  # bleeding that will not stop
    "451", "471",               # child with watery diarrhoea
    "475",                      # no urine for a week
    "117", "432",               # unbearable abdominal pain
    "47",                       # difficulty speaking
    "466",                      # 1-year-old, fever and red spots (dengue guideline)
}
# Sentences my first draft flagged that are deliberately left to the AI, with the reason.
NOT_RED_FLAGS = {
    "445": "arm goes numb with back pain, now and then: not sudden, not a stroke sign",
}


def _cases():
    return [json.loads(line) for line in CASES.read_text(encoding="utf-8").splitlines() if line.strip()]


def test_dataset_levels_match_the_reviewed_list():
    got = {}
    for case in _cases():
        level, _ = classify(case["text"])
        if level:
            got[str(case["id"])] = level
    expected = {i: "emergency" for i in EMERGENCY_IDS} | {i: "urgent" for i in URGENT_IDS}
    assert got == expected


def test_every_draft_candidate_is_caught_or_explained():
    for case in _cases():
        if case["red_flag_candidates"]:
            assert classify(case["text"])[0] or str(case["id"]) in NOT_RED_FLAGS, case["id"]


@pytest.mark.parametrize("message", [
    "I have chest pain", "my father fainted", "she is having a seizure",
    "suddenly I can't move my left arm", "I am pregnant and bleeding", "he is vomiting blood",
    "আমার বুকে ব্যথা", "হঠাৎ মুখ বেঁকে গেছে", "বাচ্চার শ্বাস বন্ধ হয়ে আসছে", "রক্তবমি হচ্ছে", "আব্বুর কথা জড়িয়ে আসছে", "নানু কোমায় চলে গেছে", "হঠাৎ প্যারালাইসিস হয়ে গেছে", "ডান পাশ অবশ হয়ে গেছে",
    "৩ দিন ধরে জ্বর, মাড়ি থেকে রক্ত পড়ছে",  # DGHS dengue guideline p.32: hospital now
])
def test_emergency_messages(message):
    assert classify(message)[0] == "emergency"


@pytest.mark.parametrize("message", [
    "I am coughing up blood", "my gums are bleeding and it won't stop", "my baby has watery diarrhoea",
    "কাশির সাথে রক্ত আসে", "পায়খানার সাথে রক্ত যাচ্ছে", "নবজাতকের নাভি থেকে রক্ত পড়ছে",
])
def test_urgent_messages(message):
    assert classify(message)[0] == "urgent"


@pytest.mark.parametrize("message", [
    "জ্বর ৩ দিন ধরে আর গায়ে র‍্যাশ",          # the demo story stays with the AI
    "I have had a fever and headache for two days",
    "কাশি আছে, রক্ত পরীক্ষা করাতে হবে?",        # blood test, not coughing blood
    "কাশি আর রক্তচাপ বেশি",                       # blood pressure
    "হঠাৎ মনে হলো অবশ্যই ডাক্তার দেখাব",          # "অবশ্যই" is not "অবশ"
    "my baby is not taking breast milk well",
    "I had a blood test and I have a cough",
    "দাদার ৫ বছর আগে পক্ষাঘাত হয়েছিল, এখন হাঁটুতে ব্যথা",  # old illness, told without a danger sign
])
def test_ordinary_messages_are_not_flagged(message):
    assert classify(message) == (None, [])


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    return TestClient(main.app)


def _send(client, message, language="en"):
    return client.post("/v1/ai/agents/symptom-triage/messages",
                       json={"conversationId": "rf", "message": message, "language": language})


def test_urgent_case_raises_a_low_ai_answer(client, monkeypatch):
    low = triage.SymptomAgentReply(reply="Probably nothing serious.", riskLevel="low", requiresUrgentCare=False)
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language: low)
    body = _send(client, "I keep coughing up blood").json()
    assert body["reply"] == "Probably nothing serious."
    assert body["riskLevel"] == "high" and body["requiresUrgentCare"] is True
    assert body["emergencyNumber"] == "999"


def test_urgent_case_without_ai_gets_a_fixed_reply_not_an_error(client, monkeypatch):
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language: None)
    r = _send(client, "কাশির সাথে রক্ত আসে", "bn")
    assert r.status_code == 200
    assert r.json()["reply"] == triage.TEXT["bn"]["urgent"]
    assert r.json()["riskLevel"] == "high"
    assert db.get_db().emergency_alerts.count_documents({}) == 0  # urgent is not an emergency alert


def test_emergency_never_asks_the_ai(client, monkeypatch):
    def boom(history, language):
        raise AssertionError("the AI must not be asked")
    monkeypatch.setattr(triage, "ask_gemini", boom)
    body = _send(client, "আমার খালা হঠাৎ করে হাত পা নাড়াতে পারছে না", "bn").json()
    assert body["riskLevel"] == "emergency" and body["emergencyNumber"] == "999"
