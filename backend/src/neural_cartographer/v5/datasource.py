"""Data sources: what the V5 models were built and tested on, read from the caches.

Everything here is read-only. It reports the preregistered protocol, per-project
Git history statistics, the sampled queries (one cached record per query) and,
for one real query, the rows the ranker learns from: the seed, the files that
really changed with it (positives), other candidates, their measured features,
the summary text the code encoder reads and the import/co-change graph.
"""

import functools
import json
import pickle
from pathlib import Path

import numpy as np

from . import CACHE, PROTOCOL, REPORTS, repo_key
from .dataset import RECORD_VERSION, TextStore
from .features import FEATURES as FEATURE_SPEC
from .gitdata import HISTORY_VERSION, eligible

# Columns 0-27 are measured when the record is built. Columns 28-32 are filled
# later by the code encoder, CoEmbed and the graph network (stacking), so the
# cached record holds placeholders for them.
MEASURED = 28

FEATURES = {
    "cochange_count_log": "How many earlier commits changed both files (log scale)",
    "cochange_jaccard": "Share of the commits touching either file that touched both",
    "confidence": "When the changed file changed, how often the candidate changed too",
    "reverse_confidence": "When the candidate changed, how often the changed file changed too",
    "lift_log": "How much more often they change together than chance would give (log)",
    "decayed_cochange_log": "Co-change count where recent commits weigh more (log)",
    "size_discounted_cochange": "Co-change count where small, focused commits weigh more",
    "days_since_cochange_log": "Days since they last changed together (log)",
    "candidate_changes_log": "How often the candidate changed in the past (log)",
    "candidate_recent_changes_log": "How often the candidate changed recently (log)",
    "candidate_age_days_log": "How old the candidate file is, in days (log)",
    "candidate_days_since_change_log": "Days since the candidate last changed (log)",
    "seed_changes_log": "How often the changed file changed in the past (log)",
    "author_overlap": "Share of authors who edited both files",
    "candidate_author_count_log": "How many different people edited the candidate (log)",
    "directory_proximity": "How close the two files are in the folder tree (1 = same folder)",
    "same_directory": "1 if both files are in the same folder",
    "import_proximity": "How close they are through imports (1 = direct import, 0 = no path)",
    "seed_imports_candidate": "1 if the changed file imports the candidate",
    "candidate_imports_seed": "1 if the candidate imports the changed file",
    "candidate_importers_log": "How many files import the candidate (log)",
    "candidate_imports_log": "How many files the candidate imports (log)",
    "test_name_match": "1 if one is the test file named after the other (test_x.py for x.py)",
    "candidate_is_test": "1 if the candidate is a test file",
    "seed_is_test": "1 if the changed file is a test file",
    "candidate_is_init": "1 if the candidate is a package __init__.py",
    "candidate_lines_log": "Size of the candidate in lines (log)",
    "identifier_overlap": "Share of names (functions, classes, imports) the two files have in common",
    "code_embedding_cosine": "Similarity of what the files do, from the UniXcoder code model",
    "coembed_score": "CoEmbed score: the code model tuned on files that change together",
    "semantic_missing": "1 if no code embedding was available",
    "gnn_score": "Score from the graph neural network",
    "gnn_rank_percentile": "Where the graph network ranked the candidate (1 = top)",
}


def _protocol():
    return json.loads(Path(PROTOCOL).read_text(encoding="utf-8"))


def _metadata():
    return {"feature_names": [n for n, _ in FEATURE_SPEC], "feature_groups": [g for _, g in FEATURE_SPEC]}


def _history_file(repo):
    files = sorted(
        (CACHE / "history").glob(f"{repo_key(repo)}-*-{HISTORY_VERSION}.pkl"),
        key=lambda p: p.stat().st_mtime,
    )
    return files[-1] if files else None


