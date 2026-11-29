"""Train the bounded V3 partial-change pilot on real development commits."""

from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend/src"))

from neural_cartographer.api import legacy
from neural_cartographer.ingest.pipeline import git
from v3 import changes, conditioned, ranking
from v3.snapshots import Snapshot


def examples(core, repos, limit):
    for repo in repos:
        entry = legacy.load_manifests()[repo]
        key = repo.replace("/", "__")
        processed = ROOT / "data/processed" / key / entry["revision"]
        seen = set()
        found = 0
        # The pinned ingestion output is deterministic. Each commit supplies at most one seed.
        queries = (processed / "queries.jsonl").read_text(encoding="utf-8").splitlines()
        for line in reversed(queries):
            query = json.loads(line)
            target, seed = query["commit"], query["seed"]
            if target in seen:
                continue
            seen.add(target)
            try:
                snap = Snapshot(core, repo, target=target)
                if snap.revision != query["graph_revision"]:
                    raise ValueError("Recorded query parent does not match Git")
                # Only this seed blob from the child revision is visible to the feature builder.
                new = git(snap.clone, "show", target + ":" + seed).decode("utf-8")
                if len(new.encode("utf-8")) > 180_000:
                    continue
                events = changes.compare(
                    repo, snap.revision, seed, snap.source(seed), new
                )
                if not events or all(
                    event.confidence == "unresolved" for event in events
                ):
                    continue
                rows, matrix, _, _, _ = conditioned.inputs(snap, seed, events)
            except (
                ValueError,
                UnicodeError,
                SyntaxError,
                subprocess.CalledProcessError,
            ):
                continue
            positives = set(query["positives"])
            labels = [int(row["path"] in positives) for row in rows]
            if not any(labels) or all(labels):
                continue
            record = {
                "repo": repo,
                "target": target,
                "parent": snap.revision,
                "seed": seed,
                "positives": sum(labels),
                "candidates": len(rows),
                "categories": sorted(
                    {category for e in events for category in e.categories}
                ),
            }
            yield record, rows, matrix, labels
            found += 1
            print(repo, found, target[:8], seed, flush=True)
            if found == limit:
                break
        if found != limit:
            raise RuntimeError(
                f"{repo}: fitted corpus requires {limit} usable queries, got {found}"
            )


def main():
    import numpy as np
    from xgboost import XGBRanker

    config = json.loads(
        (ROOT / "configs/experiments/v3-pilot.json").read_text(encoding="utf-8")
    )
    core = SimpleNamespace(serve=legacy, ROOT=ROOT)
    random = np.random.default_rng(config["seed"])
    matrix, labels, groups, train_records = [], [], [], []
    for record, _, features, targets in examples(
        core, config["train"], config["queries_per_train_repository"]
    ):
        positive = [i for i, label in enumerate(targets) if label]
        negative = [i for i, label in enumerate(targets) if not label]
        sample = random.choice(
            negative,
            min(len(negative), config["maximum_candidate_negatives"]),
            replace=False,
        )
        selected = sorted(positive + sample.tolist())
        matrix.extend(features[i] for i in selected)
        labels.extend(targets[i] for i in selected)
        groups.append(len(selected))
        train_records.append(record)
    model = XGBRanker(
        objective="rank:ndcg", random_state=config["seed"], **config["model"]
    )
    model.fit(np.asarray(matrix, dtype=np.float32), np.asarray(labels), group=groups)
    records = []
    baseline, baseline_meta = ranking.release(ROOT)
    for record, rows, features, targets in examples(
        core, config["validation"], config["queries_per_validation_repository"]
    ):
        new_scores = model.predict(np.asarray(features, dtype=np.float32))
        old_scores = ranking.scores(rows, baseline)
        for name, predicted in (
            (conditioned.NAME, new_scores),
            (ranking.RANKER, old_scores),
        ):
            selected = sorted(
                range(len(rows)), key=lambda i: (-float(predicted[i]), rows[i]["path"])
            )[:5]
            record[name] = sum(targets[i] for i in selected) / sum(targets)
        records.append(record)
    metrics = {}
    for name in (conditioned.NAME, ranking.RANKER):
        metrics[name] = float(
            np.mean(
                [
                    np.mean([row[name] for row in records if row["repo"] == repo])
                    for repo in config["validation"]
                ]
            )
        )
    directory = ROOT / "artifacts/v3"
    directory.mkdir(parents=True, exist_ok=True)
    contents = bytes(model.get_booster().save_raw(raw_format="json"))
    report = {
        "status": "development pilot on recorded repository changes",
        "ranker": conditioned.NAME,
        "feature_schema": conditioned.SCHEMA,
        "feature_order": conditioned.TREE_FEATURES,
        "protocol_sha256": sha256(
            (ROOT / "configs/experiments/v3-pilot.json").read_bytes()
        ).hexdigest(),
        "model_sha256": sha256(contents).hexdigest(),
        "seed_baseline_sha256": baseline_meta["sha256"],
        "training": config,
        "train_queries": train_records,
        "validation_queries": records,
        "validation_macro_recall_at_5": metrics,
    }
    (directory / "change-ltr.json").write_bytes(contents)
    (directory / "pilot.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(metrics))


if __name__ == "__main__":
    sys.setrecursionlimit(10_000)
    main()
