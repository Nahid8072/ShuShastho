"""Red-flag rules for the symptom agent. They run before the AI and never wait for it.

Two levels:
- emergency: reply "call 999 now" at once; the AI is not asked. Self-harm is an emergency with its own
  reply (rule name "self_harm").
- urgent: the AI may answer, but the reply is at least "high" risk and urgent care ("see a doctor today").
  If the AI cannot answer, a fixed urgent reply is sent instead of an error.

Each rule is a tuple of regexes that must ALL match. There are two rule sets:
- Bangla script + English rules run on the lower-cased message.
- Banglish rules (romanised Bangla, mixed Bangla/English) run on banglish.normalize(message), where
  "BUKEEE byatha" has become "buke betha".
A match is dropped when it is negated ("বুকে ব্যথা নেই", "buke kono betha nai", "no chest pain"), except
for self-harm. Child danger signs follow WHO IMCI general danger signs; fast breathing alone is urgent.

The Bangla spellings come from real patient sentences (BUBT colloquial dataset, see ml/data/SOURCES.md);
the list is a draft that a doctor still has to review. backend/tests/test_redflags.py checks it against
that dataset, backend/tests/test_banglish.py checks the Banglish rules and negation.

Only literals, `re` and banglish.py here: ml/ scripts load this file without the backend's dependencies.
"""
import re

try:
    from .banglish import normalize
except ImportError:  # loaded as a plain file by ml/ scripts
    import importlib.util as _ilu
    from pathlib import Path as _Path
    _spec = _ilu.spec_from_file_location("banglish", _Path(__file__).with_name("banglish.py"))
    _mod = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    normalize = _mod.normalize

PREGNANT = r"প্রেগন্যান্ট|প্রেগনেন্ট|প্র্যাগনেন্ট|গর্ভবতী|অন্তঃসত্ত্বা|পোয়াতি|pregnan"
SUDDEN = r"হঠাৎ|হঠাত|suddenly"
CHILD = (r"বাচ্চা|শিশু|নবজাতক|ছেলে|মেয়ে|নাতি|নাতনি|baby|infant|child|toddler|newborn|my son|my daughter")
FEVER = r"জ্বর|fever|dengue|ডেঙ্গু"

