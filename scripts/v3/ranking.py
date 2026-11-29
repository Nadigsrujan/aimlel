"""CPU inference with the frozen v2 LambdaMART release."""

from functools import lru_cache
from hashlib import sha256
import json
from math import log1p
from zipfile import BadZipFile, ZipFile

from neural_cartographer.candidates.ranking import add_evidence, rank
from neural_cartographer.contracts.schema import provenance
from neural_cartographer.features.history import FEATURE_VERSION
from neural_cartographer.ingest.pipeline import VERSION


RANKER = "xgboost-ltr-v2"
FEATURES = (
    "directory_proximity",
    "structural_proximity",
    "cochange_jaccard",
    "past_change_count_log",
    "past_cochange_count_log",
    "recency",
    "semantic_cosine",
)
HISTORY = (
    "cochange_jaccard",
    "past_change_count_log",
    "past_cochange_count_log",
    "recency",
)
STRUCTURE = ("directory_proximity", "structural_proximity")


def feature_values(row):
    values = row["features"]
    hops, age = values["structural_hops"], values["commits_since_change"]
    return (
        values["directory_proximity"],
        1 / (1 + hops) if hops is not None else 0,
        values["cochange_jaccard"],
        log1p(values["past_change_count"]),
        log1p(values["past_cochange_count"]),
        1 / (1 + age) if age is not None else 0,
        0,  # The frozen v2 experiment excludes semantic inputs.
    )


def _signature(path):
    info = path.stat()
    return info.st_mtime_ns, info.st_size


def release(root):
    directory = root / "artifacts/releases"
    model_zip = directory / "v2-models.zip"
    manifest = directory / "v2-models.manifest.json"
    try:
        return _load(model_zip, manifest, _signature(model_zip), _signature(manifest))
    except (OSError, BadZipFile, KeyError, ImportError, ValueError) as exc:
        raise ValueError(f"LambdaMART v2 is unavailable: {exc}") from exc


@lru_cache(maxsize=2)
def _load(model_zip, manifest, archive_signature, manifest_signature):
    import xgboost as xgb

    metadata = json.loads(manifest.read_text(encoding="utf-8"))
    if sha256(model_zip.read_bytes()).hexdigest() != metadata["zip_sha256"]:
        raise ValueError("release archive checksum mismatch")
    with ZipFile(model_zip) as archive:
        frozen = archive.read("freeze.json")
        contents = archive.read("xgboost-ltr.json")
    checksum = sha256(contents).hexdigest()
    if sha256(frozen).hexdigest() != metadata["freeze_sha256"]:
        raise ValueError("freeze checksum mismatch")
    record = json.loads(frozen)
    if (
        record["version"] != "research-protocol-v2"
        or record["choice"]["primary"] != "xgboost-ltr"
        or record["hashes"]["artifacts/models/v2/xgboost-ltr.json"] != checksum
        or metadata["files"]["xgboost-ltr.json"]["sha256"] != checksum
        or FEATURE_VERSION != "structural-history-v3"
    ):
        raise ValueError("the model is incompatible with the frozen feature schema")
    model = xgb.Booster()
    model.load_model(bytearray(contents))
    model.set_param({"device": "cpu", "nthread": 2})
    config = json.loads(model.save_config())["learner"]
    if (
        model.num_features() != len(FEATURES)
        or config["objective"]["name"] != "rank:ndcg"
    ):
        raise ValueError("unexpected model objective or feature count")
    return model, {
        "ranker": RANKER,
        "status": "frozen trained model",
        "protocol": record["version"],
        "sha256": checksum,
        "freeze_sha256": metadata["freeze_sha256"],
        "feature_schema": FEATURE_VERSION,
        "feature_order": FEATURES,
        "conditioning": "seed file",
        "device": "cpu",
        "training": {
            "objective": "rank:ndcg",
            "trees": model.num_boosted_rounds(),
            "max_depth": 3,
            "learning_rate": 0.05,
            "seed": 17,
            "queries": 700,
        },
    }


def prepare(base, root, repo_id, seed, target=None):
    result = base(repo_id, seed, target, top_k=1)
    key = repo_id.replace("/", "__")
    manifest = json.loads((root / "data/manifests" / (key + ".json")).read_text())
    graph = result["graph"]
    result["candidates"] = rank(
        [node["path"] for node in graph["nodes"] if node["kind"] == "file"], seed
    )
    return add_evidence(result, root / "data/raw" / key, manifest), manifest


def scores(rows, model, mask=()):
    import numpy as np

    if not rows:
        return []
    inputs = np.asarray([feature_values(row) for row in rows], dtype=np.float32)
    for key in mask:
        inputs[:, FEATURES.index(key)] = 0
    return model.inplace_predict(inputs).tolist()


def explain(rows, model):
    import numpy as np
    from xgboost import DMatrix

    if not rows:
        return
    inputs = np.asarray([feature_values(row) for row in rows], dtype=np.float32)
    contributions = model.predict(DMatrix(inputs, nthread=2), pred_contribs=True)
    for row, values, weights in zip(rows, inputs.tolist(), contributions.tolist()):
        row["model_explanation"] = {
            "method": "TreeSHAP",
            "bias": weights[-1],
            "features": [
                {"name": name, "value": value, "contribution": contribution}
                for name, value, contribution in zip(FEATURES, values, weights)
            ],
        }


def analyze(base, root, repo_id, seed, target, top_k):
    model, metadata = release(root)
    result, manifest = prepare(base, root, repo_id, seed, target)
    rows = result["candidates"]
    for row, score in zip(rows, scores(rows, model)):
        row["score"] = score
    rows.sort(key=lambda row: (-row["score"], row["path"]))
    tests = {
        node["path"] for node in result["graph"]["nodes"] if node["kind"] == "test"
    }
    candidates = rows[:top_k]
    explain(candidates, model)
    result.update(
        ranker=RANKER,
        candidates=candidates,
        recommended_tests=[row for row in rows if row["path"] in tests][:5],
        model_status=metadata["status"],
        model_provenance=metadata,
        score_kind="uncalibrated_tree_margin",
        feature_version=FEATURE_VERSION,
        provenance=provenance(
            manifest, {"ranker": RANKER, "top_k": top_k}, VERSION, FEATURE_VERSION
        ),
    )
    return result
