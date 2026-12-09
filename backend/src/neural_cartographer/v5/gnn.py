"""Seed-labelled relational message passing over the past co-change graph.

Fixes the V1/V2 design limits found in the review:
- co-change edges connect *all* files (weighted, 90-day decay, commit-size
  discount), not only seed-candidate pairs, so messages carry coupling
  between candidates;
- nodes carry per-file history, structure and a 32-d PCA code embedding;
- the seed is marked with a labelling-trick indicator (Zhang et al., 2021),
  making the representations seed-conditioned like link-prediction GNNs;
- LayerNorm + residual layers, a listwise softmax loss over the full
  candidate pool, weight decay, and a seed ensemble.
It is plain PyTorch with sparse aggregation, so no compiled extension is
required on Windows.
"""

import numpy as np
import torch
from torch import nn

from .features import INDEX

NODE_COLUMNS = (
    "candidate_changes_log", "candidate_recent_changes_log", "candidate_age_days_log",
    "candidate_days_since_change_log", "candidate_author_count_log", "candidate_importers_log",
    "candidate_imports_log", "candidate_is_test", "candidate_is_init", "candidate_lines_log",
)
PAIR_COLUMNS = (
    "cochange_count_log", "cochange_jaccard", "confidence", "reverse_confidence", "lift_log",
    "decayed_cochange_log", "size_discounted_cochange", "days_since_cochange_log", "author_overlap",
    "directory_proximity", "same_directory", "import_proximity", "seed_imports_candidate",
    "candidate_imports_seed", "test_name_match", "identifier_overlap",
)
RELATIONS = ("imports", "imported_by", "cochange")
PCA_DIMENSION = 32
HIDDEN = 64
LAYERS = 2


class Layer(nn.Module):
    def __init__(self, hidden):
        super().__init__()
        self.self_linear = nn.Linear(hidden, hidden)
        self.relations = nn.ModuleDict({name: nn.Linear(hidden, hidden, bias=False) for name in RELATIONS})
        self.norm = nn.LayerNorm(hidden)
        self.dropout = nn.Dropout(0.1)

    def forward(self, h, adjacency):
        message = self.self_linear(h)
        for name, linear in self.relations.items():
            matrix = adjacency.get(name)
            if matrix is not None:
                message = message + linear(torch.sparse.mm(matrix, h))
        return self.norm(h + self.dropout(torch.relu(message)))


class Model(nn.Module):
    def __init__(self, node_inputs, pair_inputs, hidden=HIDDEN, layers=LAYERS):
        super().__init__()
        self.inputs = nn.Sequential(nn.Linear(node_inputs, hidden), nn.ReLU())
        self.layers = nn.ModuleList([Layer(hidden) for _ in range(layers)])
        self.head = nn.Sequential(nn.Linear(3 * hidden + pair_inputs, hidden), nn.ReLU(), nn.Linear(hidden, 1))

    def encode(self, x, adjacency):
        h = self.inputs(x)
        for layer in self.layers:
            h = layer(h, adjacency)
        return h

    def forward(self, x, adjacency, pairs):
        h = self.encode(x, adjacency)
        seed, candidates = h[:1].expand(len(h) - 1, -1), h[1:]
        return self.head(torch.cat([seed, candidates, seed * candidates, pairs], 1)).squeeze(1)


def normalised(rows, cols, weights, size):
    """Row-normalised sparse matrix: mean (or weighted mean) aggregation."""
    if len(rows) == 0:
        return None
    rows, cols = torch.as_tensor(rows, dtype=torch.long), torch.as_tensor(cols, dtype=torch.long)
    weights = torch.as_tensor(weights, dtype=torch.float32)
    totals = torch.zeros(size).index_add_(0, rows, weights)
    values = weights / totals[rows].clamp_min(1e-9)
    return torch.sparse_coo_tensor(torch.stack([rows, cols]), values, (size, size)).coalesce()


