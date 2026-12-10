# Neural Cartographer Change Intelligence implementation handoff

The local Flask forecasting demo and the controlled Docker regression demo work. The full V3 master plan remains open. This handoff gives the next coding agent the exact working files, a reproducible baseline, and the remaining tasks in dependency order.

**Base commit** `83f593bcdc07cce621a9d8e03f2f0242823752a8` on `main` at the time of packing. The V3 changes are a working-tree overlay. Before this handoff was added, Git reported eight modified tracked files, 50 untracked files and no staged changes. A clone of the base commit alone will lack the V3 work.

**Assignment for the coding agent.** Load the overlay in a clean checkout, run the baseline checks, and implement the primary fixes in order. Use the supplied master plan for scope and the recorded audit for the prior conclusions. Keep the legacy app and the published V1, V2 and V3 experiments reproducible. Report each completed behavior with the check that exercised it and state which items remain open.

## Receive and restore the workspace

| Package entry | Contents and purpose |
| --- | --- |
| `HANDOFF.md` | This guide. The overlay also installs a copy under `docs/v3/HANDOFF.md`. |
| `master-plan.txt` | The original supplied plan, byte for byte. Sections 28–30 identify phase priorities, acceptance criteria and final deliverables. |
| `overlay/` | Exact working copies of the eight modified files, the 50 existing additions and this handoff. The four Word guides are included as files. |
| `tracked-changes.patch` | Reviewable Git diff for the eight tracked modifications. The overlay already contains these edits. |
| `MANIFEST.json` | Base commit, path, Git state, size and SHA-256 for each item. It distinguishes changed project files from supplied demo and replay data. |
| `demo-support/` | A Git bundle of public Flask history reachable from the pinned demo commit, its prepared graph, events, queries and current CodeBERT index, and the matching frozen V1 checkpoint, metadata and freeze. |
| `frozen-replay-support/` | Exact working bytes of six unchanged base files whose Windows line endings are part of the V3 freeze. Use only for reproducing the published V3 run. |

The package is an overlay for the original repository. Use the existing repo access to check out the base commit on a clean branch. On a teammate branch with edits, review overlaps per file before merging. The archive excludes private workspace state, credentials, user scenarios, imported ZIP uploads and other local repositories. Recreate the Python environment and install the frontend dependencies from the existing lockfiles.

From the clean checkout, use PowerShell and replace the archive path with the received file. The setup copies the prepared public demo files and restores the Flask Git history locally. If Flask is already prepared in this checkout, keep the existing clone and verify its pinned commit before using it.

```powershell
$handoff = Join-Path (Split-Path -Parent (Get-Location).Path) 'nc-v3-transfer'
Expand-Archive -LiteralPath 'C:\path\to\Neural_Cartographer_V3_Handoff.zip' -DestinationPath $handoff
git rev-parse HEAD
# Compare HEAD with the full base commit above before copying.
$checkout = (Get-Location).Path
$manifest = Get-Content -LiteralPath (Join-Path $handoff 'MANIFEST.json') -Raw | ConvertFrom-Json
$files = $manifest.files | Where-Object { $_.role -in @('working-tree overlay', 'Flask demo prerequisite') }
foreach ($file in $files) {
    $source = Join-Path $handoff $file.entry
    $target = Join-Path $checkout $file.workspace_path
    if ((Get-FileHash -LiteralPath $source).Hash -ne $file.sha256) {
        throw "Checksum mismatch for $($file.entry)"
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $target) -Force | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -Force
}
New-Item -ItemType Directory -Path 'data/raw' -Force | Out-Null
if (-not (Test-Path -LiteralPath 'data/raw/pallets__flask')) {
    git clone --no-checkout --branch pinned-flask (Join-Path $handoff 'demo-support\pinned-flask.bundle') 'data/raw/pallets__flask'
    git -C 'data/raw/pallets__flask' remote set-url origin 'https://github.com/pallets/flask.git'
}
git -C 'data/raw/pallets__flask' cat-file -e 'd086db856be187255b8ec61ef409357393020f32^{commit}'
```

The Flask manifest pins `d086db856be187255b8ec61ef409357393020f32`. The included vector index covers that commit. Historical GraphSAGE requests at other revisions can need their own exact-revision embeddings. The V3 file and symbol rankers and frozen V2 LambdaMART can run without those embeddings. Use `scripts/ingest.py --clone --reuse --repo pallets/flask` only if the Flask data needs to be rebuilt. It uses the saved manifest pin.

The checked-out base provides `artifacts/releases/v2-models.zip`, its manifest and the published V2 results. The bundled V1 files cover the Flask demo. Full verification of the V1 and V2 development and test datasets still requires the other original prepared repositories and artifacts. Preserve the missing-input distinction when reporting checks on a fresh machine. See [first-time environment setup](../RUN_SERVER.md) after copying into the repository.

