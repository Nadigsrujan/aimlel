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
import { TestPlan, MergedTable, RehearseAnswer, CompareAnswer, OutcomeView, ImportChain, CommitLinks, PushBars, reasons, isTest, FEATURE_WORDS } from "./Readable.jsx";
import { GoLink, Info, Plain, Term } from "./Explain.jsx";
import { demoDefaults, samplePatch } from "../demo.js";
import { rehearsalExamples } from "../examples.js";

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
  prediction_failed: "Forecast failed",
};

/** Lets the evidence and tests pages switch to another changed file without leaving the page. */
function ChangedFilePicker({ files, seed, busy, label, onRun }) {
  const [path, setPath] = useState(seed);
  useEffect(() => setPath(seed), [seed]);
  return (
    <div className="rd-switch">
      <label>
        <span>File you are changing<Info text="The answers on this page are for a change to this file. Pick another file and press the button to redo the forecast for it." /></span>
        <select value={path} onChange={(e) => setPath(e.target.value)}>
          {files.map((f) => <option key={f}>{f}</option>)}
        </select>
      </label>
      <button className={path === seed ? "secondary" : "primary"} disabled={busy || path === seed} onClick={() => onRun(path)}>
        {busy ? "Forecast running…" : label}
      </button>
    </div>
  );
}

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
    [allCommits, setAllCommits] = useState(false),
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
        setPracticeSeed(first?.path || "");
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
  // Opens Rehearse set to just before a past commit, starting from a file that commit really changed.
  function replay(commit) {
    setTarget(commit.revision);
    setSeeds([commit.replay_seed]);
    setRun(null);
    setComparison(null);
    setSelected(commit.replay_seed);
    setName("Replay of " + commit.revision.slice(0, 9));
    setPage("Impact Lab");
  }
  function stopReplay() {
    setTarget("");
    setSeeds([]);
    setName("Change rehearsal");
    if (!graph.nodes.some((n) => n.kind === "file" && n.path === selected))
      setSelected(graph.nodes.find((n) => n.kind === "file")?.path || "");
  }
  async function rehearse(x) {
    if (target) stopReplay();
    setComparison(null);
    await forecast(null, true, true, x.seeds, x.title + ": " + x.what);
  }
  async function forecast(e, selectedOnly = false, stay = false, path = selected, label = "") {
    e?.preventDefault();
    const id = ++generation.current;
    // Only the Rehearse button replays a past commit; every other forecast reads the latest code.
    const at = selectedOnly ? "" : target;
    if (selectedOnly && target) stopReplay();
    const requestedSeeds = selectedOnly
      ? [].concat(path)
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
        target: at,
        ranker,
        name: label || (selectedOnly && target ? "Change rehearsal" : name),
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
  const files = (displayGraph?.nodes || []).filter((n) => n.kind === "file").map((n) => n.path).sort();
  const planned = seeds.length ? seeds : [selected].filter(Boolean);
  const [practiceSeed, setPracticeSeed] = useState("");
  const practice = useMemo(() => (graph ? rehearsalExamples(repo, graph, practiceSeed) : []), [repo, graph, practiceSeed]);
  const sameFiles = !run || (run.request.seeds.join("|") === planned.join("|") && (run.request.target || "") === target);
  const stale = !!result && result.graph_revision !== graph?.revision;
  // An old message must not follow the user to another tab.
  useEffect(() => { setError(""); }, [page]);
  // These tabs open with the ready example already worked out: reuse the saved run for it, or make it once.
  const autoLoaded = useRef("");
  useEffect(() => {
    const wanted = ["Impact Lab", "Evidence & Explainability", "Test Constellation"].includes(page);
    if (!wanted || !graph || graph.repo !== repo || !selected || run || busy || target || seeds.length || autoLoaded.current === repo) return;
    autoLoaded.current = repo;
    const id = generation.current;
    (async () => {
      const list = await api("/api/v1/observatory/runs").catch(() => []);
      const match = list.find((s) => s.request.repo === repo && !s.request.target && s.request.ranker === ranker &&
        s.revision === graph.revision && s.request.seeds.length === 1 && s.request.seeds[0] === selected);
      const value = match && (await api("/api/v1/observatory/runs/" + match.id).catch(() => null));
      if (id !== generation.current) return;
      if (!value) return forecast(null, true, true);
      setSeeds(value.request.seeds);
      setRun(value);
      setActiveSeed(0);
      setSelected(value.results[0].candidates[0]?.path || selected);
    })();
  }, [page, graph, selected, run, busy, target, seeds, repo, ranker]);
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
  const rankerPicker = (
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
  );
  const inCity = ["Command Deck", "Code Metropolis"].includes(page);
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
          {inCity && <div className="command-rail">
            <label>
              <span>Search files, classes, functions <kbd>/</kbd><Info text="Finds any file, class or function in the code as it was at the pinned commit. Picking a result opens it in the code city. Press / to jump here." /></span>
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find an actual entity…"
              />
            </label>
            {rankerPicker}
            <button
              className="primary"
              disabled={busy || !selected}
              onClick={(e) => forecast(e, true)}
            >
              {busy ? "Forecast running…" : `Forecast ${selected ? selected.split("/").pop() : "selected file"} ↗`}
            </button>
          </div>}
          {inCity && !!query && (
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
              You are looking at a past version of the project (<code>{result.graph_revision.slice(0, 9)}</code>), because the open
              forecast replays an old commit. The city, evidence and tests all show the code as it was then.
              {displayGraph.slice && " The full map of that version is still loading; part of it is shown."}{" "}
              <button className="secondary" onClick={() => { stopReplay(); setRun(null); setComparison(null); }}>Back to the latest code</button>
            </p>
          )}
          {["Command Deck", "Code Metropolis"].includes(page) && (
            <>
              {changeOverlay && (
                <p className="result-note">
                  {changeOverlay.runtimeCoverage
                    ? "The city is showing which files the tests really ran (from Change intelligence)."
                    : "The city is showing the forecast from Change intelligence."}{" "}
                  <button className="secondary" onClick={() => setChangeOverlay(null)}>Remove it from the city</button>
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
                  ? "Hide risk terrain (hills by folder)"
                  : "Show risk terrain (hills by folder)"}
              </button>
              {terrain && (
                <RiskTerrain
                  graph={changeOverlay ? graph : displayGraph}
                  result={changeOverlay || shown}
                  onSelect={setSelected}
                />
              )}
            </>
          )}
          {["Command Deck", "Code Metropolis"].includes(page) && (
            <Plain>
              Each building is one file; buildings in the same folder stand together, and a longer file is a taller building.{" "}
              {shown
                ? <>The amber buildings are the {shown.candidates.length} files most likely to need a change when <b>{shown.seed}</b> (white)
                  changes. The best one is <b>{shown.candidates[0]?.path}</b>.</>
                : <><b>{selected || "The selected file"}</b> is selected: press <b>Forecast</b> at the top to light up the files most
                  likely to change with it (amber).</>}{" "}
              Green buildings are test files. Click any building to read its code below.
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
                  {seeds.includes(selected) ? "✓ In your scenario" : seeds.length >= 5 ? "Scenario is full (5 files)" : "＋ Add to Rehearse a change"}
                </button>
              </div>
              <Plain>
                The source of <code>{selected}</code> exactly as it was at the pinned commit. <b>Add to Rehearse a change</b> adds it as
                one of the files you plan to change there (up to five). The <b>Code MRI</b> is a cutaway of this one file: its classes and
                functions stacked like floors, so you can see how it is organised.
              </Plain>
              <button className="secondary" onClick={() => setMRI(!mri)}>
                {mri ? "Hide Code MRI" : "Open Code MRI (what is inside this file)"}
              </button>
              {mri && (
                <CodeMRI
                  graph={changeOverlay ? graph : displayGraph}
                  path={selected}
                  onEntity={setEntity}
                />
              )}
              <p className="v5-caption">Pick a class or function in the box below to jump to its code.</p>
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
              active={page === "Change Intelligence"}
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
                <h3><span className="rd-num">1</span> Which files are you planning to change?</h3>
                <Plain>
                  Think of this as a practice run. You say “I am going to edit this file”, and the tool answers “then you will probably
                  have to touch these files too”. Nothing in the project is really edited.
                </Plain>
                {!target && practice.length > 0 && <>
                  <p className="v5-caption">Try a ready example. Real changes often touch several files at once, so two of them start from more than one.</p>
                  <div className="rd-examples">
                    {practice.map((x) => (
                      <button key={x.title} type="button" disabled={busy} aria-pressed={x.seeds.join("|") === planned.join("|")} onClick={() => rehearse(x)}>
                        <small>{x.title}</small>
                        <strong>{x.what}</strong>
                        <span>{x.seeds.map((p) => p.split("/").pop()).join(" + ")}</span>
                      </button>
                    ))}
                  </div>
                  <p className="v5-caption">Or choose your own files. Files you plan to change:</p>
                </>}
                <div className="rd-chips">
                  {planned.map((s) => (
                    <span className="rd-chip" key={s}>
                      <code>{s}</code>
                      {!target && planned.length > 1 && <button type="button" aria-label={"Remove " + s} title="Remove" onClick={() => setSeeds(planned.filter((v) => v !== s))}>×</button>}
                    </span>
                  ))}
                </div>
                {!target && planned.length < 5 && <div className="rd-switch">
                  <label>
                    <span>{planned.length > 1 ? "Add another file" : "Change it, or add more (up to 5)"}</span>
                    <select value="" onChange={(e) => e.target.value && setSeeds([...planned, e.target.value])}>
                      <option value="">Choose a file to add…</option>
                      {files.filter((f) => !planned.includes(f)).map((f) => <option key={f}>{f}</option>)}
                    </select>
                  </label>
                </div>}
                {target && <Plain title="Replay mode">
                  This scenario replays commit <code>{target.slice(0, 9)}</code>
                  {(() => { const c = history.find((h) => h.revision === target); return c ? <> (“{c.subject}”)</> : null; })()}. The forecast
                  is made from the code just before it, starting from <code>{planned[0]}</code>, one of the files it changed.
                  Afterwards you can reveal the other files it changed and see how many were found.{" "}
                  <button className="link" type="button" onClick={stopReplay}>Stop replaying, use the latest code</button>
                </Plain>}
                <button
                  className="primary"
                  disabled={busy || !planned[0]}
                  onClick={forecast}
                >
                  {busy ? "Working it out…" : "Show what else may need changes"}
                </button>
                <details className="rd-more">
                  <summary>More options (you can skip these)</summary>
                  <label>
                    Name for this practice run
                    <input value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    <span>Files listed under “All details”: {k}<Info text="How many ranked files to display. The model ranks the top 100; this only changes how many you see." /></span>
                    <input type="range" min="1" max="100" value={k} onChange={(e) => setK(+e.target.value)} />
                  </label>
                  {rankerPicker}
                  {!target && <>
                    <label>
                      <span>Take the files from a git diff<Info text="Paste the output of git diff. Only the file names are used; the code itself is not changed or run." /></span>
                      <textarea rows="4" value={diff} onChange={(e) => setDiff(e.target.value)} placeholder="Paste the output of git diff" />
                    </label>
                    <button
                      type="button"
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
                        "None of the files in this diff are Python files of this project. Paste the output of git diff from the project.",
                      );
                      return;
                    }
                    if (known.length > 5) {
                      setError("A practice run can hold up to 5 files, and this diff has more. Remove some of them.");
                      return;
                    }
                    setSeeds(known);
                  }}
>
                      Use the files in this diff
                    </button>
                  </>}
                </details>
              </section>
              {run && (
                <>
                  <section className="analysis-panel">
                    <h3><span className="rd-num">2</span> What else may need changes</h3>
                    {!sameFiles && <p className="alert">You changed step 1. This answer is still for {run.request.seeds.map((p) => p.split("/").pop()).join(" + ")}; press the green button to update it.</p>}
                    {run.request.seeds.length > 1 && <Plain title="Several files at once">
                      You are changing {run.request.seeds.length} files. The tool made one list for <b>each</b> of them and then joined the
                      lists: a file that is high in one list, or appears in several, comes first. “Points to it” shows which of your files
                      led to each suggestion.
                    </Plain>}
                    <RehearseAnswer run={run} />
                    {run.request.target && (
                      <div className="rd-replay">
                        <h4>Was the guess right?</h4>
                        <p>This was a real commit from the past, so the true answer is known. The guess was made without seeing it.</p>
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
                  </section>
                  <details className="rd-section">
                    <summary>All details: the map, the full list, the evidence and downloads</summary>
                    <Plain>
                      Everything behind the answer above. The map shows the changed file in white and the suggested files in amber. Under it
                      is the full list; click a file there to see its code and why it was suggested.
                    </Plain>
                  {run.results.length > 1 && (
                    <>
                      <h4>One list for all the files you change</h4>
                      <p className="v5-caption">
                        Each file you change gets its own list. This table joins them: a file near the top of any list, or in several lists,
                        comes first. The middle column shows its place in each list.
                      </p>
                      <MergedTable run={run} k={k} onPick={(r) => {
                        const bestSeed = Object.entries(r.seed_ranks).sort((a, b) => a[1] - b[1])[0]?.[0];
                        const index = run.results.findIndex((result) => result.seed === bestSeed);
                        if (index >= 0) setActiveSeed(index);
                        setSelected(r.path);
                      }} />
                    <label className="seed-inspection">
                      The map and evidence below are for this changed file:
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
                    </label>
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
                  <div className="filters">
                    <button
                      className="secondary"
                      onClick={() => exportRun("json")}
                    >
                      Download everything (JSON)
                    </button>
                    <button
                      className="secondary"
                      onClick={() => exportRun("csv")}
                    >
                      Download the list (CSV, for Excel)
                    </button>
                    <button
                      className="secondary"
                      onClick={() => exportRun("html")}
                    >
                      Download as a web page (HTML)
                    </button>
                  </div>
                  </details>
                </>
              )}
              <details className="rd-section" open={!!comparison || undefined}>
                <summary>Earlier practice runs ({saved.filter((s) => s.request.repo === repo).length}): open or compare</summary>
                <Plain>
                  Every run is saved here. <b>Open</b> shows its answer again. <b>Compare</b> puts it next to the answer you have open now, for
                  example to see whether changing file A affects more files than changing file B.
                </Plain>
                {!run && <p className="v5-caption">To compare, first run or open one, then press Compare on another.</p>}
                <div className="rd-savedlist">
                {saved
                  .filter((s) => s.request.repo === repo)
                  .map((s) => (
                    <div className="saved-run" key={s.id}>
                      <span>
                        {s.name} · {s.request.seeds.map((p) => p.split("/").pop()).join(" + ")} · {modelName(s.request.ranker)} ·{" "}
                        {new Date(s.created * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                        {s.request.target ? " · replay" : ""}{s.id === run?.id ? " · open now" : ""}
                      </span>
                      <button className="secondary" onClick={() => load(s.id)}>
                        Open
                      </button>
                      <button
                        className="secondary"
                        disabled={!run || s.id === run.id}
                        onClick={() => load(s.id, true)}
                      >
                        Compare
                      </button>
                    </div>
                  ))}
                </div>
                {comparison && run && (
                  <>
                    <CompareAnswer left={run} right={comparison} />
                    <details className="rd-more">
                      <summary>Show the comparison as a chart and two maps</summary>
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
                    </details>
                  </>
                )}
              </details>
            </>
          )}
          {page === "Evolution Observatory" && (
            <section className="evidence-panel">
              <EvolutionSculpture history={history} onCommit={replay} />
              <h3>Replay a past commit: was the forecast right?</h3>
              <Plain>
                This is a time machine and a quiz for the model. Pick an old commit: the tool rewinds the code to just before it, tells the
                model only <b>one</b> of the files that commit changed, and asks it to guess the rest. Then you reveal the real answer.
                It is the same way the model was tested in the study.
              </Plain>
              <div className="rd-steps">
                {[["1", "Pick a past commit", "from the list below (newest first)."], ["2", "Forecast", "Rehearse a change opens with the code rewound and one changed file filled in; press the green button."], ["3", "Reveal", "see which files the commit really changed and how many the forecast found."]].map(([n, h, d]) => (
                  <div key={n} className="rd-step"><span className="step-n">{n}</span><div><strong>{h}</strong><p>{d}</p></div></div>
                ))}
              </div>
              <p className="v5-caption">
                {history.filter((h) => h.replayable).length} of the {history.length} commits listed can be replayed. A commit needs at least
                two edited Python files (one to start from, one to guess) and must not be a merge, which only joins other commits.
                The first replay of a commit takes a little longer, because that old version of the code is read first.
              </p>
              <label className="rd-check">
                <input type="checkbox" checked={allCommits} onChange={(e) => setAllCommits(e.target.checked)} /> Also list commits that
                cannot be replayed
              </label>
              <ol className="commit-ribbon">
                {history.filter((h) => allCommits || h.replayable).map((h) => (
                  <li key={h.revision}>
                    <button
                      className="secondary"
                      disabled={!h.replayable}
                      onClick={() => replay(h)}
                    >
                      <code>{h.revision.slice(0, 9)}</code>
                      <time>
                        {new Date(h.timestamp * 1000).toLocaleDateString()}
                      </time>
                      <span>
                        {h.subject}
                        <small className="muted">
                          {" "}· {h.changed_python_files} Python {h.changed_python_files === 1 ? "file" : "files"}
                          {h.replayable ? `, starts from ${h.replay_seed.split("/").pop()}` : h.merge ? ", merge" : ""}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              {target && (
                <p>
                  Replaying commit <code>{target.slice(0, 10)}</code>.{" "}
                  <button className="secondary" onClick={() => setPage("Impact Lab")}>Open it in Rehearse ↗</button>{" "}
                  <button className="secondary" onClick={stopReplay}>Back to the latest code</button>
                </p>
              )}
            </section>
          )}
          {page === "Evidence & Explainability" && (
            <section className="evidence-panel">
              <h3>Why is this file on the list?</h3>
              <Plain>
                You change one file; the model suggests others. Pick a suggested file under <b>Suggested file to explain</b>. Each box below holds one kind of evidence; a highlighted box means that kind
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
                  <ChangedFilePicker files={files} seed={result.seed} busy={busy} label="Show evidence for this file's forecast"
                    onRun={(p) => forecast(null, true, true, p)} />
                  <label>
                    <span>Suggested file to explain<Info text="A file from the forecast's ranked list. Its evidence is shown below." /></span>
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
                      <option value="local">Local: fixed templates, nothing leaves this computer</option>
                      <option value="groq">Groq (online AI, needs a key)</option>
                      <option value="gemini">
                        Gemini (online AI, needs a key)
                      </option>
                    </select>
                  </label>
                  <label>
                    <span>Reading style<Info text="Short: a few sentences. Detailed: every past commit and measured number. Reviewer: the ranking value first, then the main evidence." /></span>
                    <select
                      value={style}
                      onChange={(e) => setStyle(e.target.value)}
                    >
                      {["concise", "technical", "evaluator"].map((s) => (
                        <option key={s} value={s}>{{ concise: "Short", technical: "Detailed, with the numbers", evaluator: "For a reviewer: score and main evidence" }[s]}</option>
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
                  <ChangedFilePicker files={files} seed={result.seed} busy={busy} label="Find tests for this file"
                    onRun={(p) => forecast(null, true, true, p)} />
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
              <h3>Where the results come from</h3>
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
          {page === "Settings & Provenance" && <section className="flight-recorder">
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
          </section>}
        </>
      )}
      {!graph && !error && (
        <p role="status">Reading the pinned source graph…</p>
      )}
    </div>
  );
}
