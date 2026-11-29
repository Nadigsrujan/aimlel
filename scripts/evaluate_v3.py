"""Freeze, fetch and evaluate the independently pinned V3 follow-up."""

from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
import math
from pathlib import Path
import random
from statistics import mean
import subprocess
import sys
from time import perf_counter
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import xgboost

from train_v3_symbols import ROOT, case
from neural_cartographer.candidates import ranking as candidate_ranking
from neural_cartographer.features.history import rerank
from neural_cartographer.ingest.pipeline import git, history, write
from v3 import changes, conditioned, ranking, symbols
from v3.snapshots import Snapshot

PROTOCOL = ROOT / "configs/experiments/v3-holdout.json"
ARTIFACT = ROOT / "artifacts/v3"
EXP = ROOT / "artifacts/jobs/v3-holdout"
FREEZE = ARTIFACT / "holdout-freeze.json"
REPORT = ARTIFACT / "holdout.json"
FILES = (
    "artifacts/v3/change-ltr.json",
    "artifacts/v3/pilot.json",
    "artifacts/v3/symbol-ltr.json",
    "artifacts/v3/symbols.json",
    "artifacts/releases/v2-models.zip",
    "artifacts/releases/v2-models.manifest.json",
    "configs/experiments/v3-holdout.json",
    "configs/experiments/v3-pilot.json",
    "configs/experiments/v3-symbols.json",
    "scripts/evaluate_v3.py",
    "scripts/train_v3_symbols.py",
    "scripts/v3/changes.py",
    "scripts/v3/conditioned.py",
    "scripts/v3/ranking.py",
    "scripts/v3/relations.py",
    "scripts/v3/snapshots.py",
    "scripts/v3/symbols.py",
    "scripts/v3/temporal.py",
    "backend/src/neural_cartographer/candidates/ranking.py",
    "backend/src/neural_cartographer/features/history.py",
    "backend/src/neural_cartographer/graph/relations.py",
    "backend/src/neural_cartographer/graph/snapshots.py",
    "backend/src/neural_cartographer/graph/structure.py",
    "backend/src/neural_cartographer/ingest/pipeline.py",
)
CHANGE_MASK = tuple(
    i
    for i, name in enumerate(conditioned.TREE_FEATURES)
    if name.startswith("event_")
    or name == "changed_symbols"
    or "_x_" in name
    or name
    in {
        "interface_change",
        "behavior_change",
        "inheritance_change",
        "dependency_change",
    }
)


def _hash(*parts):
    return sha256("\0".join(map(str, parts)).encode()).hexdigest()


def _locked():
    return {
        "protocol": json.loads(PROTOCOL.read_bytes())["protocol"],
        "xgboost": xgboost.__version__,
        "sha256": {
            name: sha256((ROOT / name).read_bytes()).hexdigest() for name in FILES
        },
    }


def freeze():
    if FREEZE.exists() or EXP.exists() or REPORT.exists():
        raise ValueError("The holdout is already frozen or has been accessed")
    write(FREEZE, _locked())
    print(f"Freeze recorded at {FREEZE}", flush=True)


def prepare(repo, pin):
    key = repo.replace("/", "__")
    clone = EXP / "data/raw" / key
    event_file = EXP / "data/processed" / key / pin["revision"] / "events.jsonl"
    if not clone.exists():
        clone.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(
            [
                "git",
                "clone",
                "--no-checkout",
                "--single-branch",
                "--branch",
                pin["tag"],
                f"https://github.com/{repo}.git",
                str(clone),
            ],
            timeout=240,
            check=True,
        )
    if git(clone, "rev-parse", "HEAD").decode().strip() != pin["revision"]:
        raise ValueError(f"{repo} was expected at {pin['revision']}")
    if not event_file.is_file():
        event_file.parent.mkdir(parents=True, exist_ok=True)
        temporary = event_file.with_suffix(".tmp")
        with temporary.open("w", encoding="utf-8") as output:
            for event in history(clone, pin["revision"]):
                if event["changes"]:
                    output.write(json.dumps(event) + "\n")
        temporary.replace(event_file)
    return event_file