EMERGENCY_RULES: dict[str, tuple[str, ...]] = {
    # Chest pain: any chest pain, as before ("বুকে অনেক ব্যথা", "বুক অনেক যন্ত্রণা", "বুকের মাঝে চাপ").
    "chest_pain": (r"chest pain|pain in (?:my |the )?chest|chest (?:is )?(?:hurts|hurting)|chest tightness|tight(?:ness)? in (?:my |the )?chest|বুক(?:ে|ের)?\s+(?:\S+\s+){0,2}?(?:ব্যথা|ব্যাথা|যন্ত্রণা|চাপ)",),
    "breathing": (r"trouble breathing|difficulty breathing|can'?t breathe|cannot breathe|not breathing|stopped breathing"
                  r"|short(?:ness)? of breath|breathless"
                  r"|শ্বাসকষ্ট|শ্বাস কষ্ট|শ্বাস নিতে|নিঃশ্বাস নিতে|শ্বাস বন্ধ|দম বন্ধ|দম নিতে (?:পারছ\S* না|কষ্ট)",),
    "unconscious": (r"unconscious|unresponsive|fainted|passed out"
                    r"|অজ্ঞান|অজ্ঞ্যান|জ্ঞান হার|জ্ঞ্যান হার|চেতনা হার|সাড়া দিচ্ছে না|সেন্সলেস",),
    "seizure": (r"seizure|convulsion|fitting|খিঁচুনি|খিচুনি|দাঁত লেগে|দাঁত চেপে|মৃগী",),
    "stroke_sudden": (SUDDEN, r"নাড়াতে পার(?:ছে|ছি|ে|ি) ?না|অবশ(?!্য)|কথা জড়িয়ে|মুখ (?:বেঁকে|বাঁকা)|পক্ষাঘাত|প্যারালাইসিস"
                              r"|paraly"
                              r"|can'?t move|numb|slurred|face (?:is )?droop"),
    "stroke_signs": (r"মুখ (?:বেঁকে|বাঁকা)|কথা জড়িয়ে (?:যা|আস)|এক পাশ অবশ|বোধ ?শক্তি নেই"
                     r"|অবশ হয়ে (?:গেছে|যাচ্ছে)|কোমায় (?:চলে )?গেছে|in a coma|went into (?:a )?coma"
                     r"|slurred speech|face (?:is )?drooping|one side (?:of (?:my|his|her) body )?(?:is )?numb",),
    "severe_bleeding": (r"severe bleeding|bleeding heavily|vomit\w* (?:up )?blood|blood in (?:my |the )?vomit"
                        r"|প্রচুর রক্ত|রক্তবমি|রক্ত বমি|বমির সাথে রক্ত|বমিতে রক্ত",),
    "pregnancy_danger": (PREGNANT, r"রক্ত (?:বের হচ্ছে|যাচ্ছে|পড়ছে|পরছে|ভাঙছে)|রক্তপাত হচ্ছে|পানি ভেঙ"
                                   r"|নড়াচড়া (?:বুঝতে পারছি না|টের পাচ্ছি না|নেই|করছে না|পাচ্ছি না)"
                                   r"|bleeding|baby (?:is )?not moving|water broke"),
    "pregnancy_severe_pain": (PREGNANT, r"পেট|stomach|abdomen|abdominal|belly",
                              r"প্রচণ্ড|প্রচন্ড|তীব্র|অসহ্য|সহ্য করতে পারছি না|severe|unbearable|terrible"),
    "pregnancy_vision_headache": (PREGNANT, r"মাথা|head", r"ঝাপসা|চোখে অন্ধকার|blurr?ed|blurry|vision"),
    "sudden_severe_headache": (SUDDEN, r"মাথা|head", r"প্রচণ্ড|প্রচন্ড|অসহ্য|তীব্র|worst|severe|terrible"),
    "sudden_headache_vomiting": (SUDDEN, r"মাথা|head", r"যন্ত্রণা|প্রচণ্ড|প্রচন্ড|অসহ্য|worst|severe", r"বমি|vomit"),
    "worst_headache": (r"worst headache|thunderclap|জীবনের সবচেয়ে (?:খারাপ|বেশি) মাথা",),
    "self_harm": (r"suicid|kill myself|end my life|want to die|self[- ]?harm|hurt myself|cut myself|don'?t want to live"
                  r"|overdos"
                  r"|আত্মহত্যা|আত্মহনন|মরে যেতে চাই|মরতে চাই|বাঁচতে চাই না|বেঁচে থাকতে চাই না|নিজেকে শেষ করে"
                  r"|নিজের ক্ষতি করতে|গলায় দড়ি|বিষ খে(?:য়ে|তে|লাম|য়েছি|য়েছে)",),
    # WHO IMCI general danger signs in a child (convulsions are caught by "seizure").
    "child_cannot_drink": (CHILD, r"দুধ (?:খাচ্ছে|টানছে|খেতে পারছে|টানতে পারছে) না|কিছুই খেতে পারছে না"
                                  r"|পানি(?:ও)? খেতে পারছে না"
                                  r"|can'?t (?:drink|breastfeed|feed)|unable to (?:drink|breastfeed|feed)"
                                  r"|not (?:drinking|feeding|breastfeeding) at all|won'?t drink anything"),
    "child_vomits_everything": (CHILD, r"যা খায় (?:সব|তাই) বমি|সব ?কিছু বমি|vomits everything|vomiting everything"
                                       r"|throws up everything|can'?t keep anything down"),
    "child_lethargic": (CHILD, r"নেতিয়ে (?:পড়েছে|গেছে)|জাগানো যাচ্ছে না|জাগছে না|ঝিমিয়ে পড়েছে|খুব ঘুম ?ঘুম"
                               r"|very sleepy|hard to wake|can'?t wake|won'?t wake|floppy|lethargic"),
    "child_chest_indrawing": (r"বুক (?:দেবে|ডেবে) যা|বুক ভেতরে ঢুকে|পাঁজর বসে|chest (?:in)?drawing"
                              r"|chest (?:is )?(?:sucking|pulling) in",),
    # IMCI: diarrhoea with a dehydration sign, fever with a stiff neck, bulging fontanelle, a rash that does
    # not fade when pressed, fever in a baby of 3 months or younger.
    "child_dehydration": (CHILD, r"পাতলা পায়খানা|ডায়রিয়া|বমি|diarrh|vomit",
                          r"চোখ (?:গর্তে )?বসে|চামড়া টানলে (?:আস্তে|ধীরে)|sunken eyes|skin pinch goes back slowly"),
    "fever_stiff_neck": (FEVER, r"ঘাড় শক্ত|stiff neck|neck (?:is )?stiff"),
    "bulging_fontanelle": (r"মাথার তালু ফুলে|bulging (?:soft spot|fontanelle)",),
    "rash_not_fading": (r"চাপ দিলেও (?:\S+\s+){0,2}?(?:যায় না|মিলায় না)|does(?:n'?t| not) fade when (?:you )?press",),
    "infant_fever": (r"\b[0-3] ?(?:mash? ?er|maser|masher|months? old|month[- ]old)|[০-৩] ?মাসের|নবজাতক|newborn",
                     FEVER + r"|\bjor\b|\bjwor\b"),
    "baby_not_moving": (CHILD, r"নড়ছে না|নড়াচড়া (?:কম|করছে না|নেই|করে না)|not moving"),
    # DGHS dengue guideline p.32 (ml/guidelines/dengue_rules.json): fever with a danger sign -> hospital now.
    # Red spots on the skin are left as urgent (dengue_skin_spots): patients call any dengue rash "লাল দাগ".
    "dengue_danger": (FEVER, r"মাড়ি (?:থেকে|দিয়ে) রক্ত|দাঁতের গোড়া (?:থেকে|দিয়ে) রক্ত|নাক (?:থেকে|দিয়ে) রক্ত"
                             r"|কালো পায়খানা|পায়খানা কালো|বার ?বার বমি|কিছুই? খেতে পারছ\S* না|পানি(?:ও)? খেতে পারছ\S* না"
                             r"|পেটে (?:প্রচণ্ড|প্রচন্ড|খুব|তীব্র) ব্যথা|হাত[- ]?পা ঠান্ডা|দাঁড়ালে মাথা ঘোর|উঠলে মাথা ঘুর"
                             r"|অসংলগ্ন কথা|ঝিমিয়ে পড়|প্রস্রাব (?:হচ্ছে|হয়) না|প্রস্রাব হয়নি|মাসিকে অনেক রক্ত|অতিরিক্ত মাসিক"
                             r"|bleeding gums|nose ?bleed|black stool|keep vomiting|vomiting again|can'?t keep (?:anything|fluids) down"
                             r"|cold (?:and clammy )?(?:hands|feet)|dizzy (?:when|on) standing|no urine"),
    # WHO 2013: pregnancy with fever and too weak to get out of bed; fluid leaking (CDC).
    "pregnancy_fever_weak": (PREGNANT, FEVER, r"বিছানা থেকে উঠতে পারছি না|can'?t get out of bed"),
    "pregnancy_fluid": (PREGNANT, r"পানি (?:যাচ্ছে|ভাঙছে)|fluid (?:is )?leaking|leaking fluid"),
}

