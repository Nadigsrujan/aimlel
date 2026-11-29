"""Classify source changes without applying or executing a submitted patch."""

import ast
from collections import Counter
from hashlib import sha256
import math
import re
from typing import Literal

from pydantic import BaseModel, Field

from .snapshots import python_path

OPERATIONS = (
    "rename_symbol",
    "remove_symbol",
    "add_required_parameter",
    "remove_parameter",
    "change_default_parameter",
    "change_return",
    "change_exception",
    "change_inheritance",
    "remove_dependency",
    "change_control_flow",
    "change_public_interface",
)
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
DEFINITION = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)


class ChangeEvent(BaseModel):
    schema_version: Literal["change-event-v1"] = "change-event-v1"
    repo: str
    revision: str
    path: str
    symbol: str | None = None
    kind: str = "file"
    symbol_id: str
    categories: list[str]
    old_span: tuple[int, int] | None = None
    new_span: tuple[int, int] | None = None
    before_sha256: str | None = None
    after_sha256: str | None = None
    magnitude: int | None = Field(default=None, ge=0)
    provenance: Literal[
        "ast_observed", "source_observed", "user_hypothesis", "intent_inferred"
    ]
    confidence: Literal["exact", "inferred", "unresolved"]
    unresolved: list[str] = Field(default_factory=list)


def digest(text):
    return sha256(text.encode("utf-8")).hexdigest()


def identifier(repo, revision, path, symbol):
    return digest("\0".join((repo, revision, path, symbol or "")))


def definitions(tree):
    found = {}
    duplicate = set()

    def collect(node, parent="", class_parent=False):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, DEFINITION):
                name = parent + "::" + child.name if parent else child.name
                kind = (
                    "class"
                    if isinstance(child, ast.ClassDef)
                    else ("method" if class_parent else "function")
                )
                if name in found:
                    duplicate.add(name)
                found[name] = kind, child
                collect(child, name, isinstance(child, ast.ClassDef))
            else:
                collect(child, parent, class_parent)

    collect(tree)
    return {
        key: value for key, value in found.items() if key not in duplicate
    }, duplicate


def _dump(node):
    return ast.dump(node, include_attributes=False)


def _dumps(nodes):
    return [_dump(node) for node in nodes]


def _span(node):
    return (node.lineno, node.end_lineno) if node else None


def _without_definitions(node):
    for child in ast.iter_child_nodes(node):
        if not isinstance(child, DEFINITION):
            yield child
            yield from _without_definitions(child)


def _signature(node):
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return {}
    args = node.args
    return {
        "layout": (
            tuple((arg.arg, _dump(arg)) for arg in args.posonlyargs),
            tuple((arg.arg, _dump(arg)) for arg in args.args),
            _dump(args.vararg) if args.vararg else None,
            tuple((arg.arg, _dump(arg)) for arg in args.kwonlyargs),
            _dump(args.kwarg) if args.kwarg else None,
        ),
        "defaults": _dumps(args.defaults)
        + [_dump(item) if item else None for item in args.kw_defaults],
        "returns": _dump(node.returns) if node.returns else None,
        "async": isinstance(node, ast.AsyncFunctionDef),
    }


def _categories(old, new):
    if old is None or new is None:
        kind = "class" if isinstance(new or old, ast.ClassDef) else "function"
        return [("added_" if old is None else "deleted_") + kind]
    categories = []
    a, b = _signature(old), _signature(new)
    if (a.get("layout"), a.get("async")) != (b.get("layout"), b.get("async")):
        categories.append("signature_change")
    if a.get("defaults") != b.get("defaults"):
        categories.append("parameter_default_change")
    if a.get("returns") != b.get("returns"):
        categories.append("return_annotation_change")
    if _dumps(old.decorator_list) != _dumps(new.decorator_list):
        categories.append("decorator_change")
    if isinstance(old, ast.ClassDef) and isinstance(new, ast.ClassDef):
        if _dumps(old.bases + old.keywords) != _dumps(new.bases + new.keywords):
            categories.append("inheritance_change")
    for label, types in (
        ("return_expression_change", (ast.Return, ast.Yield, ast.YieldFrom)),
        ("exception_change", (ast.Raise, ast.Try, ast.ExceptHandler, ast.Assert)),
        ("import_change", (ast.Import, ast.ImportFrom)),
    ):
        if _dumps(
            n for n in _without_definitions(old) if isinstance(n, types)
        ) != _dumps(n for n in _without_definitions(new) if isinstance(n, types)):
            categories.append(label)
    control = (
        ast.If,
        ast.For,
        ast.AsyncFor,
        ast.While,
        ast.IfExp,
        ast.Match,
        ast.With,
        ast.AsyncWith,
    )
    layout = lambda node: [
        (
            type(n).__name__,
            _dumps(
                getattr(n, field)
                for field in ("test", "iter", "subject")
                if isinstance(getattr(n, field, None), ast.AST)
            ),
        )
        for n in _without_definitions(node)
        if isinstance(n, control)
    ]
    if layout(old) != layout(new):
        categories.append("control_flow_change")
    return categories or ["internal_implementation_change"]


