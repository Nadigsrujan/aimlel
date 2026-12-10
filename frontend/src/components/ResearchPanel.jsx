import React, { useEffect, useState } from "react";
import { modelName } from "../labels.js";
import { api } from "../api/client.js";
import ResearchInstrument from "./ResearchInstrument.jsx";
import FinalStudy from "./FinalStudy.jsx";
import ResearchV3 from "./ResearchV3.jsx";
import { Bars, Card, Info, Plain, Term, inWords } from "./Explain.jsx";
export default function ResearchPanel() {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    function refresh() {
      api("/api/v1/research")
        .then((value) => {
          if (active) {
            setData(value);
            setError("");
          }
        })
        .catch((e) => active && setError(e.message));
    }
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  if (error)
    return (
      <div className="alert" role="alert">
        {error}
      </div>
    );
  if (!data)
    return (
      <section className="analysis-panel" role="status">
        Loading experiment provenance…
      </section>
    );
  const stages = [
    [
      "Development data",
      `${data.ready_repositories} / ${data.development_repositories} materialized`,
      data.ready_repositories === data.development_repositories,
    ],
    [
      "Semantic snapshots",
      `${data.semantic_snapshots} revision indexes`,
      data.semantic_snapshots > 0,
    ],
    [
      "Learned checkpoint",
      data.checkpoint_available ? "Installed" : "Training pending",
      data.checkpoint_available,
    ],
    [
      "Protocol freeze",
      data.frozen ? "Frozen" : "Validation decisions pending",
      data.frozen,
    ],
    [
      "Held-out study",
      data.held_out_evaluated ? "Recorded" : "Sealed until freeze",
      data.held_out_evaluated,
    ],
  ];
  return (
    <section className="research-panel archive">
      <nav className="archive-toc card soft" aria-label="Studies on this page">
        <b>On this page, oldest first</b>
        <ol>
          <li><a href="#stage1">Stage 1 · first learned model (GraphSAGE)</a></li>
          <li><a href="#stage1-curves">Stage 1 · training and ablations</a></li>
          <li><a href="#stage1-test">Stage 1 · held-out test</a></li>
          <li><a href="#stage2">Stage 2 · frozen baseline study (LambdaMART)</a></li>
          <li><a href="#stage3">Stage 3 · change-aware and symbol pilots</a></li>
          <li><a href="#stage4">Stage 4 · runtime, performance and exploratory experiments</a></li>
        </ol>
        <span className="muted">The final model's results are on the Results page.</span>
      </nav>
      <Card title="Stage 1 · the first learned model" sub="7 training · 2 validation · 3 held-out projects" className="anchor" >
      <span id="stage1" />
      <Plain>
        The first version used a graph neural network (<Term t="GraphSAGE" />) that combined imports, past co-changes and code similarity.
        These five steps track the experiment from raw data to a sealed test: a tick means the step is done.
      </Plain>
      <div className="research-stages">
        {stages.map(([title, value, ready], i) => (
          <div key={title}>
            <span className={ready ? "stage-ready" : "stage-pending"}>
              {ready ? "✓" : String(i + 1).padStart(2, "0")}
            </span>
            <strong>{title}</strong>
            <small>{value}</small>
          </div>
        ))}
      </div>
      <div className="research-grid">
        <section>
          <h3>Validation ranking<Info k="Recall@5" /></h3>
          <p className="result-note">
            Recall@5 on the validation projects, averaged per project
          </p>
          {data.experiment_compatible ? (
            <>
              <Bars max={1} rows={Object.entries(data.metrics).sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ key: name, label: modelName(name), value }))} />
              <Plain>Each bar is a ranking method; longer is better. The best method found {inWords(Math.max(...Object.values(data.metrics)))} real files in its top 5 on the validation projects. These numbers were used to choose designs, so they are not the final test.</Plain>
            </>
          ) : (
            <div className="research-empty">
              <strong>Previous experiment needs a rerun.</strong>
              <p>
                The recorded experiment used extraction version{" "}
                {data.experiment_parser_version || "unknown"}. The current
                version is {data.parser_version}; its numbers are withheld from
                this comparison.
              </p>
            </div>
          )}
        </section>
        <section>
          <h3>Experiment provenance<Info text="Where the numbers came from: how many test cases were used for each purpose, and which version of the code extractor produced them." /></h3>
          <dl>
            <dt>Training queries</dt>
            <dd>{data.samples.train_queries}</dd>
            <dt>Checkpoint selection</dt>
            <dd>{data.samples.selection_queries}</dd>
            <dt>Calibration queries</dt>
            <dd>{data.samples.calibration_queries}</dd>
            <dt>Extraction version</dt>
            <dd>{data.parser_version}</dd>
            <dt>Original development report</dt>
            <dd>{data.status}</dd>
          </dl>
          <h3>Reported limitations<Info text="What this study cannot tell you. Stating limits is part of an honest evaluation." /></h3>
          <ul className="research-limits">
            {data.limitations.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <p className="result-note">
            The success gate compares frozen fusion ranking with the strongest
            validation-selected baseline on unseen projects. A negative result
            remains part of the report.
          </p>
        </section>
      </div>
      </Card>
      <ResearchInstrument />
      <FinalStudy />
      <ResearchV3 />
    </section>
  );
}
