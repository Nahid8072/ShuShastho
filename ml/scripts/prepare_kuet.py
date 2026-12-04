"""Prepare the KUET disease-symptom files for the symptom agent (stdlib only).

Run from the repo root:  python -I -X utf8 ml/scripts/prepare_kuet.py
Reads  ml/data/raw/kuet_disease_symptom/  (unchanged copies of the 4 uploaded files)
Writes ml/data/processed/: conditions.json, symptom_terms.csv, kuet_review.csv, kuet_summary.md

What this data is: each disease has one fixed symptom list, and every row is that list with 0-2 symptoms
left out. So it is a symptom checklist per disease, NOT patient records: row counts and "freq" say nothing
about how common a symptom is. Use it to ground "possible conditions to consider" and the department to
see, after a doctor has checked it; do not train a classifier on it.
"""
import csv
import importlib.util
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "ml" / "data" / "raw" / "kuet_disease_symptom"
OUT = ROOT / "ml" / "data" / "processed"
REDFLAGS = ROOT / "backend" / "app" / "redflags.py"

# Department in the files -> app specialty key (backend/app/catalog.py). None = no such doctor in the app.
APP_SPECIALTY = {"Medicine": "medicine", "Cardiology": "cardiology", "Dermatology": "dermatology",
                 "Orthopaedics": "orthopaedics", "Paediatrics": "paediatrics",
                 "ENT": None, "Dental": None, "Ophthalmology": None, "Surgery": None}

# Two spellings of "র‍্যাশ" (ZWJ and ZWNJ) and same-meaning terms -> one canonical Bangla term.
CANONICAL = {
    "র‌্যাশ": "র‍্যাশ",
    "যৌথ ব্যথা": "জয়েন্টে ব্যথা",      # "যৌথ" is a word-for-word translation of "joint"
    "অস্থিবাধা": "জয়েন্টে ব্যথা",
    "খাবারের অরুচি": "ক্ষুধা কমা",
    "ফিট": "খিঁচুনি",
    "মাংশপেশি দুর্বল": "পেশীর দুর্বলতা",
}

