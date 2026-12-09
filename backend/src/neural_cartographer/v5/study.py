"""V5 study stages: prepare-dev -> embed -> train -> freeze -> prepare-test -> evaluate.

Each stage refuses to run out of order. Development fitting reads train and
validation repositories only; test repositories are cloned only after the
freeze verifies, and evaluation runs once.
"""

import glob
import hashlib
import json
import pickle
import subprocess
import time

import numpy as np

from . import CACHE, MODELS, PROJECT, PROTOCOL, REPORTS, clone_path, repo_key
from .dataset import TextStore, development_plan, load_protocol, prepare, record_path, sample
from .features import INDEX, NAMES
from .gitdata import History, head

FREEZE = REPORTS / "freeze.json"
DEVELOPMENT = REPORTS / "development.json"
REPORT = REPORTS / "report.json"
ALPHAS = (0.1, 0.2, 0.3, 0.4, 0.5)
ALPHA = 0.2
# Modules that determine study inputs, models and scores. The service and API
# layers only serve frozen models, so they can be fixed without a new freeze.
STUDY_MODULES = ("__init__", "gitdata", "snapshot", "features", "dataset", "embeddings",
                 "coembed", "gnn", "ranking", "uncertainty", "explain", "study")
CODE = [PROJECT / "backend/src/neural_cartographer/v5" / f"{name}.py" for name in STUDY_MODULES]


def log(*items):
    print(time.strftime("%H:%M:%S"), *items, flush=True)


# --------------------------------------------------------------------- data
def prepare_dev(workers=6):
    protocol = load_protocol()
    plan = development_plan(protocol)
    for repo, stream, queries in plan:
        log(repo, stream, len(queries))
    plan.sort(key=lambda item: -len(item[2]))
    prepare(plan, workers=workers)


def records_for(repo, streams=None):
    output = []
    for path in sorted(glob.glob(str(CACHE / "records" / repo_key(repo) / "*.pkl"))):
        with open(path, "rb") as handle:
            record = pickle.load(handle)
        if streams is None or record.get("stream") in streams:
            output.append(record)
    return output


def development_records(protocol):
    dev = protocol["development"]
    train, validation = [], []
    for repo in dev["train_repositories"]:
        train += records_for(repo, {"train"})
    for repo in dev["validation_repositories"]:
        validation += records_for(repo, {"validation"})
    validation.sort(key=lambda r: (r["repo"], r["commit"]))
    selection = [r for i, r in enumerate(validation) if i % 2 == 0]
    calibration = [r for i, r in enumerate(validation) if i % 2 == 1]
    return train, selection, calibration


class Vectors:
    """In-memory UniXcoder vectors per repository, looked up by node key."""

    def __init__(self, repos):
        from .embeddings import EmbeddingStore, text_key

        self.node_text, self.vectors = {}, {}
        for repo in repos:
            store = TextStore(repo)
            rows = store.db().execute("SELECT key, text FROM texts").fetchall()
            self.node_text[repo] = {key: text_key(text) for key, text in rows}
            db = EmbeddingStore(repo).db()
            self.vectors[repo] = {k: np.frombuffer(v, dtype=np.float16) for k, v in db.execute("SELECT key, vector FROM vectors")}

    def __call__(self, query):
        repo = query["repo"]
        text_of, vectors = self.node_text.get(repo, {}), self.vectors.get(repo, {})
        keys = query["node_keys"]
        matrix = np.zeros((len(keys), 768), dtype=np.float32)
        missing = np.ones(len(keys), dtype=np.float32)
        if not query.get("drop_semantic"):
            for i, key in enumerate(keys):
                vector = vectors.get(text_of.get(key))
                if vector is not None:
                    matrix[i] = vector
                    missing[i] = 0.0
        return matrix[0], matrix[1:], missing


def embed(workers=6, streams=None, repos=None, threads=16):
    import torch

    from .embeddings import ensure_texts

    torch.set_num_threads(threads)
    protocol = load_protocol()
    dev = protocol["development"]
    repos = repos or dev["train_repositories"] + dev["validation_repositories"]
    for repo in repos:
        records = records_for(repo, streams)
        keys = sorted({k for r in records for k in r["node_keys"]})
        texts = TextStore(repo).get(keys)
        started = time.monotonic()
        count = ensure_texts(repo, texts.values(), progress=lambda done, total: log(repo, done, "/", total))
        log("embedded", repo, count, "texts in", round(time.monotonic() - started), "s")


