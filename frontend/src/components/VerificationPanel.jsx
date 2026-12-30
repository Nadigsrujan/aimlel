import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";

const fmt = (value, digits = 2) =>
  typeof value === "number" ? value.toFixed(digits) : "n/a";

function CoverageMatrix({ links, executed }) {
  const [focus, setFocus] = useState("");
  const symbols = useMemo(() => {
    const seen = new Map();
    for (const link of links) {
      const key = link.path + "::" + link.symbol;
      if (!seen.has(key)) seen.set(key, { key, ...link, tests: new Set() });
      seen.get(key).tests.add(link.test);
    }
    return [...seen.values()].slice(0, 14);
  }, [links]);
  const cell = new Map(
    links.map((link) => [link.test + "|" + link.path + "::" + link.symbol, link]),
  );
  if (!symbols.length) return <p>No measured lines fell inside a definition.</p>;
  return (
    <div className="v3-table">
      <table>
        <caption>
          Observed lines per executed test and definition. Overlap marks
          definitions covered by more than one test.
        </caption>
        <thead>
          <tr>
            <th>Executed test</th>
            {symbols.map((s) => (
              <th key={s.key} scope="col">
                {s.symbol}
                <small> · {s.path}</small>
                {s.tests.size > 1 && <small> · overlap</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {executed.map((test) => (
            <tr key={test} className={focus === test ? "v3-row-focus" : ""}>
              <th scope="row">
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={focus === test}
                  onClick={() => setFocus(focus === test ? "" : test)}
                >
                  {test}
                </button>
              </th>
              {symbols.map((s) => {
                const link = cell.get(test + "|" + s.key);
                return (
                  <td key={s.key} title={link?.lines.join(", ")}>
                    {link ? link.lines.length + " lines" : "—"}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function VerificationPanel({
  repo,
  revision,
  patch,
  forecast,
  onOverlay,
  onEvidence,
}) {
  const [ready, setReady] = useState(null);
  const [ids, setIds] = useState("");
  const [approvedPatch, setApprovedPatch] = useState("");
  const [job, setJob] = useState(null);
  const [seconds, setSeconds] = useState(30);
  const [basis, setBasis] = useState("parent");
  const [plan, setPlan] = useState(null);
  const [orderings, setOrderings] = useState(null);
  const [stability, setStability] = useState(null);
  const [retryApproved, setRetryApproved] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const active = ["running", "cancelling"].includes(job?.status);
  const approved = Boolean(patch && approvedPatch === patch);
  const observed = job?.status === "processed" ? job.result : null;
  const stale = Boolean(job?.patch && job.patch !== patch);
  const matched =
    forecast?.patch_sha256 &&
    forecast.patch_sha256 === job?.patch_sha256 &&
    forecast.revision === observed?.revision
      ? forecast
      : null;
  const flaggedFiles = new Set(matched?.test_files.map((row) => row.path));
  const links = observed?.coverage_graph?.patched?.links || [];
  const executed = observed
    ? observed.executed_tests || [...new Set(observed.patched.map((r) => r.test))]
    : [];
  const classes = observed?.failure_classes?.patched || {};
  const coveragePaths = observed
    ? [
        ...new Set(
          observed.patched.flatMap((row) =>
            Object.entries(row.coverage || {})
              .filter(([, lines]) => lines.length)
              .map(([path]) => path),
          ),
        ),
      ]
    : [];

  useEffect(() => {
    onEvidence?.({ job, budget: plan, orderings, stability });
  }, [job, plan, orderings, stability]);

  useEffect(() => {
    let alive = true;
    api("/api/v3/runtime/status")
      .then((data) => alive && setReady(data))
      .catch((reason) => alive && setError(reason.message));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const timer = setInterval(() => {
      api("/api/v3/runtime/jobs/" + job.job)
        .then((value) => alive && setJob(value))
        .catch((reason) => alive && setError(reason.message));
    }, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [active, job?.job]);

  useEffect(() => {
    if (job?.status !== "processed" || !(job.attempt > 1 || job.retry_of))
      return;
    api("/api/v3/runtime/jobs/" + job.job + "/stability")
      .then((value) => setStability(value))
      .catch((reason) => setError(reason.message));
  }, [job?.status, job?.job]);

  function reset(value) {
    setJob(value);
    setPlan(null);
    setOrderings(null);
    if (!value?.retry_of) setStability(null);
  }

  async function start() {
    setSubmitting(true);
    setError("");
    try {
      const tests = ids
        .split(/\r?\n/)
        .map((text) => text.trim())
        .filter(Boolean);
      reset(
        await api("/api/v3/runtime/verify", {
          repo,
          revision,
          patch,
          tests,
          approved,
        }),
      );
      setApprovedPatch("");
    } catch (reason) {
      setError(reason.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function retry() {
    setError("");
    try {
      reset(
        await api("/api/v3/runtime/jobs/" + job.job + "/retry", {
          approved: retryApproved,
        }),
      );
      setRetryApproved(false);
    } catch (reason) {
      setError(reason.message);
    }
  }

  async function budget() {
    try {
      setPlan(
        await api("/api/v3/runtime/plan", {
          job: job.job,
          seconds: Number(seconds),
          basis,
        }),
      );
    } catch (reason) {
      setError(reason.message);
    }
  }

  async function compare() {
    try {
      setOrderings(
        await api("/api/v3/runtime/orderings", {
          job: job.job,
          seconds: Number(seconds),
        }),
      );
    } catch (reason) {
      setError(reason.message);
    }
  }

  return (
    <details className="v3-model-details">
      <summary>Experimental Verification and Regression Planner</summary>
      <p>
        Compare baseline and patched test cases in disposable containers, then
        plan from measured coverage and durations.
      </p>
      {ready && !ready.available && (
        <p role="status">Not set up on this computer, so tests cannot be run here. Everything else on this page works without it. To enable it, a reviewed Docker image is needed ({ready.reason}).</p>
      )}
      {ready?.available && (
        <fieldset disabled={active || submitting} className="v3-fields">
          <label>
            Exact pytest node IDs, one per line{" "}
            <textarea
              value={ids}
              rows={3}
              onChange={(event) => {
                setIds(event.target.value);
                setApprovedPatch("");
              }}
            />
          </label>
          <div>
            <label>
              <input
                type="checkbox"
                checked={approved}
                onChange={(event) =>
                  setApprovedPatch(event.target.checked ? patch : "")
                }
              />{" "}
              Approve running these tests on the selected revision and the
              supplied patch in isolated containers
            </label>
          </div>
          <button
            type="button"
            disabled={!approved || !ids.trim() || !patch.trim()}
            onClick={start}
          >
            Execute baseline and patch
          </button>
        </fieldset>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {job && (
        <p role="status">
          Verification {job.status}
          {job.attempt > 1 && " · attempt " + job.attempt}
          {job.progress?.stage && " · " + job.progress.stage}
          {job.error && " · " + job.error}
        </p>
      )}
      {stale && (
        <p className="alert" role="alert">
          These observations are for a different patch than the text above.
          They are left out of the exported plan.
        </p>
      )}
      {job?.status === "running" && (
        <button
          type="button"
          onClick={() =>
            api("/api/v3/runtime/jobs/" + job.job + "/cancel", {}, "POST")
              .then(setJob)
              .catch((reason) => setError(reason.message))
          }
        >
          Cancel verification
        </button>
      )}
      {observed && (
        <>
          <h4>Observed test outcomes</h4>
          <p className="result-note">
            Executed IDs: {executed.join(", ")}
          </p>
          <ul>
            {Object.entries(observed.outcomes).map(([kind, tests]) => (
              <li key={kind}>
                {kind.replaceAll("_", " ")} ·{" "}
                {tests.map((test) => test + (classes[test] ? " (" + classes[test] + ")" : "")).join(", ") || "None"}
              </li>
            ))}
          </ul>
          {matched && (
            <p className="result-note">
              {
                observed.outcomes.newly_failed.filter((test) =>
                  flaggedFiles.has(test.split("::")[0]),
                ).length
              }
              /{observed.outcomes.newly_failed.length} newly failing tests came
              from a forecasted test file. Counts apply to the selected
              executions.
            </p>
          )}
          {coveragePaths.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onOverlay({
                  repo,
                  revision: observed.revision,
                  seed: matched?.seed || "",
                  candidates: matched?.candidates || [],
                  runtimeCoverage: coveragePaths,
                })
              }
            >
              Show observed coverage in Code Metropolis
            </button>
          )}
          <details className="v3-model-details">
            <summary>Patched-run coverage by test and definition</summary>
            <CoverageMatrix links={links} executed={executed} />
            {observed.coverage_graph?.patched?.truncated && (
              <p className="result-note">Preview limit reached.</p>
            )}
          </details>
          <fieldset className="v3-fields">
            <label>
              Lines to cover{" "}
              <select value={basis} onChange={(e) => setBasis(e.target.value)}>
                <option value="parent">
                  Deleted or replaced parent lines (baseline coverage)
                </option>
                <option value="context">
                  Pre-change context around insertions (baseline coverage)
                </option>
                <option value="patched">
                  Inserted or replaced lines (patched-run coverage)
                </option>
              </select>
            </label>
            <label>
              Test time budget (seconds){" "}
              <input
                type="number"
                min=".1"
                max="300"
                value={seconds}
                onChange={(event) => setSeconds(event.target.value)}
              />
            </label>
            <div className="v3-actions">
              <button type="button" onClick={budget}>
                Plan within the budget
              </button>
              <button type="button" onClick={compare}>
                Compare test orderings
              </button>
            </div>
          </fieldset>
          <h4>Repeat the runs</h4>
          <p className="result-note">
            A case is called flaky only after repeated observations disagree.
          </p>
          <label>
            <input
              type="checkbox"
              checked={retryApproved}
              onChange={(e) => setRetryApproved(e.target.checked)}
            />{" "}
            Approve running the same tests and patch again in isolated
            containers
          </label>{" "}
          <button type="button" disabled={!retryApproved || active} onClick={retry}>
            Repeat baseline and patch
          </button>
        </>
      )}
      {plan && (
        <>
          <p>
            {fmt(plan.estimated_seconds)} estimated seconds ·{" "}
            {plan.covered_changed_lines}/{plan.eligible_changed_lines} changed
            lines covered · {plan.coverage_source}
          </p>
          <p className="result-note">{plan.basis_description}</p>
          {plan.eligible_changed_lines === 0 && (
            <p className="result-note">
              No lines of this kind exist for this patch. Try another basis.
            </p>
          )}
          <ol>
            {plan.selected.map((row) => (
              <li key={row.test}>
                {row.test} · {row.new_lines} newly covered lines ·{" "}
                {row.redundant_lines} overlapping lines
              </li>
            ))}
          </ol>
          <p>Excluded tests · {plan.excluded.join(", ") || "None"}</p>
        </>
      )}
      {orderings && (
        <div className="v3-table">
          <table>
            <caption>
              Orderings over the same {orderings.cases.length} executed cases
              and a {orderings.budget_seconds} s budget. {orderings.note}
            </caption>
            <thead>
              <tr>
                <th>Ordering</th>
                <th>Time to first failure (s)</th>
                <th>Missed failures</th>
                <th>APFD</th>
                <th>APFDc</th>
              </tr>
            </thead>
            <tbody>
              {orderings.orderings.map((row) => (
                <tr key={row.ordering}>
                  <th scope="row">{row.ordering}</th>
                  <td>{fmt(row.time_to_first_failure)}</td>
                  <td>{row.missed_failures.join(", ") || "None"}</td>
                  <td>{fmt(row.apfd, 3)}</td>
                  <td>{fmt(row.apfd_c, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {stability && (
        <>
          <h4>Repeated observations · {stability.attempts} runs</h4>
          <ul>
            {Object.entries(stability.stability.patched).map(([test, s]) => (
              <li key={test}>
                {test} · {s.verdict} · {s.observations.join(", ")}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
