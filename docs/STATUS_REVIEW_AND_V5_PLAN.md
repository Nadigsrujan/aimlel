# Neural Cartographer — status review, research comparison and improvement plan

Reviewed 9 December 2026 at commit `dc75a72` (branch `claude/project-status-research-f43a44`).
Scope: the whole repository, the V1–V4 studies, a fresh test run, and literature up to late 2026.

---

## 1. Verdict in one paragraph

The project is a **working, unusually rigorous research prototype** for *file-level change-impact prediction*: given a file a developer is about to change, rank the other files they will probably also need to change. Engineering and research discipline are strong. The study design is leakage-controlled, preregistered and frozen by checksum, uses fresh test projects and paired statistics, and reports negative results honestly. The weak point is the **AI/ML core**. The one positive, significant result is LambdaMART on **7 hand-built features**. The deep-learning parts are a GraphSAGE that lost to LambdaMART, CodeBERT that was dropped, and a V4 temporal GNN trained on 60 queries. All of them were **data-starved and under-engineered**, so they were never given a fair chance. Of 89,482 prepared development queries, the main study trained on 700. V3 trained on 24 and V4 on 60. The next phase (V5) should make the learned models compete properly and keep the same discipline.

---

## 2. What the project does (inventory)

| Layer | What exists | Where |
|---|---|---|
| Ingestion | Full Git history of 22 pinned Python repos, AST + Tree-sitter fallback, parent-snapshot graphs, ancestor-only history, checksums, resumable caches | `backend/src/neural_cartographer/ingest/`, `data/manifests/` |
| Code graph | File / class / function / test nodes; contains, imports, same-file calls, inheritance, tests, co-change edges; revision-aware IDs; Neo4j export | `graph/`, `scripts/export_graph.py` |
| Features | Directory proximity, import hops, co-change Jaccard, change counts, recency, CodeBERT cosine (optional); V3 adds 17 change-conditioned / temporal / symbol features | `features/history.py`, `scripts/v3/conditioned.py` |
| Models | Heuristics (co-change, ROSE, imports, path, popularity), XGBoost classifier, **LambdaMART** (V2 primary), relation-aware GraphSAGE (full / history-only / hybrid RRF), V3 change-aware LambdaMART (files + symbols), V4 temporal GNN, Platt / isotonic calibrators, TF-IDF+SVD symbol encoder, BM25 intent localization | `learning/`, `scripts/v3/`, `scripts/v4/` |
| Explainability | TreeSHAP per candidate, GraphSAGE tensor traces + PCA, evidence citations (local, or Groq/Gemini selecting existing citations only), feature interventions | `evidence/`, `scripts/v3/neural.py` |
| Change Intelligence (V3) | Intent → BM25 localization, structured hypothetical edits, unified-patch AST diff, patched graph diff, static propagation, symbol ranking | `scripts/v3/changes.py`, `graphdiff.py`, `relations.py` |
| Runtime verification | Opt-in Docker sandbox (no network, read-only, non-root), baseline vs patched pytest + coverage, failure classes, retries/flakiness, APFD/APFDc orderings, budget planner | `scripts/v3/runtime.py`, `selection.py` |
| Research | V1 pilot (null), **V2 preregistered main study (positive)**, V3 holdout (not adopted), V4 E1–E3 (calibration adopted; encoder and GNN not) | `docs/paper/draft.md`, `artifacts/reports`, `artifacts/v3`, `artifacts/v4` |
| App | FastAPI + SQLite job system, React 18 + three.js "Code Metropolis", Impact Lab, Research Bench, exports (JSON/MD/HTML/CSV), feedback API | `backend/src/.../api`, `scripts/api.py`, `frontend/` |
| Ops | Windows launcher, Docker/Compose, GitHub Actions CI (py 3.10 unit tests + frontend tests/build/audit) | `START_NEURAL_CARTOGRAPHER.cmd`, `.github/workflows/checks.yml` |

### Headline results on record

