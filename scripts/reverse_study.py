"""Evaluate reverse mode ("what broke this?") on SZZ-labelled regressions.

    python scripts/reverse_study.py development   # validation projects; picks the strongest baseline
    python scripts/reverse_study.py freeze        # hash the protocol and code before the test run
    python scripts/reverse_study.py test          # run once on the fresh test projects

Per-repository results are written as they finish, so an interrupted run resumes.
"""

import argparse
import hashlib
import json
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend/src"))

from neural_cartographer.insight import reverse, szz  # noqa: E402
from neural_cartographer.v5 import service  # noqa: E402
from neural_cartographer.v5.gitdata import History  # noqa: E402

PROTOCOL = ROOT / "configs/experiments/reverse.json"
OUT = ROOT / "artifacts/reverse"
FROZEN = [PROTOCOL, *sorted((ROOT / "backend/src/neural_cartographer/insight").glob("*.py")),
          ROOT / "backend/src/neural_cartographer/v5/service.py", ROOT / "scripts/reverse_study.py",
          ROOT / "artifacts/models/v5/metadata.json"]


def digest(path):
    return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def log(*parts):
    print(time.strftime("%H:%M:%S"), *parts, flush=True)


def run_repository(repo, protocol, target):
    if target.is_file():
        return json.loads(target.read_text())
    clone, repo = service.locate(repo)
    history = History.load(clone)
    labelled = szz.queries(history, clone, protocol["window"], protocol["queries_per_repository"],
                           protocol["max_fix_commits_scanned"])
    log(repo, len(labelled), "labelled queries")
    rows_out = []
    for number, query in enumerate(labelled, 1):
        started = time.time()
        rows = reverse.rank(history, clone, repo, query["revision"], query["targets"], None, protocol["window"],
                            protocol["shortlist"], True, protocol["encoder"] != "off")
        ranks = szz.score(history, rows, query["culprits"])
        rows_out.append({**query, "ranks": ranks, "model_runs": sum(1 for r in rows if r["chance"] is not None),
                         "seconds": round(time.time() - started, 1)})
        log(repo, f"{number}/{len(labelled)}", ranks, f"{rows_out[-1]['seconds']}s")
    result = {"repo": repo, "head": history.revision, "queries": rows_out}
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(result, indent=1))
    return result


def summarise(results, protocol):
    names = list(szz.ORDERINGS)
    per_repo, pooled, indirect = {n: {} for n in names}, {n: [] for n in names}, {n: [] for n in names}
    counts = {}
    for item in results:
        queries = item["queries"]
        counts[item["repo"]] = len(queries)
        if len(queries) < protocol["minimum_queries_per_repository"]:
            continue
        for n in names:
            ranks = [q["ranks"][n] for q in queries]
            per_repo[n][item["repo"]] = szz.metrics(ranks)
            pooled[n] += ranks
            indirect[n] += [q["ranks"][n] for q in queries if not q["culprit_touched_target"]]
    macro = {n: {m: sum(v[m] for v in per_repo[n].values()) / max(1, len(per_repo[n]))
                 for m in ("hit_at_1", "hit_at_3", "hit_at_5", "mrr")} for n in names}
    return {
        "queries_per_repository": counts,
        "repositories_used": sorted(per_repo["model"]),
        "macro": macro,
        "pooled": {n: szz.metrics(pooled[n]) for n in names},
        "culprit_did_not_touch_failing_test": {n: szz.metrics(indirect[n]) for n in names},
        "per_repository": per_repo,
        "random_expectation": {"hit_at_5": 5 / protocol["window"], "note": "one culprit among the window, uniform order"},
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["development", "freeze", "test"])
    stage = parser.parse_args().stage
    protocol = json.loads(PROTOCOL.read_text())
    if stage == "freeze":
        development = OUT / "development.json"
        if not development.is_file():
            raise SystemExit("Run the development stage first")
        freeze = {"files": {str(p.relative_to(ROOT)).replace("\\", "/"): digest(p) for p in FROZEN},
                  "strongest_baseline": json.loads(development.read_text())["strongest_baseline"],
                  "frozen_at": time.strftime("%Y-%m-%dT%H:%M:%S")}
        (OUT / "freeze.json").write_text(json.dumps(freeze, indent=1))
        log("frozen", len(freeze["files"]), "files; baseline", freeze["strongest_baseline"])
        return
    if stage == "test":
        freeze_path = OUT / "freeze.json"
        if not freeze_path.is_file():
            raise SystemExit("Freeze first")
        freeze = json.loads(freeze_path.read_text())
        changed = [p for p, h in freeze["files"].items() if digest(ROOT / p) != h]
        if changed:
            raise SystemExit("Frozen files changed since the freeze: " + ", ".join(changed))
        if (OUT / "test.json").is_file():
            raise SystemExit("The test result already exists; it is never overwritten")
    repositories = protocol[stage]["repositories"]
    results = [run_repository(r, protocol, OUT / stage / (r.replace("/", "__") + ".json")) for r in repositories]
    summary = summarise(results, protocol)
    baselines = [n for n in szz.ORDERINGS if n != "model"]
    if stage == "development":
        summary["strongest_baseline"] = max(baselines, key=lambda n: (summary["macro"][n]["hit_at_5"], summary["macro"][n]["mrr"]))
    else:
        base = freeze["strongest_baseline"]
        summary["strongest_baseline"] = base
        a = {r: v["hit_at_5"] for r, v in summary["per_repository"]["model"].items()}
        b = {r: v["hit_at_5"] for r, v in summary["per_repository"][base].items()}
        summary["primary"] = {"metric": "macro hit@5", "model_minus_baseline": szz.bootstrap(a, b, 4000)}
        summary["primary"]["gate_met"] = summary["primary"]["model_minus_baseline"]["lower"] > 0
        a = {r: v["mrr"] for r, v in summary["per_repository"]["model"].items()}
        b = {r: v["mrr"] for r, v in summary["per_repository"][base].items()}
        summary["secondary_mrr"] = szz.bootstrap(a, b, 4000)
        summary["freeze"] = freeze["files"]
    summary["protocol"] = protocol["protocol"]
    (OUT / f"{stage}.json").write_text(json.dumps(summary, indent=1))
    log(json.dumps(summary["macro"], indent=1))
    log("strongest baseline:", summary["strongest_baseline"], summary.get("primary", ""))


if __name__ == "__main__":
    main()
