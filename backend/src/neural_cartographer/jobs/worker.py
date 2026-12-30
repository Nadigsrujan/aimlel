"""Bounded subprocess ingestion with cross-worker cancellation and heartbeat."""

import json
import os
import shutil
import stat
import subprocess
import sys
import time

from neural_cartographer.ingest.pipeline import ROOT
from neural_cartographer.jobs.failures import NO_PYTHON, explain
from neural_cartographer.jobs.processes import stop_process_tree
from neural_cartographer.jobs.store import JobStore

STORE = JobStore(ROOT / "artifacts/jobs/jobs.sqlite")
MAX_REPOSITORY_BYTES = 2 * 1024 * 1024 * 1024


def execute(identifier, arguments, repo, started, stage):
    process = None
    try:
        if STORE.get(identifier)["status"] != "running":
            STORE.update(identifier, status="cancelled")
            return False
        process = subprocess.Popen(
            [sys.executable, "-u", *arguments],
            cwd=ROOT,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=True,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
        )
        while True:
            if STORE.get(identifier)["status"] != "running":
                stop_process_tree(process)
                process.communicate()
                STORE.update(identifier, status="cancelled")
                return False
            try:
                stdout, stderr = process.communicate(timeout=2)
                break
            except subprocess.TimeoutExpired as exc:
                raw = ROOT / "data/raw" / repo.replace("/", "__")
                directories = [raw] + list(raw.parent.glob(raw.name + ".cloning-*"))
                size = sum(
                    path.stat().st_size
                    for directory in directories
                    if directory.exists()
                    for path in directory.rglob("*")
                    if path.is_file() and not path.is_symlink()
                )
                elapsed = time.monotonic() - started
                if size > MAX_REPOSITORY_BYTES or elapsed > 3600:
                    raise TimeoutError(
                        "Ingestion exceeded the one-hour or 2 GiB repository limit"
                    )
                progress = {
                    "stage": stage,
                    "repository_bytes": size,
                    "elapsed_seconds": round(elapsed),
                }
                partial = exc.output or b""
                if isinstance(partial, bytes):
                    partial = partial.decode("utf-8", "replace")
                for line in reversed(partial.splitlines()):
                    try:
                        item = json.loads(line)
                        if item.get("stage") == "history":
                            progress.update(
                                {
                                    key: item[key]
                                    for key in ("stage", "commits_scanned", "queries")
                                }
                            )
                            break
                    except (ValueError, AttributeError):
                        continue
                STORE.update(identifier, progress=progress)
        if process.returncode:
            raise RuntimeError((stdout + stderr)[-2000:] or "Ingestion process failed")
        return True
    finally:
        if process is not None and process.poll() is None:
            stop_process_tree(process)
            process.communicate()


class NoPythonFiles(ValueError):
    """The repository was read correctly but has nothing this tool can analyse."""


def catalog_repositories():
    path = ROOT / "configs/repositories.json"
    if not path.is_file():
        return set()
    return {repo for repos in json.loads(path.read_text()).values() for repo in repos}


def python_file_count(key, revision):
    """Number of analysable files, or None when no graph was written."""
    graph = ROOT / "data/processed" / key / revision / "graph.json"
    if not graph.is_file():
        return None
    return sum(n["kind"] == "file" for n in json.loads(graph.read_text())["nodes"])


def remove_tree(path):
    def writable(function, name, _):
        # Git marks its object files read-only, which blocks deletion on Windows.
        os.chmod(name, stat.S_IWRITE)
        function(name)

    shutil.rmtree(path, onerror=writable)


class Footprint:
    """Remembers what existed before a job, so a failed one leaves nothing behind.

    Only folders and manifests this job created are removed. A manifest that was
    already there (a pinned study repository) is put back byte for byte.
    """

    def __init__(self, repo):
        self.key = repo.replace("/", "__")
        self.manifest = ROOT / "data/manifests" / (self.key + ".json")
        self.pinned = self.manifest.read_bytes() if self.manifest.is_file() else None
        folders = [ROOT / "data/raw" / self.key, ROOT / "data/processed" / self.key]
        self.new = [folder for folder in folders if not folder.exists()]

    def keep_pin(self):
        if self.pinned is not None and (
            not self.manifest.is_file() or self.manifest.read_bytes() != self.pinned
        ):
            self.manifest.write_bytes(self.pinned)

    def undo(self):
        self.keep_pin()
        if self.pinned is None:
            self.manifest.unlink(missing_ok=True)
        for folder in self.new:
            if folder.exists():
                remove_tree(folder)


def run(identifier, url, repo):
    started = time.monotonic()
    before = Footprint(repo)
    added = False
    outcome = {}
    try:
        # Study repositories keep their recorded revision; others are read by URL.
        source = (
            ["--repo", repo]
            if repo in catalog_repositories()
            else ["--public-url", url]
        )
        if not execute(
            identifier,
            [str(ROOT / "scripts/ingest.py"), *source, "--clone", "--reuse"],
            repo,
            started,
            "cloning or parsing",
        ):
            return
        before.keep_pin()
        learned = (
            ROOT / "artifacts/models/heterogeneous-development/model.pt"
        ).is_file()
        semantic_error = None
        if before.manifest.is_file():
            revision = json.loads(before.manifest.read_text())["revision"]
            if python_file_count(before.key, revision) == 0:
                raise NoPythonFiles(NO_PYTHON)
            if learned:
                try:
                    if not execute(
                        identifier,
                        [
                            str(ROOT / "scripts/embeddings.py"),
                            "--repo",
                            repo,
                            "--revision",
                            revision,
                        ],
                        repo,
                        started,
                        "semantic indexing",
                    ):
                        return
                except RuntimeError as exc:
                    # The optional code-similarity index is missing, not the repository.
                    semantic_error = str(exc)
        added = True
        outcome = {
            "status": "processed",
            "semantic_ready": learned and semantic_error is None,
            "progress": {
                "stage": "complete",
                "elapsed_seconds": round(time.monotonic() - started),
            },
        }
        if semantic_error is not None:
            outcome["warning"] = (
                "Added, but the optional code-similarity index could not be built. "
                "Predictions still work."
            )
            outcome["detail"] = semantic_error
    except NoPythonFiles as exc:
        outcome = {"status": "failed", "error": str(exc)}
    except Exception as exc:  # Persist unexpected worker failures for explicit retry.
        outcome = {"status": "failed", "error": explain(exc), "detail": str(exc)}
    finally:
        # Clean up first: a finished status tells the website the files are settled.
        if not added:
            try:
                before.undo()
            except OSError as exc:
                note = "Leftover files could not be removed: " + str(exc)
                outcome["detail"] = "\n".join(filter(None, [outcome.get("detail"), note]))
        if outcome.get("status"):
            STORE.update(identifier, **outcome)
