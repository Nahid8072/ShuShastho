"""Chat history on the server: the same account sees its chats on every device; nobody else can."""
import mongomock
import pytest
from fastapi.testclient import TestClient

from app import accounts, db, main, triage
from app.seed import seed

BASE = "/v1/ai/agents/symptom-triage"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(db, "_client", mongomock.MongoClient())
    seed()
    accounts.seed_users()
    reply = triage.SymptomAgentReply(reply="কত দিন ধরে জ্বর?", riskLevel="moderate", requiresUrgentCare=False,
                                     suggestedSpecialty="মেডিসিন বিশেষজ্ঞ")
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language, extra_prompt="": reply)
    return TestClient(main.app)


def _login(client, phone="01711000001"):
    r = client.post("/v1/auth/login", json={"identifier": phone, "password": "demo123"})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _register(client, phone):
    profile = {"role": "patient", "name": "Test Patient", "phone": phone}
    r = client.post("/v1/auth/register", json={"password": "secret1", "profile": profile})
    assert r.status_code in (200, 201), r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}


def _send(client, headers, cid, message):
    return client.post(f"{BASE}/messages", headers=headers,
                       json={"conversationId": cid, "message": message, "language": "bn"})


def test_same_account_sees_its_chats_on_another_device(client):
    laptop = _login(client)
    _send(client, laptop, "c1", "৩ দিন ধরে জ্বর")
    _send(client, laptop, "c1", "১০২ ডিগ্রি")
    _send(client, laptop, "c2", "buke prochondo betha")  # emergency replies are kept too

    phone = _login(client)  # a new login = another device, another token
    chats = client.get(f"{BASE}/conversations", headers=phone).json()
    assert [c["id"] for c in chats] == ["c2", "c1"]  # newest first
    assert chats[1]["title"] == "৩ দিন ধরে জ্বর"

    c1 = client.get(f"{BASE}/conversations/c1", headers=phone).json()["messages"]
    assert [m["role"] for m in c1] == ["user", "assistant", "user", "assistant"]
    assert c1[1]["text"] == "কত দিন ধরে জ্বর?" and c1[1]["risk"] == "moderate"
    assert c1[1]["specialty"] == "মেডিসিন বিশেষজ্ঞ"
    c2 = client.get(f"{BASE}/conversations/c2", headers=phone).json()["messages"]
    assert c2[1]["risk"] == "emergency" and c2[1]["requiresUrgentCare"] is True

    # Continuing the chat from the phone adds to the same conversation.
    _send(client, phone, "c1", "মাথাও ব্যথা")
    assert len(client.get(f"{BASE}/conversations/c1", headers=laptop).json()["messages"]) == 6


def test_other_people_cannot_see_or_continue_a_chat(client):
    owner = _login(client)
    _send(client, owner, "mine", "৩ দিন ধরে জ্বর")
    other = _register(client, "01799999999")
    assert client.get(f"{BASE}/conversations", headers=other).json() == []
    assert client.get(f"{BASE}/conversations/mine", headers=other).status_code == 404
    assert client.delete(f"{BASE}/conversations/mine", headers=other).status_code == 404
    assert _send(client, other, "mine", "hello").status_code == 404
    assert _send(client, {}, "mine", "hello").status_code == 404  # signed out
    assert client.get(f"{BASE}/conversations").status_code == 401


def test_delete_a_chat(client):
    me = _login(client)
    _send(client, me, "gone", "৩ দিন ধরে জ্বর")
    assert client.delete(f"{BASE}/conversations/gone", headers=me).json() == {"ok": True}
    assert client.get(f"{BASE}/conversations", headers=me).json() == []
    assert client.get(f"{BASE}/conversations/gone", headers=me).status_code == 404


def test_failed_ai_turn_is_not_kept(client, monkeypatch):
    me = _login(client)
    monkeypatch.setattr(triage, "ask_gemini", lambda history, language, extra_prompt="": None)
    assert _send(client, me, "fail", "৩ দিন ধরে জ্বর").status_code == 503
    assert client.get(f"{BASE}/conversations", headers=me).json() == []
