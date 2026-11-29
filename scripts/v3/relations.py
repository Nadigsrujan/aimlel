"""Conservative, bounded cross-module symbol resolution."""

import ast
from collections import Counter, defaultdict, deque
from pathlib import PurePosixPath

from .changes import DEFINITION, definitions, identifier

MAX_FILES = 180
MAX_EDGES = 160


def _module(path):
    parts = list(PurePosixPath(path).with_suffix("").parts)
    if len(parts) > 1 and parts[0] == "src":
        parts = parts[1:]
    if parts[-1] == "__init__":
        parts.pop()
    return tuple(parts)


def _parts(node):
    if isinstance(node, ast.Name):
        return (node.id,)
    if isinstance(node, ast.Attribute):
        base = _parts(node.value)
        return (*base, node.attr) if base else ()
    return ()


def _scope(node):
    for child in ast.iter_child_nodes(node):
        if not isinstance(child, DEFINITION):
            yield child
            yield from _scope(child)


def _bindings(tree, module, package):
    bindings = {}
    duplicates = set()

    def bind(name, references):
        if name in bindings and bindings[name] != references:
            duplicates.add(name)
        bindings[name] = references

    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                parts = tuple(alias.name.split("."))
                bind(
                    alias.asname or parts[0], (parts if alias.asname else (parts[0],),)
                )
        elif isinstance(node, ast.ImportFrom):
            if node.level > len(package):
                continue
            prefix = package[: len(package) + 1 - node.level] if node.level else ()
            module_path = (
                prefix + tuple((node.module or "").split("."))
                if node.module
                else prefix
            )
            for alias in node.names:
                if alias.name != "*":
                    bind(alias.asname or alias.name, (module_path + (alias.name,),))
        elif isinstance(node, DEFINITION):
            bind(node.name, (module + (node.name,),))
        elif isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            for value in ast.walk(node):
                if isinstance(value, ast.Name) and isinstance(value.ctx, ast.Store):
                    duplicates.add(value.id)
    return {name: refs for name, refs in bindings.items() if name not in duplicates}


def _shadowed(node):
    names = set()
    for value in _scope(node):
        if isinstance(value, ast.arg):
            names.add(value.arg)
        elif isinstance(value, ast.Name) and isinstance(
            value.ctx, (ast.Store, ast.Del)
        ):
            names.add(value.id)
        elif isinstance(value, ast.alias):
            names.add(value.asname or value.name.split(".")[0])
        elif (
            isinstance(value, (ast.ExceptHandler, ast.MatchAs, ast.MatchStar))
            and value.name
        ):
            names.add(value.name)
    if hasattr(node, "body"):
        names.update(child.name for child in node.body if isinstance(child, DEFINITION))
    return names


