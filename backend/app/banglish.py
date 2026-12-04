"""Normaliser for Banglish (Bangla written in Latin letters), so one rule matches many spellings.

"Amar BUKEEE byatha!!" -> "amar buke betha". Steps: lower-case, punctuation to spaces, runs of the same
letter collapsed to one ("bethaaa" -> "betha", "oggan" -> "ogan"), then each word mapped to one spelling
from VARIANTS. Clause punctuation stays as a "," word, apostrophes go ("don't" -> "dont"), so rules
written for this text use the collapsed spelling ("osojo", "hoche"). Bangla script is left as it is. Run English rules on the raw text: collapsing would turn "bleeding" into "bleding". Only literals and `re`, so ml/ scripts can load it too.
"""
import re

# canonical spelling -> other spellings seen in chats (written here after collapsing repeated letters).
VARIANTS: dict[str, tuple[str, ...]] = {
    "betha": ("batha", "byatha", "bytha", "betah", "bedona", "bedna", "vetha", "beth", "biatha"),
    "buke": ("buk", "bukay", "bukhe", "buker", "bukea"),
    "shash": ("shas", "sash", "sas", "swas", "swash", "shwas", "shwash", "nishash", "nisash", "nishshash",
              "nissash", "nisshash", "nishwas", "nisas"),
    "kosto": ("kashto", "koshto", "kasto", "kostho", "koshtho", "kosht", "kost", "kashta"),
    "ojnan": ("ajnan", "ogan", "ojan", "agyan", "ogyan", "ojgan", "ojnyan", "ajan", "oggyan", "ognan"),
    "rokto": ("rakto", "rokhto", "roktho", "rkto", "rokt"),
    "khichuni": ("khinchuni", "khichni", "khicuni", "kichuni", "khicuni", "khinchni", "khichuni", "khichunee"),
    "jor": ("jwor", "jwar", "jhor"),
    "bacha": ("bachcha", "bacca", "bacha", "bachha", "bachchha", "bachchar", "bachar", "bacchar"),
    "pet": ("payt", "peth"),
    "bomi": ("vomi", "bomit", "bomee"),
    "pregnant": ("pregnent", "prognant", "pregnet", "preg", "gorvoboti", "gorbhoboti", "gorvobotI", "gorbhobati",
                 "gorvobati", "pregnency", "pregnancy"),
    "hothat": ("hotat", "hothath", "hotath", "hatat", "hotad", "hothad", "hothaat", "hatath", "hothathi"),
    "obosh": ("obos", "abosh", "obosho", "abos", "obosh"),
    "nai": ("nei", "nae", "nay", "naai", "nahi"),
    "chulkani": ("chulkay", "culkani", "chulkai", "chulkaye", "chulkacche", "chulkache", "culkay"),
    "atmohotya": ("atohota", "atmohota", "atmohotta", "attohotta", "atohotha", "atmohatta", "attohottha",
                  "atmohatya", "atohatya"),
    "matha": ("mata", "mathay", "mathae"),
    "mukh": ("muk", "mukh", "mokh"),
    "beke": ("baka", "beka", "benke", "bekay"),
    "kotha": ("kota", "kothha"),
    "jorie": ("joria", "jorie", "joriye", "joraye", "jorai", "jorae"),
    "gese": ("geche", "gechhe", "gache", "gse", "gesay", "gelo"),
    "parche": ("parse", "parchhe", "parcche", "parchena", "parchi", "parsi", "parcchi"),
    "na": ("naa", "nah"),
    "chele": ("cheley", "chelee", "sele", "cheler"),
    "meye": ("meye", "maye", "maiya", "mey", "meyer", "mayer"),
    "bochor": ("bochor", "bochorer", "bochhor", "bosor", "bosorer", "bochhorer", "bocor", "bocorer"),
    "mas": ("maser", "mash", "masher"),
    "shishu": ("sishu", "shisu", "shishur", "sisu"),
    "dudh": ("dud", "dudh", "doodh"),
    "khete": ("khaite", "khete", "kheite"),
    "pani": ("pane", "paani"),
    "dana": ("dhana", "danna"),
    "lal": ("laal",),
    "porche": ("porse", "porchhe", "porce", "poroche"),
    "jacche": ("jasse", "jache", "jachhe", "jaitese", "jaitese"),
    "khub": ("khoob", "kub"),
    "beshi": ("besi", "bes", "besh"),
}

_APOSTROPHE = re.compile(r"['’`]")
_CLAUSE = re.compile(r"[,.;:।!?\n]+")  # kept as " , " so "betha nai, kintu" still ends a clause
_PUNCT = re.compile(r"[^\w\s,ঀ-৿]+")
_REPEAT = re.compile(r"([a-z])\1+")


def _collapse(word: str) -> str:
    return _REPEAT.sub(r"\1", word)


_LOOKUP: dict[str, str] = {}
for _canon, _others in VARIANTS.items():
    for _w in (_canon, *_others):
        _LOOKUP.setdefault(_collapse(_w.lower()), _canon)


def normalize(text: str) -> str:
    """Lower-case, strip punctuation, collapse repeated letters and map Banglish spellings to one form."""
    text = _APOSTROPHE.sub("", text.lower())             # "don't" -> "dont"
    text = _PUNCT.sub(" ", _CLAUSE.sub(" , ", text))
    words = " ".join(text.split()).strip(" ,").split()
    out = []
    for w in words:
        if w == "," and out and out[-1] == ",":
            continue
        if re.fullmatch(r"[a-z]+", w):
            w = _collapse(w)
            w = _LOOKUP.get(w, w)
        out.append(w)
    return " ".join(out)
