import React, { useEffect, useState } from "react";
import { modelName, systemKind } from "../labels.js";
import { Bars, Card, Info, Plain, Term, Th, inWords } from "./Explain.jsx";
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
      <Bars max={1} rows={Object.entries(report.file.macro).sort((a, b) => b[1].recall_at_5 - a[1].recall_at_5).map(([name, metrics]) => ({ key: name, label: modelName(name), value: metrics.recall_at_5, note: `NDCG@10 ${metrics.ndcg_at_10.toFixed(3)}`, tone: systemKind(name) }))} />
      <p>
        Change-aware minus seed-only Recall@5 was{" "}
        {(difference.difference * 100).toFixed(1)} percentage points. The paired
        95% interval was{" "}
        {difference.ci_95.map((value) => (100 * value).toFixed(1)).join(" to ")}{" "}
        percentage points.
      </p>
      <Plain>
        “Change-aware” models also look at <i>what</i> was edited inside the seed file, not just which file. Here that changed Recall@5 by {(difference.difference * 100).toFixed(1)} points;
        {difference.ci_95[0] > 0 ? " the whole interval is above zero, so the extra information helped." : " the interval includes zero, so the benefit was not proven and the idea was not carried into the final model."}
      </Plain>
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
    <section className="v3-panel">
      <Card title="Stage 2 · frozen baseline study" info="Freeze" sub="Twelve ranking methods, frozen first, then tested once on fresh projects" className="anchor">
      <span id="stage2" />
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
          <div className="chart-head"><span>Recall@5<Info k="Recall@5" /></span><span className="legend"><span className="sw learned" />learned models<span className="sw rule" />simple rules</span></div>
          <Bars max={1} highlight={data.choice.primary}
            rows={Object.entries(data.macro).sort(([, a], [, b]) => b.recall_at_5 - a.recall_at_5).map(([name, row]) => ({ key: name, label: modelName(name), value: row.recall_at_5, note: `NDCG@10 ${row.ndcg_at_10.toFixed(3)}`, tone: systemKind(name) }))} />
          <Plain>
            Each bar is one method, scored on {data.queries} commits from projects it never saw; longer is better. The learned ranker chosen in advance, {modelName(data.choice.primary)},
            found {inWords(data.macro[data.choice.primary].recall_at_5)} real files in its top 5 ({(100 * data.macro[data.choice.primary].recall_at_5).toFixed(1)}%), against {(100 * data.macro[data.choice.baseline].recall_at_5).toFixed(1)}% for the
            best rule, {modelName(data.choice.baseline)}. {data.pre_registered_gate.met ? "The gap passed the pre-set statistical test, so learning to rank became the core of the final model." : "The gap did not pass the pre-set test."}
            Random picking finds only {(100 * (data.macro["random-v1"]?.recall_at_5 ?? 0)).toFixed(1)}%, which shows how hard the task is.
          </Plain>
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
      </Card>
      <Card title="Stage 3 · change-aware and symbol pilots" sub="Ideas tried on development data, then checked on fresh projects" className="anchor">
      <span id="stage3" />
      <Plain>
        These pilots asked whether the tool could do better by reading <i>what</i> changed inside the seed file (a “change-aware” model), and whether it could
        point to individual functions and classes instead of whole files. “Validation” numbers are from development projects only; the fresh-project check comes after.
      </Plain>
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
      <h3>Change-aware fresh-project evaluation<Info k="Held-out projects" /></h3>
      <Holdout report={more.holdout} />
      </Card>
      <Card title="Stage 4 · checks beyond ranking" sub="Running real tests, speed, user feedback and exploratory experiments" className="anchor">
      <span id="stage4" />
      <Plain>
        Ranking files is only useful if it holds up in practice. These checks run real test suites in a sandbox, time the tool on real projects, collect
        reviewer feedback on forecasts, and record extra experiments that were tried and judged by pre-set adoption rules.
      </Plain>
      <h3>Controlled runtime verification<Info text="A small project with known bugs, where the tests were actually run before and after a patch to see which ones fail." /></h3>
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
      <h3>Local file forecast reviews<Info text="Counts of forecasts saved on this machine and how reviewers judged them." /></h3>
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
      </Card>
    </section>
  );
}
