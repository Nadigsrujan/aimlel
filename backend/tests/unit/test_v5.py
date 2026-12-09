"""V5: rename-aware history, leak-free features, metrics, uncertainty, explanations."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import numpy as np

from neural_cartographer.v5 import features, gitdata, ranking, uncertainty
from neural_cartographer.v5.dataset import build, eligible_queries
from neural_cartographer.v5.explain import narrative
from neural_cartographer.v5.features import INDEX, PastHistory
from neural_cartographer.v5.service import changed_files_from_patch
from neural_cartographer.v5.snapshot import Snapshot, module_index, parse, resolve


def run(folder, *args):
    environment = {**os.environ, "GIT_AUTHOR_NAME": "a", "GIT_AUTHOR_EMAIL": "a@x", "GIT_COMMITTER_NAME": "a",
                   "GIT_COMMITTER_EMAIL": "a@x", "GIT_CONFIG_COUNT": "0"}
    return subprocess.check_output(["git", "-C", str(folder), *args], env=environment, text=True).strip()


class Repository:
    def __init__(self):
        self.temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.path = Path(self.temp.name) / "repo"
        self.path.mkdir()
        run(self.path, "init", "-q", "-b", "main")
        self.stamp = 1_600_000_000

    def commit(self, files, message, remove=(), moves=()):
        for old, new in moves:
            (self.path / new).parent.mkdir(parents=True, exist_ok=True)
            run(self.path, "mv", old, new)
        for name, text in files.items():
            target = self.path / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
            run(self.path, "add", name)
        for name in remove:
            run(self.path, "rm", "-q", name)
        self.stamp += 86400
        os.environ["GIT_AUTHOR_DATE"] = os.environ["GIT_COMMITTER_DATE"] = f"{self.stamp} +0000"
        run(self.path, "commit", "-q", "-m", message)
        return run(self.path, "rev-parse", "HEAD")


class V5Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # SQLite caches stay open in thread-locals; Windows cannot delete them early.
        cls.cache = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.modules = (gitdata, __import__("neural_cartographer.v5.snapshot", fromlist=["x"]),
                       __import__("neural_cartographer.v5.dataset", fromlist=["x"]))
        cls.saved = [module.CACHE for module in cls.modules]
        for module in cls.modules:
            module.CACHE = Path(cls.cache.name)
        repo = Repository()
        cls.repo = repo
        repo.commit({"pkg/__init__.py": "", "pkg/core.py": "def run():\n    return 1\n",
                     "pkg/util.py": "from .core import run\n", "tests/test_core.py": "from pkg.core import run\n"}, "init")
        repo.commit({"pkg/core.py": "def run():\n    return 2\n", "pkg/util.py": "from .core import run\nX = 1\n"}, "pair 1")
        repo.commit({"pkg/core.py": "def run():\n    return 3\n", "pkg/util.py": "from .core import run\nX = 2\n"}, "pair 2")
        repo.commit({}, "move util", moves=[("pkg/util.py", "pkg/helpers.py")])
        cls.parent = repo.commit({"pkg/core.py": "def run():\n    return 4\n", "tests/test_core.py": "from pkg.core import run\nY = 1\n"}, "core and test")
        cls.target = repo.commit({"pkg/core.py": "def run():\n    return 5\n", "pkg/helpers.py": "from .core import run\nX = 3\n"}, "target")
        cls.future = repo.commit({"pkg/core.py": "def run():\n    return 6\n", "tests/test_core.py": "from pkg.core import run\nY = 2\n"}, "future")
        cls.history = gitdata.History(repo.path, cls.future)
        cls.history._build()

    @classmethod
    def tearDownClass(cls):
        for module, value in zip(cls.modules, cls.saved):
            module.CACHE = value

    def test_renamed_file_keeps_history(self):
        h = self.history
        position = h.index[self.parent]
        before = h.lineage_at("pkg/util.py", position - 2)
        after = h.lineage_at("pkg/helpers.py", position)
        self.assertIsNotNone(before)
        self.assertEqual(before, after)
        self.assertIsNone(h.lineage_at("pkg/util.py", position))

    def test_features_ignore_the_future(self):
        snapshot = Snapshot(self.repo.path, self.parent, "fixture")
        past = PastHistory(self.history, self.parent)
        matrix = features.query_features(snapshot, past, "pkg/core.py", ["pkg/helpers.py", "tests/test_core.py"])
        helpers, tests = matrix
        # Two co-changes before the rename count for the renamed file.
        self.assertAlmostEqual(np.expm1(helpers[INDEX["cochange_count_log"]]), 2, places=4)
        # The test changed with core once before the parent; the future commit is invisible.
        self.assertAlmostEqual(np.expm1(tests[INDEX["cochange_count_log"]]), 1, places=4)
        self.assertEqual(tests[INDEX["test_name_match"]], 1.0)
        self.assertEqual(helpers[INDEX["candidate_imports_seed"]], 1.0)

    def test_query_labels_come_from_the_target_commit(self):
        queries = {self.history.shas[i]: (seed, positives) for i, seed, positives in eligible_queries(self.history)}
        seed, positives = queries[self.target]
        self.assertEqual(sorted([seed] + positives), ["pkg/core.py", "pkg/helpers.py"])
        record = build(self.history, "fixture/repo", self.parent, seed, positives)
        labelled = [p for p, y in zip(record["candidates"], record["labels"]) if y]
        self.assertEqual(labelled, positives)
        self.assertNotIn(seed, record["candidates"])

    def test_import_resolution(self):
        paths = {"src/pkg/__init__.py", "src/pkg/a.py", "src/pkg/b.py", "tools/run.py"}
        parsed = {
            "src/pkg/a.py": parse(b"from . import b\nfrom pkg.b import thing\nimport os\n"),
            "tools/run.py": parse(b"from pkg import a\n"),
            "src/pkg/b.py": parse(b"print 'python 2'\nimport pkg.a\n"),
            "src/pkg/__init__.py": parse(b""),
        }
        edges, unresolved = resolve(paths, parsed)
        self.assertIn(("src/pkg/a.py", "src/pkg/b.py"), edges)
        self.assertIn(("tools/run.py", "src/pkg/a.py"), edges)
        self.assertIn(("src/pkg/b.py", "src/pkg/a.py"), edges)  # regex fallback
        self.assertGreaterEqual(unresolved, 1)  # os is external
        self.assertIn("pkg.a", module_index(paths))

    def test_metrics_and_ties(self):
        labels = np.array([False, True, False, True])
        result = ranking.metrics(np.array([0.5, 0.5, 0.1, 0.9]), labels)
        self.assertEqual(result["first_hit"], 1)
        self.assertEqual(result["recall_at_5"], 1.0)
        tie = ranking.metrics(np.zeros(4), labels)
        self.assertEqual(tie["first_hit"], 2)  # ties keep path order

    def test_conformal_threshold_meets_risk_on_calibration(self):
        rng = np.random.default_rng(0)
        scores, labels = [], []
        for _ in range(200):
            y = rng.random(60) < 0.05
            y[rng.integers(60)] = True
            scores.append(rng.random(60) + y * 0.6)
            labels.append(y)
        threshold = uncertainty.conformal_threshold(scores, labels, alpha=0.2)
        risk = np.mean([uncertainty.miss_rate(s, y, threshold) for s, y in zip(scores, labels)])
        self.assertLessEqual(risk, 0.2)
        looser = uncertainty.conformal_threshold(scores, labels, alpha=0.5)
        self.assertGreaterEqual(looser, threshold)

    def test_platt_is_monotone(self):
        calibrator = uncertainty.platt_fit(np.array([-2, -1, 0, 1, 2, 3.0]), np.array([0, 0, 0, 1, 1, 1]))
        p = uncertainty.platt(calibrator, np.array([-1.0, 0.0, 2.0]))
        self.assertTrue(np.all(np.diff(p) > 0))

    def test_narrative_uses_only_measured_evidence(self):
        row = np.zeros(len(features.NAMES), np.float32)
        row[INDEX["cochange_count_log"]] = np.log1p(3)
        row[INDEX["confidence"]] = 0.5
        row[INDEX["days_since_cochange_log"]] = np.log1p(12)
        row[INDEX["seed_imports_candidate"]] = 1
        row[INDEX["semantic_missing"]] = 1
        text = narrative(row, "a.py", "b.py")
        self.assertIn("3 past commits", text)
        self.assertIn("50%", text)
        self.assertIn("12 days", text)
        self.assertIn("imports this file", text)
        self.assertNotIn("CoEmbed", text)

    def test_patch_seed_extraction(self):
        patch = "diff --git a/x.py b/x.py\n--- a/x.py\n+++ b/x.py\n@@\n--- /dev/null\n+++ b/new.py\n+++ b/README.md\n"
        self.assertEqual(changed_files_from_patch(patch), ["x.py", "new.py"])


if __name__ == "__main__":
    unittest.main()


class V5RouteTests(unittest.TestCase):
    def setUp(self):
        from types import SimpleNamespace

        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from neural_cartographer.v5 import api, service

        self.service = service
        self.saved = (service.MODELS, service._models)
        self.empty = tempfile.TemporaryDirectory()
        service.MODELS, service._models = Path(self.empty.name), None
        core = SimpleNamespace(app=FastAPI())
        api.install(core)
        self.client = TestClient(core.app)

    def tearDown(self):
        self.service.MODELS, self.service._models = self.saved
        self.empty.cleanup()

    def test_status_without_models(self):
        self.assertFalse(self.client.get("/api/v5/status").json()["available"])

    def test_forecast_needs_models_and_valid_input(self):
        self.assertEqual(self.client.post("/api/v5/forecast", json={"repo": "pallets/flask", "seeds": ["a.py"]}).status_code, 503)
        self.assertEqual(self.client.post("/api/v5/forecast", json={"repo": "../etc", "seeds": ["a.py"]}).status_code, 422)
        self.assertEqual(self.client.post("/api/v5/forecast", json={"repo": "a/b", "seeds": ["../x.py"]}).status_code, 422)
        self.assertEqual(self.client.post("/api/v5/forecast", json={"repo": "a/b"}).status_code, 422)
        self.assertEqual(self.client.post("/api/v5/forecast", json={"repo": "a/b", "seeds": ["x.py"], "alpha": 0.25}).status_code, 422)

    def test_local_paths_are_refused_by_the_service(self):
        with self.assertRaises(ValueError):
            self.service.locate(str(Path(tempfile.gettempdir()).resolve()))