| Study | Test set | Result |
|---|---|---|
| V1 pilot | 60 queries, 3 projects | Fusion GNN −0.061 Recall@5 vs co-change (CI includes 0). Gate not met. |
| **V2 main** | **500 queries, 5 fresh projects** | **LambdaMART 0.549 vs ROSE 0.491 macro Recall@5, +0.058 [+0.022, +0.097], p=0.0001. Gate met.** GNN 0.520 (beat Jaccard, not ROSE). Gain vanishes for commits with 4+ files. |
| V3 holdout | 40 queries, 4 projects | Change-aware LTR 50.1% vs frozen V2 58.3% (CI includes 0). Symbol LTR 21.9% vs static 11.0% (30 queries). |
| V4 E1 | 40 queries | Platt calibration Brier 0.223 → 0.0945 (adopted) |
| V4 E2 | 33 queries | LSA vs BM25 +7.7 pts R@10, CI [−1.3, +18.0] (not adopted) |
| V4 E3 | 40 queries | Temporal GNN −3.0 pts R@5 vs V3 LTR (not adopted) |

---

## 3. Validation run today

| Check | Result |
|---|---|
| Backend unit tests (`python -m unittest discover -s backend/tests/unit`, main `.venv`, Python 3.12) | **145 tests, OK, 8 skipped** (Docker / data-dependent), 18 s |
| Frontend tests (`node --test` on graph/view, graph/snapshot, v3/plan, v3/diff; Node 24.15) | **15 / 15 pass** |
| Git state | Clean; 16 commits; CI previously green on GitHub |
| Not re-run today | Full ingestion, retraining, frozen-study replays, Docker runner, browser UI. These need hours or Docker. The records say they reproduced earlier. |

**Status: the codebase is healthy and consistent with its documentation.** The issues below concern ML design, statistical power and maintainability. Nothing is broken.

---

## 4. How it compares to current research

| Research direction (2024–2026) | Representative work | Where this project stands |
|---|---|---|
| History mining for co-change (ROSE, TARMAQ, IMPER) | Zimmermann 2004; Rolfsnes 2016; Zhou ESEM 2024 | ✅ ROSE implemented and beaten with significance. ❌ No multi-seed (TARMAQ) queries. |
| Learning-to-rank over history + structure | Jia et al. 2024 (LTR for co-changed methods) | ✅ The V2 result agrees with it. LambdaMART is the best system. |
| GNNs over co-change / temporal graphs | CoChangeFinder (Hong 2024), Germanos IST 2024, Kumar COMPSAC 2024 | ⚠️ Implemented, but the GNN's co-change channel is a **star around the seed** (see §5, issue A2). The graph signal that these papers exploit is missing. |
| Temporal graph learning: heuristics are strong baselines | TGB (Huang 2023), "What do temporal graph learning models learn?" (2025), T-GRAB | ✅ Consistent finding: ROSE/EdgeBank-like heuristics are hard to beat. The project treats them correctly as baselines. |
| Repo-graph + LLM localization | LocAgent (ACL 2025), CoSIL (ASE 2025), RepoGraph (ICLR 2025) | ⚠️ The project has the heterogeneous repo graph LocAgent uses, but no LLM in the ranking loop. LLMs only pick citations. |
| Retrieve → rerank for code | SweRank / SweRank+ (2025), CoRNStack / CodeRankLLM, CodeRAG distillation (2025) | ❌ No neural reranking stage. Intent localization is BM25 or LSA. |
| Modern code embeddings | CodeRankEmbed 137M, jina-code-embeddings-0.5b, Nomic Embed Code 7B, CodeXEmbed (CoIR leaders) | ❌ Uses **CodeBERT (2020)**, a masked-LM never trained for retrieval. It was dropped for cost. A 137M contrastive model with blob caching would be cheaper and much better. |
| Change → effect prediction | Neural Change Prediction (Plein, Zeller et al., 2026) | ✅ Same research question. Its runtime-effect angle matches the V3 Docker runner. |
| Temporal repository benchmarks | SWE-Time (2026) | ✅ The parent-snapshot, ancestor-only protocol matches this "no future evidence" philosophy. |
| Label noise from tangled commits | Herzig 2013; LLM tangled-change detection (2025); ColaUntangle (2025) | ⚠️ Named as a threat, not mitigated. Up to 50-file commits are kept as positives. |
| Conformal / calibrated ranking | Transductive conformal full ranking (NeurIPS 2025), DCR (2026) | ⚠️ Platt calibration adopted. No coverage-guaranteed inspection sets. |
| Predictive test selection | Google RTS at scale, T-TS (2025), commit-aware TCP (2026) | ✅ Sandbox, APFD/APFDc and budget planner exist. The failure model is correctly withheld until 200+ real observations exist. |
| Reproducibility / leakage | Kapoor & Narayanan 2023 | ✅ Stronger than most published SE-ML work. |

