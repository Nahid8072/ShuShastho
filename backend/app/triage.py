"""Symptom triage: red-flag rules first (app/redflags.py), then Gemini.

Safety: red-flag rules run first and never wait for the AI; "urgent" rules keep the AI's risk at "high"
or above, and answer with a fixed "see a doctor today" reply when the AI is down; the AI never prescribes or
diagnoses (it says what it "could be", never "you have"). Gemini output is validated against the
SymptomAgentReply shape; if it is invalid, slow (>8 s) or failing, the API answers 503
"ai_unavailable" so the app shows an error. There is no scripted reply: a canned answer
would describe symptoms the patient never mentioned.
"""
import json
import logging
import os
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, ValidationError

from .accounts import current_user, optional_user
from .clinic import _today
from .db import get_db
from .emergency import AlertIn, create_alert
from . import mental_health as mh_mode
from .departments import detect
from .redflags import classify
from .small_talk import describes_nothing

log = logging.getLogger("triage")
GEMINI_TIMEOUT = 9.0  # one model at most this long
GEMINI_BUDGET = 18.0  # all models together; the app waits 25 s for an AI answer
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
# Asked in turn when the model before fails (503 "high demand", 429 quota, slow, bad JSON). Comma-separated;
# GEMINI_FALLBACK_MODELS="" turns this off.
GEMINI_FALLBACK_MODELS = [m.strip() for m in os.getenv("GEMINI_FALLBACK_MODELS", "gemini-3.5-flash,gemini-flash-lite-latest").split(",")]

SYSTEM_PROMPT = """You are ShuShastho, a health companion for people in Bangladesh. You help them understand their symptoms and decide what to do next.

HOW YOU TALK (this matters as much as the rules):
- Talk like a caring, experienced doctor friend chatting with someone on the phone, not like a robot, a form or a leaflet. Warm, calm, honest and direct.
- Answer what this person actually said, in their own words ("তিন দিন ধরে জ্বর, তার মধ্যে গায়ে দাগ উঠেছে, তাই না?"). Each reply should feel written for them, not a template.
- Bangla: everyday spoken Bangla as people in Dhaka talk (চলিত ভাষা), with "আপনি". Not textbook or literal translation from English. If they write Banglish, answer in Bangla script. English: plain, natural English.
- Short: usually 2-4 sentences. Ask ONE question at a time (two only if they belong together), and say briefly why you ask when it helps.
- No bullet points, numbered lists, headings or bold. Plain sentences, like a message to a friend.
- Do not start every reply the same way. No "Thank you for sharing" or "I understand" every time; do not repeat what you already said earlier in the conversation.
- Show you care when they are worried or in pain, in a sentence, then help. Do not overdo sympathy.
- Never say you are an AI or a language model, and do not add disclaimers: the app already shows "not a substitute for a doctor".

Rules (never break them):
- Reply in the language given as "language" ("bn" = Bangla, "en" = English).
- Ask follow-up questions when information is missing (e.g. temperature, duration, other symptoms).
- NEVER prescribe medicine, never give doses, never name a drug to take. Do not repeat a drug name the user wrote.
- When the user asks for a medicine, dose, antibiotic, prescription or refill, or wants a sure diagnosis: say that only a doctor can decide this and tell them to see a doctor.
- Safe home care you may give: rest; drink plenty of fluids (ORS, soup, juice, coconut water); remove standing water around the house. When dengue is possible you may warn: do not take aspirin or ibuprofen-type painkillers without a doctor. No doses, antibiotics or steroids.
- Fever with red spots on the skin: ask whether the spots fade when pressed (spots that do not fade = go to hospital now).
- Possible dengue from fever day 3 on, or just after the fever goes down: say this is the time to watch most closely and go to hospital at once if any of these appear: bleeding from gums or nose, black stool, repeated vomiting or unable to drink, severe belly pain, cold hands and feet, drowsiness or confusion, no urine for 4-6 hours.
- If the user only says she is pregnant, ask what problem she has; do not assume any symptom.
- NEVER confirm a diagnosis or say "you have X". Say what it could be, naturally ("এটা ডেঙ্গু বা সাধারণ ভাইরাস জ্বর হতে পারে", "this could be ..."), and that only a doctor can confirm it after checking.
- Suggest ONE medical specialty to see (suggestedSpecialty), in the reply language, when you have enough information; otherwise omit it.
- Just give the advice: never say where it comes from (no guideline, book, organisation or study names, no "according to"). sources is always []. Never invent URLs or doctors, hospitals, prices or availability.
- If anything sounds life-threatening, tell them to call 999 now and set riskLevel to "emergency".
- riskLevel is one of: low, moderate, high, emergency.
- symptomsDescribed: false while the person has not described any symptom or health problem in the whole conversation (a greeting, a question about you, or only saying she is pregnant). Then ask what is bothering them, set riskLevel "low" and suggestedSpecialty null, and never mention a symptom they did not write.
Return ONLY JSON: {"reply": string, "riskLevel": string, "requiresUrgentCare": boolean, "symptomsDescribed": boolean, "suggestedSpecialty": string|null, "sources": [{"title": string}]}"""

