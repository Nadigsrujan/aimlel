"""Rename-aware Git history, ancestor sets, snapshots and blob reads.

One ``git log`` pass per repository HEAD builds the whole index, which is
cached on disk. Lineage IDs follow ``git log -M`` renames so a moved file
keeps its change history (V1-V4 used ``--no-renames``). Every feature query
restricts history to ``ancestors(parent)``, so nothing after the predicted
commit can leak in.
"""

from bisect import bisect_right
from collections import OrderedDict
import hashlib
import pickle
import subprocess
import threading
import uuid

from . import CACHE

EXCLUDED = {"vendor", "vendored", "_vendor", "node_modules", ".venv", "build", "dist"}
MAX_CHANGES = 50
HISTORY_VERSION = "v5-history-2"


def eligible(path):
    return bool(path) and path.endswith(".py") and not EXCLUDED.intersection(path.split("/"))


def git(clone, *args, text=True, timeout=900):
    output = subprocess.check_output(
        ["git", "-c", "core.quotePath=false", "-C", str(clone), *args],
        timeout=timeout,
        stderr=subprocess.DEVNULL,
    )
    return output.decode("utf-8", "replace") if text else output


def head(clone):
    return git(clone, "rev-parse", "HEAD").strip()


def resolve(clone, revision):
    return git(clone, "rev-parse", "--verify", revision + "^{commit}").strip()


def author_token(email):
    # Authors are compared, never displayed: keep only a short digest.
    return hashlib.sha256(email.strip().lower().encode()).hexdigest()[:12]


class History:
    """Topologically ordered commits with per-lineage change events."""

    def __init__(self, clone, revision):
        self.clone, self.revision = clone, revision
        self.shas, self.times, self.authors, self.subjects = [], [], [], []
        self.parents = []
        self.events = []  # (commit index, tuple(lineages), total changed files)
        self.changes = {}  # commit index -> (total changed files, eligible changes)
        self.lineage_events = {}
        self.path_versions = {}
        self.lineage_paths = {}
        self._ancestors = OrderedDict()
        self._lock = threading.Lock()

    # Construction ---------------------------------------------------------
    @classmethod
    def load(cls, clone, revision=None):
        revision = revision or head(clone)
        folder = CACHE / "history"
        path = folder / f"{clone.name}-{revision}-{HISTORY_VERSION}.pkl"
        if path.is_file():
            with path.open("rb") as stream:
                state = pickle.load(stream)
            history = cls(clone, revision)
            history.__dict__.update(state)
            history.clone = clone
            history._ancestors = OrderedDict()
            history._lock = threading.Lock()
            return history
        history = cls(clone, revision)
        history._build()
        folder.mkdir(parents=True, exist_ok=True)
        state = {k: v for k, v in history.__dict__.items() if k not in ("clone", "_ancestors", "_lock")}
        temporary = path.with_name(uuid.uuid4().hex + ".tmp")
        with temporary.open("wb") as stream:
            pickle.dump(state, stream, protocol=pickle.HIGHEST_PROTOCOL)
        temporary.replace(path)
        return history

    def _build(self):
        log = git(
            self.clone, "log", "--topo-order", "--reverse", "-M", "--name-status",
            "--format=%x1e%H%x1f%P%x1f%at%x1f%ae%x1f%s", self.revision,
        )
        next_lineage = 0
        for block in log.split("\x1e")[1:]:
            header, _, body = block.partition("\n")
            sha, parents, stamp, email, subject = (header.split("\x1f") + [""] * 5)[:5]
            index = len(self.shas)
            self.shas.append(sha)
            self.parents.append(tuple(parents.split()))
            self.times.append(int(stamp or 0))
            self.authors.append(author_token(email))
            self.subjects.append(subject[:200])
            changes = []
            for line in body.splitlines():
                parts = line.split("\t")
                if len(parts) < 2 or not parts[0]:
                    continue
                status = parts[0][0]
                if status in "RC" and len(parts) >= 3:
                    changes.append((status, parts[1], parts[2]))
                else:
                    changes.append((status, parts[1], parts[1]))
            if len(self.parents[-1]) > 1:
                continue  # merge diffs are ambiguous; ancestry still uses them
            self.changes[index] = (
                len(changes),
                tuple(c for c in changes if eligible(c[1]) or eligible(c[2])),
            )
            touched = []
            for status, old, new in changes:
                if status == "D":
                    if eligible(old):
                        self._register(old, index, None)
                    continue
                if status in "AC":
                    if eligible(new):
                        self._register(new, index, next_lineage)
                        self.lineage_paths[next_lineage] = new
                        next_lineage += 1
                    continue
                current = self.lineage_at(old, index)
                if current is None:
                    current = next_lineage
                    next_lineage += 1
                if status == "R" and old != new and eligible(old):
                    self._register(old, index, None)
                if eligible(new):
                    self._register(new, index, current)
                    self.lineage_paths[current] = new
                    touched.append(current)
            if touched and len(changes) <= MAX_CHANGES:
                event = len(self.events)
                self.events.append((index, tuple(sorted(set(touched))), len(changes)))
                for lineage in set(touched):
                    self.lineage_events.setdefault(lineage, []).append(event)
        self.index = {sha: i for i, sha in enumerate(self.shas)}

    # Queries ----------------------------------------------------------------
    def _register(self, path, index, lineage):
        indices, lineages = self.path_versions.setdefault(path, ([], []))
        if indices and indices[-1] == index:
            lineages[-1] = lineage
        elif not lineages or lineages[-1] != lineage:
            indices.append(index)
            lineages.append(lineage)

    def lineage_at(self, path, index):
        """Lineage of ``path`` as of commit position ``index`` (inclusive)."""
        versions = self.path_versions.get(path)
        if not versions:
            return None
        position = bisect_right(versions[0], index) - 1
        return versions[1][position] if position >= 0 else None

    def ancestors(self, sha):
        """Commit indices reachable from ``sha`` (inclusive), by parent links."""
        with self._lock:
            if sha in self._ancestors:
                self._ancestors.move_to_end(sha)
                return self._ancestors[sha]
        index, parents = self.index, self.parents
        start = index[sha]
        seen = {start}
        stack = [start]
        while stack:
            current = stack.pop()
            for parent in parents[current]:
                position = index.get(parent)
                if position is not None and position not in seen:
                    seen.add(position)
                    stack.append(position)
        result = frozenset(seen)
        with self._lock:
            self._ancestors[sha] = result
            while len(self._ancestors) > 32:
                self._ancestors.popitem(last=False)
        return result


