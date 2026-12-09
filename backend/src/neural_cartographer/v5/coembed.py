"""CoEmbed: a contrastive co-change head over frozen code embeddings.

A small residual MLP maps UniXcoder vectors into a space where files that
changed together are close. It is trained with a multi-positive InfoNCE loss:
for each training query the seed is the anchor, its co-changed files are the
positives and the other files of the same snapshot are in-repository hard
negatives. Because it reads only code content, it can score files that have
no history at all (cold start), which history features cannot.
"""

import numpy as np
import torch
from torch import nn

HIDDEN = 256
OUTPUT = 128
NEGATIVES = 255


class Head(nn.Module):
    def __init__(self, dimension=768):
        super().__init__()
        self.skip = nn.Linear(dimension, OUTPUT, bias=False)
        self.mlp = nn.Sequential(nn.Linear(dimension, HIDDEN), nn.GELU(), nn.Dropout(0.1), nn.Linear(HIDDEN, OUTPUT))
        self.log_temperature = nn.Parameter(torch.tensor(np.log(1 / 0.07), dtype=torch.float32))

    def forward(self, x):
        return nn.functional.normalize(self.skip(x) + self.mlp(x), dim=-1)


def _batch(query, rng):
    labels = query["labels"]
    positives = np.flatnonzero(labels)
    negatives = np.flatnonzero(~labels)
    if len(negatives) > NEGATIVES:
        negatives = rng.choice(negatives, NEGATIVES, replace=False)
    chosen = np.concatenate([positives, negatives])
    return chosen, len(positives)


def train(queries, embed, epochs=6, seed=0, lr=1e-3):
    """``embed(query)`` returns (seed vector, candidate matrix, missing mask)."""
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    head = Head()
    optimizer = torch.optim.AdamW(head.parameters(), lr=lr, weight_decay=1e-4)
    usable = [q for q in queries if q["labels"].any() and q.get("has_embeddings", True)]
    history = []
    for epoch in range(epochs):
        head.train()
        losses = []
        for i in rng.permutation(len(usable)):
            query = usable[i]
            anchor, candidates, missing = embed(query)
            if missing[0]:
                continue
            chosen, count = _batch(query, rng)
            chosen = chosen[missing[1:][chosen] == 0]
            positive_mask = torch.from_numpy(query["labels"][chosen])
            if not positive_mask.any() or positive_mask.all():
                continue
            a = head(torch.from_numpy(anchor[None]))
            c = head(torch.from_numpy(candidates[chosen]))
            logits = (c @ a.T).squeeze(1) * head.log_temperature.exp().clamp(max=100)
            loss = -torch.log_softmax(logits, 0)[positive_mask].mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            losses.append(float(loss))
        history.append({"epoch": epoch + 1, "loss": float(np.mean(losses)) if losses else None})
    head.eval()
    return head, history


def scores(head, anchor, candidates):
    with torch.inference_mode():
        a = head(torch.from_numpy(anchor[None]))
        c = head(torch.from_numpy(candidates))
        return (c @ a.T).squeeze(1).numpy()
