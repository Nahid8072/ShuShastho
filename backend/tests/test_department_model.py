"""The trained department model (app/data/department_nb.json, from ml/scripts/train_department.py)."""
import json
from pathlib import Path

import pytest

from app import department_model
from app.departments import detect, keyword_department

CASES = Path(__file__).resolve().parents[2] / "ml" / "data" / "processed" / "cases.jsonl"


def _test_split():
    rows = [json.loads(line) for line in CASES.read_text(encoding="utf-8").splitlines() if line.strip()]
    return [r for r in rows if r["split"] == "test" and not r["label_conflict"]]


def test_model_file_is_there():
    assert department_model.MODEL_FILE.exists()


def test_held_out_accuracy_does_not_drop():
    # 80% when trained (see ml/reports/department_model.md); keywords alone get 56%.
    rows = _test_split()
    model = sum(detect(r["text"])["department"] == r["app_specialty"] for r in rows) / len(rows)
    keywords = sum(keyword_department(r["text"]) == r["app_specialty"] for r in rows) / len(rows)
    assert model >= 0.75 and model > keywords + 0.15, (model, keywords)


@pytest.mark.parametrize("message, department, specialist", [
    ("আমার চোখ লাল হয়ে আছে আর চোখ দিয়ে পানি পড়ে", None, "Ophthalmologist"),   # no eye doctor in the app
    ("দাঁতে অনেক ব্যথা, মাড়ি ফুলে গেছে", None, "Dentist"),
    ("আমার হাঁটুতে অনেক ব্যথা, সিঁড়ি দিয়ে উঠতে পারি না", "orthopaedics", "Orthopedic"),
    ("শরীরে চুলকানি আর লাল লাল দানা উঠেছে", "dermatology", "Skin"),
])
def test_model_examples(message, department, specialist):
    got = detect(message)
    assert got["method"] == "model"
    assert (got["department"], got["specialist"]) == (department, specialist)


def test_rules_come_before_the_model():
    assert detect("আমার ৫ বছরের ছেলের চোখ লাল")["method"] == "rule"         # child -> paediatrics
    assert detect("ami pregnant, pa fule gese")["department"] == "gynaecology"


def test_banglish_falls_back_to_keywords():
    got = detect("gaye chulkani hocche")                                    # the model never saw Banglish
    assert got == {"department": "dermatology", "specialist": None, "method": "keywords"}