# English for the 97 terms the files leave blank, and three wrong translations in the files.
ENGLISH = {
    "র‍্যাশ": "Rash", "খসখসে ত্বক": "Rough Skin", "ফোলা": "Swelling", "হাটতে অক্ষমতা": "Difficulty Walking",
    "কফ্": "Phlegm", "ঠাণ্ডা লাগা": "Chills", "বমি বমি ভাব": "Nausea", "দ্রুত শ্বাস প্রশ্বাস": "Rapid Breathing",
    "ভারীভাব": "Heaviness", "বুকের মাঝে চাপ দিয়ে ব্যথা": "Pressing Pain in the Centre of the Chest",
    "ঘাম হওয়া": "Sweating", "মাথা ঝিম ঝিম": "Light-headedness", "শ্রবণশক্তি হ্রাস": "Hearing Loss",
    "শোনার অসুবিধা": "Hearing Difficulty", "হাত পায়ে কাঁপুনি": "Trembling Hands and Feet",
    "হাত পা শক্ত": "Stiff Arms and Legs", "ঝাপসা দৃষ্টি": "Blurred Vision", "পক্ষাঘাত": "Paralysis",
    "দুর্বল রাতের দৃষ্টি": "Poor Night Vision", "দ্বিগুণ দৃষ্টি": "Double Vision", "রং বিবর্ণ দেখা": "Faded Colours",
    "আলোর প্রতি সংবেদনশীলতা": "Sensitivity to Light", "পেশীর দুর্বলতা": "Muscle Weakness",
    "হাত ও পায়ে শিহরণ": "Tingling in Hands and Feet", "দুর্বল অস্থিসন্ধি": "Weak Joints",
    "দাঁত ভঙ্গুর": "Brittle Teeth", "হাড় ভঙ্গুর": "Brittle Bones", "পায়ের হাড়গুলি ধনুকের মত বাঁকা": "Bowed Legs",
    "হাত ও পায়ে ব্যথা": "Pain in Arms and Legs", "গলা ব্যথা": "Sore Throat", "খিঁচুনি": "Seizure",
    "অত্যধিক লালা নিঃসরণ": "Too Much Saliva", "গিলতে অসুবিধা": "Difficulty Swallowing", "অনিদ্রা": "Insomnia",
    "কোমা": "Coma", "বাতাসের ভয়": "Fear of Air", "সর্দি": "Runny Nose", "শরীর অবশ": "Numbness",
    "শক্ত পেশী": "Stiff Muscles", "সাময়িক বিভ্রান্তি": "Short Spells of Confusion", "দেজা ভু": "Déjà Vu",
    "উদ্বেগ": "Anxiety", "অজ্ঞান হয়ে যাওয়া": "Fainting", "আবোলতাবোল কথা বলা": "Confused Talk",
    "উচ্চ রক্তচাপ": "High Blood Pressure", "কান থেকে তরল নিষ্কাশন": "Discharge from the Ear", "কানে ব্যথা": "Ear Pain",
    "জিহ্বা ফোলা": "Swollen Tongue", "কোমল জিহ্বা": "Tender Tongue", "কালশিটে জিহ্বা": "Sore Tongue",
    "চামড়ায় ফ্যাকাশে দাগ": "Pale Patches on the Skin", "ত্বকে ছোট ছোট ফোঁড়া": "Small Boils on the Skin",
    "পঙ্গু": "Disability", "বুকজ্বালা": "Heartburn", "পেট ফেঁপে থাকা": "Bloating", "খাওয়ার প্রতি অনীহা": "No Wish to Eat",
    "ফোস্কা": "Fluid-filled Blisters", "স্বরভঙ্গ": "Hoarse Voice", "নাভি থেকে রক্ত পড়া": "Bleeding from the Navel",
    "পায়ের গোড়ালি ফুলে যাওয়া": "Swollen Ankles", "গিরা ফুলে যাওয়া": "Swollen Joints",
    "অতিরিক্ত রক্তপাত": "Heavy Bleeding", "কালশিটে পড়া": "Bruising", "কালচে মাড়ি": "Dark Gums",
    "ভঙ্গুর মাড়ি": "Fragile Gums", "মাড়ি ফুলে ফেঁপে ওঠে": "Swollen Gums", "মাড়ির প্রদাহ": "Inflamed Gums",
    "মাড়িতে ফোড়া": "Gum Abscess", "মাড়িতে গর্ত": "Pockets in the Gums", "দাঁতের গোড়া আলগা": "Loose Teeth",
    "মাড়ি হতে পূঁজ": "Pus from the Gums", "কর্নিয়াল ক্ষতি": "Damage to the Cornea", "গলায় শ্লেষ্মা": "Mucus in the Throat",
    "গন্ধ ও স্বাদের অনুভূতি কমে যাওয়া": "Less Smell and Taste", "শরীর ঠান্ডা হয়ে যাওয়া": "Cold Body",
    "কাশির সাথে মিউকাস": "Cough with Mucus", "মূত্রাশয়ের কর্মহীনতা": "Bladder Problems",
    "ফোকাস করতে-অক্ষমতা": "Trouble Concentrating", "মেজাজের তীব্র পরিবর্তন": "Strong Mood Swings",
    "বর্ধিত যকৃত": "Enlarged Liver", "হলুদ ত্বক": "Yellow Skin", "গাঢ় রঙের প্রস্রাব": "Dark Urine",
    "মাটির রঙের মল": "Clay-coloured Stool", "ঘাড় ব্যথা": "Neck Pain", "ঘাড়ে ফোলাভাব": "Swelling in the Neck",
    "ঘাড় শক্ত": "Stiff Neck", "নাড়ি স্পন্দন কমা": "Slow Pulse",
    # corrections
    "ফুসকুড়ি": "Skin Eruptions",       # the files say "Blisters"; ফোস্কা is the blister
    "রক্তজমা": "Congestion",            # the files say "Blood Clot" (under Common Cold)
    "মানসিক অস্থিরতা": "Restlessness",  # the files say "Mental Anxiety"
}

# Not for grounding in Bangladesh, with the reason. Kept in the file, marked, so nothing is lost.
EXCLUDE = {
    "Smallpox": "eradicated worldwide (WHO, 1980)",
    "Polio": "Bangladesh is certified polio-free (2014); symptom list is just a flu-like illness",
    "Rift Valley Fever": "not reported in Bangladesh",
    "Crimean Congo Hemorrhagic Fever": "not known to circulate in Bangladesh; check with a doctor",
}