def _local_body(node):
    return _dumps(item for item in node.body if not isinstance(item, DEFINITION))


def compare(repo, revision, path, before, after):
    python_path(path)
    if before == after:
        return []
    identity = {"repo": repo, "revision": revision, "path": path}
    try:
        old_tree, new_tree = ast.parse(before or ""), ast.parse(after or "")
    except (SyntaxError, RecursionError) as exc:
        return [
            ChangeEvent(
                **identity,
                symbol_id=identifier(repo, revision, path, None),
                categories=["unresolved_source_change"],
                before_sha256=digest(before),
                after_sha256=digest(after),
                provenance="source_observed",
                confidence="unresolved",
                unresolved=[
                    f"AST comparison unavailable: {getattr(exc, 'msg', type(exc).__name__)}"
                ],
            )
        ]
    old_symbols, old_duplicates = definitions(old_tree)
    new_symbols, new_duplicates = definitions(new_tree)
    ambiguous = old_duplicates | new_duplicates
    events = []

    def event(name, kind, old, new, categories, confidence="exact", unresolved=None):
        old_text = _dump(old) if old else None
        new_text = _dump(new) if new else None
        old_kinds = (
            Counter(type(node).__name__ for node in ast.walk(old)) if old else Counter()
        )
        new_kinds = (
            Counter(type(node).__name__ for node in ast.walk(new)) if new else Counter()
        )
        events.append(
            ChangeEvent(
                **identity,
                symbol=name,
                symbol_id=identifier(repo, revision, path, name),
                kind=kind,
                categories=categories,
                old_span=_span(old),
                new_span=_span(new),
                before_sha256=digest(old_text) if old_text is not None else None,
                after_sha256=digest(new_text) if new_text is not None else None,
                magnitude=sum((old_kinds - new_kinds).values())
                + sum((new_kinds - old_kinds).values())
                or int(old_text != new_text),
                provenance="ast_observed",
                confidence=confidence,
                unresolved=unresolved or [],
            )
        )

    def rename_key(pair, name):
        kind, node = pair
        # Compare the outer definition name separately. Rewrites within its body remain evidence.
        return (
            kind,
            name.rpartition("::")[0],
            re.sub(r"^(\w+\(name=)'[^']+'", r"\1''", _dump(node), count=1),
        )

    removed = (old_symbols.keys() - new_symbols.keys()) - ambiguous
    added = (new_symbols.keys() - old_symbols.keys()) - ambiguous
    removed_keys = Counter(rename_key(old_symbols[name], name) for name in removed)
    added_keys = Counter(rename_key(new_symbols[name], name) for name in added)
    unique_additions = {rename_key(new_symbols[name], name): name for name in added}
    handled = set()
    for name in sorted(removed):
        kind, old = old_symbols[name]
        key = rename_key(old_symbols[name], name)
        if removed_keys[key] == added_keys[key] == 1:
            replacement = unique_additions[key]
            event(
                name,
                kind,
                old,
                new_symbols[replacement][1],
                ["possible_rename"],
                "inferred",
                [f"Possible new symbol: {replacement}"],
            )
            handled.update((name, replacement))

    for name in sorted((old_symbols.keys() | new_symbols.keys()) - handled - ambiguous):
        kind, old = old_symbols.get(name, new_symbols.get(name))
        new = new_symbols.get(name, (None, None))[1]
        if name not in old_symbols:
            old = None
        if old is not None and new is not None and type(old) is type(new):
            if _local_body(old) == _local_body(new) and _signature(old) == _signature(
                new
            ):
                outer = ("bases", "keywords", "decorator_list")
                if all(
                    _dumps(getattr(old, a, ())) == _dumps(getattr(new, a, ()))
                    for a in outer
                ):
                    continue
        event(name, kind, old, new, _categories(old, new))

    if _local_body(old_tree) != _local_body(new_tree):
        imports = lambda tree: _dumps(
            n for n in tree.body if isinstance(n, (ast.Import, ast.ImportFrom))
        )
        event(
            None,
            "file",
            None,
            None,
            (
                ["import_change"]
                if imports(old_tree) != imports(new_tree)
                else ["module_implementation_change"]
            ),
        )
    if ambiguous:
        event(
            None,
            "file",
            None,
            None,
            ["ambiguous_symbol_identity"],
            "unresolved",
            sorted(ambiguous),
        )
    if not events:
        category = (
            "formatting_only"
            if _dump(old_tree) == _dump(new_tree)
            else "unresolved_source_change"
        )
        event(
            None,
            "file",
            None,
            None,
            [category],
            "exact" if category == "formatting_only" else "unresolved",
        )
    for item in events:
        if item.symbol is None:
            item.before_sha256, item.after_sha256 = digest(before), digest(after)
            item.magnitude = (
                0
                if item.categories == ["formatting_only"]
                else abs(len(before.splitlines()) - len(after.splitlines())) or 1
            )
    return events