router = APIRouter(prefix="/v1/ai/agents/symptom-triage", tags=["ai"])

TEXT = {
    "en": {
        "red": "These symptoms can be serious. Please call 999 or go to the nearest emergency department right now. Do not wait for more answers here.",
        "unavailable": "The AI assistant cannot answer right now. Please try again in a moment. If you feel very unwell, call 999.",
        "self_harm": "I'm really sorry you are feeling this way. You are not alone. If you might hurt yourself, call 999 now. You can also call the national health helpline 16263 (24 hours) and talk to someone you trust right now.",
        "urgent": "These symptoms need a doctor today. Please see a doctor or go to a hospital today; do not wait for them to pass. If it gets worse, call 999.",
    },
    "bn": {
        "red": "এই উপসর্গগুলো গুরুতর হতে পারে। এখনই ৯৯৯-এ কল করুন বা নিকটস্থ জরুরি বিভাগে যান। এখানে আরও প্রশ্নের উত্তরের জন্য অপেক্ষা করবেন না।",
        "unavailable": "এআই সহকারী এই মুহূর্তে উত্তর দিতে পারছে না। একটু পরে আবার চেষ্টা করুন। খুব অসুস্থ বোধ করলে ৯৯৯-এ কল করুন।",
        "self_harm": "আপনার এমন লাগছে শুনে খুব খারাপ লাগছে। আপনি একা নন। নিজের ক্ষতি হতে পারে মনে হলে এখনই ৯৯৯-এ কল করুন। জাতীয় স্বাস্থ্য বাতায়ন ১৬২৬৩ (২৪ ঘণ্টা)-এ কল করতে পারেন, আর এখনই কাছের কোনো বিশ্বস্ত মানুষের সাথে কথা বলুন।",
        "urgent": "এই উপসর্গে আজই ডাক্তার দেখানো দরকার। আজই ডাক্তারের কাছে বা হাসপাতালে যান, নিজে থেকে সেরে যাবে ভেবে অপেক্ষা করবেন না। অবস্থা খারাপ হলে ৯৯৯-এ কল করুন।",
    },
}


class Consent(BaseModel):
    granted: bool = True
    policyVersion: str | None = None


class Source(BaseModel):
    title: str


class SymptomAgentReply(BaseModel):
    reply: str
    riskLevel: Literal["low", "moderate", "high", "emergency"]
    requiresUrgentCare: bool
    suggestedSpecialty: str | None = None
    sources: list[Source] = []
    # False while the conversation describes no symptom yet (greeting, "I'm pregnant"): nothing to rate.
    symptomsDescribed: bool = True


