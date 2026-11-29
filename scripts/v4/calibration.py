"""Calibrating frozen change-ltr-v3 scores against the hidden co-edit target."""

import numpy as np
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression

TOP = 10


def top(case):
    order = np.argsort(-np.asarray(case["v3_scores"]), kind="stable")[:TOP]
    positive = set(case["positives"])
    return (
        np.asarray(case["v3_scores"], dtype=float)[order],
        np.asarray([case["paths"][i] in positive for i in order], dtype=float),
    )


def fit(cases):
    scores, labels = map(np.concatenate, zip(*(top(case) for case in cases)))
    platt = LogisticRegression(C=1e6).fit(scores.reshape(-1, 1), labels)
    isotonic = IsotonicRegression(y_min=0.001, y_max=0.999, out_of_bounds="clip").fit(scores, labels)
    return {
        "reference": lambda s: 1 / (1 + np.exp(-s)),
        "platt": lambda s: platt.predict_proba(np.asarray(s).reshape(-1, 1))[:, 1],
        "isotonic": lambda s: isotonic.predict(np.asarray(s)),
        "fitted_on": int(len(labels)),
        "platt_coefficients": [float(platt.coef_[0][0]), float(platt.intercept_[0])],
        "development_positive_rate": float(labels.mean()),
    }


def ece(probabilities, labels, bins=10):
    order = np.argsort(probabilities, kind="stable")
    groups = np.array_split(order, bins)
    total = len(probabilities)
    table = []
    error = 0.0
    for group in groups:
        if not len(group):
            continue
        mean_p, rate = float(probabilities[group].mean()), float(labels[group].mean())
        error += len(group) / total * abs(mean_p - rate)
        table.append({"count": int(len(group)), "mean_probability": round(mean_p, 4), "observed_rate": round(rate, 4)})
    return error, table