### Baseline checks

The prepared Windows workspace used Python 3.12.10, Node.js 24.15.0, XGBoost 2.1.4 and a local Linux Docker engine. The published V3 holdout verifies its XGBoost version. Set `GIT_CONFIG_COUNT` to zero only if the shell injects incomplete Git configuration.

```powershell
npm ci --prefix frontend
npm run build --prefix frontend
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests/unit -q
node --test frontend/src/graph/view.test.js frontend/src/graph/snapshot.test.js
.\.venv\Scripts\python.exe scripts/verify_freeze_portable.py
.\.venv\Scripts\python.exe scripts/package_v2_models.py --check
.\START_NEURAL_CARTOGRAPHER.cmd
```

Check V3 in the normal launcher. The app entry is `scripts/api.py` through `scripts/run_local.py` and `scripts/start.py`. A healthy old process can be reused by the launcher, so restart your instance after backend edits. Open **Flask → Change Intelligence**, select `src/flask/sansio/scaffold.py` and `Scaffold::route`, then compare the required-parameter and return-change operations. The change-aware file lists differ. The frozen seed-only baseline is identical. For visible static propagation, use `examples/tutorial/flaskr/db.py` and `get_db`. The audit displayed 11 resolved traversal edges for that example. Open **Research Bench** for study and fixture evidence.

Run the existing authored fixture with the local Linux Docker engine and the reviewed runner image:

```powershell
Get-Content -Raw scripts/v3/runner.Dockerfile | docker build --tag nc-v3-runner:local -
$env:NC_V3_RUNNER_IMAGE = docker image inspect --format '{{.Id}}' nc-v3-runner:local
.\.venv\Scripts\python.exe scripts/verify_v3_fixture.py
```

For the fixture, `test_bulk_price` newly fails, `test_existing_failure` is already failing, and `test_unrelated` stays passing. The 30-second planner selects only `test_bulk_price` with coverage of the single changed parent line. Per-test duration varies. Start the app from the same shell to make the runner image available to its verification route. The fixture image contains Python, pytest and coverage. Other projects can need a separately reviewed compatible image.

## What changed

| Area | Files and behavior |
| --- | --- |
| Existing entry points | `scripts/api.py` adds the V3 adapter and supports frozen V2 catalog entries. `README.md` links the V3 guide. Legacy GraphSAGE and heuristic paths remain available. |
| Existing UI changes | `frontend/src/main.jsx`, `style.css`, and `components/CodeMetropolis.jsx`, `ImpactResults.jsx`, `Observatory.jsx`, `ResearchPanel.jsx` connect the V3 forecast, explanations, predicted and observed overlays, and Research Bench to the existing UI. |
| V3 analysis | `scripts/v3/api.py`, `changes.py`, `patches.py`, `snapshots.py`, `relations.py` and `temporal.py`. Pinned Git reads, BM25 intent, structured proposals, AST changes from replacement source or unified patches, typed static links and ancestor-only history. |
| Scoring and state | `scripts/v3/ranking.py`, `conditioned.py`, `symbols.py`, `neural.py`, `scenarios.py` and `__init__.py`. Frozen V2 scoring, separate V3 file and symbol scoring, real TreeSHAP, actual frozen V1 GraphSAGE hooks and PCA, and saved scenarios and local reviews. |
| Runtime | `scripts/v3/runtime.py`, `runtime_case.py`, `runner.Dockerfile`, and `scripts/verify_v3_fixture.py`. Explicitly approved, bounded baseline and patched test execution, observed coverage, exact node IDs and a deterministic coverage budget. |
| New UI components | `CandidateReview`, `ChangeWorkbench`, `ModelDetails`, `NeuralTrace`, `PropagationFlow`, `RankedSymbols`, `ResearchV3`, `ScenarioTwins`, and `VerificationPanel` under `frontend/src/components/`. |
| Research and tests | `scripts/train_v3.py`, `train_v3_symbols.py`, `evaluate_v3.py`, `evaluate_v3_isolated.py`, three `configs/experiments/v3-*.json` protocols, seven `artifacts/v3/` files and `backend/tests/unit/test_v3.py`. |
| Documentation | Six pre-existing V3 additions under `docs/v3/` plus this handoff. The four untracked Word guides are packaged. The V3 Technical and Demo Guide documents the latest V3 workflow and its limits. |

The production API returns change events, temporal summaries, static propagation, saved scenarios, reviews, real neural traces, interventions and research reports under `/api/v3/`. Runtime status, submit, poll, cancel and budget endpoints live under `/api/v3/runtime/`. The separate V3 SQLite databases live under ignored `artifacts/jobs/` locally. The **API**, **runtime**, and **frontend** can be extended without rewriting legacy modules. Trace route definitions in `scripts/v3/api.py` and `scripts/v3/runtime.py` before changing contracts.

