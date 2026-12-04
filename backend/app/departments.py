"""Which department to see: rules, the trained model, then keywords (see detect()). A hint only: the AI's
suggestedSpecialty is shown when it has one; this fills in the app's department id (catalog.py) so the
"book a doctor" button can open the right list.

Order matters: a child goes to Paediatrics whatever the symptom, then pregnancy/periods to Gynaecology,
then low mood/anxiety to Psychiatry (detect() only), then skin, bones, heart, and anything with fever or cough to Medicine. Keywords are a draft for a doctor
to review. Only literals, `re` and banglish.py, like redflags.py.
"""
import re

try:
    from . import department_model
    from .banglish import normalize
except ImportError:  # loaded as a plain file by ml/ scripts
    import importlib.util as _ilu
    from pathlib import Path as _Path

    def _load(name):
        spec = _ilu.spec_from_file_location(name, _Path(__file__).with_name(f"{name}.py"))
        mod = _ilu.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    normalize = _load("banglish").normalize
    department_model = _load("department_model")

_BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")

# A child: an age of 0-12 years (or any months/days) next to a child word, or a word that only means a child.
_CHILD_WORD = r"(?:\b(?:chele|meye|bacha|shishu|baby|son|daughter|boy|girl|kid|child)\b|ছেলে|মেয়ে|বাচ্চা|শিশু)"
_AGE = r"\b(\d{1,2}) ?(?:bochor|years?|yrs?|y/o|বছর)"
_CHILD_ONLY = (r"\b(?:shishu|baby|infant|newborn|toddler|nobojatok)\b|শিশু|নবজাতক|বাচ্চা|\bbacha\b"
               r"|\b\d{1,2} ?(?:maser|masher|diner|months? old|days? old)\b|\b\d{1,2}[- ](?:month|day)[- ]old"
               r"|\d{1,2} ?(?:মাসের|দিনের)")

KEYWORDS: dict[str, str] = {
    "gynaecology": (r"pregnan|গর্ভবতী|অন্তঃসত্ত্বা|প্রেগন্যান্ট|প্রেগনেন্ট|পোয়াতি|মাসিক|পিরিয়ড|ঋতুস্রাব|সাদা স্রাব|স্রাব"
                    r"|\bperiods?\b|menstrua|\bmasik\b|white discharge|\bsrab\b|\bgyn|\bgaini\b|গাইনি"),
    "dermatology": (r"চুলকা|র‍্যাশ|র্যাশ|ফুসকুড়ি|লাল দানা|দানা|চর্ম|চামড়া|খোস পাঁচড়া|দাদ(?![াীিু])|একজিমা|ব্রণ|ছুলি"
                    r"|\bchulkani\b|\blal dana\b|\bdana\b|\bfuskuri|\bchamra|\bbron\b|\bkhos\b"
                    r"|\brash|\bitch|\bskin\b|eczema|\bacne\b|pimple|ringworm|fungal"),
    "orthopaedics": (r"হাড়|জয়েন্ট|গিরা|হাঁটু|কোমর|পিঠ|ঘাড়|মচকে|ভেঙে গেছে|ফ্র্যাকচার"
                     r"|\bhar\b|\bhaar\b|\bjoint|\bgira\b|\bhatu\b|\bkomor\b|\bpith\b|\bghar\b|\bmochke\b"
                     r"|\bbone|\bknee|\bback pain\b|\bneck pain\b|sprain|fractur|\bhip\b|arthrit"),
    "cardiology": (r"হৃদ|হার্ট|বুক ধড়ফড়|বুক ধরফর|ধড়ফড়|উচ্চ রক্তচাপ|প্রেশার"
                   r"|\bheart\b|\bhart\b|palpitat|dhorfor|dhorfhor|\bbp\b|blood pressure|hypertension|\bpressure\b"),
    "medicine": (r"জ্বর|কাশি|সর্দি|ঠান্ডা|ডায়াবেটিস|সুগার|দুর্বল|ডায়রিয়া|পাতলা পায়খানা|বমি|মাথা ব্যথা|পেট ব্যথা"
                 r"|\bjor\b|\bkashi\b|\bsordi\b|\bthanda\b|\bdurbol\b|\bbomi\b|\bmatha betha\b|\bpet betha\b"
                 r"|fever|cough|\bcold\b|\bflu\b|diabet|\bsugar\b|weak|diarrh|vomit|headache|dengue|typhoid"),
}
_COMPILED = {dept: re.compile(p) for dept, p in KEYWORDS.items()}
# "8 mash, baccha norche na": months of pregnancy (not "8 mash er", an 8-month-old) + the baby not moving.
_PREGNANCY_RE = re.compile(r"pregnan|গর্ভবতী|অন্তঃসত্ত্বা|প্রেগন্যান্ট|প্রেগনেন্ট|পোয়াতি|\bpete bacha\b|পেটে বাচ্চা"
                           r"|\b\d{1,2} ?mas\b(?! ?er)[^.।]*\bbacha (?:norche|nore|nadche|norachora)"
                           r"|[০-৯\d]{1,2} ?মাস(?!ের)[^.।]*বাচ্চা (?:নড়ছে|নড়াচড়া)")