# ------------------------------------------------------------- semantic + graph
def semantic_columns(query, vectors, head_model):
    from .coembed import scores

    anchor, candidates, missing = vectors(query)
    f = query["features"]
    if missing[0]:
        f[:, INDEX["code_embedding_cosine"]] = 0
        f[:, INDEX["coembed_score"]] = 0
        f[:, INDEX["semantic_missing"]] = 1
        return
    present = 1 - missing[1:]
    f[:, INDEX["code_embedding_cosine"]] = (candidates @ anchor) * present
    f[:, INDEX["coembed_score"]] = scores(head_model, anchor, candidates) * present
    f[:, INDEX["semantic_missing"]] = missing[1:]


def graph_columns(query, gnn_scores):
    f = query["features"]
    f[:, INDEX["gnn_score"]] = gnn_scores
    ranks = np.empty(len(gnn_scores))
    ranks[np.lexsort((np.arange(len(gnn_scores)), -gnn_scores))] = np.arange(len(gnn_scores))
    f[:, INDEX["gnn_rank_percentile"]] = 1 - ranks / max(1, len(gnn_scores) - 1)


def folds(queries, count=3):
    repos = sorted({q["repo"] for q in queries})
    groups = [repos[i::count] for i in range(count)]
    return [([q for q in queries if q["repo"] not in g], [q for q in queries if q["repo"] in g]) for g in groups]


def dropout_semantic(queries, share=0.15):
    """Modality dropout so the ranker also works when no encoder is available."""
    for q in queries:
        digest = int(hashlib.sha256((q["commit"] + "drop").encode()).hexdigest()[:8], 16)
        q["drop_semantic"] = digest / 0xFFFFFFFF < share