**Positioning:** the project's real contribution is the evaluation protocol plus the finding that *LTR over history features beats rule mining, while message passing adds nothing on top*. That finding is publishable, but it is fragile, because the GNN was handicapped (§5). A fair re-test is the most valuable next experiment.

---

## 5. Problems found, ranked

Severity: 🔴 limits the scientific conclusion · 🟠 robustness / quality · 🟡 maintainability.

### A. ML design

| # | Sev | Problem | Evidence | Fix (V5, never edit frozen code) |
|---|---|---|---|---|
| A1 | 🔴 | **Data starvation.** 89,482 development queries are prepared, but V2 trained on 700, V3 on 24 and V4 on 60. The V4 GNN ran 150 epochs on 60 queries, a recipe for overfitting. Negative results for learned models are confounded with sample size. | `protocol-v2.json` `train_per_repository: 100`; `docs/v3/model-card.md`; `scripts/v4/gnn.py:18` | Train on 10k–30k queries. Make preparation cheap with incremental snapshot diffs (reuse the parent graph and re-parse only changed blobs), and add a learning curve (0.5k / 2k / 8k / 30k) as a preregistered secondary result. |
| A2 | 🔴 | **The GNN's co-change graph is a star.** Co-change edges are only added between the seed and each candidate, so message passing cannot see candidate–candidate coupling. That coupling is the signal co-change GNNs exploit. The `cochange` relation then duplicates a pair feature. | `learning/heterogeneous.py:129` | Build the full past co-change graph (all file pairs, weighted, time-decayed, normalised by commit size) from ancestor events, and add it as weighted edges. |
| A3 | 🔴 | **Node features are nearly empty.** Each node has 8 dims: kind one-hot, path depth, log span, `__init__`, test flag. There is no per-node history (change frequency, churn, age, authors) and no code content (CodeBERT was dropped). The GNN can only re-learn the pair features. | `heterogeneous.py:47-59` | Add per-node history features and a modern code embedding (B1). |
| A4 | 🟠 | **Negatives are fixed across epochs.** `sample_indices` seeds its RNG with `seed + commit` and is called with the same seed every epoch. Each query always shows the same 64 random negatives, which reduces the effective data. XGBoost trains on the same subsample. | `learning/train.py:130-139` | Seed with `(seed, epoch, commit)`, and train LambdaMART on full candidate pools. XGBoost handles the size, and that removes the train/test pool-distribution mismatch. |
| A5 | 🟠 | **LambdaMART was never tuned.** It used 100 trees, depth 3 and lr 0.05, fixed. The winning model probably has headroom. | `research_v2.py:639` | Run an Optuna search on validation-selection queries only, and try XGBoost 3.x `lambdarank_pair_method="topk"` and LightGBM `lambdarank`. |
| A6 | 🟠 | **Only 7 pair features.** Several standard, cheap signals are missing: rule confidence normalised per seed, reverse confidence, lift, co-change weighted by 1/commit-size (a tangling discount), time-decayed co-change (exists only in V3), author overlap, test↔source name match (`test_x.py`↔`x.py`), TF-IDF/embedding similarity, file size and churn, and same-package flag. | `features/history.py:72-81` | Build a V5 feature set and ablate it by group. |
| A7 | 🟠 | **Renames break history.** Ingestion uses `--no-renames`, so a renamed file loses all co-change history and is never a positive. | `ingest/pipeline.py:119` | Follow renames (`-M`) to keep path-lineage IDs for history, and count rename positives separately. |
| A8 | 🟠 | **GNN training recipe is weak.** Batch size 1, no weight decay, no normalisation or residuals, 20 epochs, only 32/64 hidden tested, one seed. | `research_v2.py` `fit_ranker` | Use mini-batches of queries, LayerNorm + residual, weight decay, 3–5 training seeds with mean ± sd reported, a listwise softmax loss (as in V4) or LambdaLoss, and PyTorch Geometric `HeteroConv`/`HGTConv`. |
| A9 | 🟠 | **Label noise.** Commits with up to 50 files and tangled commits count as positives. The gain disappears at 4+ files, which is exactly where noise is highest. | `history.py:38`, paper Table 6 | Use a noise-robust loss (down-weight positives by 1/|commit|), report results on ≤10-file commits, and run an LLM tangle filter on the test labels as a sensitivity analysis. |

