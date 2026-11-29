from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from v3 import feedback
from v3.scenarios import ScenarioStore


def forecast(repo="org/repo", categories=("change_return",), seed="pkg/a.py"):
    return {
        "repo": repo,
        "revision": "0" * 40,
        "seed": seed,
        "events": [{"categories": list(categories)}],
        "candidates": [{"path": "pkg/b.py"}, {"path": "pkg/c.py"}, {"path": "pkg/d.py"}],
    }


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.scenarios = ScenarioStore(Path(self.folder.name) / "s.sqlite")
        self.store = feedback.FeedbackStore(self.scenarios)
        self.saved = self.scenarios.save(forecast())["id"]
        self.exists = lambda repo, revision, path: path in {"pkg/e.py", "pkg/b.py"}

    def tearDown(self):
        self.folder.cleanup()

    def test_confirmed_and_rejected_need_a_shown_candidate_and_keep_its_rank(self):
        row = self.store.record(self.saved, "pkg/c.py", "confirmed", "", self.exists)
        self.assertEqual(row["rank"], 2)
        with self.assertRaises(ValueError):
            self.store.record(self.saved, "pkg/e.py", "rejected", "", self.exists)

    def test_missed_needs_an_unshown_file_that_exists(self):
        row = self.store.record(self.saved, "pkg/e.py", "missed", "found in review", self.exists)
        self.assertIsNone(row["rank"])
        for path in ("pkg/b.py", "pkg/zzz.py", "pkg/a.py"):
            with self.assertRaises(ValueError):
                self.store.record(self.saved, path, "missed", "", self.exists)

    def test_unknown_scenario_and_state_changes(self):
        self.assertIsNone(self.store.record("missing", "pkg/b.py", "confirmed", "", self.exists))
        self.store.record(self.saved, "pkg/b.py", "confirmed", "", self.exists)
        self.store.record(self.saved, "pkg/b.py", "rejected", "changed mind", self.exists)
        rows = self.store.rows(self.saved)
        self.assertEqual([(r["path"], r["state"]) for r in rows], [("pkg/b.py", "rejected")])
        self.assertTrue(self.store.remove(self.saved, "pkg/b.py"))
        self.assertFalse(self.store.remove(self.saved, "pkg/b.py"))

    def test_analysis_groups_by_category_repository_and_size(self):
        other = self.scenarios.save(forecast(repo="org/big", categories=("add_definition",)))["id"]
        self.store.record(self.saved, "pkg/b.py", "confirmed", "", self.exists)
        self.store.record(self.saved, "pkg/c.py", "rejected", "", self.exists)
        self.store.record(self.saved, "pkg/e.py", "missed", "", self.exists)
        self.store.record(other, "pkg/d.py", "confirmed", "", self.exists)
        value = feedback.analysis(
            self.store.rows(), {"org/repo": 40, "org/big": 900}.get, top_k=2
        )
        cell = value["groups"]["change category"]["change_return"]
        self.assertEqual((cell["confirmed"], cell["rejected"], cell["missed"]), (1, 1, 1))
        self.assertEqual((cell["reviewed_precision"], cell["reviewed_miss_rate"]), (0.5, 0.5))
        self.assertEqual(cell["confirmed_in_top_2"], 1)
        self.assertEqual(value["groups"]["change category"]["add_definition"]["confirmed_in_top_2"], 0)
        self.assertEqual(set(value["groups"]["repository size"]), {"under 100 files", "500+ files"})
        self.assertIn("never used for training", value["source"])
        self.assertEqual(value["total"], 4)


if __name__ == "__main__":
    unittest.main()
