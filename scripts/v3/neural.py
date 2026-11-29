"""Inspect selected intermediate tensors from the actual frozen v1 forward pass."""

from hashlib import sha256

from neural_cartographer.features.embeddings import attach_vectors, configuration
from neural_cartographer.features.history import FEATURE_VERSION
from neural_cartographer.learning.inference import checkpoint_path


def inspect(result, candidate):
    import numpy as np
    import torch
    from neural_cartographer.learning.heterogeneous import (
        HeterogeneousImpactModel,
        PAIR_FEATURES,
        RELATIONS,
        tensorize,
    )

    path = checkpoint_path()
    if not path.is_file():
        raise ValueError("The frozen GraphSAGE checkpoint is unavailable")
    data = path.read_bytes()
    from io import BytesIO

    checkpoint = torch.load(BytesIO(data), map_location="cpu", weights_only=True)
    metadata = checkpoint["metadata"]
    dimension = metadata.get("semantic_dimension", 0)
    if (
        metadata["feature_names"] != list(PAIR_FEATURES)
        or metadata["relations"] != list(RELATIONS)
        or metadata["provenance"]["feature_version"] != FEATURE_VERSION
        or (dimension and metadata.get("encoder") != configuration())
    ):
        raise ValueError("GraphSAGE checkpoint and inference schema are incompatible")
    if dimension:
        attach_vectors(result)
    torch.set_num_threads(metadata.get("config", {}).get("training_threads", 2))
    batch = tensorize(result)
    if candidate not in batch["paths"]:
        raise ValueError("Select an eligible candidate other than the seed")
    model = HeterogeneousImpactModel(semantic_dimension=dimension)
    model.load_state_dict(checkpoint["state_dict"])
    model.eval()
    captured = {}
    index = batch["paths"].index(candidate)
    seed_id = batch["seed"]
    candidate_id = batch["candidates"][index].item()

    def trace(name):
        def capture(layer, args, output):
            captured[name] = output.detach()
            if name == "first":
                captured["graph_input"] = args[0].detach()

        return capture

    hooks = [
        model.first.register_forward_hook(trace("first")),
        model.second.register_forward_hook(trace("second")),
    ]
    try:
        with torch.inference_mode():
            output = model(batch)
    finally:
        for hook in hooks:
            hook.remove()
    layers = [
        {
            "layer": name,
            "dimension": tensor.shape[1],
            "seed": tensor[seed_id, :8].tolist(),
            "candidate": tensor[candidate_id, :8].tolist(),
        }
        for name, tensor in captured.items()
    ]
    counts = [
        {
            "relation": name,
            "seed_incoming": int((indices[1] == seed_id).sum()),
            "candidate_incoming": int((indices[1] == candidate_id).sum()),
        }
        for name, indices in batch["edges"].items()
    ]
    indices = [index, *[i for i in range(len(batch["paths"])) if i != index][:179]]
    file_ids = [seed_id, *batch["candidates"][indices].tolist()]
    labels = [result["seed"], *[batch["paths"][i] for i in indices]]
    vectors = captured["second"][file_ids].numpy()
    centered = vectors - vectors.mean(axis=0)
    _, _, basis = np.linalg.svd(centered, full_matrices=False)
    coords = centered @ basis[:2].T
    return {
        "revision": result["graph_revision"],
        "model_sha256": sha256(data).hexdigest(),
        "ranker": "heterogeneous-v1",
        "seed": result["seed"],
        "candidate": candidate,
        "inputs": dict(zip(PAIR_FEATURES, batch["pairs"][index].tolist())),
        "layers": layers,
        "incoming_neighbors": counts,
        "aggregation": "mean of incoming neighbor features separately for each relation",
        "score": float(torch.sigmoid(output[index])),
        "score_is_probability": False,
        "projection": [
            {"path": name, "x": float(x), "y": float(y)}
            for name, (x, y) in zip(labels, coords)
        ],
    }