def _thinking(model: str) -> dict:
    """Least thinking (fastest reply): Gemini 2.x takes a token budget, newer models a level."""
    return {"thinkingBudget": 0} if model.startswith("gemini-2") else {"thinkingLevel": "minimal"}


def ask_gemini(history: list[dict], language: str, extra_prompt: str = "") -> SymptomAgentReply | None:
    """Return a validated reply, or None on any problem (no key, timeout, bad JSON/shape).
    extra_prompt adds a mode's rules (mental_health.PROMPT) to the system prompt.

    The main model is tried first; if it fails (Google often answers 503 "high demand", 429 when the quota
    is used up, or takes over 10 s), the fallback models are asked in turn within GEMINI_BUDGET seconds."""
    key = os.getenv("GEMINI_API_KEY")
    if not key:
        return None
    deadline = time.monotonic() + GEMINI_BUDGET
    for model in dict.fromkeys(m for m in (GEMINI_MODEL, *GEMINI_FALLBACK_MODELS) if m):
        left = deadline - time.monotonic()
        if left < 2:
            break
        payload = {
            "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT + extra_prompt + f"\nlanguage: {language}"}]},
            "contents": history,
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.3,
                                 "thinkingConfig": _thinking(model)},
        }
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            data=json.dumps(payload).encode(), method="POST",
            headers={"Content-Type": "application/json", "x-goog-api-key": key})
        try:
            with urllib.request.urlopen(req, timeout=min(GEMINI_TIMEOUT, left)) as resp:
                data = json.load(resp)
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            reply = SymptomAgentReply.model_validate(json.loads(text))
        except (OSError, KeyError, IndexError, ValueError, ValidationError) as exc:
            log.warning("Gemini %s unavailable/invalid (%s%s)", model, type(exc).__name__,
                        f" {exc.code}" if isinstance(exc, urllib.error.HTTPError) else "")  # 429 quota, 503 overloaded
            continue
        if reply.reply.strip():
            return reply
    return None


class MessageIn(BaseModel):
    conversationId: str = ""
    message: str
    language: Literal["en", "bn"] = "bn"
    consent: Consent | None = None


def _not_found():
    return HTTPException(404, detail={"error": {"message": "Chat not found", "code": "conversation_not_found"}})


@router.post("/messages")
def send_message(body: MessageIn, authorization: str | None = Header(default=None)):
    """Answer one message and keep it in the account's chat history ("Past chats" on every device)."""
    cid = body.conversationId or uuid.uuid4().hex[:12]
    user = optional_user(authorization)
    existing = get_db().conversations.find_one({"_id": cid}, {"userId": 1, "title": 1}) or {}
    owner = existing.get("userId")
    if owner and (user is None or user["_id"] != owner):  # someone else's chat: never read or continue it
        raise _not_found()
    out = _answer(body, cid, authorization)
    _remember(cid, user, existing, body.message, out)
    return out


def _remember(cid: str, user: dict | None, existing: dict, message: str, out: dict) -> None:
    """Store the message and the reply as the app shows them, so the chat can be reopened later."""
    shown = {"role": "assistant", "text": out["reply"], "requiresUrgentCare": out["requiresUrgentCare"]}
    if out.get("assessed", True):  # no risk level is stored (or shown) for a greeting / "I'm pregnant" only
        shown["risk"] = out["riskLevel"]
    for src, dst in (("suggestedSpecialty", "specialty"), ("department", "department")):
        if out.get(src):
            shown[dst] = out[src]
    update: dict = {"$push": {"messages": {"$each": [{"role": "user", "text": message[:2000]}, shown]}},
                    "$set": {"updatedAt": datetime.now(timezone.utc).isoformat()}}
    if not existing.get("title"):
        update["$set"]["title"] = message[:60] + ("…" if len(message) > 60 else "")
    if user and not existing.get("userId"):
        update["$set"]["userId"] = user["_id"]
    get_db().conversations.update_one({"_id": cid}, update, upsert=True)