### B. Deep-learning integration (the "AIML" question)

| # | Sev | Problem | Fix |
|---|---|---|---|
| B1 | 🔴 | The production path in the app is **XGBoost + BM25 + LSA**. Deep learning appears only as a frozen V1 GNN trace viewer. For an AIML project, no neural model contributes to a served prediction that wins. | V5 hybrid: **GNN embeddings as LambdaMART features** (stacking), a contrastively fine-tuned code embedder, and an optional neural reranker. The aim is a DL component that measurably helps, with an ablation showing it. |
| B2 | 🟠 | CodeBERT is a 2020 masked-LM. Its embeddings are poor for similarity and costly (85–96% of preparation time). | Switch to CodeRankEmbed (137M) or jina-code-embeddings-0.5b through `sentence-transformers` + ONNX/int8. Cache by Git blob SHA (already designed). Batch on GPU if available. Expect over 10× lower cost per file. |
| B3 | 🟠 | There is no cold-start story. Without history, V1 systems are close to random, yet new files and repos are where users need help. | Contrastive co-change fine-tuning (§6, idea 1). |

### C. Statistics and protocol

| # | Sev | Problem | Fix |
|---|---|---|---|
| C1 | 🔴 | **V3 and V4 were underpowered.** The project's own power analysis says ~281 paired queries detect a 0.05 difference. V3 and V4 used 40 test queries (CI widths ±10–20 pts), so "not adopted" mostly means "could not tell". | V5 test: ≥ 400 queries across ≥ 8 fresh projects, power analysis in the protocol, and the project-resampled interval as primary. |
| C2 | 🟠 | Repeated studies reuse the same development projects for selection (V1→V4), which creates garden-of-forking-paths risk on validation. | Keep this explicit. Report validation as optimistic and rely only on fresh tests (already done). Add a nested split for early stopping vs model selection. |
| C3 | 🟠 | No global time cutoff; all test snapshots have ≤ 449 files, so large repos are untested. | Stratify V5 test sampling by repo size, and include ≥ 2 projects with > 2,000 files. |
| C4 | 🟡 | Only single-seed queries. Real edits touch several files. | Add a multi-seed (TARMAQ-style) secondary task: given k changed files, predict the rest. |

### D. Engineering and repository hygiene

