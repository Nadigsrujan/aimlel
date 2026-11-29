"""Candidate feature assembly shared by the V3 pilot trainer and live scoring."""

from functools import lru_cache
from hashlib import sha256
import json
import math

from neural_cartographer.candidates.ranking import add_evidence, rank
from neural_cartographer.graph.relations import enrich_relations

from . import ranking, relations, temporal

SCHEMA = "v3-change-context-v1"
NAME = "change-ltr-v3"
TREE_FEATURES = ranking.FEATURES[:-1] + (
    "temporal_decayed_cochange",
    "recent_change_count",
    "changes_in_history",
    "temporal_history_present",
    "symbol_graph_proximity",
    "direct_caller_count",
    "direct_inheritance_count",
    "event_magnitude_log",
    "changed_symbols",
    "interface_change",
    "behavior_change",
    "inheritance_change",
    "dependency_change",
    "interface_x_callers",
    "behavior_x_temporal",
    "inheritance_x_hierarchy",
    "dependency_x_imports",
)


def inputs(snapshot, seed, events, symbol_graph=None):
    base_graph, _ = enrich_relations(snapshot.repo, snapshot.revision, snapshot.graph())
    pool = rank(
        [node["path"] for node in base_graph["nodes"] if node["kind"] == "file"], seed
    )
    base_result = add_evidence(
        {
            "graph": base_graph,
            "graph_revision": snapshot.revision,
            "repo": snapshot.repo,
            "seed": seed,
            "candidates": pool,
        },
        snapshot.clone,
        snapshot.entry,
    )
    events = [event for event in events if event.path == seed]
    categories = {category for item in events for category in item.categories}
    graph = symbol_graph
    if graph is None:
        graph = relations.build(snapshot, base_result["graph"], {seed})
    starts = [event.symbol_id for event in events if event.symbol]
    if not starts:
        starts = [
            node["id"] for node in graph["nodes"].values() if node["path"] == seed
        ][:25]
    propagation = relations.propagation(graph, starts)
    arrived = {}
    for node in propagation["nodes"]:
        arrived[node["path"]] = min(arrived.get(node["path"], 4), node["depth"])
    edge_counts = {}
    for edge in propagation["edges"]:
        if edge["depth"] != 1:
            continue
        path = graph["nodes"][edge["source"]]["path"]
        counts = edge_counts.setdefault(path, [0, 0])
        counts[0] += edge["relation"] == "CALLS"
        counts[1] += edge["relation"] in ("INHERITS", "OVERRIDES")
    temporal_context = temporal.features(snapshot, {seed})
    flags = tuple(
        float(bool(categories & group))
        for group in (
            {
                "rename_symbol",
                "possible_rename",
                "remove_symbol",
                "signature_change",
                "add_required_parameter",
                "remove_parameter",
                "change_default_parameter",
                "parameter_default_change",
                "change_public_interface",
                "deleted_function",
            },
            {
                "control_flow_change",
                "internal_implementation_change",
                "change_return",
                "return_expression_change",
                "change_exception",
                "exception_change",
                "change_control_flow",
            },
            {"inheritance_change", "change_inheritance"},
            {"import_change", "remove_dependency"},
        )
    )
    rows = base_result["candidates"]
    vectors = []
    for row in rows:
        path = row["path"]
        past = temporal_context["rows"].get(path, {})
        decay = math.log1p(past.get("decayed_cochange", 0))
        incoming_calls, hierarchy = edge_counts.get(path, (0, 0))
        base_features = ranking.feature_values(row)
        vectors.append(
            base_features[:-1]
            + (
                decay,
                math.log1p(past.get("recent_changes", 0)),
                math.log1p(past.get("total_changes", 0)),
                float(temporal_context["status"] == "observed_git_history"),
                1 / (1 + arrived[path]) if path in arrived else 0,
                math.log1p(incoming_calls),
                math.log1p(hierarchy),
                math.log1p(sum(event.magnitude or 0 for event in events)),
                sum(event.symbol is not None for event in events),
                *flags,
                flags[0] * math.log1p(incoming_calls),
                flags[1] * decay,
                flags[2] * math.log1p(hierarchy),
                flags[3] * base_features[1],
            )
        )
    tests = {
        node["path"] for node in base_result["graph"]["nodes"] if node["kind"] == "test"
    }
    return rows, vectors, propagation, temporal_context, tests


def bundle(root):
    directory = root / "artifacts/v3"
    model = directory / "change-ltr.json"
    card = directory / "pilot.json"
    try:
        model_bytes, report_bytes = model.read_bytes(), card.read_bytes()
        protocol = (root / "configs/experiments/v3-pilot.json").read_bytes()
    except FileNotFoundError as exc:
        raise ValueError("The V3 change-aware pilot model is unavailable") from exc
    if json.loads(report_bytes)["protocol_sha256"] != sha256(protocol).hexdigest():
        raise ValueError("The V3 pilot protocol does not match the trained artifact")
    return _load(model_bytes, report_bytes)


@lru_cache(maxsize=2)
def _load(model_bytes, report_bytes):
    import xgboost as xgb

    report = json.loads(report_bytes)
    if (
        report["feature_schema"] != SCHEMA
        or tuple(report["feature_order"]) != TREE_FEATURES
        or report["model_sha256"] != sha256(model_bytes).hexdigest()
    ):
        raise ValueError("The V3 model does not match its recorded schema or checksum")
    model = xgb.Booster()
    model.load_model(bytearray(model_bytes))
    model.set_param({"device": "cpu", "nthread": 2})
    if model.num_features() != len(TREE_FEATURES):
        raise ValueError("The V3 model expects a different number of features")
    return model, report


def forecast(rows, vectors, model, limit, mask=(), explain_limit=None):
    import numpy as np
    from xgboost import DMatrix

    if not rows:
        return []
    matrix = np.asarray(vectors, dtype=np.float32)
    for name in mask:
        matrix[:, TREE_FEATURES.index(name)] = 0
    predicted = model.inplace_predict(matrix)
    indices = sorted(
        range(len(rows)), key=lambda i: (-float(predicted[i]), rows[i]["path"])
    )[:limit]
    explained = indices[:explain_limit]
    contrib = model.predict(DMatrix(matrix[explained], nthread=2), pred_contribs=True)
    result = [{**rows[i], "score": float(predicted[i])} for i in indices]
    for position, (i, weights) in enumerate(zip(explained, contrib)):
        result[position]["model_explanation"] = {
            "method": "TreeSHAP",
            "bias": float(weights[-1]),
            "features": [
                {"name": name, "value": float(val), "contribution": float(weight)}
                for name, val, weight in zip(TREE_FEATURES, matrix[i], weights)
            ],
        }
    return result
