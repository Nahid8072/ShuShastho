"""Mental-health mode of the symptom agent: low mood, anxiety, mood swings, grief.

Not an emergency path: self-harm is caught first by redflags.py (999 + 16263). Here the agent answers
with warmth, explains that depression is a real and treatable illness, asks a few screening questions
(how long, sleep, interest, and once whether there were high-energy periods, which a psychiatrist needs
to tell depression from bipolar disorder), suggests a psychiatrist, and never diagnoses or names a drug.
The rules are in our own words from WHO mhGAP and the books listed in ml/guidelines/mental_health_rules.json.

Two things the server does itself, so the AI cannot get them wrong:
- the safety question about self-harm, asked once per conversation; a "yes" to it is treated as self-harm;
- one verified Quran verse or hadith (app/data/faith_support.json), only when the person brings up Islam
  or faith themselves (no religion is pushed on anyone). The AI is told not to quote scripture itself.
Replies never say where the advice comes from (no guideline or book names); the sources are listed in
ml/guidelines/mental_health_rules.json for the team only.
"""
import json
import re
from pathlib import Path

from .departments import is_mental_health

__all__ = ["is_mental_health", "PROMPT", "TEXT", "SPECIALTY", "pick_faith", "faith_line", "answers_yes",
           "wants_faith"]

PROMPT = """
MENTAL-HEALTH MODE (this conversation is about low mood, anxiety, mood swings or grief; it is not an emergency):
- Start by reflecting the person's feeling in warm, simple words and thank them for sharing. Do not lecture, do not say "just be positive", never blame them.
- Say simply that depression and anxiety are real, common illnesses of the mind and body that can be treated; they are not a weakness or a failure. Do not mention faith or religion here.
- Ask at most 2 gentle questions per reply. Over the conversation find out: how long (2 weeks or more?), sleep, appetite, energy, loss of interest, whether they can do daily work or study.
- Once, ask about the mood history, because the treatment differs: "Have you ever had days or weeks when you felt unusually happy or energetic, needed very little sleep, talked fast, spent a lot or took big risks?" If yes, say a psychiatrist must know this before any treatment starts.
- If moods change many times within a day, often after trouble with close people, with a strong fear of being left alone, say this pattern should also be told to the psychiatrist.
- Possible conditions to consider (never a diagnosis, never "you have"): depression; bipolar disorder when there were high-energy periods; a personality-related mood problem (for example borderline personality disorder) when moods change within hours with relationship trouble; anxiety. Say only a psychiatrist can tell these apart after talking in person.
- Self-care you may suggest: a regular sleep time, a short walk in daylight, regular meals, one small task each day, talking to a trusted person, not staying alone all day. Never suggest a medicine, supplement or herbal remedy.
- Do not bring up religion. If the person brings up faith themselves, respect it and say faith and treatment go together, but do NOT quote the Quran or hadith yourself: the app adds one verified verse.
- Do not ask about self-harm: the app adds the safety question after your reply.
- In EVERY reply, say in the reply text that a psychiatrist (mental health doctor, "মানসিক রোগ বিশেষজ্ঞ") can help and can be booked in the app. If there are body symptoms too (palpitations, chest discomfort, breathlessness, weight loss), also say a doctor should check the body to rule out a physical cause.
- suggestedSpecialty: Psychiatrist ("মানসিক রোগ বিশেষজ্ঞ" in Bangla). You may add that a clinical psychologist can help with talking therapy.
- riskLevel: "moderate" by default; "high" if they cannot eat, sleep or do daily work for days, hear voices or feel others want to harm them.
- Up to about 120 words."""

SPECIALTY = {"en": "Psychiatrist", "bn": "মানসিক রোগ বিশেষজ্ঞ"}

TEXT = {
    "en": {
        "safety": "I need to ask this directly because it matters: lately, have you had thoughts that life is not worth living, or of harming yourself? Whatever the answer, you can tell me.",
    },
    "bn": {
        "safety": "একটা কথা সরাসরি জিজ্ঞেস করা জরুরি: ইদানীং কি কখনো মনে হয়েছে যে বেঁচে থেকে লাভ নেই, বা নিজের ক্ষতি করার চিন্তা এসেছে? উত্তর যা-ই হোক, নির্ভয়ে বলতে পারেন।",
    },
}

