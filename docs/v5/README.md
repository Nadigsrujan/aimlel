# Neural Cartographer V5 — explainable change impact

V5 answers one question for any Python Git repository: **"I am changing these files. Which other files will I probably need to change too, how sure is the model, and why?"**

It is separately versioned. Nothing in V1–V4 was edited, retrained or re-selected. The protocol is preregistered in [`configs/experiments/v5.json`](../../configs/experiments/v5.json). Every AI/ML component is tested for its own contribution on projects never used in development (see [results and justification](results.md)).

## Results in brief

The test ran once, on 400 queries from 8 projects never used in development. Freeze `b701bc74` was recorded before any test project was cloned. Full tables are in [results.md](results.md).

| Component | Verdict | What the test showed |
|---|---|---|
| Learning to rank, stacked (J1, primary gate) | **justified** | Recall@5 0.581 vs 0.463 for the best heuristic (ROSE): +0.118 [+0.084, +0.152]. It wins in all 8 projects, and still holds when projects are resampled [+0.074, +0.165]. |
| V5 feature set (J2) | **justified** | +0.064 [+0.037, +0.093] over the V2 feature set with V2 settings. The V2-features replica itself reaches 0.497. |
| Platt calibration (J7) | **justified** | Brier 0.099 vs 0.270, ECE 0.026 vs 0.388. The chances shown in the app are calibrated. |
| TreeSHAP explanations (J9) | **justified** | Removing the channel SHAP ranks first drops a file by 0.52 log2 ranks more than removing the channel it ranks last [+0.47, +0.57]. |
| Optuna tuning (J3) | not demonstrated | +0.003 [−0.016, +0.023]. Defaults are as good. |
| Graph neural network (J4) | not demonstrated | Adds +0.015 [−0.001, +0.033] on top of the other channels. On its own it is the second-best system (0.571). It carries the history signal in another form rather than adding new signal. |
| Code semantics (J5) | not demonstrated overall | +0.013 [+0.001, +0.026] before Holm correction, p = 0.094 after. For **cold-start seeds** (63 queries, fewer than 3 past changes) the effect is +0.034 [+0.005, +0.072], where it matters most. This slice result was preregistered as secondary, not as a gate. |
| CoEmbed head (J6) | not demonstrated | +0.019 Recall@10 [−0.015, +0.054] over raw UniXcoder cosine. |
| Conformal inspection set (J8) | not demonstrated | At α = 0.2 the test miss rate was 0.236, just above the allowed 0.234. Calibration and test projects are not exchangeable. The app therefore shows the measured miss rate next to every set. At α = 0.1 and 0.5 the measured rates (0.105, 0.503) are within one point of target. At α = 0.3 and 0.4 they run 4–6 points over (0.364, 0.438). |

The frozen primary model is unchanged by these verdicts, as preregistered. The app labels the graph and code-semantics channels "unproven" in every explanation. Honest reading: the measurable gain comes from learning to rank over a richer, rename-aware evidence set, with calibrated outputs and faithful explanations. The deep-learning channels are competitive on their own, but their added value on top of that evidence was not shown on fresh projects. The one exception is code semantics for files with little history.

## What is new for users

| Feature | Where | What it does |
|---|---|---|
| **Explainable forecast** | App → *Explainable impact V5* → Forecast | Pick one or more changed files. You get ranked files with a calibrated co-edit chance, a conformal inspection set, and a full explanation for the top results. |
| **Change check ("forgot something?")** | App → Change check, or `scripts/v5_check.py` | Paste a unified diff, or point the CLI at a branch. Every changed Python file becomes a seed, and the model lists untouched files the change probably also needs. The CLI's `--fail-above` makes it usable in CI. |
| **Conformal inspection set** | Every forecast | "Inspect these files: on average at most α of the files you need are missing." You choose α = 10–50 %. The measured miss rate on fresh projects is shown next to it. |
| **Hidden coupling finder** | App → Hidden coupling | File pairs that keep changing together but have no import path within two steps. These point to implicit contracts or duplicated logic. |
| **Cold-start handling** | Every forecast | Seeds with fewer than 3 past changes are flagged. Code semantics (UniXcoder + CoEmbed) and structure then carry the forecast, where history-only methods are close to random. |
| **Any repository** | Catalog, *Connect repository*, or a local path in the CLI | V5 needs only a Git clone. History is indexed on first use and cached by HEAD. Embeddings are computed on demand and cached by file summary. With the encoder off, it still works using its trained missing-embedding path. |

## Explainable AI

Every explanation is model-faithful, or built only from measured evidence:

