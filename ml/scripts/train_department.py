"""Train the department model: which specialist a patient's message points to.

Data: the BUBT colloquial sentences (ml/data/processed/cases.jsonl, the authors' train/test split), labelled
with 9 specialists. The app has doctors for 5 of them (Medicine, Gynaecology, Orthopaedics, Skin,
Cardiology); ENT, Eye, Dentist and Surgery are learned too, so the app can say "see an eye specialist"
instead of sending the patient to the wrong doctor. Children and pregnancy stay with the rules in
backend/app/departments.py (the dataset has 3 child sentences and no paediatrics label).

Model: multinomial Naive Bayes on word, word-pair and character 2-4-gram features of
banglish.normalize(text), in plain Python so the backend needs no new library. Smoothing and the prior
are picked by 5-fold cross-validation on the training split only; the test split is used once, at the end.

    backend\\.venv\\Scripts\\python.exe -I -X utf8 ml\\scripts\\train_department.py

Writes backend/app/data/department_nb.json and ml/reports/department_model.md. Not checked by a doctor.
"""
import importlib.util
import json
import math
import random
from collections import Counter, defaultdict  # noqa: F401
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASES = ROOT / "ml" / "data" / "processed" / "cases.jsonl"
MODEL = ROOT / "backend" / "app" / "data" / "department_nb.json"
REPORT = ROOT / "ml" / "reports" / "department_model.md"

# dataset specialist -> app department id (None: the app has no doctor for it)
TO_APP = {"Medicine": "medicine", "Gynecologist": "gynaecology", "Orthopedic": "orthopaedics", "Skin": "dermatology",
          "Cardiologist": "cardiology", "ENT": None, "Ophthalmologist": None, "Dentist": None, "Surgery": None}
MIN_COUNT = 2  # features seen fewer times in training are dropped (smaller model, less noise)


