import React, { useState } from "react";
import { modelName } from "../labels.js";
import { ReactFlow, Background, Controls } from "@xyflow/react";
import SymbolSource from "./SymbolSource.jsx";
import EvidenceSummary from "./EvidenceSummary.jsx";
import ModelDetails from "./ModelDetails.jsx";
import { graphView } from "../graph/view.js";
import { Info, Plain, Term } from "./Explain.jsx";
import { reasons } from "./Readable.jsx";

const CHANNEL_WORDS = { structural: "imports", history: "past co-change", directory: "same folder", semantic: "similar code" };
const words = (channels) => (channels || []).map((c) => CHANNEL_WORDS[c] || c).join(", ");

export default function ImpactResults({ result, selectedPath, onSelect }) {
  const [localSelected, setLocalSelected] = useState(
    result.candidates[0]?.path || "",
  );
  const selected = selectedPath ?? localSelected;
  const setSelected = onSelect || setLocalSelected;
  const [channel, setChannel] = useState("all");
  const [minimum, setMinimum] = useState("");
  const candidates = result.candidates.filter(
    (row) =>
      (minimum === "" || row.score >= Number(minimum)) &&
      (channel === "all" || row.channels?.includes(channel)),
  );
  const recommendedTests = (result.recommended_tests || []).filter((row) =>
    /(^|\/)tests?(\/|$)|(^|\/)test_[^/]*\.py$|_test\.py$/.test(row.path),
  );
  const selectedTest = recommendedTests.find((row) => row.path === selected);
  const graphRows =
    selectedTest && !candidates.some((row) => row.path === selected)
      ? [...candidates, selectedTest]
      : candidates;
  const { nodes, edges } = graphView(result, graphRows, selected);
  const candidate =
    candidates.find((row) => row.path === selected) || selectedTest;
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], { type: "application/json" }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${result.repo.replace("/", "-")}-impact.json`;
    anchor.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section className="results">
      <p className="result-meta">
        <code>{result.graph_revision}</code> ·{" "}
        {result.graph.total_nodes || result.graph.nodes.length} entities ·{" "}
        {result.candidate_count} candidate files
      </p>
      <p className="result-note">
        Ranker: <strong>{modelName(result.ranker)}</strong>.{" "}
        {result.model_status && <>Checkpoint: {result.model_status}. </>}Scores
        are uncalibrated ranking values, not probabilities. Select a file to
        inspect its evidence. Graph lines show only retrieved static import
        paths.
      </p>
      {result.candidates[0] && (
        <Plain>
          {result.seed ? <>Changing <code>{result.seed}</code>: the</> : "The"} file most related to it is <code>{result.candidates[0].path}</code>
          {result.candidates[0].channels?.length ? <> (linked by {words(result.candidates[0].channels)})</> : null}, out of{" "}
          {result.candidate_count} files. The list is ordered by a <Term t="Ranking value">ranking value</Term>, higher means more
          related, not a percentage. The graph on the left shows the changed file and the suggestions; when you
          click a file, an arrow path appears if imports connect the two. No arrow means the link comes from history or another signal.
          The reasons and source of the clicked file are below.
        </Plain>
      )}
      <div className="filters">
        <button className="secondary" onClick={download}>
          Export analysis ↓
        </button>
        <label>
          <span>Evidence channel<Info text="Show only files supported by one kind of evidence: an import link, past commits that changed both files, the same folder, or similar code." /></span>
          <select
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            <option value="all">All</option>
            <option value="structural">Static imports</option>
            <option value="history">Past co-change</option>
            <option value="directory">Directory</option>
            <option value="semantic">Code similarity</option>
          </select>
        </label>
        <label>
          <span>Minimum score<Info text="Hide files whose ranking value is below this number." /></span>
          <input
            type="number"
            step="0.01"
            placeholder="Any score"
            value={minimum}
            onChange={(event) => setMinimum(event.target.value)}
          />
        </label>
      </div>
      {!candidates.length && (
        <p role="status">
          No files match these filters. Lower the minimum score or choose
          another channel.
        </p>
      )}
      <section className="workspace">
        <div className="graph" aria-label="Impact graph">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            fitView
            onNodeClick={(_, node) => setSelected(node.id)}
          >
            <Background />
            <Controls />
          </ReactFlow>
        </div>
        <aside className="rankings">
          <h2>Ranked files<Info text="Most related first. The small text gives the ranking value and which kinds of evidence link the file to the changed one." /></h2>
          <ol>
            {candidates.map((row) => (
              <li key={row.path}>
                <button
                  className="link"
                  title={reasons(row, result.seed).map((r) => r.text).join(". ")}
                  aria-pressed={selected === row.path}
                  onClick={() => setSelected(row.path)}
                >
                  {row.path}
                </button>
                <small>
                  Score {row.score.toFixed(3)} ·{" "}
                  {words(row.channels)}
                </small>
              </li>
            ))}
          </ol>
        </aside>
      </section>
      {!!recommendedTests.length && (
        <section className="test-recommendations">
          <h2>Tests to inspect</h2>
          <Plain>
            Test files ranked by the same model, so the tests most related to the change come first. A suggestion, not proof: the
            tests are not run here.
          </Plain>
          {recommendedTests.map((row) => (
            <button
              className="secondary"
              key={row.path}
              onClick={() => setSelected(row.path)}
            >
              {row.path} ↗
            </button>
          ))}
        </section>
      )}
      {candidate && (
        <section className="evidence-panel">
          <h2>Evidence: {candidate.path}</h2>
          <Plain>
            The evidence for <code>{candidate.path}</code>, all taken from before the cut-off commit below: its source code, a short
            reading of why it was suggested, the model's inputs and how each one pushed the score, the import path from the changed
            file, and the past commits that changed both files (each links to GitHub).
          </Plain>
          {candidate.features && result.seed && (
            <Plain title="Why it is here">{reasons(candidate, result.seed).map((r) => r.text).join(". ")}.</Plain>
          )}
          <p>
            Cutoff<Info text="Only code and history up to this commit were used, so the result could have been produced at that time." />:{" "}
            <code>{result.evidence_cutoff || result.graph_revision}</code>
          </p>
          <SymbolSource
            key={candidate.path}
            result={result}
            path={candidate.path}
          />
          <EvidenceSummary
            key={candidate.path}
            result={result}
            candidate={candidate}
          />
          <ModelDetails candidate={candidate} model={result.model_provenance} />
          <h3>Static import path<Info text="The chain of imports from the changed file to this file, read from the code (not run). Within three steps." /></h3>
          <p>
            {candidate.evidence?.import_path?.join(" → ") ||
              "No resolved import path within three hops."}
          </p>
          <h3>Past co-change commits<Info k="Co-change" /></h3>
          {candidate.evidence?.past_commits?.length ? (
            <ul>
              {candidate.evidence.past_commits.map((sha) => (
                <li key={sha}>
                  <a
                    href={`https://github.com/${result.repo}/commit/${sha}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {sha}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p>No qualifying past co-change found.</p>
          )}
          <details>
            <summary>Feature values (the exact numbers the model received)</summary>
            <pre>{JSON.stringify(candidate.features, null, 2)}</pre>
          </details>
        </section>
      )}
    </section>
  );
}
