"""Explainable AI for V5 forecasts.

Four complementary, model-faithful explanations:

1. TreeSHAP (Lundberg et al., 2020) contributions of every LambdaMART input,
   exact for tree ensembles, summed into channels (history, ownership,
   structure, semantic, graph).
2. Channel counterfactuals: the candidate's rank when one channel is replaced
   by its "no evidence" reference values and the whole pool is re-scored.
3. Evidence paths from the GNN: gradient x weight saliency of co-change edges
   and relation ablations (import vs co-change messages).
4. A plain-language summary generated only from measured evidence (counts,
   dates, import links); nothing is invented by a language model.

Global explanations (mean |SHAP| per feature and channel) are computed over
evaluation queries and published in the model card.
"""

import numpy as np

from .features import CHANNELS, GROUPS, INDEX, NAMES, NEVER
from .ranking import order

LABELS = {
    "cochange_count_log": "times changed together",
    "cochange_jaccard": "co-change Jaccard",
    "confidence": "share of seed changes that also changed it",
    "reverse_confidence": "share of its changes that included the seed",
    "lift_log": "co-change lift",
    "decayed_cochange_log": "recent co-change (90-day half-life)",
    "size_discounted_cochange": "co-change in small, focused commits",
    "days_since_cochange_log": "time since last co-change",
    "candidate_changes_log": "how often it changes",
    "candidate_recent_changes_log": "changes in the last 90 days",
    "candidate_age_days_log": "file age",
    "candidate_days_since_change_log": "time since its last change",
    "seed_changes_log": "seed history depth",
    "author_overlap": "shared authors",
    "candidate_author_count_log": "number of authors",
    "directory_proximity": "directory closeness",
    "same_directory": "same directory",
    "import_proximity": "import-graph closeness",
    "seed_imports_candidate": "seed imports it",
    "candidate_imports_seed": "it imports the seed",
    "candidate_importers_log": "how many files import it",
    "candidate_imports_log": "how many files it imports",
    "test_name_match": "matching test/source name",
    "candidate_is_test": "is a test file",
    "seed_is_test": "seed is a test file",
    "candidate_is_init": "is a package __init__",
    "candidate_lines_log": "file size",
    "identifier_overlap": "shared identifiers",
    "code_embedding_cosine": "code similarity (UniXcoder)",
    "coembed_score": "learned co-change similarity (CoEmbed)",
    "semantic_missing": "code embedding unavailable",
    "gnn_score": "graph neural network score",
    "gnn_rank_percentile": "graph neural network rank",
}


def shap_values(model, matrix):
    """Exact TreeSHAP for the XGBoost ranker: [rows, features + bias]."""
    from xgboost import DMatrix

    return model.get_booster().predict(DMatrix(matrix), pred_contribs=True)


def channel_totals(contributions, cols):
    totals = {channel: 0.0 for channel in CHANNELS}
    for value, col in zip(contributions, cols):
        totals[GROUPS[col]] += float(value)
    return totals


def counterfactuals(score_fn, features, row, reference, cols, channels=CHANNELS):
    """Rank of ``row`` after replacing each channel by reference values."""
    base_rank = int(np.flatnonzero(order(score_fn(features)) == row)[0]) + 1
    output = {}
    for channel in channels:
        members = [i for i in range(len(NAMES)) if GROUPS[i] == channel]
        if not any(i in cols for i in members):
            continue
        changed = features.copy()
        changed[:, members] = reference[members]
        rank = int(np.flatnonzero(order(score_fn(changed)) == row)[0]) + 1
        output[channel] = {"rank_without": rank, "rank_with": base_rank, "shift": rank - base_rank}
    return output


def faithfulness(model, query, cols, reference, top=5):
    """Deletion check for one query: does the channel TreeSHAP ranks first
    matter more than the channel it ranks last?

    For each of the ``top`` highest-scored candidates, the channel with the
    largest positive SHAP total and the present channel with the smallest
    |SHAP| total are each replaced by reference values over the whole pool.
    Returns the mean log2 rank shift for both (higher means a bigger drop).
    """
    features = query["features"]
    score_fn = lambda matrix: model.predict(matrix[:, cols])
    ranking = order(score_fn(features))
    present = [c for c in CHANNELS if any(GROUPS[i] == c for i in cols)]
    contributions = shap_values(model, features[ranking[:top]][:, cols])
    shifts = {"top_channel": [], "least_channel": []}
    cache = {}
    for position, (row, values) in enumerate(zip(ranking[:top], contributions)):
        totals = channel_totals(values[:-1], cols)
        chosen = {"top_channel": max(present, key=lambda c: totals[c]),
                  "least_channel": min(present, key=lambda c: abs(totals[c]))}
        for kind, channel in chosen.items():
            if channel not in cache:
                changed = features.copy()
                members = [i for i in range(len(NAMES)) if GROUPS[i] == channel]
                changed[:, members] = reference[members]
                cache[channel] = order(score_fn(changed))
            rank = int(np.flatnonzero(cache[channel] == row)[0]) + 1
            shifts[kind].append(np.log2(rank) - np.log2(position + 1))
    return {kind: float(np.mean(values)) for kind, values in shifts.items()}