@functools.lru_cache(maxsize=64)
def _history_stats(repo):
    path = _history_file(repo)
    if path is None:
        return None
    with path.open("rb") as handle:
        state = pickle.load(handle)
    times, index = state["times"], state["index"]
    python_commits, eligible_count = 0, 0
    for i, (total, changes) in state["changes"].items():
        if changes:
            python_commits += 1
        parents = state["parents"][i]
        if not 2 <= total <= 50 or len(parents) != 1 or parents[0] not in index:
            continue
        touched = {old for status, old, _ in changes if status in "MR" and eligible(old)}
        if len(touched) >= 2:
            eligible_count += 1
    return {
        "revision": state["revision"],
        "commits": len(state["shas"]),
        "first": int(min(times)) if times else None,
        "last": int(max(times)) if times else None,
        "authors": len(set(state["authors"])),
        "python_commits": python_commits,
        "eligible_queries": eligible_count,
    }


def _record_files(repo):
    folder = CACHE / "records" / repo_key(repo)
    return sorted(folder.glob(f"*-{RECORD_VERSION}.pkl")) if folder.is_dir() else []


def _load(path):
    with path.open("rb") as handle:
        return pickle.load(handle)


@functools.lru_cache(maxsize=64)
def _record_stats(repo):
    files = _record_files(repo)
    candidates, positives, streams, commits = [], [], {}, []
    for path in files:
        record = _load(path)
        candidates.append(len(record["candidates"]))
        positives.append(len(record.get("positives", [])))
        streams[record.get("stream", "?")] = streams.get(record.get("stream", "?"), 0) + 1
        commits.append(record.get("commit", ""))
    if "validation" in streams:
        # Sorted validation queries alternate: even = selection, odd = calibration.
        count = streams.pop("validation")
        streams["selection"] = (count + 1) // 2
        streams["calibration"] = count // 2
    return {
        "queries": len(files),
        "streams": streams,
        "mean_candidates": float(np.mean(candidates)) if candidates else 0.0,
        "mean_positives": float(np.mean(positives)) if positives else 0.0,
        "pairs": int(sum(candidates)),
        "positive_pairs": int(sum(positives)),
    }


def summary():
    protocol = _protocol()
    development = protocol["development"]
    test = protocol["test"]
    pins = {}
    report = Path(REPORTS) / "report.json"
    if report.is_file():
        pins = json.loads(report.read_text(encoding="utf-8")).get("pins", {})
    roles = (
        [(r, "train") for r in development["train_repositories"]]
        + [(r, "validation") for r in development["validation_repositories"]]
        + [(r, "test") for r in test["repositories"]]
    )
    projects = []
    for repo, role in roles:
        history = _history_stats(repo) or {}
        records = _record_stats(repo)
        projects.append(
            {
                "repo": repo,
                "role": role,
                "url": f"https://github.com/{repo}",
                "revision": pins.get(repo) or history.get("revision"),
                "history": history or None,
                **records,
            }
        )
    metadata = _metadata()
    totals = {
        "projects": len(projects),
        "commits": sum((p["history"] or {}).get("commits", 0) for p in projects),
        "queries": sum(p["queries"] for p in projects),
        "pairs": sum(p["pairs"] for p in projects),
        "positive_pairs": sum(p["positive_pairs"] for p in projects),
    }
    for role in ("train", "validation", "test"):
        totals[role + "_queries"] = sum(p["queries"] for p in projects if p["role"] == role)
    return {
        "protocol": protocol["protocol"],
        "label_rule": protocol["label"],
        "sampling": development["sampling"],
        "validation_split": development["validation_split"],
        "test_window": test["window"],
        "training_rows": development["training_details"]["ltr_rows"],
        "projects": projects,
        "totals": totals,
        "features": [
            {"name": n, "group": g, "description": FEATURES.get(n, ""), "measured_in_record": i < MEASURED}
            for i, (n, g) in enumerate(zip(metadata["feature_names"], metadata["feature_groups"]))
        ],
    }


