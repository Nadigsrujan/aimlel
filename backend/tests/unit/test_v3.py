import importlib.util
import math
import os
from pathlib import Path
import sys
from types import SimpleNamespace
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts"))

from fastapi.testclient import TestClient
import api
from v3 import changes, patches, ranking, relations, runtime, symbols, temporal
from v3.scenarios import ScenarioStore


REVISION = "a" * 40


class Fixture:
    repo = "fixture/example"
    revision = REVISION
    files = {
        "package/service.py": "def route(value):\n    return value\n",
        "package/caller.py": "from .service import route as handle\n\ndef caller():\n    return handle(1)\n",
        "package/shadowed.py": "from .service import route as handle\n\ndef caller(handle):\n    return handle(1)\n",
    }

    def source(self, path, missing_ok=False):
        return self.files.get(path) if missing_ok else self.files[path]

    def sources(self, paths):
        return ((path, self.files[path]) for path in sorted(paths))


class ChangeAnalysisTests(unittest.TestCase):
    def test_reports_observed_changes_and_locations(self):
        events = changes.compare(
            Fixture.repo,
            REVISION,
            "package/service.py",
            Fixture.files["package/service.py"],
            "def route(value, default=0):\n    if value < 0:\n        raise ValueError()\n    return default\n",
        )
        self.assertEqual(len(events), 1)
        item = events[0]
        self.assertEqual(
            (item.symbol, item.old_span, item.new_span), ("route", (1, 2), (1, 4))
        )
        self.assertEqual(item.provenance, "ast_observed")
        self.assertEqual(
            set(item.categories),
            {
                "signature_change",
                "parameter_default_change",
                "return_expression_change",
                "exception_change",
                "control_flow_change",
            },
        )
        self.assertNotEqual(item.before_sha256, item.after_sha256)

    def test_rename_and_formatting_are_distinguished(self):
        old = "def route(x):\n    return x\n"
        rename = changes.compare(
            Fixture.repo,
            REVISION,
            "package/service.py",
            old,
            old.replace("route", "handle"),
        )
        formatted = changes.compare(
            Fixture.repo, REVISION, "package/service.py", old, "# comment\n" + old
        )
        self.assertEqual(rename[0].categories, ["possible_rename"])
        self.assertEqual(rename[0].confidence, "inferred")
        self.assertEqual(formatted[0].categories, ["formatting_only"])
        self.assertEqual(formatted[0].magnitude, 0)

    def test_patch_requires_exact_context(self):
        valid = "--- a/package/service.py\n+++ b/package/service.py\n@@ -1,2 +1,2 @@\n def route(value):\n-    return value\n+    return 0\n"
        value = patches.sources(Fixture(), valid)
        self.assertEqual(
            value["package/service.py"][1], "def route(value):\n    return 0\n"
        )
        with self.assertRaisesRegex(ValueError, "context does not match"):
            patches.sources(
                Fixture(), valid.replace("-    return value", "-    return old")
            )

    def test_cross_file_aliases_resolve_but_shadowed_names_do_not(self):
        graph = {"nodes": [{"kind": "file", "path": path} for path in Fixture.files]}
        built = relations.build(Fixture(), graph, {"package/service.py"})
        seed = changes.identifier(Fixture.repo, REVISION, "package/service.py", "route")
        view = relations.propagation(built, [seed])
        self.assertEqual(
            {row["path"] for row in view["nodes"]},
            {"package/service.py", "package/caller.py"},
        )
        self.assertTrue(any(row["relation"] == "CALLS" for row in view["edges"]))
        self.assertTrue(all(row["revision"] == REVISION for row in view["edges"]))
        self.assertGreater(built["unresolved"]["package/shadowed.py"], 0)

    def test_temporal_windows_are_based_on_the_snapshot_cutoff(self):
        events = [
            {
                "timestamp": 100 * 86400,
                "changes": [
                    {"status": "M", "path": "a.py"},
                    {"status": "M", "path": "b.py"},
                ],
            },
            {
                "timestamp": 95 * 86400,
                "changes": [
                    {"status": "M", "path": "a.py"},
                    {"status": "M", "path": "b.py"},
                ],
            },
        ]
        snapshot = SimpleNamespace(
            clone=Path("."), processed=Path("."), revision=REVISION
        )
        with (
            patch.object(temporal, "git", return_value=b"8640000"),
            patch("pathlib.Path.is_file", return_value=True),
            patch.object(temporal, "past_events", return_value=events) as eligible,
        ):
            result = temporal.features(
                snapshot, {"a.py"}, window_days=10, half_life_days=5
            )
        self.assertEqual(result["rows"]["b.py"]["decayed_cochange"], 1.5)
        self.assertEqual(eligible.call_args.args[1], REVISION)

    def test_symbol_labels_require_an_existing_unambiguous_definition(self):
        path = "package/service.py"
        old = (
            "def edit():\n    return 1\ndef duplicate(): pass\ndef duplicate(): pass\n"
        )
        new = (
            "def edit():\n    return 2\ndef duplicate(): return 3\ndef added(): pass\n"
        )
        self.assertEqual(
            symbols.observed_labels(Fixture.repo, REVISION, path, old, new),
            {changes.identifier(Fixture.repo, REVISION, path, "edit")},
        )

    def test_runtime_coverage_links_keep_test_and_snapshot_provenance(self):
        observation = {
            "test": "test_example.py::test_route",
            "coverage": {"package/service.py": [2]},
        }
        prior = runtime._coverage_links(Fixture(), [observation], {})["links"][0]
        patched = runtime._coverage_links(Fixture(), [observation], {}, "c" * 64)[
            "links"
        ][0]
        self.assertEqual(
            (prior["symbol"], prior["lines"], prior["revision"]),
            ("route", [2], REVISION),
        )
        self.assertNotEqual(prior["symbol_id"], patched["symbol_id"])
        self.assertEqual(patched["patch_sha256"], "c" * 64)


