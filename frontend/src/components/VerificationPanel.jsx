import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";

export default function VerificationPanel({
  repo,
  revision,
  patch,
  forecast,
  onOverlay,
}) {
  const [ready, setReady] = useState(null);
  const [ids, setIds] = useState("");
  const [approvedPatch, setApprovedPatch] = useState("");
  const [job, setJob] = useState(null);
  const [seconds, setSeconds] = useState(30);
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const active = ["running", "cancelling"].includes(job?.status);
  const approved = Boolean(patch && approvedPatch === patch);
  const observed = job?.result;
  const matched =
    forecast?.patch_sha256 &&
    forecast.patch_sha256 === job?.patch_sha256 &&
    forecast.revision === observed?.revision
      ? forecast
      : null;
  const flaggedFiles = new Set(matched?.test_files.map((row) => row.path));
  const observations = observed?.coverage_graph?.patched;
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

  async function start() {
    setSubmitting(true);
    setError("");
    try {
      const tests = ids
        .split(/\r?\n/)
        .map((text) => text.trim())
        .filter(Boolean);
      setJob(
        await api("/api/v3/runtime/verify", {
          repo,
          revision,
          patch,
          tests,
          approved,
        }),
      );
      setApprovedPatch("");
      setPlan(null);
    } catch (reason) {
      setError(reason.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function budget() {
    try {
      setPlan(
        await api("/api/v3/runtime/plan", {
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
        plan from the measured baseline coverage and durations.
      </p>
      {ready && !ready.available && (
        <p role="status">Execution unavailable. {ready.reason}.</p>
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
          Verification {job.status} · {job.progress?.stage}
          {job.error && " · " + job.error}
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
          <ul>
            {Object.entries(observed.outcomes).map(([kind, tests]) => (
              <li key={kind}>
                {kind.replaceAll("_", " ")} · {tests.join(", ") || "None"}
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
          {observations && (
            <details className="v3-model-details">
              <summary>Patched-run coverage by symbol</summary>
              <p className="result-note">
                Each row connects an executed test to measured lines inside a
                definition. {observations.truncated && "Preview limit reached."}
              </p>
              <div className="v3-table">
                <table>
                  <thead>
                    <tr>
                      <th>Test case</th>
                      <th>Symbol</th>
                      <th>Observed lines</th>
                    </tr>
                  </thead>
                  <tbody>
                    {observations.links.map((row) => (
                      <tr key={row.test + row.symbol_id}>
                        <th scope="row">{row.test}</th>
                        <td>
                          {row.symbol} · {row.path}
                        </td>
                        <td>{row.lines.join(", ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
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
          <button type="button" onClick={budget}>
            Plan from baseline coverage
          </button>
        </>
      )}
      {plan && (
        <>
          <p>
            {plan.estimated_seconds.toFixed(2)} estimated seconds ·{" "}
            {plan.covered_changed_lines}/{plan.eligible_changed_lines} changed
            parent lines covered
          </p>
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
    </details>
  );
}
