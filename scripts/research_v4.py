r"""Run the preregistered V4 exploratory experiments.

    .venv\Scripts\python.exe scripts\research_v4.py freeze
    .venv\Scripts\python.exe scripts\research_v4.py collect dev
    .venv\Scripts\python.exe scripts\research_v4.py collect test
    .venv\Scripts\python.exe scripts\research_v4.py report

`freeze` hashes the protocol and this implementation before any test data is
touched. Later stages refuse to run if those files changed. `report` fits on
development cases only and writes artifacts/v4/report.json exactly once.
"""

from argparse import ArgumentParser
from collections import defaultdict
from hashlib import sha256
import itertools
import json
import math
from pathlib import Path
import random
from statistics import mean, median
import subprocess
import sys
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from train_v3_symbols import ROOT, case
from evaluate_v3 import CHANGE_MASK, measure, query_order, _hash
from neural_cartographer.candidates import ranking as candidate_ranking
from neural_cartographer.features.history import past_events
from neural_cartographer.graph.structure import resolve_imports
from neural_cartographer.ingest.pipeline import git, history, write
from v3 import changes, conditioned, ranking, symbols
from v3.snapshots import Snapshot
from v4 import calibration, encoder, gnn

PROTOCOL = ROOT / "configs/experiments/v4-exploratory.json"
OUT = ROOT / "artifacts/v4"
EXP = ROOT / "artifacts/jobs/v4"
FREEZE = OUT / "freeze.json"
REPORT = OUT / "report.json"
FILES = (
    "configs/experiments/v4-exploratory.json",
    "scripts/research_v4.py",
    "scripts/v4/__init__.py",
    "scripts/v4/calibration.py",
    "scripts/v4/encoder.py",
    "scripts/v4/gnn.py",
    "artifacts/v3/holdout-freeze.json",
    "artifacts/v3/change-ltr.json",
    "artifacts/releases/v2-models.zip",
)
WINDOW_DAYS, HALF_LIFE = 365, 90


def _locked():
    return {
        "protocol": json.loads(PROTOCOL.read_bytes())["protocol"],
        # Line endings are normalised so Windows and Linux checkouts agree.
        "sha256": {
            name: sha256((ROOT / name).read_bytes().replace(b"\r\n", b"\n")).hexdigest()
            for name in FILES
        },
    }


def freeze():
    if FREEZE.exists() or (EXP / "cases/test").exists():
        raise ValueError("V4 is already frozen or its test data has been accessed")
    write(FREEZE, _locked())
    print(f"Freeze recorded at {FREEZE}")


def _check():
    if not FREEZE.is_file() or json.loads(FREEZE.read_bytes()) != _locked():
        raise ValueError("The V4 freeze is missing or no longer matches the protocol and implementation")


def _prepare_test(repo, pin):
    key = repo.replace("/", "__")
    clone = EXP / "data/raw" / key
    events = EXP / "data/processed" / key / pin["revision"] / "events.jsonl"
    if not clone.exists():
        clone.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            ["git", "clone", "--no-checkout", "--single-branch", "--branch", pin["tag"],
             f"https://github.com/{repo}.git", str(clone)],
            timeout=600, check=True,
        )
    if git(clone, "rev-parse", "HEAD").decode().strip() != pin["revision"]:
        raise ValueError(f"{repo} was expected at {pin['revision']}")
    if not events.is_file():
        events.parent.mkdir(parents=True, exist_ok=True)
        temporary = events.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as output:
            for event in history(clone, pin["revision"]):
                if event["changes"]:
                    output.write(json.dumps(event) + "\n")
        temporary.replace(events)
    return events


