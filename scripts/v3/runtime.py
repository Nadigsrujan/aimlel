"""Disposable-container runtime observations and coverage-based budgeting."""

import ast
import base64
from collections import defaultdict
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from neural_cartographer.jobs.store import JobError, JobStore

from . import changes as semantic, patches
from .snapshots import Snapshot, python_path

MAX_ARCHIVE = 12 * 1024 * 1024
MAX_SECONDS = 90
RUNNER = r"""
import base64, io, json, os, pathlib, subprocess, sys, zipfile

request = json.load(sys.stdin)
root = pathlib.Path('/tmp/repository')
root.mkdir()
with zipfile.ZipFile(io.BytesIO(base64.b64decode(request['archive']))) as archive:
    entries = archive.infolist()
    if len(entries) > 12000 or sum(item.file_size for item in entries) > 80 * 1024 * 1024:
        raise ValueError('Repository snapshot exceeds the runner limits')
    for item in entries:
        path = pathlib.PurePosixPath(item.filename)
        if path.is_absolute() or '..' in path.parts or ('\\' in item.filename):
            raise ValueError('Invalid archive member')
    archive.extractall(root)
for path, source in request['replacements'].items():
    target = root / path
    if source is None:
        target.unlink(missing_ok=True)
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(source, encoding='utf-8')
os.chdir(root)
outcomes = []
for test in request['tests']:
    try:
        process = subprocess.run(
            [sys.executable, '-I', '-c', request['driver'], test],
            timeout=12, capture_output=True, text=False,
        )
        lines = process.stdout.splitlines()
        line = next((line for line in reversed(lines) if line.startswith(b'NC_V3_CASE:')), None)
        if line is None or len(line) > 2_000_000:
            outcomes.append({'test': test, 'status': 'infrastructure_error',
                             'diagnostic': process.stderr[-1600:].decode('utf-8', 'replace')})
        else:
            outcomes.append(json.loads(line[len(b'NC_V3_CASE:'):]))
    except subprocess.TimeoutExpired:
        outcomes.append({'test': test, 'status': 'timeout'})
print(json.dumps(outcomes))
"""


def status():
    image = os.environ.get("NC_V3_RUNNER_IMAGE", "")
    docker = shutil.which("docker")
    if not docker:
        return {"available": False, "reason": "Docker is not installed"}
    if not re.fullmatch(r"sha256:[a-f0-9]{64}", image):
        return {
            "available": False,
            "reason": "Configure NC_V3_RUNNER_IMAGE with an approved local image ID",
        }
    try:
        endpoint = os.environ.get("DOCKER_HOST")
        if not endpoint or os.environ.get("DOCKER_CONTEXT"):
            context = subprocess.run(
                [docker, "context", "show"],
                timeout=8,
                capture_output=True,
                check=True,
                text=True,
            ).stdout.strip()
            endpoint = subprocess.run(
                [
                    docker,
                    "context",
                    "inspect",
                    "--format",
                    "{{.Endpoints.docker.Host}}",
                    context,
                ],
                timeout=8,
                capture_output=True,
                check=True,
                text=True,
            ).stdout.strip()
        if not endpoint.startswith(
            ("npipe:////./pipe/", "npipe://./pipe/", "unix:///")
        ):
            return {
                "available": False,
                "reason": "The Docker runner requires a local socket or named pipe",
            }
        client = [docker, "--host", endpoint]
        version = subprocess.run(
            [*client, "info", "--format", "{{.OSType}}"],
            timeout=8,
            capture_output=True,
            check=True,
            text=True,
        )
        if version.stdout.strip() != "linux":
            return {
                "available": False,
                "reason": "The runner requires Linux containers",
            }
        subprocess.run(
            [*client, "image", "inspect", image],
            timeout=8,
            check=True,
            capture_output=True,
        )
    except (OSError, subprocess.SubprocessError):
        return {
            "available": False,
            "reason": "The local Docker engine or approved image is unavailable",
        }
    return {"available": True, "image": image, "endpoint": endpoint}