def adjacency(query, edge_weights=None):
    """Relation matrices. ``edge_weights`` overrides co-change weights (explanations)."""
    size = len(query["candidates"]) + 1
    imports = query["imports"]
    co, weight = query["cochange"], query["cochange_weight"]
    if edge_weights is None:
        weight = torch.as_tensor(weight, dtype=torch.float32)
    else:
        weight = edge_weights
    output = {
        "imports": normalised(imports[0], imports[1], np.ones(imports.shape[1], np.float32), size),
        "imported_by": normalised(imports[1], imports[0], np.ones(imports.shape[1], np.float32), size),
    }
    if co.shape[1]:
        rows = np.concatenate([co[0], co[1]])
        cols = np.concatenate([co[1], co[0]])
        both = torch.cat([weight, weight])
        rows_t, cols_t = torch.as_tensor(rows, dtype=torch.long), torch.as_tensor(cols, dtype=torch.long)
        totals = torch.zeros(size).index_add(0, rows_t, both)
        values = both / totals[rows_t].clamp_min(1e-9)
        output["cochange"] = torch.sparse_coo_tensor(torch.stack([rows_t, cols_t]), values, (size, size))
    return output


class Standardiser:
    def __init__(self, node_mean, node_scale, pair_mean, pair_scale, pca_mean, pca):
        self.node_mean, self.node_scale = node_mean, node_scale
        self.pair_mean, self.pair_scale = pair_mean, pair_scale
        self.pca_mean, self.pca = pca_mean, pca

    @classmethod
    def fit(cls, queries, embed, rng):
        node_rows = np.concatenate([q["features"][:, [INDEX[c] for c in NODE_COLUMNS]] for q in queries])
        pair_rows = np.concatenate([q["features"][:, [INDEX[c] for c in PAIR_COLUMNS]] for q in queries])
        sample = []
        for q in rng.choice(len(queries), min(400, len(queries)), replace=False):
            _, candidates, missing = embed(queries[q])
            keep = np.flatnonzero(missing[1:] == 0)
            if len(keep):
                sample.append(candidates[rng.choice(keep, min(30, len(keep)), replace=False)])
        sample = np.concatenate(sample) if sample else np.zeros((1, 768), np.float32)
        pca_mean = sample.mean(0)
        _, _, vt = np.linalg.svd(sample - pca_mean, full_matrices=False)
        scale = lambda m: np.where(m.std(0) < 1e-6, 1, m.std(0)).astype(np.float32)
        return cls(node_rows.mean(0), scale(node_rows), pair_rows.mean(0), scale(pair_rows), pca_mean, vt[:PCA_DIMENSION].T.astype(np.float32))

    def state(self):
        return {k: np.asarray(v) for k, v in self.__dict__.items()}

    def inputs(self, query, embed):
        features = query["features"]
        node = (features[:, [INDEX[c] for c in NODE_COLUMNS]] - self.node_mean) / self.node_scale
        seed_row = np.zeros((1, node.shape[1]), np.float32)
        seed_row[0, 0] = (np.log1p(query["seed_changes"]) - self.node_mean[0]) / self.node_scale[0]
        node = np.vstack([seed_row, node]).astype(np.float32)
        anchor, candidates, missing = embed(query)
        vectors = np.vstack([anchor[None], candidates])
        projected = ((vectors - self.pca_mean) @ self.pca) * (1 - missing[:, None])
        marker = np.zeros((len(node), 1), np.float32)
        marker[0] = 1
        x = np.hstack([marker, node, projected.astype(np.float32), missing[:, None]]).astype(np.float32)
        pairs = ((features[:, [INDEX[c] for c in PAIR_COLUMNS]] - self.pair_mean) / self.pair_scale).astype(np.float32)
        return torch.from_numpy(x), torch.from_numpy(pairs)


def listwise_loss(logits, labels):
    return -torch.log_softmax(logits, 0)[labels].mean()