def query_order(event_file, repo, config):
    possible = []
    for line in event_file.read_text(encoding="utf-8").splitlines():
        event = json.loads(line)
        changed = event["changes"]
        modified = sorted(entry["path"] for entry in changed if entry["status"] == "M")
        if 2 <= len(modified) and len(changed) <= 50:
            possible.append(
                (event["timestamp"], event["commit"], event["parent"], modified)
            )
    recent = sorted(possible, reverse=True)[
        : config["recent_eligible_commits_per_repository"]
    ]
    return sorted(recent, key=lambda item: _hash(config["seed"], repo, item[1]))


def rank_files(rows, predicted):
    return [
        path
        for _, path in sorted(
            (-float(value), row["path"]) for row, value in zip(rows, predicted)
        )
    ]


def measure(order, positive):
    return {
        "recall_at_5": sum(value in positive for value in order[:5]) / len(positive),
        "ndcg_at_10": sum(
            (value in positive) / math.log2(i + 2) for i, value in enumerate(order[:10])
        )
        / sum(1 / math.log2(i + 2) for i in range(min(10, len(positive)))),
    }


def evaluate_case(data, file_model, symbol_model):
    rows = data["rows"]
    vectors = np.asarray(data["file_features"], dtype=np.float32)
    predicted = file_model.inplace_predict(vectors)
    vectors[:, CHANGE_MASK] = 0
    ablated = file_model.inplace_predict(vectors)
    file_positive = set(data["file_positives"])
    file_orders = {
        conditioned.NAME: rank_files(rows, predicted),
        f"{conditioned.NAME}-mask-change": rank_files(rows, ablated),
        ranking.RANKER: data["file_baseline"],
        "cochange-v1": [
            row["path"] for row in rerank(rows, "cochange-v1", data["events"][0].path)
        ],
    }
    candidates, features, positive = (
        data["candidates"],
        data["features"],
        data["positives"],
    )
    symbol_scores = None
    if positive:
        predicted = (
            symbol_model.inplace_predict(np.asarray(features, dtype=np.float32))
            if candidates
            else []
        )
        orders = {
            symbols.NAME: symbols.order(candidates, predicted),
            "static-propagation": symbols.baseline_order(candidates, features),
        }
        symbol_scores = {
            name: {
                f"recall_at_{k}": sum(
                    candidates[i]["id"] in positive for i in order[:k]
                )
                / len(positive)
                for k in (5, 10)
            }
            for name, order in orders.items()
        }
    return {
        "file_candidate_count": len(rows),
        "file_label_count": len(file_positive),
        "file_retrieved_labels": sum(row["path"] in file_positive for row in rows),
        "file_metrics": {
            name: measure(order, file_positive) for name, order in file_orders.items()
        },
        "symbol_candidate_count": len(candidates),
        "symbol_label_count": len(positive),
        "symbol_retrieved_labels": sum(row["id"] in positive for row in candidates),
        "unreadable_symbol_label_files": data["unreadable"],
        "symbol_metrics": symbol_scores,
    }


def project(core, repo, event_file, config, baseline, file_model, symbol_model):
    selected = []
    for _, target, parent, modified in query_order(event_file, repo, config):
        started = perf_counter()
        prior, child = Snapshot(core, repo, parent), Snapshot(core, repo, target)
        for seed in sorted(modified, key=lambda path: _hash(target, path)):
            try:
                before, after = prior.source(seed), child.source(seed)
                if len(after.encode("utf-8")) > 180_000:
                    continue
                events = changes.compare(repo, parent, seed, before, after)
            except (ValueError, UnicodeError, SyntaxError):
                continue
            if not any(
                event.confidence != "unresolved"
                and event.categories != ["formatting_only"]
                for event in events
            ):
                continue
            positives = [path for path in modified if path != seed]
            data = case(core, repo, target, seed, baseline, parent, positives)
            if not data["rows"]:
                continue
            scores = evaluate_case(data, file_model, symbol_model)
            selected.append(
                {
                    "repo": repo,
                    "parent": parent,
                    "target": target,
                    "seed": seed,
                    "seconds": perf_counter() - started,
                    **scores,
                }
            )
            print(
                f"{repo} {len(selected)}/{config['queries_per_repository']} {target[:8]} {seed}",
                flush=True,
            )
            break
        if len(selected) == config["queries_per_repository"]:
            return selected
    raise ValueError(f"{repo} supplied only {len(selected)} usable queries")


