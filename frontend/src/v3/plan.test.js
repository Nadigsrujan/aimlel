import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildPlan,
  escapeHtml,
  runtimeStatus,
  toHtml,
  toJson,
  toMarkdown,
} from "./plan.js";
import { diffMarks, diffMatches, diffRows } from "./diff.js";

const fixture = JSON.parse(
  readFileSync(new URL("../../../artifacts/v3/runtime-fixture.json", import.meta.url)),
);

function forecast(overrides = {}) {
  return {
    repo: fixture.repo,
    revision: fixture.verification.revision,
    seed: "pricing.py",
    patch_sha256: fixture.patch_sha256,
    model: { ranker: "change-ltr", model_sha256: "m".repeat(64) },
    baseline_model: { ranker: "lambda-mart-v2" },
    events: [
      {
        path: "pricing.py",
        symbol: "bulk_price",
        categories: ["return_expression_change"],
        provenance: "ast_observed",
        confidence: "observed",
      },
    ],
    candidates: [
      {
        path: "test_pricing.py",
        score: 1.2,
        evidence: { import_path: ["pricing.py", "test_pricing.py"], past_commits: ["abc"] },
        model_explanation: {
          features: [
            { name: "cochange_jaccard", value: 0.2, contribution: 0.5 },
            { name: "recency", value: 0.5, contribution: -0.1 },
          ],
        },
      },
    ],
    symbol_ranking: {
      status: "pilot",
      candidates: [{ path: "pricing.py", symbol: "<b>bulk</b>", score: 0.4 }],
    },
    test_files: [{ path: "test_pricing.py" }],
    ...overrides,
  };
}

const job = {
  job: "j".repeat(32),
  status: "processed",
  repo: fixture.repo,
  patch_sha256: fixture.patch_sha256,
  attempt: 1,
  result: {
    ...fixture.verification,
    failure_classes: {
      patched: {
        "test_pricing.py::test_bulk_price": "assertion",
        "test_pricing.py::test_existing_failure": "assertion",
        "test_pricing.py::test_unrelated": "passed",
      },
    },
  },
};
const budget = { ...fixture.plan, job: job.job, basis: "parent" };

test("all three formats agree on a controlled verified patch", () => {
  const plan = buildPlan({ forecast: forecast(), job, budget });
  assert.equal(plan.runtime.state, "attached");
  const markdown = toMarkdown(plan);
  const html = toHtml(plan);
  const json = JSON.parse(toJson(plan));
  for (const text of [
    "newly failed: test_pricing.py::test_bulk_price",
    "already failed: test_pricing.py::test_existing_failure",
    "selected test_pricing.py::test_bulk_price",
    "covered 1/1 changed lines",
    "omitted test_pricing.py::test_unrelated, test_pricing.py::test_existing_failure",
    "Job " + job.job,
  ]) {
    assert.ok(markdown.includes(text), "markdown lacks " + text);
    assert.ok(html.includes(escapeHtml(text)), "html lacks " + text);
  }
  assert.deepEqual(json.runtime.outcomes.newly_failed, [
    "test_pricing.py::test_bulk_price",
  ]);
  assert.deepEqual(json.runtime.budget.selected, ["test_pricing.py::test_bulk_price"]);
  assert.equal(json.runtime.budget.estimated_seconds, fixture.plan.estimated_seconds);
  assert.equal(json.ranked_files[0].label, "prediction");
  assert.equal(json.runtime.label, "observed");
});

test("a different patch drops stale runtime evidence", () => {
  const other = forecast({ patch_sha256: "e".repeat(64) });
  const plan = buildPlan({ forecast: other, job, budget });
  assert.equal(plan.runtime.state, "mismatched");
  assert.equal(plan.runtime.outcomes, undefined);
  assert.ok(!toMarkdown(plan).includes("test_bulk_price: "));
  assert.ok(toMarkdown(plan).includes("patch digest"));
  assert.equal(
    runtimeStatus(forecast({ revision: "f".repeat(40) }), job).state,
    "mismatched",
  );
});

test("budget from another job is not attached", () => {
  const plan = buildPlan({ forecast: forecast(), job, budget: { ...budget, job: "x" } });
  assert.equal(plan.runtime.budget, null);
});

test("a hypothetical change still exports", () => {
  const plan = buildPlan({ forecast: forecast({ patch_sha256: null }), job: null });
  assert.equal(plan.runtime.state, "hypothetical");
  assert.ok(toMarkdown(plan).includes("Ranked files (prediction)"));
  assert.ok(toHtml(plan).startsWith("<!doctype html>"));
});

test("missing or failed observations are explicit", () => {
  assert.equal(runtimeStatus(forecast(), null).state, "not_run");
  assert.equal(
    runtimeStatus(forecast(), { ...job, status: "failed", error: "timeout" }).state,
    "failed",
  );
});

test("user text is escaped in HTML", () => {
  const html = toHtml(buildPlan({ forecast: forecast(), job: null }));
  assert.ok(html.includes("&lt;b&gt;bulk&lt;/b&gt;"));
  assert.ok(!html.includes("<b>bulk</b>"));
});

test("graph diff marks and staleness", () => {
  const diff = {
    repo: "r",
    base_revision: "a",
    patch_sha256: "p",
    files: [
      { path: "x.py", status: "modified" },
      { path: "y.py", status: "added" },
      { path: "z.py", status: "deleted" },
    ],
    symbols: { added: [], removed: [], changed: [] },
    edges: { added: [], removed: [] },
    broken_references: [],
    rename_candidates: [{ path: "x.py", removed: "a", added: "b" }],
  };
  const marks = diffMarks(diff);
  assert.equal(marks.base.get("z.py"), "removed");
  assert.equal(marks.patched.get("y.py"), "added");
  assert.equal(marks.patched.get("x.py"), "changed");
  assert.ok(diffMatches(diff, { repo: "r", revision: "a", patch_sha256: "p" }));
  assert.ok(!diffMatches(diff, { repo: "r", revision: "a", patch_sha256: "q" }));
  assert.ok(diffRows(diff).some((row) => row.group === "Possible rename"));
});