## Primary fixes in order

> **Status:** all four primary fixes are implemented. [The completion status](status.md) lists the checks and limitations, and the items in the remaining-scope table that are still open.

### 1 Produce a real patched graph

**Current behavior.** `ScenarioTwins.jsx` gives both cities the original graph. It synchronizes camera and selection and compares forecast overlays. `patches.sources()` validates and applies bounded Python diff hunks to in-memory text. The current API classifies the changes and verifies the patch in Docker. It has no API for a structural before-and-after graph.

**Implement.** Add an in-memory patched source view and an additive graph-diff response in the V3 adapter. Carry explicit add and delete state from unified patch headers so empty files are distinguishable. Reparse altered Python modules, including references from or to changed modules where statically resolvable. Represent added, removed and changed files, symbols and qualified relationship changes. Bind outputs to base Git SHA plus the patch SHA-256. Use stable correspondence only where justified by symbol identity and syntax. Show the patched graph on the right for concrete patches. Keep the current synchronized overlays for intent and structured proposals.

**Done when.** A controlled patch demonstrates at least one added definition, one removed definition and one changed cross-file edge. The map and an accessible view show those exact differences, both cameras and shared entity selection work, and Git status of the analyzed clone is unchanged. Cover malformed context, unresolved rename identity and an empty source file as distinct cases. Keep base and patched graph identities separate across saved scenarios.

### 2 Include verified evidence in the exported change plan

**Current behavior.** `ChangeWorkbench.jsx` builds Markdown and HTML from the forecast. JSON exports the forecast object. `VerificationPanel.jsx` owns the runtime job and budget separately. The Markdown text always reports runtime evidence as unavailable. It omits measured runs, budgets and ranked symbol contributions even when the panel displays them.

**Implement.** Use a shared inspection-plan structure for JSON, Markdown and HTML. Include change summary, ranked files and symbols, resolved paths, historical evidence, checked model inputs and contributions, supported limitations and recommended tests. Attach observations and budget decisions only when repository, revision and exact patch digest match the forecast. Preserve prediction and observed labels, source provenance, failed versus already-failing cases, evidence constraints, and job ID. Handle missing observations, stale inputs and mismatched saved jobs explicitly. Escape user-supplied text in rendered HTML.

**Done when.** All three formats agree on a controlled verified patch, including the newly failed and existing failure, selected test, covered lines, omitted cases and estimated budget. Switching patches must drop stale runtime evidence from both the UI plan and its export. Exporting a pure hypothetical change remains usable.

### 3 Extend test selection and verification

**Current behavior.** `runtime.py` ranks selected tests after baseline measurement and estimates a greedy coverage budget for deleted or replaced parent lines. Insertion-only edits can have zero eligible parent lines. Suggested tests in the scenario are file-level rankings. The job route supports progress and cancellation. It has no dedicated retry flow or flakiness measurement.

**Implement.** Support added-line planning with an explicit distinction between pre-change context or historical coverage and actually measured patched lines. Surface already available measured coverage in a selectable test-to-symbol matrix. Present exact tested IDs when observed. Keep file-level suggestions and any inferred test names labeled appropriately. Add a retry flow with explicit authorization and bounded execution. Use repeated observations before calling a case flaky, and distinguish test assertions from infrastructure, timeout and setup failures where the recorded evidence allows. Compare seeded random, shortest-first and coverage-based orderings on controlled genuine runs before adding learned failure prediction.

**Done when.** Tests cover insertion-only, deletion and replacement patches, duplicate coverage, budget changes, cancellation and retry. The UI shows executed IDs, relevant coverage, overlap, excluded tests and outcome classes. Comparative metrics use the same executable cases and budgets, report time to first failure and missed failures, and include APFD or cost-aware APFD only where applicable. A held-out test-failure model remains conditional on sufficient genuine data.

### 4 Close the main visualization and acceptance gaps

**Current behavior.** The propagation view plays static link depths. GraphSAGE traces and the runtime observations appear in separate views. The repository city has real layouts, ranking and observed coverage overlays, with an accessible table. The Word walkthrough drives the demo manually.

**Implement.** Connect the demo steps inside the app using the current Flask scenario and a reproducible authored runtime fixture. Add a staged propagation flow with explicit static, model and observed labels, filtering and practical playback controls. Add semantic zoom or aggregated views for larger repositories, then measure first render, map interaction, forecast timings and memory on representative repo sizes. Expand automated checks for major routes and the new scenario, export and verification UI.