URGENT_RULES: dict[str, tuple[str, ...]] = {
    "coughing_blood": (r"কাশি|কফ|cough|sputum|phlegm", r"রক্ত(?!(?:ের|ে)?\s*(?:পরীক্ষা|টেস্ট|চাপ|সুগার))|blood(?! (?:test|pressure|sugar))"),
    "bleeding_wont_stop": (r"রক্ত|bleed", r"থামছে ?ই? ?না|থামে না|বন্ধ হয় না|বন্ধ হচ্ছে না|বন্ধ হতে চায় না"
                                         r"|won'?t stop|doesn'?t stop|not stopping"),
    "child_watery_diarrhoea": (r"বাচ্চা|নাতনি|নাতি|শিশু|baby|child", r"পাতলা পায়খানা|diarrh", r"পানির মত|watery"),
    "child_fast_breathing": (CHILD, r"দ্রুত শ্বাস|ঘন ঘন শ্বাস|শ্বাস (?:খুব )?(?:দ্রুত|ঘন ঘন)|fast breathing|breathing (?:very )?(?:fast|quickly|rapidly)"
                                    r"|rapid breathing"),
    "no_urine": (r"প্রস্রাব করে না|প্রস্রাব করছে না|প্রস্রাব হচ্ছে না|প্রস্রাব বন্ধ|প্রস্রাবের চাপও নাকি আসে নি"
                 r"|no urine|not passing urine|haven'?t (?:urinated|peed)",),
    "severe_abdominal_pain": (r"পেট|stomach|abdomen|abdominal|belly",
                              r"সহ্য করার মত না|সহ্য করতে পারছি না|অসহ্য|unbearable"),
    "blood_in_stool": (r"রক্তাক্ত (?:মল|পায়খানা|ডায়রিয়া)|(?:পায়খানা|মল)(?:র|ের)? (?:সাথে|সঙ্গে|দিয়ে) রক্ত"
                       r"|blood in (?:my |the )?(?:stool|poo)|bloody (?:stool|diarrh)",),
    "heavy_bleeding": (r"অতিরিক্ত রক্তপাত|নাভি (?:থেকে|দিয়ে) রক্ত|heavy bleeding|bleeding from (?:the )?(?:navel|belly button)",),
    "speech_difficulty": (r"কথা বলতে (?:অসুবিধা|সমস্যা)|trouble speaking|difficulty speaking",),
    # WHO mhGAP: psychosis (voices, believing others want to harm them) needs a doctor soon, not a booking weeks away.
    "psychosis": (r"কানে (?:\S+\s+){0,2}?(?:কথা|আওয়াজ|গলা|কণ্ঠ) শুন|কেউ (?:আমাকে )?মেরে ফেলবে|সবাই আমার ক্ষতি করতে চায়"
                  r"|hear(?:ing)? voices|voices (?:in my head|tell(?:ing)? me)|(?:someone|people) (?:is |are )?(?:trying|going) to kill me"
                  r"|seeing things (?:that )?(?:aren'?t|are not) there",),
    # Dengue guideline: red spots with fever (the AI asks if they fade when pressed), Group B warning signs
    # (p.27), and risk groups that need a doctor even without warning signs (p.25).
    "dengue_skin_spots": (FEVER, r"লাল (?:লাল )?দাগ|লাল ছোপ|red spots|red patches"),
    "dengue_group_b": (FEVER, r"জ্বর কমার পর (?:আরও )?খারাপ|প্রস্রাবে রক্ত|প্রস্রাব কালচে|অস্থির লাগছে"
                              r"|worse after (?:the )?fever|blood in (?:the |my )?urine|dark urine"),
    "dengue_risk_group": (FEVER, r"ডায়াবেটিস|সুগার আছে|উচ্চ রক্তচাপ|প্রেসার আছে|হার্টের (?:সমস্যা|রোগ)|কিডনির (?:সমস্যা|রোগ)"
                                 r"|একা থাকি|হাসপাতাল (?:অনেক )?দূরে|বয়স্ক|diabet|high blood pressure|hypertension"
                                 r"|heart (?:disease|problem|failure)|kidney (?:disease|problem|failure)|live alone"
                                 r"|far from (?:a |the )?hospital|elderly"),
    # WHO 2013: in pregnancy, fever, belly pain, swelling or feeling ill -> see a doctor soon.
    "pregnancy_see_doctor": (PREGNANT, r"জ্বর|পেটে ব্যথা|পেট ব্যথা|ফুলে (?:গেছে|যাচ্ছে)|fever|abdominal pain|stomach pain|swollen|swelling"),
    # IMCI: stridor; young infant with yellow palms/soles or a red/pus navel.
    "child_stridor": (CHILD, r"শাঁ শাঁ শব্দ|stridor"),
    "infant_jaundice_navel": (CHILD, r"তালু হলুদ|নাভি (?:থেকে পুঁজ|লাল)|yellow (?:palms|soles)|navel (?:is )?(?:red|pus)"),
}

