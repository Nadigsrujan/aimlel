"""Parent-revision snapshots: files, resolved imports and file summaries.

Parsing is cached by Git blob SHA, so a snapshot only parses the blobs that
changed since any earlier snapshot of the same repository. This is the
incremental builder that makes thousands of training queries affordable.
Source is parsed with ``ast`` and never executed.
"""

import ast
from collections import deque
import json
import re
import sqlite3
import threading
import warnings

from . import CACHE
from .gitdata import BlobReader, tree

PARSER_VERSION = "v5-parse-1"
IMPORT_LINE = re.compile(r"^\s*(?:from\s+(\.*[\w.]*)\s+import\s+([\w*, ()]+)|import\s+([\w., ]+))", re.M)


def parse(source):
    """Imports, definition names, docstring and line count of one file."""
    text = source.decode("utf-8", "replace")
    imports, names, doc = [], [], ""
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            module = ast.parse(text)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        module = None
    if module is not None:
        doc = (ast.get_docstring(module) or "").strip().split("\n")[0][:200]
        for node in ast.walk(module):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imports.append((0, alias.name, []))
            elif isinstance(node, ast.ImportFrom):
                imports.append((node.level, node.module or "", [a.name for a in node.names]))
        for node in module.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                names.append(node.name)
                if isinstance(node, ast.ClassDef):
                    names += [
                        f"{node.name}.{item.name}" for item in node.body
                        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))
                    ][:20]
    else:  # tolerant fallback, e.g. Python 2 sources in old revisions
        for match in IMPORT_LINE.finditer(text):
            if match.group(3):
                for name in match.group(3).split(","):
                    imports.append((0, name.strip().split(" ")[0], []))
            else:
                module_name = match.group(1)
                level = len(module_name) - len(module_name.lstrip("."))
                members = [n.strip() for n in match.group(2).strip("() ").split(",") if n.strip()]
                imports.append((level, module_name.lstrip("."), members))
    return {
        "imports": imports[:400],
        "names": names[:120],
        "doc": doc,
        "lines": text.count("\n") + 1,
        "parsed": module is not None,
    }


class ParseCache:
    """SQLite cache of parsed blobs, shared by threads in one process."""

    def __init__(self, repo_key):
        folder = CACHE / "parse"
        folder.mkdir(parents=True, exist_ok=True)
        self.path = folder / f"{repo_key}-{PARSER_VERSION}.sqlite"
        self.local = threading.local()

    def _db(self):
        db = getattr(self.local, "db", None)
        if db is None:
            db = sqlite3.connect(self.path, timeout=60)
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS blobs (sha TEXT PRIMARY KEY, value TEXT)")
            self.local.db = db
        return db

    def get_many(self, shas):
        db, found = self._db(), {}
        shas = list(shas)
        for start in range(0, len(shas), 500):
            chunk = shas[start:start + 500]
            marks = ",".join("?" * len(chunk))
            for sha, value in db.execute(f"SELECT sha, value FROM blobs WHERE sha IN ({marks})", chunk):
                found[sha] = json.loads(value)
        return found

    def put_many(self, values):
        if values:
            db = self._db()
            db.executemany(
                "INSERT OR REPLACE INTO blobs VALUES (?, ?)",
                [(sha, json.dumps(value)) for sha, value in values.items()],
            )
            db.commit()


def module_index(paths):
    """Dotted module names for each file, from every package root."""
    packages = {p.rsplit("/", 1)[0] for p in paths if p.endswith("/__init__.py")}
    names = {}
    for path in paths:
        parts = path[:-3].split("/")
        if parts[-1] == "__init__":
            parts = parts[:-1]
        if not parts:
            continue
        for start in range(len(parts)):
            prefix = "/".join(path.split("/")[:start])
            if start and prefix in packages:
                continue  # inside a package: only the root-level name is real
            names.setdefault(".".join(parts[start:]), []).append(path)
    return names


def _choose(matches, source):
    if not matches:
        return None
    if len(matches) == 1:
        return matches[0]

    def shared(path):
        a, b = path.split("/"), source.split("/")
        n = 0
        while n < min(len(a), len(b)) and a[n] == b[n]:
            n += 1
        return n

    ranked = sorted(matches, key=lambda p: (-shared(p), p))
    return ranked[0] if shared(ranked[0]) > shared(ranked[1]) else None


def resolve(paths, parsed):
    """Resolved file import edges and the count of unresolved statements."""
    names = module_index(paths)
    edges, unresolved = set(), 0
    for source in paths:
        info = parsed.get(source)
        if not info:
            continue
        package = source.split("/")[:-1]
        for level, module, members in info["imports"]:
            if level:
                if level - 1 > len(package):
                    unresolved += 1
                    continue
                base = package[: len(package) - (level - 1)]
                # Relative names resolve against the file's own package path.
                dotted = ".".join(base + ([module] if module else []))
                candidates = [dotted + "." + m for m in members if m != "*"] + [dotted]
                found = False
                for name in candidates:
                    stem = "/".join(part for part in name.split(".") if part)
                    for path in (stem + ".py", stem + "/__init__.py"):
                        if path in paths and path != source:
                            edges.add((source, path))
                            found = True
                            break
                if not found:
                    unresolved += 1
                continue
            targets = []
            for member in members:
                if member != "*":
                    hit = _choose(names.get(f"{module}.{member}", []), source)
                    if hit:
                        targets.append(hit)
            if not targets:
                parts = module.split(".")
                while parts:
                    hit = _choose(names.get(".".join(parts), []), source)
                    if hit:
                        targets.append(hit)
                        break
                    parts.pop()
            if not targets:
                unresolved += 1
            for target in targets:
                if target != source:
                    edges.add((source, target))
    return sorted(edges), unresolved


class Snapshot:
    """Files, sizes, parses and the import graph of one revision."""

    def __init__(self, clone, revision, repo_key=None):
        self.clone, self.revision = clone, revision
        self.files = tree(clone, revision)
        cache = ParseCache(repo_key or clone.name)
        shas = {sha for sha, _ in self.files.values()}
        known = cache.get_many(shas)
        missing = sorted(shas - known.keys())
        if missing:
            fresh = {}
            with BlobReader(clone) as reader:
                for sha in missing:
                    fresh[sha] = parse(reader.read(sha))
            cache.put_many(fresh)
            known.update(fresh)
        self.parsed = {path: known[sha] for path, (sha, _) in self.files.items()}
        self.paths = sorted(self.files)
        self.edges, self.unresolved = resolve(set(self.paths), self.parsed)
        self.out, self.into = {}, {}
        for a, b in self.edges:
            self.out.setdefault(a, set()).add(b)
            self.into.setdefault(b, set()).add(a)

    def hops_from(self, seed, limit=4):
        """Undirected import distance from the seed, up to ``limit``."""
        distance, queue = {seed: 0}, deque([seed])
        while queue:
            current = queue.popleft()
            if distance[current] >= limit:
                continue
            for neighbor in sorted(self.out.get(current, set()) | self.into.get(current, set())):
                if neighbor not in distance:
                    distance[neighbor] = distance[current] + 1
                    queue.append(neighbor)
        return distance

    def summary_text(self, path):
        """Compact natural-language and identifier view used by the encoder."""
        info = self.parsed[path]
        imported = sorted({m for _, m, _ in info["imports"] if m})[:30]
        return "\n".join(
            [path, info["doc"], "imports: " + " ".join(imported), "defines: " + " ".join(info["names"][:80])]
        )