| # | Sev | Problem | Fix |
|---|---|---|---|
| D1 | 🟡 | Two code homes: the package `backend/src/neural_cartographer` and ~90 loose `scripts/` files. V3/V4 logic lives in `scripts/`, and checksum freezes block refactoring. | Create `neural_cartographer/v5/` inside the package. Keep frozen paths untouched, and move frozen versions behind a `legacy/` import shim only after the replay checks pass. |
| D2 | 🟡 | ~28 MB of binaries in Git (13.5 MB handoff zip, 8 MB model zip, docx/pptx/pdf) and 6 tracked `.DS_Store` files. | Move releases to GitHub Releases or Git LFS, untrack `.DS_Store`, and keep reports as artifacts. |
| D3 | 🟡 | The README says the learned system "uses typed GraphSAGE, CodeBERT file vectors". V2 dropped CodeBERT and the best model is LambdaMART. Docs are spread over 3 root `.md` files, 7 `.docx` files and ~25 docs pages. | Rewrite the README around the current truth. One `docs/index.md`, with the root planning files archived. |
| D4 | 🟡 | Dependencies are behind: torch 2.8, XGBoost 2.1.4, transformers 4.46, Vite 6. CI runs Python 3.10 only, while the lock targets 3.12. | V5 gets its own lock: Python 3.12/3.13, current torch, XGBoost 3.x, PyG, sentence-transformers. CI matrix 3.10 + 3.12. Frozen studies keep their old lock for replay. |
| D5 | 🟡 | No experiment tracking. Results live in hand-written JSON. | MLflow (local file store) or Weights & Biases for every V5 run, with the freeze hash as a tag. |
| D6 | 🟡 | The Vite 3D chunk exceeds the size warning. | Lazy-load the city with `React.lazy`, and split three/drei. |

---

## 6. Creative ideas

1. **Co-change contrastive code embeddings ("CoEmbed").** Fine-tune a small code embedder (CodeRankEmbed 137M, LoRA) with an InfoNCE loss. Pairs of files that changed together in *training repos* are positives; in-batch files are negatives. The model learns "what tends to change together" from code content alone, so it works **on brand-new repos and files with no history**. This is a clear deep-learning contribution, and it directly addresses V1's "without history ≈ random" finding. Evaluate on a cold-start slice (files with < 3 past changes).
2. **GNN as feature extractor for LambdaMART (stacking).** Train the full-graph GNN (A2 + A3 fixed) with a link-prediction objective. Feed `cos(seed, cand)`, the GNN score and a few embedding PCs into LambdaMART. This keeps the winner and tests whether graph learning adds signal on top, which is exactly the paper's question, answered properly.
3. **Forgotten-file labels, a cleaner target than co-change.** Mine *follow-up* commits: same author, within 48 hours, touching a file related to the previous commit, with messages like "forgot", "missed", "also update", "fix import". These are real "you should have changed this too" events. Report them as a high-precision secondary test set.
4. **Coverage-guaranteed inspection sets (conformal ranking).** Instead of "top 5", output: "inspect these k files; with 90% probability every needed file is among them". Use split-conformal calibration on held-out queries (Fermanian & Humbert 2025; DCR 2026). This turns an uncalibrated ranking into a decision rule with a guarantee, and the UI already shows a calibrated chance.
5. **Distilled LLM reranker for intent queries.** For natural-language intents, retrieve the top 30 with LambdaMART + embeddings, then rerank with an LLM (Claude via API, or a local Qwen3) listwise. Distil it into a Qwen3-0.6B / cross-encoder student (as CodeRAG and SweRank do) so it runs locally. Preregister it against BM25 and LSA using the V4 E2 protocol with a larger sample.
6. **"Forgot something?" PR bot.** A GitHub Action that runs the frozen model on a PR's changed files and comments with top suggestions, calibrated chances and TreeSHAP reasons. Feedback reactions (👍/👎) go into the existing feedback API, which builds a real-world evaluation set and makes the project tangible to evaluators.
7. **Bandit-style online adaptation per repository.** Use the feedback API as a contextual bandit (Thompson sampling over the calibrated score + repo-specific bias). Keep it strictly separated from frozen labels, and report it as a simulation on held-out history first.
8. **Multi-seed and "what else in this PR" mode.** Given an in-progress branch with k files changed, predict the remainder. This is closer to real use and to TARMAQ.
9. **Browser-side inference.** Export LambdaMART to ONNX and run it with ONNX Runtime Web, so the static demo works offline with no Python server.
10. **Temporal replay animation.** The UI already has Code Metropolis. Animate the co-change graph's evolution over commits, with edges strengthening and decaying, and overlay where the model was right or wrong historically. It is a strong demo for evaluators.