class RuntimeTests(unittest.TestCase):
    def test_runtime_refuses_remote_docker_endpoint(self):
        with (
            patch.dict(
                os.environ,
                {
                    "DOCKER_HOST": "tcp://example.test:2375",
                    "DOCKER_CONTEXT": "",
                    "NC_V3_RUNNER_IMAGE": "sha256:" + "b" * 64,
                },
            ),
            patch.object(runtime.shutil, "which", return_value="docker"),
            patch.object(runtime.subprocess, "run") as invoke,
        ):
            self.assertFalse(runtime.status()["available"])
            invoke.assert_not_called()

    def test_budget_accounts_for_redundant_coverage(self):
        rows = [
            {
                "test": "t1",
                "status": "passed",
                "duration_seconds": 4.0,
                "coverage": {"a.py": [1, 2]},
            },
            {
                "test": "t2",
                "status": "passed",
                "duration_seconds": 3.0,
                "coverage": {"a.py": [1, 2]},
            },
            {
                "test": "t3",
                "status": "passed",
                "duration_seconds": 3.0,
                "coverage": {"a.py": [3]},
            },
        ]
        plan = runtime.prioritize(rows, {("a.py", i) for i in (1, 2, 3)}, 6.0)
        self.assertEqual([row["test"] for row in plan["selected"]], ["t2", "t3"])
        self.assertEqual(plan["excluded"], ["t1"])
        self.assertEqual(plan["estimated_seconds"], 6)

    def test_runtime_requires_approval_and_available_isolation(self):
        request = {
            "repo": Fixture.repo,
            "patch": "patch",
            "tests": ["tests/test_example.py::test_call"],
        }
        client = TestClient(api.app)
        with patch.object(
            runtime, "status", return_value={"available": False, "reason": "offline"}
        ):
            self.assertEqual(
                client.post(
                    "/api/v3/runtime/verify", json={**request, "approved": False}
                ).status_code,
                422,
            )
            self.assertEqual(
                client.post(
                    "/api/v3/runtime/verify", json={**request, "approved": True}
                ).status_code,
                409,
            )
        args = runtime.command("docker", "sha256:" + "b" * 64, "test-runner")
        self.assertEqual(args[args.index("--network") + 1], "none")
        self.assertIn("--read-only", args)
        self.assertNotIn("--mount", args)

    def test_observed_status_comparison_preserves_infrastructure_errors(self):
        before = [
            {"test": "a", "status": "passed"},
            {"test": "b", "status": "failed"},
            {"test": "c", "status": "passed"},
        ]
        after = [
            {"test": "a", "status": "failed"},
            {"test": "b", "status": "failed"},
            {"test": "c", "status": "infrastructure_error"},
        ]
        outcomes = runtime.compare(before, after)
        self.assertEqual(outcomes["newly_failed"], ["a"])
        self.assertEqual(outcomes["already_failed"], ["b"])
        self.assertEqual(outcomes["inconclusive"], ["c"])

    def test_scenario_storage_is_deterministic_and_revision_scoped(self):
        data = {
            "repo": Fixture.repo,
            "revision": REVISION,
            "seed": "a.py",
            "events": [{"categories": ["signature_change"]}],
        }
        with TemporaryDirectory() as directory:
            store = ScenarioStore(Path(directory) / "test.sqlite")
            saved = store.save(data)
            self.assertEqual(store.save(data), saved)
            self.assertEqual(store.get(saved["id"]), saved)
            self.assertEqual(len(store.list(Fixture.repo, REVISION)), 1)
            self.assertEqual(store.list(Fixture.repo, "b" * 40), [])

    def test_reviews_update_existing_candidates_without_duplicate_counts(self):
        data = {
            "repo": Fixture.repo,
            "revision": REVISION,
            "seed": "a.py",
            "events": [],
            "candidates": [{"path": "b.py"}],
        }
        with TemporaryDirectory() as directory:
            store = ScenarioStore(Path(directory) / "test.sqlite")
            saved = store.save(data)["id"]
            self.assertEqual(store.reviews(saved), [])
            self.assertIsNone(store.review("missing", "b.py", "unsure", ""))
            with self.assertRaisesRegex(ValueError, "shown"):
                store.review(saved, "c.py", "unsure", "")
            store.review(saved, "b.py", "unsure", "")
            revised = store.review(saved, "b.py", "relevant", "Calls the seed")
            self.assertEqual(store.reviews(saved), [revised])
            self.assertEqual(store.review_counts(), {"relevant": 1})


