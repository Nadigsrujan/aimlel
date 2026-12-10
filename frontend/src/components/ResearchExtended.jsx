import React, { useEffect, useState } from "react";
import { modelName, protocolName } from "../labels.js";
import { api } from "../api/client.js";
import { GLOSSARY, Info, Plain } from "./Explain.jsx";

const HEAD_HELP = {
  "Recall@1": GLOSSARY["Recall@5"].replace("top 5", "top 1"), "Recall@5": GLOSSARY["Recall@5"], "Recall@10": GLOSSARY["Recall@10"], MRR: GLOSSARY.MRR,
  "Macro Recall@5": GLOSSARY["Recall@5"], "Macro NDCG@10": GLOSSARY["NDCG@10"], "Macro Brier": GLOSSARY["Brier score"], "ECE (10 equal-mass bins)": GLOSSARY.ECE,
  APFD: GLOSSARY.APFD, APFDc: "APFD adjusted for how long each test takes.", "Time to first failure": "Seconds until the first failing test runs. Lower is better.",
  "Missed failures": "Failing tests that the order did not run within the time budget.", "Reviewed precision": "Of the suggestions reviewers checked, the share they confirmed.",
  "Miss rate": GLOSSARY["Miss rate"], "Python peak": "Highest memory use of the Python process during the forecast.", Forecast: "Median time for one forecast.",
  Propagation: "Median time to trace import propagation.", Baseline: "Test outcome before the patch.", Patched: "Test outcome after the patch.",
};

const fixed = (value, digits = 3) =>
  value === null || value === undefined ? "—" : Number(value).toFixed(digits);
const pct = (value) =>
  value === null || value === undefined ? "—" : (100 * value).toFixed(1) + "%";
const interval = (row) =>
  row
    ? `${fixed(row.difference)} [${fixed(row.interval_95[0])}, ${fixed(row.interval_95[1])}] · ${row.queries} queries`
    : "—";

