# Change Intelligence handoff completion status

This records what was done against the four primary fixes in [the handoff](HANDOFF.md), the check that exercised each part, and what is still open. Frozen V1, V2 and V3 inputs were not edited. The new code is in new modules (`scripts/v3/graphdiff.py`, `selection.py`, `demo.py`, `frontend/src/v3/`) or in the unfrozen V3 adapter files (`api.py`, `patches.py`, `runtime.py`).

## 1 Real patched graph: done

- `patches.entries()` carries `added`, `deleted` and `modified` state from the unified patch headers. This includes header-only new or deleted empty files. A git rename without content raises `PatchError("rename_unresolved")`, and bad context raises `malformed_context`. `sources()` stays as a compatible view.
- `graphdiff.PatchedSnapshot` overlays patched text on the pinned Git blobs in memory and re-extracts only the changed files. Its revision is `"<base>+patch:<sha256>"`, so patched symbol IDs never collide with base IDs.
- `POST /api/v3/graph-diff` returns `graph-diff-v1`. The response contains:
  - added, removed and changed files and definitions
  - qualified edge changes, each with `cross_file`
  - broken references to removed definitions
  - import changes
  - the patched graph, with resolved imports and an unresolved count
  - `clone_unchanged`, which compares `git status --porcelain` and `HEAD` before and after the analysis
- Symbols correspond only by identical path and qualified name. A removed and an added definition with the same kind and body are reported as a rename candidate with identity `unresolved`, and are never merged.
- `ScenarioTwins` shows the pinned city on the left and the patched city on the right for concrete patches. Both carry patch marks, and the scenario keeps synchronized cameras and shared selection. An accessible diff table drives the same selection. Intent and structured proposals keep the earlier overlay comparison.

**Checks.**
- `backend/tests/unit/test_v3_graphdiff.py` covers:
  - a controlled patch with an added definition, a removed definition and a changed cross-file edge
  - malformed context, unresolved rename and empty files, as distinct cases
  - separate base and patched identities
  - an unchanged clone
- `test_v3_routes.py` runs the live Flask route.
- In the browser, the demo patch (`examples/v3/flask-graph-diff.patch`) shows the added `get_debug_mode`, the removed `get_load_dotenv`, the new cross-file `ScriptInfo::load_app` CALLS edge, and broken references from `Flask::run`. Both cities render, and selecting a diff row highlights `helpers.py` in both.

## 2 Verified evidence in the exported plan: done

- `frontend/src/v3/plan.js` builds one `inspection-plan-v1` structure, rendered as JSON, Markdown and HTML. The plan holds:
  - identity, a change summary, ranked files and symbols, and recommended tests
  - runtime evidence, with the limitations stated
- Runtime evidence attaches only when repository, revision and `patch_sha256` all match the forecast. The states are `hypothetical`, `not_run`, `pending`, `failed`, `mismatched` and `attached`. Each state has a stated reason, and a stale or mismatched job is dropped from both the UI and the export.
- An attached plan keeps:
  - the job ID and the newly-failed versus already-failing split
  - the selected and omitted tests, covered lines, the budget and its basis
  - ordering metrics and stability, when they were measured
- HTML output escapes every user-supplied string.

**Checks.**
- `frontend/src/v3/plan.test.js` (7 tests) covers:
  - agreement across the three formats on a verified fixture
  - stale-evidence removal and a mismatched job
  - a pure hypothetical export
  - HTML escaping
- In the browser, all three exports downloaded. The HTML contains no script. The JSON reports `runtime.state = not_run`, and the panel says "No verification has been run for this patch."

## 3 Test selection and verification: done, including a live Docker run

- `selection.line_sets()` separates three line sets:
  - `parent`: deleted or replaced lines, measured by baseline coverage
  - `context`: parent lines next to an insertion, which are pre-change context and not measured patched lines
  - `patched`: inserted or replaced lines, measured only from the patched run's coverage