def _graph_inputs(snapshot, paths, seed):
    """Resolved imports and decayed co-change among the query's files."""
    nodes = set(paths) | {seed}
    resolved, _ = resolve_imports(snapshot.graph())
    imports = sorted(
        {tuple(sorted((e["source"], e["target"]))) for e in resolved
         if e["source"] in nodes and e["target"] in nodes and e["source"] != e["target"]}
    )
    cutoff = int(git(snapshot.clone, "show", "-s", "--format=%ct", snapshot.revision))
    weights = defaultdict(float)
    event_file = snapshot.processed / "events.jsonl"
    if event_file.is_file():
        for event in past_events(snapshot.clone, snapshot.revision, event_file):
            age = (cutoff - event["timestamp"]) / 86_400
            if event["commit"] == snapshot.revision or age < 0 or age > WINDOW_DAYS:
                continue
            touched = sorted({r["path"] for r in event["changes"] if r["status"] == "M"} & nodes)
            weight = math.exp(-math.log(2) * age / HALF_LIFE)
            for a, b in itertools.combinations(touched, 2):
                weights[(a, b)] += weight
    return [list(pair) for pair in imports], [[a, b, w] for (a, b), w in sorted(weights.items())]


def _intent(core, repo, snapshot, child, target, modified, seed_value):
    subject = git(snapshot.clone, "show", "-s", "--format=%s", target).decode("utf-8", "replace").strip()
    query_terms = encoder.terms(subject)
    if len(query_terms) < 3:
        return {"skipped": "subject shorter than three terms", "subject": subject}
    labels = set()
    for path in modified:
        try:
            before = snapshot.source(path, missing_ok=True)
            after = child.source(path, missing_ok=True)
        except (ValueError, UnicodeError):
            continue
        if before is None:
            continue
        try:
            labels |= symbols.observed_labels(repo, snapshot.revision, path, before, after or "")
        except (ValueError, SyntaxError, UnicodeError):
            continue
    if not labels:
        return {"skipped": "no exact changed existing definition", "subject": subject}
    graph = snapshot.graph()
    nodes = encoder.candidates(graph, set(query_terms))

    def ident(path, symbol):
        return changes.identifier(repo, snapshot.revision, path, symbol)

    started = perf_counter()
    bm25 = [(r["path"], r["symbol"]) for r in changes.localize(graph, subject, limit=len(nodes) or 1)]
    bm25_seconds = perf_counter() - started
    with_tests = "test" in set(query_terms)
    paths = sorted({n["path"] for n in nodes})
    sources = dict(snapshot.sources(paths))
    index = encoder.index(repo, snapshot.revision, with_tests, nodes, sources, seed_value)
    lsa, lsa_seconds = index.rank(subject)
    hybrid = encoder.fuse(bm25, lsa)
    label_ids = sorted(labels)
    candidate_ids = {ident(n["path"], encoder.qualified(n)) for n in nodes}
    return {
        "subject": subject,
        "labels": label_ids,
        "labels_in_candidates": sum(label in candidate_ids for label in label_ids),
        "candidates": len(nodes),
        "rankings": {
            name: [ident(path, symbol) for path, symbol in order[:100]]
            for name, order in (("bm25", bm25), ("lsa", lsa), ("hybrid", hybrid))
        },
        "bm25_nonzero": len(bm25),
        "cost": {
            "lsa_preparation_seconds": index.preparation_seconds,
            "lsa_cached": index.cached,
            "lsa_query_seconds": lsa_seconds,
            "bm25_query_seconds": bm25_seconds,
        },
    }


