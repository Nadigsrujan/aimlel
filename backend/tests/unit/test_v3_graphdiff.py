from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "backend/src")]

from neural_cartographer.ingest.pipeline import extract
from v3 import graphdiff, patches

REVISION = "b" * 40


class Repo:
    repo = "fixture/graph"
    revision = REVISION
    files = {
        "pkg/service.py": "def route(value):\n    return value\n\n\ndef legacy():\n    return 0\n",
        "pkg/caller.py": "from pkg.service import route\n\n\ndef caller():\n    return route(1)\n",
        "pkg/empty.py": "",
    }

    def source(self, path, missing_ok=False):
        return self.files.get(path) if missing_ok else self.files[path]

    def sources(self, paths):
        return ((path, self.files[path]) for path in sorted(set(paths)) if path in self.files)

    def graph(self):
        nodes, edges = [], []
        for path, text in sorted(self.files.items()):
            n, e, _ = extract(path, text)
            nodes += n
            edges += e
        return {"revision": REVISION, "nodes": nodes, "edges": edges}


CONTROLLED = chr(10).join([
    '--- a/pkg/service.py',
    '+++ b/pkg/service.py',
    '@@ -1,6 +1,6 @@',
    ' def route(value):',
    '     return value',
    ' ',
    ' ',
    '-def legacy():',
    '-    return 0',
    '+def helper():',
    '+    return 2',
    '--- a/pkg/caller.py',
    '+++ b/pkg/caller.py',
    '@@ -1,5 +1,5 @@',
    '-from pkg.service import route',
    '+from pkg.service import helper',
    ' ',
    ' ',
    ' def caller():',
    '-    return route(1)',
    '+    return helper()',
    "",
])


class GraphDiffTests(unittest.TestCase):
    def test_controlled_patch_reports_definitions_and_cross_file_edges(self):
        calls = []

        def status():
            calls.append(1)
            return b"clean"

        result = graphdiff.diff(Repo(), CONTROLLED, status)
        symbols = result["symbols"]
        self.assertEqual([row["symbol"] for row in symbols["added"]], ["helper"])
        self.assertEqual([row["symbol"] for row in symbols["removed"]], ["legacy"])
        self.assertEqual([row["symbol"] for row in symbols["changed"]], ["caller"])
        added = [(e["source"]["symbol"], e["relation"], e["target"]["symbol"], e["cross_file"]) for e in result["edges"]["added"]]
        removed = [(e["source"]["symbol"], e["relation"], e["target"]["symbol"], e["cross_file"]) for e in result["edges"]["removed"]]
        self.assertIn(("caller", "CALLS", "helper", True), added)
        self.assertIn(("caller", "CALLS", "route", True), removed)
        self.assertEqual(result["base_revision"], REVISION)
        self.assertNotEqual(result["identity"]["patched"], result["identity"]["base"])
        self.assertIn(result["patch_sha256"], result["identity"]["patched"])
        self.assertTrue(result["clone_unchanged"])
        self.assertEqual(len(calls), 2)
        patched_paths = {n["path"] for n in result["patched_graph"]["nodes"] if n["kind"] == "function"}
        self.assertIn("pkg/service.py", patched_paths)

    def test_syntax_error_uses_the_labelled_tree_sitter_fallback(self):
        patch = chr(10).join([
            "--- a/pkg/service.py",
            "+++ b/pkg/service.py",
            "@@ -1,6 +1,9 @@",
            " def route(value):",
            "     return value",
            " ",
            " ",
            " def legacy():",
            "-    return 0",
            "+    return (",
            "+",
            "+def added():",
            "+    return 3",
            "",
        ])
        result = graphdiff.diff(Repo(), patch)
        unparsed = result["unparsed"][0]
        self.assertEqual((unparsed["path"], unparsed["side"]), ("pkg/service.py", "after"))
        self.assertTrue(unparsed["fallback"].startswith("tree-sitter"))
        self.assertTrue(unparsed["error_lines"]["after"])
        self.assertEqual(unparsed["error_lines"]["before"], [])
        # route is outside the error region and is unchanged, so it is not reported.
        changed = {row["symbol"]: row for row in result["symbols"]["changed"]}
        self.assertNotIn("route", changed)
        self.assertEqual(changed["legacy"]["confidence"], "partial")

    def test_same_body_under_a_new_name_is_only_a_rename_candidate(self):
        patch = "--- a/pkg/service.py\n+++ b/pkg/service.py\n@@ -1,2 +1,2 @@\n-def route(value):\n+def handle(value):\n     return value\n"
        result = graphdiff.diff(Repo(), patch)
        self.assertEqual([r["symbol"] for r in result["symbols"]["removed"]], ["route"])
        self.assertEqual([r["symbol"] for r in result["symbols"]["added"]], ["handle"])
        self.assertEqual(result["rename_candidates"][0]["identity"], "unresolved")
        self.assertIsNone(result["clone_unchanged"])

    def test_malformed_context_has_its_own_code(self):
        broken = CONTROLLED.replace("-def legacy():", "-def legacy_old():")
        with self.assertRaises(patches.PatchError) as raised:
            graphdiff.diff(Repo(), broken)
        self.assertEqual(raised.exception.code, "malformed_context")

    def test_file_rename_identity_is_unresolved(self):
        renamed = "--- a/pkg/service.py\n+++ b/pkg/routes.py\n@@ -1,2 +1,2 @@\n def route(value):\n-    return value\n+    return 1\n"
        with self.assertRaises(patches.PatchError) as raised:
            patches.entries(Repo(), renamed)
        self.assertEqual(raised.exception.code, "rename_unresolved")
        pure = "diff --git a/pkg/service.py b/pkg/routes.py\nsimilarity index 100%\nrename from pkg/service.py\nrename to pkg/routes.py\n"
        with self.assertRaises(patches.PatchError) as raised:
            patches.entries(Repo(), pure)
        self.assertEqual(raised.exception.code, "rename_unresolved")

    def test_empty_deleted_and_added_files_stay_distinct(self):
        emptied = "--- a/pkg/caller.py\n+++ b/pkg/caller.py\n@@ -1,5 +0,0 @@\n-from pkg.service import route\n-\n-\n-def caller():\n-    return route(1)\n"
        deleted = emptied.replace("+++ b/pkg/caller.py", "+++ /dev/null")
        added_empty = "diff --git a/pkg/new.py b/pkg/new.py\nnew file mode 100644\nindex 0000000..e69de29\n"
        deleted_empty = "diff --git a/pkg/empty.py b/pkg/empty.py\ndeleted file mode 100644\nindex e69de29..0000000\n"
        statuses = {}
        for name, patch in (("emptied", emptied), ("deleted", deleted), ("added", added_empty), ("deleted_empty", deleted_empty)):
            result = graphdiff.diff(Repo(), patch)
            statuses[name] = result["files"][0]["status"]
            if name == "deleted":
                self.assertIn("pkg/caller.py", result["file_nodes"]["removed"])
            if name == "emptied":
                self.assertNotIn("pkg/caller.py", result["file_nodes"]["removed"])
            if name == "added":
                self.assertEqual(result["file_nodes"]["added"], ["pkg/new.py"])
        self.assertEqual(statuses, {"emptied": "emptied", "deleted": "deleted", "added": "added", "deleted_empty": "deleted"})

    def test_compatibility_view_is_unchanged(self):
        value = patches.sources(Repo(), CONTROLLED)
        self.assertEqual(set(value), {"pkg/service.py", "pkg/caller.py"})
        self.assertTrue(value["pkg/caller.py"][1].endswith("return helper()\n"))


if __name__ == "__main__":
    unittest.main()