- The budget plan takes an explicit `basis` and labels its coverage source.
- `failure_class()` separates passed, skipped, timeout, infrastructure, setup, teardown, assertion, exception and unclassified results, where the recorded evidence allows. `stability()` calls a test flaky only when at least two observations disagree.
- `POST /api/v3/verify/jobs/{job}/retry` needs explicit approval. It reruns only the original job's tests, under the same container bounds, and is refused while the job is still running. `GET .../stability` aggregates the original job and its retries.
- `POST /api/v3/verify/orderings` compares seeded random, shortest-first and coverage-per-second orderings on the same executed cases and budget. It reports APFD, cost-aware APFDc, time to first failure and missed failures. APFD is reported only when there is a failure.
- `VerificationPanel` shows the following, and reports the evidence to the shared plan:
  - executed test IDs and a test-to-definition coverage matrix with overlap marked
  - excluded tests, outcome classes, the basis selector and the ordering comparison
  - the approved retry and the stability result
- File-level suggestions stay labelled as suggestions.

**Checks.** `backend/tests/unit/test_v3_selection.py` (11 tests) covers:
- insertion-only, deletion and replacement line sets
- duplicate coverage and budget changes
- failure classes and the flakiness threshold
- ordering metrics
- the retry and stability routes, including refusal without approval

Cancellation is covered by the shared job store and worker tests (`test_job_store.py`, `test_job_worker.py`).

### Live Docker verification

`scripts/verify_v3_fixture.py --extended` runs the authored fixture through the real API and Docker. The image ID is taken from `NC_V3_RUNNER_IMAGE`. The run writes `artifacts/v3/runtime-live.json`:

- **Original verification:** `test_bulk_price` newly fails, `test_existing_failure` already failed, and `test_unrelated` still passes. The 30 s plan selects `test_bulk_price`, which covers 1 of 1 changed parent lines.
- **Retries:**
  - An unapproved retry is refused (422), and so is a retry naming a test that wasn't in the original run.
  - Two approved retries ran as attempts 2 and 3, about 4 s each.
  - This run found and fixed a bug: every retry was numbered attempt 2. A regression test now covers it.
- **Stability over the 3 attempts:** every case was a stable pass or a stable failure, so nothing was called flaky. Failure classes were `assertion` for both failing tests.
- **Orderings on the same cases and budget:**

  | Ordering | Time to first failure | APFD | APFDc |
  | --- | --- | --- | --- |
  | Coverage per second (and the seeded random order) | 0.126 s | 0.83 | 0.83 |
  | Shortest first | 0.364 s | 0.17 | 0.17 |

- **Planning bases:**
  - `parent` and `patched` both select `test_bulk_price` and cover 1 of 1 lines.
  - `context` has no eligible lines, because the fixture patch replaces a line rather than inserting one.

## 4 Demo flow, visualization and acceptance: done

- A guided demo in Change Intelligence (`GET /api/v3/demo`) walks through six steps, from loading the source patch to the final export:
  1. load the controlled Flask patch
  2. classify the change
  3. rank and explain impacted files
  4. review the plan and the patched graph
  5. observe the recorded fixture outcome
  6. export the final plan
- Step 5 shows the recorded run of the authored fixture repository: `test_bulk_price` newly fails, `test_existing_failure` already failed, and `test_unrelated` still passes. It is labelled as fixture evidence, so it does not enter the Flask plan.
- `PropagationFlow` has separate static, model and observed layers, each labelled and each with its own filter.
- `CodeMetropolis` adds a directory summary view, which is the default above 20,000 entities. It also adds a "Patch change" column in the entity table, plus keyboard switching between views: `1` for the 3D city, `2` for the table and `3` for directories.
- `scripts/benchmark_v3.py` measures forecast, propagation and graph-diff latency and Python heap on six repositories. It writes `artifacts/v3/performance.json`.

**Browser checks** were run on the production build served by `scripts/start.py`.
- All six demo steps completed in order, including keyboard Tab and Enter on step 2.
- The views behaved correctly:
  - Keys 1, 2 and 3 switch each city between the 3D, table and directory views.
  - The table marks `cli.py` and `helpers.py` as changed.
  - The directory view lists 21 directories for 83 files.
- The propagation view showed 9 nodes and 8 edges with the layer controls.
- The current bundle logged no console errors.

### Measured performance

Medians of 3 in-process runs on this Windows machine (Python 3.12, Intel 64-bit). See `artifacts/v3/performance.json`.