# Banglish rules run on normalize(text): canonical spellings from banglish.VARIANTS (buke, betha, shash,
# kosto, ojnan, rokto, khichuni, jor, bacha, pet, bomi, pregnant, hothat, obosh, nai, ...). Bangla words
# are kept by the normaliser, so mixed sentences ("buke pain", "বুকে pain") are caught here too.
B_CHILD = r"\b(?:bacha|shishu|chele|meye|baby|nati|natni|child)\b|বাচ্চা|শিশু|ছেলে|মেয়ে"
B_PREGNANT = r"\bpregnant\b|\bpete bacha\b"
B_HOTHAT = r"\bhothat\b|হঠাৎ|suddenly"
B_JOR = r"\bjor\b|\bfever\b|\bdengue\b|জ্বর"
B_SEVERE = r"\b(?:khub|onek|beshi|tibro|prochondo|prochondo|osojo|ashojo|osohjo|asojo)\b|severe|unbearable"
B_ROKTO = r"\brokto\b(?! (?:porikkha|porikha|porikkhar|test|chap|sugar|pressure))"

BANGLISH_EMERGENCY: dict[str, tuple[str, ...]] = {
    # Python's \b does not work after Bangla vowel signs, so it is used on Latin words only.
    "chest_pain": (r"(?:\b(?:buke|chest)|বুকে|বুক)(?: e)? (?:\S+ ){0,2}?(?:(?:betha|pain|chap|pressure|jontrona)\b|ব্যথা|ব্যাথা)",),
    "breathing": (r"\b(?:shash|nishash) (?:\S+ ){0,2}?kosto\b|\b(?:shash|shas|swas|sas)h?kosto\b|\bshash nite\b"
                  r"|\bshash bondho\b|\bdom bondho\b|\bdom nite (?:parche|kosto)\b|\bbreathing (?:problem|kosto)\b",),
    "unconscious": (r"\bojnan\b|\b(?:gyan|gan|jnan) har|\bsen[cs]e?les\b|\bbehu[sh]+\b|\bsara diche na\b",),
    "seizure": (r"\bkhichuni\b|\bdat lege\b|\bdat chepe\b|\bm[ie]rgi\b|\bmrigi\b",),
    "stroke_sudden": (B_HOTHAT, r"\bobosh\b|\bparaly|\bmukh (?:\S+ )?beke\b|\bkotha jorie\b|\bnarate parche na\b"
                                r"|\bnarate pari na\b"),
    "stroke_signs": (r"\bmukh (?:\S+ )?beke (?:gese|jacche)\b|\bkotha jorie (?:jacche|ase|asche|gese)\b"
                     r"|\bek pa[sh]+ obosh\b|\b(?:hat|pa|shorir|sorir) (?:\S+ )?obosh hoye (?:gese|jacche)\b",),
    "severe_bleeding": (r"\bprochur rokto\b|\brokto ?bomi\b|\bbomi(?:r|te)?(?: sathe| diye)? rokto\b"
                        r"|\bonek rokto (?:porche|jacche|ber hoche|beroche)\b",),
    "pregnancy_danger": (B_PREGNANT, r"\brokto (?:porche|jacche|ber hoche|beroche|jay)\b|\bbleeding\b"
                                     r"|\bpani (?:venge|bhenge|bhangse|vangse)\b"
                                     r"|\bnorachora (?:nai|kom|korche na|bujhte parchi na)\b|\bnorche na\b"),
    "pregnancy_severe_pain": (B_PREGNANT, r"\bpet[e]?\b|\bpete\b|\bbelly\b|\bstomach\b", r"\bbetha\b|\bpain\b", B_SEVERE),
    "pregnancy_vision_headache": (B_PREGNANT, r"\bmatha\b|\bhead", r"\bjhap?sh?a\b|\bjhapsa\b|\bblurr?"),
    "sudden_severe_headache": (B_HOTHAT, r"\bmatha\b|\bhead", B_SEVERE),
    "self_harm": (r"\batmohotya\b|\bmore jete chai\b|\bmorte chai\b|\bbachte chai na\b|\bbenche thakte chai na\b"
                  r"|\bnijeke shesh\b|\bnijer khoti\b|\bhat kat(?:chi|bo|si|lam)\b|\bgolay dori\b|\bbish khe",),
    "child_cannot_drink": (B_CHILD, r"\bdudh (?:\S+ )?(?:khete parche na|khache na|tanche na|tante parche na)\b"
                                    r"|\bpani(?: o)? khete parche na\b|\bkichui khete parche na\b|\bkichu khete parche na\b"),
    "child_vomits_everything": (B_CHILD, r"\bja khay (?:s?h?ob|tai) bomi|\bs?h?ob ?kichu bomi"),
    "child_lethargic": (B_CHILD, r"\bneti\w* (?:porche|gese|poreche)\b|\bjagano jacche na\b|\bjagche na\b"
                                 r"|\bjhimie|\bjhimiye|\bghum ghum\b"),
    "child_chest_indrawing": (r"\bbuke de[bv]e ja|\bbuke? (?:\S+ )?(?:bhitore|vitore|bhetore|vetore) dhuke|\bpajor bose",),
    "child_dehydration": (B_CHILD, r"\bpatla pa[iy]?e?khana\b|\bdiarr?h|\bbomi\b", r"\bchokh bose\b|\bchamra tanle (?:aste|dhire)"),
    "fever_stiff_neck": (B_JOR, r"\bghar shokto\b|\bghar nara?te parche na\b"),
    "bulging_fontanelle": (r"\bmathar talu fule",),
    "rash_not_fading": (r"\bchap dileo (?:\S+ ){0,2}?(?:jay|milay) na\b",),
    "baby_not_moving": (B_CHILD, r"\b(?:norche|nore|nadche|nodche) na\b|\bnorachora (?:kom|nai|kore na|korche na)\b"
                                 r"|\bnara ?chara kore na\b"),
    "dengue_danger": (B_JOR, r"\bm?a[rd]h?i (?:theke|diye) rokto\b|\bdater gora (?:theke|diye) rokto\b|\bnak (?:theke|diye) rokto\b"
                             r"|\bkalo pa[iy]?e?khana\b|\bpa[iy]?e?khana kalo\b|\bbar ?bar bomi\b|\bkichui? khete pari?(?:che)? ?na\b"
                             r"|\bpani(?: o)? khete pari?(?:che)? ?na\b|\bpete? (?:e )?(?:prochondo|khub|onek|tibro) betha\b"
                             r"|\bha+t pa (?:\S+ )?thanda\b|\b(?:darale|uthle) matha ghu?o?re?\b|\b(?:darale|uthle) matha ghur"
                             r"|\bpr?o[sh]+r?ab (?:hoche na|hoy na|hoy nai|hoyni|hoy ni)\b|\bpesab hoche na\b"
                             r"|\bmasik e onek rokto\b|\bolpo hush\b|\bjhimie|\bjhimiye"),
    "pregnancy_fever_weak": (B_PREGNANT, B_JOR, r"\bbichana theke uthte par"),
    "pregnancy_fluid": (B_PREGNANT, r"\bpani (?:jacche|bhangche|vangche|venge|bhenge)\b"),
}

