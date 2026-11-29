"""Calibrated co-edit probabilities for change-ltr-v3, from the V4 E1 result.

Used only when artifacts/v4/report.json records that the preregistered
adoption rule was met. The probability estimates how often a top-10
candidate is among the commit's other modified Python files, the historical
co-edit target the calibrator was fitted on with development repositories.
It does not estimate test failure or semantic breakage.
"""

from functools import lru_cache
import json
import math

TOP = 10
TARGET = "Estimated chance that this top-10 file is co-edited with the change (historical co-edit target)"


@lru_cache(maxsize=4)
def _load(path, stamp):
    report = json.loads(path.read_bytes())
    e1 = report.get("E1_calibration") or {}
    if not e1.get("adopted"):
        return None
    slope, intercept = e1["platt_coefficients"]
    primary = e1["primary_platt_minus_reference_brier"]
    return {
        "slope": slope,
        "intercept": intercept,
        "source": f"V4 E1 Platt calibration ({report['protocol']}), fitted on development repositories",
        "test_brier": e1["methods"]["platt"]["brier"]["macro"],
        "test_ece": e1["methods"]["platt"]["ece_10_equal_mass"],
        "brier_improvement_interval": primary["interval_95"],
    }


def calibrator(root):
    path = root / "artifacts/v4/report.json"
    if not path.is_file():
        return None
    return _load(path, path.stat().st_mtime_ns)


def attach(candidates, root):
    """Add a probability to the first TOP candidates; returns the description or None."""
    value = calibrator(root)
    if value is None:
        return None
    for i, row in enumerate(candidates):
        if i < TOP and "score" in row:
            row["calibrated_probability"] = 1 / (1 + math.exp(-(value["slope"] * row["score"] + value["intercept"])))
    return {"target": TARGET, "scope": f"top {TOP} candidates only", **value}