def _days(log_value):
    return None if log_value >= NEVER - 1e-6 else max(0, int(round(np.expm1(log_value))))


def narrative(features, seed, path, evidence=None):
    """Sentences built only from measured feature values."""
    f = lambda name: float(features[INDEX[name]])
    parts = []
    together = int(round(np.expm1(f("cochange_count_log"))))
    if together:
        share = f("confidence")
        days = _days(f("days_since_cochange_log"))
        text = f"Changed together with the seed in {together} past commit{'s' if together != 1 else ''}"
        text += f" ({share:.0%} of the seed's changes)"
        if days is not None:
            text += (", most recently on the day of this revision" if days == 0 else
                     f", most recently {days} day{'s' if days != 1 else ''} before this revision")
        parts.append(text + ".")
    else:
        parts.append("Never changed together with the seed in its history.")
    if f("seed_imports_candidate"):
        parts.append("The seed imports this file directly.")
    elif f("candidate_imports_seed"):
        parts.append("This file imports the seed directly.")
    elif f("import_proximity") > 0:
        hops = int(round(1 / f("import_proximity") - 1))
        parts.append(f"Linked to the seed through the import graph ({hops} steps).")
    if f("test_name_match"):
        parts.append("Its name matches the seed as a test/source pair.")
    if f("same_directory"):
        parts.append("It lives in the seed's directory.")
    if f("author_overlap") >= 0.3:
        parts.append(f"The same people tend to edit both files (author overlap {f('author_overlap'):.0%}).")
    if not f("semantic_missing") and f("coembed_score") > 0.5:
        parts.append("Its code looks like files that usually change with the seed (CoEmbed).")
    if evidence:
        hops = [step for step in evidence if step.get("kind") == "indirect"]
        if hops:
            parts.append("The graph network also used " + "; ".join(step["text"] for step in hops[:2]) + ".")
    return " ".join(parts)


def explain_candidate(model, query, row, cols, reference, score_fn, gnn_evidence=None):
    features = query["features"]
    contributions = shap_values(model, features[row:row + 1, cols])[0]
    bias = float(contributions[-1])
    per_feature = sorted(
        ({"feature": NAMES[c], "label": LABELS[NAMES[c]], "channel": GROUPS[c],
          "value": float(features[row, c]), "contribution": float(v)}
         for v, c in zip(contributions[:-1], cols)),
        key=lambda item: -abs(item["contribution"]),
    )
    return {
        "path": query["candidates"][row],
        "bias": bias,
        "channels": channel_totals(contributions[:-1], cols),
        "features": per_feature[:12],
        "counterfactuals": counterfactuals(score_fn, features, row, reference, cols),
        "narrative": narrative(features[row], query["seed"], query["candidates"][row], gnn_evidence),
    }


def global_importance(model, queries, cols, top=20):
    """Mean |SHAP| per feature and per channel over each query's top candidates."""
    totals = np.zeros(len(cols))
    channel = {c: 0.0 for c in CHANNELS}
    rows = 0
    for query in queries:
        matrix = query["features"][:, cols]
        best = order(model.predict(matrix))[:top]
        values = np.abs(shap_values(model, matrix[best])[:, :-1])
        totals += values.sum(0)
        rows += len(best)
    totals /= max(1, rows)
    for value, col in zip(totals, cols):
        channel[GROUPS[col]] += float(value)
    return {
        "features": sorted(({"feature": NAMES[c], "label": LABELS[NAMES[c]], "channel": GROUPS[c], "mean_abs_shap": float(v)}
                            for v, c in zip(totals, cols)), key=lambda item: -item["mean_abs_shap"]),
        "channels": channel,
        "rows": rows,
    }