BANGLISH_URGENT: dict[str, tuple[str, ...]] = {
    "coughing_blood": (r"\b(?:kashi|kash|kof|cough)", B_ROKTO),
    "bleeding_wont_stop": (B_ROKTO, r"\b(?:thamche|thame) na\b|\bbondho (?:hoche|hoy) na\b"),
    "child_watery_diarrhoea": (B_CHILD, r"\bpatla pa[iy]?e?khana\b|\bdiarr?h", r"\bpanir moto\b|\bpanir moton\b|\bwatery\b"),
    "child_fast_breathing": (B_CHILD, r"\b(?:ghono ghono|druto|taratari|joldi joldi) shash\b|\bshash (?:khub )?(?:druto|ghono ghono|taratari)\b"),
    "severe_abdominal_pain": (r"\bpet[e]?\b|\bpete\b", r"\b(?:sojo|soho|sojho) korte parche na\b|\bosojo\b|\bashojo\b|\bosohjo\b"),
    "blood_in_stool": (r"\bpa[iy]?e?khana(?:r)? (?:sathe|diye) rokto\b|\brokto pa[iy]?e?khana\b",),
    "dengue_skin_spots": (B_JOR, r"\blal (?:lal )?(?:dag|chop)\b"),
    "dengue_group_b": (B_JOR, r"\bjor komar por (?:aro )?kharap|\bpr?o[sh]+r?abe rokto\b|\bprosrab kalche\b|\bosthir lag"),
    "dengue_risk_group": (B_JOR, r"\bsugar ache\b|\bdiabetes\b|\bhigh pressure\b|\bpres+ar beshi\b|\bpressure beshi\b"
                                 r"|\bharter somossa\b|\bheart problem\b|\bkidney (?:somossa|problem)\b|\beka thaki\b"
                                 r"|\bhospital onek dure\b|\bboyosko\b|\bbriddho\b"),
    "pregnancy_see_doctor": (B_PREGNANT, r"\bjor\b|\bpete? (?:e )?betha\b|\bfule (?:gese|jacche)\b|\bfula\b|\bs?h?or[ie]r kharap"),
    "child_stridor": (B_CHILD, r"\bsha sha shobdo\b"),
    "infant_jaundice_navel": (B_CHILD, r"\btalu holud\b|\bnabhi (?:theke puj|lal)\b"),
    "psychosis": (r"\bkane (?:\S+ ){0,2}?(?:kotha|awaj|awaz|aoyaj|gola) shun|\bkeu (?:amake )?mere felbe\b"
                  r"|\bshobai amar khoti korte chay\b",),
}