def command(docker, image, name, endpoint=None):
    client = [docker, "--host", endpoint] if endpoint else [docker]
    return [
        *client,
        "run",
        "--name",
        name,
        "--rm",
        "-i",
        "--pull",
        "never",
        "--network",
        "none",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=192m",
        "--user",
        "65534:65534",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--memory",
        "512m",
        "--memory-swap",
        "512m",
        "--cpus",
        "1",
        "--pids-limit",
        "48",
        "--ulimit",
        "fsize=8388608:8388608",
        "--env",
        "HOME=/tmp",
        "--env",
        "PYTHONDONTWRITEBYTECODE=1",
        "--env",
        "PYTEST_DISABLE_PLUGIN_AUTOLOAD=1",
        "--entrypoint",
        "python",
        image,
        "-I",
        "-c",
        RUNNER,
    ]


def archive(snapshot):
    with subprocess.Popen(
        [
            "git",
            "-C",
            str(snapshot.clone),
            "archive",
            "--format=zip",
            snapshot.revision,
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as process:
        data = process.stdout.read(MAX_ARCHIVE + 1)
        if len(data) > MAX_ARCHIVE:
            process.kill()
            raise ValueError("The Git archive exceeds the verification size limit")
        if process.wait(timeout=10):
            raise ValueError("Git could not produce the selected snapshot")
    return base64.b64encode(data).decode("ascii")


def compare(before, after):
    indexes = [
        {row["test"]: row["status"] for row in group} for group in (before, after)
    ]
    groups = {
        "newly_failed": [],
        "already_failed": [],
        "still_passing": [],
        "recovered": [],
        "skipped": [],
        "inconclusive": [],
    }
    for test, prior in indexes[0].items():
        current = indexes[1].get(test)
        kind = {
            ("passed", "failed"): "newly_failed",
            ("failed", "failed"): "already_failed",
            ("passed", "passed"): "still_passing",
            ("failed", "passed"): "recovered",
        }.get(
            (prior, current),
            "skipped" if "skipped" in (prior, current) else "inconclusive",
        )
        groups[kind].append(test)
    return groups


def prioritize(observations, changed, budget):
    valid = []
    for row in observations:
        duration = row.get("duration_seconds")
        if (
            row["status"] not in ("passed", "failed", "skipped")
            or not duration
            or not math.isfinite(duration)
            or duration <= 0
        ):
            continue
        hits = {
            (path, line)
            for path, lines in row["coverage"].items()
            for line in lines
            if (path, line) in changed
        }
        valid.append((row, duration, hits))
    uncovered, used, selected = set(changed), 0, []
    while valid:
        feasible = [
            item for item in valid if used + item[1] <= budget and item[2] & uncovered
        ]
        if not feasible:
            break
        row, duration, hits = min(
            feasible,
            key=lambda item: (
                -len(item[2] & uncovered) / item[1],
                item[1],
                item[0]["test"],
            ),
        )
        fresh = len(hits & uncovered)
        uncovered.difference_update(hits)
        used += duration
        selected.append(
            {
                "test": row["test"],
                "duration_seconds": duration,
                "relevant_lines": len(hits),
                "new_lines": fresh,
                "redundant_lines": len(hits) - fresh,
            }
        )
        valid.remove((row, duration, hits))
    files = sorted({entry["test"] for entry in selected})
    return {
        "selected": selected,
        "estimated_seconds": used,
        "budget_seconds": budget,
        "covered_changed_lines": len(changed) - len(uncovered),
        "eligible_changed_lines": len(changed),
        "excluded": [row["test"] for row in observations if row["test"] not in files],
        "method": "greedy new baseline changed-line coverage per second",
    }


class Verification(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repo: str = Field(min_length=3, max_length=256)
    revision: str = Field(default="", pattern=r"^(?:[0-9a-f]{40})?$")
    patch: str = Field(min_length=1, max_length=180_000)
    tests: list[str] = Field(min_length=1, max_length=6)
    approved: StrictBool


class Budget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    job: str = Field(pattern=r"^[0-9a-f]{32}$")
    seconds: float = Field(ge=0.1, le=300)


def _affected_lines(changes):
    from difflib import SequenceMatcher

    lines = set()
    for path, before, after in changes:
        for tag, start, end, _, _ in SequenceMatcher(
            None, before.splitlines(), (after or "").splitlines(), autojunk=False
        ).get_opcodes():
            if tag in {"replace", "delete"}:
                lines.update((path, line + 1) for line in range(start, end))
    return lines


def _coverage_links(snapshot, observations, replacements, patch_sha=None):
    stages = defaultdict(dict)
    for row in observations:
        for path, lines in row.get("coverage", {}).items():
            if lines:
                stages[path][row["test"]] = set(lines)
    # Show changed and directly tested files first when the source display has to be capped.
    test_files = {row["test"].split("::", 1)[0] for row in observations}
    paths = sorted(
        stages,
        key=lambda path: (path not in replacements, path not in test_files, path),
    )
    selected = paths[:40]
    sources = dict(
        snapshot.sources(path for path in selected if path not in replacements)
    )
    sources.update(
        {path: replacements[path] for path in selected if path in replacements}
    )
    identity = (
        snapshot.revision if patch_sha is None else f"{snapshot.revision}+{patch_sha}"
    )
    links = []
    for path in selected:
        source = sources.get(path)
        if source is None:
            continue
        try:
            names, _ = semantic.definitions(ast.parse(source))
        except (SyntaxError, RecursionError):
            continue
        for name, (kind, definition) in names.items():
            for test, lines in stages[path].items():
                hits = sorted(
                    line
                    for line in lines
                    if definition.lineno <= line <= definition.end_lineno
                )
                if not hits:
                    continue
                links.append(
                    {
                        "relation": "TEST_COVERS_SYMBOL",
                        "test": test,
                        "path": path,
                        "symbol": name,
                        "kind": kind,
                        "symbol_id": semantic.identifier(
                            snapshot.repo, identity, path, name
                        ),
                        "lines": hits,
                        "provenance": "observed_line_coverage",
                        "revision": snapshot.revision,
                        "patch_sha256": patch_sha,
                    }
                )
                if len(links) >= 120:
                    return {"links": links, "truncated": True}
    return {"links": links, "truncated": len(paths) > len(selected)}


def _observe(store, job, image, endpoint, snapshot, source, changes, tests, patch_sha):
    name = "nc-v3-" + uuid.uuid4().hex
    started = time.monotonic()
    docker = shutil.which("docker")
    if docker is None:
        store.update(job, status="failed", error="Docker became unavailable")
        return
    driver = Path(__file__).with_name("runtime_case.py").read_text(encoding="utf-8")
    runs = []
    try:
        for stage, replacements in enumerate(
            ({}, {p: after for p, _, after in changes})
        ):
            payload = json.dumps(
                {
                    "archive": source,
                    "replacements": replacements,
                    "tests": tests,
                    "driver": driver,
                }
            ).encode("utf-8")
            with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
                with subprocess.Popen(
                    command(docker, image, name, endpoint),
                    stdin=subprocess.PIPE,
                    stdout=out,
                    stderr=err,
                ) as process:
                    try:
                        for attempt in range(MAX_SECONDS // 2):
                            if store.get(job)["status"] == "cancelling":
                                store.update(job, status="cancelled")
                                return
                            store.update(
                                job,
                                progress={
                                    "stage": ("baseline", "patched")[stage],
                                    "elapsed_seconds": round(
                                        time.monotonic() - started
                                    ),
                                },
                            )
                            try:
                                process.communicate(
                                    input=payload if attempt == 0 else None, timeout=2
                                )
                                break
                            except subprocess.TimeoutExpired:
                                continue
                        else:
                            raise ValueError("Container exceeded the execution timeout")
                        if process.returncode:
                            err.seek(0)
                            raise ValueError(
                                "Container stopped: "
                                + err.read(1400).decode("utf-8", "replace")
                            )
                        out.seek(0)
                        data = out.read(6_000_001)
                        if len(data) > 6_000_000:
                            raise ValueError(
                                "Container report exceeded the output limit"
                            )
                        runs.append(json.loads(data))
                    finally:
                        if process.poll() is None:
                            process.kill()
                            process.wait(timeout=5)
                            subprocess.run(
                                [docker, "--host", endpoint, "rm", "-f", name],
                                timeout=10,
                                capture_output=True,
                            )
        affected = _affected_lines(changes)
        replacements = {p: after for p, _, after in changes}
        store.update(
            job,
            status="processed",
            result={
                "revision": snapshot.revision,
                "image": image,
                "baseline": runs[0],
                "patched": runs[1],
                "outcomes": compare(*runs),
                "affected_parent_lines": sorted(affected),
                "coverage_graph": {
                    "baseline": _coverage_links(
                        snapshot, runs[0], {p: before for p, before, _ in changes}
                    ),
                    "patched": _coverage_links(
                        snapshot, runs[1], replacements, patch_sha
                    ),
                },
                "source": "observed isolated pytest and coverage runs",
            },
        )
    except (OSError, ValueError, JobError, subprocess.SubprocessError) as exc:
        store.update(job, status="failed", error=str(exc))


def install(core):
    store = JobStore(core.ROOT / "artifacts/jobs/v3-runtime.sqlite")
    core.app.get("/api/v3/runtime/status")(status)

    @core.app.post("/api/v3/runtime/verify", status_code=202)
    def verify(request: Verification):
        if not request.approved:
            raise HTTPException(
                422, "Approve the baseline and patched test runs explicitly"
            )
        ready = status()
        if not ready["available"]:
            raise HTTPException(409, ready["reason"])
        try:
            snap = Snapshot(core, request.repo, request.revision)
            tests = list(dict.fromkeys(request.tests))
            for test in tests:
                file, match, name = test.partition("::")
                if not match or not name or len(test) > 350 or file.startswith("-"):
                    raise ValueError(
                        "Select exact pytest node IDs, such as tests/test_app.py::test_route"
                    )
                snap.source(python_path(file))
            files = patches.sources(snap, request.patch)
            # A deleted file is represented as an empty source for AST comparison.
            deleted = set(
                re.findall(
                    r"^--- a/(.+)\n\+\+\+ /dev/null$",
                    request.patch.replace("\r\n", "\n"),
                    re.M,
                )
            )
            changes = [
                (path, old, None if path in deleted else new)
                for path, (old, new) in files.items()
            ]
            source = archive(snap)
            job, value = store.create(request.repo, maximum=1)
        except JobError as exc:
            raise HTTPException(exc.status, str(exc)) from exc
        except (
            ValueError,
            SyntaxError,
            UnicodeError,
            subprocess.SubprocessError,
        ) as exc:
            raise HTTPException(422, str(exc)) from exc
        patch_sha = sha256(request.patch.encode()).hexdigest()
        store.update(
            job,
            revision=snap.revision,
            patch_sha256=patch_sha,
        )
        threading.Thread(
            target=_observe,
            args=(
                store,
                job,
                ready["image"],
                ready["endpoint"],
                snap,
                source,
                changes,
                tests,
                patch_sha,
            ),
            daemon=True,
        ).start()
        return value

    @core.app.get("/api/v3/runtime/jobs/{job}")
    def get(job: str):
        try:
            return store.get(job)
        except JobError as exc:
            raise HTTPException(exc.status, str(exc)) from exc

    @core.app.post("/api/v3/runtime/jobs/{job}/cancel")
    def cancel(job: str):
        try:
            return store.cancel(job)
        except JobError as exc:
            raise HTTPException(exc.status, str(exc)) from exc

    @core.app.post("/api/v3/runtime/plan")
    def plan(request: Budget):
        result = get(request.job).get("result")
        if not result:
            raise HTTPException(409, "A completed verification job is required")
        return prioritize(
            result["baseline"],
            {tuple(line) for line in result["affected_parent_lines"]},
            request.seconds,
        )
