"""Structural before-and-after graphs for a concrete unified patch.

Nothing is written to the repository clone: the patched view overlays patched
text on the pinned Git blobs in memory. Symbols correspond across the two
graphs only by identical path and qualified name. A removed and an added
definition with the same kind and body are reported as rename candidates but
are never merged, because their identity is not proven.
"""

import ast
from hashlib import sha256

from neural_cartographer.graph.structure import resolve_imports
from neural_cartographer.ingest.pipeline import extract

from . import fallback, patches, relations
from .changes import definitions, digest


def _owner(node_id):
    return node_id.split("::", 1)[0]


class PatchedSnapshot:
    """A read-only snapshot view with patched sources overlaid in memory."""

    def __init__(self, base, changes, patch_sha256):
        self.base, self.changes = base, changes
        self.repo = base.repo
        self.base_revision = base.revision
        # Symbol identifiers hash the revision, so this keeps base and patched
        # identities separate everywhere they are stored or compared.
        self.revision = f"{base.revision}+patch:{patch_sha256}"

    def source(self, path, missing_ok=False):
        entry = self.changes.get(path)
        if entry is None:
            return self.base.source(path, missing_ok)
        if entry["status"] == "deleted":
            if missing_ok:
                return None
            raise ValueError(f"{path} is deleted by the patch")
        return entry["after"]

    def sources(self, paths):
        requested = list(paths)
        overlaid = {path for path in requested if path in self.changes}
        for path, text in self.base.sources(p for p in requested if p not in overlaid):
            yield path, text
        for path in requested:
            entry = self.changes.get(path)
            if entry is not None and entry["status"] != "deleted":
                yield path, entry["after"]

    def graph(self, base_graph):
        nodes = [n for n in base_graph["nodes"] if n["path"] not in self.changes]
        edges = [e for e in base_graph["edges"] if _owner(e["source"]) not in self.changes]
        failures = []
        for path, entry in self.changes.items():
            if entry["status"] == "deleted":
                continue
            new_nodes, new_edges, error = extract(path, entry["after"])
            nodes.extend(new_nodes)
            edges.extend(new_edges)
            if error:
                failures.append({"path": path, "error": error})
        return {
            "revision": self.revision,
            "base_revision": self.base_revision,
            "nodes": nodes,
            "edges": edges,
            "parse_failures": failures,
        }


def _resolved(graph):
    """Replace module-name import edges with file-to-file ones where exact."""
    resolved, unresolved = resolve_imports(graph)
    edges = [e for e in graph["edges"] if e["relation"] != "IMPORTS"] + resolved
    return edges, len(unresolved)


def _symbols(text):
    """Map qualified names to kind, span and a line-independent body digest."""
    if text is None:
        return {}, None
    try:
        found, _ = definitions(ast.parse(text))
    except (SyntaxError, ValueError, RecursionError) as exc:
        return None, str(exc)
    result = {}
    for name, (kind, node) in found.items():
        renamed = ast.parse(ast.unparse(node)).body[0]
        renamed.name = ""
        result[name] = {
            "kind": kind,
            "span": [node.lineno, node.end_lineno],
            "digest": digest(ast.dump(node)),
            "shape": digest(ast.dump(renamed)),
        }
    return result, None


def _keyed(graph):
    nodes = graph["nodes"]
    keyed = {}
    for edge in graph["edges"]:
        source, target = nodes.get(edge["source"]), nodes.get(edge["target"])
        if source is None or target is None:
            continue
        key = (
            source["path"],
            source["symbol"],
            edge["relation"],
            target["path"],
            target["symbol"],
        )
        keyed.setdefault(key, edge["line"])
    return keyed


def _edge(key, line):
    source_path, source_symbol, relation, target_path, target_symbol = key
    return {
        "source": {"path": source_path, "symbol": source_symbol},
        "target": {"path": target_path, "symbol": target_symbol},
        "relation": relation,
        "line": line,
        "cross_file": source_path != target_path,
    }