| Repository | Files | Entities | Graph payload | Forecast | Propagation | Forecast Python peak |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| psf/requests | 37 | 844 | 0.30 MB | 1.48 s | 0.41 s | 71 MB |
| pallets/flask | 83 | 1,705 | 0.59 MB | 1.83 s | 0.45 s | 23 MB |
| Textualize/rich | 212 | 2,308 | 0.70 MB | 3.24 s | 0.88 s | 56 MB |
| celery/celery | 454 | 11,592 | 4.39 MB | 5.13 s | 1.12 s | 71 MB |
| sphinx-doc/sphinx | 775 | 9,331 | 3.59 MB | 7.58 s | 1.66 s | 105 MB |
| fastapi/fastapi | 1,219 | 8,314 | 3.42 MB | 2.08 s | 0.44 s | 31 MB |

The Flask demo graph diff takes 1.17 s. Forecast time follows the amount of source the forecast scans, not the total file count: FastAPI's many small documentation files are cheap.

In the browser on the Flask demo: classify 0.3–0.5 s, forecast 1.2–1.3 s, graph diff about 1.5 s. First page load reached DOMContentLoaded in 51 ms, the first canvas in about 240 ms, and used a JS heap of about 9 MB.

## Limitations found

- **Live runs cover only the authored fixture.** The runner image `nc-v3-runner:local` was built from `scripts/v3/runner.Dockerfile` and `scripts/verify_v3_fixture.py --extended` ran it for real (see the live verification section). Only the three fixture tests have repeated observations, so no real project test has yet been called stable or flaky.
- **The reviewed fixture image lacks Flask's dependencies,** so Flask's own tests cannot run in it. The demo says so and suggests node IDs for a compatible image.
- **The benchmark measures the API in-process.** Time spent rendering the 3D map was only spot-checked in one browser on one machine. Memory is the Python heap only (from tracemalloc); native XGBoost memory is not included.
- **The learned test-failure model is not built.** The handoff makes it conditional on enough genuine regression data, which does not exist yet.
- **The Vite 3D engine chunk is still larger than the warning threshold.**

## Remaining scope

| Handoff item | Status | Where |
| --- | --- | --- |
| Tree-sitter structural fallback with confidence | Done | `scripts/v3/fallback.py`. When `ast` rejects a changed file, the graph diff compares both sides with Tree-sitter and labels each definition `recovered` or `partial`. The diff table shows it. Tested in `test_v3_fallback.py` and `test_v3_graphdiff.py`. |
| Feedback API with confirmed and missed states, and error analysis | Done | `scripts/v3/feedback.py`. Routes: `POST/GET/DELETE /api/v3/scenarios/{id}/feedback`, `GET /api/v3/research/feedback`. Confirmed and rejected entries need a shown candidate; a missed entry needs an unshown file that exists in the revision. The analysis groups by change category, repository and repository size, and it is kept apart from the frozen labels. Checked in the browser: confirm, the two refusals, missed, withdraw. |
| Research Bench expansion | Done | `ResearchExtended.jsx` shows the live retries and stability, the ordering comparison and planning bases, the measured performance, the feedback error analysis and the V4 results. |
| Calibration and uncertainty | Done: adopted | V4 E1. Platt calibration cut the test Brier score from 0.223 to 0.0945, with the difference interval [−0.165, −0.090] below zero. Forecasts now show a calibrated co-edit chance for the top 10 candidates ([V4](../v4/README.md)). |
| Symbol encoder against BM25 | Done: not adopted | V4 E2. LSA scored +7.7 points of Recall@10, but the interval [−1.3, +18.0] includes zero, so BM25 stays. |
| Change-conditioned temporal GNN | Done: not adopted | V4 E3. −3.0 points of Recall@5 against change-ltr-v3, with the interval [−12.6, +7.1]. |
| Test-failure predictor | Not run, by design | V4 E4 needs at least 200 genuine regression observations, and only one fixture exists. |
| Temporal architecture views, history replay to symbol outcomes, symbol continuity across revisions | Open | These need a revision-indexed symbol identity model and new evaluation data, and should get their own preregistered protocol. |
| Issue-conditioned dataset | Open | It needs a source of real issues linked to fixing commits. No such dataset is in the corpus. |
