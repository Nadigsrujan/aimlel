# V4 preregistered exploratory experiments

V4 tests three of the open research items from [the V3 handoff](../v3/HANDOFF.md), each as a separately versioned experiment. The protocol is [`configs/experiments/v4-exploratory.json`](../../configs/experiments/v4-exploratory.json). Nothing frozen in V1, V2 or V3 was retrained, re-selected or overwritten. The frozen `change-ltr-v3` model and the V2 LambdaMART release are only read.

## Order of events

1. **Protocol written, frozen and committed** before any test repository was cloned (commit `52ca5ef`). The freeze `artifacts/v4/freeze.json` hashes the protocol, the implementation (`scripts/research_v4.py`, `scripts/v4/`) and the frozen models it reads.
2. **Freeze re-recorded twice, still before test access:**
   - commit `9406ed6` hashed the LF bytes of `scripts/v4/encoder.py` instead of a CRLF working copy;
   - commit `405a72a` hashed line-ending-normalised content, because the published V3 holdout freeze is CRLF in the replay checkout but LF in Git.

   The code was unchanged both times.
3. **Development collection:** 60 queries from requests, pydantic, pytest, rich and celery at their pinned corpus revisions.
4. **First test collection attempt** stopped on its first query. The frozen script let the legacy relation reader look in the main data folder. No case or outcome was recorded. As with V3's `evaluate_v3_isolated.py`, the unfrozen wrapper `scripts/research_v4_isolated.py` supplies the experiment data root, and test collection was then run with it.
5. **Test collection:** 40 queries, 10 each from four repositories never used in V1, V2 or V3. They are pinned by tag and commit:
   - jinja 3.1.6
   - structlog 26.1.0
   - jsonschema v4.26.0
   - tox 4.67.17
6. **One report run:** `scripts/research_v4.py report` wrote `artifacts/v4/report.json`, which records the freeze hash. All fitting used development cases only.

Every interval below is a repository-macro paired 95% bootstrap with 4,000 within-repository draws.

## E1: calibration of change-ltr-v3 scores, adopted

The target is the chance that a top-10 candidate file is among the commit's other modified Python files: the historical co-edit label. Fitting used 600 development candidates.

| Method | Macro Brier | ECE (10 equal-mass bins) |
| --- | ---: | ---: |
| Sigmoid of the raw score, no fitting | 0.223 | 0.353 |
| Platt (primary) | **0.0945** | **0.041** |
| Isotonic | 0.0978 | 0.074 |

Platt minus reference Brier: **−0.128 [−0.165, −0.090]**. The interval's upper bound is below zero, so the adoption rule is met.

Test positive rate was 12.0%, against 11.2% in development.

**Effect in the app.** Forecasts now show a "calibrated co-edit chance" for the top 10 candidates, beside the raw score (`scripts/v3/calibrated.py`). The exported plan includes it too, and its limitations note says what the chance does and does not mean. It estimates historical co-editing, not test failure or breakage. Candidates below rank 10 keep only the raw score, because the calibrator was not fitted there.

## E2: lightweight symbol encoder against BM25, not adopted

Each test commit's subject line is used as a natural-language intent. The labels are the existing definitions the commit changed. The encoder is TF-IDF over identifier sub-tokens, reduced to 64 dimensions with truncated SVD, fitted per repository revision and cached. It needs no downloaded weights.

| Method | Recall@1 | Recall@5 | Recall@10 | MRR |
| --- | ---: | ---: | ---: | ---: |
| BM25 (current `changes.localize`) | 7.1% | 18.2% | 22.3% | 0.290 |
| LSA encoder | 10.1% | 20.9% | 30.1% | 0.344 |
| Reciprocal-rank hybrid | 4.7% | 19.4% | 23.5% | 0.282 |

- **Primary result:** LSA minus BM25 Recall@10 is **+0.077 [−0.013, +0.180]** on 33 evaluable queries.
- **Skipped queries:** 5 had no exact changed existing definition, and 2 had subjects shorter than three terms.
- **Label coverage:** 69% of labels were among the candidates scored.
- **Cost:** well within the limits, with 0.09 s median preparation per revision and 5.5 ms p95 per query.

The interval includes zero, so **the adoption rule is not met** and BM25 stays the localization method. The point estimate favours the encoder. A larger preregistered sample is the natural next test.

## E3: change-conditioned temporal GNN, not adopted

The model is `temporal-gnn-v4-exp`: two weighted mean-aggregation layers over the seed and candidate files. Edges are resolved imports plus co-change from strictly earlier commits, decayed with a 90-day half-life. Nodes carry the V3 change-conditioned features. It was trained listwise on 60 development queries, in about 190 s for 5 seeds, with fixed settings and no tuning on the test set.

| Model | Macro Recall@5 | Macro NDCG@10 |
| --- | ---: | ---: |
| Frozen change-ltr-v3 | 60.6% | 0.601 |
| temporal-gnn-v4-exp | 57.6% | 0.575 |
| Same GNN, static edges only (secondary) | 67.1% | 0.660 |

- **Primary result:** GNN minus change-ltr-v3 is **−0.030 [−0.126, +0.071]**, so the GNN is not adopted.
- **Static-only variant:** +0.065 [−0.073, +0.202], which also includes zero.

Adding the decayed co-change edges did not help on this sample. That direction is worth a dedicated, preregistered comparison, but it is not a finding.

## E4: test-failure prediction, not run by design

The protocol requires at least 200 approved, genuine baseline-versus-patched observations across at least 5 repositories, with at least 20 newly failing cases. The project has one authored fixture, which [V3 live verification](../v3/status.md) has now run for real three times. That is far short of the requirement, so no failure model was trained or calibrated.

## Limitations

- **Small samples:** 40 test queries, and 33 evaluable for E2.
- **Proxy targets:** co-edits and commit subjects stand in for impact and intent.
- **The V4 test set is now used:** a further experiment needs fresh repositories and its own freeze.
- **Separate claims:** these exploratory results do not change any V1, V2 or V3 claim.

## Reproduce

```powershell
.venv\Scripts\python.exe scripts\research_v4.py collect dev
.venv\Scripts\python.exe scripts\research_v4_isolated.py
.venv\Scripts\python.exe scripts\research_v4.py report
```

`report` refuses to overwrite `artifacts/v4/report.json`. A replay needs a copy of the repository without that file, as with the V3 holdout. Cases are written to `artifacts/jobs/v4`, which is ignored by Git.
