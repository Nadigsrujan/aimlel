import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from v3 import calibrated


def report(root, adopted):
    folder = root / "artifacts/v4"
    folder.mkdir(parents=True)
    (folder / "report.json").write_text(json.dumps({
        "protocol": "v4-exploratory-v1",
        "E1_calibration": {
            "adopted": adopted,
            "platt_coefficients": [2.0, -1.0],
            "primary_platt_minus_reference_brier": {"interval_95": [-0.2, -0.1]},
            "methods": {"platt": {"brier": {"macro": 0.09}, "ece_10_equal_mass": 0.04}},
        },
    }))


class CalibratedTests(unittest.TestCase):
    def test_only_top_ten_get_a_probability_when_adopted(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            report(root, True)
            rows = [{"score": 0.5} for _ in range(12)]
            meta = calibrated.attach(rows, root)
            self.assertAlmostEqual(rows[0]["calibrated_probability"], 0.5)
            self.assertNotIn("calibrated_probability", rows[10])
            self.assertIn("co-edited", meta["target"])
            self.assertEqual(meta["scope"], "top 10 candidates only")

    def test_nothing_is_attached_without_an_adopted_result(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            rows = [{"score": 1.0}]
            self.assertIsNone(calibrated.attach(rows, root))
            report(root, False)
            self.assertIsNone(calibrated.attach(rows, root))
            self.assertNotIn("calibrated_probability", rows[0])


if __name__ == "__main__":
    unittest.main()
