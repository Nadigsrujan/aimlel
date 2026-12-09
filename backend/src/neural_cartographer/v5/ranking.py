"""Heuristic baselines, metrics, LambdaMART training and Optuna tuning.

Metrics follow ``neural_cartographer.evaluation.metrics`` (V2): recall is
hits / positives, NDCG uses binary gains, ties break by path order.
"""

import math

import numpy as np

from .features import INDEX, NAMES, columns

V2_COLUMNS = ("directory_proximity", "import_proximity", "cochange_jaccard",
              "candidate_changes_log", "cochange_count_log", "candidate_days_since_change_log")
V2_PARAMETERS = {"n_estimators": 100, "max_depth": 3, "learning_rate": 0.05}
BASE_CHANNELS = ("history", "ownership", "structure")
ALL_CHANNELS = BASE_CHANNELS + ("semantic", "graph")


def channel_columns(channels):
    return [i for c in channels for i in columns(c)]


def order(scores):
    """Positions sorted by descending score; ties keep path order."""
    return np.lexsort((np.arange(len(scores)), -np.asarray(scores, dtype=np.float64)))


def metrics(scores, labels):
    ranked = order(scores)
    hits = labels[ranked]
    positives = max(1, int(labels.sum()))
    positions = np.flatnonzero(hits)
    gains = 1 / np.log2(np.arange(2, 12))
    ideal = gains[: min(10, positives)].sum()
    return {
        "recall_at_5": float(hits[:5].sum() / positives),
        "recall_at_10": float(hits[:10].sum() / positives),
        "ndcg_at_10": float((hits[:10] * gains[: len(hits[:10])]).sum() / ideal),
        "mrr": float(1 / (positions[0] + 1)) if len(positions) else 0.0,
        "first_hit": int(positions[0] + 1) if len(positions) else None,
    }


def macro(rows, metric="recall_at_5"):
    groups = {}
    for row in rows:
        groups.setdefault(row["repo"], []).append(row[metric])
    return float(np.mean([np.mean(v) for v in groups.values()])) if groups else 0.0


HEURISTICS = {
    # ROSE (Zimmermann et al. 2004): for one seed, confidence order = support order.
    "rose": lambda f: f[:, INDEX["cochange_count_log"]] + 1e-3 * f[:, INDEX["directory_proximity"]],
    "cochange-jaccard": lambda f: f[:, INDEX["cochange_jaccard"]],
    "decayed-cochange": lambda f: f[:, INDEX["decayed_cochange_log"]] + 1e-3 * f[:, INDEX["cochange_count_log"]],
    "import-proximity": lambda f: f[:, INDEX["import_proximity"]] + 1e-3 * f[:, INDEX["directory_proximity"]],
    "directory-proximity": lambda f: f[:, INDEX["directory_proximity"]],
    "random": None,
}


def heuristic_scores(name, query):
    if name == "random":
        import hashlib

        return np.asarray([
            int(hashlib.sha256((query["seed"] + "\0" + p).encode()).hexdigest()[:12], 16)
            for p in query["candidates"]
        ], dtype=np.float64)
    return HEURISTICS[name](query["features"])


def training_rows(queries, cols, rng, informative=150, random_extra=50):
    """All positives, signal-bearing negatives and random negatives per query.

    Unlike V2 (fixed 128 negatives), candidates with any co-change, import or
    directory evidence are kept, which are the ones ranking must separate.
    """
    xs, ys, groups = [], [], []
    for query in queries:
        f, labels = query["features"], query["labels"]
        if not labels.any():
            continue
        negatives = np.flatnonzero(~labels)
        signal = (f[negatives, INDEX["cochange_count_log"]] > 0) | (f[negatives, INDEX["import_proximity"]] > 0) | (f[negatives, INDEX["same_directory"]] > 0)
        strong = negatives[signal]
        if len(strong) > informative:
            strong = strong[np.argsort(-f[strong, INDEX["cochange_count_log"]] - f[strong, INDEX["import_proximity"]], kind="stable")[:informative]]
        rest = np.setdiff1d(negatives, strong)
        if len(rest):
            rest = rng.choice(rest, min(random_extra, len(rest)), replace=False)
        chosen = np.sort(np.concatenate([np.flatnonzero(labels), strong, rest]))
        xs.append(f[np.ix_(chosen, cols)])
        ys.append(labels[chosen].astype(np.float32))
        groups.append(len(chosen))
    return np.concatenate(xs), np.concatenate(ys), np.asarray(groups)


def fit_ltr(queries, cols, parameters, seed=0):
    from xgboost import XGBRanker

    rng = np.random.default_rng(seed)
    x, y, groups = training_rows(queries, cols, rng)
    model = XGBRanker(
        objective="rank:ndcg", lambdarank_pair_method="topk", lambdarank_num_pair_per_sample=10,
        tree_method="hist", random_state=seed, n_jobs=12, **parameters,
    )
    model.fit(x, y, group=groups)
    return model


def ltr_scores(model, query, cols):
    return model.predict(query["features"][:, cols])


def evaluate(score_fn, queries):
    rows = []
    for query in queries:
        rows.append({"repo": query["repo"], "commit": query["commit"], **metrics(score_fn(query), query["labels"])})
    return rows


def tune(train, selection, cols, trials=40, seed=0):
    """Optuna TPE search on selection queries only (macro Recall@5, then NDCG)."""
    import optuna

    optuna.logging.set_verbosity(optuna.logging.WARNING)

    def objective(trial):
        parameters = {
            "n_estimators": trial.suggest_int("n_estimators", 100, 700, step=50),
            "max_depth": trial.suggest_int("max_depth", 3, 8),
            "learning_rate": trial.suggest_float("learning_rate", 0.01, 0.3, log=True),
            "min_child_weight": trial.suggest_float("min_child_weight", 1, 30, log=True),
            "subsample": trial.suggest_float("subsample", 0.5, 1.0),
            "colsample_bytree": trial.suggest_float("colsample_bytree", 0.5, 1.0),
            "reg_lambda": trial.suggest_float("reg_lambda", 1e-3, 10, log=True),
        }
        model = fit_ltr(train, cols, parameters, seed)
        rows = evaluate(lambda q: ltr_scores(model, q, cols), selection)
        trial.set_user_attr("ndcg_at_10", macro(rows, "ndcg_at_10"))
        return macro(rows, "recall_at_5") + 1e-3 * macro(rows, "ndcg_at_10")

    study = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=seed))
    study.optimize(objective, n_trials=trials)
    return study.best_params, [
        {"number": t.number, "value": t.value, "params": t.params} for t in study.trials
    ]


def sigmoid(x):
    return 1 / (1 + np.exp(-np.clip(x, -40, 40)))


def describe(names_or_cols):
    return [NAMES[i] for i in names_or_cols]


def safe_log(x):
    return math.log(max(x, 1e-12))