_FAITH = json.loads((Path(__file__).with_name("data") / "faith_support.json").read_text(encoding="utf-8"))["items"]
_BY_ID = {item["id"]: item for item in _FAITH}

_GRIEF = re.compile(r"মারা গেছে|মৃত্যু|হারিয়েছি|শোক|\bmara gese\b|\bmara geche\b|\bdied\b|\bpassed away\b|\bgriev|\bloss\b|\blost my\b")
_DESPAIR = re.compile(r"আশা নেই|নিরাশ|হতাশ|কোনো লাভ নেই|\bhotash|\basha nai\b|\bhopeless|\bno hope\b|\bpointless\b")
_OTHER_FAITH = re.compile(r"হিন্দু|পূজা|পুজা|ভগবান|ঈশ্বর|খ্রিস্টান|খ্রিষ্টান|যিশু|যীশু|বৌদ্ধ|নাস্তিক|\bhindu\b|\bpuja\b"
                          r"|\bbhogoban\b|\bvogoban\b|\bchristian\b|\bjesus\b|\bbuddhist\b|\batheist\b|\bnot (?:a )?muslim\b"
                          r"|\bnot religious\b|\bdon'?t believe in god\b")

_FAITH_WORDS = re.compile(r"আল্লাহ|নামাজ|নামায|দোয়া|দোআ|ঈমান|ইমান|ইসলাম|কুরআন|কোরআন|হাদিস|ধর্ম|গুনাহ|তওবা|জান্নাত|তাকদির"
                          r"|\ballah|\bnamaz|\bnamaj|\bsalah\b|\bdoa\b|\bdua\b|\bi+man\b|\bislam|\bquran|\bkoran|\bhadi[st]h?\b"
                          r"|\bdhorm|\bgunah|\btawb|\btoub|\bjannat|\btakdir|\bfaith\b|\bpray|\breligio|\bgod\b")

_NO = re.compile(r"^\s*(?:না|নাহ|নেই|কখনো না|কখনোই না|no|nope|nah|na|nai|never|kokhono na)(?=$|[\s,.!?।])", re.I)
# A clear yes counts whatever follows; "আছে", "mone hoy" and the like only when no "না/নি/na" comes next
# ("মনে হয় না" is a no).
_YES = re.compile(r"^\s*(?:হ্যাঁ|হ্যা|হাঁ|হুম|জি|জ্বি|জী|yes|yeah|yep|yup|haa?n?|hae|hm+|ji|jee"
                  r"|(?:আছে|এসেছে|আসে|হয়েছে|মনে হয়|মাঝে মাঝে|কখনো কখনো|প্রায়ই|ase|ache|asche|eseche|hoyeche"
                  r"|mone hoy|mone hoyeche|maje maje|majhe majhe|sometimes|often|kind of|a bit)"
                  r"(?!\s*(?:না|নি|নাই|নেই|na|ni|nai|not)(?=$|[\s,.!?।])))(?=$|[\s,.!?।])", re.I)


def answers_yes(message: str) -> bool:
    """A yes (or "sometimes") to the safety question. A no, or anything that does not start with yes, is False."""
    return not _NO.search(message) and bool(_YES.search(message))


def wants_faith(message: str) -> bool:
    """The person brings up Islam or faith themselves (and does not say they follow another faith)."""
    lower = message.lower()
    return bool(_FAITH_WORDS.search(lower)) and not _OTHER_FAITH.search(lower)


def pick_faith(message: str, used: list[str]) -> str:
    """Id of the verse or hadith to add: one that fits the message (grief, despair) first, then the list
    order (the hadith on seeking treatment comes first), skipping ones already used in this conversation."""
    lower = message.lower()
    wanted = "grief" if _GRIEF.search(lower) else "despair" if _DESPAIR.search(lower) else None
    fresh = [item for item in _FAITH if item["id"] not in used] or _FAITH
    for item in fresh:
        if wanted in item["tags"]:
            return item["id"]
    return fresh[0]["id"]


def faith_line(item_id: str, language: str) -> str:
    item = _BY_ID[item_id]
    return f"{item['intro'][language]}: “{item['text'][language]}” ({item['ref'][language]})"