def collect(split):
    _check()
    config = json.loads(PROTOCOL.read_bytes())
    part = config[ {"dev": "development", "test": "test"}[split] ]
    sampling = {"seed": config["seed"], "recent_eligible_commits_per_repository": config["recent_eligible_commits_per_repository"]}
    if split == "dev":
        pins = {repo: {"revision": json.loads((ROOT / "data/manifests" / (repo.replace("/", "__") + ".json")).read_text())["revision"]}
                for repo in part["repositories"]}
        base_root = ROOT
    else:
        pins = part["repositories"]
        base_root = EXP
    core = SimpleNamespace(ROOT=base_root, serve=SimpleNamespace(load_manifests=lambda: pins))
    baseline, _ = ranking.release(ROOT)
    file_model, _ = conditioned.bundle(ROOT)
    folder = EXP / "cases" / split
    folder.mkdir(parents=True, exist_ok=True)
    with patch.object(candidate_ranking, "ROOT", base_root):
        for repo, pin in pins.items():
            output = folder / (repo.replace("/", "__") + ".json")
            if output.is_file():
                continue
            if split == "test":
                event_file = _prepare_test(repo, pin)
            else:
                event_file = ROOT / "data/processed" / repo.replace("/", "__") / pin["revision"] / "events.jsonl"
            rows = []
            for _, target, parent, modified in query_order(event_file, repo, sampling):
                started = perf_counter()
                try:
                    prior, child = Snapshot(core, repo, parent), Snapshot(core, repo, target)
                except ValueError:
                    continue
                python = [path for path in modified if path.endswith(".py")]
                if len(python) < 2:
                    continue
                for seed in sorted(python, key=lambda path: _hash(target, path)):
                    try:
                        before, after = prior.source(seed), child.source(seed)
                        if len(after.encode("utf-8")) > 180_000:
                            continue
                        events = changes.compare(repo, parent, seed, before, after)
                    except (ValueError, UnicodeError, SyntaxError):
                        continue
                    if not any(e.confidence != "unresolved" and e.categories != ["formatting_only"] for e in events):
                        continue
                    positives = [path for path in python if path != seed]
                    try:
                        data = case(core, repo, target, seed, baseline, parent, positives)
                    except (ValueError, SyntaxError, UnicodeError, RecursionError):
                        continue
                    if not data["rows"]:
                        continue
                    vectors = np.asarray(data["file_features"], dtype=np.float32)
                    paths = [row["path"] for row in data["rows"]]
                    imports, cochange = _graph_inputs(data["snapshot"], paths, seed)
                    rows.append({
                        "repo": repo, "parent": parent, "target": target, "seed": seed,
                        "categories": sorted({c for e in data["events"] for c in e.categories}),
                        "paths": paths,
                        "file_features": vectors.tolist(),
                        "positives": positives,
                        "v3_scores": file_model.inplace_predict(vectors).tolist(),
                        "imports": imports,
                        "cochange": cochange,
                        "intent": _intent(core, repo, prior, child, target, python, config["seed"]),
                        "seconds": perf_counter() - started,
                    })
                    print(f"{split} {repo} {len(rows)}/{part['queries_per_repository']} {target[:8]} {seed}", flush=True)
                    break
                if len(rows) == part["queries_per_repository"]:
                    break
            if len(rows) < part["queries_per_repository"]:
                raise ValueError(f"{repo} supplied only {len(rows)} usable queries")
            output.write_text(json.dumps(rows), encoding="utf-8")


def _load(split):
    groups = {}
    for file in sorted((EXP / "cases" / split).glob("*.json")):
        rows = json.loads(file.read_text(encoding="utf-8"))
        groups[rows[0]["repo"]] = rows
    return groups


def _paired(groups, difference, draws, seed):
    """Repository-macro mean of a per-query difference with a within-repository bootstrap."""
    values = {repo: [difference(row) for row in rows] for repo, rows in groups.items()}
    values = {repo: [v for v in rows if v is not None] for repo, rows in values.items()}
    values = {repo: rows for repo, rows in values.items() if rows}
    point = mean(mean(rows) for rows in values.values())
    generator = random.Random(seed)
    samples = sorted(
        mean(mean(generator.choices(rows, k=len(rows))) for rows in values.values())
        for _ in range(draws)
    )
    return {"difference": point, "interval_95": [samples[int(0.025 * draws)], samples[int(0.975 * draws) - 1]],
            "queries": sum(map(len, values.values())), "repositories": len(values)}


def _macro(groups, metric):
    per = {}
    for repo, rows in groups.items():
        values = [metric(row) for row in rows]
        values = [v for v in values if v is not None]
        if values:
            per[repo] = mean(values)
    return {"macro": mean(per.values()) if per else None, "per_repository": per}


def _rank_metrics(row, name, k):
    intent = row["intent"]
    if "rankings" not in intent:
        return None
    order, labels = intent["rankings"][name], set(intent["labels"])
    return sum(item in labels for item in order[:k]) / len(labels)


