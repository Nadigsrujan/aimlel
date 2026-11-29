"""Train and evaluate the V3 symbol-ranking pilot on recorded development queries."""

from hashlib import sha256
import json
from pathlib import Path
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend/src"))

from neural_cartographer.api import legacy
from v3 import changes, conditioned, ranking, relations, symbols
from v3.snapshots import Snapshot


def case(core, repo, target, seed, file_model, parent=None, positives=None):
    snapshot = Snapshot(core, repo, parent, target="" if parent else target)
    child = Snapshot(core, repo, target)
    if positives is None:
        with (snapshot.processed / "queries.jsonl").open(encoding="utf-8") as queries:
            for line in queries:
                query = json.loads(line)
                if query["commit"] == target and query["seed"] == seed:
                    positives = query["positives"]
                    break
            else:
                raise ValueError(f"Missing query {repo} {target} {seed}")
    seed_before, seed_after = snapshot.source(seed), child.source(seed)
    events = changes.compare(repo, snapshot.revision, seed, seed_before, seed_after)
    graph = relations.build(snapshot, snapshot.graph(), {seed})
    rows, vectors, propagation, history, tests = conditioned.inputs(
        snapshot, seed, events, graph
    )
    baseline_paths = [
        path
        for path, _ in sorted(
            zip((row["path"] for row in rows), ranking.scores(rows, file_model)),
            key=lambda pair: (-pair[1], pair[0]),
        )
    ]
    candidates, features = symbols.inputs(
        graph, propagation, history, seed, events, baseline_paths, tests
    )
    labels = set()
    unreadable = []
    # Other child files are read only after the input matrices are complete.
    for path in sorted(set(positives) - {seed}):
        try:
            before = snapshot.source(path, missing_ok=True)
            after = child.source(path, missing_ok=True)
            if before is not None:
                labels.update(
                    symbols.observed_labels(
                        repo, snapshot.revision, path, before, after or ""
                    )
                )
        except (ValueError, SyntaxError, UnicodeError):
            unreadable.append(path)
    return {
        "snapshot": snapshot,
        "events": events,
        "rows": rows,
        "file_features": vectors,
        "file_positives": positives,
        "file_baseline": baseline_paths,
        "candidates": candidates,
        "features": features,
        "positives": labels,
        "unreadable": unreadable,
    }


def main():
    import numpy as np
    from xgboost import XGBRanker

    directory = ROOT / "artifacts/v3"
    protocol = (ROOT / "configs/experiments/v3-symbols.json").read_bytes()
    config = json.loads(protocol)
    pilot = (directory / "pilot.json").read_bytes()
    split = json.loads(pilot)
    file_model, released = ranking.release(ROOT)
    core = SimpleNamespace(serve=legacy, ROOT=ROOT)
    random = np.random.default_rng(config["seed"])

    def groups(examples):
        for sample in examples:
            repo, target, seed = (sample[key] for key in ("repo", "target", "seed"))
            data = case(core, repo, target, seed, file_model)
            targets = [node["id"] in data["positives"] for node in data["candidates"]]
            details = {
                "repo": repo,
                "target": target,
                "parent": data["snapshot"].revision,
                "seed": seed,
                "observed_symbols": len(data["positives"]),
                "retrieved_symbols": sum(targets),
                "candidates": len(targets),
                "unreadable_label_files": data["unreadable"],
            }
            print(
                repo,
                target[:8],
                seed,
                sum(targets),
                "/",
                len(data["positives"]),
                flush=True,
            )
            yield details, data["candidates"], data["features"], targets

    matrix, labels, sizes, training = [], [], [], []
    for details, _, features, targets in groups(split["train_queries"]):
        positive = [i for i, label in enumerate(targets) if label]
        negatives = [i for i, label in enumerate(targets) if not label]
        details["used_for_training"] = bool(positive and negatives)
        training.append(details)
        if not details["used_for_training"]:
            continue
        selected = sorted(
            positive
            + random.choice(
                negatives,
                min(len(negatives), config["maximum_training_negatives_per_query"]),
                replace=False,
            ).tolist()
        )
        matrix.extend(features[i] for i in selected)
        labels.extend(int(targets[i]) for i in selected)
        sizes.append(len(selected))
    model = XGBRanker(
        objective="rank:ndcg", random_state=config["seed"], **config["model"]
    )
    model.fit(np.asarray(matrix, dtype=np.float32), np.asarray(labels), group=sizes)
    validation = []
    for details, candidates, features, targets in groups(split["validation_queries"]):
        validation.append(details)
        if not details["observed_symbols"]:
            continue
        predictions = (
            model.predict(np.asarray(features, dtype=np.float32)) if candidates else []
        )
        orders = {
            symbols.NAME: symbols.order(candidates, predictions),
            "static-propagation": symbols.baseline_order(candidates, features),
        }
        details["recall"] = {
            name: {
                str(k): sum(targets[i] for i in order[:k]) / details["observed_symbols"]
                for k in config["recall_cutoffs"]
            }
            for name, order in orders.items()
        }
    from statistics import mean

    projects = sorted({record["repo"] for record in validation if "recall" in record})
    metrics = {
        name: {
            str(k): mean(
                mean(
                    record["recall"][name][str(k)]
                    for record in validation
                    if record["repo"] == repo and "recall" in record
                )
                for repo in projects
            )
            for k in config["recall_cutoffs"]
        }
        for name in (symbols.NAME, "static-propagation")
    }
    artifact = bytes(model.get_booster().save_raw(raw_format="json"))
    report = {
        "status": "development symbol ranking pilot",
        "ranker": symbols.NAME,
        "feature_schema": symbols.SCHEMA,
        "feature_order": symbols.FEATURES,
        "model_sha256": sha256(artifact).hexdigest(),
        "protocol_sha256": sha256(protocol).hexdigest(),
        "file_pilot_report_sha256": sha256(pilot).hexdigest(),
        "seed_baseline_sha256": released["sha256"],
        "training": config,
        "training_queries": training,
        "validation_queries": validation,
        "validation_macro_recall": metrics,
    }
    (directory / "symbol-ltr.json").write_bytes(artifact)
    (directory / "symbols.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(metrics))


if __name__ == "__main__":
    sys.setrecursionlimit(10_000)
    main()
