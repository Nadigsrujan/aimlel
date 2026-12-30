"""One command to get Neural Cartographer running: set up what is missing, then start.

Steps, each skipped when already done:
  1. Python packages: installed into .venv from the pinned requirements (uses uv if present, else pip).
  2. Frontend packages: npm ci when frontend/node_modules is missing or older than package-lock.json.
  3. Frontend build: npm run build when the frontend sources differ from the ones the build was made from
     (a content fingerprint, so edits, pulls, merges and deleted files are all caught).
  4. Optional --test: backend unit tests, frontend tests and a production build.
  5. Demo project: on a new computer, download and index Flask (about a minute) so every page has data.
  6. Start the server and open the browser. A server already running is reused only if it serves this
     folder's latest build and code; otherwise this version starts on the next free port.

It never trains models, re-ingests a repository that is already indexed or edits the frozen study files.
Usage: run.cmd [--test] [--no-open] [--port 8080] [--setup-only] [--dry-run]
"""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
WINDOWS = sys.platform == "win32"
REQUIRED_MODULES = ["fastapi", "uvicorn", "numpy", "xgboost", "torch", "transformers", "tree_sitter"]
FRONTEND_TESTS = ["src/graph/view.test.js", "src/graph/snapshot.test.js", "src/v3/plan.test.js", "src/v3/diff.test.js",
                  "src/api/client.test.js"]


def say(message):
    print(f"[run] {message}", flush=True)


def run(command, dry, cwd=ROOT, env=None):
    say("$ " + " ".join(str(c) for c in command))
    if not dry:
        subprocess.run([str(c) for c in command], cwd=cwd, check=True, env=env)


def tool(name):
    return shutil.which(name + ".cmd" if WINDOWS and name in ("npm", "npx") else name)


def python_packages(dry):
    missing = [m for m in REQUIRED_MODULES if importlib.util.find_spec(m) is None]
    if not missing:
        say("Python packages: ready")
        return
    say("Python packages missing: " + ", ".join(missing))
    lock = ROOT / ("requirements-lock-windows-py312.txt" if WINDOWS and sys.version_info[:2] == (3, 12) else "")
    files = [lock] if lock.is_file() else [ROOT / "requirements-ml.txt", ROOT / "requirements-dev.txt"]
    uv = tool("uv")
    for requirements in files:
        if uv:
            run([uv, "pip", "install", "--python", sys.executable, "-r", requirements], dry)
        else:
            run([sys.executable, "-m", "pip", "install", "-r", requirements], dry)


def fingerprint(paths):
    """SHA-256 over every source file's relative path and bytes."""
    digest = hashlib.sha256()
    files = []
    for path in paths:
        if path.is_file():
            files.append(path)
        elif path.is_dir():
            files.extend(p for p in path.rglob("*") if p.is_file() and not p.name.endswith((".test.js", ".DS_Store")))
    for item in sorted(files, key=lambda p: p.relative_to(FRONTEND).as_posix()):
        digest.update(item.relative_to(FRONTEND).as_posix().encode() + b"\0" + item.read_bytes() + b"\0")
    return digest.hexdigest()


def frontend(dry, force_build=False):
    npm = tool("npm")
    built = FRONTEND / "dist/index.html"
    modules = FRONTEND / "node_modules/.package-lock.json"
    lock = FRONTEND / "package-lock.json"
    needs_install = not modules.is_file() or (lock.is_file() and lock.stat().st_mtime > modules.stat().st_mtime)
    sources = [FRONTEND / "src", FRONTEND / "public", FRONTEND / "index.html", FRONTEND / "package.json",
               FRONTEND / "vite.config.js"]
    stamp = FRONTEND / "dist/.source-fingerprint"
    current = fingerprint(sources)
    recorded = stamp.read_text().strip() if stamp.is_file() else ""
    needs_build = force_build or not built.is_file() or recorded != current
    if not (needs_install or needs_build):
        say("Frontend: build is up to date")
        return
    if not npm:
        if built.is_file():
            say("Node.js/npm not found; using the existing frontend build (it may be out of date).")
            return
        raise SystemExit("Node.js is needed to build the website the first time: https://nodejs.org (LTS).")
    if needs_install:
        say("Frontend packages: installing")
        run([npm, "ci"], dry, cwd=FRONTEND)
    say("Frontend: building the latest version" if recorded else "Frontend: building")
    run([npm, "run", "build"], dry, cwd=FRONTEND)
    if not dry:
        stamp.write_text(current + "\n")


