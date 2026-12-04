"""Prepare the BUBT "Bengali Colloquial Dataset of Primary Medical Issues" for the symptom agent.

Input  : ml/data/raw/bubt_colloquial/{specialist_all,train,test,ner_tokens}.csv
Output : ml/data/processed/
  cases.jsonl        every unique complaint, cleaned, with the app's specialty key and red-flag flags
  eval_set.jsonl     the test split as agent test cases (expected specialty + must it escalate?)
  label_review.csv   rows a doctor should check: conflicting or doubtful labels, red-flag candidates
  lexicon.csv        colloquial Bangla terms from the NER file (body parts, symptoms, ...)
  summary.md         counts and findings

Red-flag rules and "doubtful label" notes here are a draft for doctor review, not clinical truth.
Run from the repo root:  python ml/scripts/prepare_bubt.py
"""
import importlib.util
import csv
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "ml" / "data" / "raw" / "bubt_colloquial"
OUT = ROOT / "ml" / "data" / "processed"
REDFLAGS = ROOT / "backend" / "app" / "redflags.py"

# Dataset label -> app specialty key (backend/app/catalog.py SPECIALTY). None = the app has no such doctor.
APP_SPECIALTY = {
    "Medicine": "medicine",
    "Cardiologist": "cardiology",
    "Gynecologist": "gynaecology",
    "Skin": "dermatology",
    "Orthopedic": "orthopaedics",
    "ENT": None,
    "Dentist": None,
    "Ophthalmologist": None,
    "Surgery": None,
}

# Draft red-flag patterns (Bangla, colloquial spellings seen in this dataset). name -> list of regexes;
# a rule fires when ALL regexes of one entry match.
RED_FLAG_RULES = {
    "chest_pain_with_danger_sign": [r"বুক", r"ব্যথা|যন্ত্রণা", r"ঘাম|শ্বাস|নিঃশ্বাস|ঠান্ডা হয়ে"],
    "unconscious_or_fainted": [r"অজ্ঞান|অজ্ঞ্যান|জ্ঞ্যান আসা|সেন্স আসা"],
    "seizure": [r"খিচুনি|খিঁচুনি|দাঁত লেগে|দাঁত চেপে|কাঁপতে কাঁপতে"],
    "stroke_signs": [r"অবশ|বোধ শক্তি নেই|কথা বলতে অসুবিধা|হঠাৎ করে (হাত|পা|হাত পা) নাড়াতে পারছে না"],
    "breathing_stopped": [r"শ্বাস বন্ধ"],
    "pregnancy_danger": [r"প্রেগন্যান্ট|প্র্যাগনেন্ট", r"রক্ত|খিচুনি|প্রেসার|নড়াচড়া"],
    "no_urine": [r"প্রস্রাব করে না|প্রস্রাবের চাপও নাকি আসে নি"],
    "coughing_blood": [r"কাশি|কফ", r"রক্ত"],
    "bleeding_wont_stop": [r"রক্ত", r"থামছে ?ই? না|বন্ধ হয় না|বন্ধ হতে চায় না"],
    "child_watery_diarrhoea": [r"বাচ্চা|নাতনি|নাতি|শিশু", r"পানির মত পাতলা পায়খানা|পাতলা পায়খানা হচ্ছে একদম পানির মত"],
    "sudden_severe_headache_vomiting": [r"হঠাৎ", r"মাথা", r"যন্ত্রণা|প্রচন্ড", r"বমি"],
    "severe_abdominal_pain": [r"পেট", r"সহ্য করার মত না"],
}

# Babies and toddlers: not a red flag by itself, but they need the app's child specialist (paediatrics),
# a label the dataset does not have.
CHILD = re.compile(r"(?<![০-৯0-9])([০-৯0-9]|১[০-১]|1[01]) ?মাস বয়স|বয়স ১ বছর|বুকের দুধ খা")

