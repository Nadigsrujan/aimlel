"""V5 inference for any Git repository: catalog, user-connected or local.

Nothing here needs the legacy ingestion outputs. A forecast needs only a Git
clone: history is indexed on first use (cached by HEAD), the snapshot is
parsed with the blob cache, and code embeddings are computed on demand when
the encoder is available (otherwise the ranker uses its trained
missing-embedding path). Explanations are attached to every forecast.
"""

from collections import OrderedDict, defaultdict
from pathlib import Path
import json
import re
import threading

import numpy as np

from . import MODELS, REPORTS, clone_path, repo_key
from .dataset import build
from .features import CHANNELS, INDEX, PastHistory
from .gitdata import History, eligible, git, resolve
from .snapshot import Snapshot

_lock = threading.Lock()
_models = None
_histories = OrderedDict()
JUSTIFICATION_FILE = REPORTS / "report.json"
DIFF_FILE = re.compile(r"^(?:\+\+\+ b/|--- a/)(.+?)\s*$", re.M)


class Unavailable(RuntimeError):
    pass


def models():
    global _models
    with _lock:
        if _models is None:
            if not (MODELS / "metadata.json").is_file():
                raise Unavailable("V5 models are not trained in this workspace")
            from .study import load_models

            _models = load_models(MODELS)
        return _models


def status():
    available = (MODELS / "metadata.json").is_file()
    value = {"available": available, "models": str(MODELS)}
    if available:
        metadata = json.loads((MODELS / "metadata.json").read_text(encoding="utf-8"))
        value.update({"primary": metadata["primary"], "channels": metadata["channels"],
                      "alpha": metadata["calibration"]["alpha"], "encoder": metadata["encoder"]["model"]})
    value["justification"] = justification_summary()
    return value


def measured_miss_rate(alpha):
    """The miss rate measured once on fresh test projects at this level, if any."""
    if not JUSTIFICATION_FILE.is_file():
        return None
    levels = json.loads(JUSTIFICATION_FILE.read_text(encoding="utf-8"))["justification"]["J8_conformal"].get("levels", {})
    value = levels.get(str(alpha))
    return value and value["test_miss_rate"]


def justification_summary():
    if not JUSTIFICATION_FILE.is_file():
        return None
    data = json.loads(JUSTIFICATION_FILE.read_text(encoding="utf-8"))
    return {key: value.get("verdict") for key, value in data["justification"].items()}


def locate(repo, allow_local=False):
    """A catalog id (owner/name), or with ``allow_local`` a local Git folder."""
    candidate = Path(repo)
    if candidate.is_absolute():
        if not allow_local:
            raise ValueError("Local paths are accepted only by the command line")
        try:
            top = git(candidate, "rev-parse", "--show-toplevel").strip()
        except Exception as exc:
            raise ValueError(f"{repo} is not a Git repository") from exc
        return Path(top), "local/" + Path(top).name
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
        raise ValueError("Repository must be owner/name")
    clone = clone_path(repo)
    if not clone.exists():
        raise ValueError(f"{repo} is not cloned here; connect it first")
    return clone, repo


def history_for(clone, revision):
    key = (str(clone), revision)
    with _lock:
        if key in _histories:
            _histories.move_to_end(key)
            return _histories[key]
    history = History.load(clone, revision)
    with _lock:
        _histories[key] = history
        while len(_histories) > 6:
            _histories.popitem(last=False)
    return history


def semantic_for(record, repo, snapshot, use_encoder):
    """Embed the record's files (cached by summary text) and score them."""
    from .coembed import scores
    from .embeddings import ensure_texts, matrix

    f = record["features"]
    nodes = [record["seed"]] + record["candidates"]
    texts = {key: snapshot.summary_text(path) for key, path in zip(record["node_keys"], nodes)}
    note = None
    if use_encoder:
        try:
            ensure_texts(repo_key(repo), texts.values())
        except Exception as exc:  # offline or model unavailable: degrade, do not fail
            note = f"Code encoder unavailable ({type(exc).__name__}); semantic channel disabled."
    vectors, missing = matrix(repo_key(repo), record["node_keys"], texts)
    if missing[0]:
        f[:, INDEX["semantic_missing"]] = 1
        return vectors, missing, note or "Semantic channel disabled for this forecast."
    present = 1 - missing[1:]
    f[:, INDEX["code_embedding_cosine"]] = (vectors[1:] @ vectors[0]) * present
    f[:, INDEX["coembed_score"]] = scores(models()["coembed"], vectors[0], vectors[1:]) * present
    f[:, INDEX["semantic_missing"]] = missing[1:]
    return vectors, missing, note


def _embedder(vectors, missing):
    return lambda query: (vectors[0], vectors[1:], missing)