_CHILD_WORD_RE, _AGE_RE, _CHILD_ONLY_RE = re.compile(_CHILD_WORD), re.compile(_AGE), re.compile(_CHILD_ONLY)

# Low mood, anxiety, mood swings, grief: the symptom agent's mental-health mode and Psychiatry. Self-harm is
# not here: redflags.py makes it an emergency first. Run on the lower-cased text and on normalize(text).
_MENTAL = (r"ডিপ্রেশন|ডিপ্রেসড|ডিপ্রেস|বিষণ্ণ|বিষন্ন|হতাশ|মন খারাপ|মন ভালো (?:নেই|না|থাকে না)"
           r"|কিছু(?:ই|তেই)? ভালো লাগে না|কিছুতেই (?:আনন্দ|মন বসে না)|একা একা লাগে|খুব একা লাগে|একাকী"
           r"|কান্না পায়|শুধু কাঁদি|দুশ্চিন্তা|উদ্বেগ|অস্থির লাগে|প্যানিক|মানসিক|মেজাজ (?:\S+\s+){0,3}?(?:ওঠানামা|খিটখিটে|বদলায়|পরিবর্তন)"
           r"|মুড (?:\S+\s+){0,3}?(?:সুইং|ওঠানামা|বদলায়)|বাইপোলার|বিপিডি|বর্ডারলাইন|ছেড়ে চলে যাবে(?:\S*)? (?:এই )?ভয়"
           r"|\bbpd\b|\bborderline personality|\bmeja[jz] (?:\S+ ){0,3}?(?:uthanama|othanama|kharap)|নিজেকে (?:মূল্যহীন|অপদার্থ|বোঝা) মনে হয়|কোনো আগ্রহ (?:পাই না|নেই)|শোক"
           r"|\bdepress|\bmon (?:kharap|valo nai|bhalo nai|valo na|bhalo na)\b|\bkichu(?: ?i)? (?:valo|bhalo) lage na\b"
           r"|\beka eka lage\b|\bkhub eka lage\b|\bhotash|\bkanna pay\b|\btension\b|\bdus?h?c?h?inta\b"
           r"|\banxi|\bpanic\b|\bmood ?swing|\bbipolar\b|\bmental\b|\bhopeless|\bworthless|\blonely\b"
           r"|\bempty inside\b|\bnothing makes me happy\b|\blost interest\b|\bgriev|\bfeel(?:ing)? (?:so |very )?(?:sad|low|down)\b")
_MENTAL_RE = re.compile(_MENTAL)


def is_mental_health(message: str) -> bool:
    """Low mood, anxiety, mood swings or grief in Bangla, Banglish or English."""
    return bool(_MENTAL_RE.search(message.lower()) or _MENTAL_RE.search(normalize(message)))


def is_child(message: str) -> bool:
    raw = message.lower().translate(_BN_DIGITS)
    for text in (raw, normalize(raw)):  # raw keeps "maser"; normalized turns "bacchar" into "bacha"
        if _CHILD_ONLY_RE.search(text):
            return True
        ages = [int(a) for a in _AGE_RE.findall(text)]
        if ages and _CHILD_WORD_RE.search(text) and min(ages) <= 12:
            return True
    return False


def detect(message: str) -> dict:
    """{"department": app id or None, "specialist": dataset specialist or None, "method": how it was decided}.

    Pregnancy and children are decided by rules first (the model has no paediatrics label). Then the
    trained model (department_model.py, 80% on held-out sentences against 56% for keywords), when it knows
    enough of the words; Banglish and unusual wording fall back to the keywords. A specialist the app has
    no doctor for (ENT, eye, dentist, surgery) gives department None with the specialist named.
    """
    raw = message.lower()
    latin = normalize(message)
    if _PREGNANCY_RE.search(raw) or _PREGNANCY_RE.search(latin):  # "pete bacha nore na" is not a child patient
        return {"department": "gynaecology", "specialist": None, "method": "rule"}
    if is_child(message):
        return {"department": "paediatrics", "specialist": None, "method": "rule"}
    if is_mental_health(message):  # the model has no psychiatry label
        return {"department": "psychiatry", "specialist": None, "method": "rule"}
    guess = department_model.predict(message)
    if guess:
        specialist, dept = guess
        return {"department": dept, "specialist": specialist, "method": "model"}
    return {"department": keyword_department(message), "specialist": None, "method": "keywords"}


def detect_department(message: str) -> str | None:
    """Return an app department id (medicine, cardiology, gynaecology, paediatrics, dermatology,
    orthopaedics, psychiatry) or None when nothing points anywhere."""
    return detect(message)["department"]


def keyword_department(message: str) -> str | None:
    """The keyword rules alone (also the baseline the model is compared with)."""
    raw = message.lower()
    latin = normalize(message)
    if _PREGNANCY_RE.search(raw) or _PREGNANCY_RE.search(latin):
        return "gynaecology"
    if is_child(message):
        return "paediatrics"
    for dept, pattern in _COMPILED.items():
        if pattern.search(raw) or pattern.search(latin):
            return dept
    return None
