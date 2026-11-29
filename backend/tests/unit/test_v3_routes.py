import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from fastapi.testclient import TestClient

import api

FLASK = ROOT / "data/manifests/pallets__flask.json"


def flask_ready():
    return FLASK.is_file() and (ROOT / "data/raw/pallets__flask").is_dir()


@unittest.skipUnless(flask_ready(), "Local Flask corpus not installed")
class FlaskRouteTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(api.app)
        cls.demo = cls.client.get("/api/v3/demo").json()
        cls.revision = json.loads(FLASK.read_text())["revision"]

    def request(self, patch):
        return {"repo": "pallets/flask", "revision": self.revision, "mode": "patch", "patch": patch}

    def test_demo_patch_is_served_and_matches_the_checked_in_example(self):
        self.assertTrue(self.demo["available"], self.demo.get("reason"))
        example = (ROOT / "examples/v3/flask-graph-diff.patch").read_text(encoding="utf-8")
        self.assertEqual(self.demo["patch"], example)
        self.assertEqual(self.demo["fixture"]["outcomes"]["newly_failed"], ["test_pricing.py::test_bulk_price"])

    def test_graph_diff_on_flask_keeps_the_clone_unchanged(self):
        response = self.client.post("/api/v3/graph-diff", json=self.request(self.demo["patch"]))
        self.assertEqual(response.status_code, 200, response.text)
        diff = response.json()
        self.assertEqual([r["symbol"] for r in diff["symbols"]["added"]], ["get_debug_mode"])
        self.assertEqual([r["symbol"] for r in diff["symbols"]["removed"]], ["get_load_dotenv"])
        moved = {
            (e["source"]["symbol"], e["relation"], e["target"]["symbol"])
            for e in diff["edges"]["added"]
            if e["cross_file"]
        }
        self.assertIn(("ScriptInfo::load_app", "CALLS", "get_debug_mode"), moved)
        self.assertTrue(diff["clone_unchanged"])
        self.assertTrue(any(e["source"]["symbol"] == "Flask::run" for e in diff["broken_references"]))
        self.assertTrue(diff["identity"]["patched"].startswith(self.revision + "+patch:"))

    def test_graph_diff_reports_malformed_context_code(self):
        broken = self.demo["patch"].replace("-            app.debug = get_debug_flag()", "-            app.debug = other()")
        response = self.client.post("/api/v3/graph-diff", json=self.request(broken))
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"]["code"], "malformed_context")

    def test_patch_forecast_carries_the_patch_digest_used_by_the_plan(self):
        response = self.client.post(
            "/api/v3/scenarios",
            json={"change": self.request(self.demo["patch"]), "persist": False},
        )
        self.assertEqual(response.status_code, 200, response.text)
        forecast = response.json()
        diff = self.client.post("/api/v3/graph-diff", json=self.request(self.demo["patch"])).json()
        self.assertEqual(forecast["patch_sha256"], diff["patch_sha256"])
        self.assertEqual(forecast["revision"], diff["base_revision"])


if __name__ == "__main__":
    unittest.main()
