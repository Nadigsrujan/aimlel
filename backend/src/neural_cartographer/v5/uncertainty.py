"""Calibration and conformal inspection sets.

Platt scaling maps raw ranker scores to a calibrated co-edit chance, fitted
on calibration queries only (the V4 E1 design). Conformal risk control
(Angelopoulos et al., ICLR 2024) then picks a score threshold so that the
expected fraction of needed files missed by the inspection set is at most
alpha on exchangeable future queries: "inspect these files and on average
at most 20% of the files you need to change will be missing".
"""

import numpy as np

TOP = 10


def platt_fit(scores, labels):
    from sklearn.linear_model import LogisticRegression

    model = LogisticRegression(C=1e4, solver="lbfgs", max_iter=1000)
    model.fit(np.asarray(scores).reshape(-1, 1), np.asarray(labels).astype(int))
    return {"slope": float(model.coef_[0, 0]), "intercept": float(model.intercept_[0])}


def platt(calibrator, scores):
    z = calibrator["slope"] * np.asarray(scores, dtype=np.float64) + calibrator["intercept"]
    return 1 / (1 + np.exp(-np.clip(z, -40, 40)))


def top_pairs(score_lists, label_lists, top=TOP):
    scores, labels, groups = [], [], []
    for g, (s, y) in enumerate(zip(score_lists, label_lists)):
        best = np.lexsort((np.arange(len(s)), -np.asarray(s)))[:top]
        scores += list(np.asarray(s)[best])
        labels += list(np.asarray(y)[best])
        groups += [g] * len(best)
    return np.asarray(scores), np.asarray(labels, dtype=float), np.asarray(groups)


def brier(probabilities, labels):
    return float(np.mean((np.asarray(probabilities) - np.asarray(labels)) ** 2))


def expected_calibration_error(probabilities, labels, bins=10):
    probabilities, labels = np.asarray(probabilities), np.asarray(labels)
    order = np.argsort(probabilities, kind="stable")
    error = 0.0
    for chunk in np.array_split(order, bins):
        if len(chunk):
            error += len(chunk) / len(order) * abs(probabilities[chunk].mean() - labels[chunk].mean())
    return float(error)


def miss_rate(scores, labels, threshold, max_set=50):
    positives = np.asarray(labels, dtype=bool)
    chosen = inspection_set(np.asarray(scores), threshold, max_set)
    return 1.0 - positives[chosen].sum() / max(1, positives.sum())


def conformal_threshold(score_lists, label_lists, alpha=0.2, max_set=50):
    """Largest threshold whose CRC-adjusted expected miss rate is at most ``alpha``.

    The loss of one query is the share of its positives outside the capped
    set; it is monotone in the threshold, as conformal risk control needs.
    """
    n = len(score_lists)
    reachable, totals = [], []
    for scores, labels in zip(score_lists, label_lists):
        scores, labels = np.asarray(scores, dtype=np.float64), np.asarray(labels, dtype=bool)
        ranked = np.lexsort((np.arange(len(scores)), -scores))[:max_set]
        reachable.append(np.sort(scores[ranked][labels[ranked]]))
        totals.append(max(1, labels.sum()))
    pooled = np.unique(np.concatenate([np.sort(np.asarray(s, dtype=np.float64))[-max_set:] for s in score_lists]))[::-1]
    for threshold in pooled:
        covered = np.array([len(r) - np.searchsorted(r, threshold, side="left") for r in reachable])
        risk = float(np.mean(1 - covered / np.asarray(totals)))
        if n / (n + 1) * risk + 1 / (n + 1) <= alpha:
            return float(threshold)
    return float(pooled[-1]) if len(pooled) else float("-inf")


def inspection_set(scores, threshold, max_set=50):
    ranked = np.lexsort((np.arange(len(scores)), -np.asarray(scores)))
    return [int(i) for i in ranked[:max_set] if scores[i] >= threshold]