# Lists a doctor should look at before use (my reading, not a medical opinion).
CHECK = {
    "Common Cold": "lists chest pain, high fever and 'রক্তজমা' (congestion) in almost every row",
    "Dengue": "shortness of breath in 100% of rows; vomiting blood and fainting are DGHS warning signs, not typical "
              "symptoms; headache, body and joint pain are missing; marked not urgent",
    "Allergy": "lists trembling hands and feet; no itching, rash or watery eyes",
    "Peptic Ulcer": "lists itching",
    "Drug Reaction": "lists burning urination",
    "Bronchial Asthma": "high fever in 5 of 6 rows",
    "Migraine": "acidity and indigestion in almost every row",
    "Goiter": "memory loss and dizziness in almost every row",
    "Hepatitis E": "coma in every row",
    "Paralysis (Brain Hemorrhage)": "only vomiting and headache; no weakness or paralysis",
    "Glaucoma": "one row is only 'বমি', same as a brain haemorrhage row",
    "Varicose Vein": "weight gain, fatigue, bruising; no swollen or visible veins",
}


def norm(term: str) -> str:
    t = unicodedata.normalize("NFC", term)
    t = re.sub(r"\s+", " ", t).strip()
    return CANONICAL.get(t, t)


def backend_classify():
    spec = importlib.util.spec_from_file_location("redflags", REDFLAGS)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.classify


