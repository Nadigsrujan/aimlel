import React, { useState, useEffect, useRef } from "react";
import { RANKER_NAMES } from "./labels.js";
import { createRoot } from "react-dom/client";
import ArchiveExplorer from "./components/ArchiveExplorer.jsx";
import Observatory from "./components/Observatory.jsx";
import ResearchPanel from "./components/ResearchPanel.jsx";
import JobHistory from "./components/JobHistory.jsx";
import ImpactResults from "./components/ImpactResults.jsx";
import V5Lab from "./components/V5Lab.jsx";
import Home from "./components/Home.jsx";
import Learn from "./components/Learn.jsx";
import Results from "./components/Results.jsx";
import { Guide, Info, NavCtx, PageHead, Plain, PlainProvider, PlainToggle, Term } from "./components/Explain.jsx";
import DataSources from "./components/DataSources.jsx";
import { NAV, PAGE_IDS, PAGE_INFO, OBSERVATORY, FROM_OBSERVATORY, V5_MODES, pageLabel } from "./pages.jsx";
import { api } from "./api/client.js";
import { DEMO_REPO, demoDefaults } from "./demo.js";
import "@xyflow/react/dist/style.css";
import "./style.css";
import "./ui.css";
const names = RANKER_NAMES;
function App() {
  const [catalog, setCatalog] = useState([]),
    [repo, setRepo] = useState(
      new URLSearchParams(window.location.search).get("repo") || "",
    ),
    [files, setFiles] = useState([]),
    [seed, setSeed] = useState("");
  const [search, setSearch] = useState(""),
    [seedSearch, setSeedSearch] = useState(""),
    [target, setTarget] = useState(""),
    [url, setUrl] = useState("");
  const [ranker, setRanker] = useState("combined-v1"),
    [rankers, setRankers] = useState([]),
    [topK, setTopK] = useState(10);
  const [result, setResult] = useState(null),
    [status, setStatus] = useState("Connecting to local engine…"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [job, setJob] = useState(null),
    [tab, setTabState] = useState(() => {
      const p = new URLSearchParams(window.location.search).get("page");
      return PAGE_IDS.includes(p) ? p : "home";
    }),
    [collapsed, setCollapsed] = useState(() => {
      try { return localStorage.getItem("nc-sidebar") === "collapsed"; } catch { return false; }
    }),
    [closedGroups, setClosedGroups] = useState({});
  const requestId = useRef(0);
  function setTab(next) {
    setTabState(next);
    const url = new URL(window.location.href);
    url.searchParams.set("page", next);
    if (url.href !== window.location.href) window.history.pushState(null, "", url);
    window.scrollTo({ top: 0 });
  }
  useEffect(() => {
    const onPop = () => {
      const p = new URLSearchParams(window.location.search).get("page");
      setTabState(PAGE_IDS.includes(p) ? p : "home");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    try { localStorage.setItem("nc-sidebar", collapsed ? "collapsed" : "open"); } catch { /* storage unavailable */ }
  }, [collapsed]);
  const current = catalog.find((r) => r.repo === repo);
  useEffect(() => {
    if (repo) {
      const url = new URL(window.location.href);
      url.searchParams.set("repo", repo);
      window.history.replaceState(window.history.state, "", url);
    }
  }, [repo]);
  async function refresh(preferred) {
    const rows = await api("/api/v1/catalog");
    setCatalog(rows);
    setRepo(
      (previous) =>
        preferred ||
        previous ||
        rows.find((r) => r.repo === DEMO_REPO && r.available)?.repo ||
        rows.find((r) => r.available)?.repo ||
        rows[0]?.repo ||
        "",
    );
  }
  useEffect(() => {
    Promise.all([
      refresh(),
      api("/api/v1/models").then((v) => {
        setRankers(v.rankers);
        // LambdaMART (7 features) won the frozen Stage 2 study, so it is the default here.
        setRanker(v.rankers.includes("xgboost-ltr-v2") ? "xgboost-ltr-v2" : v.default);
      }),
      api("/api/v1/jobs").then((rows) => {
        const active = rows.find((row) =>
          ["running", "cancelling"].includes(row.status),
        );
        if (active) {
          setJob({ id: active.job, repo: active.repo });
          setTab("connect");
        }
      }),
    ])
      .then(() => setStatus("Engine connected"))
      .catch((e) => setError(e.message));
    const timer = setInterval(() => {
      refresh().catch(() => {});
      api("/api/v1/models")
        .then((value) => setRankers(value.rankers))
        .catch(() => {});
    }, 15000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let active = true;
    requestId.current++;
    setBusy(false);
    setFiles([]);
    setSeed("");
    setResult(null);
    setError("");
    if (!repo || !current?.available) return;
    if (target && !/^[0-9a-f]{40}$/.test(target)) {
      setStatus("Enter a complete 40-character commit SHA");
      return;
    }
    setStatus("Loading snapshot…");
    api("/api/files?" + new URLSearchParams({ repo, target }))
      .then(async (rows) => {
        const { seed: preferred } = await demoDefaults(repo);
        if (active) {
          setFiles(rows);
          setSeed(rows.includes(preferred) ? preferred : rows[0] || "");
          setStatus(
            rows.length ? "Snapshot ready" : "No supported Python files",
          );
        }
      })
      .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [repo, target, current?.available]);
  useEffect(() => {
    if (!job) return;
    let active = true,
      timer;
    async function poll() {
      try {
        const v = await api("/api/v1/jobs/" + job.id);
        if (!active) return;
        if (v.status === "running" || v.status === "cancelling") {
          const progress = v.progress || {};
          setStatus(
            `${v.status === "cancelling" ? "Stopping" : "Indexing"} ${job.repo} · ${progress.stage || "starting"}${progress.commits_scanned ? ` · ${progress.commits_scanned.toLocaleString()} commits` : ""} · ${progress.elapsed_seconds || 0}s`,
          );
          timer = setTimeout(poll, 1500);
        } else {
          setJob(null);
          if (v.error) {
            setError(v.error);
            setStatus(job.repo + " was not added");
          }
          else if (v.status === "processed") {
            await refresh(job.repo);
            setTab("forecast");
            setStatus(v.warning || "Repository indexed");
          } else setStatus("Indexing cancelled");
        }
      } catch (e) {
        if (active) {
          setError(e.message);
          setJob(null);
        }
      }
    }
    poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job]);
  async function run(e) {
    e.preventDefault();
    const id = ++requestId.current;
    setBusy(true);
    setError("");
    setStatus("Tracing repository evidence…");
    try {
      const value = await api("/api/v1/analysis", {
        repo,
        seed,
        target,
        ranker,
        top_k: Number(topK),
      });
      if (id === requestId.current) {
        setResult(value);
        setStatus("Analysis complete");
      }
    } catch (e) {
      if (id === requestId.current) setError(e.message);
    } finally {
      if (id === requestId.current) setBusy(false);
    }
  }
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const v = await api("/api/v1/jobs", { url });
      setJob({ id: v.job, repo: v.repo });
      setUrl("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel() {
    try {
      await api("/api/v1/jobs/" + job.id + "/cancel", {});
      setJob(null);
      setStatus("Indexing cancelled");
    } catch (e) {
      setError(e.message);
    }
  }
  const available = catalog.filter((r) => r.available).length;
  const [group, , icon, label] = pageLabel(tab);
  const info = PAGE_INFO[tab];
  const needsRepo = V5_MODES.includes(tab) || OBSERVATORY[tab] || tab === "quick";
  const nav = { go: setTab, page: tab };
  return (
    <NavCtx.Provider value={nav}>
    <div className={"shell" + (collapsed ? " collapsed" : "")}>
      <aside className="side" aria-label="Main navigation">
        <div className="side-top">
          <button className="brand2" onClick={() => setTab("home")} title="Home">
            <span className="mark">N</span>
            <span className="brand-text">Neural Cartographer<small>change impact, explained</small></span>
          </button>
        </div>
        <nav className="side-nav">
          {NAV.map(([name, items]) => (
            <div key={name} className={"side-group" + (closedGroups[name] ? " closed" : "")}>
              <button className="side-group-head" onClick={() => setClosedGroups({ ...closedGroups, [name]: !closedGroups[name] })} aria-expanded={!closedGroups[name]}>
                <span>{name}</span><span className="chev">▾</span>
              </button>
              {!closedGroups[name] && items.map(([id, ic, text]) => (
                <button key={id} className={"side-item" + (tab === id ? " active" : "")} onClick={() => setTab(id)} title={collapsed ? text : undefined} aria-current={tab === id ? "page" : undefined}>
                  <span className="ic">{ic}</span><span className="tx">{text}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <span className="live-dot" /><span className="tx">{available} of {catalog.length} repositories ready</span>
        </div>
      </aside>
      <div className="main">
        <header className="bar">
          <button className="icon-btn" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} title={collapsed ? "Expand sidebar" : "Collapse sidebar"}>☰</button>
          <div className="crumbs"><span>{group}</span><span className="sep">/</span><b>{label}</b></div>
          <label className="repo-pick">
            <span>Repository<Info text="The project every page works on. Grey entries are listed but not indexed on this machine yet." /></span>
            <select value={repo} onChange={(e) => setRepo(e.target.value)} aria-label="Repository">
              {!catalog.some((r) => r.repo === repo) && repo && <option>{repo}</option>}
              {catalog.map((r) => <option key={r.repo} value={r.repo} disabled={!r.available}>{r.repo}{r.available ? "" : " (not indexed)"}</option>)}
            </select>
          </label>
          <PlainToggle />
          <a className="bar-link" href="/assets/evaluator-guide.html" target="_blank" rel="noreferrer">Evaluator guide ↗</a>
        </header>
        <main className="content">
          {info && (
            <PageHead eyebrow={group} title={info.title} lead={info.lead}
              right={needsRepo && repo ? <span className="chip">Repository <code>{repo}</code></span> : null}>
              <Plain>{info.plain}</Plain>
              {info.steps && (
                <Guide title="How to use this page">
                  <ol>{info.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                </Guide>
              )}
            </PageHead>
          )}
          {error && (
            <div className="alert" role="alert">
              <strong>Action needed</strong>
              <span>{error}</span>
              <button onClick={() => setError("")} aria-label="Dismiss error">×</button>
            </div>
          )}
          {tab === "home" ? (
            <Home catalog={catalog} repo={repo} />
          ) : tab === "learn" ? (
            <Learn />
          ) : tab === "results" ? (
            <Results />
          ) : tab === "data" ? (
            <DataSources />
          ) : V5_MODES.includes(tab) ? (
            <V5Lab repo={repo} catalog={catalog} mode={tab} />
          ) : OBSERVATORY[tab] ? (
            repo && (
              <Observatory
                repo={repo}
                page={OBSERVATORY[tab]}
                onPage={(p) => FROM_OBSERVATORY[p] && setTab(FROM_OBSERVATORY[p])}
                onJobs={() => setTab("connect")}
                onResearch={() => setTab("results")}
              />
            )
          ) : tab === "archive" ? (
            <ResearchPanel />
          ) : tab === "connect" ? (
            <section className="card connect-card">
              <form onSubmit={submit} className="connect-form">
                <label>
                  GitHub repository address
                  <input type="url" placeholder="https://github.com/owner/repository" required value={url} onChange={(e) => setUrl(e.target.value)} />
                </label>
                <button className="primary" disabled={busy || !!job}>{job ? "Indexing…" : "Index repository"}</button>
              </form>
              <div className="grid-3">
                {[
                  ["1", "Pin the revision", "The latest commit is fixed by its SHA, so every result can be reproduced later."],
                  ["2", "Build the map", "Every Python file is parsed (never executed) to find classes, functions and imports."],
                  ["3", "Read the history", "The Git log is mined for which files changed together, when, and by whom."],
                ].map(([n, t, d]) => (
                  <div key={n} className="card soft step-card"><span className="step-n">{n}</span><h3>{t}</h3><p>{d}</p></div>
                ))}
              </div>
              <Plain>Indexing a medium project takes a few minutes; the progress shows in the status line at the bottom. Only public GitHub repositories are supported, and no code from the repository is ever run.</Plain>
              <ArchiveExplorer />
              <JobHistory onRetry={(value) => setJob({ id: value.job, repo: value.repo })} />
            </section>
          ) : (
            <>
              <section className="card">
                <form onSubmit={run} className="quick-form">
                  <label className="seed-label">
                    <span>File you are changing<Info k="Seed file" /></span>
                    <input placeholder="Filter Python files…" aria-label="Filter seed files" value={seedSearch} onChange={(e) => setSeedSearch(e.target.value)} />
                    <select aria-label="Seed file" value={seed} onChange={(e) => setSeed(e.target.value)} disabled={!files.length}>
                      {files.filter((f) => f === seed || f.toLowerCase().includes(seedSearch.toLowerCase())).map((f) => <option key={f}>{f}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>Ranking method<Info text="Which method sorts the files. The default, LambdaMART on 7 features, won the frozen Stage 2 study. 'GraphSAGE · learned fusion' is the Stage 1 graph network; the others are simple rules (co-change, imports, folders, code similarity)." /></span>
                    <select value={ranker} onChange={(e) => setRanker(e.target.value)}>
                      {rankers.map((r) => <option key={r} value={r}>{names[r] || r}</option>)}
                    </select>
                  </label>
                  <label className="topk">
                    <span>How many<Info text="How many files to list." /></span>
                    <input type="number" min="1" max="100" value={topK} onChange={(e) => setTopK(e.target.value)} />
                  </label>
                  <button className="primary" disabled={busy || !seed}>{busy ? "Tracing…" : "Find related files"}</button>
                </form>
                <details className="advanced">
                  <summary>Replay a past commit <span>optional</span></summary>
                  <label>
                    <span>Commit SHA<Info text="A full 40-character commit ID. The analysis then uses the code as it was just before that commit (its parent snapshot)." /></span>
                    <input value={target} onChange={(e) => setTarget(e.target.value.trim())} maxLength={40} placeholder="Full 40-character SHA" />
                  </label>
                </details>
              </section>
              {result ? (
                <>
                  <ImpactResults key={repo + result.graph_revision + seed + ranker} result={result} />
                </>
              ) : (
                <section className="card empty-state">
                  <h3>{busy ? "Following the connections…" : current?.available ? "Pick a file and press “Find related files”." : "This repository is not indexed on this machine yet."}</h3>
                  <p className="muted">{current?.available ? "Results appear here with the evidence for each file." : "Choose another repository at the top, or add it on the Add a repository page."}</p>
                </section>
              )}
            </>
          )}
        </main>
        <div className="statusbar2" role="status" aria-live="polite">
          <span><i className="live-dot" />{status}</span>
          {job && <button onClick={cancel}>Cancel indexing</button>}
          <span className="muted">Neural Cartographer · local workspace</span>
        </div>
      </div>
    </div>
    </NavCtx.Provider>
  );
}
createRoot(document.getElementById("root")).render(<PlainProvider><App /></PlainProvider>);
