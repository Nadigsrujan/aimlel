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
import { Info, Plain, Term } from "./Explain.jsx";
import { demoDefaults } from "../demo.js";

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
            <th>Suggested file</th>
            <th>Rank here (knows the edit)</th>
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
              <td>{index.get(row.path) ?? "not in its list"}</td>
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
  // Preselect the demo function when the project has one, so "Forecast change" works straight away.
  useEffect(() => {
    let live = true;
    demoDefaults(repo).then((d) => {
      if (live && d.symbol && path === d.seed && graph.nodes.some((n) => n.path === path && n.qualified_name === d.symbol)) setSymbol((v) => v || d.symbol);
    });
    return () => { live = false; };
  }, [repo, path]);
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
      <h3>Describe the edit, see where it lands</h3>
      <Plain>
        Describe a planned change and see where it lands, down to single functions. An example is filled in:{" "}
        <b>{readable(operation)}</b> on <code>{symbol || symbols[0]?.qualified_name || "a function"}</code> in <code>{path || "a file"}</code>.
        Three buttons: <b>Inspect</b> checks what kind of change it is; <b>Trace static relationships</b> follows the code's own calls
        and imports outward from it; <b>Forecast change</b> ranks the files and functions likely to need edits, with tests to run and
        an exportable plan. This page uses an experimental <Term t="Change-aware ranker">change-aware model</Term> (Stage 3); it did not
        beat the plain ranker on files, so each result is shown next to the plain ranker's rank for comparison. Its function-level
        ranking did beat static analysis on the development projects (21.9% against 11.0%).
      </Plain>
      <div className="rd-steps">
        {[["1", "Inspect proposed change", "What kind of edit is it, and which function does it touch? No prediction yet."],
          ["2", "Trace static relationships", "Who calls or uses that function? Follows real links in the code only."],
          ["3", "Forecast change", "The model's ranked files, functions and tests, including links the code does not show."]].map(([n, h, d]) => (
          <div key={n} className="rd-step"><span className="step-n">{n}</span><div><strong>{h}</strong><p>{d}</p></div></div>
        ))}
      </div>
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
          <span>Input mode<Info text="How to describe the change: pick an operation on a function (hypothetical), describe it in words (intent), paste a real git diff (patch), or paste the whole new file (replacement source)." /></span>{" "}
          <select
            value={mode}
            onChange={(event) => {
              setMode(event.target.value);
              setInput("");
            }}
          >
            <option value="hypothesis">Pick a function and a kind of edit (easiest)</option>
            <option value="intent">Describe it in one sentence</option>
            <option value="patch">Paste a patch (git diff)</option>
            <option value="source">Paste the whole new file</option>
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
              <span>Symbol<Info text="The function, method or class you plan to change. Names are written Class::method." /></span>{" "}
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
              <span>Proposed operation<Info text="The kind of edit. Different edits ripple differently: adding a required parameter breaks every caller, while changing a default value usually does not." /></span>{" "}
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
        {mode !== "hypothesis" && <Plain>
          {mode === "intent"
            ? <>Write one sentence and <b>name the function or class</b> as it appears in the code (for example “rename register_blueprint”).
              The tool matches your words to names in the code; it does not understand free text like a chatbot. Press
              <b> Inspect</b> to see which function it picked; if it is the wrong one, choose another from the list of matches.</>
            : mode === "patch"
              ? <>Paste the output of <code>git diff</code>. The change is compared with the code to find the exact functions edited, so this is
                the most precise option. Nothing on disk is changed.</>
              : <>Pick a file and paste its complete new version. The tool compares it with the current one to find what changed.</>}
        </Plain>}
        <label>
          <span>What if the model could not see…<Info k="Feature intervention" /></span>{" "}
          <select
            value={mask}
            onChange={(event) => setMask(event.target.value)}
          >
            <option value="none">Nothing hidden (normal forecast)</option>
            <option value="history">Hide the project history</option>
            <option value="relationships">
              Hide who calls whom
            </option>
            <option value="change">Hide what kind of edit it is</option>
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
          <Plain>
            What the tool understood about the change: which function or class is affected, what kind of change it is, and how sure the
            code comparison is. Line numbers show where the code was before and after.
          </Plain>
          <p className="result-note">
            Read from code version <code>{preview.revision.slice(0, 9)}</code>. “Inferred” means the tool took your word for the edit;
            “observed” means it saw the edit in your patch.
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
            <p>No function or class matching this change was found. Name it exactly as in the code, or pick it from the lists above.</p>
          )}
          {!!preview.matches?.length && (
            <details>
              <summary>Not the right one? Other names that match your words</summary>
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
          <h4>Static propagation<Info k="Static propagation" /></h4>
          <Plain>
            Starting from the changed code, the diagram follows real calls, imports and inheritance one step at a time (press
            <b> Play</b> or move the depth slider, up to 3 steps). These are certain links in the code, but they miss hidden links such as
            files that only change together by habit; the learned ranking adds those.
          </Plain>
          <p className="result-note">
            {propagation.files_scanned} of {propagation.eligible_files} files read. Each box is a function or class; an arrow means one uses the
            other. The number after “d” is how many steps it is from the change.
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
            <legend>Show in the diagram</legend>
            {[
              ["static", "Links in the code"],
              ["model", "Files the model suggests (after a forecast)", !result],
              [
                "observed",
                "Code the tests really ran (after a Docker run)",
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
              Nothing in the project was found that directly calls or uses this function by name, so there is nothing to draw. That is
              common for constructors and for methods called on an object, because Python only decides those calls while running. Use
              <b> Forecast change</b> for those, or try a plain function such as <code>_called_with_wrong_args</code> in
              <code> src/flask/cli.py</code> (Flask) to see a full diagram.
            </p>
          )}
        </>
      )}
      {result && (
        <>
          <h4>Files likely to need a change</h4>
          <Plain>
            Files ranked by the change-aware model, best first. The last column gives the same file's rank from the plain ranker that
            only knows the changed file, not the kind of edit; when the two agree, you can be more confident. Click a file to see its
            score, its model inputs and the functions inside it.
          </Plain>
          <p>
            {result.candidate_count} files were compared<Info text={"Model: " + result.model.status + ", inputs " + result.model.feature_schema} />
          </p>
          <button type="button" onClick={() => onOverlay(result)}>
            Show this forecast in the code city
          </button>
          <Comparison
            rows={result.candidates}
            other={result.baseline}
            heading="Rank from the plain ranker (knows only the file)"
            selected={candidate}
            choose={setCandidate}
          />
          <Plain>
            <b>Compare the repository maps</b> (below) shows two code cities side by side with a shared camera. For a real patch, the
            right one is the project rebuilt in memory after the change, with a table of the classes and functions added, removed or
            changed. Nothing on disk is modified.
          </Plain>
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
                  heading="Rank for the earlier change"
                  selected={candidate}
                  choose={setCandidate}
                />
              </>
            )}
          {!!result.intervention && (
            <>
              <h4>With those inputs hidden<Info k="Feature intervention" /></h4>
              <p className="result-note">
                The model ranked the files again without the information you chose to hide. Files that drop a lot depended on it; files
                that stay put are supported by other evidence.
              </p>
              <Comparison
                rows={result.candidates}
                other={result.intervention.candidates}
                heading="Rank with those inputs removed"
                selected={candidate}
                choose={setCandidate}
              />
              <p className="result-note">
                New in the list when it is hidden:{" "}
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
              <b>{selected.path}</b> · ranking value {selected.score.toFixed(2)}
              {selected.calibrated_probability !== undefined && result.calibration && (
                <>
                  {" "}
                  · <abbr title={result.calibration.target + ". " + result.calibration.source + "."}>
                    chance of changing too
                  </abbr>{" "}
                  {(100 * selected.calibrated_probability).toFixed(0)}%
                </>
              )}{" "}
              · past commits that changed both:{" "}
              {selected.evidence.past_commits.length}
              {selected.temporal && (
                <>
                  {" "}
                  · same, but recent commits count more:{" "}
                  {selected.temporal.decayed_cochange.toFixed(3)}
                </>
              )}{" "}
              <button
                type="button"
                onClick={() => onSelectPath(selected.path, "", result)}
              >
                Open its code
              </button>
            </p>
          )}
          <ModelDetails candidate={selected} model={result.model} />
          {selected && result.id && <Plain>
            Below: <b>Review this file suggestion</b> lets you mark whether the suggestion was right, and <b>Outcome feedback</b> lists
            your notes. Feedback stays on this computer and is only used for error analysis, never to train the model.
          </Plain>}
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
          {result.symbol_ranking && <Plain>
            <b>Learned function, method and class rankings</b> (open it below) goes one level deeper than files: the functions most
            likely to need an edit, best first. Click one to open its code in the city.
          </Plain>}
          <RankedSymbols
            ranking={result.symbol_ranking}
            onSelectPath={(path, symbol) => onSelectPath(path, symbol, result)}
          />
          {selected && <Plain>
            <b>Neural Inference Observatory</b> (below) opens the earlier graph network (GraphSAGE, Stage 1) for this pair of files: how
            each file is represented inside the network, drawn in two dimensions. It is a look inside, not the model that ranks this page.
          </Plain>}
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
          <Plain>Test files linked to the change by imports or past co-change, to run first. They are suggestions; nothing is run unless you use the verification panel below.</Plain>
          <p className="result-note">{result.test_evidence}</p>
          <ul>
            {result.test_files.map((row) => (
              <li key={row.path}>{row.path}</li>
            ))}
          </ul>
          <h4 id="v3-inspection-plan" tabIndex={-1}>
            Inspection plan<Info k="Inspection plan" />
          </h4>
          <p className="result-note" role="status">
            A summary of everything above as a file you can attach to a review: the change, the files to check and the tests to run.
            Real test results: {plan.runtime.reason}
          </p>
          <div className="v3-actions">
            <button
              type="button"
              onClick={() => {
                download(toMarkdown(plan), "md", "text/markdown");
                setExported(true);
              }}
            >
              Download plan (Markdown)
            </button>
            <button
              type="button"
              onClick={() => download(toHtml(plan), "html", "text/html")}
            >
              Download plan (web page)
            </button>
            <button
              type="button"
              onClick={() => download(toJson(plan), "json", "application/json")}
            >
              Download plan (JSON)
            </button>
          </div>
        </>
      )}
      {mode === "patch" && <Plain>
        <b>Experimental Verification and Regression Planner</b> (below) can apply this patch in a locked-down Docker container and run
        chosen tests, to see which tests really fail. It is optional, needs Docker and your approval, and is kept separate from the prediction.
      </Plain>}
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