**Done when.** A user can follow source → change classification → ranking and explanation → plan → observed fixture outcome → final export inside the app. Browser coverage includes keyboard navigation and the table fallback. Publish measured performance and test coverage with the limitations found.

## Remaining plan scope after the primary fixes

| Scope | Action and evidence required |
| --- | --- |
| Change and temporal graph | Add Tree-sitter structural fallback for otherwise unparseable Python and mark its confidence. Extend the revision graph to represent historical commits and change events, dependency formation and removal, symbol continuity, and time-scoped observed coverage. Test past-only feature cutoffs and ambiguous matches. |
| Symbol semantics | Retain BM25 as a baseline. Test a lightweight symbol encoder over definitions with a revision-aware cache, query coverage, and measured preparation and inference cost. Require evidence before making it a model dependency. |
| Model details and uncertainty | Extend cross-model rank disagreement, group contributions, and candidate comparison. Distinguish uncertainty from uncalibrated scores. Add calibration only with a defined target and a held-out calibration design. |
| History, risk and feedback | Extend parent-side file replay to partial-change and symbol outcomes. Add real revision diffs, temporal architecture views, measured coverage and failure overlays, and evidence summaries. Add API support for confirmed and missed feedback states and an error-analysis view grouped by change type and repository conditions. Keep feedback separate from frozen labels. |
| Research Bench | Surface measured per-project and per-change results, training logs, genuine ablations, resource measurements and bounded experiment job status. V3 currently has an inference-time change mask. Independent retraining experiments need fresh, preregistered comparisons. |
| Experimental learning | Design and train the change-conditioned temporal GNN only as a separately versioned experiment with audited inputs and labels. Establish a genuine issue-conditioned dataset. Collect reproducible approved regression results before training or calibrating a test-failure predictor. Keep synthetic and historical results distinguishable. |

The most detailed current mapping to the original acceptance criteria is in [the architectural audit](audit.md). [The V3 model card](model-card.md) covers the model and data boundaries. Read both before marking a phase complete.

## Research and runtime constraints

- Preserve the published artifacts and all inputs listed in `artifacts/v3/holdout-freeze.json`. The V1 and V2 freezes also cover legacy modules under `backend/src`. Prefer additive modules and compatible adapters. Any change to a frozen feature path belongs in a new version with a new validation protocol. Leave the published evaluator's original inputs in a reproducible tree.
- The V3 freeze hashes raw bytes. Some unchanged files in clean Git checkouts use LF when the published V3 record expects CRLF. The replay support holds the six exact versions. Use them only in a separate replay checkout and only when the existing file agrees after line-ending normalization. Compare SHA-256 with the freeze. Preserve working bytes of the overlay as packed. Generated outputs, temporal features or research reports must retain their real data provenance.
- The repeatable holdout is 40 partial-change queries on attrs, Babel, packaging and isort. File Recall@5 was 50.1% for V3 versus 58.3% for frozen V2. The paired 95% difference interval includes zero. Symbol Recall@5 was 21.9% versus 11.0% for static propagation on 30 evaluable queries. These are historical co-edits and do not measure actual test failures. Keep all published outcomes and train or select models using development data only.
- For a fresh replay, use `scripts/evaluate_v3_isolated.py` in a disposable copy with the exact freeze and no final report at `artifacts/v3/holdout.json`. Keep the reference report available elsewhere for comparison. The evaluator will fetch the pinned repositories if their cached copies are absent. The main evaluator's standalone command uses a legacy relation reader rooted at the ordinary catalog. The isolated wrapper supplies the required data root. A second local run already matched every published query record and metric except wall-clock timing.
- Keep verification opt-in and local. Keep the approved Linux image pinned by full ID, the baseline and patched containers separate, networking disabled, the container non-root and its root filesystem read-only, with bounded CPU, memory, processes, outputs and time. Keep imported source, execution logs, credentials and local job databases on the local machine unless separately authorized. The controlled fixture is the baseline proof for the runner.

## Results recorded before handoff

- The prepared workspace passed 112 backend tests, six frontend graph/state tests, and the Vite production build. The 3D engine chunk warning remains, and large-repo responsiveness still needs an explicit benchmark.
- The prior audit checked intent, hypothesis, replacement source and unified-patch routes, live ranking, valid revision identities, named static links, real GraphSAGE tensors, counterfactual inference, and parent revision for historical analysis. Browser verification showed the paired maps, symbol ranking, TreeSHAP and Research Bench evidence. These checks do not cover every new component.
- V1 had 610 exact frozen hashes. V2 had 102 matching portable freeze entries, with 15 exact and 87 line-ending-only matches, and a verified portable report and release archive. The V3 freeze matched 24 exact inputs and the 40-case replay reproduced the reported results. These counts describe the prepared workspace and can differ when a fresh machine lacks the old datasets.
