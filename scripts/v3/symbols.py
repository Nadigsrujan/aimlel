"""Rank existing Python definitions using parent-only evidence and seed changes."""

from collections import Counter
from functools import lru_cache
from hashlib import sha256
import json
import math
import re

from . import changes

NAME = "symbol-ltr-v3"
SCHEMA = "v3-symbol-ranking-v1"
FEATURES = (
    "seed_only_file_rank_inverse",
    "propagation_proximity",
    "calls_changed_symbol",
    "references_changed_symbol",
    "inherits_from_changed_symbol",
    "overrides_changed_symbol",
    "incoming_relations_log",
    "outgoing_relations_log",
    "changed_name_similarity",
    "definition_length_log",
    "is_class",
    "is_method",
    "is_test_symbol",
    "aged_cochange_log",
    "interface_x_direct_calls",
)


def observed_labels(repo, revision, path, before, after):
    return {
        event.symbol_id
        for event in changes.compare(repo, revision, path, before, after)
        if event.symbol and event.old_span and event.confidence == "exact"
    }


def _terms(text):
    split = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    return set(re.findall(r"[a-z0-9]+", split.lower()))


def inputs(graph, propagation, history, seed, events, baseline_paths, test_paths):
    depths = {node["id"]: node["depth"] for node in propagation["nodes"]}
    file_ranks = {path: rank for rank, path in enumerate(baseline_paths, 1)}
    seed_events = [event for event in events if event.path == seed]
    changed = {event.symbol_id for event in seed_events if event.symbol}
    seed_terms = [_terms(event.symbol) for event in seed_events if event.symbol]
    interface = any(
        set(event.categories)
        & {
            "add_required_parameter",
            "change_public_interface",
            "deleted_function",
            "remove_parameter",
            "remove_symbol",
            "rename_symbol",
            "signature_change",
        }
        for event in seed_events
    )
    incoming, outgoing, direct = Counter(), Counter(), Counter()
    for edge in graph["edges"]:
        if edge["relation"] == "CONTAINS":
            continue
        source, target = edge["source"], edge["target"]
        incoming[target] += 1
        outgoing[source] += 1
        if target in changed:
            direct[source, edge["relation"]] += 1
    candidates, vectors = [], []
    for node in graph["nodes"].values():
        key, path, name = node["id"], node["path"], node["symbol"]
        if path == seed or path not in file_ranks:
            continue
        depth = depths.get(key)
        words = _terms(name)
        similarity = max(
            (
                len(words & terms) / len(words | terms)
                for terms in seed_terms
                if words | terms
            ),
            default=0,
        )
        calls = math.log1p(direct[key, "CALLS"])
        candidates.append({**node, "propagation_depth": depth})
        vectors.append(
            (
                1 / file_ranks[path],
                1 / (1 + depth) if depth is not None else 0,
                calls,
                math.log1p(direct[key, "REFERENCES"]),
                math.log1p(direct[key, "INHERITS"]),
                math.log1p(direct[key, "OVERRIDES"]),
                math.log1p(incoming[key]),
                math.log1p(outgoing[key]),
                similarity,
                math.log1p(node["span"][1] - node["span"][0] + 1),
                float(node["kind"] == "class"),
                float(node["kind"] == "method"),
                float(
                    path in test_paths or name.rpartition("::")[2].startswith("test_")
                ),
                math.log1p(history["rows"].get(path, {}).get("decayed_cochange", 0)),
                calls if interface else 0,
            )
        )
    return candidates, vectors


def baseline_order(candidates, vectors):
    return sorted(
        range(len(candidates)),
        key=lambda i: (
            -vectors[i][1],
            -vectors[i][0],
            candidates[i]["path"],
            candidates[i]["symbol"],
        ),
    )


def bundle(root):
    directory = root / "artifacts/v3"
    model = (directory / "symbol-ltr.json").read_bytes()
    report = (directory / "symbols.json").read_bytes()
    protocol = (root / "configs/experiments/v3-symbols.json").read_bytes()
    if json.loads(report)["protocol_sha256"] != sha256(protocol).hexdigest():
        raise ValueError(
            "The symbol model protocol does not match the recorded checksum"
        )
    return _load(model, report)


@lru_cache(maxsize=2)
def _load(model, report):
    from xgboost import Booster

    metadata = json.loads(report)
    if (
        metadata["feature_schema"] != SCHEMA
        or tuple(metadata["feature_order"]) != FEATURES
        or metadata["model_sha256"] != sha256(model).hexdigest()
    ):
        raise ValueError(
            "The symbol model does not match its recorded schema or checksum"
        )
    booster = Booster(params={"device": "cpu", "nthread": 2})
    booster.load_model(bytearray(model))
    if booster.num_features() != len(FEATURES):
        raise ValueError("The symbol model expects a different number of features")
    return booster, metadata


def order(candidates, predicted):
    return sorted(
        range(len(candidates)),
        key=lambda i: (
            -float(predicted[i]),
            candidates[i]["path"],
            candidates[i]["symbol"],
        ),
    )


def forecast(candidates, vectors, model, limit):
    import numpy as np
    from xgboost import DMatrix

    if not candidates:
        return []
    matrix = np.asarray(vectors, dtype=np.float32)
    predicted = model.inplace_predict(matrix)
    selected = order(candidates, predicted)[:limit]
    weights = model.predict(DMatrix(matrix[selected], nthread=2), pred_contribs=True)
    return [
        {
            **candidates[i],
            "score": float(predicted[i]),
            "model_explanation": {
                "method": "TreeSHAP",
                "bias": float(contributions[-1]),
                "features": [
                    {"name": name, "value": float(value), "contribution": float(weight)}
                    for name, value, weight in zip(FEATURES, matrix[i], contributions)
                ],
            },
        }
        for i, contributions in zip(selected, weights)
    ]
