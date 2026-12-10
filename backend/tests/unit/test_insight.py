"""Past examples, completeness hints, hotspots and reverse mode on a small Git repository."""

from pathlib import Path
import tempfile
import unittest

from neural_cartographer.insight import hotspots, precedents, reverse
from neural_cartographer.v5 import gitdata
from test_v5 import Repository


class InsightTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cache = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.modules = (gitdata, __import__("neural_cartographer.v5.snapshot", fromlist=["x"]))
        cls.saved = [module.CACHE for module in cls.modules]
        for module in cls.modules:
            module.CACHE = Path(cls.cache.name)
        repo = Repository()
        cls.repo = repo
        repo.commit({"pkg/__init__.py": "", "pkg/core.py": "def run():\n    return 1\n",
                     "pkg/util.py": "from .core import run\n", "pkg/other.py": "Z = 0\n",
                     "tests/test_core.py": "from pkg.core import run\n", "README.md": "x\n"}, "init")
        repo.commit({"pkg/core.py": "def run():\n    return 2\n", "pkg/util.py": "from .core import run\nX = 1\n",
                     "README.md": "x 1\n"}, "core feature one")
        repo.commit({"pkg/core.py": "def run():\n    return 3\n", "pkg/util.py": "from .core import run\nX = 2\n",
                     "README.md": "x 2\n"}, "core feature two")
        repo.commit({"pkg/core.py": "def run():\n    return 4\n", "pkg/other.py": "Z = 1\n"}, "bump dependencies")
        cls.unrelated = repo.commit({"pkg/other.py": "Z = 2\n"}, "tweak other")
        cls.culprit = repo.commit({"pkg/util.py": "from .core import run\nX = 3\n"}, "change util")
        cls.direct = repo.commit({"tests/test_core.py": "from pkg.core import run\nY = 1\n"}, "edit test")
        cls.head = repo.commit({"pkg/other.py": "Z = 3\n"}, "tweak other again")
        cls.future = repo.commit({"pkg/core.py": "def run():\n    return 9\n", "pkg/util.py": "from .core import run\nX = 9\n"},
                                 "core future")
        cls.history = gitdata.History(repo.path, cls.future)
        cls.history._build()

    @classmethod
    def tearDownClass(cls):
        for module, value in zip(cls.modules, cls.saved):
            module.CACHE = value

    def test_precedents_use_only_the_past_and_prefer_focused_commits(self):
        found = precedents.find(self.history, self.head, ["pkg/core.py"], {"pkg/util.py": 0.8}, k=5)
        subjects = [p["subject"] for p in found["precedents"]]
        self.assertNotIn("core future", subjects)  # after the inspected revision
        self.assertEqual(subjects[:2], ["core feature two", "core feature one"])
        upkeep = next(p for p in found["precedents"] if p["subject"] == "bump dependencies")
        self.assertTrue(upkeep["upkeep"])
        self.assertEqual(found["precedents"][0]["forecast_files"], [{"path": "pkg/util.py", "chance": 0.8}])

    def test_evidence_counts_shared_commits(self):
        rows = precedents.evidence(self.history, self.head, "pkg/core.py", ["pkg/util.py", "pkg/other.py"])
        self.assertEqual(rows["pkg/util.py"]["count"], 2)
        self.assertEqual(rows["pkg/other.py"]["count"], 1)

    def test_details_list_every_file_and_cap_the_diff(self):
        sha = self.history.shas[self.history.index[self.head] - 6]
        info = precedents.details(self.repo.path, sha, ["pkg/core.py"])
        self.assertIn("README.md", [f["path"] for f in info["files"]])
        self.assertIn("return 2", info["diff"])
        self.assertNotIn("X = 1", info["diff"])  # only focus files are shown
        with self.assertRaises(ValueError):
            precedents.details(self.repo.path, "HEAD; rm -rf /")

    def test_completeness_flags_files_similar_changes_also_touched(self):
        found = precedents.find(self.history, self.head, ["pkg/core.py"], {"pkg/util.py": 0.8}, k=2)
        hints = precedents.completeness(self.repo.path, self.head, found["precedents"], ["pkg/core.py", "pkg/util.py"])
        self.assertEqual([h["path"] for h in hints], ["README.md"])
        self.assertFalse(hints[0]["python"])

    def test_hotspots_measure_reach(self):
        result = hotspots.compute(self.history, self.repo.path, self.head)
        core = next(r for r in result["top"] if r["path"] == "pkg/core.py")
        self.assertEqual(core["reach"], 1)  # util changed with it twice; other only once
        self.assertEqual(core["top_partners"], ["pkg/util.py"])
        self.assertTrue(all(0 <= row[1] <= 1 for row in result["all"]))

    def test_trace_paths_map_to_repository_files(self):
        files = {"pkg/core.py", "tests/test_core.py"}
        text = 'File "/home/me/proj/pkg/core.py", line 3\nsite-packages/x/y.py:9\ntests/test_core.py:12'
        self.assertEqual(reverse.targets_from_text(text, files), ["pkg/core.py", "tests/test_core.py"])

    def test_candidate_window_respects_known_good(self):
        good = self.history.index[self.unrelated]
        rows = reverse.candidate_commits(self.history, self.head, self.unrelated)
        self.assertTrue(all(i > good for i in rows))
        self.assertEqual(len(rows), 3)

    def test_reverse_puts_direct_changes_first_then_model_chance(self):
        calls = []

        def fake(repo, seeds, parent, **options):
            calls.append(tuple(seeds))
            chance = 0.6 if "pkg/util.py" in seeds else 0.05
            return {"scores": [["tests/test_core.py", chance]], "results": []}

        rows = reverse.rank(self.history, self.repo.path, "local/repo", self.head, ["tests/test_core.py"],
                            window=5, shortlist=2, forecast=fake)
        order = [self.history.shas[r["index"]] for r in rows]
        self.assertEqual(order[0], self.direct)
        self.assertEqual(order[1], self.culprit)
        self.assertEqual(rows[1]["chance"], 0.6)
        self.assertEqual(len(calls), 2)  # the model runs only on the shortlist
        described = reverse.describe(self.history, rows[1])
        self.assertIn("60%", described["reason"])


class SZZTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from neural_cartographer.insight import szz

        cls.szz = szz
        cls.cache = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.saved = gitdata.CACHE
        gitdata.CACHE = Path(cls.cache.name)
        repo = Repository()
        cls.repo = repo
        repo.commit({"lib/a.py": "def f():\n    return 1\n\ndef g():\n    return 2\n",
                     "tests/test_a.py": "from lib.a import f\n"}, "init")
        cls.culprit = repo.commit({"lib/a.py": "def f():\n    return 0\n\ndef g():\n    return 2\n"}, "change f")
        for i in range(3):
            repo.commit({f"lib/n{i}.py": f"N = {i}\n"}, f"noise {i}")
        cls.fix = repo.commit({"lib/a.py": "def f():\n    return 1\n\ndef g():\n    return 2\n",
                               "tests/test_a.py": "from lib.a import f\nassert f() == 1\n"}, "fix f regression")
        cls.history = gitdata.History(repo.path, cls.fix)
        cls.history._build()

    @classmethod
    def tearDownClass(cls):
        gitdata.CACHE = cls.saved

    def test_blame_finds_the_commit_that_introduced_the_fixed_line(self):
        found = self.szz.queries(self.history, self.repo.path, window=4, per_repository=5)
        self.assertEqual(len(found), 1)
        query = found[0]
        self.assertEqual(query["targets"], ["tests/test_a.py"])
        self.assertEqual(query["culprits"], [self.culprit])
        self.assertFalse(query["culprit_touched_target"])

    def test_metrics_and_bootstrap(self):
        m = self.szz.metrics([1, 4, None, 10])
        self.assertEqual(m["hit_at_1"], 0.25)
        self.assertEqual(m["hit_at_5"], 0.5)
        self.assertAlmostEqual(m["mrr"], (1 + 0.25 + 0.1) / 4)
        interval = self.szz.bootstrap({"a": 0.5, "b": 0.7}, {"a": 0.3, "b": 0.3}, draws=200)
        self.assertGreater(interval["lower"], 0)


class InsightRouteTests(unittest.TestCase):
    def setUp(self):
        from types import SimpleNamespace

        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        from neural_cartographer.insight import api

        core = SimpleNamespace(app=FastAPI())
        api.install(core)
        self.client = TestClient(core.app)

    def test_inputs_are_validated(self):
        self.assertEqual(self.client.post("/api/insight/precedents", json={"repo": "../x", "seeds": ["a.py"]}).status_code, 422)
        self.assertEqual(self.client.post("/api/insight/precedents", json={"repo": "a/b", "seeds": ["../a.py"]}).status_code, 422)
        self.assertEqual(self.client.get("/api/insight/commit", params={"repo": "a/b", "sha": "zz"}).status_code, 422)
        self.assertEqual(self.client.post("/api/insight/suspects", json={"repo": "a/b", "window": 1000}).status_code, 422)

    def test_unknown_repository_is_reported(self):
        response = self.client.get("/api/insight/hotspots", params={"repo": "nobody/nothing-here"})
        self.assertEqual(response.status_code, 422)
        self.assertIn("not cloned", response.json()["detail"])
