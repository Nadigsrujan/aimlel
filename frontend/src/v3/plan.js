// One inspection-plan structure, rendered three ways (JSON, Markdown, HTML),
// so every export says the same thing.

const readable = (value) => String(value).replaceAll("_", " ");

/**
 * Decide whether runtime observations belong to this forecast. They attach
 * only when repository, revision and exact patch digest all match.
 */
export function runtimeStatus(forecast, job) {
  if (!forecast?.patch_sha256)
    return {
      state: "hypothetical",
      reason:
        "This forecast has no concrete patch, so no runtime evidence applies.",
    };
  if (!job)
    return {
      state: "not_run",
      reason: "No verification has been run for this patch.",
    };
  if (job.status !== "processed")
    return {
      state: job.status === "failed" ? "failed" : "pending",
      reason:
        job.status === "failed"
          ? "Verification failed: " + (job.error || "unknown error")
          : "Verification is " + job.status + ".",
    };
  const mismatch = [];
  if (job.repo !== forecast.repo) mismatch.push("repository");
  if (job.result?.revision !== forecast.revision) mismatch.push("revision");
  if (job.patch_sha256 !== forecast.patch_sha256) mismatch.push("patch digest");
  if (mismatch.length)
    return {
      state: "mismatched",
      reason:
        "The saved verification differs in " +
        mismatch.join(", ") +
        ", so its evidence is omitted.",
    };
  return { state: "attached", reason: "Observed for this exact patch." };
}

function bound(item, job) {
  return item && job && item.job === job.job ? item : null;
}

export function buildPlan({ forecast, job, budget, orderings, stability }) {
  const runtime = runtimeStatus(forecast, job);
  const attached = runtime.state === "attached";
  const result = attached ? job.result : null;
  const planned = attached ? bound(budget, job) : null;
  const compared = attached ? bound(orderings, job) : null;
  const stable = attached ? bound(stability, job) : null;
  const symbols =
    forecast.symbol_ranking?.status && forecast.symbol_ranking.candidates
      ? forecast.symbol_ranking.candidates
      : [];
  return {
    schema_version: "inspection-plan-v1",
    identity: {
      repo: forecast.repo,
      revision: forecast.revision,
      seed: forecast.seed,
      patch_sha256: forecast.patch_sha256 || null,
      change_kind: forecast.patch_sha256
        ? "concrete patch"
        : "hypothetical or in-memory change",
      model: forecast.model.ranker,
      model_sha256: forecast.model.model_sha256,
      baseline_model: forecast.baseline_model?.ranker || null,
    },
    change_summary: forecast.events.map((event) => ({
      path: event.path,
      symbol: event.symbol || null,
      categories: event.categories.map(readable),
      provenance: readable(event.provenance),
      confidence: readable(event.confidence),
    })),
    ranked_files: forecast.candidates.map((row, i) => ({
      rank: i + 1,
      path: row.path,
      score: row.score,
      calibrated_probability: row.calibrated_probability ?? null,
      label: "prediction",
      resolved_path: row.evidence?.import_path || [],
      past_commits: row.evidence?.past_commits || [],
      decayed_cochange: row.temporal?.decayed_cochange ?? null,
      top_contributions: (row.model_explanation?.features || [])
        .filter((item) => item.contribution)
        .sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution))
        .slice(0, 3)
        .map((item) => ({
          input: item.name,
          value: item.value,
          contribution: item.contribution,
        })),
    })),
    ranked_symbols: symbols.slice(0, 10).map((row, i) => ({
      rank: i + 1,
      path: row.path,
      symbol: row.symbol,
      score: row.score,
      label: "prediction",
    })),
    recommended_tests: {
      file_level: forecast.test_files.map((row) => row.path),
      label:
        "File-level suggestions from the ranking; not executed test identities.",
    },
    runtime: {
      state: runtime.state,
      reason: runtime.reason,
      ...(result
        ? {
            job: job.job,
            attempt: job.attempt || 1,
            source: result.source,
            label: "observed",
            executed_tests: result.executed_tests || [
              ...new Set(result.patched.map((row) => row.test)),
            ],
            outcomes: result.outcomes,
            failure_classes: result.failure_classes?.patched || null,
            covered_symbols: (result.coverage_graph?.patched?.links || []).map(
              (link) => ({
                test: link.test,
                path: link.path,
                symbol: link.symbol,
                lines: link.lines,
              }),
            ),
            constraints:
              "Counts apply only to the executed cases. Coverage was measured in isolated containers without network access.",
            budget: planned && {
              basis: planned.basis || "parent",
              basis_description: planned.basis_description || null,
              seconds: planned.budget_seconds,
              estimated_seconds: planned.estimated_seconds,
              selected: planned.selected.map((row) => row.test),
              omitted: planned.excluded,
              covered_lines: planned.covered_changed_lines,
              eligible_lines: planned.eligible_changed_lines,
              method: planned.method,
            },
            orderings:
              compared &&
              compared.orderings.map((row) => ({
                ordering: row.ordering,
                time_to_first_failure: row.time_to_first_failure,
                missed_failures: row.missed_failures,
                apfd: row.apfd,
                apfd_c: row.apfd_c,
              })),
            stability: stable && stable.stability.patched,
          }
        : {}),
    },
    limitations: [
      forecast.calibration
        ? "Raw scores are not probabilities. The calibrated co-edit chance for the top 10 comes from " +
          forecast.calibration.source +
          "; it estimates historical co-editing, not test failure."
        : "Scores order files for inspection; they are not probabilities.",
      "Rankings were trained on historical co-edits, not on test failures.",
      "Static links are resolved conservatively; dynamic dispatch is missed.",
      ...(attached
        ? []
        : ["No observed runtime evidence is included in this plan."]),
    ],
  };
}

