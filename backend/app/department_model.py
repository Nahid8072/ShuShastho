"""The trained department model (Naive Bayes, ml/scripts/train_department.py) and its features.

Training and the backend share this file, so the features are the same in both. Only the standard
library and banglish.py, like redflags.py. The model file is app/data/department_nb.json; without it,
predict() returns None and departments.py uses its keyword rules.
"""
import json
import math
from collections import Counter
from pathlib import Path

try:
    from .banglish import normalize
except ImportError:  # loaded as a plain file by ml/ scripts
    import importlib.util as _ilu
    _spec = _ilu.spec_from_file_location("banglish", Path(__file__).with_name("banglish.py"))
    _mod = _ilu.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    normalize = _mod.normalize

MODEL_FILE = Path(__file__).with_name("data") / "department_nb.json"
MIN_KNOWN_WORDS = 0.4  # below this share of known words (e.g. Banglish) the model is not used


def features(text: str) -> Counter:
    words = [w for w in normalize(text).split() if w != ","]
    f = Counter()
    for w in words:
        f["w:" + w] += 1
        padded = f"<{w}>"
        for n in (2, 3, 4):
            for i in range(len(padded) - n + 1):
                f["c:" + padded[i:i + n]] += 1
    for a, b in zip(words, words[1:]):
        f[f"b:{a}_{b}"] += 1
    return f


def compile_model(model: dict) -> dict:
    """Turn stored counts into log-probabilities once."""
    a, v = model["alpha"], model["vocab_size"]
    known = set()
    for counts in model["counts"].values():
        known.update(counts)
    logp = {c: {f: math.log((n + a) / (model["totals"][c] + a * v)) for f, n in model["counts"][c].items()}
            for c in model["classes"]}
    unseen = {c: math.log(a / (model["totals"][c] + a * v)) for c in model["classes"]}
    return {**model, "known": known, "logp": logp, "unseen": unseen}


def score(model: dict, text: str) -> tuple[str, float]:
    """(best class, share of the message's words the model knows)."""
    f = features(text)
    words = [k for k in f if k.startswith("w:")]
    known_words = sum(1 for k in words if k in model["known"]) / max(len(words), 1)
    scores = {c: model["log_prior"][c] + sum(n * model["logp"][c].get(k, model["unseen"][c])
                                             for k, n in f.items() if k in model["known"])
              for c in model["classes"]}
    return max(scores, key=scores.get), known_words


_cached: dict | None = None


def predict(text: str) -> tuple[str, str | None] | None:
    """Return (specialist, app department id or None) or None when the model is missing or the message
    is mostly words it never saw."""
    global _cached
    if _cached is None:
        if not MODEL_FILE.exists():
            return None
        _cached = compile_model(json.loads(MODEL_FILE.read_text(encoding="utf-8")))
    specialist, known = score(_cached, text)
    if known < MIN_KNOWN_WORDS:
        return None
    return specialist, _cached["to_app"][specialist]