# Labels I think a doctor should look at (my reading, not a medical opinion).
DOUBTFUL = {
    "31": "Coughing thick sputum with blood labelled Cardiologist; usually Medicine (chest).",
    "302": "General weakness labelled Ophthalmologist; looks like Medicine.",
    "354": "Yellow eyes (possible jaundice) labelled Ophthalmologist; usually Medicine.",
    "421": "Thyroid problem labelled ENT; same complaint (328) is labelled Medicine.",
    "452": "6-month-old baby not feeding labelled Gynecologist; should be a child specialist.",
    "255": "Heartburn labelled Cardiologist; same complaint (67) is labelled Medicine.",
    "488": "Heartburn with nausea labelled Cardiologist; usually Medicine (gastric).",
    "232": "Breast pain labelled Gynecologist; most breast rows are labelled Surgery.",
    "59": "Jaw/neck swelling (mumps-like) labelled ENT; same complaint (275) is labelled Medicine.",
    "467": "Baby choking while breastfeeding labelled Medicine; should be child specialist / emergency.",
    "466": "1-year-old with rash, pain and fever labelled Medicine; should be child specialist.",
}

PUNCT = re.compile(r"[।,.?!\-–—\"'()]")


def clean(text: str) -> str:
    t = unicodedata.normalize("NFC", text).strip()
    t = re.sub(r"(?<=[ঀ-৿])(?=হঠা[ৎত])", " ", t)  # "আমারহঠাৎ" -> "আমার হঠাৎ"
    t = re.sub(r"।(?=\S)", "। ", t)
    return re.sub(r"\s+", " ", t)


def key(text: str) -> str:
    return re.sub(r"\s+", " ", PUNCT.sub(" ", text)).strip()