---

## 7. V5 action plan

The rules stay the same as V2–V4: new version folder, preregistered protocol, freeze before test cloning, frozen V1–V4 never edited, negative results kept.

### Phase 0: housekeeping (1–2 days)
- [ ] Untrack `.DS_Store`, move release zips and the handoff zip to Releases/LFS (D2).
- [ ] Rewrite README "what is true now" and add `docs/index.md` (D3).
- [ ] V5 environment: `requirements-v5.txt` / `pyproject` extra `v5` with torch ≥ 2.9, `torch_geometric`, `xgboost>=3`, `lightgbm`, `sentence-transformers`, `optuna`, `mlflow`, `onnxruntime` (D4). CI matrix 3.10 + 3.12.
- [ ] Create package `neural_cartographer/v5/` (D1).

### Phase 1: data at scale (3–5 days)
- [ ] Incremental parent-snapshot builder (re-parse only changed blobs, reuse the rest), aiming at ≥ 20k training queries (A1).
- [ ] Rename-aware history with path lineage (A7).
- [ ] Global past co-change graph per snapshot: weighted, 90-day decay, 1/|commit| discount (A2).
- [ ] Per-node history features and the V5 pair-feature set (A3, A6).
- [ ] Forgotten-file follow-up label miner (idea 3) and an optional tangle-score per commit (A9).
- [ ] Choose ≥ 8 fresh test projects now (never cloned before, stratified by size, ≥ 2 large), and write them into the protocol before any cloning (C1, C3).

### Phase 2: models (1–2 weeks)
| Arm | Description | Tech |
|---|---|---|
| B0 | Frozen V2 LambdaMART (reference) | XGBoost 2.1.4 release |
| B1 | ROSE / co-change (baselines) | existing |
| M1 | Tuned LambdaMART on V5 features | XGBoost 3 / LightGBM, Optuna on validation |
| M2 | Heterogeneous GNN on the full co-change + static graph | PyG `HeteroConv` / `HGTConv`, LayerNorm, residuals, listwise loss, 5 seeds |
| M3 | CoEmbed: contrastive co-change code embedder | sentence-transformers + LoRA (PEFT) on CodeRankEmbed, ONNX int8 for serving |
| M4 (primary candidate) | Stacked: M1 features + M2 score/embeddings + M3 cosine | LambdaMART |
| M5 (secondary, intent task) | Retrieve + listwise LLM rerank, distilled student | Claude API teacher → Qwen3-0.6B / cross-encoder student |
| Cal | Conformal inspection sets on top of the primary | split conformal over calibration queries |

All selection uses validation queries only. Report a learning curve for M1, M2 and M4.

### Phase 3: preregistration, freeze, single evaluation (3–4 days)
- [ ] `configs/experiments/v5.json`: primary = M4 vs strongest validation-selected baseline (expected: B0). Gate: macro Recall@5 difference > 0 with project-resampled 95% CI excluding 0. Secondary: M2 vs M1 (does graph learning add?), M3 cold-start slice, ≤10-file slice, forgotten-file set, multi-seed task, conformal coverage and set size.
- [ ] Power analysis written into the protocol (≥ 400 test queries).
- [ ] Freeze with a hash of code, data and models; then clone the test repos; evaluate once.

### Phase 4: integrate into the app (1 week)
- [ ] Serve the V5 primary in Impact Explorer beside V2, with TreeSHAP over stacked features (including "graph" and "embedding" groups, so the DL contribution is visible).
- [ ] Conformal "inspect these k files (90% coverage)" badge.
- [ ] GNN attention/neighbor view for the V5 GNN (extend `NeuralTrace`).
- [ ] Optional PR bot (idea 6) and ONNX browser inference (idea 9).
- [ ] Model card V5 and paper update (adds the fair GNN test, CoEmbed, conformal sets).

