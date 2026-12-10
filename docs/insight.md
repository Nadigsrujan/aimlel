# Practical views: past examples, blast radius and "what broke this?"

These features sit on top of the frozen explainable-impact model. They do not retrain or change it. All history queries use only commits that are ancestors of the revision being inspected, the same no-leakage rule as the study. Code: `backend/src/neural_cartographer/insight/`. Interface: the **Explainable impact** tab.

## Blast radius of a planned change (Forecast tab)

Every forecast now reports:

- **Other files expected to change**: the sum of the calibrated chances over all candidate files. Adding chances is valid only because they are calibrated (Platt scaling, Brier 0.099 on the test projects). It is an average over many similar changes, not a promise for this one.
- **Likely** (chance ≥ 50%), **possible** (≥ 20%) and the **inspection-set** size.
- **Show in 3D city**: the repository's Code Metropolis with building height set by the calibrated chance; the seeds are shown at full height. Files are matched by path against the pinned city snapshot, and the panel says how many matched.

## How was this done before? (Forecast and Change check tabs)

Up to three past commits that made a similar change, each with its message, date, every file it touched (Python or not), the tests it changed and a read-only diff of the seed and forecast files.

Scoring: past commits that touched a seed are scored by the rarity-weighted overlap of their Python files with the seeds and the forecast (files that change rarely count more), times the square root of the share of the commit that those files explain. Commits with more than 10 Python files, and repository upkeep (dependency bumps, linting, version drops, docs), are discounted.

**Completeness hints** list files that at least 2 of the 5 most similar past commits also changed but the current change does not. They include changelogs, docs and config, which the forecast model does not rank. In the Change check tab every file in the pasted diff counts as already changed.

## Blast-radius map (repository-wide)

Without choosing a seed: for every Python file, **reach** is the number of distinct files that changed together with it at least twice, and **typical files per change** is the mean number of other Python files in its commits (commits over 20 files are skipped as tangled). The table lists the top 25; the 3D city shows reach as building height.

## What broke this? (reverse mode)

Input: one or more failing files or tests, or a pasted stack trace (file paths are matched to the repository), and optionally the last known-good commit.

1. Candidate commits: non-merge commits after the known-good commit, or the last 30 by default.
2. Commits that changed a failing file come first.
3. A cheap pre-score (historical co-change confidence plus import proximity) picks a shortlist of 8 other commits.
4. For each shortlisted commit the frozen forecast is run **at that commit's parent with the commit's own files as the change**, and the calibrated chance that each failing file needed a change too is read off: `implicated = 1 − Π(1 − p)`.

The view shows a timeline of suspicion, the reason for each suspect, its diff, the links between its files and the failing files, a 3D city view, and a `git bisect` command range to confirm the culprit.

This is a ranking of where to look, not proof: a commit can break a file through runtime behaviour that neither history nor imports record.

### Evaluation

Protocol: [`configs/experiments/reverse.json`](../configs/experiments/reverse.json), declared before any result. Labels come from B-SZZ: bug-fix commits that edit an existing test and existing source; the edited tests are the failing files; the commits blamed for the fixed source lines (inside the 30-commit window) are the culprits. Development projects (FastAPI, SQLAlchemy, xarray; never used for training) choose the strongest baseline; the protocol and code are then frozen by checksum and the 8 fresh test projects are run once.

```powershell
.venv\Scripts\python.exe scripts\reverse_study.py development
.venv\Scripts\python.exe scripts\reverse_study.py freeze
.venv\Scripts\python.exe scripts\reverse_study.py test
```

Results: `artifacts/reverse/development.json`, `artifacts/reverse/test.json` and the per-project query files beside them. See the results section below.

## Results

All numbers are repository-macro averages; "top 5" means a culprit was among the first 5 of the 30 candidate commits (uniform random order: 17%).

**Development** (FastAPI, SQLAlchemy, xarray; 75 queries). Strongest baseline by top-5: the history and import pre-score.

| Ordering | Top 1 | Top 5 | MRR |
|---|---|---|---|
| Most recent first | 10.7% | 28.0% | 0.223 |
| Changed the failing test, then recent | 37.3% | 65.3% | 0.508 |
| Pre-score (co-change + imports) | 37.3% | 74.7% | 0.542 |
| Model (reverse forecast) | 40.0% | 77.3% | 0.560 |

**Test, run once after the freeze** (Starlette, Poetry, Pylint, NetworkX, HTTPie, flake8, Loguru, mitmproxy; 187 queries).

| Ordering | Top 1 | Top 3 | Top 5 | MRR |
|---|---|---|---|---|
| Most recent first | 15.5% | 37.0% | 45.5% | 0.313 |
| Changed the failing test, then recent | 44.5% | 66.0% | 71.5% | 0.582 |
| Pre-score (co-change + imports) | 46.5% | 73.5% | 82.1% | 0.622 |
| **Model (reverse forecast)** | **46.9%** | **77.0%** | **84.5%** | **0.634** |

Primary comparison, model minus pre-score, top 5: **+2.4 points, 95% interval [−3.0, +8.2]** (projects resampled, 4000 draws). **The preregistered gate is not met.** MRR: +0.013 [−0.010, +0.038]. Per project the model was ahead on 2 (Starlette, Loguru), tied on 4 and behind on 2 (HTTPie, flake8).

**Culprit never touched the failing test** (60 test queries, the case a "who edited this file" search misses):

| Ordering | Top 3 | Top 5 | MRR |
|---|---|---|---|
| Most recent first | 21.7% | 33.3% | 0.229 |
| Changed the failing test, then recent | 13.3% | 21.7% | 0.160 |
| Pre-score | 35.0% | 53.3% | 0.281 |
| Model | 45.0% | 60.0% | 0.310 |

### What this shows

- Reverse mode as a whole is useful: on fresh projects it puts the bug-introducing commit in the top 5 for 84.5% of failing tests, against 45.5% for "check the newest commits first", the usual manual habit.
- Most of that comes from history and import structure (the pre-score). Running the forecast model backwards adds a small, consistent-looking gain (+2.4 points overall, +6.7 points on the indirect case) that is **not statistically demonstrated** on 8 projects. The app keeps the model step because it is cheap (8 forecasts) and its stated reasons are readable, but it should be described as unproven, like the GNN and code-embedding channels.
- Limits: B-SZZ labels are noisy; the evaluation used the encoder-off model; fix commits that edit tests are a subset of real regressions.