def summarize(groups, field):
    per_repo = {}
    for repo, rows in groups.items():
        observed = [row[field] for row in rows if row[field] is not None]
        if not observed:
            continue
        per_repo[repo] = {
            name: {
                metric: mean(row[name][metric] for row in observed)
                for metric in metrics
            }
            for name, metrics in observed[0].items()
        }
    macro = {}
    if per_repo:
        macro = {
            name: {
                metric: mean(value[name][metric] for value in per_repo.values())
                for metric in metrics
            }
            for name, metrics in next(iter(per_repo.values())).items()
        }
    return {"macro": macro, "per_repository": per_repo}


def interval(groups, config):
    pairs = [
        [
            row["file_metrics"][conditioned.NAME]["recall_at_5"]
            - row["file_metrics"][ranking.RANKER]["recall_at_5"]
            for row in rows
        ]
        for rows in groups.values()
    ]
    rng = random.Random(config["seed"])
    draws = sorted(
        mean(mean(rng.choices(values, k=len(values))) for values in pairs)
        for _ in range(config["bootstrap_draws"])
    )
    return {
        "difference": mean(mean(values) for values in pairs),
        "ci_95": [
            draws[int((len(draws) - 1) * percentile)] for percentile in (0.025, 0.975)
        ],
        "kind": "paired within-repository bootstrap, projects fixed",
    }


def evaluate():
    if REPORT.exists():
        raise ValueError("The final holdout report already exists")
    locked = json.loads(FREEZE.read_bytes())
    if locked != _locked():
        raise ValueError(
            "The holdout freeze no longer matches the protocol, model or implementation"
        )
    config = json.loads(PROTOCOL.read_bytes())
    repositories = config["file_repositories"]
    core = SimpleNamespace(
        ROOT=EXP, serve=SimpleNamespace(load_manifests=lambda: repositories)
    )
    baseline, _ = ranking.release(ROOT)
    file_model, _ = conditioned.bundle(ROOT)
    symbol_model, _ = symbols.bundle(ROOT)
    groups = {}
    with (
        ThreadPoolExecutor(max_workers=4) as pool,
        patch.object(candidate_ranking, "ROOT", EXP),
    ):
        preparations = {
            repo: pool.submit(prepare, repo, pin) for repo, pin in repositories.items()
        }
        for repo, prepared in preparations.items():
            groups[repo] = project(
                core,
                repo,
                prepared.result(),
                config,
                baseline,
                file_model,
                symbol_model,
            )
    queries = [row for rows in groups.values() for row in rows]
    report = {
        "status": "completed bounded fresh-project holdout",
        "freeze_sha256": sha256(FREEZE.read_bytes()).hexdigest(),
        "protocol": config,
        "file": summarize(groups, "file_metrics"),
        "file_paired_recall_at_5": interval(groups, config),
        "symbol": summarize(groups, "symbol_metrics"),
        "symbol_evaluable_queries": sum(
            row["symbol_metrics"] is not None for row in queries
        ),
        "symbol_retrieved_labels": sum(
            row["symbol_retrieved_labels"] for row in queries
        ),
        "symbol_label_count": sum(row["symbol_label_count"] for row in queries),
        "mean_query_seconds": mean(row["seconds"] for row in queries),
        "queries": queries,
    }
    write(REPORT, report)
    print(
        json.dumps(
            {key: report[key] for key in ("file", "file_paired_recall_at_5", "symbol")},
            indent=2,
        )
    )


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("freeze", "evaluate"))
    sys.setrecursionlimit(10_000)
    {"freeze": freeze, "evaluate": evaluate}[parser.parse_args().stage]()