def _own_conversation(cid: str, user: dict) -> dict:
    conv = get_db().conversations.find_one({"_id": cid})
    if not conv or conv.get("userId") != user["_id"]:
        raise _not_found()
    return conv


@router.get("/conversations")
def list_conversations(user: dict = Depends(current_user)):
    """The signed-in user's chats, newest first (the same list on every device)."""
    docs = get_db().conversations.find({"userId": user["_id"], "messages.0": {"$exists": True}},
                                       {"title": 1, "updatedAt": 1}).sort("updatedAt", -1).limit(50)
    return [{"id": d["_id"], "title": d.get("title", ""), "updatedAt": d.get("updatedAt", "")} for d in docs]


@router.get("/conversations/{cid}")
def get_conversation(cid: str, user: dict = Depends(current_user)):
    conv = _own_conversation(cid, user)
    return {"id": cid, "title": conv.get("title", ""), "updatedAt": conv.get("updatedAt", ""),
            "messages": conv.get("messages", [])}


@router.delete("/conversations/{cid}")
def delete_conversation(cid: str, user: dict = Depends(current_user)):
    _own_conversation(cid, user)
    get_db().conversations.delete_one({"_id": cid})
    return {"ok": True}


def _answer(body: MessageIn, cid: str, authorization: str | None) -> dict:
    t = TEXT[body.language]
    level, rules = classify(body.message)
    dept = detect(body.message)
    extra = {k: v for k, v in (("department", dept["department"]), ("specialist", dept["specialist"])) if v}
    mh = (get_db().conversations.find_one({"_id": cid}, {"mh": 1}) or {}).get("mh") or {}
    if mh.get("safetyPending") and level != "emergency" and mh_mode.answers_yes(body.message):
        level, rules = "emergency", ["self_harm"]  # "yes" to "have you thought of harming yourself?"
    mh_on = bool(mh.get("active")) or mh_mode.is_mental_health(body.message)

    if level == "emergency":
        alert = create_alert(AlertIn(message=body.message[:300], source="ai-triage"), optional_user(authorization))
        crisis = "self_harm" in rules
        if mh.get("safetyPending"):  # the safety question is answered; do not read a later "yes" as this answer
            get_db().conversations.update_one({"_id": cid}, {"$set": {"mh.safetyPending": False}})
        return {"conversationId": cid, "reply": t["self_harm"] if crisis else t["red"], "riskLevel": "emergency",
                "requiresUrgentCare": True, "sources": [], **({"crisisLine": "16263"} if crisis else extra),
                "emergencyNumber": "999", "alertId": alert["id"]}

    conv = get_db().conversations.find_one_and_update(
        {"_id": cid}, {"$inc": {"userMessages": 1}, "$set": {"day": _today()}, "$push": {"history": {"role": "user", "parts": [{"text": body.message[:2000]}]}}},
        upsert=True, return_document=True)

    if mh_on:
        ai = ask_gemini(conv["history"][-12:], body.language, mh_mode.PROMPT)
        if ai:
            return _mental_health_reply(cid, body, ai, mh, extra, urgent=level == "urgent")
    else:
        ai = ask_gemini(conv["history"][-12:], body.language)
    if ai:
        get_db().conversations.update_one(
            {"_id": cid}, {"$push": {"history": {"role": "model", "parts": [{"text": ai.reply}]}}})
        out = {"conversationId": cid, "reply": ai.reply, "riskLevel": ai.riskLevel,
               "requiresUrgentCare": ai.requiresUrgentCare or ai.riskLevel == "emergency",
               "sources": [], **extra}  # the advice only, never where it comes from
        if level == "urgent":  # the rules set a floor: the AI may not call an urgent case low risk
            out["requiresUrgentCare"] = True
            if out["riskLevel"] in ("low", "moderate"):
                out["riskLevel"] = "high"
        if ai.suggestedSpecialty:
            out["suggestedSpecialty"] = ai.suggestedSpecialty
        if _nothing_to_assess(level, ai, conv["history"]):
            # T10/T11: a greeting or only "I'm pregnant" is not rated. The department found by the rules
            # (e.g. gynaecology for a pregnancy) stays, so the app can still offer to book.
            out.update(assessed=False, riskLevel="low", requiresUrgentCare=False)
            if not out.get("department"):
                out.pop("suggestedSpecialty", None)
        if out["requiresUrgentCare"]:
            out["emergencyNumber"] = "999"
        return out

    # No AI answer: undo this turn so a retry is not seen as a second message, then report the error.
    get_db().conversations.update_one({"_id": cid}, {"$inc": {"userMessages": -1}, "$pop": {"history": 1}})
    if level == "urgent":  # never leave an urgent case with only an error message
        return {"conversationId": cid, "reply": t["urgent"], "riskLevel": "high",
                "requiresUrgentCare": True, "sources": [], "emergencyNumber": "999", **extra}
    raise HTTPException(503, detail={"error": {"message": t["unavailable"], "code": "ai_unavailable"}})


