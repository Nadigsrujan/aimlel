import { displaySnapshot } from "../graph/snapshot.js";
import { modelName } from "../labels.js";
import RankFlow from "./RankFlow.jsx";
import React, { useState, useEffect, useRef, useMemo } from "react";
import { api } from "../api/client.js";
import {
  CodeMetropolis,
  TestStars,
  CodeMRI,
  EvolutionSculpture,
  RiskTerrain,
} from "./Lazy3D.jsx";
import SymbolSource from "./SymbolSource.jsx";
import ImpactResults from "./ImpactResults.jsx";
import ChangeWorkbench from "./ChangeWorkbench.jsx";
import { TestPlan, MergedTable, OutcomeView, ImportChain, CommitLinks, PushBars, reasons, isTest, FEATURE_WORDS } from "./Readable.jsx";
import { GoLink, Info, Plain, Term } from "./Explain.jsx";
import { demoDefaults, samplePatch } from "../demo.js";

// Ranking model used on the explore pages unless the user picks another one:
// LambdaMART on the original 7 features, the winner of the frozen Stage 2 study.
const EXPLORE_DEFAULT = "xgboost-ltr-v2";
const CHANNEL_NAMES = {
  structural: "Structure: import path",
  history: "History: past commits that changed both",
  semantic: "All measured features",
};
const CHANNEL_HELP = {
  structural: "The chain of imports that connects the changed file to this file, read from the code as it was before the change. Empty means no import path within three steps.",
  history: "Earlier commits that edited both the changed file and this file. Only commits before the snapshot are used.",
  semantic: "Every number the ranking model received for this pair: import distance, folder closeness, co-change counts, recency and code similarity.",
};
const pages = [
  "Command Deck",
  "Code Metropolis",
  "Impact Lab",
  "Change Intelligence",
  "Evolution Observatory",
  "Evidence & Explainability",
  "Test Constellation",
  "Repositories & Jobs",
  "Settings & Provenance",
];
const EVENT_WORDS = {
  prediction_started: "Forecast started",
  prediction_completed: "Forecast finished",
  explanation_completed: "Written summary made",
  job_observed: "Indexing job",
  reading_completed: "Written summary made",
};