def _load(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "backend" / "app" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


departments = _load("departments")
dm = _load("department_model")  # features and scoring shared with the backend
features = dm.features


def train(rows, alpha: float, uniform_prior: bool, min_count: int = 1) -> dict:
    counts = defaultdict(Counter)
    docs = Counter()
    for text, label in rows:
        counts[label].update(features(text))
        docs[label] += 1
    seen = Counter()
    for c in counts.values():
        seen.update(c)
    vocab = {f for f, n in seen.items() if n >= min_count}
    classes = sorted(docs)
    return {
        "classes": classes, "alpha": alpha, "vocab_size": len(vocab),
        "log_prior": {c: (0.0 if uniform_prior else math.log(docs[c] / sum(docs.values()))) for c in classes},
        "totals": {c: sum(n for f, n in counts[c].items() if f in vocab) for c in classes},
        "counts": {c: {f: n for f, n in counts[c].items() if f in vocab} for c in classes},
    }


def predict(model: dict, text: str) -> tuple[str, float]:
    best, _known = dm.score(dm.compile_model(model) if "logp" not in model else model, text)
    return best, 1.0


def macro_f1(gold: list, pred: list) -> float:
    labels = sorted(set(gold))
    f1s = []
    for c in labels:
        tp = sum(g == p == c for g, p in zip(gold, pred))
        fp = sum(p == c and g != c for g, p in zip(gold, pred))
        fn = sum(g == c and p != c for g, p in zip(gold, pred))
        f1s.append(0.0 if tp == 0 else 2 * tp / (2 * tp + fp + fn))
    return sum(f1s) / len(f1s)


def main():
    cases = [json.loads(line) for line in CASES.read_text(encoding="utf-8").splitlines() if line.strip()]
    train_rows = [(c["text"], c["source_specialist"]) for c in cases if c["split"] == "train" and not c["label_conflict"]]
    train_texts = {t for t, _ in train_rows}
    test_all = [c for c in cases if c["split"] == "test"]
    leaked = [c for c in test_all if c["text"] in train_texts]
    test = [c for c in test_all if c["text"] not in train_texts and not c["label_conflict"]]

    # 5-fold cross-validation on the training split to pick smoothing and prior
    rng = random.Random(7)
    shuffled = train_rows[:]
    rng.shuffle(shuffled)
    folds = [shuffled[i::5] for i in range(5)]
    grid = []
    for alpha in (0.05, 0.1, 0.3, 0.5, 1.0):
        for uniform in (False, True):
            gold, pred = [], []
            for k in range(5):
                m = dm.compile_model(train([r for j, f in enumerate(folds) if j != k for r in f], alpha, uniform))
                for text, label in folds[k]:
                    gold.append(label)
                    pred.append(predict(m, text)[0])
            grid.append((macro_f1(gold, pred), sum(g == p for g, p in zip(gold, pred)) / len(gold), alpha, uniform))
    grid.sort(reverse=True)
    best_f1, best_acc, alpha, uniform = grid[0]

    model = train(train_rows, alpha, uniform, MIN_COUNT)
    gold = [c["source_specialist"] for c in test]
    compiled = dm.compile_model(model)
    results = [predict(compiled, c["text"]) for c in test]
    pred = [p for p, _ in results]

    # Compare with the keyword rules on what the app can act on: the app department, or None
    app_gold = [TO_APP[g] for g in gold]
    app_model = [TO_APP[p] for p in pred]
    app_rules = [departments.keyword_department(c["text"]) for c in test]
    app_full = [departments.detect_department(c["text"]) for c in test]  # what the backend does

    def acc(a, b):
        return sum(x == y for x, y in zip(a, b)) / len(a)

    MODEL.parent.mkdir(parents=True, exist_ok=True)
    out = {**model, "to_app": TO_APP, "trained_on": "BUBT colloquial dataset, train split "
           f"({len(train_rows)} sentences), see ml/data/SOURCES.md", "reviewed_by_doctor": False}
    MODEL.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    labels = sorted(set(gold) | set(pred))
    lines = ["# Department model", "",
             f"Naive Bayes on {len(train_rows)} training sentences (BUBT train split, label conflicts removed), "
             f"{model['vocab_size']:,} features, smoothing {alpha}, {'uniform' if uniform else 'data'} prior "
             f"(5-fold CV macro-F1 {best_f1:.2f}). Model file: {MODEL.stat().st_size / 1024:.0f} KB.", "",
             f"Test: {len(test)} sentences of the authors' test split ({len(leaked)} exact copies of a training "
             "sentence were removed, so they cannot inflate the score).", "",
             "## Result on the test split", "",
             "| | Accuracy | Macro-F1 |", "|---|---|---|",
             f"| Model, 9 specialists | {acc(gold, pred):.0%} | {macro_f1(gold, pred):.2f} |",
             f"| Model, app department (5 + none) | {acc(app_gold, app_model):.0%} | "
             f"{macro_f1([str(x) for x in app_gold], [str(x) for x in app_model]):.2f} |",
             f"| Keyword rules (departments.py), app department | {acc(app_gold, app_rules):.0%} | "
             f"{macro_f1([str(x) for x in app_gold], [str(x) for x in app_rules]):.2f} |",
             f"| Backend: rules + model + keywords, app department | {acc(app_gold, app_full):.0%} | "
             f"{macro_f1([str(x) for x in app_gold], [str(x) for x in app_full]):.2f} |", "",
             "## Per specialist (test)", "", "| Specialist | Test sentences | Correct | Recall |", "|---|---|---|---|"]
    for c in labels:
        n = sum(g == c for g in gold)
        ok = sum(g == p == c for g, p in zip(gold, pred))
        lines.append(f"| {c} | {n} | {ok} | {ok / n:.0%} |" if n else f"| {c} | 0 | 0 | - |")
    lines += ["", "## Confusion (rows: true, columns: predicted)", "",
              "| | " + " | ".join(labels) + " |", "|" + "---|" * (len(labels) + 1)]
    for g in labels:
        lines.append(f"| {g} | " + " | ".join(str(sum(x == g and y == p for x, y in zip(gold, pred))) for p in labels) + " |")
    lines += ["", "## Mistakes (test)", ""]
    for c, (p, prob), g in zip(test, results, gold):
        if p != g:
            lines.append(f"- [{c['id']}] {c['text']} — true {g}, model {p}")
    lines += ["", "## Limits", "",
              "- 636 sentences in total, about 35-50 per specialist besides Medicine: a small model, not a diagnosis.",
              "- All training sentences are Bangla script. Banglish works only through the normaliser's word list.",
              "- Naive Bayes is over-confident (near 100% even when wrong), so its probability is not shown or used.",
              "- No paediatrics label: children and pregnancy are decided by the rules first.",
              "- Labels are the dataset authors'; a doctor has not checked them or this model."]
    REPORT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines[:16]))


if __name__ == "__main__":
    main()
