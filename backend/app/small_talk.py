"""Messages that describe no health problem yet, so there is nothing to rate (checklist T10 / T11).

"hello", "who are you?", "thanks" or only "I'm pregnant" are not symptoms. The AI must then ask what the
problem is and never invent one, and the app shows no risk level (a "Low risk" badge on "hello" would be a
rating of nothing). This is a strict whole-message match: any other word ("I'm pregnant and have a headache")
means the message is assessed as usual. Red-flag rules always run first and are never affected by this.
"""
import re

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")

_GREETING = (
    r"hello|hellow|hlw|hi|hii|hey|salam|salaam|assalamu ?alaikum|assalamualaikum|as-?salamu ?alaikum|walaikum ?assalam"
    r"|good (?:morning|afternoon|evening|night)|thanks?|thank you|thanks a lot|ok|okay|okk?"
    r"|what can you do|who are you|how are you|what is this|kemon (?:acho|achen)|dhonnobad|dhonnobaad"
    r"|হ্যালো|হাই|সালাম|আসসালামু ?আলাইকুম|আস্সালামু ?আলাইকুম|ওয়ালাইকুম ?আসসালাম|শুভ (?:সকাল|সন্ধ্যা|রাত্রি)"
    r"|ধন্যবাদ|ঠিক আছে|কেমন আছ(?:েন|ো)|তুমি কে|আপনি কে|তুমি কী করতে পারো|আপনি কী করতে পারেন"
)
_GREETING_RE = re.compile(rf"(?:^|(?<=[\s,.!?।]))(?:{_GREETING})(?=$|[\s,.!?।])")

_PREGNANT = r"(?:pregnant|pregnent|prenant|গর্ভবতী|প্রেগন্যান্ট|প্রেগনেন্ট|অন্তঃসত্ত্বা|অন্তসত্ত্বা)"
_WHEN = r"(?:\d{1,2}\s*(?:months?|weeks?|mash|maash|maser|mas|মাসের|মাস|সপ্তাহের|সপ্তাহ)\s*(?:er)?)"
_PREGNANCY_ONLY_RE = re.compile(
    rf"^(?:i'?m|i am|im|ami|আমি)?\s*(?:{_WHEN}\s*)?{_PREGNANT}\s*(?:achi|asi|hoyechi|hoisi|আছি|হয়েছি)?$")


def _clean(text: str) -> str:
    text = text.lower().translate(_BN_DIGITS).replace("’", "'")
    return re.sub(r"\s+", " ", text).strip()


def describes_nothing(message: str) -> bool:
    """True when the message is only a greeting / small talk, or only says the person is pregnant."""
    text = _clean(message)
    if not text:
        return True
    rest = _GREETING_RE.sub(" ", text)
    rest = re.sub(r"[\s,.!?।:;\-]+", " ", rest).strip()
    return rest == "" or bool(_PREGNANCY_ONLY_RE.match(rest))