@unittest.skipUnless(
    importlib.util.find_spec("xgboost")
    and (api.ROOT / "data/raw/pallets__flask").is_dir(),
    "the local model runtime and prepared Flask repository are required",
)
class LiveModelTests(unittest.TestCase):
    def test_frozen_lambdamart_uses_complete_pool_and_real_contributions(self):
        client = TestClient(api.app)
        self.assertIn(ranking.RANKER, client.get("/api/v1/models").json()["rankers"])
        body = {
            "repo": "pallets/flask",
            "seed": "src/flask/sansio/scaffold.py",
            "top_k": 5,
            "ranker": ranking.RANKER,
        }
        response = client.post("/api/v1/analysis", json=body)
        self.assertEqual(response.status_code, 200, response.text)
        data = response.json()
        self.assertGreater(data["candidate_count"], len(data["candidates"]))
        for entry in data["candidates"]:
            detail = entry["model_explanation"]
            self.assertTrue(
                math.isclose(
                    entry["score"],
                    detail["bias"]
                    + sum(row["contribution"] for row in detail["features"]),
                    abs_tol=1e-5,
                )
            )
        self.assertEqual(data, client.post("/api/v1/analysis", json=body).json())

    def test_v3_ranking_changes_with_the_actual_input_context(self):
        client = TestClient(api.app)
        body = {
            "repo": "pallets/flask",
            "mode": "hypothesis",
            "path": "src/flask/sansio/scaffold.py",
            "symbol": "Scaffold::route",
        }
        output = []
        for operation in ("add_required_parameter", "change_return"):
            response = client.post(
                "/api/v3/scenarios",
                json={
                    "change": {**body, "operations": [operation]},
                    "top_k": 5,
                    "mask": "history",
                    "persist": False,
                },
            )
            self.assertEqual(response.status_code, 200, response.text)
            value = response.json()
            self.assertFalse(value["source_applied"])
            self.assertTrue(value["intervention"]["features"])
            symbol_rank = value["symbol_ranking"]
            self.assertEqual(symbol_rank["ranker"], symbols.NAME)
            self.assertGreater(
                symbol_rank["candidate_count"], len(symbol_rank["candidates"])
            )
            for row in symbol_rank["candidates"]:
                detail = row["model_explanation"]
                self.assertEqual(row["revision"], value["revision"])
                self.assertEqual(
                    row["id"],
                    changes.identifier(
                        value["repo"], row["revision"], row["path"], row["symbol"]
                    ),
                )
                self.assertAlmostEqual(
                    row["score"],
                    detail["bias"]
                    + sum(item["contribution"] for item in detail["features"]),
                    places=5,
                )
            output.append(value)
        self.assertNotEqual(
            [row["path"] for row in output[0]["candidates"]],
            [row["path"] for row in output[1]["candidates"]],
        )
        self.assertEqual(output[0]["baseline"], output[1]["baseline"])
