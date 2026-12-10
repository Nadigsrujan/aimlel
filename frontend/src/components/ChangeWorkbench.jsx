import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";
import ModelDetails from "./ModelDetails.jsx";
import NeuralTrace from "./NeuralTrace.jsx";
import VerificationPanel from "./VerificationPanel.jsx";
import PropagationFlow from "./PropagationFlow.jsx";
import RankedSymbols from "./RankedSymbols.jsx";
import ScenarioTwins from "./ScenarioTwins.jsx";
import CandidateReview from "./CandidateReview.jsx";
import FeedbackPanel from "./FeedbackPanel.jsx";
import { buildPlan, toHtml, toJson, toMarkdown } from "../v3/plan.js";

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

function DemoGuide({ state, actions }) {
  const [demo, setDemo] = useState(null);
  const [open, setOpen] = useState(false);
  const [showFixture, setShowFixture] = useState(false);
  useEffect(() => {
    if (!open || demo) return;
    api("/api/v3/demo")
      .then(setDemo)
      .catch((reason) => setDemo({ available: false, reason: reason.message }));
  }, [open, demo]);
  const done = demo && [
    state.mode === "patch" && state.input === demo.patch,
    state.classified,
    Boolean(state.result?.patch_sha256),
    state.reviewed,
    showFixture || state.runtime === "attached",
    state.exported,
  ];
  const next = done ? done.findIndex((value) => !value) : -1;
  const steps = demo && [
    {
      action: () => actions.load(demo.patch),
      label: "Load the controlled Flask patch",
      detail:
        "Adds get_debug_mode, removes get_load_dotenv and moves a cli.py call to the new helper.",
    },
    {
      action: actions.classify,
      label: "Classify the change",
      detail: "AST comparison of the patched source against the pinned revision.",
    },
    {
      action: actions.forecast,
      label: "Rank and explain impacted files",
      detail: "Change-aware file and symbol rankings with TreeSHAP contributions.",
    },
    {
      action: actions.review,
      label: "Review the inspection plan and patched graph",
      detail: "Open the pinned and patched maps below and read the plan.",
    },
    {
      action: () => setShowFixture(true),
      label: "Observe the authored fixture outcome",
      detail:
        "A recorded isolated run of a separate authored repository. Flask's own tests need a reviewed image with Flask's dependencies.",
    },
    {
      action: actions.export,
      label: "Export the final plan",
      detail: "Markdown plan for the Flask forecast.",
    },
  ];
  return (
    <details
      className="v3-model-details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Guided demo: source to export</summary>
      {open && !demo && <p role="status">Preparing the demo…</p>}
      {demo && !demo.available && (
        <p role="status">Demo unavailable. {demo.reason}.</p>
      )}
      {demo?.available && (
        <ol className="v3-demo-steps">
          {steps.map((step, i) => (
            <li key={step.label} aria-current={i === next ? "step" : undefined}>
              <button
                type="button"
                className={i === next ? "primary" : "secondary"}
                disabled={(i > 0 && !done[i - 1]) || state.busy}
                onClick={step.action}
              >
                {done[i] ? "✓ " : ""}
                {i + 1}. {step.label}
              </button>
              <p className="result-note">{step.detail}</p>
              {i === 4 && showFixture && demo.fixture && (
                <div className="v3-fixture">
                  <p>
                    <strong>Recorded fixture</strong> · {demo.fixture.repo} ·
                    patch <code>{demo.fixture.patch_sha256.slice(0, 12)}</code>{" "}
                    · {demo.fixture.source}
                  </p>
                  <ul>
                    {Object.entries(demo.fixture.outcomes).map(
                      ([kind, tests]) =>
                        tests.length > 0 && (
                          <li key={kind}>
                            {readable(kind)} · {tests.join(", ")}
                          </li>
                        ),
                    )}
                  </ul>
                  <p>
                    {demo.fixture.plan.budget_seconds} s budget selects{" "}
                    {demo.fixture.plan.selected
                      .map((row) => row.test)
                      .join(", ")}{" "}
                    · covers {demo.fixture.plan.covered_changed_lines}/
                    {demo.fixture.plan.eligible_changed_lines} changed parent
                    lines · omits {demo.fixture.plan.excluded.join(", ")}
                  </p>
                  <p className="result-note">
                    This evidence belongs to the fixture, not to the Flask
                    patch, so the Flask plan does not include it. Suggested
                    Flask node IDs for a compatible image:{" "}
                    {demo.suggested_tests.join(", ")}.
                  </p>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </details>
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
  // The change request that produced `result`; saved forecasts have none.
  const [forecastChange, setForecastChange] = useState(null);
  const [evidence, setEvidence] = useState({});
  const [layers, setLayers] = useState({
    static: true,
    model: true,
    observed: true,
  });
  const [classified, setClassified] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [exported, setExported] = useState(false);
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
        setForecastChange(change);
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
        setClassified(change.mode === "patch" && value.events.length > 0);
      }
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy("");
    }
  }

  // Runtime evidence attaches only when it matches this forecast's repository,
  // revision and patch digest; buildPlan enforces that for every format.
  const plan = result ? buildPlan({ forecast: result, ...evidence }) : null;

  return (
    <section className="analysis-panel v3-panel">
      <h3>Change Intelligence</h3>
      <p>
        Inspect a proposal against the pinned revision and compare the
        change-aware pilot with the frozen LambdaMART baseline.
      </p>
      <DemoGuide
        state={{
          mode,
          input,
          classified,
          result,
          reviewed,
          exported,
          busy: Boolean(busy),
          runtime: plan?.runtime.state,
        }}
        actions={{
          load: (patch) => {
            setMode("patch");
            setInput(patch);
            setClassified(false);
            setReviewed(false);
            setExported(false);
          },
          classify: () => run("preview"),
          forecast: () => run("forecast"),
          review: () => {
            setReviewed(true);
            document
              .getElementById("v3-inspection-plan")
              ?.scrollIntoView({ behavior: "smooth", block: "start" });
          },
          export: () => {
            download(toMarkdown(plan), "md", "text/markdown");
            setExported(true);
          },
        }}
      />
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
                setForecastChange(null);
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
          <fieldset className="v3-layers">
            <legend>Evidence layers</legend>
            {[
              ["static", "Static links (resolved source)"],
              ["model", "Model ranking (prediction)", !result],
              [
                "observed",
                "Observed coverage (matching run)",
                plan?.runtime.state !== "attached",
              ],
            ].map(([key, text, disabled]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={layers[key] && !disabled}
                  disabled={disabled}
                  onChange={(event) =>
                    setLayers({ ...layers, [key]: event.target.checked })
                  }
                />{" "}
                {text}
              </label>
            ))}
          </fieldset>
          <PropagationFlow
            graph={propagation}
            depth={depth}
            onSelect={onSelectPath}
            layers={{
              static: layers.static,
              model: layers.model && Boolean(result),
              observed:
                layers.observed && plan?.runtime.state === "attached",
            }}
            ranked={result?.candidates || []}
            covered={
              plan?.runtime.state === "attached"
                ? evidence.job.result.coverage_graph?.patched?.links || []
                : []
            }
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
            heading="Seed-only baseline rank"
            selected={candidate}
            choose={setCandidate}
          />
          <ScenarioTwins
            graph={graph}
            forecast={result}
            reference={reference}
            selected={candidate}
            onSelect={setCandidate}
            change={forecastChange}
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
              Raw score {selected.score.toFixed(5)}
              {selected.calibrated_probability !== undefined && result.calibration && (
                <>
                  {" "}
                  · <abbr title={result.calibration.target + ". " + result.calibration.source + "."}>
                    Calibrated co-edit chance
                  </abbr>{" "}
                  {(100 * selected.calibrated_probability).toFixed(0)}%
                </>
              )}{" "}
              · Earlier shared commits{" "}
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
          {result.id && (
            <FeedbackPanel
              key={"feedback" + result.id}
              scenario={result.id}
              selected={selected?.path}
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
          <h4 id="v3-inspection-plan" tabIndex={-1}>
            Inspection plan
          </h4>
          <p className="result-note" role="status">
            Runtime evidence: {plan.runtime.reason}
          </p>
          <div className="v3-actions">
            <button
              type="button"
              onClick={() => {
                download(toMarkdown(plan), "md", "text/markdown");
                setExported(true);
              }}
            >
              Export Markdown inspection plan
            </button>
            <button
              type="button"
              onClick={() => download(toHtml(plan), "html", "text/html")}
            >
              Export HTML inspection plan
            </button>
            <button
              type="button"
              onClick={() => download(toJson(plan), "json", "application/json")}
            >
              Export inspection plan JSON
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
          onEvidence={setEvidence}
        />
      )}
    </section>
  );
}