def forecast(repo, seeds, revision=None, top_k=10, explain_top=5, use_encoder=True, exclude=(), allow_local=False, alpha=None,
             history=None):
    """Ranked, calibrated and explained impact forecast for one or more seeds.

    ``history`` may be a History of a descendant revision (for example HEAD when
    forecasting at an older commit); features still use only ancestors of ``revision``.
    """
    from . import gnn, uncertainty
    from .explain import explain_candidate
    from .ranking import ltr_scores, order
    from .study import graph_columns

    bundle = models()
    clone, repo = locate(repo, allow_local)
    revision = resolve(clone, revision or "HEAD")
    if history is None or revision not in history.index:
        history = history_for(clone, revision)
    snapshot = Snapshot(clone, revision, repo_key(repo))
    seeds = [s for s in dict.fromkeys(seeds) if s]
    unknown = [s for s in seeds if s not in snapshot.files]
    seeds = [s for s in seeds if s in snapshot.files]
    if not seeds:
        raise ValueError("None of the seed files is an eligible Python file at this revision")
    metadata = bundle["metadata"]
    primary, cols = bundle["rankers"][metadata["primary"]]
    calibrator = metadata["calibration"]["platt"]
    alpha = metadata["calibration"]["alpha"] if alpha is None else alpha
    thresholds = metadata["calibration"].get("thresholds", {str(metadata["calibration"]["alpha"]): metadata["calibration"]["threshold"]})
    if str(alpha) not in thresholds:
        raise ValueError("alpha must be one of " + ", ".join(sorted(thresholds)))
    threshold = thresholds[str(alpha)]
    measured = measured_miss_rate(alpha)
    excluded = set(seeds) | set(exclude)
    per_seed, notes = [], []
    for seed in seeds:
        record = build(history, repo, revision, seed, snapshot=snapshot)
        vectors, missing, note = semantic_for(record, repo, snapshot, use_encoder)
        if note and note not in notes:
            notes.append(note)
        embed = _embedder(vectors, missing)
        graph_columns(record, gnn.predict(bundle["gnn"], record, embed))
        raw = ltr_scores(primary, record, cols)
        probability = uncertainty.platt(calibrator, raw)
        per_seed.append({"seed": seed, "record": record, "raw": raw, "probability": probability, "embed": embed})
    # Noisy-OR aggregation across seeds: chance at least one seed's change needs it.
    combined = defaultdict(lambda: 0.0)
    source = {}
    for item in per_seed:
        for path, p in zip(item["record"]["candidates"], item["probability"]):
            if path in excluded:
                continue
            combined[path] = 1 - (1 - combined[path]) * (1 - float(p))
            if path not in source or p > source[path][1]:
                source[path] = (item, float(p))
    paths = sorted(combined, key=lambda p: (-combined[p], p))
    inspection = []
    for item in per_seed:
        for i in uncertainty.inspection_set(item["probability"], threshold):
            path = item["record"]["candidates"][i]
            if path not in excluded and path not in inspection:
                inspection.append(path)
    inspection.sort(key=lambda p: (-combined[p], p))
    results = []
    for rank, path in enumerate(paths[:top_k], 1):
        item, _ = source[path]
        record = item["record"]
        row = record["candidates"].index(path)
        entry = {
            "rank": rank, "path": path, "probability": combined[path], "seed": item["seed"],
            "raw_score": float(item["raw"][row]), "in_inspection_set": path in inspection,
            "is_test": bool(record["features"][row, INDEX["candidate_is_test"]]),
        }
        if rank <= explain_top:
            edges, relations = gnn.explain_edges(bundle["gnn"], record, item["embed"], row)
            nodes = [record["seed"]] + record["candidates"]
            pair = {item["seed"], path}
            evidence = []
            for a, b, weight in edges:
                ends = {nodes[a], nodes[b]}
                direct = ends == pair
                third = sorted(ends - pair)
                evidence.append({
                    "from": nodes[a], "to": nodes[b], "saliency": weight,
                    "kind": "direct" if direct else "indirect",
                    "text": "direct co-change with the seed" if direct else
                    f"coupling through {third[0] if third else nodes[a]} ({nodes[a]} ↔ {nodes[b]})",
                })
            explanation = explain_candidate(primary, record, row, cols, bundle["reference"],
                                            lambda m: primary.predict(m[:, cols]), evidence)
            explanation["gnn"] = {"evidence": evidence, "relation_effect": relations}
            if len(per_seed) > 1:
                explanation["narrative"] = f"Strongest link: {item['seed']}. " + explanation["narrative"]
            entry["explanation"] = explanation
        results.append(entry)
    seed_info = [{"seed": item["seed"], "past_changes": item["record"]["seed_changes"],
                  "cold_start": item["record"]["seed_changes"] < 3,
                  "candidates": len(item["record"]["candidates"])} for item in per_seed]
    if any(s["cold_start"] for s in seed_info):
        notes.append("A seed has fewer than 3 past changes: history evidence is thin, so structure and code similarity carry more weight.")
    return {
        "model": "v5 " + metadata["primary"],
        "repo": repo, "revision": revision, "seeds": seed_info, "unknown_seeds": unknown,
        "results": results,
        "inspection_set": {"files": inspection, "alpha": alpha, "levels": sorted(float(a) for a in thresholds),
                           "measured_miss_rate": measured,
                           "statement": f"Target: on average at most {alpha:.0%} of the files a change needs are missing from this set (conformal risk control calibrated on development queries; capped at 50 files per seed)."
                           + ("" if measured is None else f" Measured once on 8 fresh projects: {measured:.0%} missed, so treat the target as approximate on a new repository.")},
        "channels": list(CHANNELS),
        "justification": justification_summary(),
        "notes": notes,
        "files_considered": len(snapshot.paths),
        "unresolved_imports": snapshot.unresolved,
        # Calibrated chances add up: their sum is the expected number of other files the change needs.
        "blast_radius": {
            "expected_files": round(sum(combined.values()), 2),
            "likely_files": sum(1 for p in combined.values() if p >= 0.5),
            "possible_files": sum(1 for p in combined.values() if p >= 0.2),
            "inspection_files": len(inspection),
            "candidates": len(combined),
        },
        "scores": [[path, round(combined[path], 4)] for path in paths[:400]],
    }


