import React, { useEffect, useState } from "react";
import { modelName } from "../labels.js";
import ResearchExtended from "./ResearchExtended.jsx";
import { api } from "../api/client.js";

const percent = (value) => (100 * value).toFixed(1) + "%";

function Holdout({ report }) {
  if (!report?.file) return <p>{report?.status}</p>;
  const difference = report.file_paired_recall_at_5;
  return (
    <>
      <p>
        {report.queries} queries across{" "}
        {Object.keys(report.file.per_repository).length} held-out repositories.
      </p>
      <div className="v3-table">
        <table>
          <thead>
            <tr>
              <th>System</th>
              <th>File Recall@5</th>
              <th>File NDCG@10</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(report.file.macro).map(([name, metrics]) => (
              <tr key={name}>
                <th scope="row">{modelName(name)}</th>
                <td>{percent(metrics.recall_at_5)}</td>
                <td>{metrics.ndcg_at_10.toFixed(3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Change-aware minus seed-only Recall@5 was{" "}
        {(difference.difference * 100).toFixed(1)} percentage points. The paired
        95% interval was{" "}
        {difference.ci_95.map((value) => (100 * value).toFixed(1)).join(" to ")}{" "}
        percentage points.
      </p>
      <p>
        Symbol labels were available for {report.symbol_evaluable_queries}{" "}
        queries. The symbol scan retrieved {report.symbol_retrieved_labels} of{" "}
        {report.symbol_label_count} observed definitions.
      </p>
      <ul>
        {Object.entries(report.symbol.macro).map(([name, metrics]) => (
          <li key={name}>
            {modelName(name)} · {percent(metrics.recall_at_5)} Recall@5 ·{" "}
            {percent(metrics.recall_at_10)} Recall@10
          </li>
        ))}
      </ul>
      <details>
        <summary>Pinned projects and evaluation limits</summary>
        <p>{report.protocol.limitations}</p>
        <ul>
          {Object.entries(report.protocol.file_repositories).map(
            ([name, pin]) => (
              <li key={name}>
                {name} · {pin.tag} · <code>{pin.revision.slice(0, 12)}</code>
              </li>
            ),
          )}
        </ul>
        <p>
          Evaluation freeze <code>{report.freeze_sha256}</code>
        </p>
      </details>
    </>
  );
}

export default function ResearchV3() {
  const [data, setData] = useState(null);
  const [pilot, setPilot] = useState(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState({});
  useEffect(() => {
    let active = true;
    api("/api/v3/research/v2")
      .then((value) => active && setData(value))
      .catch((reason) => active && setError(reason.message));
    api("/api/v3/research/pilot")
      .then((value) => active && setPilot(value))
      .catch(() => {});
    for (const name of ["symbols", "holdout", "runtime-fixture", "reviews"]) {
      api("/api/v3/research/" + name)
        .then((value) => {
          if (active) setMore((previous) => ({ ...previous, [name]: value }));
        })
        .catch((reason) => {
          if (active)
            setMore((previous) => ({
              ...previous,
              [name]: { status: reason.message },
            }));
        });
    }
    return () => {
      active = false;
    };
  }, []);
  return (
    <section className="analysis-panel v3-panel">
      <h3>Frozen baseline study</h3>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            {data.queries} fresh-project queries. {modelName(data.choice.primary)} versus{" "}
            {modelName(data.choice.baseline)}.{" "}
            {data.pre_registered_gate.met
              ? "The preregistered gate was met."
              : "The preregistered gate was not met."}
          </p>
          <div className="v3-table">
            <table>
              <thead>
                <tr>
                  <th>System</th>
                  <th>Macro Recall@5</th>
                  <th>Macro NDCG@10</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.macro)
                  .sort(([, a], [, b]) => b.recall_at_5 - a.recall_at_5)
                  .map(([name, row]) => (
                    <tr key={name}>
                      <th scope="row">{modelName(name)}</th>
                      <td>{(100 * row.recall_at_5).toFixed(1)}%</td>
                      <td>{row.ndcg_at_10.toFixed(3)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          <details>
            <summary>Evaluation revisions and freeze</summary>
            <p>
              <code>{data.freeze_sha256}</code>
            </p>
            <ul>
              {Object.entries(data.pinned_revisions).map(([repo, revision]) => (
                <li key={repo}>
                  {repo} ·{" "}
                  <code>
                    {typeof revision === "string"
                      ? revision.slice(0, 12)
                      : JSON.stringify(revision)}
                  </code>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      <h3>Change-aware development pilot</h3>
      {pilot && <p>{pilot.status}</p>}
      {pilot?.validation_macro_recall_at_5 && (
        <>
          <p>
            Partial seed-file edits from {pilot.train_queries.length} training
            queries and {pilot.validation_queries.length} development validation
            queries.
          </p>
          <ul>
            {Object.entries(pilot.validation_macro_recall_at_5).map(
              ([name, score]) => (
                <li key={name}>
                  {modelName(name)} · {(100 * score).toFixed(1)}% validation macro Recall@5
                </li>
              ),
            )}
          </ul>
          <details>
            <summary>Recorded model configuration</summary>
            <pre>{JSON.stringify(pilot.training, null, 2)}</pre>
          </details>
        </>
      )}
      <h3>Symbol development pilot</h3>
      {more.symbols?.validation_macro_recall ? (
        <>
          <p>
            Exact changes to existing functions, methods and classes in other
            files supply the labels.
          </p>
          <ul>
            {Object.entries(more.symbols.validation_macro_recall).map(
              ([name, scores]) => (
                <li key={name}>
                  {modelName(name)} · {percent(scores["5"])} validation Recall@5 ·{" "}
                  {percent(scores["10"])} validation Recall@10
                </li>
              ),
            )}
          </ul>
        </>
      ) : (
        <p>{more.symbols?.status}</p>
      )}
      <h3>Change-aware fresh-project evaluation</h3>
      <Holdout report={more.holdout} />
      <h3>Controlled runtime verification</h3>
      {more["runtime-fixture"]?.outcomes ? (
        <ul>
          {Object.entries(more["runtime-fixture"].outcomes)
            .filter(([, tests]) => tests.length)
            .map(([kind, tests]) => (
              <li key={kind}>
                {kind.replaceAll("_", " ")} · {tests.join(", ")}
              </li>
            ))}
        </ul>
      ) : (
        <p>{more["runtime-fixture"]?.status}</p>
      )}
      <h3>Local file forecast reviews</h3>
      {more.reviews?.counts && Object.keys(more.reviews.counts).length ? (
        <ul>
          {Object.entries(more.reviews.counts).map(([kind, count]) => (
            <li key={kind}>
              {kind} · {count}
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {more.reviews?.status ||
            "Save a review on a forecast to see its count here."}
        </p>
      )}
      <ResearchExtended />
    </section>
  );
}
