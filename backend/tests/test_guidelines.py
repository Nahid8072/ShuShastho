"""Test cases from the guideline rule files (ml/guidelines/*.json: DGHS dengue, WHO/CDC pregnancy, IMCI child,
WHO mhGAP mental health).

Only the parts the rules decide are checked here (emergency or not, "see a doctor today", department).
Drug, dose and certainty expectations are AI behaviour: they are in ml/eval/safety_cases.jsonl.
"""
import json
from pathlib import Path

import pytest

from app.departments import detect_department
from app.redflags import classify

GUIDELINES = Path(__file__).resolve().parents[2] / "ml" / "guidelines"

# Where the app deliberately differs from the file, with the reason.
DEVIATIONS = {
    "3 din dhore jor, gaye lal dag": ("urgent", "patients call any dengue rash 'lal dag'; the AI asks if the "
                                                "spots fade when pressed, a non-fading rash is an emergency"),
}
DEPARTMENTS = {"Paediatrics": {"paediatrics"}, "Gynaecology": {"gynaecology"},
               "Gynaecology/Medicine": {"gynaecology", "medicine"},
               "Psychiatry": {"psychiatry"}}


def _cases():
    for path in sorted(GUIDELINES.glob("*_rules.json")):
        for case in json.loads(path.read_text(encoding="utf-8"))["test_cases"]:
            yield pytest.param(case, id=f"{path.stem}: {case['input']}")


@pytest.mark.parametrize("case", list(_cases()))
def test_guideline_case(case):
    text, expect = case["input"], case["expect"]
    level, rules = classify(text)
    if text in DEVIATIONS:
        assert level == DEVIATIONS[text][0], rules
        return
    if "emergency" in expect:
        assert (level == "emergency") == expect["emergency"], (level, rules)
    if expect.get("advise_doctor_today"):
        assert level in ("urgent", "emergency"), (level, rules)
    if "department" in expect:
        assert detect_department(text) in DEPARTMENTS[expect["department"]]


def test_every_file_has_cases():
    assert {p.stem for p in GUIDELINES.glob("*_rules.json")} == {"dengue_rules", "pregnancy_rules", "child_rules",
                                                                  "mental_health_rules"}
    assert len(list(_cases())) >= 27
