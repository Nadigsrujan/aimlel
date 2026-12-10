# Change-aware development model and data card

## Intended use

Order other files for developer inspection given a proposed seed-file change. The user may specify a hypothetical operation, describe intent or present a concrete patch. AST categories describe source changes. Symbol relationships are separately reported static evidence.

## Dataset and inputs

`configs/experiments/v3-pilot.json` fixes the local protocol. `artifacts/v3/pilot.json` records each target SHA, its parent, the seed, change categories, class counts and the validation query metrics. The 24 training queries come from Flask, HTTPX and Werkzeug. Eight development validation queries come from FastAPI and SQLAlchemy. These repositories were previously used as development projects. This pilot is separate from the frozen v1 and v2 studies.

Only the seed's modified child blob enters change extraction. Every other source file, symbol and history event used for features is read from the parent or its reachable ancestors. Other modified files enter as labels. Query groups are commit-disjoint and repository-disjoint between fitting and validation. Training samples negatives with a fixed seed. Both rankers score full candidate pools at validation.

The pilot model is grouped LambdaMART. It uses six frozen-compatible static and history inputs and additional change, temporal and cross-file relationship features. The prior frozen model is served from its release archive with its original seven-position vector. Neither produces calibrated probabilities.

## Results

| Model | Repository-macro Recall@5 on eight development validation queries |
| --- | ---: |
| V3 change-aware pilot | 44.2% |
| Frozen v2 seed-only LambdaMART | 62.9% |

The pilot learned distinct orders for different proposals to the same Flask file. Its development accuracy was lower than the frozen baseline. The V1 and V2 final-test numbers are reported independently on their own samples.

## Symbol model

The separate LambdaMART model ranks functions, methods and classes found by the bounded static scan. It combines static propagation, direct typed edges, historical co-change decay, the frozen file rank, definition shape and lexical overlap. The label must identify a parent definition with an exact AST change in a different file. A name that first appears in the child and cases with ambiguous identity are outside this label definition. Measured end-to-end recall uses all observed positives, including those missed by the candidate scan.

The development symbol validation gives approximately 0.2% repository-macro Recall@5 for both the symbol ranker and static propagation. The decisive limitation is the low recovery rate on this small sample. The UI presents exploratory inspection priorities with definition provenance and model contributions.

## Fresh project evaluation

The fixed follow-up scored 40 changed-seed queries across attrs, Babel, packaging and isort. Each repository contributed 10 queries. The published report includes query SHAs, revisions, candidate counts, per-project results and processing times.

| File system | Macro Recall@5 | Macro NDCG@10 |
| --- | ---: | ---: |
| Frozen V2 seed-only LambdaMART | 58.3% | 0.606 |
| Co-change | 52.5% | 0.454 |
| V3 change-aware LambdaMART | 50.1% | 0.486 |
| V3 with explicit change inputs zeroed | 50.1% | 0.500 |

The V3 file model trailed the V2 baseline by 8.3 percentage points on this sample. The paired 95% bootstrap interval was −19.5 to +2.5 points with projects held fixed. The data do not establish a change-aware file ranking gain.

| Symbol system | Macro Recall@5 | Macro Recall@10 |
| --- | ---: | ---: |
| V3 symbol LambdaMART | 21.9% | 34.6% |
| Static propagation | 11.0% | 20.6% |

Thirty queries contained a scorable symbol label. The bounded scan retrieved all 211 identified positive definitions on those queries. This is a small secondary evaluation. Co-edits are historical labels and can omit effects that developers resolved without editing another definition.

## Reproduce

Run `.\.venv\Scripts\python.exe scripts/train_v3.py` and then `.\.venv\Scripts\python.exe scripts/train_v3_symbols.py` from a development workspace containing the pinned inputs. These commands read Git data and write the V3 models and reports. Preserve the frozen artifact set used by the holdout when reproducing training. The holdout protocol pins four fresh repositories, selects one partial-change query per eligible commit, and reports a paired within-repository interval. See `docs/v3/README.md` for evaluation and runtime reproducibility.