def _mrr(row, name):
    intent = row["intent"]
    if "rankings" not in intent:
        return None
    labels = set(intent["labels"])
    return next((1 / (i + 1) for i, item in enumerate(intent["rankings"][name]) if item in labels), 0.0)


def report():
    _check()
    if REPORT.exists():
        raise ValueError("The V4 report already exists")
    config = json.loads(PROTOCOL.read_bytes())
    draws, seed = config["bootstrap_draws"], config["seed"]
    dev, test = _load("dev"), _load("test")
    dev_cases = [row for rows in dev.values() for row in rows]

    # E1 calibration: fit on development, measure on test.
    fitted = calibration.fit(dev_cases)
    briers = {}
    for rows in test.values():
        for row in rows:
            scores, labels = calibration.top(row)
            row["_brier"] = {name: float(np.mean((fitted[name](scores) - labels) ** 2)) for name in ("reference", "platt", "isotonic")}
    pooled = {name: [] for name in ("reference", "platt", "isotonic")}
    pooled_labels = []
    for rows in test.values():
        for row in rows:
            scores, labels = calibration.top(row)
            pooled_labels.append(labels)
            for name in pooled:
                pooled[name].append(fitted[name](scores))
    pooled_labels = np.concatenate(pooled_labels)
    e1 = {
        "fit_candidates": fitted["fitted_on"],
        "platt_coefficients": fitted["platt_coefficients"],
        "development_positive_rate": fitted["development_positive_rate"],
        "test_positive_rate": float(pooled_labels.mean()),
        "methods": {},
        "primary_platt_minus_reference_brier": _paired(test, lambda r: r["_brier"]["platt"] - r["_brier"]["reference"], draws, seed),
        "isotonic_minus_reference_brier": _paired(test, lambda r: r["_brier"]["isotonic"] - r["_brier"]["reference"], draws, seed),
    }
    for name, values in pooled.items():
        probabilities = np.concatenate(values)
        error, table = calibration.ece(probabilities, pooled_labels)
        e1["methods"][name] = {"brier": _macro(test, lambda r, n=name: r["_brier"][n]), "ece_10_equal_mass": error, "reliability": table}
    e1["adopted"] = e1["primary_platt_minus_reference_brier"]["interval_95"][1] < 0

    # E2 intent encoder.
    evaluable = [row for rows in test.values() for row in rows if "rankings" in row["intent"]]
    preparation = [row["intent"]["cost"]["lsa_preparation_seconds"] for row in evaluable if not row["intent"]["cost"]["lsa_cached"]]
    inference = sorted(row["intent"]["cost"]["lsa_query_seconds"] for row in evaluable)
    e2 = {
        "evaluable_queries": len(evaluable),
        "metrics": {
            name: {
                f"recall_at_{k}": _macro(test, lambda r, n=name, k=k: _rank_metrics(r, n, k))["macro"]
                for k in (1, 5, 10)
            } | {"mrr": _macro(test, lambda r, n=name: _mrr(r, n))["macro"]}
            for name in ("bm25", "lsa", "hybrid")
        },
        "primary_lsa_minus_bm25_recall_at_10": _paired(
            test, lambda r: None if "rankings" not in r["intent"] else _rank_metrics(r, "lsa", 10) - _rank_metrics(r, "bm25", 10), draws, seed),
        "hybrid_minus_bm25_recall_at_10": _paired(
            test, lambda r: None if "rankings" not in r["intent"] else _rank_metrics(r, "hybrid", 10) - _rank_metrics(r, "bm25", 10), draws, seed),
        "label_coverage": sum(r["intent"]["labels_in_candidates"] for r in evaluable) / max(1, sum(len(r["intent"]["labels"]) for r in evaluable)),
        "cost": {
            "median_preparation_seconds": median(preparation) if preparation else None,
            "p95_query_seconds": inference[min(len(inference) - 1, int(0.95 * len(inference)))] if inference else None,
            "median_bm25_query_seconds": median(r["intent"]["cost"]["bm25_query_seconds"] for r in evaluable) if evaluable else None,
        },
    }
    skipped = defaultdict(int)
    for rows in test.values():
        for row in rows:
            if "skipped" in row["intent"]:
                skipped[row["intent"]["skipped"]] += 1
    e2["skipped"] = dict(skipped)
    primary = e2["primary_lsa_minus_bm25_recall_at_10"]
    e2["adopted"] = bool(
        primary["interval_95"][0] > 0
        and e2["cost"]["median_preparation_seconds"] is not None
        and e2["cost"]["median_preparation_seconds"] <= 30
        and e2["cost"]["p95_query_seconds"] <= 0.2
    )

    # E3 temporal GNN.
    full = gnn.train(dev_cases, CHANGE_MASK, cochange=True)
    static = gnn.train(dev_cases, CHANGE_MASK, cochange=False)
    for rows in test.values():
        for row in rows:
            positive = set(row["positives"])
            orders = {
                conditioned.NAME: _order(row["paths"], row["v3_scores"]),
                gnn.NAME: _order(row["paths"], gnn.predict(full, row)),
                gnn.NAME + "-static-only": _order(row["paths"], gnn.predict(static, row)),
            }
            row["_files"] = {name: measure(order, positive) for name, order in orders.items()}
    names = (conditioned.NAME, gnn.NAME, gnn.NAME + "-static-only")
    e3 = {
        "training_queries": full["training_queries"],
        "training_seconds": {"temporal": full["training_seconds"], "static_only": static["training_seconds"]},
        "metrics": {
            name: {metric: _macro(test, lambda r, n=name, m=metric: r["_files"][n][m]) for metric in ("recall_at_5", "ndcg_at_10")}
            for name in names
        },
        "primary_gnn_minus_v3_recall_at_5": _paired(
            test, lambda r: r["_files"][gnn.NAME]["recall_at_5"] - r["_files"][conditioned.NAME]["recall_at_5"], draws, seed),
        "static_only_minus_v3_recall_at_5": _paired(
            test, lambda r: r["_files"][gnn.NAME + "-static-only"]["recall_at_5"] - r["_files"][conditioned.NAME]["recall_at_5"], draws, seed),
    }
    e3["adopted"] = e3["primary_gnn_minus_v3_recall_at_5"]["interval_95"][0] > 0

    write(REPORT, {
        "status": "completed preregistered V4 exploratory run",
        "freeze_sha256": sha256(FREEZE.read_bytes()).hexdigest(),
        "protocol": config["protocol"],
        "development_queries": {repo: len(rows) for repo, rows in dev.items()},
        "test_queries": {repo: len(rows) for repo, rows in test.items()},
        "mean_test_query_seconds": mean(r["seconds"] for rows in test.values() for r in rows),
        "E1_calibration": e1,
        "E2_intent_encoder": e2,
        "E3_temporal_gnn": e3,
        "E4_test_failure_model": config["experiments"]["E4_test_failure_model"],
        "queries": [
            {key: row[key] for key in ("repo", "parent", "target", "seed", "categories", "seconds")}
            | {"files": row["_files"], "brier": row["_brier"],
               "intent": {k: v for k, v in row["intent"].items() if k != "rankings"}}
            for rows in test.values() for row in rows
        ],
    })
    print(json.dumps({"E1": e1["primary_platt_minus_reference_brier"], "E2": primary,
                      "E3": e3["primary_gnn_minus_v3_recall_at_5"]}, indent=2))


def _order(paths, scores):
    return [path for _, path in sorted((-float(s), p) for p, s in zip(paths, scores))]


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("freeze", "collect", "report"))
    parser.add_argument("split", nargs="?", choices=("dev", "test"))
    arguments = parser.parse_args()
    sys.setrecursionlimit(10_000)
    if arguments.stage == "collect":
        if not arguments.split:
            parser.error("collect needs dev or test")
        collect(arguments.split)
    else:
        {"freeze": freeze, "report": report}[arguments.stage]()