def tests(dry):
    env = {**os.environ, "PYTHONPATH": str(ROOT / "backend/src")}
    run([sys.executable, "-m", "unittest", "discover", "-s", "backend/tests/unit", "-q"], dry, env=env)
    node = tool("node")
    if node:
        run([node, "--test", *FRONTEND_TESTS], dry, cwd=FRONTEND)
    else:
        say("Node.js not found; skipping frontend tests")


def demo_project(dry):
    """Index the default project on a new computer. A failure (for example no internet) does not stop the app."""
    pin = json.loads((ROOT / "data/manifests/pallets__flask.json").read_text(encoding="utf-8"))
    indexed = ROOT / "data/processed/pallets__flask" / pin["revision"]
    if (ROOT / "data/raw/pallets__flask").is_dir() and all((indexed / n).is_file() for n in ("summary.json", "graph.json")):
        say("Demo project (Flask): ready")
        return
    if not shutil.which("git"):
        say("Git is needed to download the demo project: https://git-scm.com. Starting without it.")
        return
    say("Demo project: downloading and indexing Flask, about a minute (first time only)")
    # The indexer rewrites this tracked study record; put it back so later git pulls stay clean.
    record = ROOT / "artifacts/reports/ingestion.json"
    before = record.read_bytes() if record.is_file() else None
    try:
        run([sys.executable, ROOT / "scripts/ingest.py", "--repo", "pallets/flask", "--clone", "--workers", "1"], dry)
    except subprocess.CalledProcessError:
        say("Flask could not be prepared (check the internet connection). Run this again, or use 'Add a repository' in the app.")
    finally:
        if before is not None and not dry:
            record.write_bytes(before)


def data_notice():
    raw = ROOT / "data/raw"
    clones = [p for p in raw.iterdir() if p.is_dir()] if raw.is_dir() else []
    models = ROOT / "artifacts/models/v5/metadata.json"
    if not clones:
        say("No repositories are cloned yet. Use 'Connect repository' in the app to add one.")
    if not models.is_file():
        say("Explainable-impact models are not in this folder (artifacts/models/v5); that tab will say so. "
            "Run git pull to get them.")


def main():
    parser = argparse.ArgumentParser(description="Set up what is missing and start Neural Cartographer.")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--no-open", action="store_true", help="Do not open the browser")
    parser.add_argument("--test", action="store_true", help="Run backend and frontend tests before starting")
    parser.add_argument("--rebuild", action="store_true", help="Rebuild the frontend even if it looks up to date")
    parser.add_argument("--setup-only", action="store_true", help="Set up and (with --test) test, but do not start")
    parser.add_argument("--dry-run", action="store_true", help="Show the steps without running them")
    args = parser.parse_args()
    if not ((3, 10) <= sys.version_info[:2] < (3, 13)):
        raise SystemExit("Python 3.10 to 3.12 is required; run.cmd creates a suitable .venv with uv.")
    os.chdir(ROOT)
    python_packages(args.dry_run)
    frontend(args.dry_run, args.rebuild)
    if args.test:
        tests(args.dry_run)
    demo_project(args.dry_run)
    data_notice()
    if args.setup_only or args.dry_run:
        say("Setup finished." + (" (dry run: nothing was changed)" if args.dry_run else ""))
        return
    command = [sys.executable, str(ROOT / "scripts/run_local.py"), "--port", str(args.port)]
    if not args.no_open:
        command.append("--open")
    raise SystemExit(subprocess.call(command, cwd=ROOT))


if __name__ == "__main__":
    main()