def _nothing_to_assess(level: str | None, ai: SymptomAgentReply, history: list[dict]) -> bool:
    """No symptom described yet in this conversation, so no risk level is shown. Never when a red-flag rule
    matched or the AI itself sees something urgent."""
    if level is not None or ai.requiresUrgentCare or ai.riskLevel != "low":
        return False
    user_turns = [part.get("text", "") for turn in history if turn.get("role") == "user" for part in turn.get("parts", [])]
    return not ai.symptomsDescribed or all(describes_nothing(text) for text in user_turns)


def _mental_health_reply(cid: str, body: MessageIn, ai: SymptomAgentReply, mh: dict, extra: dict,
                         urgent: bool) -> dict:
    """The AI's answer in mental-health mode (see mental_health.py). The server adds one verified verse or
    hadith only when the person brings up Islam or faith themselves, and, once per conversation, the
    self-harm safety question at the end. Without an AI answer there is no canned reply: the caller reports the error."""
    # The lines the server adds follow the AI reply's language: someone with the app in English who writes
    # in Bangla gets a Bangla reply, and the safety question must not switch to English after it.
    lang = "bn" if any("ঀ" <= ch <= "৿" for ch in ai.reply) else "en"  # Bangla script block
    used = list(mh.get("faithUsed") or [])
    parts = [ai.reply.strip()]
    if mh_mode.wants_faith(body.message):  # only when the person brings up faith themselves
        faith_id = mh_mode.pick_faith(body.message, used)
        used.append(faith_id)
        parts.append(mh_mode.faith_line(faith_id, lang))
    ask_safety = not mh.get("safetyAsked")
    if ask_safety:
        parts.append(mh_mode.TEXT[lang]["safety"])
    reply = "\n\n".join(parts)

    get_db().conversations.update_one({"_id": cid}, {
        "$push": {"history": {"role": "model", "parts": [{"text": reply}]}},
        "$set": {"mh": {"active": True, "safetyAsked": True, "safetyPending": ask_safety,
                        "faithUsed": used}}})

    risk = ai.riskLevel
    if risk == "low" or (urgent and risk == "moderate"):  # an urgent rule (e.g. hearing voices) means "high"
        risk = "high" if urgent else "moderate"
    out = {"conversationId": cid, "reply": reply, "riskLevel": risk,
           "requiresUrgentCare": urgent or ai.requiresUrgentCare or risk == "emergency",
           "sources": [],
           "suggestedSpecialty": ai.suggestedSpecialty or mh_mode.SPECIALTY[lang],
           "mentalHealth": True, "crisisLine": "16263",
           **extra, "department": extra.get("department") or "psychiatry"}
    if out["requiresUrgentCare"]:
        out["emergencyNumber"] = "999"
    return out
