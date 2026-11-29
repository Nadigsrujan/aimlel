import ast
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from v3 import fallback
from v3.changes import definitions

VALID = """class Box:
    @property
    def size(self):
        return 1

    class Inner:
        def walk(self):
            pass


@decorator(1)
def top():
    def nested():
        return 2
    return nested
"""


class FallbackTests(unittest.TestCase):
    def test_names_and_kinds_match_the_standard_parser_on_valid_code(self):
        found, errors = fallback.definitions(VALID)
        expected, _ = definitions(ast.parse(VALID))
        self.assertEqual(errors, [])
        self.assertEqual(
            {name: row["kind"] for name, row in found.items()},
            {name: kind for name, (kind, _) in expected.items()},
        )
        self.assertTrue(all(row["confidence"] == "recovered" for row in found.values()))
        self.assertEqual(found["top"]["span"], [12, 15])  # same as ast: the def line

    def test_error_regions_are_partial_and_the_rest_is_recovered(self):
        found, errors = fallback.definitions("def ok():\n    return 1\n\ndef bad(:\n    return\n")
        self.assertEqual(found["ok"]["confidence"], "recovered")
        self.assertTrue(errors)
        self.assertTrue(all(row["parser"] == fallback.PARSER for row in found.values()))

    def test_duplicates_are_dropped_like_the_standard_parser(self):
        found, _ = fallback.definitions("def a():\n    pass\n\ndef a():\n    return 1\n\ndef b():\n    pass\n")
        self.assertEqual(set(found), {"b"})

    def test_body_digest_ignores_whitespace_but_not_names(self):
        one, _ = fallback.definitions("def a(x):\n    return x\n")
        two, _ = fallback.definitions("def a(x):\n        return  x\n")
        three, _ = fallback.definitions("def b(x):\n    return x\n")
        self.assertEqual(one["a"]["digest"], two["a"]["digest"])
        self.assertEqual(one["a"]["shape"], three["b"]["shape"])


if __name__ == "__main__":
    unittest.main()