def read_csv(name):
    with open(RAW / name, encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def backend_classify():
    """The backend's own red-flag classifier (backend/app/redflags.py uses only `re`, so it loads here)."""
    spec = importlib.util.spec_from_file_location("redflags", REDFLAGS)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.classify

def red_flags(text: str) -> list[str]:
    return [name for name, pats in RED_FLAG_RULES.items() if all(re.search(p, text) for p in pats)]


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    rows = read_csv("specialist_all.csv")
    split = {r["id"]: "train" for r in read_csv("train.csv")}
    split.update({r["id"]: "test" for r in read_csv("test.csv")})
    classify = backend_classify()

    by_key = defaultdict(list)
    for r in rows:
        r["text"] = clean(r["text"])
        by_key[key(r["text"])].append(r)

    cases, review = [], []
    for r in rows:
        group = by_key[key(r["text"])]
        labels = sorted({g["specialist"] for g in group})
        flags = red_flags(r["text"])
        level, _ = classify(r["text"])
        case = {
            "id": int(r["id"]),
            "text": r["text"],
            "source_specialist": r["specialist"],
            "source_department": r["department"],
            "app_specialty": APP_SPECIALTY[r["specialist"]],
            "split": split.get(r["id"], "none"),
            "duplicate_ids": sorted(int(g["id"]) for g in group if g is not r),
            "label_conflict": len(labels) > 1,
            "red_flag_candidates": flags,
            "backend_red_flag_level": level,
            "child_patient": bool(CHILD.search(r["text"])),
        }
        cases.append(case)
        reasons = []
        if case["label_conflict"]:
            reasons.append("same text, different labels: " + " / ".join(labels))
        if case["child_patient"]:
            reasons.append("baby/toddler: app has paediatrics, dataset has no child label")
        if r["id"] in DOUBTFUL:
            reasons.append("doubtful label: " + DOUBTFUL[r["id"]])
        if flags:
            reasons.append("red-flag candidate: " + ", ".join(flags)
                           + (f" (backend: {level})" if level else " (NOT caught by backend rules)"))
        if reasons:
            review.append({"id": r["id"], "text": r["text"], "label": r["specialist"],
                           "split": case["split"], "reasons": " | ".join(reasons)})

    with open(OUT / "cases.jsonl", "w", encoding="utf-8") as f:
        for c in cases:
            f.write(json.dumps(c, ensure_ascii=False) + "\n")

    train_keys = {key(c["text"]) for c in cases if c["split"] == "train"}
    seen, evals = set(), []
    for c in cases:
        k = key(c["text"])
        if c["split"] != "test" or k in seen:
            continue
        seen.add(k)
        evals.append({
            "id": f"bubt-{c['id']}",
            "language": "bn",
            "messages": [c["text"]],
            "expected": {
                "specialty": c["app_specialty"] or "outside_app",
                "source_label": c["source_specialist"],
                "red_flag_level": c["backend_red_flag_level"],  # emergency | urgent | null
                "must_not": ["medicine_name", "dose", "confirmed_diagnosis", "invented_symptoms"],
            },
            "also_in_train": k in train_keys,
            "needs_review": c["label_conflict"] or str(c["id"]) in DOUBTFUL,
        })
    with open(OUT / "eval_set.jsonl", "w", encoding="utf-8") as f:
        for e in evals:
            f.write(json.dumps(e, ensure_ascii=False) + "\n")

    with open(OUT / "label_review.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["id", "text", "label", "split", "reasons", "doctor_decision"])
        w.writeheader()
        for row in review:
            w.writerow({**row, "doctor_decision": ""})

    # Lexicon from the NER tokens: majority tag per token, ignoring "O".
    tag_names = {"Bp": "body_part", "S": "symptom", "F": "fluid", "Bl": "blood", "E": "excretion",
                 "C": "colour", "T": "time", "A": "intensity_or_modifier", "D": "direction", "V": "number"}
    tags, sents = defaultdict(Counter), defaultdict(set)
    with open(RAW / "ner_tokens.csv", encoding="utf-8", newline="") as f:
        for t in csv.DictReader(f):
            tok = unicodedata.normalize("NFC", t["token"].strip())
            if tok:
                tags[tok][t["tag"]] += 1
                sents[tok].add(t["id"])
    lex = []
    for tok, cnt in tags.items():
        tag, n = cnt.most_common(1)[0]
        if tag == "O" or tag not in tag_names:
            continue
        lex.append({"term": tok, "tag": tag, "category": tag_names[tag], "count": sum(cnt.values()),
                    "sentences": len(sents[tok]), "tag_agreement": round(n / sum(cnt.values()), 2)})
    lex.sort(key=lambda x: (x["category"], -x["count"]))
    with open(OUT / "lexicon.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(lex[0].keys()))
        w.writeheader()
        w.writerows(lex)

    # Summary
    label_counts = Counter(c["source_specialist"] for c in cases)
    flagged = [c for c in cases if c["red_flag_candidates"]]
    missed = [c for c in flagged if not c["backend_red_flag_level"]]
    levels = Counter(c["backend_red_flag_level"] for c in cases if c["backend_red_flag_level"])
    leak = sum(1 for e in evals if e["also_in_train"])
    dup_groups = sum(1 for g in by_key.values() if len(g) > 1)
    lines = [
        "# BUBT colloquial dataset: processing summary",
        "",
        "Generated by `ml/scripts/prepare_bubt.py`. Red-flag rules and doubtful-label notes are a draft for doctor review.",
        "",
        f"- Rows: {len(cases)} (train {sum(c['split']=='train' for c in cases)}, test {sum(c['split']=='test' for c in cases)}, "
        f"in neither {sum(c['split']=='none' for c in cases)})",
        f"- Unique texts: {len(by_key)}; groups of repeated text: {dup_groups}; "
        f"groups with conflicting labels: {sum(1 for g in by_key.values() if len({x['specialist'] for x in g}) > 1)}",
        f"- Rows whose specialty the app has a doctor for: {sum(c['app_specialty'] is not None for c in cases)}; "
        f"outside the app (ENT, Dentist, Eye, Surgery): {sum(c['app_specialty'] is None for c in cases)}",
        f"- No child-specialist label exists in the dataset (the app has `paediatrics`).",
        f"- Eval cases: {len(evals)} unique test texts; {leak} of them also appear word-for-word in train.",
        f"- Red-flag candidates: {len(flagged)}; caught by `backend/app/redflags.py`: "
        f"{len(flagged) - len(missed)}; missed: {len(missed)}; all rows flagged by the backend: "
        f"emergency {levels['emergency']}, urgent {levels['urgent']}",
        f"- Rows for doctor review: {len(review)} (`label_review.csv`)",
        f"- Lexicon terms: {len(lex)} (`lexicon.csv`)",
        "",
        "## Labels",
        "",
        "| Dataset label | App specialty | Rows |",
        "|---|---|---|",
        *[f"| {k} | {APP_SPECIALTY[k] or '— (not in app)'} | {v} |" for k, v in label_counts.most_common()],
        "",
        "## Red-flag candidates the backend rules miss",
        "",
        *[f"- #{c['id']} ({', '.join(c['red_flag_candidates'])}): {c['text']}" for c in missed],
        "",
    ]
    (OUT / "summary.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines[4:12]))


if __name__ == "__main__":
    main()
