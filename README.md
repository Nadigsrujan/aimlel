# Neural Cartographer

A local Python repository explorer for change-impact ranking, revision-specific source evidence, static import paths, and past co-change history. The React interface supports repository search, historical snapshots, ranking filters, test-file recommendations, and JSON export.

The learned system uses typed GraphSAGE, CodeBERT file vectors, and seed/candidate features. Learned checkpoints are exposed only after training; heuristic and semantic scores are uncalibrated ranking values. Final research results are not implied by a successful UI demonstration. See `docs/implementation-status.md` for the verified completion boundary, and [docs/index.md](docs/index.md) for a map of all documentation.

## New computer: get it running

1. Install [Git](https://git-scm.com), [Node.js LTS](https://nodejs.org) and [Python 3.12](https://www.python.org/downloads/release/python-31210/) (tick "Add python.exe to PATH").
2. `git clone https://github.com/Nadigsrujan/aimlel` and open the folder. If you cloned it earlier, run `git pull`.
3. Double-click `run.cmd`. The first start downloads the Python and website packages and the Flask demo project, so it needs internet and takes several minutes. Later starts take seconds.

The first prediction also downloads the code-reading model (about 500 MB). Without it, predictions still work from history and code structure.

## Daily start (already installed in this folder)

The [Change Intelligence implementation and demo guide](docs/v3/README.md) covers Change Intelligence, the live frozen LambdaMART baseline and the change-aware development pilot.

Run everything with one command from the project folder (or double-click **START_NEURAL_CARTOGRAPHER.cmd**):

```powershell
.\run.cmd
```

It creates the Python environment if it is missing (with `uv`, or an installed Python 3.12), installs any missing Python or npm packages, rebuilds the website when its sources changed, then starts the server and opens http://127.0.0.1:8080. On a new computer it also downloads and indexes the Flask demo project (about a minute). Every step is skipped when already done; it never re-ingests an indexed project or retrains. Options: `--test` runs the backend and frontend tests first, `--no-open` skips the browser, `--port 8090` picks another port, `--setup-only` prepares without starting, `--dry-run` shows the steps. On macOS/Linux use `./run.sh`. In the Claude desktop app, `.claude/launch.json` starts the same command in the preview pane.

Keep the terminal open; press **Ctrl+C** to stop. A server that is already running is reused only if it runs this folder's latest code and website build; otherwise the latest version starts on the next free port. The website is rebuilt automatically whenever its source changes (for example after `git pull`).

- [Step-by-step start/stop/troubleshooting](docs/RUN_SERVER.md)
- [ELI5 evaluator guide and demonstration script](docs/EVALUATOR_GUIDE_ELI5.md)
- In the website, the **Evaluator guide** and **Run the server** links open printable offline help pages.

## First-time environment setup on Windows

Use Python 3.12 and Node.js. From the project root in PowerShell:

```powershell
$env:UV_PYTHON_INSTALL_DIR = Join-Path (Get-Location).Path '.runtime\python'
uv python install 3.12
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe -r requirements-lock-windows-py312.txt
npm --prefix frontend ci
npm --prefix frontend run build
.venv\Scripts\python.exe scripts/start.py
```

Open http://127.0.0.1:8080. OpenAPI is at http://127.0.0.1:8080/docs. On other platforms, create a supported Python 3.10–3.12 environment and install `requirements-ml.txt` and `requirements-dev.txt`; use that environment's Python for the same scripts.

Clones, processed datasets, encoder weights, the Stage 1 checkpoints and frontend build output are local artifacts excluded from Git. The final v5 models (`artifacts/models/v5`) and the v2 model archive are included. A fresh checkout shows which catalog entries still need local data.

## Restore development data

The approved split is seven training, two validation, and three held-out projects. Catalog routes keep held-out projects sealed until the frozen final evaluation is recorded. The completed local study is now published.

```powershell
.venv\Scripts\python.exe scripts/ingest.py --clone --reuse --split train --split validation --workers 2
.venv\Scripts\python.exe scripts/verify_dataset.py --split train --split validation
.venv\Scripts\python.exe scripts/prepare_semantics.py --download
```

`--reuse` accepts existing artifacts only when their checksums and extraction version match. Semantic indexes are keyed by exact revision and pinned encoder configuration. Unchanged Git blobs reuse code vectors across historical snapshots.

AST signatures, prepared training examples and epoch checkpoints persist on disk. Restart the same command after an interruption to reuse completed work. Keep the workspace-local `.runtime` directory with `.venv`; the environment points to that interpreter.

For a new public repository, use **Connect repository** in the UI. The server reads Git blobs without executing submitted code. Core ranking requires no external API key.

## Development and research checks

```powershell
.venv\Scripts\python.exe -m unittest discover -s backend/tests/unit -q
node --test frontend/src/graph/view.test.js
npm --prefix frontend run build
.venv\Scripts\python.exe scripts/smoke.py
.venv\Scripts\python.exe scripts/compare_baselines.py --repo pallets/flask --limit 25
.venv\Scripts\python.exe scripts/train_heterogeneous.py
```

Training uses complete eligible-file candidate pools, commit-disjoint validation selection and calibration queries, and separately retrained static/history/semantic ablations. The current experiment configuration remains a bounded development sample. Report its size and uncertainty rather than presenting it as a final cross-project accuracy claim.

After reviewing validation results, freeze all model/protocol choices before processing held-out labels:

```powershell
.venv\Scripts\python.exe scripts/research.py freeze
```

Only then restore the test partition and its required semantic snapshots and run `scripts/research.py evaluate`. Evaluation verifies frozen checksums and refuses to overwrite an existing final result. A model must be compared against the strongest validation-selected baseline on the same queries and candidates. A negative result must be retained honestly.

The FastAPI job service uses shared SQLite state, bounded subprocesses, cancellation, retry and refresh recovery. When a learned checkpoint is installed, submitted repositories also build exact-revision semantic indexes before the job completes. `scripts/smoke_public.py` exercises this workflow against a public repository.

Optional Gemini selects validated evidence citations after ranking; it never generates impact scores. Set `GEMINI_API_KEY` and `GEMINI_MODEL` in the server environment and opt in through the UI. The local explanation path needs no credentials. See `docs/operations.md` for provider boundaries and operational limits.

## Explainable impact

The **Explainable impact** tab has these parts:

- forecasts for one or more changed files, or for a pasted diff
- calibrated chances and a conformal inspection set
- TreeSHAP channel explanations, counterfactuals and GNN evidence
- a hidden-coupling finder
- the expected blast radius of a change (sum of calibrated chances) and a 3D city view of it
- similar past commits ("how was this done before?") with completeness hints for docs, changelogs and tests
- a repository-wide blast-radius map
- **What broke this?**: rank recent commits by how likely they are to have affected a failing file or test

The last four are described, with their evaluation, in [docs/insight.md](docs/insight.md).

It works on every connected repository, needing only its Git clone. Check a local branch from the command line:

```powershell
.venv\Scripts\python.exe scripts\v5_check.py --repo C:\path\to\repo --base origin/main
```

Models: stacked LambdaMART (Optuna-tuned), a relational graph neural network, UniXcoder code embeddings with a contrastive CoEmbed head, Platt calibration and conformal risk control. Each component is tested for its own contribution on 8 fresh projects. Design, reproduction steps and limits are in [`docs/v5/README.md`](docs/v5/README.md). Results and the justification table are in [`docs/v5/results.md`](docs/v5/results.md). Code and artifacts of the earlier studies are unchanged.

Internal folder, script and API names keep their original study suffixes (`v3/`, `v5/`, `/api/v5/`) because the frozen study records verify those files by path and checksum. The interface and documentation titles do not use them.

## Configuration (keys, databases, services)

Core ranking, forecasts, explanations and the 3D views need **no API key and no database server**.

| Setting | Needed for | How |
|---|---|---|
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional hosted citation selection (Evidence & Explainability) | Copy `.env.example` to `.env` and fill in; without it the local path is used |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Same, using Gemini | Same as above |
| `NC_V3_RUNNER_IMAGE` | Optional Docker test verification in Change Intelligence | Build `scripts/v3/runner.Dockerfile`, then set the variable to the image ID (`sha256:…`) in the shell that starts the server |
| `NEURAL_CARTOGRAPHER_HOME` | Optional: keep data and artifacts outside the project folder | Defaults to the project folder |

Databases are local SQLite files that the server creates on first use (jobs, scenarios, snapshot and embedding caches under `artifacts/`). The first code-embedding run downloads the pinned UniXcoder model from Hugging Face; no account or token is needed.

## Resume and audit the frozen study

```powershell
.venv\Scripts\python.exe scripts/verify_model.py
.venv\Scripts\python.exe scripts/candidate_coverage.py
.venv\Scripts\python.exe scripts/complete_study.py
.venv\Scripts\python.exe scripts/publish_study_report.py
```

Keep model weights, their freeze record and final results together. Existing results from a different freeze are rejected. `complete_study.py` appends stage logs and resumes completed artifact-verified work. `publish_study_report.py` verifies the measured query inputs and produces the model card and browser study summary. Rebuild the frontend after publishing that summary.

The additional channel-removal experiment is declared and trained before primary held-out scores are available with `scripts/remaining_ablations.py train`. After the primary query audit is published, `scripts/remaining_ablations.py evaluate` uses exactly those held-out tensors. It has its own freeze and never changes the primary checkpoint or baseline.

External checks use optional `requirements-external.txt`, a pinned SWE-bench Verified revision and pinned BugsInPy metadata. Reports describe **oracle-seeded file ranking**, not benchmark issue repair or reproduced test-suite accuracy. They exclude all twelve study projects and are separate from the primary held-out gate.

## Optional deployment and graph export

```powershell
.venv\Scripts\python.exe scripts/export_graph.py --repo pallets/flask
docker compose up --build
```

The exporter writes revision-aware CSVs, a Cypher import script and a resolution audit under `artifacts/exports/`. The local API continues to use JSON graphs. Docker/Compose binds the application to host localhost and mounts data/artifact volumes; Docker and a live Neo4j service were unavailable for execution checks on this machine.

The predictor currently ranks files. Class/function/test entities participate in the graph and their source spans can be inspected. Function-level supervised ranking and function/class seeds remain extensions; do not present file-level co-change results as function-level accuracy. The architecture review and exact acceptance boundary are in `docs/architecture.md` and `docs/implementation-status.md`.

## New observatory interface

The Command Deck opens the pinned repository as a real 3D Code Metropolis, with an accessible entity table. Search a function, inspect its exact source, then forecast its owning file. Impact Lab saves up to five seed files, keeps the original model outputs and combines ranks with explicitly labeled reciprocal rank fusion. Saved scenarios can be compared with linked camera controls. Top-K filters cached results. Unified diffs are preview-only and do not edit code.

Evolution Observatory selects real commits for parent-snapshot forecasts. Evidence & Explainability offers deterministic evidence or opt-in Groq/Gemini citation selection. Configure `GROQ_API_KEY` and `GROQ_MODEL` in the server process environment; Copy `.env.example` to `.env` for optional provider settings; explicit server environment variables take precedence. Credentials are never sent to the browser. Missing provider configuration falls back locally.

Connect Repository also accepts bounded ZIP source inspection. This does not synthesize Git history or claim learned archive forecasts. Flight Recorder uses persisted event sequences and SSE replay; timestamps identify observations, not reconstructed job phase timings.

See [observatory implementation and limitations](docs/observatory-implementation.md) for the exact requirements coverage and validation status.
