"""Experimental change-conditioned temporal graph network (temporal-gnn-v4-exp).

Per query the graph holds the seed file and the V3 candidate files. Edges are
resolved static imports and time-decayed co-change from strictly earlier
commits. Node features are the V3 change-conditioned vectors; the seed node
carries only the change-event features. Training is listwise on development
queries with fixed settings from the preregistered protocol.
"""

from time import perf_counter

import numpy as np
import torch
from torch import nn

NAME = "temporal-gnn-v4-exp"
HIDDEN = 32
EPOCHS = 150
SEEDS = (0, 1, 2, 3, 4)


def tensors(case, mean, scale, mask, cochange=True):
    """Node matrix (seed first) and a row-normalised weighted adjacency."""
    rows = np.asarray(case["file_features"], dtype=np.float32)
    seed = np.zeros(rows.shape[1], dtype=np.float32)
    seed[list(mask)] = rows[:, list(mask)].mean(axis=0) if len(rows) else 0
    x = (np.vstack([seed, rows]) - mean) / scale
    paths = [case["seed"]] + case["paths"]
    position = {path: i for i, path in enumerate(paths)}
    weights = np.zeros((len(paths), len(paths)), dtype=np.float32)
    for a, b in case["imports"]:
        if a in position and b in position:
            weights[position[a], position[b]] += 1
            weights[position[b], position[a]] += 1
    if cochange:
        for a, b, w in case["cochange"]:
            if a in position and b in position:
                weights[position[a], position[b]] += w
                weights[position[b], position[a]] += w
    total = weights.sum(axis=1, keepdims=True)
    adjacency = weights / np.where(total == 0, 1, total)
    return torch.from_numpy(x), torch.from_numpy(adjacency)


class Model(nn.Module):
    def __init__(self, features):
        super().__init__()
        self.first = nn.Linear(2 * features, HIDDEN)
        self.second = nn.Linear(2 * HIDDEN, HIDDEN)
        self.score = nn.Sequential(nn.Linear(3 * HIDDEN, HIDDEN), nn.ReLU(), nn.Linear(HIDDEN, 1))

    def forward(self, x, adjacency):
        h = torch.relu(self.first(torch.cat([x, adjacency @ x], dim=1)))
        h = torch.relu(self.second(torch.cat([h, adjacency @ h], dim=1)))
        seed, candidates = h[:1].expand(len(h) - 1, -1), h[1:]
        return self.score(torch.cat([candidates, seed, candidates * seed], dim=1)).squeeze(1)


def standardiser(cases, mask):
    stacked = []
    for case in cases:
        rows = np.asarray(case["file_features"], dtype=np.float32)
        seed = np.zeros(rows.shape[1], dtype=np.float32)
        seed[list(mask)] = rows[:, list(mask)].mean(axis=0)
        stacked.append(np.vstack([seed, rows]))
    matrix = np.vstack(stacked)
    scale = matrix.std(axis=0)
    return matrix.mean(axis=0), np.where(scale == 0, 1, scale).astype(np.float32)


def train(cases, mask, cochange=True):
    started = perf_counter()
    mean, scale = standardiser(cases, mask)
    data = []
    for case in cases:
        labels = [path in set(case["positives"]) for path in case["paths"]]
        if any(labels):
            x, a = tensors(case, mean, scale, mask, cochange)
            data.append((x, a, torch.tensor(labels)))
    models = []
    for seed in SEEDS:
        torch.manual_seed(seed)
        generator = np.random.default_rng(seed)
        model = Model(data[0][0].shape[1])
        optimiser = torch.optim.Adam(model.parameters(), lr=0.01, weight_decay=1e-4)
        for _ in range(EPOCHS):
            for i in generator.permutation(len(data)):
                x, a, labels = data[i]
                logits = model(x, a)
                loss = -torch.log_softmax(logits, dim=0)[labels].mean()
                optimiser.zero_grad()
                loss.backward()
                optimiser.step()
        models.append(model.eval())
    return {"models": models, "mean": mean, "scale": scale, "mask": mask,
            "cochange": cochange, "training_queries": len(data),
            "training_seconds": perf_counter() - started}


def predict(trained, case):
    x, a = tensors(case, trained["mean"], trained["scale"], trained["mask"], trained["cochange"])
    with torch.no_grad():
        return np.mean([model(x, a).numpy() for model in trained["models"]], axis=0)
