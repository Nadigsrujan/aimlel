import test from "node:test";
import assert from "node:assert/strict";
import { diffMarks, diffMatches, diffRows } from "./diff.js";

const diff = {
  repo: "org/repo",
  base_revision: "a".repeat(40),
  patch_sha256: "b".repeat(64),
  files: [
    { path: "pkg/a.py", status: "modified" },
    { path: "pkg/new.py", status: "added" },
  ],
  symbols: {
    added: [{ path: "pkg/new.py", symbol: "fresh", kind: "function" }],
    removed: [],
    changed: [
      { path: "pkg/a.py", symbol: "broken", kind: "function", confidence: "partial" },
    ],
  },
  edges: { added: [], removed: [] },
  broken_references: [],
  rename_candidates: [],
  unparsed: [
    { path: "pkg/a.py", side: "after", error: "invalid syntax", fallback: "tree-sitter-python 0.23.6" },
  ],
};

test("fallback confidence and syntax errors appear in the accessible rows", () => {
  const rows = diffRows(diff);
  const changed = rows.find((row) => row.text.startsWith("broken"));
  assert.match(changed.text, /error-tolerant parse, partial/);
  const error = rows.find((row) => row.group === "Syntax error");
  assert.equal(error.path, "pkg/a.py");
  assert.match(error.change, /tree-sitter/);
  assert.ok(!rows.find((row) => row.text.startsWith("fresh")).text.includes("error-tolerant"));
});

test("marks and stale-diff guard", () => {
  const { base, patched } = diffMarks(diff);
  assert.equal(base.get("pkg/a.py"), "changed");
  assert.equal(patched.get("pkg/new.py"), "added");
  const forecast = { repo: "org/repo", revision: "a".repeat(40), patch_sha256: "b".repeat(64) };
  assert.ok(diffMatches(diff, forecast));
  assert.ok(!diffMatches(diff, { ...forecast, patch_sha256: "c".repeat(64) }));
});
