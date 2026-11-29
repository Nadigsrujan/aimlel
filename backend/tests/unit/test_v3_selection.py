import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from fastapi import FastAPI
from fastapi.testclient import TestClient
from neural_cartographer.jobs.store import JobStore
from v3 import runtime, selection

FIXTURE = json.loads((ROOT / "artifacts/v3/runtime-fixture.json").read_text(encoding="utf-8"))


def row(test, status, duration=1.0, coverage=None, phase="call", failure=""):
    reports = [{"id": test, "phase": phase, "status": "failed" if status == "failed" else "passed", "failure": failure}]
    return {"test": test, "status": status, "duration_seconds": duration, "coverage": coverage or {}, "reports": reports}


class LineSetTests(unittest.TestCase):
    def test_insertion_only_has_no_parent_lines_but_has_context_and_patched_lines(self):
        before = "a\nb\nc\n"
        after = "a\nb\nNEW\nc\n"
        sets = selection.line_sets([("m.py", before, after)])
        self.assertEqual(sets["parent"], set())
        self.assertEqual(sets["context"], {("m.py", 2), ("m.py", 3)})
        self.assertEqual(sets["patched"], {("m.py", 3)})

    def test_deletion_and_replacement(self):
        deleted = selection.line_sets([("m.py", "a\nb\nc\n", "a\nc\n")])
        self.assertEqual(deleted["parent"], {("m.py", 2)})
        self.assertEqual(deleted["patched"], set())
        replaced = selection.line_sets([("m.py", "a\nb\nc\n", "a\nB\nc\n")])
        self.assertEqual(replaced["parent"], {("m.py", 2)})
        self.assertEqual(replaced["patched"], {("m.py", 2)})
        removed_file = selection.line_sets([("m.py", "a\nb\n", None)])
        self.assertEqual(removed_file["parent"], {("m.py", 1), ("m.py", 2)})
        self.assertEqual(removed_file["patched"], set())


class OutcomeTests(unittest.TestCase):
    def test_failure_classes_follow_recorded_evidence(self):
        cases = [
            row("a", "passed"),
            row("b", "failed", failure="E       AssertionError: 1 != 2"),
            row("c", "failed", failure="ZeroDivisionError: division by zero"),
            row("d", "failed", phase="setup", failure="fixture 'db' not found"),
            {"test": "e", "status": "timeout"},
            {"test": "f", "status": "infrastructure_error"},
            row("g", "skipped"),
        ]
        self.assertEqual(
            selection.classes(cases),
            {"a": "passed", "b": "assertion", "c": "exception", "d": "setup", "e": "timeout", "f": "infrastructure", "g": "skipped"},
        )

    def test_recorded_fixture_failures_are_assertions(self):
        verification = FIXTURE["verification"]
        patched = selection.classes(verification["patched"])
        self.assertEqual(patched["test_pricing.py::test_bulk_price"], "assertion")
        self.assertEqual(patched["test_pricing.py::test_unrelated"], "passed")

    def test_flaky_needs_two_disagreeing_observations(self):
        one = {"baseline": [row("t", "passed")], "patched": [row("t", "failed", failure="AssertionError")]}
        two = {"baseline": [row("t", "passed")], "patched": [row("t", "passed")]}
        self.assertEqual(selection.stability([one])["patched"]["t"]["verdict"], "single observation")
        self.assertEqual(selection.stability([one, two])["patched"]["t"]["verdict"], "flaky")
        self.assertEqual(selection.stability([one, two])["baseline"]["t"]["verdict"], "stable pass")
        timeouts = [{"patched": [{"test": "t", "status": "timeout"}]}] * 2
        self.assertEqual(selection.stability(timeouts)["patched"]["t"]["verdict"], "inconsistent infrastructure")


class PlanningTests(unittest.TestCase):
    def test_budget_bases_are_labelled_and_change_with_the_budget(self):
        baseline = [
            row("t1", "passed", 2.0, {"m.py": [1, 2]}),
            row("t2", "passed", 2.0, {"m.py": [2]}),
        ]
        patched = [
            row("t1", "passed", 2.0, {"m.py": [1, 2, 3]}),
            row("t2", "passed", 1.0, {"m.py": [3]}),
        ]
        result = {
            "baseline": baseline,
            "patched": patched,
            "affected_parent_lines": [["m.py", 1], ["m.py", 2]],
            "context_parent_lines": [["m.py", 2]],
            "patched_changed_lines": [["m.py", 3]],
        }
        parent = runtime.budget_plan(result, 10, "parent")
        self.assertEqual([r["test"] for r in parent["selected"]], ["t1"])
        self.assertEqual(parent["coverage_source"], "baseline run")
        added = runtime.budget_plan(result, 10, "patched")
        self.assertEqual([r["test"] for r in added["selected"]], ["t2"])
        self.assertEqual(added["coverage_source"], "patched run")
        self.assertIn("Inserted", added["basis_description"])
        duplicate = runtime.budget_plan({**result, "affected_parent_lines": [["m.py", 2]]}, 10, "parent")
        self.assertEqual(len(duplicate["selected"]), 1)
        tight = runtime.budget_plan(result, 1.5, "parent")
        self.assertEqual(tight["selected"], [])
        with self.assertRaisesRegex(ValueError, "predates"):
            runtime.budget_plan({"baseline": [], "patched": [], "affected_parent_lines": []}, 10, "patched")

    def test_orderings_use_the_same_cases_and_budget(self):
        verification = FIXTURE["verification"]
        report = selection.orderings(
            verification["baseline"],
            verification["patched"],
            verification["outcomes"]["newly_failed"],
            {tuple(line) for line in verification["affected_parent_lines"]},
            30.0,
        )
        names = [r["ordering"] for r in report["orderings"]]
        self.assertEqual(names, ["seeded random", "shortest first", "coverage per second"])
        for item in report["orderings"]:
            self.assertEqual(sorted(item["order"]), report["cases"])
            self.assertEqual(item["failures_found"], 1)
            self.assertIsNotNone(item["apfd"])
        coverage = report["orderings"][2]
        self.assertEqual(coverage["order"][0], "test_pricing.py::test_bulk_price")
        self.assertAlmostEqual(coverage["apfd"], 1 - 1 / 3 + 1 / 6)
        nothing = selection.orderings([], [row("a", "passed")], [], set(), 5)
        self.assertIsNone(nothing["orderings"][0]["apfd"])