def fit(queries, selection, embed, evaluate, seeds=(0, 1, 2), epochs=12, patience=3, fixed_epochs=None):
    """Train an ensemble. Early stopping on ``selection`` unless ``fixed_epochs``."""
    rng = np.random.default_rng(0)
    standardiser = Standardiser.fit(queries, embed, rng)
    cached = [(standardiser.inputs(q, embed), adjacency(q), torch.from_numpy(q["labels"])) for q in queries if q["labels"].any()]
    node_inputs = cached[0][0][0].shape[1]
    pair_inputs = cached[0][0][1].shape[1]
    models, traces = [], []
    for seed in seeds:
        torch.manual_seed(seed)
        order = np.random.default_rng(seed)
        model = Model(node_inputs, pair_inputs)
        optimizer = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
        best, best_state, stalled, trace = -1.0, None, 0, []
        for epoch in range(fixed_epochs or epochs):
            model.train()
            losses = []
            for i in order.permutation(len(cached)):
                (x, pairs), matrices, labels = cached[i]
                loss = listwise_loss(model(x, matrices, pairs), labels)
                optimizer.zero_grad()
                loss.backward()
                nn.utils.clip_grad_norm_(model.parameters(), 5.0)
                optimizer.step()
                losses.append(float(loss))
            entry = {"epoch": epoch + 1, "loss": float(np.mean(losses))}
            if fixed_epochs is None:
                model.eval()
                entry["selection_recall_at_5"] = evaluate(lambda q, m=model: predict_one(m, standardiser, q, embed), selection)
                if entry["selection_recall_at_5"] > best:
                    best, best_state, stalled = entry["selection_recall_at_5"], {k: v.clone() for k, v in model.state_dict().items()}, 0
                else:
                    stalled += 1
            trace.append(entry)
            print("gnn seed", seed, entry, flush=True)
            if fixed_epochs is None and stalled >= patience:
                break
        if best_state is not None:
            model.load_state_dict(best_state)
        models.append(model.eval())
        traces.append(trace)
    return {"models": models, "standardiser": standardiser, "traces": traces,
            "node_inputs": node_inputs, "pair_inputs": pair_inputs}


def predict_one(model, standardiser, query, embed):
    x, pairs = standardiser.inputs(query, embed)
    with torch.inference_mode():
        return model(x, adjacency(query), pairs).numpy()


def predict(trained, query, embed):
    return np.mean([predict_one(m, trained["standardiser"], query, embed) for m in trained["models"]], axis=0)


def explain_edges(trained, query, embed, candidate, top=6):
    """Gradient x weight saliency of co-change edges for one candidate's score.

    Returns the co-change edges whose weight most raises the candidate's
    score. Import edges are reported by an ablation of the whole relation.
    """
    standardiser = trained["standardiser"]
    x, pairs = standardiser.inputs(query, embed)
    weights = torch.as_tensor(query["cochange_weight"], dtype=torch.float32)
    saliency = torch.zeros_like(weights)
    relation_effect = {"imports": 0.0, "cochange": 0.0}
    for model in trained["models"]:
        w = weights.clone().requires_grad_(True)
        score = model(x, adjacency(query, w), pairs)[candidate]
        if w.numel():
            gradient, = torch.autograd.grad(score, w)
            saliency += gradient * weights
        with torch.inference_mode():
            base = float(model(x, adjacency(query), pairs)[candidate])
            matrices = adjacency(query)
            for name, removed in (("imports", {"imports", "imported_by"}), ("cochange", {"cochange"})):
                ablated = {k: v for k, v in matrices.items() if k not in removed}
                relation_effect[name] += (base - float(model(x, ablated, pairs)[candidate])) / len(trained["models"])
    saliency = (saliency / len(trained["models"])).numpy()
    order = np.argsort(-saliency)[:top]
    edges = [(int(query["cochange"][0][i]), int(query["cochange"][1][i]), float(saliency[i])) for i in order if saliency[i] > 0]
    return edges, relation_effect


def state(trained):
    return {
        "models": [m.state_dict() for m in trained["models"]],
        "standardiser": trained["standardiser"].state(),
        "node_inputs": trained["node_inputs"],
        "pair_inputs": trained["pair_inputs"],
        "traces": trained.get("traces", []),
    }


def restore(saved):
    models = []
    for weights in saved["models"]:
        model = Model(saved["node_inputs"], saved["pair_inputs"])
        model.load_state_dict(weights)
        models.append(model.eval())
    s = saved["standardiser"]
    return {"models": models, "standardiser": Standardiser(**s), "node_inputs": saved["node_inputs"], "pair_inputs": saved["pair_inputs"]}