NO_NEGATION = {"self_harm"}  # "bachte chai na" contains a negation but is the warning itself

# Negation right after a match: "ব্যথা নেই", "betha hoy na", "kono betha nai", "rokto pore na". Only these
# helper verbs may stand between: "shash nite parche na" (can't breathe) must stay a red flag.
_FILLER_BN = r"(?:হয়|হচ্ছে|আছে|তো|আর|এখন|কোনো|কোন|পড়ে|পড়ছে|যায়|যাচ্ছে|আসে|আসছে|করে|করছে|লাগে|লাগছে)"
_FILLER_LAT = (r"(?:hoy|hoche|ache|to|ar|r|ekhon|kono|pore|pori|porche|jay|jacche|ase|ashe|asche|ashche|kore|korche"
               r"|lage|lagche)")
_END = r"(?=\s*(?:$|[,.।!?;:]|কিন্তু|তবে|আর|এখন|but|kintu|tobe|ar|ekhon|and))"
_NEG_AFTER = re.compile(
    rf"\s*(?:{_FILLER_BN}\s+|{_FILLER_LAT}\s+){{0,2}}"
    rf"(?:(?:নেই|নাই|হয়নি|nai|ni|hoyni|hoini)(?=\s|$|[,.।!?;:])|(?:না|na){_END})")