1. **TreeSHAP** (exact for tree ensembles) for every LambdaMART input, summed into five channels: *history, ownership, structure, code semantics, graph neural network*.
2. **Channel counterfactuals**: the file's rank when one channel is replaced by its "no evidence" reference values and the whole pool is re-scored. For example: "without history: rank 2 → 37".
3. **GNN evidence**: gradient × weight saliency over co-change edges. It shows which neighbouring files carried the signal, directly or *through a third file*. It also reports the effect of removing import or co-change messages.
4. **Plain-language summary**, generated only from measured counts, dates and import links. No language model writes it.
5. **Global explanation**: mean |SHAP| per feature and channel over evaluation queries, published in the Research view and in `artifacts/v5/report.json`.

## Model architecture

```
Git clone ──► rename-aware history index (git log -M, ancestors only)
          └─► parent snapshot (ls-tree + blob-cached AST: imports, definitions)
                 │
   ┌─────────────┼───────────────────────────┬─────────────────────────────┐
   ▼             ▼                           ▼                             ▼
history (13)   ownership (2)              structure (12)          code semantics (4)
co-change, confidence, lift,  author overlap   import distance,         UniXcoder file-summary
decay, commit-size discount   author count     test/source pair, size   embedding + CoEmbed head
   │             │                           │                             │
   └──── node + pair features ───────────────┴──────────┐                  │
                                                        ▼                  │
                       Graph neural network: seed-labelled relational      │
                       message passing over imports + decayed co-change    │
                       graph (all files), LayerNorm/residual, listwise     │
                       loss, 3-seed ensemble ──► gnn score (graph, 2)      │
                                                        │                  │
                          ┌─────────────────────────────┴──────────────────┘
                          ▼
          Stacked LambdaMART (XGBoost rank:ndcg, Optuna-tuned; GNN/CoEmbed inputs out-of-fold)
                          ▼
          Platt calibration ──► conformal risk control ──► inspection set
                          ▼
          TreeSHAP · counterfactuals · GNN saliency · narrative
```

### Fixes relative to the V1–V4 review

| Review finding | V5 change |
|---|---|
| Data starvation (700 / 24 / 60 training queries) | 4,171 development queries from 17 repositories (3,721 training, 450 validation). A blob-cached incremental snapshot parser makes this affordable. |
| Co-change graph was a star around the seed | Full past co-change graph over all files: weighted, 90-day decay, commit-size discount, top-16 neighbours per file. |
| Nearly empty GNN node features | Per-file history, structure and a 32-d PCA code embedding, plus a seed indicator (labelling trick). |
| Fixed negatives every epoch | The GNN trains listwise over the full candidate pool. LambdaMART keeps every evidence-bearing negative. |
| Untuned LambdaMART, 7 features | 33 features in 5 channels, with Optuna TPE tuning on selection queries only. |
| Renames broke history | Lineage IDs follow `git log -M`. A moved file keeps its past. |
| CodeBERT dropped for cost | UniXcoder over compact file summaries, cached by summary text. A body-only edit reuses the vector. |
| Underpowered V3/V4 tests (40 queries) | 400 preregistered test queries from 8 fresh projects. |

## Reproduce

```powershell
$env:NEURAL_CARTOGRAPHER_HOME = (Get-Location).Path
.venv\Scripts\python.exe scripts\v5.py prepare-dev --workers 10
.venv\Scripts\python.exe scripts\v5.py embed
.venv\Scripts\python.exe scripts\v5.py train
.venv\Scripts\python.exe scripts\v5.py freeze
.venv\Scripts\python.exe scripts\v5.py prepare-test --workers 10
.venv\Scripts\python.exe scripts\v5.py evaluate
.venv\Scripts\python.exe scripts\v5.py report
```

`freeze` refuses to run if any test repository is already cloned. `prepare-test` and `evaluate` refuse to run unless every frozen input still matches its hash. `evaluate` refuses to overwrite an existing report. Records, embeddings and parse caches live under `data/interim/v5/` (ignored by Git). Models and reports live under `artifacts/models/v5/` and `artifacts/v5/`.

Check a branch of any local repository:

```powershell
.venv\Scripts\python.exe scripts\v5_check.py --repo C:\code\myproject --base origin/main --markdown impact.md
```

## Limits

- Labels are historical co-edits: they stand in for "needed to change" and include tangled commits.
- Static import resolution is conservative. Dynamic imports and calls are not resolved.
- The inspection-set guarantee is on average over exchangeable queries. It is not a per-change promise, and it is capped at 50 files per seed.
- The code encoder reads compact summaries (path, docstring line, imports, definition names), not full bodies.
- Forecasts are file-level, for Python files.
