# Neural Cartographer — Change Intelligence

Start with `START_NEURAL_CARTOGRAPHER.cmd` from the configured workspace. Stop and restart an older running instance to load the new routes and frontend. The regular launch command and existing saved runs still work.

[Architecture and data flow](architecture.md) · [Development model and data card](model-card.md)

## Demonstration

1. Choose Flask, search for `Scaffold::route` and inspect its source. In the existing ranker selector, choose **LambdaMART · frozen v2** and forecast the file. Open a result to see the actual ordered input features and signed TreeSHAP contributions. Repeat with GraphSAGE or co-change and compare saved results in Impact Lab.
2. Open **Change Intelligence**. Choose `src/flask/sansio/scaffold.py`, then `Scaffold::route`. Forecast **Add a required parameter**, keep it for comparison, then forecast **Change return behavior**. The learned change-aware pilot changes the file ordering on this example. The frozen seed-only baseline sees the same starting file in both cases. Open **Compare synchronized repository maps** and select the same file in both.
3. Choose a feature intervention to rerun the same pilot with those inputs set to zero. The intervention reuses the learned model. Its result measures model sensitivity.
4. Trace static relationships, inspect what was resolved, and use the depth slider. Dynamic calls may remain unresolved. The relative-import fixture in `backend/tests/unit/test_v3.py` demonstrates a resolvable caller and an intentionally shadowed alias.
5. Open a learned symbol to view its pinned source and TreeSHAP values. On a scored file, open **Neural Inference Observatory** for the actual frozen v1 GraphSAGE tensors, relation neighbor counts and PCA projection. Use **Show forecast in Code Metropolis** to display the V3 predicted file ranks. Save a manual review or export the inspection plan.
6. In **Research Bench**, inspect the frozen V1 and V2 studies, the V3 development pilots, and the fresh-project evaluation. Recall@5 is the share of observed changes recovered in the first five predictions. Review the baseline and paired interval before drawing conclusions.
7. Use the supplied verification fixture to show a test that fails after a pricing edit, a separate pre-existing failure, and a stable case. Pause on the measured coverage and explain why the budget planner selects the test that exercises the changed line.

## What is implemented

- Frozen v2 CPU LambdaMART in Impact Explorer and Impact Lab, with the original feature order, release provenance, deterministic ties and TreeSHAP.
- Natural-language BM25 localization, structured hypothetical operations, and AST change detection on replacement source or context-validated unified Python patches. Previews use immutable Git source and do not apply edits to a checkout.
- Revision-aware cross-file calls, references, inheritance and overrides for explicit bindings. Traversal and unresolved counts disclose scan coverage. Time-decay, recent window, frequency, age proxies and bursts are computed from reachable ancestor changes.
- Independent learned V3 file and symbol rankers with TreeSHAP, revision-bound source links and measured validation. The file ranker supports genuine input interventions. Synchronized city views share file selection and camera movement.
- Frozen v1 GNN traces, real signed tree contributions, a bounded PCA view and a retrospective recall calculation against the visible raw Git outcome.
- An explicit-consent Linux-container execution route, measured coverage by test and symbol, a coverage overlay, and a regression planner over measured baseline changed lines and durations. The route compares predicted test files with selected observed outcomes when the patch and revision match exactly.
- Saved file reviews record a local assessment and optional evidence. Research Bench displays review counts and the separate recorded development, holdout and runtime results.

## Limits and verification status

- Symbol resolution handles explicit bindings in a bounded scan. Dynamic dispatch, uncertain imports and shadowed names stay unresolved. No mandatory external semantic model is used.
- The paired cities compare forecasts over the same pinned source geometry. Hierarchical semantic zoom and a second structurally rebuilt city for the patched source remain future work.
- A change-conditioned temporal GNN, learned code encoder, dedicated issue-localization benchmark and calibrated test failure model remain research work. The verified runtime fixture characterizes behavior on one controlled patch.
- Runtime availability requires a local Linux Docker engine and an explicitly configured compatible image. This workspace verified the pinned fixture end to end. The image includes pytest and coverage. Target repositories may require additional reviewed dependencies.
- The budget planner optimizes newly covered parent lines per measured second. It makes no failure-probability claim. It excludes added-only lines from baseline coverage and lists omitted test IDs.

## Isolated runner setup

With Docker Desktop running, build the provided local fixture image once. The build reads only the Dockerfile. Start the app from the same PowerShell session to enable verification.

```powershell
Get-Content -Raw scripts/v3/runner.Dockerfile | docker build --tag nc-v3-runner:local -
$env:NC_V3_RUNNER_IMAGE = docker image inspect --format '{{.Id}}' nc-v3-runner:local
.\.venv\Scripts\python.exe scripts/verify_v3_fixture.py
.\START_NEURAL_CARTOGRAPHER.cmd
```

For a catalog repository with compatible test dependencies, use a concrete Python patch in Change Intelligence, enter individual pytest node IDs and explicitly approve the baseline and patched executions. Open the test outcomes, symbol coverage, city overlay and budget estimate once the run completes.

The runner uses two disposables with network disabled, read-only roots, a limited temporary filesystem, non-root user, dropped capabilities, bounded resources and cancellation. The original clone is read through Git archive. Test infrastructure failures and timeouts are reported separately from assertion failures.

## Verification and reproducibility

```powershell
$env:GIT_CONFIG_COUNT = '0'
.\.venv\Scripts\python.exe -m unittest discover -s backend/tests/unit -q
node --test frontend/src/graph/view.test.js frontend/src/graph/snapshot.test.js
npm --prefix frontend run build
.\.venv\Scripts\python.exe scripts/verify_freeze_portable.py
.\.venv\Scripts\python.exe scripts/package_v2_models.py --check
```

The Git environment override is only needed in shells that inject incomplete Git configuration. The launcher itself does not require it in a normal shell.

The development model and data card documents training and evaluation. The pinned holdout reports belong to `artifacts/v3`. They can be reproduced in a clean workspace with the V3 freeze and `scripts/evaluate_v3_isolated.py`. The isolated wrapper points the legacy relation reader at the isolated experiment directory. A first attempt stopped before scoring when that reader used the ordinary catalog path. The frozen protocol, scoring implementation and models remained unchanged.