def build(snapshot, graph, focus_paths):
    files = {node["path"] for node in graph["nodes"] if node["kind"] == "file"}
    focus_packages = {str(PurePosixPath(path).parent) for path in focus_paths}
    ordered = sorted(
        files,
        key=lambda path: (
            path not in focus_paths,
            str(PurePosixPath(path).parent) not in focus_packages,
            path,
        ),
    )
    definitions_by_path = {}
    trees = {}
    modules = defaultdict(list)
    for path in files:
        modules[_module(path)].append(path)
    for path, source in snapshot.sources(ordered[:MAX_FILES]):
        try:
            trees[path] = ast.parse(source)
            definitions_by_path[path], _ = definitions(trees[path])
        except (SyntaxError, RecursionError):
            continue
    nodes, edges, unresolved, seen = {}, [], Counter(), set()

    def node_id(path, name):
        return identifier(snapshot.repo, snapshot.revision, path, name)

    def add(source, target, relation, line):
        identity = source, target, relation, line
        if source == target or identity in seen:
            return
        seen.add(identity)
        edges.append(
            {
                "source": source,
                "target": target,
                "relation": relation,
                "line": line,
                "provenance": "statically_resolved",
                "revision": snapshot.revision,
            }
        )

    for path, symbols in definitions_by_path.items():
        module = _module(path)
        package = module if path.endswith("/__init__.py") else module[:-1]
        bindings = _bindings(trees[path], module, package)

        def resolve(expression, shadowed):
            segments = _parts(expression)
            if not segments or segments[0] in shadowed:
                return None
            prefix = bindings.get(segments[0])
            if prefix is None:
                return None
            resolved = set()
            for head in prefix:
                qualified = head + segments[1:]
                for stop in range(1, len(qualified)):
                    paths = modules.get(qualified[:stop], ())
                    if len(paths) != 1:
                        continue
                    candidate_path = paths[0]
                    name = "::".join(qualified[stop:])
                    if name in definitions_by_path.get(candidate_path, {}):
                        resolved.add((candidate_path, name))
            return next(iter(resolved)) if len(resolved) == 1 else None

        for name, (kind, definition) in symbols.items():
            key = node_id(path, name)
            nodes[key] = {
                "id": key,
                "path": path,
                "symbol": name,
                "kind": kind,
                "span": [definition.lineno, definition.end_lineno],
                "revision": snapshot.revision,
            }
            owner = name.rpartition("::")[0]
            if owner in symbols:
                add(node_id(path, owner), key, "CONTAINS", definition.lineno)
            if isinstance(definition, ast.ClassDef):
                for expression in definition.bases:
                    parent = resolve(expression, set())
                    if (
                        parent is None
                        or definitions_by_path[parent[0]][parent[1]][0] != "class"
                    ):
                        unresolved[path] += 1
                        continue
                    add(key, node_id(*parent), "INHERITS", expression.lineno)
                    for method, (method_kind, child) in symbols.items():
                        if (
                            method_kind != "method"
                            or method.rpartition("::")[0] != name
                        ):
                            continue
                        override = parent[1] + "::" + method.rpartition("::")[2]
                        if override in definitions_by_path[parent[0]]:
                            add(
                                node_id(path, method),
                                node_id(parent[0], override),
                                "OVERRIDES",
                                child.lineno,
                            )
            else:
                shadowed = _shadowed(definition)
                expressions = [
                    value
                    for statement in definition.body
                    if not isinstance(statement, DEFINITION)
                    for value in (statement, *_scope(statement))
                ]
                for value in expressions:
                    is_call = isinstance(value, ast.Call)
                    if not is_call and not isinstance(value, (ast.Name, ast.Attribute)):
                        continue
                    expression = value.func if is_call else value
                    target = resolve(expression, shadowed)
                    if target is not None:
                        add(
                            key,
                            node_id(*target),
                            "CALLS" if is_call else "REFERENCES",
                            value.lineno,
                        )
                    elif is_call:
                        unresolved[path] += 1
    return {
        "nodes": nodes,
        "edges": edges,
        "files_scanned": len(trees),
        "eligible_files": len(files),
        "scan_limit": MAX_FILES,
        "unresolved": dict(unresolved),
    }


def propagation(graph, starts, depth=3):
    incoming = defaultdict(list)
    for edge in graph["edges"]:
        if edge["relation"] != "CONTAINS":
            incoming[edge["target"]].append(edge)
    distances = {key: 0 for key in starts if key in graph["nodes"]}
    queue = deque(distances)
    used = []
    while queue and len(used) < MAX_EDGES:
        current = queue.popleft()
        if distances[current] == depth:
            continue
        for edge in incoming[current]:
            child = edge["source"]
            if child in distances:
                continue
            distances[child] = distances[current] + 1
            used.append({**edge, "depth": distances[child]})
            queue.append(child)
            if len(used) == MAX_EDGES:
                break
    return {
        "nodes": [
            {**graph["nodes"][key], "depth": hop} for key, hop in distances.items()
        ],
        "edges": used,
        "depth": depth,
        "edge_limit_reached": len(used) == MAX_EDGES,
        "files_scanned": graph["files_scanned"],
        "eligible_files": graph["eligible_files"],
        "unresolved": graph["unresolved"],
    }