# Negation right before (English): "no chest pain", "I don't have chest pain".
_NEG_BEFORE = re.compile(r"(?:\bno|\bwithout|\bnever had|\bdenies|\bdon'?t have|\bdo not have|\bdoesn'?t have"
                         r"|\bdoes not have|\bdidn'?t have|\bhaven'?t had|\bnot having)\s+(?:any\s+)?$")


def _compile(rules: dict[str, tuple[str, ...]]) -> dict[str, list[re.Pattern]]:
    return {name: [re.compile(p) for p in parts] for name, parts in rules.items()}


_COMPILED = {
    "emergency": (_compile(EMERGENCY_RULES), _compile(BANGLISH_EMERGENCY)),
    "urgent": (_compile(URGENT_RULES), _compile(BANGLISH_URGENT)),
}


def _negated(text: str, m: re.Match) -> bool:
    return bool(_NEG_AFTER.match(text, m.end()) or _NEG_BEFORE.search(text[:m.start()]))


def _part_matches(pattern: re.Pattern, text: str, check_negation: bool) -> bool:
    for m in pattern.finditer(text):
        if not check_negation or not _negated(text, m):
            return True
    return False


def _hits(rules: dict[str, list[re.Pattern]], text: str) -> list[str]:
    return [name for name, parts in rules.items()
            if all(_part_matches(p, text, name not in NO_NEGATION) for p in parts)]


def classify(message: str) -> tuple[str | None, list[str]]:
    """Return ("emergency" | "urgent" | None, names of the rules that matched)."""
    raw = message.lower()
    latin = normalize(message)
    for level in ("emergency", "urgent"):
        script_rules, banglish_rules = _COMPILED[level]
        hits = _hits(script_rules, raw)
        hits += [h for h in _hits(banglish_rules, latin) if h not in hits]
        if hits:
            return level, hits
    return None, []
