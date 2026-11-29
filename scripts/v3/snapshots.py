"""Bounded reads against a catalog entry's immutable Git history."""

from pathlib import PurePosixPath
import re
import subprocess
from io import BytesIO
from tokenize import detect_encoding

from fastapi import HTTPException

from neural_cartographer.graph.snapshots import blob_reader, build_snapshot
from neural_cartographer.ingest.pipeline import eligible, git

MAX_SOURCE = 262_144


def python_path(path):
    parts = path.split("/")
    if (
        not path
        or any(part in ("", ".", "..") for part in parts)
        or not eligible(path)
        or PurePosixPath(path).is_absolute()
        or re.search(r"[\\:\x00-\x1f]", path)
    ):
        raise ValueError("Use a repository-relative Python path")
    return path


class Snapshot:
    def __init__(self, core, repo, revision="", target=""):
        entry = core.serve.load_manifests().get(repo)
        if entry is None:
            raise HTTPException(404, "Repository unavailable")
        self.repo, self.entry = repo, entry
        self.key = repo.replace("/", "__")
        self.clone = core.ROOT / "data/raw" / self.key
        self.processed = core.ROOT / "data/processed" / self.key / entry["revision"]
        if not self.clone.is_dir():
            raise HTTPException(409, "Restore the repository clone before using V3")
        revision = target or revision or entry["revision"]
        if not re.fullmatch(r"[0-9a-f]{40}", revision):
            raise ValueError("Use a complete Git commit SHA")
        if revision != entry["revision"]:
            process = subprocess.run(
                [
                    "git",
                    "-C",
                    str(self.clone),
                    "merge-base",
                    "--is-ancestor",
                    revision,
                    entry["revision"],
                ],
                capture_output=True,
                timeout=20,
            )
            if process.returncode:
                raise ValueError("The commit is outside the pinned history")
        if target:
            ancestry = (
                git(self.clone, "rev-list", "--parents", "-n", "1", target)
                .decode()
                .split()
            )
            if len(ancestry) != 2:
                raise ValueError("Choose a historical target with one parent")
            revision = ancestry[1]
        self.revision = revision

    def source(self, path, missing_ok=False):
        ref = self.revision + ":" + python_path(path)
        try:
            size = int(git(self.clone, "cat-file", "-s", ref))
        except subprocess.CalledProcessError as exc:
            if missing_ok:
                return None
            raise ValueError(f"{path} is absent from the selected revision") from exc
        if size > MAX_SOURCE:
            raise ValueError(f"{path} exceeds the V3 per-file source limit")
        data = git(self.clone, "show", ref)
        encoding, _ = detect_encoding(BytesIO(data).readline)
        return data.decode(encoding)

    def graph(self):
        import json

        pinned = self.processed / "graph.json"
        if self.revision == self.entry["revision"] and pinned.is_file():
            return json.loads(pinned.read_text(encoding="utf-8"))
        return build_snapshot(self.clone, self.revision)

    def sources(self, paths):
        requested = set(paths)
        entries = git(self.clone, "ls-tree", "-r", "-z", "-l", self.revision).split(
            b"\0"
        )
        with blob_reader(self.clone) as read:
            for entry in filter(None, entries):
                metadata, raw_path = entry.split(b"\t", 1)
                path = raw_path.decode("utf-8", "surrogateescape")
                if path not in requested:
                    continue
                mode, kind, sha, size = metadata.split()
                if (
                    kind != b"blob"
                    or not mode.startswith(b"100")
                    or int(size) > MAX_SOURCE
                ):
                    continue
                content = read(sha)
                try:
                    encoding, _ = detect_encoding(BytesIO(content).readline)
                    yield path, content.decode(encoding)
                except (UnicodeError, SyntaxError):
                    continue
