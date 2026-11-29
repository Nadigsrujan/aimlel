r"""Measure V3 API latency and memory on representative prepared repositories.

    .venv\Scripts\python.exe scripts\benchmark_v3.py

Writes artifacts/v3/performance.json. Each repository is measured in-process
through the FastAPI test client: one hypothetical-change forecast, one static
propagation and the graph payload size, plus the Flask graph diff. Times are
wall clock on this machine; memory is Python-heap peak from tracemalloc
(native allocations such as XGBoost's are not included).
"""
import ast
import json
from pathlib import Path
import platform
import statistics
import sys
import time
import tracemalloc

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from fastapi.testclient import TestClient  # noqa: E402

import api  # noqa: E402
from v3.changes import definitions  # noqa: E402
from v3.snapshots import Snapshot  # noqa: E402

REPOS = [
    "psf/requests",
    "pallets/flask",
    "Textualize/rich",
    "celery/celery",
    "sphinx-doc/sphinx",
    "fastapi/fastapi",
]
RUNS = 3


def pick_symbol(core, repo):
    """The first top-level function in the largest non-test source file."""
    snapshot = Snapshot(core, repo)
    graph = snapshot.graph()
    sizes = {}
    for node in graph["nodes"]:
        if node["kind"] == "function" and "test" not in node["path"]:
            sizes[node["path"]] = sizes.get(node["path"], 0) + 1
    for path in sorted(sizes, key=lambda p: (-sizes[p], p)):
        try:
            found, _ = definitions(ast.parse(snapshot.source(path)))
        except (SyntaxError, ValueError):
            continue
        names = [n for n, (kind, _) in found.items() if kind == "function"]
        if names:
            return snapshot, graph, path, names[0]
    raise ValueError(f"No function found in {repo}")


def timed(call):
    times = []
    for _ in range(RUNS):
        start = time.perf_counter()
        response = call()
        times.append(time.perf_counter() - start)
        if response.status_code != 200:
            raise RuntimeError(response.text[:300])
    return {"median_seconds": statistics.median(times), "runs": times}


def main():
    client = TestClient(api.app)
    core = api
    manifests = core.serve.load_manifests()
    rows = []
    for repo in REPOS:
        key = repo.replace("/", "__")
        if repo not in manifests or not (ROOT / "data/raw" / key).is_dir():
            rows.append({"repo": repo, "status": "not prepared"})
            continue
        snapshot, graph, path, symbol = pick_symbol(core, repo)
        files = sum(1 for n in graph["nodes"] if n["kind"] == "file")
        change = {
            "repo": repo,
            "revision": snapshot.revision,
            "mode": "hypothesis",
            "path": path,
            "symbol": symbol,
            "operations": ["change_return"],
        }
        tracemalloc.start()
        forecast = timed(lambda: client.post("/api/v3/scenarios", json={"change": change, "persist": False}))
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        propagation = timed(lambda: client.post("/api/v3/propagation", json=change))
        payload = len(json.dumps(graph).encode())
        rows.append(
            {
                "repo": repo,
                "status": "measured",
                "files": files,
                "entities": len(graph["nodes"]),
                "graph_payload_bytes": payload,
                "change": f"{path}::{symbol} change_return",
                "forecast": forecast,
                "forecast_python_peak_bytes": peak,
                "propagation": propagation,
            }
        )
        print(f"{repo}: {files} files, forecast {forecast['median_seconds']:.2f}s, propagation {propagation['median_seconds']:.2f}s")
    patch_path = ROOT / "examples/v3/flask-graph-diff.patch"
    flask = manifests.get("pallets/flask")
    graph_diff = None
    if flask and patch_path.is_file():
        request = {"repo": "pallets/flask", "revision": flask["revision"], "mode": "patch", "patch": patch_path.read_text(encoding="utf-8")}
        graph_diff = timed(lambda: client.post("/api/v3/graph-diff", json=request))
        print(f"pallets/flask graph diff {graph_diff['median_seconds']:.2f}s")
    report = {
        "schema_version": "v3-performance-v1",
        "measured": time.strftime("%Y-%m-%d"),
        "machine": {"python": platform.python_version(), "platform": platform.platform(), "processor": platform.processor()},
        "runs_per_measurement": RUNS,
        "method": __doc__.strip().splitlines()[3:],
        "repositories": rows,
        "flask_graph_diff": graph_diff,
    }
    out = ROOT / "artifacts/v3/performance.json"
    out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print("wrote", out.relative_to(ROOT))


if __name__ == "__main__":
    main()