# ---------------------------------------------------------------------- train
def train(workers=6):
    import torch
    from xgboost import XGBRanker  # noqa: F401  (fail early if missing)

    from . import coembed, gnn, ranking, uncertainty
    from .explain import faithfulness, global_importance
    from .features import CHANNELS, GROUPS

    if FREEZE.exists():
        raise SystemExit("V5 is frozen; development cannot change it")
    torch.set_num_threads(12)
    protocol = load_protocol()
    train_q, selection, calibration = development_records(protocol)
    log("records", len(train_q), "train", len(selection), "selection", len(calibration), "calibration")
    dev = protocol["development"]
    vectors = Vectors(dev["train_repositories"] + dev["validation_repositories"])
    dropout_semantic(train_q)
    started = time.monotonic()
    MODELS.mkdir(parents=True, exist_ok=True)
    report = {"protocol": protocol["protocol"], "counts": {"train": len(train_q), "selection": len(selection), "calibration": len(calibration)}}

    # 1. CoEmbed: out-of-fold for training queries, full model for the rest.
    log("coembed folds")
    for fit_on, apply_to in folds(train_q):
        head_model, _ = coembed.train(fit_on, vectors)
        for q in apply_to:
            semantic_columns(q, vectors, head_model)
    head_model, coembed_trace = coembed.train(train_q, vectors)
    for q in selection + calibration:
        semantic_columns(q, vectors, head_model)
    torch.save(head_model.state_dict(), MODELS / "coembed.pt")
    report["coembed"] = {"trace": coembed_trace}

    # 2. GNN: early stopping on selection, then out-of-fold with fixed epochs.
    def selection_recall(score_fn, queries):
        return ranking.macro(ranking.evaluate(score_fn, queries))

    log("gnn final")
    final_gnn = gnn.fit(train_q, selection, vectors, selection_recall, seeds=(0, 1, 2))
    epochs = int(np.median([max(1, int(np.argmax([e["selection_recall_at_5"] for e in t])) + 1) for t in final_gnn["traces"]]))
    log("gnn epochs", epochs)
    for fit_on, apply_to in folds(train_q):
        fold_model = gnn.fit(fit_on, None, vectors, None, seeds=(0,), fixed_epochs=epochs)
        for q in apply_to:
            graph_columns(q, gnn.predict(fold_model, q, vectors))
    for q in selection + calibration:
        graph_columns(q, gnn.predict(final_gnn, q, vectors))
    torch.save(gnn.state(final_gnn), MODELS / "gnn.pt")
    report["gnn"] = {"epochs": epochs, "traces": final_gnn["traces"],
                     "selection_recall_at_5": selection_recall(lambda q: gnn.predict(final_gnn, q, vectors), selection)}

    # 3. Rankers.
    base_cols = ranking.channel_columns(ranking.BASE_CHANNELS)
    all_cols = ranking.channel_columns(ranking.ALL_CHANNELS)
    v2_cols = [INDEX[n] for n in ranking.V2_COLUMNS]
    variants = {}
    log("ltr v2 + default")
    variants["ltr-v2-features"] = (ranking.fit_ltr(train_q, v2_cols, ranking.V2_PARAMETERS), v2_cols, ranking.V2_PARAMETERS)
    variants["ltr-v5-default"] = (ranking.fit_ltr(train_q, base_cols, {}), base_cols, {})
    log("optuna base")
    tuned, base_trials = ranking.tune(train_q, selection, base_cols, trials=40)
    variants["ltr-v5-tuned"] = (ranking.fit_ltr(train_q, base_cols, tuned), base_cols, tuned)
    log("optuna stacked")
    stacked, stacked_trials = ranking.tune(train_q, selection, all_cols, trials=30, seed=1)
    variants["stacked-v5"] = (ranking.fit_ltr(train_q, all_cols, stacked), all_cols, stacked)
    no_graph = [c for c in all_cols if GROUPS[c] != "graph"]
    no_semantic = [c for c in all_cols if GROUPS[c] != "semantic"]
    variants["stacked-v5-no-graph"] = (ranking.fit_ltr(train_q, no_graph, stacked), no_graph, stacked)
    variants["stacked-v5-no-semantic"] = (ranking.fit_ltr(train_q, no_semantic, stacked), no_semantic, stacked)
    report["tuning"] = {"base": {"best": tuned, "trials": base_trials}, "stacked": {"best": stacked, "trials": stacked_trials}}

    selection_scores = {}
    for name in ranking.HEURISTICS:
        selection_scores[name] = ranking.evaluate(lambda q, n=name: ranking.heuristic_scores(n, q), selection)
    best_heuristic = max(ranking.HEURISTICS, key=lambda n: (ranking.macro(selection_scores[n]), ranking.macro(selection_scores[n], "ndcg_at_10"), n))
    for name, (model, cols, _) in variants.items():
        selection_scores[name] = ranking.evaluate(lambda q, m=model, c=cols: ranking.ltr_scores(m, q, c), selection)
        model.save_model(MODELS / f"{name}.json")
    selection_scores["gnn-v5"] = ranking.evaluate(lambda q: q["features"][:, INDEX["gnn_score"]], selection)
    selection_scores["coembed-v5"] = ranking.evaluate(lambda q: q["features"][:, INDEX["coembed_score"]], selection)
    selection_scores["embedding-cosine"] = ranking.evaluate(lambda q: q["features"][:, INDEX["code_embedding_cosine"]], selection)
    report["selection"] = {name: {m: ranking.macro(rows, m) for m in ("recall_at_5", "recall_at_10", "ndcg_at_10", "mrr")} for name, rows in selection_scores.items()}
    report["best_heuristic"] = best_heuristic

    # 4. Calibration and conformal risk control on calibration queries only.
    primary, primary_cols, _ = variants["stacked-v5"]
    raw = [ranking.ltr_scores(primary, q, primary_cols) for q in calibration]
    labels = [q["labels"] for q in calibration]
    s, y, _ = uncertainty.top_pairs(raw, labels)
    calibrator = uncertainty.platt_fit(s, y)
    probabilities = [uncertainty.platt(calibrator, r) for r in raw]
    alpha = ALPHA
    thresholds = {str(a): uncertainty.conformal_threshold(probabilities, labels, alpha=a) for a in ALPHAS}
    threshold = thresholds[str(alpha)]
    report["calibration"] = {
        "platt": calibrator, "alpha": alpha, "threshold": threshold, "thresholds": thresholds,
        "calibration_brier_top10": uncertainty.brier(uncertainty.platt(calibrator, s), y),
        "calibration_mean_set_size": {a: float(np.mean([len(uncertainty.inspection_set(p, t)) for p in probabilities])) for a, t in thresholds.items()},
    }

    # 5. Counterfactual reference ("no evidence") and global SHAP on selection.
    rng = np.random.default_rng(0)
    negatives = np.concatenate([q["features"][~q["labels"]][rng.choice((~q["labels"]).sum(), min(20, (~q["labels"]).sum()), replace=False)] for q in train_q if (~q["labels"]).sum()])
    reference = np.median(negatives, axis=0).astype(np.float32)
    np.save(MODELS / "reference.npy", reference)
    report["global_explanation_selection"] = global_importance(primary, selection, primary_cols)
    faithful = [faithfulness(primary, q, primary_cols, reference) for q in selection]
    report["explanation_faithfulness_selection"] = {k: float(np.mean([f[k] for f in faithful])) for k in faithful[0]}

    metadata = {
        "version": "v5",
        "feature_names": list(NAMES),
        "feature_groups": list(GROUPS),
        "channels": list(CHANNELS),
        "variants": {name: {"columns": [NAMES[c] for c in cols], "parameters": params} for name, (_, cols, params) in variants.items()},
        "primary": "stacked-v5",
        "best_heuristic": best_heuristic,
        "calibration": report["calibration"],
        "gnn": {"epochs": epochs, "node_columns": list(gnn.NODE_COLUMNS), "pair_columns": list(gnn.PAIR_COLUMNS)},
        "encoder": protocol["encoder"],
    }
    (MODELS / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    report["seconds"] = round(time.monotonic() - started)
    REPORTS.mkdir(parents=True, exist_ok=True)
    DEVELOPMENT.write_text(json.dumps(report, indent=2), encoding="utf-8")
    log("development done", json.dumps(report["selection"], indent=1))


# --------------------------------------------------------------------- freeze
def digest(path):
    data = path.read_bytes()
    if path.suffix in (".py", ".json", ".md"):
        data = data.replace(b"\r\n", b"\n")
    return hashlib.sha256(data).hexdigest()


def frozen_inputs():
    files = [PROTOCOL] + CODE + sorted(MODELS.glob("*"))
    return {str(p.relative_to(PROJECT)).replace("\\", "/"): digest(p) for p in files if p.is_file()}


def freeze(workers=6):
    protocol = load_protocol()
    if FREEZE.exists():
        raise SystemExit("Freeze already recorded")
    if not (MODELS / "metadata.json").is_file():
        raise SystemExit("Train before freezing")
    for repo in protocol["test"]["repositories"]:
        if clone_path(repo).exists():
            raise SystemExit(f"Test repository {repo} is already cloned; the freeze must precede test access")
    inputs = frozen_inputs()
    FREEZE.write_text(json.dumps({"protocol": protocol["protocol"], "frozen_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                                  "inputs": inputs, "sha256": hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()}, indent=2), encoding="utf-8")
    log("frozen", len(inputs), "files")


def verify_freeze():
    if not FREEZE.is_file():
        raise SystemExit("No V5 freeze")
    recorded = json.loads(FREEZE.read_text(encoding="utf-8"))
    current = frozen_inputs()
    changed = sorted(k for k in set(recorded["inputs"]) | set(current) if recorded["inputs"].get(k) != current.get(k))
    if changed:
        raise SystemExit("Frozen inputs changed: " + ", ".join(changed[:10]))
    return recorded


# ----------------------------------------------------------------------- test
def prepare_test(workers=6):
    verify_freeze()
    protocol = load_protocol()
    test = protocol["test"]
    plan, pins = [], {}
    for repo in test["repositories"]:
        clone = clone_path(repo)
        if not clone.exists():
            log("cloning", repo)
            subprocess.check_call(["git", "clone", "--no-checkout", "--quiet", f"https://github.com/{repo}.git", str(clone)])
        history = History.load(clone)
        pins[repo] = history.revision
        queries = sample(history, repo, test["queries_per_repository"], "test", protocol["seed"], window=1500)
        plan.append((repo, "test", queries))
        log(repo, history.revision[:12], len(queries), "queries")
    (REPORTS / "test-pins.json").write_text(json.dumps(pins, indent=2), encoding="utf-8")
    prepare(plan, workers=workers)
    embed(streams={"test"}, repos=test["repositories"])


def load_models(folder=None):
    import torch
    from xgboost import XGBRanker

    from . import coembed, gnn

    folder = folder or MODELS
    metadata = json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
    rankers = {}
    for name, spec in metadata["variants"].items():
        model = XGBRanker()
        model.load_model(folder / f"{name}.json")
        rankers[name] = (model, [INDEX[c] for c in spec["columns"]])
    head_model = coembed.Head()
    head_model.load_state_dict(torch.load(folder / "coembed.pt", map_location="cpu", weights_only=True))
    head_model.eval()
    graph = gnn.restore(torch.load(folder / "gnn.pt", map_location="cpu", weights_only=False))
    reference = np.load(folder / "reference.npy")
    return {"metadata": metadata, "rankers": rankers, "coembed": head_model, "gnn": graph, "reference": reference}


def paired(rows_a, rows_b, metric, draws=4000, resample_projects=False, seed=51):
    """Repository-macro paired difference A - B with a percentile interval."""
    by_repo = {}
    b_index = {(r["repo"], r["commit"]): r[metric] for r in rows_b}
    for row in rows_a:
        by_repo.setdefault(row["repo"], []).append(row[metric] - b_index[(row["repo"], row["commit"])])
    repos = sorted(by_repo)
    arrays = [np.asarray(by_repo[r]) for r in repos]
    estimate = float(np.mean([a.mean() for a in arrays]))
    rng = np.random.default_rng(seed)
    samples = np.empty(draws)
    for d in range(draws):
        chosen = rng.integers(0, len(arrays), len(arrays)) if resample_projects else range(len(arrays))
        samples[d] = np.mean([arrays[i][rng.integers(0, len(arrays[i]), len(arrays[i]))].mean() for i in chosen])
    lower, upper = np.percentile(samples, [2.5, 97.5])
    p = float(min(1.0, 2 * min((samples <= 0).mean(), (samples >= 0).mean())))
    return {"estimate": estimate, "lower": float(lower), "upper": float(upper), "p": p,
            "wins": int(sum((a > 0).sum() for a in arrays)), "losses": int(sum((a < 0).sum() for a in arrays))}


def holm(pvalues):
    names = sorted(pvalues, key=pvalues.get)
    adjusted, running = {}, 0.0
    for i, name in enumerate(names):
        running = max(running, min(1.0, (len(names) - i) * pvalues[name]))
        adjusted[name] = running
    return adjusted


def evaluate(workers=6):
    from . import gnn, ranking, uncertainty
    from .explain import faithfulness, global_importance

    freeze_record = verify_freeze()
    if REPORT.exists():
        raise SystemExit("The V5 report exists; evaluation runs once")
    protocol = load_protocol()
    test_repos = protocol["test"]["repositories"]
    queries = [r for repo in test_repos for r in records_for(repo, {"test"})]
    log("test queries", len(queries))
    models = load_models()
    vectors = Vectors(test_repos)
    for q in queries:
        semantic_columns(q, vectors, models["coembed"])
        graph_columns(q, gnn.predict(models["gnn"], q, vectors))
    metadata = models["metadata"]
    rows = {}
    for name in ranking.HEURISTICS:
        rows[name] = ranking.evaluate(lambda q, n=name: ranking.heuristic_scores(n, q), queries)
    for name, (model, cols) in models["rankers"].items():
        rows[name] = ranking.evaluate(lambda q, m=model, c=cols: ranking.ltr_scores(m, q, c), queries)
    rows["gnn-v5"] = ranking.evaluate(lambda q: q["features"][:, INDEX["gnn_score"]], queries)
    rows["coembed-v5"] = ranking.evaluate(lambda q: q["features"][:, INDEX["coembed_score"]], queries)
    rows["embedding-cosine"] = ranking.evaluate(lambda q: q["features"][:, INDEX["code_embedding_cosine"]], queries)
    metrics = ("recall_at_5", "recall_at_10", "ndcg_at_10", "mrr")
    summary = {name: {m: ranking.macro(r, m) for m in metrics} for name, r in rows.items()}
    per_repo = {name: {repo: float(np.mean([x["recall_at_5"] for x in r if x["repo"] == repo])) for repo in test_repos} for name, r in rows.items()}

    heuristic = metadata["best_heuristic"]
    cold = {(q["repo"], q["commit"]) for q in queries if q["seed_changes"] < 3}
    subset = lambda name: [r for r in rows[name] if (r["repo"], r["commit"]) in cold]
    tests = {
        "J1_learning_to_rank": ("stacked-v5", heuristic, "recall_at_5", rows),
        "J2_feature_set": ("ltr-v5-tuned", "ltr-v2-features", "recall_at_5", rows),
        "J3_tuning": ("ltr-v5-tuned", "ltr-v5-default", "recall_at_5", rows),
        "J4_graph_neural_network": ("stacked-v5", "stacked-v5-no-graph", "recall_at_5", rows),
        "J5_code_embeddings": ("stacked-v5", "stacked-v5-no-semantic", "recall_at_5", rows),
        "J6_contrastive_head": ("coembed-v5", "embedding-cosine", "recall_at_10", rows),
    }
    justification = {}
    for key, (a, b, metric, source) in tests.items():
        justification[key] = {"a": a, "b": b, "metric": metric,
                              "projects_fixed": paired(source[a], source[b], metric),
                              "projects_resampled": paired(source[a], source[b], metric, resample_projects=True)}
    cold_rows = {n: subset(n) for n in ("stacked-v5", "stacked-v5-no-semantic", "coembed-v5", "embedding-cosine")}
    if len({r["repo"] for r in cold_rows["stacked-v5"]}) >= 2:
        justification["J5_code_embeddings"]["cold_start"] = paired(cold_rows["stacked-v5"], cold_rows["stacked-v5-no-semantic"], "recall_at_5")
        justification["J6_contrastive_head"]["cold_start"] = paired(cold_rows["coembed-v5"], cold_rows["embedding-cosine"], "recall_at_10")
    # J9: explanation faithfulness (deletion test on the primary model).
    primary_model, primary_columns = models["rankers"]["stacked-v5"]
    top_rows, least_rows = [], []
    for q in queries:
        shift = faithfulness(primary_model, q, primary_columns, models["reference"])
        top_rows.append({"repo": q["repo"], "commit": q["commit"], "log2_rank_drop": shift["top_channel"]})
        least_rows.append({"repo": q["repo"], "commit": q["commit"], "log2_rank_drop": shift["least_channel"]})
    justification["J9_explanation_faithfulness"] = {
        "a": "remove top-SHAP channel", "b": "remove least-SHAP channel", "metric": "log2_rank_drop",
        "mean_top": float(np.mean([r["log2_rank_drop"] for r in top_rows])),
        "mean_least": float(np.mean([r["log2_rank_drop"] for r in least_rows])),
        "projects_fixed": paired(top_rows, least_rows, "log2_rank_drop"),
        "projects_resampled": paired(top_rows, least_rows, "log2_rank_drop", resample_projects=True),
    }
    adjusted = holm({k: justification[k]["projects_fixed"]["p"] for k in ("J2_feature_set", "J3_tuning", "J4_graph_neural_network", "J5_code_embeddings", "J6_contrastive_head")})
    for key, value in justification.items():
        interval = value["projects_fixed"]
        value["holm_p"] = adjusted.get(key, interval["p"])
        if interval["lower"] > 0 and value["holm_p"] < 0.05:
            value["verdict"] = "justified"
        elif interval["upper"] < 0:
            value["verdict"] = "harmful"
        else:
            value["verdict"] = "not demonstrated"
    gate = justification["J1_learning_to_rank"]["projects_resampled"]
    justification["J1_learning_to_rank"]["gate_met"] = gate["lower"] > 0

    # J7 calibration and J8 conformal risk control.
    primary, primary_cols = models["rankers"]["stacked-v5"]
    calibrator = metadata["calibration"]["platt"]
    raw = [ranking.ltr_scores(primary, q, primary_cols) for q in queries]
    labels = [q["labels"] for q in queries]
    s, y, groups = uncertainty.top_pairs(raw, labels)
    calibrated, reference = uncertainty.platt(calibrator, s), ranking.sigmoid(s)
    differences = []
    rng = np.random.default_rng(51)
    unique_groups = np.unique(groups)
    per_group = {g: np.flatnonzero(groups == g) for g in unique_groups}
    for _ in range(4000):
        chosen = np.concatenate([per_group[g] for g in rng.choice(unique_groups, len(unique_groups))])
        differences.append(uncertainty.brier(calibrated[chosen], y[chosen]) - uncertainty.brier(reference[chosen], y[chosen]))
    lower, upper = np.percentile(differences, [2.5, 97.5])
    justification["J7_calibration"] = {
        "brier_platt": uncertainty.brier(calibrated, y), "brier_uncalibrated": uncertainty.brier(reference, y),
        "ece_platt": uncertainty.expected_calibration_error(calibrated, y),
        "ece_uncalibrated": uncertainty.expected_calibration_error(reference, y),
        "difference": {"lower": float(lower), "upper": float(upper)},
        "verdict": "justified" if upper < 0 else "not demonstrated",
    }
    threshold, alpha = metadata["calibration"]["threshold"], metadata["calibration"]["alpha"]
    probabilities = [uncertainty.platt(calibrator, r) for r in raw]
    misses = [uncertainty.miss_rate(p, l, threshold) for p, l in zip(probabilities, labels)]
    sizes = [len(uncertainty.inspection_set(p, threshold)) for p in probabilities]
    margin = 1.96 * float(np.std(misses)) / np.sqrt(len(misses))
    levels = {}
    for level, level_threshold in metadata["calibration"]["thresholds"].items():
        level_misses = [uncertainty.miss_rate(p, l, level_threshold) for p, l in zip(probabilities, labels)]
        levels[level] = {"test_miss_rate": float(np.mean(level_misses)),
                         "mean_set_size": float(np.mean([len(uncertainty.inspection_set(p, level_threshold)) for p in probabilities]))}
    justification["J8_conformal"] = {
        "alpha": alpha, "test_miss_rate": float(np.mean(misses)), "margin": margin,
        "mean_set_size": float(np.mean(sizes)), "median_set_size": float(np.median(sizes)),
        "mean_candidates": float(np.mean([len(q["candidates"]) for q in queries])),
        "levels": levels,
        "verdict": "justified" if np.mean(misses) <= alpha + margin else "not demonstrated",
    }
    slices = {}
    for label, keep in (("cold_start_seed", lambda q: q["seed_changes"] < 3),
                        ("single_partner", lambda q: q["labels"].sum() == 1),
                        ("four_plus_partners", lambda q: q["labels"].sum() >= 4),
                        ("large_snapshot", lambda q: len(q["candidates"]) > 1000)):
        chosen = {(q["repo"], q["commit"]) for q in queries if keep(q)}
        slices[label] = {"queries": len(chosen), **{name: float(np.mean([r["recall_at_5"] for r in rows[name] if (r["repo"], r["commit"]) in chosen])) if chosen else None
                                                     for name in ("stacked-v5", "stacked-v5-no-semantic", "stacked-v5-no-graph", heuristic, "coembed-v5")}}
    report = {
        "protocol": protocol["protocol"], "freeze_sha256": freeze_record["sha256"],
        "pins": json.loads((REPORTS / "test-pins.json").read_text(encoding="utf-8")),
        "queries": len(queries), "per_repository_queries": {r: sum(q["repo"] == r for q in queries) for r in test_repos},
        "summary": summary, "per_repository_recall_at_5": per_repo, "best_heuristic": heuristic,
        "justification": justification, "slices": slices,
        "global_explanation": global_importance(primary, queries, primary_cols),
        "query_rows": {name: r for name, r in rows.items() if name in ("stacked-v5", heuristic, "ltr-v2-features")},
    }
    REPORT.write_text(json.dumps(report, indent=2), encoding="utf-8")
    log("report written", json.dumps({k: v.get("verdict") for k, v in justification.items()}))


RESULTS = PROJECT / "docs/v5/results.md"
PURPOSE = {
    "J1_learning_to_rank": "Learning to rank (stacked LambdaMART) beats the best hand-made heuristic",
    "J2_feature_set": "The 33-feature V5 evidence set beats the V2 feature set",
    "J3_tuning": "Optuna hyperparameter search beats default hyperparameters",
    "J4_graph_neural_network": "The graph neural network adds signal to the ranker",
    "J5_code_embeddings": "UniXcoder + CoEmbed code semantics add signal to the ranker",
    "J6_contrastive_head": "The contrastive CoEmbed head beats raw embedding cosine",
    "J7_calibration": "Platt calibration makes the shown chances more accurate",
    "J8_conformal": "The conformal inspection set keeps its promised miss rate",
    "J9_explanation_faithfulness": "TreeSHAP channel explanations point at what the model really uses",
}


def _metrics_table(summary, heading):
    lines = [f"| {heading} | Recall@5 | Recall@10 | NDCG@10 | MRR |", "|---|---:|---:|---:|---:|"]
    for name, m in sorted(summary.items(), key=lambda item: -item[1]["recall_at_5"]):
        lines.append(f"| `{name}` | {m['recall_at_5']:.3f} | {m['recall_at_10']:.3f} | {m['ndcg_at_10']:.3f} | {m['mrr']:.3f} |")
    return lines


def _justification_lines(j):
    lines = ["| # | Claim | Comparison | Effect, projects fixed [95% CI] | Projects resampled [95% CI] | Holm p | Verdict |",
             "|---|---|---|---|---|---:|---|"]
    for key, v in j.items():
        number, claim = key.split("_")[0], PURPOSE.get(key, key)
        if "projects_fixed" in v:
            pf, pr = v["projects_fixed"], v["projects_resampled"]
            comparison = f"`{v['a']}` vs `{v['b']}` ({v['metric']})"
            effect = f"{pf['estimate']:+.3f} [{pf['lower']:+.3f}, {pf['upper']:+.3f}]"
            resampled = f"[{pr['lower']:+.3f}, {pr['upper']:+.3f}]"
            p = f"{v.get('holm_p', pf['p']):.4f}"
        elif key == "J7_calibration":
            comparison = f"Brier {v['brier_platt']:.4f} vs {v['brier_uncalibrated']:.4f}; ECE {v['ece_platt']:.3f} vs {v['ece_uncalibrated']:.3f}"
            effect = f"Brier difference [{v['difference']['lower']:+.4f}, {v['difference']['upper']:+.4f}]"
            resampled, p = "—", "—"
        else:
            comparison = f"miss rate {v['test_miss_rate']:.3f} vs target {v['alpha']:.2f} (+{v['margin']:.3f} margin)"
            effect = f"mean set {v['mean_set_size']:.1f} of {v['mean_candidates']:.0f} files"
            resampled, p = "—", "—"
        lines.append(f"| {number} | {claim} | {comparison} | {effect} | {resampled} | {p} | **{v['verdict']}** |")
    return lines


def report(workers=6):
    development = json.loads(DEVELOPMENT.read_text(encoding="utf-8")) if DEVELOPMENT.is_file() else None
    data = json.loads(REPORT.read_text(encoding="utf-8")) if REPORT.is_file() else None
    if not development and not data:
        raise SystemExit("Nothing to report yet")
    out = ["# V5 results and AI/ML justification", "",
           "Generated by `scripts/v5.py report` from `artifacts/v5/development.json` and `artifacts/v5/report.json`. Do not edit by hand.", ""]
    if data:
        j = data["justification"]
        verdicts = [v["verdict"] for v in j.values()]
        out += ["## Held-out test (evaluated once)", "",
                f"Protocol `{data['protocol']}`, freeze `{data['freeze_sha256'][:16]}`. "
                f"{data['queries']} queries from {len(data['per_repository_queries'])} projects never used in development, pinned in `artifacts/v5/test-pins.json`. "
                f"Best validation-selected heuristic: `{data['best_heuristic']}`.", "",
                f"Verdicts: {verdicts.count('justified')} justified, {verdicts.count('not demonstrated')} not demonstrated, {verdicts.count('harmful')} harmful.", "",
                "### Is every AI/ML component justified?", ""]
        out += _justification_lines(j)
        out += ["", "Rule (preregistered): a component is *justified* when its paired, repository-macro 95% bootstrap interval excludes zero in its favour, Holm-adjusted across J2–J6. *Harmful* means the interval lies entirely below zero. Anything else is *not demonstrated*. Verdicts never change the frozen model; the app shows them next to each channel.", ""]
        if "cold_start" in j.get("J5_code_embeddings", {}):
            c = j["J5_code_embeddings"]["cold_start"]
            out += [f"Cold-start seeds (fewer than 3 past changes): code semantics effect on Recall@5 {c['estimate']:+.3f} [{c['lower']:+.3f}, {c['upper']:+.3f}].", ""]
        levels = j["J8_conformal"].get("levels", {})
        if levels:
            out += ["### Conformal inspection set at every offered risk level", "", "| α (allowed miss rate) | Test miss rate | Mean set size |", "|---:|---:|---:|"]
            out += [f"| {float(a):.1f} | {v['test_miss_rate']:.3f} | {v['mean_set_size']:.1f} |" for a, v in sorted(levels.items())]
            out.append("")
        out += ["### Systems on the test queries", ""] + _metrics_table(data["summary"], "System") + [""]
        out += ["### Recall@5 per test project", "", "| Project | " + " | ".join(f"`{n}`" for n in ("stacked-v5", data["best_heuristic"], "ltr-v2-features")) + " |", "|---|---:|---:|---:|"]
        for repo in data["per_repository_queries"]:
            out.append(f"| {repo} | " + " | ".join(f"{data['per_repository_recall_at_5'][n][repo]:.3f}" for n in ("stacked-v5", data["best_heuristic"], "ltr-v2-features")) + " |")
        out += ["", "### Slices (Recall@5)", "", "| Slice | Queries | " + " | ".join(k for k in next(iter(data["slices"].values())) if k != "queries") + " |",
                "|---|---:|" + "---:|" * (len(next(iter(data["slices"].values()))) - 1)]
        for name, values in data["slices"].items():
            out.append(f"| {name} | {values['queries']} | " + " | ".join("—" if v is None else f"{v:.3f}" for k, v in values.items() if k != "queries") + " |")
        g = data["global_explanation"]
        out += ["", "### Global explanation (mean |SHAP|, top candidates of test queries)", "", "| Channel | Mean abs SHAP |", "|---|---:|"]
        out += [f"| {c} | {v:.4f} |" for c, v in sorted(g["channels"].items(), key=lambda item: -item[1])]
        out += ["", "| Feature | Channel | Mean abs SHAP |", "|---|---|---:|"]
        out += [f"| {f['label']} | {f['channel']} | {f['mean_abs_shap']:.4f} |" for f in g["features"][:15]]
        out.append("")
    if development:
        out += ["## Development (selection queries, used for model choice)", "",
                f"Training {development['counts']['train']}, selection {development['counts']['selection']}, calibration {development['counts']['calibration']} queries. GNN epochs {development['gnn']['epochs']}. Training took {development.get('seconds', 0) // 60} min.", ""]
        out += _metrics_table(development["selection"], "System") + [""]
        if "explanation_faithfulness_selection" in development:
            f = development["explanation_faithfulness_selection"]
            out += [f"Explanation deletion check on selection: removing the top-SHAP channel drops the file by {f['top_channel']:.2f} log2 ranks, against {f['least_channel']:.2f} for the least-SHAP channel.", ""]
    RESULTS.write_text("\n".join(out), encoding="utf-8", newline="\n")
    log("wrote", RESULTS)
