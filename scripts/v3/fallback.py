"""Error-tolerant definitions for Python that the standard parser rejects.

`ast.parse` fails on a whole module for one syntax error, which would leave a
patched file with no symbols at all. Tree-sitter recovers around the error, so
definitions outside the broken region can still be compared. Every result is
labelled with a confidence:

* ``recovered``: the definition's own subtree has no syntax error, so its
  name, kind and span are reliable; its body digest compares source text
  rather than the standard syntax tree;
* ``partial``: the definition contains or touches an error region, so only
  its name and approximate span are known.

Names and kinds follow ``changes.definitions``: ``Outer::inner`` qualified
names, ``class``/``method``/``function`` kinds, and duplicate names dropped.
"""

from functools import lru_cache
from hashlib import sha256
import re

from tree_sitter import Language, Parser
import tree_sitter_python

PARSER = "tree-sitter-python 0.23.6"
_SPACE = re.compile(rb"\s+")


@lru_cache(maxsize=1)
def _parser():
    return Parser(Language(tree_sitter_python.language()))


def _digest(data):
    return sha256(_SPACE.sub(b" ", data).strip()).hexdigest()


def _definition(node):
    if node.type == "decorated_definition":
        inner = node.child_by_field_name("definition")
        return inner if inner is not None and inner.type in ("function_definition", "class_definition") else None
    return node if node.type in ("function_definition", "class_definition") else None


def definitions(text):
    """Return ({name: row}, error_lines) for possibly invalid Python source."""
    data = text.encode("utf-8")
    tree = _parser().parse(data)
    found, duplicate = {}, set()
    errors = []

    def walk(node, parent="", in_class=False):
        for child in node.children:
            if child.type == "ERROR" or child.is_missing:
                errors.append([child.start_point[0] + 1, child.end_point[0] + 1])
            target = _definition(child)
            if target is None:
                walk(child, parent, in_class)
                continue
            name_node = target.child_by_field_name("name")
            if name_node is None:
                walk(child, parent, in_class)
                continue
            short = data[name_node.start_byte:name_node.end_byte].decode("utf-8", "replace")
            name = parent + "::" + short if parent else short
            is_class = target.type == "class_definition"
            kind = "class" if is_class else ("method" if in_class else "function")
            body = data[target.start_byte:target.end_byte]
            unnamed = data[target.start_byte:name_node.start_byte] + data[name_node.end_byte:target.end_byte]
            if name in found:
                duplicate.add(name)
            found[name] = {
                "kind": kind,
                "span": [target.start_point[0] + 1, target.end_point[0] + 1],
                "digest": _digest(body),
                "shape": _digest(unnamed),
                "confidence": "partial" if target.has_error else "recovered",
                "parser": PARSER,
            }
            walk(target, name, is_class)

    walk(tree.root_node)
    if tree.root_node.has_error and not errors:
        errors.append([tree.root_node.start_point[0] + 1, tree.root_node.end_point[0] + 1])
    return {k: v for k, v in found.items() if k not in duplicate}, errors