export default function Observatory({ repo, onJobs, onResearch, page: controlledPage, onPage }) {
  const [innerPage, setInnerPage] = useState("Command Deck");
  const controlled = controlledPage != null;
  const page = controlled ? controlledPage : innerPage;
  const setPage = controlled ? (p) => onPage?.(p) : setInnerPage;
  const [graph, setGraph] = useState(null),
    [selected, setSelected] = useState(""),
    [query, setQuery] = useState(""),
    [seeds, setSeeds] = useState([]),
    [run, setRun] = useState(null),
    [activeSeed, setActiveSeed] = useState(0),
    [historicalGraph, setHistoricalGraph] = useState(null),
    [saved, setSaved] = useState([]),
    [history, setHistory] = useState([]),
    [events, setEvents] = useState([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [ranker, setRanker] = useState("heterogeneous-v1"),
    [models, setModels] = useState([]),
    [name, setName] = useState("Change rehearsal"),
    [k, setK] = useState(10),
    [target, setTarget] = useState(""),
    [provider, setProvider] = useState("local"),
    [style, setStyle] = useState("concise"),
    [consent, setConsent] = useState(false),
    [reading, setReading] = useState(null),
    [readingBusy, setReadingBusy] = useState(false),
    [comparison, setComparison] = useState(null),
    [terrain, setTerrain] = useState(false),
    [mri, setMRI] = useState(false),
    [entity, setEntity] = useState(""),
    [diff, setDiff] = useState(""),
    [outcome, setOutcome] = useState(null),
    [changeOverlay, setChangeOverlay] = useState(null);
  const cameraBus = useMemo(() => ({ listeners: new Set(), state: null }), []);
  const generation = useRef(0),
    readingRequest = useRef(0),
    searchRef = useRef();
  useEffect(() => {
    const id = ++generation.current;
    setGraph(null);
    setRun(null);
    setActiveSeed(0);
    setHistoricalGraph(null);
    setComparison(null);
    setChangeOverlay(null);
    setHistory([]);
    cameraBus.state = null;
    setBusy(false);
    setEntity("");
    setSeeds([]);
    setName("Change rehearsal");
    setQuery("");
    setDiff("");
    setSelected("");
    setTarget("");
    setError("");
    Promise.all([
      api("/api/v1/observatory/graph?" + new URLSearchParams({ repo })),
      api("/api/v1/observatory/history?" + new URLSearchParams({ repo })),
      api("/api/v1/models"),
    ])
      .then(async ([g, h, m]) => {
        const demo = await demoDefaults(repo);
        if (id !== generation.current) return;
        setGraph(g);
        setHistory(h);
        setModels(m.rankers);
        setRanker(m.rankers.includes(EXPLORE_DEFAULT) ? EXPLORE_DEFAULT : m.default);
        // Preselect a ready example file so every page can be run with one click.
        const files = g.nodes.filter((n) => n.kind === "file");
        const first = files.find((n) => n.path === demo.seed) || files[0];
        setSelected(first?.path || "");
        if (first?.path === demo.seed) setDiff(samplePatch(demo.seed));
      })
      .catch((e) => id === generation.current && setError(e.message));
    api("/api/v1/observatory/runs")
      .then(setSaved)
      .catch(() => {});
  }, [repo]);
  useEffect(() => {
    const stream = new EventSource("/api/v1/observatory/events");
    stream.onmessage = (e) => {
      const row = JSON.parse(e.data);
      setEvents((previous) =>
        [...previous.filter((p) => p.sequence !== row.sequence), row].slice(
          -100,
        ),
      );
    };
    return () => stream.close();
  }, []);
  useEffect(() => {
    const handler = (e) => {
      if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  useEffect(() => {
    readingRequest.current++;
    setReading(null);
    setReadingBusy(false);
    setOutcome(null);
  }, [selected, run?.id, activeSeed, provider, style]);
  async function forecast(e, selectedOnly = false, stay = false) {
    e?.preventDefault();
    const id = ++generation.current;
    const requestedSeeds = selectedOnly
      ? [selected]
      : seeds.length
        ? seeds
        : [selected];
    setSeeds(requestedSeeds);
    setBusy(true);
    setError("");
    try {
      const value = await api("/api/v1/observatory/runs", {
        repo,
        seeds: requestedSeeds,
        target,
        ranker,
        name,
      });
      if (id !== generation.current) return;
      setRun(value);
      setActiveSeed(0);
      if (!stay) setPage("Impact Lab");
      setSaved(await api("/api/v1/observatory/runs"));
      setSelected(value.results[0].candidates[0]?.path || selected);
    } catch (e) {
      if (id === generation.current) setError(e.message);
    } finally {
      if (id === generation.current) setBusy(false);
    }
  }
  const result = run?.results?.[activeSeed],
    shown = result
      ? { ...result, candidates: result.candidates.slice(0, k) }
      : null;
  const displayGraph = useMemo(
    () => displaySnapshot(result, graph, historicalGraph),
    [result, graph, historicalGraph],
  );
  useEffect(() => {
    let active = true;
    setHistoricalGraph(null);
    if (result && graph && result.graph_revision !== graph.revision) {
      api(
        "/api/v1/observatory/graph?" +
          new URLSearchParams({ repo, revision: result.graph_revision }),
      )
        .then((value) => {
          if (active) setHistoricalGraph(value);
        })
        .catch((e) => {
          if (active)
            setError(
              "Full historical map unavailable; saved graph slice remains available. " +
                e.message,
            );
        });
    }
    return () => {
      active = false;
    };
  }, [result?.graph_revision, graph?.revision, repo]);
  const visible = (displayGraph?.nodes || [])
    .filter(
      (n) =>
        query &&
        (n.path + " " + n.qualified_name)
          .toLowerCase()
          .includes(query.toLowerCase()),
    )
    .slice(0, 30);
  const sourceResult = result || {
    repo,
    graph_revision: graph?.revision,
    entities: graph?.nodes,
  };
  const stale = !!result && result.graph_revision !== graph?.revision;
  async function explain() {
    const id = ++readingRequest.current;
    setError("");
    setReadingBusy(true);
    try {
      const value = await api("/api/v1/observatory/readings", {
        run: run.id,
        candidate: selected,
        provider,
        style,
        allow_hosted: consent,
      });
      if (id === readingRequest.current) setReading(value);
    } catch (e) {
      if (id === readingRequest.current) setError(e.message);
    } finally {
      if (id === readingRequest.current) setReadingBusy(false);
    }
  }
  async function load(id, compare = false) {
    try {
      const revisionOfRequest = generation.current;
      const value = await api("/api/v1/observatory/runs/" + id);
      if (revisionOfRequest !== generation.current) return;
      if (value.request.repo !== repo)
        throw new Error("Choose a saved scenario for the active repository");
      if (compare) {
        if (value.id === run?.id)
          throw new Error("Choose a different saved forecast to compare.");
        setComparison(value);
      } else {
        generation.current++;
        setBusy(false);
        setRun(value);
        setActiveSeed(0);
        setSelected(
          value.results[0].candidates[0]?.path || value.request.seeds[0],
        );
        setEntity("");
        setSeeds(value.request.seeds);
        setTarget(value.request.target);
        setRanker(value.request.ranker);
        setName(value.name);
        setPage("Impact Lab");
      }
    } catch (e) {
      setError(e.message);
    }
  }
  function exportRun(format) {
    if (!run) return;
    let content, type;
    if (format === "html") {
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(run, null, 2);
      content =
        '<!doctype html><meta charset="utf-8"><title>Neural Cartographer inspection plan</title><h1>Saved inspection plan</h1><p>Potential co-change ranking; not runtime failures or calibrated probabilities.</p>' +
        pre.outerHTML;
      type = "text/html";
    } else if (format === "csv") {
      const csv = (value) => '"' + String(value).replaceAll('"', '""') + '"';
      content =
        "path,reciprocal_rank_fusion,seed_ranks\n" +
        run.aggregate
          .map((r) =>
            [
              csv(/^[=+@-]/.test(r.path) ? "'" + r.path : r.path),
              r.rrf,
              csv(JSON.stringify(r.seed_ranks)),
            ].join(","),
          )
          .join("\n");
      type = "text/csv";
    } else {
      content = JSON.stringify(run, null, 2);
      type = "application/json";
    }
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cartographer-${run.id}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="observatory">
      {!controlled && <nav className="observatory-tabs" aria-label="Observatory sections">
        {pages.map((p) => (
          <button
            key={p}
            aria-current={page === p ? "page" : undefined}
            className={page === p ? "active" : ""}
            onClick={() =>
              p === "Repositories & Jobs" ? onJobs() : setPage(p)
            }
          >
            {p}
          </button>
        ))}
        <button onClick={onResearch}>Research Bench ↗</button>
      </nav>}
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {!controlled && <div className="observatory-heading">
        <div>
          <span className="section-tag">NEURAL CARTOGRAPHER / OBSERVATORY</span>
          <h2>{page}</h2>
          <p>
            {repo} ·{" "}
            <code>
              {graph?.revision?.slice(0, 12) || "Loading pinned snapshot…"}
            </code>
          </p>
        </div>
        <span className="snapshot-badge">
          FILE-LEVEL MODEL · SOURCE-LEVEL INSPECTION
        </span>
      </div>}
      {graph && (
        <>
          <div className="command-rail">
            <label>
              <span>Search files, classes, functions <kbd>/</kbd><Info text="Finds any file, class or function in the code as it was at the pinned commit. Picking a result opens it in the code city. Press / to jump here." /></span>
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find an actual entity…"
              />
            </label>
            <label>
              <span>Ranking model<Info text="Which model orders the files on these explore pages. The default, LambdaMART on 7 features, won the frozen Stage 2 study (54.9% Recall@5 against 49.1% for the best rule). The others are earlier or simpler methods, kept for comparison. Scores here are ranking values, not chances; the final explainable model with calibrated chances is on Predict impact." /></span>
              <select
                value={ranker}
                onChange={(e) => setRanker(e.target.value)}
              >
                {models.map((m) => (
                  <option key={m} value={m}>{modelName(m)}</option>
                ))}
              </select>
            </label>
            <button
              className="primary"
              disabled={busy || !selected}
              onClick={(e) => forecast(e, true)}
            >
              {busy ? "Forecast running…" : `Forecast ${selected ? selected.split("/").pop() : "selected file"} ↗`}
            </button>
          </div>
          {!!query && (
            <div className="search-results">
              {visible.length ? (
                visible.map((n) => (
                  <button
                    className="secondary"
                    key={n.id}
                    onClick={() => {
                      setSelected(n.path);
                      setEntity(n.kind === "file" ? "" : n.id);
                      setQuery("");
                      setPage("Code Metropolis");
                    }}
                  >
                    {n.kind} · {n.qualified_name || n.path}
                    <small>
                      {n.path} : {n.start || 1}
                    </small>
                  </button>
                ))
              ) : (
                <p>No matching entity in this pinned snapshot.</p>
              )}
            </div>
          )}
          {busy && run && (
            <p role="status">
              Previous saved run remains visible while a new forecast is
              running.
            </p>
          )}
          {stale && (
            <p className="alert">
              Historical result: {result.graph_revision.slice(0, 12)}. The city
              uses{" "}
              {displayGraph.slice
                ? "a saved graph slice while the full map loads"
                : "the full historical source map"}
              . Source and evidence retain that SHA.
            </p>
          )}
          {["Command Deck", "Code Metropolis"].includes(page) && (
            <>
              {changeOverlay && (
                <p className="result-note">
                  {changeOverlay.runtimeCoverage
                    ? "Observed patched-run coverage on the pinned source map."
                    : "Proposed-change ranking on the pinned source map."}{" "}
                  <button className="secondary" onClick={() => setChangeOverlay(null)}>Clear change overlay</button>
                </p>
              )}
              <CodeMetropolis
                graph={changeOverlay ? graph : displayGraph}
                selected={selected}
                onSelect={setSelected}
                onSelectEntity={setEntity}
                result={changeOverlay || shown}
                coveragePaths={changeOverlay?.runtimeCoverage}
                mode="city"
              />
              <button
                className="secondary"
                onClick={() => setTerrain(!terrain)}
              >
                {terrain
                  ? "Hide module risk terrain"
                  : "Show module risk terrain"}
              </button>
              {terrain && (
                <RiskTerrain
                  graph={changeOverlay ? graph : displayGraph}
                  result={changeOverlay || shown}
                  onSelect={setSelected}
                />
              )}
              {!result && !changeOverlay && terrain && (
                <p>
                  No prediction yet; neutral baseline heights carry no risk
                  claim.
                </p>
              )}
            </>
          )}
          {["Command Deck", "Code Metropolis"].includes(page) && (
            <Plain>
              Each building is a file (or a class or function inside it), grouped into districts by folder; height grows with
              the amount of code. <b>{selected || "The selected file"}</b> is preselected: press <b>Forecast</b> at the top to light up the
              files most likely to change with it (amber), with linked tests in green. Click any building to read its source below.
            </Plain>
          )}
          {page === "Command Deck" && (
            <div className="observatory-stats">
              {[
                ["Source entities", graph.nodes.length, "Files, classes, functions and methods found by parsing the code (it is never run)."],
                ["Files", graph.nodes.filter((n) => n.kind === "file").length, "Python files in the project at the pinned commit."],
                ["Resolved relations", graph.edges.length, "Links the parser could connect to a definition inside the project: imports, calls, inheritance and containment."],
                ["Unresolved / external", graph.quality.unresolved_edges, "Links to code outside the project (standard library, other packages) or names that could not be resolved statically, for example ones built at runtime."],
              ].map(([label, value, help]) => (
                <button key={label} onClick={() => setPage("Code Metropolis")}>
                  <small>{label}<Info text={help} /></small>
                  <strong>{value.toLocaleString()}</strong>
                </button>
              ))}
            </div>
          )}
          {["Code Metropolis", "Command Deck"].includes(page) && selected && (
            <section className="evidence-panel">
              <div className="section-heading">
                <h3>{selected}</h3>
                <button
                  className="secondary"
                  disabled={seeds.includes(selected) || seeds.length >= 5}
                  onClick={() => setSeeds([...seeds, selected])}
                >
                  ＋ Add owning file to scenario
                </button>
              </div>
              <Plain>
                The source of <code>{selected}</code> exactly as it was at the pinned commit. <b>Add owning file to scenario</b> adds it as
                a changed file on <b>Rehearse a change</b> (up to five). The <b>Code MRI</b> is a cutaway of this one file: its classes and
                functions stacked like floors, so you can see how it is organised.
              </Plain>
              <button className="secondary" onClick={() => setMRI(!mri)}>
                {mri ? "Hide Code MRI" : "Open Code MRI cutaway"}
              </button>
              {mri && (
                <CodeMRI
                  graph={changeOverlay ? graph : displayGraph}
                  path={selected}
                  onEntity={setEntity}
                />
              )}
              <p className="result-note">
                Use the entity selector to open the pinned source for a function.
                Change Intelligence provides separate file and symbol rankings.
              </p>
              <SymbolSource
                key={repo + selected + (changeOverlay ? graph : displayGraph).revision + entity}
                initialEntity={entity}
                result={{
                  repo,
                  graph_revision: (changeOverlay ? graph : displayGraph).revision,
                  entities: (changeOverlay ? graph : displayGraph).nodes,
                }}
                path={selected}
              />
            </section>
          )}
          <div hidden={page !== "Change Intelligence"}>
            <ChangeWorkbench
              key={repo + graph.revision}
              repo={repo}
              graph={graph}
              selectedPath={selected}
              onOverlay={(value) => {
                const covered = value.runtimeCoverage?.find((path) =>
                  graph.nodes.some((item) => item.kind === "file" && item.path === path),
                );
                setChangeOverlay(value);
                setEntity("");
                setSelected(value.seed || covered || "");
                setPage("Code Metropolis");
              }}
              onSelectPath={(path, symbol, forecast) => {
                const node = symbol && graph.nodes.find((item) => item.path === path && item.qualified_name === symbol);
                setEntity(node?.id || "");
                if (forecast) setChangeOverlay(forecast);
                setSelected(path);
                setPage("Code Metropolis");
              }}
            />
          </div>
          {page === "Impact Lab" && (
            <>
              <section className="analysis-panel">
                <h3>Rehearse a change</h3>
                <Plain>
                  A safe “what if”: nothing in the project is edited. A sample diff for <code>{selected}</code> is filled in below. Press
                  <b> Use changed files as seeds</b> to take the changed files from it (or keep the selected file), name the scenario and
                  press <b>Save &amp; forecast scenario</b>. With several seeds, the lists of each seed are merged with
                  <Term t="Reciprocal rank fusion"> reciprocal rank fusion</Term>: a file ranked high for any seed rises to the top. Saved
                  scenarios can be reopened and compared side by side below.
                </Plain>
                <label>
                  <span>Optional unified diff · preview only<Info text="Paste the output of git diff. Only the file names are used, to pick the seeds; the code itself is not changed or run." /></span>
                  <textarea
                    rows="4"
                    value={diff}
                    onChange={(e) => setDiff(e.target.value)}
                    placeholder="Paste a unified diff to select changed file seeds"
                  />
                </label>
                <button
                  className="secondary"
                  onClick={() => {
                    const paths = [
                      ...new Set(
                        [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(
                          (m) => m[1],
                        ),
                      ),
                    ];
                    const known = paths.filter((p) =>
                      graph.nodes.some(
                        (n) => n.kind === "file" && n.path === p,
                      ),
                    );
                    if (!known.length) {
                      setError(
                        "No changed Python files match this pinned source snapshot",
                      );
                      return;
                    }
                    if (known.length > 5) {
                      setError("Scenario limit is five seeds; narrow the diff");
                      return;
                    }
                    setSeeds(known);
                  }}
                >
                  Use changed files as seeds
                </button>
                <label>
                  Scenario name
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <p>
                  Seeds:{" "}
                  {seeds.length
                    ? seeds.join(" + ")
                    : selected || "Select a file in the city"}
                </p>
                {seeds.map((s) => (
                  <button
                    className="secondary"
                    key={s}
                    onClick={() => setSeeds(seeds.filter((v) => v !== s))}
                  >
                    Remove {s} ×
                  </button>
                ))}
                <label>
                  <span>Files to show<Info text="How many ranked files to display. The model ranks the top 100; this only changes how many you see." /></span>
                  <input
                    type="range"
                    min="1"
                    max="100"
                    value={k}
                    onChange={(e) => setK(+e.target.value)}
                  />
                  {k}
                </label>
                <button
                  className="primary"
                  disabled={busy || (!selected && !seeds.length)}
                  onClick={forecast}
                >
                  Save & forecast scenario
                </button>
                {target && <Plain>
                  This scenario is a <b>replay</b> of commit <code>{target.slice(0, 9)}</code> (chosen on History timeline): the forecast is
                  made from the code just before it, and after the forecast you can reveal which files that commit really changed, to check
                  the prediction.
                </Plain>}
                <p className="result-note">
                  Nothing in the project is edited. With several seeds, each seed gets its own forecast and the lists are merged; each
                  seed's own list stays available below.
                </p>
              </section>
              {run && (
                <>
                  {run.results.length > 1 && (
                    <label className="seed-inspection">
                      Inspect one seed's original result
                      <select
                        value={activeSeed}
                        onChange={(e) => {
                          const index = +e.target.value;
                          setActiveSeed(index);
                          setSelected(
                            run.results[index].candidates[0]?.path ||
                              run.request.seeds[index],
                          );
                          setEntity("");
                        }}
                      >
                        {run.results.map((r, i) => (
                          <option value={i} key={r.seed}>
                            {r.seed}
                          </option>
                        ))}
                      </select>
                      <small>
                        The aggregate queue combines ranks. The city, source
                        evidence and explanation below follow this selected
                        seed.
                      </small>
                    </label>
                  )}

                  {run.request.target && (
                    <div className="evidence-panel">
                      <p>
                        Replay finished. The forecast was made without knowing what the commit changed. Press the button to
                        compare it with what really happened.
                      </p>
                      <button
                        className="secondary"
                        onClick={async () => {
                          try {
                            setOutcome(
                              await api(
                                "/api/v1/observatory/runs/" +
                                  run.id +
                                  "/outcome",
                              ),
                            );
                          } catch (e) {
                            setError(e.message);
                          }
                        }}
                      >
                        Reveal what the commit really changed
                      </button>
                      {outcome && <OutcomeView outcome={outcome} shown={shown} k={k} />}
                    </div>
                  )}
                  <p className="v5-caption">
                    Saved as “{run.name}” · took {run.duration_seconds.toFixed(1)} s ·{" "}
                    {run.results.length > 1 ? `${run.results.length} seeds, lists merged (reciprocal rank fusion)` : "one seed"} ·
                    ranking values, not chances<Info text="The explore pages show ranking values: higher means more related. Calibrated chances are on Predict impact." />
                  </p>
                  <div className="filters">
                    <button
                      className="secondary"
                      onClick={() => exportRun("json")}
                    >
                      Export immutable run JSON
                    </button>
                    <button
                      className="secondary"
                      onClick={() => exportRun("csv")}
                    >
                      Export aggregate CSV
                    </button>
                    <button
                      className="secondary"
                      onClick={() => exportRun("html")}
                    >
                      Export inspection report HTML
                    </button>
                  </div>
                  {run.results.length > 1 && (
                    <>
                      <h4>Merged list for all seeds</h4>
                      <Plain>
                        One forecast was made for each changed file; the table merges them. A file near the top of any list, or present
                        in several lists, ranks high. The columns show where it stood in each separate list.
                      </Plain>
                      <MergedTable run={run} k={k} onPick={(r) => {
                        const bestSeed = Object.entries(r.seed_ranks).sort((a, b) => a[1] - b[1])[0]?.[0];
                        const index = run.results.findIndex((result) => result.seed === bestSeed);
                        if (index >= 0) setActiveSeed(index);
                        setSelected(r.path);
                      }} />
                    </>
                  )}
                  <CodeMetropolis
                    graph={displayGraph}
                    selected={selected}
                    onSelect={setSelected}
                    onSelectEntity={setEntity}
                    result={shown}
                  />
                  <ImpactResults
                    key={run.id + activeSeed + k}
                    result={shown}
                    selectedPath={selected}
                    onSelect={setSelected}
                  />
                </>
              )}
              <section className="evidence-panel">
                <h3>Saved scenarios & parallel universes</h3>
                <Plain>
                  Every forecast is saved. <b>Open</b> brings one back; <b>Compare</b> puts it next to the current one (“parallel
                  universes”): a flow chart shows how each file moved between the two rankings, and two cities show both forecasts with the
                  same camera. Use it to compare two models, or two ways of making the same change.
                </Plain>
                <p className="v5-caption">
                  Comparison uses the first seed of each forecast. Scores are only directly comparable when both use the same seed and
                  the same snapshot.
                </p>
                {saved
                  .filter((s) => s.request.repo === repo)
                  .map((s) => (
                    <div className="saved-run" key={s.id}>
                      <span>
                        {s.name} · {s.revision.slice(0, 8)} · {modelName(s.request.ranker)}
                      </span>
                      <button className="secondary" onClick={() => load(s.id)}>
                        Open
                      </button>
                      <button
                        className="secondary"
                        onClick={() => load(s.id, true)}
                      >
                        Compare
                      </button>
                    </div>
                  ))}
                {comparison && run && (
                  <>
                    <p>
                      {comparison.results[0].graph_revision ===
                      result.graph_revision
                        ? "Both forecasts read the same snapshot of the code, so the lists are directly comparable."
                        : "The two forecasts read different snapshots of the code; compare them only loosely."}
                    </p>
                    <RankFlow
                      left={run}
                      right={comparison}
                      onSelect={setSelected}
                    />
                    <div className="twin-grid">
                      {[run, comparison].map((v) => (
                        <section key={v.id}>
                          <h4>{v.name}</h4>
                          <CodeMetropolis
                            graph={displaySnapshot(v.results[0], graph, null)}
                            selected={selected}
                            onSelect={setSelected}
                            result={v.results[0]}
                            cameraBus={cameraBus}
                          />
                          <p>
                            {modelName(v.request.ranker)} ·{" "}
                            {v.results[0].graph_revision.slice(0, 12)}
                          </p>
                          <ol>
                            {v.results[0].candidates.slice(0, k).map((r) => (
                              <li key={r.path}>
                                {r.path} <small className="muted">ranking value {r.score.toFixed(2)}</small>
                              </li>
                            ))}
                          </ol>
                        </section>
                      ))}
                    </div>
                  </>
                )}
              </section>
            </>
          )}
          {page === "Evolution Observatory" && (
            <section className="evidence-panel">
              <EvolutionSculpture history={history} onCommit={setTarget} />
              <h3>Temporal Rift · actual pinned Git history</h3>
              <Plain>
                The sculpture and the list show the project's real commits over time (newest first). Picking a commit opens
                <b> Rehearse a change</b> set to that moment: the forecast is made from the code as it was just before the commit, and you
                can then reveal the files it really changed, a hands-on version of how the model was tested.
              </Plain>
              <div className="rd-steps">
                {[["1", "Pick a past commit", "from the list below (newest first)."], ["2", "Forecast", "Rehearse a change opens set to the code just before it; press Save & forecast."], ["3", "Reveal", "see which files the commit really changed and how many the forecast found."]].map(([n, h, d]) => (
                  <div key={n} className="rd-step"><span className="step-n">{n}</span><div><strong>{h}</strong><p>{d}</p></div></div>
                ))}
              </div>
              <p className="v5-caption">Main-line commits only. A commit not seen before can take a little longer, because its snapshot is built first.</p>
              <ol className="commit-ribbon">
                {history.map((h, i) => (
                  <li key={h.revision}>
                    <button
                      className="secondary"
                      onClick={() => {
                        setTarget(h.revision);
                        setPage("Impact Lab");
                      }}
                    >
                      <code>{h.revision.slice(0, 9)}</code>
                      <time>
                        {new Date(h.timestamp * 1000).toLocaleDateString()}
                      </time>
                      <span>{h.subject}</span>
                    </button>
                  </li>
                ))}
              </ol>
              {target && (
                <p>
                  Replaying commit <code>{target.slice(0, 10)}</code>.{" "}
                  <button className="secondary" onClick={() => setPage("Impact Lab")}>Open it in Rehearse ↗</button>{" "}
                  <button className="secondary" onClick={() => setTarget("")}>Back to the latest code</button>
                </p>
              )}
            </section>
          )}
          {page === "Evidence & Explainability" && (
            <section className="evidence-panel">
              <h3>Why is this file on the list?</h3>
              <Plain>
                Pick a suggested file under <b>Candidate</b>. Each box below holds one kind of evidence; a highlighted box means that kind
                of evidence was found for this file. The written summary never changes the ranking; hosted providers receive file paths
                and commit details only, never source code.
              </Plain>
              {!run ? (
                <p>
                  <button className="primary" disabled={busy || !selected} onClick={(e) => forecast(e, true, true)}>
                    {busy ? "Forecast running…" : `Run a forecast for ${selected || "the selected file"}`}
                  </button>{" "}
                  The evidence comes from a saved forecast; this runs one for the selected file.
                </p>
              ) : (
                <>
                  <label>
                    <span>Candidate<Info text="A file from the forecast's ranked list. Its evidence is shown below." /></span>
                    <select
                      value={selected}
                      onChange={(e) => setSelected(e.target.value)}
                    >
                      <option value="">Select ranked file</option>
                      {result.candidates.map((c, i) => (
                        <option key={c.path} value={c.path}>#{i + 1} {c.path}</option>
                      ))}
                    </select>
                  </label>
                  {(() => {
                    const index = result.candidates.findIndex((c) => c.path === selected);
                    const c = result.candidates[index];
                    if (!c) return <p className="v5-caption">Pick a file from the list above.</p>;
                    const why = reasons(c, result.seed);
                    const f = c.features || {};
                    return (
                      <div className="rd-evidence">
                        <Plain title="Summary">
                          <code>{c.path}</code> is <b>#{index + 1}</b> of {result.candidates.length} files for a change to <code>{result.seed}</code>.
                          {" "}{why.map((r) => r.text).join(". ")}.
                        </Plain>
                        <div className="prism-channels">
                          <section className={(c.channels || []).includes("structural") ? "present" : ""}>
                            <h4>{CHANNEL_NAMES.structural}<Info text={CHANNEL_HELP.structural} /></h4>
                            <p className="v5-caption">The chain of imports that connects the changed file to this one.</p>
                            <ImportChain chain={c.evidence?.import_path} />
                          </section>
                          <section className={(c.channels || []).includes("history") ? "present" : ""}>
                            <h4>{CHANNEL_NAMES.history}<Info text={CHANNEL_HELP.history} /></h4>
                            <p className="v5-caption">
                              {f.past_cochange_count ? `${f.past_cochange_count} earlier commits changed both files. The most recent ones (open on GitHub):` : "No earlier commit changed both files."}
                            </p>
                            <CommitLinks repo={repo} shas={c.evidence?.past_commits} />
                          </section>
                          <section className="present">
                            <h4>Measured numbers<Info text="The values the ranking model read for this pair of files." /></h4>
                            <table className="v5-table compact">
                              <tbody>
                                {Object.entries(f).map(([name, value]) => (
                                  <tr key={name}>
                                    <td>{FEATURE_WORDS[name]?.[0] || name}<Info text={FEATURE_WORDS[name]?.[1] || name} /></td>
                                    <td>{value == null ? "none" : name.includes("jaccard") || name.includes("proximity") ? `${Math.round(100 * value)}%` : Number.isInteger(value) ? value : value.toFixed(2)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </section>
                        </div>
                        <h4>What pushed it up the list<Info k="SHAP" /></h4>
                        <PushBars explanation={c.model_explanation} />
                      </div>
                    );
                  })()}

                  <h4>Optional: a written summary with sources</h4>
                  <p className="v5-caption">Turns the evidence above into a few sentences, each linked to the commit or import it comes from. It never changes the ranking.</p>
                  <label>
                    <span>Provider<Info text="Who writes the summary. Local: fixed templates on this computer, no AI model. Groq or Gemini: a hosted language model picks and words the evidence; it needs an API key on the server and your consent below." /></span>
                    <select
                      value={provider}
                      onChange={(e) => setProvider(e.target.value)}
                    >
                      <option value="local">Local deterministic</option>
                      <option value="groq">Groq · citation selection</option>
                      <option value="gemini">
                        Gemini · citation selection
                      </option>
                    </select>
                  </label>
                  <label>
                    <span>Reading style<Info text="Concise: a few short sentences. Technical: names the features and numbers. Evaluator: also states the limits of the evidence." /></span>
                    <select
                      value={style}
                      onChange={(e) => setStyle(e.target.value)}
                    >
                      {["concise", "technical", "evaluator"].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  {provider !== "local" && (
                    <label>
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                      />
                      Allow sending evidence paths and commit metadata to the
                      hosted provider; source code excluded.
                    </label>
                  )}
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      readingBusy ||
                      !result.candidates.some((c) => c.path === selected) ||
                      (provider !== "local" && !consent)
                    }
                    onClick={explain}
                  >
                    {readingBusy
                      ? "Selecting verified evidence…"
                      : "Explain with verified citations"}
                  </button>
                  {reading && (
                    <>
                      <h4>Written summary</h4>
                      <p className="v5-caption">{reading.status}</p>
                      <ul>
                        {reading.statements.map((s) => (
                          <li key={s.id}>
                            {s.text}{" "}
                            {s.url && (
                              <a href={s.url} target="_blank" rel="noreferrer">
                                [{s.id}] ↗
                              </a>
                            )}
                          </li>
                        ))}
                      </ul>
                      <p>{reading.limitation}</p>
                      <p className="v5-caption">Every sentence above is built from the evidence shown on this page; the bracketed links open the commit it cites.<Info text={"Fingerprint of the evidence used: " + reading.evidence_hash} /></p>
                    </>
                  )}
                </>
              )}
            </section>
          )}
          {page === "Test Constellation" && (
            <section className="evidence-panel">
              <h3>Which tests should I run after this change?</h3>
              {!result ? (
                <p>
                  <button className="primary" disabled={busy || !selected} onClick={(e) => forecast(e, true, true)}>
                    {busy ? "Forecast running…" : `Find tests for ${selected || "the selected file"}`}
                  </button>{" "}
                  This forecasts the change to the selected file and lists the test files most linked to it.
                </p>
              ) : (
                <>
                  <TestPlan
                    result={result}
                    selected={selected}
                    onSelect={setSelected}
                    testCount={graph.nodes.filter((n) => n.kind === "file" && isTest(n.path)).length}
                  />
                  <h4>Map of the links</h4>
                  <Plain>
                    Inner ring (cyan): the source files most likely to change with yours. Outer ring (green): the suggested tests. A line
                    means one file imports the other. A test with no line was suggested from history (they changed together before).
                    Click a dot to select that file.
                  </Plain>
                  <TestStars graph={displayGraph} result={shown} onSelect={setSelected} />
                  {selected && isTest(selected) && (
                    <>
                      <h4>Code of {selected}</h4>
                      <SymbolSource key={selected} result={sourceResult} path={selected} />
                    </>
                  )}
                </>
              )}
            </section>
          )}
          {page === "Settings & Provenance" && (
            <section className="evidence-panel">
              <h3>Immutable source. Honest predictions.</h3>
              <Plain>
                Where every number on the explore pages comes from. The code is read at one fixed commit (the snapshot) and never run.
                The final explainable model, with calibrated chances, is used on the <b>Predict &amp; explain</b> pages; the explore pages
                use the ranking model chosen at the top. The event log below records what the server did, as it happened.
              </Plain>
              <dl>
                <dt>Snapshot<Info text="The exact Git commit the code was read from. Results can be reproduced from it." /></dt>
                <dd><code>{graph.revision}</code></dd>
                <dt>Scope</dt>
                <dd>
                  Python files. Predictions are at file level (which files will change together); classes, functions and tests are
                  shown for inspection, and Change intelligence adds a separate function-level ranking.
                </dd>
                <dt>Model on these pages</dt>
                <dd>{modelName(ranker)}</dd>
                <dt>Scores<Info k="Calibration" /></dt>
                <dd>
                  Here: ranking values, higher means more related, not chances. On Predict impact: calibrated chances (Platt scaling),
                  so 30% means about 3 in 10 such files really changed.
                </dd>
                <dt>How the models were tested</dt>
                <dd>
                  On projects never used to build them, from the code just before each change and only earlier history. The final
                  model: 14 training, 3 validation and 8 unseen test projects (see Results). The earlier models are described on
                  Earlier studies.
                </dd>
                <dt>Written summaries</dt>
                <dd>
                  Optional. Without GROQ_API_KEY or GEMINI_API_KEY on the server, summaries use local templates. When enabled and
                  allowed, only file paths and commit details are sent, never source code.
                </dd>
                <dt>Security</dt>
                <dd>
                  Runs on this computer only (localhost). Repository code and tests are never executed by the explore pages.
                </dd>
              </dl>
              <p>
                <GoLink to="data">See every data source and real training examples ↗</GoLink>{" "}
                <button className="secondary" onClick={onResearch}>Open the results ↗</button>
              </p>
            </section>
          )}
          <section className="flight-recorder">
            <div className="section-heading">
              <h3>What the server just did</h3>
              <span className="snapshot-badge">LIVE SERVER LOG</span>
            </div>
            <Plain>
              A live log of what the server is doing: forecasts started and finished, explanations written, indexing jobs. Times are
              when the server saw each event; nothing is reconstructed afterwards.
            </Plain>
            <ol>
              {events
                .slice(-12)
                .reverse()
                .map((e) => (
                  <li key={e.sequence}>
                    <code>#{e.sequence}</code>
                    <time>
                      {new Date(e.observed_at * 1000).toLocaleTimeString()}
                    </time>
                    <strong>{EVENT_WORDS[e.type] || e.type.replaceAll("_", " ")}</strong>
                    <span>
                      {e.repo || e.state?.repo || ""}
                      {e.duration_seconds ? ` · ${e.duration_seconds.toFixed(1)} s` : ""}
                      {e.state?.status ? ` · ${e.state.status}` : ""}
                      {e.state?.progress?.stage && e.state.progress.stage !== "complete" ? ` · ${e.state.progress.stage}` : ""}
                    </span>
                  </li>
                ))}
            </ol>
          </section>
        </>
      )}
      {!graph && !error && (
        <p role="status">Reading the pinned source graph…</p>
      )}
    </div>
  );
}