### Phase 5: stretch
- Multi-language (JS/TS via Tree-sitter) to test generalisation beyond Python.
- Test-failure predictor, once ≥ 200 real baseline-vs-patched observations exist (V4 E4 condition).
- Temporal GNN (TGN / DyGFormer via DyGLib or PyG temporal) compared with EdgeBank-style co-change baselines, following TGB practice.

### Success criteria
1. At least one deep-learning component (M2 or M3) gives a statistically supported gain **inside** the stacked model, shown by ablation; or a well-powered negative result is published honestly.
2. V5 test ≥ 400 queries, ≥ 8 fresh projects, project-resampled CI reported.
3. The app serves the V5 model with explanations and coverage-guaranteed sets.
4. CI green on 3.10 + 3.12; frozen V1–V4 replays still verify.

---

## 8. Sources consulted

- Plein, Zidane, Samhi, Zeller. *Neural Change Prediction* (2026) — https://arxiv.org/abs/2606.03378
- Chen et al. *LocAgent: Graph-Guided LLM Agents for Code Localization* (ACL 2025) — https://arxiv.org/abs/2503.09089
- Jiang et al. *CoSIL: Issue Localization via LLM-Driven Code Graph Searching* (2025) — https://arxiv.org/abs/2503.22424
- *SweRank* (2025) — https://arxiv.org/abs/2505.07849 · *SweRank+* (2025) — https://arxiv.org/abs/2512.20482
- *CoRNStack / CodeRankEmbed / CodeRankLLM* — https://arxiv.org/abs/2412.01007 · https://huggingface.co/nomic-ai/CodeRankEmbed
- *CodeRAG* (reranker distillation, 2025) — https://arxiv.org/abs/2509.16112
- *CodeXEmbed* — https://arxiv.org/abs/2411.12644 · *CoIR benchmark* — https://arxiv.org/abs/2407.02883 · jina-code-embeddings-0.5b — https://jina.ai/en-US/models/jina-code-embeddings-0.5b/ · Nomic Embed Code — https://huggingface.co/nomic-ai/nomic-embed-code
- *Temporal Graph Benchmark* — https://arxiv.org/abs/2307.01026 · *DyGLib/DyGFormer* — https://arxiv.org/abs/2303.13047 · *What Do Temporal Graph Learning Models Learn?* (2025) — https://arxiv.org/abs/2510.09416
- Kumar et al. *Prevalence and Prediction of Unseen Co-Changes* (COMPSAC 2024) — https://www.computer.org/csdl/proceedings-article/compsac/2024/769600b157/1ZIUDWnNtSg
- *Co-Change Graph Entropy* (2025) — https://arxiv.org/abs/2504.18511
- *SWE-Time* (2026) — https://arxiv.org/abs/2611.12083
- *LLM-Based Detection of Tangled Code Changes* (2025) — https://arxiv.org/abs/2505.08263 · *ColaUntangle* (2025) — https://arxiv.org/abs/2507.16395
- Fermanian & Humbert, *Transductive Conformal Inference for Full Ranking* (NeurIPS 2025) — https://arxiv.org/abs/2501.11384 · *DCR* (2026) — https://arxiv.org/abs/2601.23128
- *Targeted Test Selection in CI* (2025) — https://arxiv.org/abs/2509.10279 · Google, *Regression Test Selection at Scale* — https://research.google/pubs/regression-test-selection-at-scale-3/
- *TFMLinker* (graph link prediction with tabular foundation models, KDD 2026) — https://arxiv.org/abs/2602.08592
- Prior project references (ROSE, TARMAQ, IMPER, CoChangeFinder, Germanos, Jia LTR, RepoGraph, Kapoor & Narayanan): see `docs/paper/draft.md` §9.