function Table({ caption, head, rows }) {
  return (
    <div className="v3-table">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((cell) => (
              <th key={cell} scope="col">
                {cell}
                {HEAD_HELP[cell] && <Info text={HEAD_HELP[cell]} />}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) =>
                j === 0 ? (
                  <th key={j} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={j}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Verdict({ adopted, rule }) {
  return (
    <p className="result-note">
      <strong>{adopted ? "Adoption rule met." : "Adoption rule not met."}</strong> {rule}
    </p>
  );
}

function LiveRuntime({ value }) {
  if (!value?.retries) return <p>{value?.status || "Loading…"}</p>;
  const stability = value.stability?.stability || {};
  return (
    <>
      <p>
        {value.status}. Attempts{" "}
        {[1, ...value.retries.map((row) => row.attempt)].join(", ")}; each retry took about{" "}
        {fixed(value.retries[0]?.seconds, 1)} s. {value.stability?.rule}
      </p>
      <Table
        caption="Observed stability across attempts"
        head={["Test", "Baseline", "Patched"]}
        rows={Object.keys(stability.baseline || {}).map((test) => [
          test,
          stability.baseline[test].verdict,
          stability.patched?.[test]?.verdict ?? "—",
        ])}
      />
      {value.orderings && (
        <Table
          caption={`Ordering comparison on the same executed cases (${value.orderings.budget_seconds} s budget, seed ${value.orderings.seed})`}
          head={["Ordering", "First test", "Time to first failure", "APFD", "APFDc", "Missed failures"]}
          rows={value.orderings.orderings.map((row) => [
            row.ordering,
            row.order[0],
            fixed(row.time_to_first_failure) + " s",
            fixed(row.apfd),
            fixed(row.apfd_c),
            row.missed_failures.length,
          ])}
        />
      )}
      {value.bases && (
        <Table
          caption="Budget plans by line basis"
          head={["Basis", "Selected tests", "Covered / eligible lines", "Coverage source"]}
          rows={Object.entries(value.bases).map(([basis, row]) => [
            basis,
            row.selected.join(", ") || "none",
            `${row.covered} / ${row.eligible}`,
            row.coverage_source,
          ])}
        />
      )}
    </>
  );
}

function Performance({ value }) {
  if (!value?.repositories) return <p>{value?.status || "Loading…"}</p>;
  return (
    <>
      <Table
        caption={`In-process API timings, median of ${value.runs_per_measurement} runs (${value.measured})`}
        head={["Repository", "Files", "Entities", "Forecast", "Propagation", "Python peak"]}
        rows={value.repositories
          .filter((row) => row.status === "measured")
          .map((row) => [
            row.repo,
            row.files,
            row.entities,
            fixed(row.forecast.median_seconds, 2) + " s",
            fixed(row.propagation.median_seconds, 2) + " s",
            Math.round(row.forecast_python_peak_bytes / 1e6) + " MB",
          ])}
      />
      {value.flask_graph_diff && (
        <p>Flask demo graph diff: {fixed(value.flask_graph_diff.median_seconds, 2)} s.</p>
      )}
    </>
  );
}

function Feedback({ value }) {
  if (!value?.groups) return <p>{value?.status || "Loading…"}</p>;
  if (!value.total)
    return <p>No outcome feedback yet. Confirm, reject or report missed files on a saved forecast.</p>;
  return (
    <>
      <p className="result-note">
        {value.source} {value.caution}
      </p>
      {Object.entries(value.groups).map(([group, cells]) => (
        <Table
          key={group}
          caption={"Feedback by " + group}
          head={["Group", "Confirmed", "Rejected", "Missed", "Reviewed precision", "Miss rate"]}
          rows={Object.entries(cells).map(([key, cell]) => [
            key,
            cell.confirmed,
            cell.rejected,
            cell.missed,
            pct(cell.reviewed_precision),
            pct(cell.reviewed_miss_rate),
          ])}
        />
      ))}
    </>
  );
}

function V4({ value }) {
  if (!value?.E1_calibration) return <p>{value?.status || "Loading…"}</p>;
  const e1 = value.E1_calibration;
  const e2 = value.E2_intent_encoder;
  const e3 = value.E3_temporal_gnn;
  const queries = Object.values(value.test_queries).reduce((a, b) => a + b, 0);
  return (
    <>
      <p>
        {String(value.status).replace(/\s*\bV\d\b/g, "")} · protocol {protocolName(value.protocol)} · {queries} test queries from{" "}
        {Object.keys(value.test_queries).join(", ")}. Fitting and training used development
        repositories only.
      </p>
      <h4>E1 · Calibration of change-aware LambdaMART scores</h4>
      <Table
        caption={`Top-10 candidate probabilities (test positive rate ${pct(e1.test_positive_rate)})`}
        head={["Method", "Macro Brier", "ECE (10 equal-mass bins)"]}
        rows={Object.entries(e1.methods).map(([name, row]) => [
          modelName(name),
          fixed(row.brier.macro, 4),
          fixed(row.ece_10_equal_mass, 4),
        ])}
      />
      <p>Platt minus reference Brier: {interval(e1.primary_platt_minus_reference_brier)}</p>
      <Verdict
        adopted={e1.adopted}
        rule="Calibrated probabilities are shown only if the interval's upper bound is below zero."
      />
      <h4>E2 · Symbol encoder against BM25 intent localization</h4>
      <Table
        caption={`${e2.evaluable_queries} evaluable queries (commit subject as intent); label coverage ${pct(e2.label_coverage)}`}
        head={["Method", "Recall@1", "Recall@5", "Recall@10", "MRR"]}
        rows={Object.entries(e2.metrics).map(([name, row]) => [
          modelName(name),
          pct(row.recall_at_1),
          pct(row.recall_at_5),
          pct(row.recall_at_10),
          fixed(row.mrr),
        ])}
      />
      <p>
        LSA minus BM25 Recall@10: {interval(e2.primary_lsa_minus_bm25_recall_at_10)}. Hybrid minus
        BM25: {interval(e2.hybrid_minus_bm25_recall_at_10)}. Median preparation{" "}
        {fixed(e2.cost.median_preparation_seconds, 2)} s per revision, p95 query{" "}
        {fixed(1000 * e2.cost.p95_query_seconds, 1)} ms.
      </p>
      <Verdict
        adopted={e2.adopted}
        rule="The encoder becomes a dependency only if the interval's lower bound is above zero within the cost limits."
      />
      <h4>E3 · Experimental change-conditioned temporal GNN</h4>
      <Table
        caption={`Trained on ${e3.training_queries} development queries in ${fixed(e3.training_seconds.temporal, 0)} s`}
        head={["Model", "Macro Recall@5", "Macro NDCG@10"]}
        rows={Object.entries(e3.metrics).map(([name, row]) => [
          modelName(name),
          pct(row.recall_at_5.macro),
          fixed(row.ndcg_at_10.macro),
        ])}
      />
      <p>
        GNN minus change-aware LambdaMART Recall@5: {interval(e3.primary_gnn_minus_v3_recall_at_5)}. Static
        edges only: {interval(e3.static_only_minus_v3_recall_at_5)}.
      </p>
      <Verdict adopted={e3.adopted} rule="Adopted only if the interval's lower bound is above zero." />
      <h4>E4 · Test-failure prediction</h4>
      <p>
        {value.E4_test_failure_model.status} {value.E4_test_failure_model.requirement}
      </p>
    </>
  );
}

export default function ResearchExtended() {
  const [values, setValues] = useState({});
  useEffect(() => {
    let active = true;
    for (const name of ["runtime-live", "performance", "feedback", "v4"]) {
      api("/api/v3/research/" + name)
        .then((value) => active && setValues((old) => ({ ...old, [name]: value })))
        .catch(
          (reason) => active && setValues((old) => ({ ...old, [name]: { status: reason.message } })),
        );
    }
    return () => {
      active = false;
    };
  }, []);
  return (
    <>
      <h3>Live verification: retries, stability and orderings</h3>
      <Plain>Real tests were run several times, before and after a patch, to separate genuine failures from flaky ones. Then different test orders were compared: a good order runs the failing tests first, so problems show up sooner.</Plain>
      <LiveRuntime value={values["runtime-live"]} />
      <h3>Measured performance</h3>
      <Plain>How long the tool takes on real projects, measured on this machine. Seconds per forecast, and peak memory.</Plain>
      <Performance value={values.performance} />
      <h3>Outcome feedback error analysis</h3>
      <Plain>When people mark suggestions as right, wrong or missed, the counts appear here, grouped to show where the tool tends to make mistakes.</Plain>
      <Feedback value={values.feedback} />
      <h3>Preregistered exploratory experiments<Info k="Preregistration" /></h3>
      <Plain>Four extra ideas, each with a rule written in advance for whether it would be adopted. Calibration (E1) passed and is used in the final model; the others are reported even where they did not pass.</Plain>
      <V4 value={values.v4} />
    </>
  );
}
