import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";
import ModelDetails from "./ModelDetails.jsx";
import NeuralTrace from "./NeuralTrace.jsx";
import VerificationPanel from "./VerificationPanel.jsx";
import PropagationFlow from "./PropagationFlow.jsx";
import RankedSymbols from "./RankedSymbols.jsx";
import ScenarioTwins from "./ScenarioTwins.jsx";
import CandidateReview from "./CandidateReview.jsx";

const operations = [
  ["add_required_parameter", "Add a required parameter"],
  ["remove_parameter", "Remove a parameter"],
  ["change_default_parameter", "Change a default parameter"],
  ["rename_symbol", "Rename a symbol"],
  ["remove_symbol", "Remove a symbol"],
  ["change_return", "Change return behavior"],
  ["change_exception", "Change exception behavior"],
  ["change_inheritance", "Change inheritance"],
  ["remove_dependency", "Remove a dependency"],
  ["change_control_flow", "Change control flow"],
  ["change_public_interface", "Change a public interface"],
];

const readable = (value) => value.replaceAll("_", " ");

function download(content, extension, type) {
  const target = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = target;
  link.download = "change-inspection." + extension;
  link.click();
  setTimeout(() => URL.revokeObjectURL(target), 1000);
}

function Comparison({ rows, other, heading, selected, choose }) {
  const index = new Map(other.map((row, i) => [row.path, i + 1]));
  return (
    <div className="v3-table">
      <table>
        <thead>
          <tr>
            <th>Candidate file</th>
            <th>Change-aware rank</th>
            <th>{heading}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.path}>
              <th scope="row">
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={row.path === selected}
                  onClick={() => choose(row.path)}
                >
                  {row.path}
                </button>
              </th>
              <td>{i + 1}</td>
              <td>{index.get(row.path) ?? "Outside shown ranks"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ChangeWorkbench({
  repo,
  graph,
  selectedPath,
  onSelectPath,
  onOverlay,
}) {
  const [mode, setMode] = useState("hypothesis");
  const [path, setPath] = useState(selectedPath || "");
  const [symbol, setSymbol] = useState("");
  const [operation, setOperation] = useState(operations[0][0]);
  const [input, setInput] = useState("");
  const [mask, setMask] = useState("none");
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [traversal, setTraversal] = useState(null);
  const [candidate, setCandidate] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [depth, setDepth] = useState(3);
  const [playing, setPlaying] = useState(false);
  const [reference, setReference] = useState(null);
  const [saved, setSaved] = useState([]);
  const symbols = graph.nodes.filter(
    (node) => node.path === path && node.kind !== "file" && node.qualified_name,
  );
  const paths = graph.nodes
    .filter((node) => node.kind === "file")
    .map((node) => node.path)
    .sort();
  const selected = result?.candidates.find((row) => row.path === candidate);
  const propagation = result?.propagation || traversal;
  const byId = new Map(propagation?.nodes.map((node) => [node.id, node]));

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(
      () => setDepth((value) => Math.min(3, value + 1)),
      800,
    );
    return () => clearInterval(timer);
  }, [playing]);
  useEffect(() => {
    if (depth === 3) setPlaying(false);
  }, [depth]);
  function refreshSaved() {
    api(
      "/api/v3/scenarios?" +
        new URLSearchParams({ repo, revision: graph.revision }),
    )
      .then(setSaved)
      .catch(() => {});
  }
  useEffect(refreshSaved, [repo, graph.revision]);

  function changeRequest() {
    const location = { repo, revision: graph.revision, mode };
    if (mode === "intent") return { ...location, intent: input };
    if (mode === "patch") return { ...location, patch: input };
    if (mode === "source") return { ...location, path, after: input };
    return {
      ...location,
      path,
      symbol: symbol || symbols[0]?.qualified_name || "",
      operations: [operation],
    };
  }

  async function run(action) {
    const change = changeRequest();
    setBusy(action);
    setError("");
    setPlaying(false);
    try {
      if (action === "forecast") {
        const value = await api("/api/v3/scenarios", { change, mask });
        setPreview(value);
        setResult(value);
        setCandidate(value.candidates[0]?.path || "");
        refreshSaved();
      } else {
        const value = await api(
          action === "propagate" ? "/api/v3/propagation" : "/api/v3/changes",
          change,
        );
        setPreview(value);
        setResult(null);
        setTraversal(action === "propagate" ? value : null);
      }
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy("");
    }
  }

  function exportPlan() {
    const lines = [
      "# Change inspection plan",
      "",
      "Revision " + result.revision,
      "Starting file " + result.seed,
      "Model " + result.model.ranker + " · " + result.model.model_sha256,
      "",
      "## Proposed edits",
      ...result.events.map(
        (event) =>
          "- " +
          event.path +
          " " +
          (event.symbol || "") +
          " · " +
          event.categories.map(readable).join(", "),
      ),
      "",
      "## Ranked files and evidence",
      ...result.candidates.flatMap((row, i) => [
        i + 1 + ". " + row.path,
        "   - Import path: " +
          (row.evidence.import_path.join(" → ") || "No resolved path"),
        "   - Prior commits: " +
          (row.evidence.past_commits.join(", ") || "None recorded"),
      ]),
      "",
      "## Statically linked symbols",
      ...result.symbols.map((node) => "- " + node.symbol + " · " + node.path),
      "",
      "## Test files to review",
      ...result.test_files.map((row) => "- " + row.path),
      "",
      "## Scope",
      "Hypothetical or in-memory source analysis. The scores order files for inspection. Runtime evidence is unavailable.",
    ];
    const content = lines.join("\n");
    return content;
  }

  return (
    <section className="analysis-panel v3-panel">
      <h3>Change Intelligence</h3>
      <p>
        Inspect a proposal against the pinned revision and compare the
        change-aware pilot with frozen v2 LambdaMART.
      </p>
      <fieldset disabled={Boolean(busy)} className="v3-fields">
        <label>
          Input mode{" "}
          <select
            value={mode}
            onChange={(event) => {
              setMode(event.target.value);
              setInput("");
            }}
          >
            <option value="hypothesis">Hypothetical operation</option>
            <option value="intent">Change intent</option>
            <option value="patch">Unified patch</option>
            <option value="source">Replacement file source</option>
          </select>
        </label>
        {(mode === "hypothesis" || mode === "source") && (
          <label>
            Starting file{" "}
            <select
              value={path}
              onChange={(event) => {
                setPath(event.target.value);
                setSymbol("");
              }}
            >
              <option value="">Select a file</option>
              {paths.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
        )}
        {mode === "hypothesis" ? (
          <>
            <label>
              Symbol{" "}
              <select
                value={symbol || symbols[0]?.qualified_name || ""}
                onChange={(event) => setSymbol(event.target.value)}
              >
                {!symbols.length && (
                  <option value="">Select a file with symbols</option>
                )}
                {symbols.map((node) => (
                  <option key={node.id} value={node.qualified_name}>
                    {node.qualified_name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Proposed operation{" "}
              <select
                value={operation}
                onChange={(event) => setOperation(event.target.value)}
              >
                {operations.map(([id, text]) => (
                  <option key={id} value={id}>
                    {text}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <label>
            {mode === "intent"
              ? "Describe the change"
              : mode === "patch"
                ? "Unified patch text"
                : "Complete replacement source"}
            <textarea
              rows={5}
              value={input}
              maxLength={mode === "intent" ? 3000 : 180000}
              onChange={(event) => setInput(event.target.value)}
            />
          </label>
        )}
        <label>
          Compare a feature intervention{" "}
          <select
            value={mask}
            onChange={(event) => setMask(event.target.value)}
          >
            <option value="none">Compare models only</option>
            <option value="history">Set history inputs to zero</option>
            <option value="relationships">
              Set symbol relationship inputs to zero
            </option>
            <option value="change">Set change context inputs to zero</option>
          </select>
        </label>
        <div className="v3-actions">
          <button type="button" onClick={() => run("preview")}>
            Inspect proposed change
          </button>
          <button type="button" onClick={() => run("propagate")}>
            Trace static relationships
          </button>
          <button
            className="primary"
            type="button"
            onClick={() => run("forecast")}
          >
            Forecast change
          </button>
        </div>
      </fieldset>
      {!!saved.length && (
        <label>
          Open a saved forecast{" "}
          <select
            value={result?.id || ""}
            onChange={async (event) => {
              if (!event.target.value) return;
              try {
                const value = await api(
                  "/api/v3/scenarios/" + event.target.value,
                );
                setResult(value);
                setPreview(value);
                setCandidate(value.candidates[0]?.path || "");
              } catch (reason) {
                setError(reason.message);
              }
            }}
          >
            <option value="">Select a saved forecast</option>
            {saved.map((item) => (
              <option key={item.id} value={item.id}>
                {item.seed} · {item.categories.map(readable).join(", ")}
              </option>
            ))}
          </select>
        </label>
      )}
      {busy && (
        <p role="status">
          Preparing{" "}
          {busy === "forecast"
            ? "the model inputs and rankings"
            : "snapshot evidence"}
          …
        </p>
      )}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <>
          <h4>Detected change events</h4>
          <p className="result-note">
            <code>{preview.revision.slice(0, 12)}</code> · Source preview only
          </p>
          {preview.events.length ? (
            <ul>
              {preview.events.map((event, i) => (
                <li key={event.symbol_id + i}>
                  <strong>{event.symbol || event.path}</strong> ·{" "}
                  {event.categories.map(readable).join(", ")} ·{" "}
                  {readable(event.confidence)}
                  {event.old_span && <> · before {event.old_span.join("–")}</>}
                  {event.new_span && <> · after {event.new_span.join("–")}</>}
                  {!!event.unresolved.length && (
                    <p className="result-note">{event.unresolved.join(" ")}</p>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p>No matching symbol or source change was found.</p>
          )}
          {!!preview.matches?.length && (
            <details>
              <summary>Other lexical matches</summary>
              <ul>
                {preview.matches.map((row, i) => (
                  <li key={row.path + row.symbol + i}>
                    <button
                      type="button"
                      onClick={() => {
                        setPath(row.path);
                        setSymbol(row.symbol);
                        setMode("hypothesis");
                      }}
                    >
                      {row.symbol} · {row.path}
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {propagation && (
        <>
          <h4>Static propagation</h4>
          <p className="result-note">
            {propagation.files_scanned} of {propagation.eligible_files} files
            scanned. Paths are resolved source relationships.
          </p>
          <div className="v3-actions">
            <button
              type="button"
              onClick={() => {
                if (!playing && depth === 3) setDepth(0);
                setPlaying(!playing);
              }}
            >
              {playing ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              disabled={depth >= 3}
              onClick={() => setDepth(depth + 1)}
            >
              Step
            </button>
            <label>
              Depth {depth}{" "}
              <input
                type="range"
                min="0"
                max="3"
                value={depth}
                onChange={(event) => {
                  setPlaying(false);
                  setDepth(Number(event.target.value));
                }}
              />
            </label>
          </div>
          <PropagationFlow
            graph={propagation}
            depth={depth}
            onSelect={onSelectPath}
          />
          <ul>
            {propagation.edges
              .filter((edge) => edge.depth <= depth)
              .map((edge) => (
                <li key={edge.source + edge.target + edge.line}>
                  {byId.get(edge.source)?.symbol}{" "}
                  <strong>{edge.relation.toLowerCase()}</strong>{" "}
                  {byId.get(edge.target)?.symbol} ·{" "}
                  {byId.get(edge.source)?.path}:{edge.line}
                </li>
              ))}
          </ul>
          {!propagation.edges.length && (
            <p>
              No proven incoming symbol links were resolved within this scan.
            </p>
          )}
        </>
      )}
      {result && (
        <>
          <h4>Learned file rankings</h4>
          <p>
            {result.candidate_count} eligible files · {result.model.status} ·{" "}
            <code>{result.model.feature_schema}</code>
          </p>
          <button type="button" onClick={() => onOverlay(result)}>
            Show forecast in Code Metropolis
          </button>
          <Comparison
            rows={result.candidates}
            other={result.baseline}
            heading="Seed-only v2 rank"
            selected={candidate}
            choose={setCandidate}
          />
          <ScenarioTwins
            graph={graph}
            forecast={result}
            reference={reference}
            selected={candidate}
            onSelect={setCandidate}
          />
          <button type="button" onClick={() => setReference(result)}>
            Keep this forecast for comparison
          </button>
          {reference &&
            reference !== result &&
            reference.seed === result.seed && (
              <>
                <h4>Compare proposed changes</h4>
                <p className="result-note">
                  Earlier proposal:{" "}
                  {reference.events
                    .map((event) => event.categories.map(readable).join(", "))
                    .join(" · ")}
                </p>
                <Comparison
                  rows={result.candidates}
                  other={reference.candidates}
                  heading="Earlier proposal rank"
                  selected={candidate}
                  choose={setCandidate}
                />
              </>
            )}
          {!!result.intervention && (
            <>
              <h4>Feature intervention</h4>
              <p className="result-note">
                True inference with selected inputs set to zero. The original
                training and weights still apply.
              </p>
              <Comparison
                rows={result.candidates}
                other={result.intervention.candidates}
                heading="Intervened rank"
                selected={candidate}
                choose={setCandidate}
              />
              <p className="result-note">
                Entered the shown results:{" "}
                {result.intervention.candidates
                  .filter(
                    (row) =>
                      !result.candidates.some((old) => old.path === row.path),
                  )
                  .map((row) => row.path)
                  .join(", ") || "None"}
              </p>
            </>
          )}
          {selected && (
            <p className="result-note">
              Raw score {selected.score.toFixed(5)} · Earlier shared commits{" "}
              {selected.evidence.past_commits.length}
              {selected.temporal && (
                <>
                  {" "}
                  · Time-decayed co-change{" "}
                  {selected.temporal.decayed_cochange.toFixed(3)}
                </>
              )}{" "}
              <button
                type="button"
                onClick={() => onSelectPath(selected.path, "", result)}
              >
                Open pinned source
              </button>
            </p>
          )}
          <ModelDetails candidate={selected} model={result.model} />
          {selected && result.id && (
            <CandidateReview
              key={result.id + selected.path}
              scenario={result.id}
              path={selected.path}
            />
          )}
          <RankedSymbols
            ranking={result.symbol_ranking}
            onSelectPath={(path, symbol) => onSelectPath(path, symbol, result)}
          />
          {selected && (
            <NeuralTrace
              key={result.revision + result.seed + selected.path}
              repo={repo}
              revision={result.revision}
              seed={result.seed}
              candidate={selected.path}
            />
          )}
          <h4>Suggested test files</h4>
          <p className="result-note">{result.test_evidence}</p>
          <ul>
            {result.test_files.map((row) => (
              <li key={row.path}>{row.path}</li>
            ))}
          </ul>
          <div className="v3-actions">
            <button
              type="button"
              onClick={() => download(exportPlan(), "md", "text/markdown")}
            >
              Export Markdown inspection plan
            </button>
            <button
              type="button"
              onClick={() => {
                const text = exportPlan()
                  .replaceAll("&", "&amp;")
                  .replaceAll("<", "&lt;")
                  .replaceAll(">", "&gt;");
                download(
                  "<!doctype html><meta charset=utf-8><title>Change inspection plan</title><pre>" +
                    text +
                    "</pre>",
                  "html",
                  "text/html",
                );
              }}
            >
              Export HTML inspection plan
            </button>
            <button
              type="button"
              onClick={() =>
                download(
                  JSON.stringify(result, null, 2),
                  "json",
                  "application/json",
                )
              }
            >
              Export forecast JSON
            </button>
          </div>
        </>
      )}
      {mode === "patch" && (
        <VerificationPanel
          repo={repo}
          revision={graph.revision}
          patch={input}
          forecast={result}
          onOverlay={onOverlay}
        />
      )}
    </section>
  );
}