def intent_categories(text):
    hints = (
        (r"\b(rename|renaming)\b", "rename_symbol"),
        (r"\b(remove|delete|drop)\b.*\b(parameter|argument)\b", "remove_parameter"),
        (
            r"\b(add|require|required)\b.*\b(parameter|argument)\b",
            "add_required_parameter",
        ),
        (r"\b(default|optional)\b", "change_default_parameter"),
        (r"\b(return|output|result)\b", "change_return"),
        (r"\b(raise|exception|error|reject|invalid)\b", "change_exception"),
        (r"\b(inherit|subclass|parent class)\b", "change_inheritance"),
        (r"\b(condition|branch|logic|validate|duplicate)\b", "change_control_flow"),
    )
    return [
        category for pattern, category in hints if re.search(pattern, text, re.I)
    ] or ["unspecified_change"]


def _terms(text):
    return re.findall(r"[a-z0-9]+", re.sub(r"([a-z])([A-Z])", r"\1 \2", text).lower())


def localize(graph, intent, limit=10):
    """BM25 over pinned symbol names and paths with deterministic tie breaking."""
    query = set(_terms(intent))
    symbols = [
        node
        for node in graph["nodes"]
        if node["kind"] in ("class", "function", "test")
        and (
            "test" in query
            or (
                node["kind"] != "test"
                and not re.search(
                    r"(^|/)tests?(/|$)|(^|/)test_[^/]*\.py$|_test\.py$", node["path"]
                )
            )
        )
    ]
    if not symbols or not query:
        return []
    names = [
        node.get("qualified_name")
        or node.get("name")
        or re.sub(r"@\d+(?=::|$)", "", node["id"][len(node["path"]) + 2 :])
        for node in symbols
    ]
    terms = [
        Counter(_terms(name) * 2 + _terms(node["path"]))
        for name, node in zip(names, symbols)
    ]
    frequencies = Counter(term for bag in terms for term in bag if term in query)
    mean_length = sum(sum(bag.values()) for bag in terms) / len(terms)
    ranked = []
    for node, name, bag in zip(symbols, names, terms):
        factor = 1.2 * (0.25 + 0.75 * (sum(bag.values()) / mean_length))
        score = sum(
            math.log1p(
                (len(terms) - frequencies[term] + 0.5) / (frequencies[term] + 0.5)
            )
            * bag[term]
            * 2.2
            / (bag[term] + factor)
            for term in sorted(query)
            if bag[term]
        )
        if score:
            ranked.append(
                {
                    "path": node["path"],
                    "symbol": name,
                    "kind": node["kind"],
                    "start": node.get("start"),
                    "end": node.get("end"),
                    "score": score,
                }
            )
    return sorted(
        ranked,
        key=lambda row: (-row["score"], row["path"], row["symbol"], row["start"] or 0),
    )[:limit]