class BlobReader:
    """Persistent ``git cat-file --batch`` process."""

    def __init__(self, clone):
        self.process = subprocess.Popen(
            ["git", "-C", str(clone), "cat-file", "--batch"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
        self.lock = threading.Lock()

    def read(self, sha):
        with self.lock:
            self.process.stdin.write(sha.encode() + b"\n")
            self.process.stdin.flush()
            header = self.process.stdout.readline().split()
            if len(header) < 3 or header[1] == b"missing":
                return b""
            size = int(header[2])
            data = self.process.stdout.read(size)
            self.process.stdout.read(1)
            return data

    def close(self):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=10)
        except Exception:
            self.process.kill()
        finally:
            self.process.stdout.close()

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def tree(clone, revision):
    """Eligible Python files at ``revision``: path -> (blob sha, size)."""
    output = git(clone, "ls-tree", "-r", "-l", "-z", revision, text=False)
    files = {}
    for record in output.split(b"\0"):
        if not record:
            continue
        meta, _, path = record.partition(b"\t")
        parts = meta.split()
        if len(parts) < 4 or parts[1] != b"blob":
            continue
        path = path.decode("utf-8", "replace")
        if eligible(path):
            size = int(parts[3]) if parts[3].isdigit() else 0
            files[path] = (parts[2].decode(), size)
    return files


def commit_changes(clone, sha):
    """Name-status of one commit against its first parent, rename-aware."""
    output = git(clone, "show", "-M", "--name-status", "--format=", sha)
    changes = []
    for line in output.splitlines():
        parts = line.split("\t")
        if len(parts) < 2 or not parts[0]:
            continue
        status = parts[0][0]
        changes.append((status, parts[1], parts[2] if status in "RC" and len(parts) > 2 else parts[1]))
    return changes