def main():
    classify = backend_classify()
    with open(RAW / "disease_department_map.csv", encoding="utf-8", newline="") as f:
        dept = {r["disease_en"]: r for r in csv.DictReader(f)}
    with open(RAW / "symptom_glossary.csv", encoding="utf-8", newline="") as f:
        glossary = list(csv.DictReader(f))
    given_en = {}
    for g in glossary:
        if g["symptom_en"]:
            given_en.setdefault(norm(g["symptom_bn"]), g["symptom_en"])

    rows, disease_of = defaultdict(set), {}
    with open(RAW / "disease_symptoms_long.csv", encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            rows[r["row"]].add(norm(r["symptom_bn"]))
            disease_of[r["row"]] = r["disease_en"]
    by_disease = defaultdict(list)
    for row, syms in rows.items():
        by_disease[disease_of[row]].append(frozenset(syms))

    def english(bn):
        return ENGLISH.get(bn) or given_en.get(bn, "")

    conditions, review, used_by = [], [], defaultdict(list)
    for name in sorted(by_disease):
        d = dept[name]
        sets = by_disease[name]
        counts = Counter(s for syms in sets for s in syms)
        symptoms = sorted(counts, key=lambda s: (-counts[s], s))
        for s in symptoms:
            used_by[s].append(name)
        specialty = APP_SPECIALTY[d["department"]]
        cond = {
            "disease_bn": d["disease_bn"], "disease_en": name,
            "specialty": d["specialty"], "department": d["department"],
            "app_specialty": specialty or "outside_app",
            "urgent_in_source": d["urgent"] == "1",
            "symptoms": [{"bn": s, "en": english(s)} for s in symptoms],
            "use_for_grounding": name not in EXCLUDE,
            "note": EXCLUDE.get(name) or CHECK.get(name, ""),
            "reviewed_by_doctor": False,
        }
        conditions.append(cond)
        reasons = []
        if name in EXCLUDE:
            reasons.append("excluded: " + EXCLUDE[name])
        if name in CHECK:
            reasons.append("check list: " + CHECK[name])
        dupes = len(sets) - len(set(sets))
        if dupes:
            reasons.append(f"{dupes} duplicate rows")
        if specialty is None:
            reasons.append(f"department {d['department']} has no doctor in the app")
        danger = [s for s in symptoms if classify(s)[0]]
        if danger and d["urgent"] != "1":
            reasons.append("has red-flag symptoms but marked not urgent: " + ", ".join(danger))
        if reasons:
            review.append({"disease_en": name, "disease_bn": d["disease_bn"], "department": d["department"],
                           "symptoms": "; ".join(symptoms), "reasons": " | ".join(reasons), "doctor_decision": ""})

    with open(OUT / "conditions.json", "w", encoding="utf-8") as f:
        json.dump(conditions, f, ensure_ascii=False, indent=1)

    # Symptom vocabulary, with a check against the colloquial BUBT sentences and the backend red-flag rules.
    bubt = [json.loads(line)["text"] for line in (OUT / "cases.jsonl").read_text(encoding="utf-8").splitlines() if line]
    terms = []
    all_bn = {norm(g["symptom_bn"]) for g in glossary} | set(used_by)
    for bn in sorted(all_bn):
        level, _ = classify(bn)
        terms.append({"symptom_bn": bn, "symptom_en": english(bn), "diseases": len(used_by.get(bn, [])),
                      "in_bubt_sentences": sum(bn in t for t in bubt), "red_flag_level": level or ""})
    with open(OUT / "symptom_terms.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(terms[0]))
        w.writeheader()
        w.writerows(terms)

    with open(OUT / "kuet_review.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(review[0]))
        w.writeheader()
        w.writerows(review)

    # Summary
    full = {n: frozenset().union(*s) for n, s in by_disease.items()}
    left_out = Counter(len(full[n]) - len(s) for n, s in by_disease.items() for s in s)
    spec_counts = Counter(c["app_specialty"] for c in conditions if c["use_for_grounding"])
    danger_terms = [t for t in terms if t["diseases"] and t["red_flag_level"]]
    danger_names = {"খিঁচুনি", "অজ্ঞান হয়ে যাওয়া", "চেতনা হারা", "কোমা", "রক্তবমি", "পক্ষাঘাত", "শরীর অবশ", "মুখ বাঁকা",
                    "কথা জড়িয়ে আসা", "বুকের মাঝে চাপ দিয়ে ব্যথা", "বুকে ব্যথা", "শ্বাসকষ্ট", "কাশির সঙ্গে রক্তপাত",
                    "অতিরিক্ত রক্তপাত", "রক্তাক্ত ডায়রিয়া", "রক্তাক্ত মল", "নাভি থেকে রক্ত পড়া"}
    not_caught = sorted(t["symptom_bn"] for t in terms if t["symptom_bn"] in danger_names and not t["red_flag_level"])
    never_said = sum(1 for t in terms if t["diseases"] and not t["in_bubt_sentences"])
    lines = [
        "# KUET disease-symptom files: processing summary",
        "",
        "Generated by `ml/scripts/prepare_kuet.py`. Notes and exclusions are a draft for doctor review.",
        "",
        f"- Diseases: {len(conditions)}; rows: {len(rows)} (row 742 is missing); symptom terms used: {len(used_by)}",
        "- How the rows were made: each row is the disease's symptom list with k symptoms left out: "
        + ", ".join(f"k={k}: {n}" for k, n in sorted(left_out.items()))
        + ". So this is a checklist per disease, not patient data; do not read counts as how common a symptom is.",
        f"- Duplicate rows inside a disease: {sum(len(s) - len(set(s)) for s in by_disease.values())}",
        f"- English filled in for {sum(1 for g in glossary if not g['symptom_en'])} blank glossary terms; "
        "3 translations corrected (ফুসকুড়ি, রক্তজমা, মানসিক অস্থিরতা); 2 spellings of র‍্যাশ and 5 same-meaning "
        "terms merged.",
        f"- 5 glossary terms are used by no disease (lip blisters, open sores, genital pain, discharge: "
        "a dropped herpes-like disease?).",
        f"- Excluded from grounding: {len(EXCLUDE)} ({', '.join(EXCLUDE)}); lists to check: {len(CHECK)}",
        "- Conditions for grounding by app specialty: "
        + ", ".join(f"{k} {v}" for k, v in spec_counts.most_common())
        + ". No gynaecology condition at all.",
        f"- {never_said} of {len(used_by)} formal symptom terms never appear word-for-word in the 636 colloquial "
        "BUBT sentences: patients say it differently, so the agent needs both.",
        f"- Symptom terms the backend red-flag rules already catch: {len(danger_terms)} "
        f"({', '.join(t['symptom_bn'] for t in danger_terms)})",
        f"- Danger terms the rules do NOT catch when typed alone: {', '.join(not_caught) or 'none'}",
        f"- Diseases for doctor review: {len(review)} (`kuet_review.csv`)",
        "",
    ]
    (OUT / "kuet_summary.md").write_text("\n".join(lines), encoding="utf-8")
    print("\n".join(lines[4:]))


if __name__ == "__main__":
    main()