class RetryRouteTests(unittest.TestCase):
    def setUp(self):
        self.folder = TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.core = SimpleNamespace(app=FastAPI(), ROOT=Path(self.folder.name))
        runtime.install(self.core)
        self.client = TestClient(self.core.app)
        self.store = JobStore(Path(self.folder.name) / "artifacts/jobs/v3-runtime.sqlite")

    def finished(self, **fields):
        job, _ = self.store.create("fixture/example", maximum=5)
        self.store.update(job, status="processed", revision="c" * 40, patch_sha256="d" * 64, **fields)
        return job

    def test_retry_requires_approval_and_original_tests(self):
        job = self.finished(patch="p", tests=["t.py::a"], attempt=1, result={})
        self.assertEqual(self.client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": False}).status_code, 422)
        self.assertEqual(self.client.post("/api/v3/runtime/jobs/" + "0" * 32 + "/retry", json={"approved": True}).status_code, 404)
        self.assertEqual(
            self.client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": True, "tests": ["t.py::other"]}).status_code,
            422,
        )
        old = self.finished(result={})
        self.assertEqual(self.client.post(f"/api/v3/runtime/jobs/{old}/retry", json={"approved": True}).status_code, 409)

    def test_retry_launches_a_linked_attempt(self):
        job = self.finished(patch="p", tests=["t.py::a"], attempt=1, result={})
        with patch.object(runtime, "status", return_value={"available": False, "reason": "offline"}):
            self.assertEqual(self.client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": True}).status_code, 409)

        class Snap:
            def __init__(self, core, repo, revision):
                self.repo, self.revision = repo, revision

            def source(self, path, missing_ok=False):
                return ""

        started = []
        with (
            patch.object(runtime, "status", return_value={"available": True, "image": "i", "endpoint": "e"}),
            patch.object(runtime, "Snapshot", Snap),
            patch.object(runtime.patches, "entries", return_value={}),
            patch.object(runtime, "archive", return_value=""),
            patch.object(runtime.threading, "Thread", return_value=SimpleNamespace(start=lambda: started.append(1))),
        ):
            response = self.client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": True})
        self.assertEqual(response.status_code, 202, response.text)
        retried = response.json()
        self.assertEqual((retried["retry_of"], retried["attempt"], retried["tests"]), (job, 2, ["t.py::a"]))
        self.assertEqual(started, [1])
        self.assertEqual(self.client.post(f"/api/v3/runtime/jobs/{retried['job']}/retry", json={"approved": True}).status_code, 409)

    def test_repeated_retries_number_attempts_across_the_family(self):
        job = self.finished(patch="p", tests=["t.py::a"], attempt=1, result={})
        self.finished(patch="p", tests=["t.py::a"], attempt=2, retry_of=job, result={})

        class Snap:
            def __init__(self, core, repo, revision):
                self.repo, self.revision = repo, revision

            def source(self, path, missing_ok=False):
                return ""

        with (
            patch.object(runtime, "status", return_value={"available": True, "image": "i", "endpoint": "e"}),
            patch.object(runtime, "Snapshot", Snap),
            patch.object(runtime.patches, "entries", return_value={}),
            patch.object(runtime, "archive", return_value=""),
            patch.object(runtime.threading, "Thread", return_value=SimpleNamespace(start=lambda: None)),
        ):
            response = self.client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": True})
        self.assertEqual(response.status_code, 202, response.text)
        self.assertEqual((response.json()["retry_of"], response.json()["attempt"]), (job, 3))

    def test_stability_collects_the_original_and_its_retries(self):
        verification = FIXTURE["verification"]
        first = self.finished(patch="p", tests=["x"], attempt=1, result=verification)
        self.finished(patch="p", tests=["x"], attempt=2, retry_of=first, result=verification)
        value = self.client.get(f"/api/v3/runtime/jobs/{first}/stability").json()
        self.assertEqual(value["attempts"], 2)
        verdicts = value["stability"]["patched"]
        self.assertEqual(verdicts["test_pricing.py::test_bulk_price"]["verdict"], "stable failure")
        self.assertEqual(verdicts["test_pricing.py::test_unrelated"]["verdict"], "stable pass")

    def test_plan_and_orderings_are_bound_to_the_job(self):
        job = self.finished(result=FIXTURE["verification"], patch="p", tests=["x"])
        planned = self.client.post("/api/v3/runtime/plan", json={"job": job, "seconds": 30}).json()
        self.assertEqual((planned["job"], planned["patch_sha256"], planned["basis"]), (job, "d" * 64, "parent"))
        self.assertEqual([r["test"] for r in planned["selected"]], ["test_pricing.py::test_bulk_price"])
        self.assertEqual(self.client.post("/api/v3/runtime/plan", json={"job": job, "seconds": 30, "basis": "patched"}).status_code, 409)
        ordered = self.client.post("/api/v3/runtime/orderings", json={"job": job}).json()
        self.assertEqual(ordered["job"], job)
        self.assertEqual(len(ordered["orderings"]), 3)


if __name__ == "__main__":
    unittest.main()