def changed_files_from_patch(patch):
    paths = []
    for match in DIFF_FILE.finditer(patch):
        path = match.group(1).strip()
        if path != "/dev/null" and eligible(path) and path not in paths:
            paths.append(path)
    return paths


def branch_changes(clone, base):
    """Files changed on the current branch since ``base`` plus uncommitted edits."""
    merge_base = git(clone, "merge-base", base, "HEAD").strip()
    committed = git(clone, "diff", "--name-only", "-M", f"{merge_base}..HEAD").split()
    working = git(clone, "diff", "--name-only", "-M", "HEAD").split()
    return merge_base, [p for p in dict.fromkeys(committed + working) if eligible(p)]


def hidden_coupling(repo, revision=None, limit=25, minimum=3, confidence=0.3, allow_local=False):
    """Files that change together but have no import path within two steps.

    These are evolutionary couplings that static structure does not explain:
    candidates for missing abstractions, duplicated logic or implicit contracts.
    """
    clone, repo = locate(repo, allow_local)
    revision = resolve(clone, revision or "HEAD")
    history = history_for(clone, revision)
    snapshot = Snapshot(clone, revision, repo_key(repo))
    past = PastHistory(history, revision)
    current = {}
    for path in snapshot.paths:
        lineage = past.lineage(path)
        if lineage is not None:
            current[lineage] = path
    counts, pair_counts, last = defaultdict(int), defaultdict(int), {}
    for e in past.past_events:
        index, lineages, _ = history.events[e]
        lineages = [l for l in lineages if l in current]
        for l in lineages:
            counts[l] += 1
        if 2 <= len(lineages) <= 20:
            for i, a in enumerate(lineages):
                for b in lineages[i + 1:]:
                    pair_counts[(a, b)] += 1
                    last[(a, b)] = max(last.get((a, b), 0), history.times[index])
    rows = []
    for (a, b), c in pair_counts.items():
        if c < minimum:
            continue
        ca, cb = c / counts[a], c / counts[b]
        if max(ca, cb) < confidence:
            continue
        pa, pb = current[a], current[b]
        hops = snapshot.hops_from(pa, limit=2)
        if pb in hops:
            continue
        rows.append({"files": [pa, pb], "cochanges": c, "confidence": [ca, cb],
                     "strength": c * max(ca, cb), "last_together_days": round((past.now - last[(a, b)]) / 86400)})
    rows.sort(key=lambda r: (-r["strength"], r["files"]))
    return {"repo": repo, "revision": revision, "pairs": rows[:limit], "files": len(snapshot.paths),
            "definition": f"co-changed at least {minimum} times, one-way confidence at least {confidence:.0%}, and no import path within two steps"}


def research():
    output = {"development": None, "report": None}
    for key, name in (("development", "development.json"), ("report", "report.json")):
        path = REPORTS / name
        if path.is_file():
            data = json.loads(path.read_text(encoding="utf-8"))
            data.pop("query_rows", None)
            if key == "development":
                data.get("tuning", {}).get("base", {}).pop("trials", None)
                data.get("tuning", {}).get("stacked", {}).pop("trials", None)
            output[key] = data
    return output