def diff(snapshot, patch, clone_status=None):
    """Compare the pinned graph with the in-memory patched graph."""
    patch_sha = sha256(patch.encode()).hexdigest()
    changes = patches.entries(snapshot, patch)
    status_before = clone_status() if clone_status else None
    patched = PatchedSnapshot(snapshot, changes, patch_sha)
    base_graph = snapshot.graph()
    patched_graph = patched.graph(base_graph)
    focus = set(changes)
    base_relations = relations.build(snapshot, base_graph, focus)
    patched_relations = relations.build(patched, patched_graph, focus)

    files, added, removed, changed, renames, unparsed = [], [], [], [], [], []
    for path, entry in changes.items():
        status = entry["status"]
        if status == "modified" and not entry["after"]:
            status = "emptied"
        files.append({"path": path, "status": status, "empty_after": entry["after"] == ""})
        before_text = entry["before"] if entry["status"] != "added" else None
        after_text = entry["after"] if entry["status"] != "deleted" else None
        before, before_error = _symbols(before_text)
        after, after_error = _symbols(after_text)
        if before is None or after is None:
            # Compare both sides with the error-tolerant parser so their
            # digests stay comparable, and label every row it produced.
            before, before_errors = _fallback(before_text)
            after, after_errors = _fallback(after_text)
            unparsed.append(
                {
                    "path": path,
                    "error": before_error or after_error,
                    "side": "before" if before_error else "after",
                    "fallback": fallback.PARSER,
                    "error_lines": {"before": before_errors, "after": after_errors},
                }
            )
        gone = {name: before[name] for name in before.keys() - after.keys()}
        new = {name: after[name] for name in after.keys() - before.keys()}
        for name in sorted(gone):
            removed.append({"path": path, "symbol": name, **_public(gone[name])})
        for name in sorted(new):
            added.append({"path": path, "symbol": name, **_public(new[name])})
        for name in sorted(before.keys() & after.keys()):
            if before[name]["digest"] != after[name]["digest"]:
                row = {
                    "path": path,
                    "symbol": name,
                    "kind": after[name]["kind"],
                    "before_span": before[name]["span"],
                    "after_span": after[name]["span"],
                }
                if "confidence" in after[name]:
                    worst = {before[name]["confidence"], after[name]["confidence"]}
                    row["confidence"] = "partial" if "partial" in worst else "recovered"
                    row["parser"] = fallback.PARSER
                changed.append(row)
        for old in sorted(gone):
            matches = [
                name
                for name in sorted(new)
                if new[name]["kind"] == gone[old]["kind"]
                and new[name]["shape"] == gone[old]["shape"]
            ]
            if len(matches) == 1:
                renames.append(
                    {
                        "path": path,
                        "removed": old,
                        "added": matches[0],
                        "identity": "unresolved",
                        "reason": "Same kind and body under a different name; the analysis does not assert they are one symbol.",
                    }
                )
    before_edges, after_edges = _keyed(base_relations), _keyed(patched_relations)
    base_edges, _ = _resolved(base_graph)
    patched_edges, patched_unresolved = _resolved(patched_graph)
    before_imports = {
        (e["source"], e["target"]) for e in base_edges if e["relation"] == "IMPORTS"
    }
    after_imports = {
        (e["source"], e["target"]) for e in patched_edges if e["relation"] == "IMPORTS"
    }
    base_files = {n["path"] for n in base_graph["nodes"] if n["kind"] == "file"}
    after_files = {n["path"] for n in patched_graph["nodes"] if n["kind"] == "file"}
    removed_symbols = {(row["path"], row["symbol"]) for row in removed}
    deleted_files = {row["path"] for row in files if row["status"] == "deleted"}
    broken = [
        _edge(key, line)
        for key, line in sorted(before_edges.items())
        if key not in after_edges
        and (key[3], key[4]) in removed_symbols
        and key[0] not in deleted_files
        and (key[0], key[1]) not in removed_symbols
    ]
    status_after = clone_status() if clone_status else None
    return {
        "schema_version": "graph-diff-v1",
        "repo": snapshot.repo,
        "base_revision": snapshot.revision,
        "patch_sha256": patch_sha,
        "identity": {"base": snapshot.revision, "patched": patched.revision},
        "correspondence": "Symbols match only by identical path and qualified name.",
        "files": files,
        "symbols": {"added": added, "removed": removed, "changed": changed},
        "rename_candidates": renames,
        "unparsed": unparsed,
        "edges": {
            "added": [_edge(k, after_edges[k]) for k in sorted(after_edges.keys() - before_edges.keys())],
            "removed": [_edge(k, before_edges[k]) for k in sorted(before_edges.keys() - after_edges.keys())],
        },
        "broken_references": broken,
        "imports": {
            "added": [{"source": s, "target": t} for s, t in sorted(after_imports - before_imports)],
            "removed": [{"source": s, "target": t} for s, t in sorted(before_imports - after_imports)],
        },
        "file_nodes": {
            "added": sorted(after_files - base_files),
            "removed": sorted(base_files - after_files),
        },
        "patched_graph": {
            "revision": patched.revision,
            "nodes": patched_graph["nodes"],
            # Same shape as the pinned graph served to the city: imports are
            # resolved to repository files and unresolved ones are counted.
            "edges": patched_edges,
            "quality": {"unresolved_edges": patched_unresolved},
            "parse_failures": patched_graph["parse_failures"],
        },
        "scan": {
            "base_files_scanned": base_relations["files_scanned"],
            "patched_files_scanned": patched_relations["files_scanned"],
            "scan_limit": relations.MAX_FILES,
        },
        "clone_unchanged": None if clone_status is None else status_before == status_after,
    }


def _public(row):
    value = {"kind": row["kind"], "span": row["span"]}
    if "confidence" in row:
        value["confidence"] = row["confidence"]
        value["parser"] = row["parser"]
    return value


def _fallback(text):
    if text is None:
        return {}, []
    return fallback.definitions(text)