def _embeddings(repo, keys):
    try:
        from .embeddings import matrix

        vectors, missing = matrix(repo, keys)
    except Exception:  # the page must work without the embedding cache
        return None, None
    return vectors, missing


def example(repo, index=0, rows=12):
    """One real query record, laid out for display."""
    files = _record_files(repo)
    if not files:
        raise ValueError("No cached queries for this repository")
    index = int(index) % len(files)
    record = _load(files[index])
    names = _metadata()["feature_names"]
    candidates, features = record["candidates"], record["features"]
    labels = np.asarray(record.get("labels", np.zeros(len(candidates), bool)), dtype=bool)
    column = {name: i for i, name in enumerate(names)}
    evidence = (
        (features[:, column["cochange_count_log"]] > 0)
        | (features[:, column["import_proximity"]] > 0)
        | (features[:, column["same_directory"]] > 0)
    )
    strength = (
        features[:, column["cochange_count_log"]] * 2
        + features[:, column["import_proximity"]]
        + features[:, column["directory_proximity"]]
    )
    positive_ids = [int(i) for i in np.flatnonzero(labels)]
    negative_ids = [int(i) for i in np.argsort(-strength) if not labels[i]]
    chosen = positive_ids[: rows // 2 + 2]
    chosen += negative_ids[: max(rows - len(chosen), 0)]

    node_keys = record["node_keys"]  # node 0 is the seed, node i + 1 is candidate i
    wanted = [0] + [i + 1 for i in chosen]
    texts = TextStore(repo).get([node_keys[n] for n in wanted])
    vectors, missing = _embeddings(repo, [node_keys[n] for n in wanted])
    cosine = {}
    if vectors is not None and not missing[0]:
        seed_vector = vectors[0] / (np.linalg.norm(vectors[0]) or 1.0)
        for position, node in enumerate(wanted[1:], start=1):
            if not missing[position]:
                v = vectors[position]
                cosine[node] = float(seed_vector @ (v / (np.linalg.norm(v) or 1.0)))

    shown = set(wanted)
    edges = []
    for relation, matrix_, weights in (
        ("imports", record["imports"], None),
        ("cochange", record["cochange"], record.get("cochange_weight")),
    ):
        seen = set()
        for e in range(matrix_.shape[1]):
            a, b = int(matrix_[0, e]), int(matrix_[1, e])
            if a in shown and b in shown and a != b:
                key = (relation, min(a, b), max(a, b))
                if key in seen:
                    continue
                seen.add(key)
                edges.append(
                    {
                        "relation": relation,
                        "source": a,
                        "target": b,
                        "weight": float(weights[e]) if weights is not None else None,
                    }
                )

    def row(i):
        node = i + 1
        return {
            "node": node,
            "path": candidates[i],
            "label": bool(labels[i]),
            "features": {names[c]: float(features[i, c]) for c in range(MEASURED)},
            "summary": texts.get(node_keys[node]),
            "embedding_cosine": cosine.get(node),
        }

    seed_vector_preview = None
    if vectors is not None and not missing[0]:
        seed_vector_preview = [round(float(x), 3) for x in vectors[0][:24]]
    return {
        "repo": repo,
        "index": index,
        "count": len(files),
        "commit": record.get("commit"),
        "subject": record.get("subject"),
        "parent": record["parent"],
        "parent_time": int(record["parent_time"]),
        "stream": record.get("stream"),
        "seed": record["seed"],
        "seed_changes": int(record["seed_changes"]),
        "seed_summary": texts.get(node_keys[0]),
        "seed_vector_preview": seed_vector_preview,
        "vector_size": int(vectors.shape[1]) if vectors is not None else None,
        "positives": list(record.get("positives", [])),
        "candidate_count": len(candidates),
        "with_evidence": int(evidence.sum()),
        "unresolved_imports": int(record.get("unresolved_imports", 0)),
        "rows": [row(i) for i in chosen],
        "edges": edges,
        "measured_features": names[:MEASURED],
    }
