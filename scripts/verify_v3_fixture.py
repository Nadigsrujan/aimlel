"""Exercise the real verification API against a small, locally authored repository."""

from argparse import ArgumentParser
from difflib import unified_diff
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend/src"))

from fastapi import FastAPI
from fastapi.testclient import TestClient

from v3 import runtime

REPO = "fixture/observed-regression"
BEFORE = "def total(price, quantity):\n    return price * quantity\n"
AFTER = "def total(price, quantity):\n    return price + quantity\n"
TESTS = """from pricing import total


def test_bulk_price():
    assert total(5, 3) == 15


def test_unrelated():
    assert 2 + 2 == 4


def test_existing_failure():
    assert 1 == 2
"""
IDS = [
    f"test_pricing.py::{name}"
    for name in ("test_bulk_price", "test_unrelated", "test_existing_failure")
]


def response(result, code):
    if result.status_code != code:
        raise RuntimeError(
            f"Expected HTTP {code}, got {result.status_code}: {result.text}"
        )
    return result.json()


def verify(directory):
    clone = directory / "data/raw" / REPO.replace("/", "__")
    clone.mkdir(parents=True)
    env = {
        **os.environ,
        "GIT_CONFIG_COUNT": "0",
        "GIT_AUTHOR_DATE": "2025-01-01T00:00:00Z",
        "GIT_COMMITTER_DATE": "2025-01-01T00:00:00Z",
    }

    def git(*args):
        return subprocess.check_output(
            [
                "git",
                "-C",
                str(clone),
                "-c",
                "core.autocrlf=false",
                "-c",
                "user.name=V3 Fixture",
                "-c",
                "user.email=fixture@example.invalid",
                *args,
            ],
            env=env,
            text=True,
        ).strip()

    git("init", "-q")
    (clone / "pricing.py").write_bytes(BEFORE.encode())
    (clone / "test_pricing.py").write_bytes(TESTS.encode())
    git("add", "pricing.py", "test_pricing.py")
    git("commit", "-qm", "Initial fixture")
    revision = git("rev-parse", "HEAD")
    patch = "".join(
        unified_diff(
            BEFORE.splitlines(True),
            AFTER.splitlines(True),
            "a/pricing.py",
            "b/pricing.py",
        )
    )
    core = SimpleNamespace(
        app=FastAPI(),
        ROOT=directory,
        serve=SimpleNamespace(load_manifests=lambda: {REPO: {"revision": revision}}),
    )
    runtime.install(core)
    with TestClient(core.app) as client:
        ready = response(client.get("/api/v3/runtime/status"), 200)
        if not ready["available"]:
            raise RuntimeError(ready["reason"])
        request = {
            "repo": REPO,
            "revision": revision,
            "patch": patch,
            "tests": IDS,
            "approved": False,
        }
        response(client.post("/api/v3/runtime/verify", json=request), 422)
        job = response(
            client.post("/api/v3/runtime/verify", json={**request, "approved": True}),
            202,
        )["job"]
        deadline = time.monotonic() + 200
        while time.monotonic() < deadline:
            state = response(client.get(f"/api/v3/runtime/jobs/{job}"), 200)
            if state["status"] == "processed":
                break
            if state["status"] in {"failed", "cancelled"}:
                raise RuntimeError(json.dumps(state))
            time.sleep(0.5)
        else:
            client.post(f"/api/v3/runtime/jobs/{job}/cancel")
            raise RuntimeError("Fixture verification did not finish within 200 seconds")
        plan = response(
            client.post("/api/v3/runtime/plan", json={"job": job, "seconds": 30}), 200
        )
        extended = exercise(client, job) if EXTENDED else None
    result = state["result"]
    assert result["outcomes"]["newly_failed"] == [IDS[0]], result["outcomes"]
    assert result["outcomes"]["still_passing"] == [IDS[1]], result["outcomes"]
    assert result["outcomes"]["already_failed"] == [IDS[2]], result["outcomes"]
    assert [row["test"] for row in plan["selected"]] == [IDS[0]], plan
    assert plan["covered_changed_lines"] == plan["eligible_changed_lines"] == 1, plan
    assert plan["estimated_seconds"] <= plan["budget_seconds"], plan
    for stage in ("baseline", "patched"):
        assert any(
            link["path"] == "pricing.py"
            and link["symbol"] == "total"
            and link["test"] == IDS[0]
            and 2 in link["lines"]
            for link in result["coverage_graph"][stage]["links"]
        ), result["coverage_graph"][stage]
    assert not git("status", "--porcelain"), "The fixture working tree changed"
    report = {
        "repo": REPO,
        "patch_sha256": state["patch_sha256"],
        "verification": result,
        "plan": plan,
    }
    if extended:
        report["extended"] = extended
    return report


EXTENDED = False


def wait(client, job, limit=200):
    deadline = time.monotonic() + limit
    while time.monotonic() < deadline:
        state = response(client.get(f"/api/v3/runtime/jobs/{job}"), 200)
        if state["status"] == "processed":
            return state
        if state["status"] in {"failed", "cancelled"}:
            raise RuntimeError(json.dumps(state))
        time.sleep(0.5)
    client.post(f"/api/v3/runtime/jobs/{job}/cancel")
    raise RuntimeError(f"Job {job} did not finish within {limit} seconds")


def exercise(client, job):
    """Run the retry, stability, ordering and planning-basis routes for real."""
    response(client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": False}), 422)
    response(
        client.post(
            f"/api/v3/runtime/jobs/{job}/retry",
            json={"approved": True, "tests": ["test_pricing.py::not_in_the_original"]},
        ),
        422,
    )
    retries = []
    for _ in range(2):
        started = time.monotonic()
        retry = response(
            client.post(f"/api/v3/runtime/jobs/{job}/retry", json={"approved": True}), 202
        )["job"]
        state = wait(client, retry)
        retries.append(
            {
                "job": retry,
                "attempt": state.get("attempt"),
                "retry_of": state.get("retry_of"),
                "seconds": round(time.monotonic() - started, 2),
                "outcomes": state["result"]["outcomes"],
                "failure_classes": state["result"].get("failure_classes"),
            }
        )
    stability = response(client.get(f"/api/v3/runtime/jobs/{job}/stability"), 200)
    assert stability["attempts"] == 3, stability
    orderings = response(
        client.post("/api/v3/runtime/orderings", json={"job": job, "seconds": 30, "seed": 17}),
        200,
    )
    bases = {
        basis: response(
            client.post(
                "/api/v3/runtime/plan", json={"job": job, "seconds": 30, "basis": basis}
            ),
            200,
        )
        for basis in ("parent", "context", "patched")
    }
    return {
        "retries": retries,
        "stability": stability,
        "orderings": orderings,
        "bases": {
            basis: {
                "selected": [row["test"] for row in value["selected"]],
                "covered": value["covered_changed_lines"],
                "eligible": value["eligible_changed_lines"],
                "coverage_source": value["coverage_source"],
            }
            for basis, value in bases.items()
        },
    }


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument(
        "--report", type=Path, help="Write the observed fixture report to this file"
    )
    parser.add_argument(
        "--extended",
        action="store_true",
        help="Also run two approved retries, stability, ordering comparison and every planning basis",
    )
    args = parser.parse_args()
    global EXTENDED
    EXTENDED = args.extended
    with tempfile.TemporaryDirectory(prefix="nc-v3-fixture-") as temporary:
        report = verify(Path(temporary))
    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["verification"]["outcomes"], indent=2))
    print(json.dumps(report["plan"], indent=2))


if __name__ == "__main__":
    main()
