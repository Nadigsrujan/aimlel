// Ready-made inputs so every page can be run with one click.
// Flask is the best demo project: it is indexed, mid-sized (83 Python files) and well known.
import { api } from "./api/client.js";

export const DEMO_REPO = "pallets/flask";

// Hand-picked examples for known projects. Each was checked to give a clear result.
const KNOWN = {
  "pallets/flask": {
    seed: "src/flask/blueprints.py",
    failing: "tests/test_blueprints.py",
    symbol: "Blueprint::__init__",
  },
};

const isTest = (p) => /(^|\/)(tests?|testing)\//.test(p) || /(^|\/)test_[^/]*\.py$|_test\.py$/.test(p);
const isNoise = (p) => /(^|\/)(docs|examples?|scripts|benchmarks?)\//.test(p) || /(__init__|conftest|setup|conf)\.py$/.test(p);

// Picks a typical source file and a matching test when the project is not in KNOWN.
export function pickDefaults(repo, files) {
  const known = KNOWN[repo];
  if (known && files.includes(known.seed)) {
    return { ...known, failing: files.includes(known.failing) ? known.failing : pickTest(files, known.seed) };
  }
  const source = files.filter((p) => !isTest(p) && !isNoise(p));
  // Prefer a file that has a test named after it: the forecast and reverse mode both have something to find.
  const withTest = source.find((p) => files.some((t) => isTest(t) && t.endsWith("test_" + p.split("/").pop())));
  const seed = withTest || source[Math.floor(source.length / 2)] || files[0] || "";
  return { seed, failing: pickTest(files, seed), symbol: "" };
}

function pickTest(files, seed) {
  const name = seed.split("/").pop();
  const tests = files.filter(isTest);
  return tests.find((t) => t.endsWith("test_" + name)) || tests[0] || "";
}

const cache = new Map();
export function demoDefaults(repo) {
  if (!repo) return Promise.resolve({ seed: "", failing: "", symbol: "" });
  if (!cache.has(repo)) {
    cache.set(
      repo,
      api(`/api/v5/files?repo=${encodeURIComponent(repo)}&query=&limit=2000`)
        .then((v) => pickDefaults(repo, v.files || []))
        .catch(() => {
          cache.delete(repo);
          return { seed: KNOWN[repo]?.seed || "", failing: KNOWN[repo]?.failing || "", symbol: "" };
        }),
    );
  }
  return cache.get(repo);
}

// A small, real-looking diff for the "Check a change" page: one edited line in the seed file.
export function samplePatch(seed) {
  if (!seed) return "";
  return [
    `diff --git a/${seed} b/${seed}`,
    `--- a/${seed}`,
    `+++ b/${seed}`,
    "@@ -1,3 +1,4 @@",
    " from __future__ import annotations",
    "+# Example edit: replace this diff with the output of `git diff`.",
    " ",
    " import os",
    "",
  ].join("\n");
}