const fmt = (value, digits = 3) =>
  typeof value === "number" ? value.toFixed(digits) : value ?? "n/a";

/** Plain sections shared by the Markdown and HTML renderers. */
export function sections(plan) {
  const id = plan.identity;
  const r = plan.runtime;
  const out = [
    {
      title: "Identity",
      items: [
        "Repository " + id.repo + " at " + id.revision,
        "Starting file " + id.seed,
        "Change " + id.change_kind + (id.patch_sha256 ? " · patch " + id.patch_sha256 : ""),
        "Model " + id.model + " · " + id.model_sha256,
      ],
    },
    {
      title: "Change summary",
      items: plan.change_summary.map(
        (e) =>
          e.path +
          (e.symbol ? " " + e.symbol : "") +
          " · " +
          e.categories.join(", ") +
          " · " +
          e.provenance +
          " (" +
          e.confidence +
          ")",
      ),
    },
    {
      title: "Ranked files (prediction)",
      items: plan.ranked_files.map(
        (f) =>
          f.rank +
          ". " +
          f.path +
          " · score " +
          fmt(f.score) +
          (f.calibrated_probability === null || f.calibrated_probability === undefined
            ? ""
            : " · calibrated co-edit chance " + Math.round(100 * f.calibrated_probability) + "%") +
          " · path " +
          (f.resolved_path.join(" → ") || "none resolved") +
          " · " +
          f.past_commits.length +
          " earlier shared commits" +
          (f.top_contributions.length
            ? " · top inputs " +
              f.top_contributions
                .map((c) => c.input + " " + (c.contribution > 0 ? "+" : "") + fmt(c.contribution))
                .join(", ")
            : ""),
      ),
    },
    {
      title: "Ranked symbols (prediction)",
      items: plan.ranked_symbols.length
        ? plan.ranked_symbols.map(
            (s) => s.rank + ". " + s.symbol + " · " + s.path + " · score " + fmt(s.score),
          )
        : ["Symbol ranking unavailable for this forecast."],
    },
    {
      title: "Recommended tests",
      items: [
        plan.recommended_tests.label,
        ...plan.recommended_tests.file_level.map((p) => "File: " + p),
      ],
    },
    {
      title: "Runtime evidence (observed)",
      items: [r.reason],
    },
  ];
  if (r.state === "attached") {
    const runtime = out[out.length - 1].items;
    runtime.push("Job " + r.job + " · attempt " + r.attempt + " · " + r.source);
    runtime.push("Executed tests: " + r.executed_tests.join(", "));
    for (const [kind, tests] of Object.entries(r.outcomes))
      if (tests.length) runtime.push(readable(kind) + ": " + tests.join(", "));
    if (r.failure_classes)
      runtime.push(
        "Outcome classes: " +
          Object.entries(r.failure_classes)
            .map(([test, kind]) => test + " " + kind)
            .join(", "),
      );
    for (const link of r.covered_symbols.slice(0, 20))
      runtime.push(
        "Coverage: " + link.test + " covers " + link.symbol + " · " + link.path + " lines " + link.lines.join(", "),
      );
    if (r.budget)
      runtime.push(
        "Budget " + r.budget.seconds + " s (" + r.budget.basis + "): selected " +
          (r.budget.selected.join(", ") || "none") + " · estimated " +
          fmt(r.budget.estimated_seconds, 2) + " s · covered " +
          r.budget.covered_lines + "/" + r.budget.eligible_lines +
          " changed lines · omitted " + (r.budget.omitted.join(", ") || "none"),
      );
    if (r.orderings)
      for (const o of r.orderings)
        runtime.push(
          "Ordering " + o.ordering + ": first failure at " + fmt(o.time_to_first_failure, 2) +
            " s · missed " + (o.missed_failures.join(", ") || "none") +
            " · APFD " + fmt(o.apfd) + " · APFDc " + fmt(o.apfd_c),
        );
    if (r.stability)
      runtime.push(
        "Repeated runs: " +
          Object.entries(r.stability)
            .map(([test, s]) => test + " " + s.verdict)
            .join(", "),
      );
    runtime.push(r.constraints);
  }
  out.push({ title: "Limitations", items: plan.limitations });
  return out;
}

export function toMarkdown(plan) {
  return (
    ["# Change inspection plan", ""]
      .concat(
        sections(plan).flatMap((s) => [
          "## " + s.title,
          ...s.items.map((item) => "- " + item),
          "",
        ]),
      )
      .join("\n")
  );
}

export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function toHtml(plan) {
  const body = sections(plan)
    .map(
      (s) =>
        "<h2>" + escapeHtml(s.title) + "</h2><ul>" +
        s.items.map((item) => "<li>" + escapeHtml(item) + "</li>").join("") +
        "</ul>",
    )
    .join("");
  return (
    "<!doctype html><html lang=en><meta charset=utf-8><title>Change inspection plan</title>" +
    "<style>body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}li{margin:.2rem 0}</style>" +
    "<h1>Change inspection plan</h1>" + body + "</html>"
  );
}

export function toJson(plan) {
  return JSON.stringify(plan, null, 2);
}
