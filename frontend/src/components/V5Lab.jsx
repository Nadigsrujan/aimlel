import React, { useEffect, useMemo, useState } from "react";
import { modelName } from "../labels.js";
import { api } from "../api/client.js";

const CHANNEL_LABEL = {
  history: "History",
  ownership: "Ownership",
  structure: "Structure",
  semantic: "Code semantics",
  graph: "Graph neural net",
};
const J_LABEL = {
  J1_learning_to_rank: "Learning to rank vs best heuristic",
  J2_feature_set: "Extended feature set vs baseline features",
  J3_tuning: "Optuna tuning vs defaults",
  J4_graph_neural_network: "Graph neural network channel",
  J5_code_embeddings: "Code embeddings channel",
  J6_contrastive_head: "CoEmbed head vs raw embeddings",
  J7_calibration: "Platt calibration",
  J8_conformal: "Conformal inspection set",
  J9_explanation_faithfulness: "SHAP explanations are faithful",
};
const CHANNEL_TEST = { graph: "J4_graph_neural_network", semantic: "J5_code_embeddings" };
const pct = (v, d = 0) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const signed = (v, d = 3) => (v > 0 ? "+" : "") + v.toFixed(d);

function Verdict({ value }) {
  if (!value) return <span className="v5-verdict pending">pending</span>;
  return <span className={"v5-verdict " + value.replace(" ", "-")}>{value}</span>;
}

function ChannelBars({ channels, verdicts }) {
  const entries = Object.entries(channels || {});
  const scale = Math.max(0.001, ...entries.map(([, v]) => Math.abs(v)));
  return (
    <div className="v5-bars" role="list" aria-label="Contribution by evidence channel">
      {entries.map(([name, value]) => (
        <div key={name} className="v5-bar-row" role="listitem">
          <span>
            {CHANNEL_LABEL[name] || name}
            {verdicts && CHANNEL_TEST[name] && verdicts[CHANNEL_TEST[name]] !== "justified" && (
              <small className="v5-unproven" title="This channel's added value was not demonstrated on fresh projects">unproven</small>
            )}
          </span>
          <div className="v5-bar-track">
            <div
              className={"v5-bar " + (value >= 0 ? "up" : "down")}
              style={{
                width: `${(Math.abs(value) / scale) * 50}%`,
                [value >= 0 ? "left" : "right"]: "50%",
              }}
            />
          </div>
          <code>{signed(value, 2)}</code>
        </div>
      ))}
    </div>
  );
}

function Explanation({ item, verdicts }) {
  const e = item.explanation;
  if (!e) return <p className="v5-muted">Explanations are computed for the top results only.</p>;
  return (
    <div className="v5-explain">
      <p className="v5-narrative">{e.narrative}</p>
      <div className="v5-explain-grid">
        <section>
          <h4>Why it ranks here (TreeSHAP by channel)</h4>
          <p className="v5-caption">Push on this file's score compared with an average candidate file.</p>
          <ChannelBars channels={e.channels} verdicts={verdicts} />
        </section>
        <section>
          <h4>What-if: remove one channel</h4>
          <p className="v5-caption">Rank if every file lost that evidence. Other files move too, so this can differ from the bar's sign.</p>
          <table className="v5-table">
            <thead>
              <tr><th>Without</th><th>Rank</th><th>Shift</th></tr>
            </thead>
            <tbody>
              {Object.entries(e.counterfactuals).map(([channel, c]) => (
                <tr key={channel}>
                  <td>{CHANNEL_LABEL[channel] || channel}</td>
                  <td>{c.rank_with} → {c.rank_without}</td>
                  <td className={c.shift > 0 ? "v5-down" : c.shift < 0 ? "v5-up" : ""}>
                    {c.shift === 0 ? "no change" : c.shift > 0 ? `drops ${c.shift}` : `rises ${-c.shift}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
      <h4>Top feature contributions</h4>
      <table className="v5-table">
        <thead>
          <tr><th>Evidence</th><th>Channel</th><th>Value</th><th>SHAP</th></tr>
        </thead>
        <tbody>
          {e.features.slice(0, 8).map((f) => (
            <tr key={f.feature}>
              <td>{f.label}</td>
              <td>{CHANNEL_LABEL[f.channel]}</td>
              <td><code>{f.value.toFixed(3)}</code></td>
              <td className={f.contribution >= 0 ? "v5-up" : "v5-down"}>{signed(f.contribution)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {e.gnn && (
        <>
          <h4>Graph neural network evidence</h4>
          <p className="v5-muted">
            Removing import messages changes this file's GNN score by {signed(-e.gnn.relation_effect.imports, 2)};
            removing co-change messages changes it by {signed(-e.gnn.relation_effect.cochange, 2)}.
          </p>
          {e.gnn.evidence.length > 0 && (
            <ul className="v5-evidence">
              {e.gnn.evidence.map((edge, i) => (
                <li key={i}>
                  {edge.kind === "direct" ? "Direct co-change with the seed" : <>Through <code>{edge.from}</code> ↔ <code>{edge.to}</code></>}
                  <span>saliency {edge.saliency.toFixed(3)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function Results({ result }) {
  const [open, setOpen] = useState(0);
  if (!result) return null;
  return (
    <div className="v5-results">
      <div className="v5-summary">
        <span>{modelName(result.model)}</span>
        <span>revision <code>{result.revision.slice(0, 10)}</code></span>
        <span>{result.files_considered} files considered</span>
        <span>
          seeds:{" "}
          {result.seeds.map((s) => (
            <code key={s.seed} title={`${s.past_changes} past changes`}>
              {s.seed}{s.cold_start ? " (cold start)" : ""}
            </code>
          ))}
        </span>
      </div>
      {result.unknown_seeds?.length > 0 && (
        <p className="v5-note">Skipped (not a Python file at this revision): {result.unknown_seeds.join(", ")}</p>
      )}
      {result.notes.map((n) => (
        <p key={n} className="v5-note">{n}</p>
      ))}
      <div className="v5-set">
        <strong>Inspection set ({result.inspection_set.files.length} files)</strong>
        <p>{result.inspection_set.statement}</p>
      </div>
      <ol className="v5-list">
        {result.results.map((item, i) => (
          <li key={item.path} className={open === i ? "open" : ""}>
            <button className="v5-row" onClick={() => setOpen(open === i ? -1 : i)} aria-expanded={open === i}>
              <span className="v5-rank">{item.rank}</span>
              <span className="v5-path">
                {item.path}
                {item.is_test && <em>test</em>}
                {item.in_inspection_set && <em className="set">in set</em>}
              </span>
              <span className="v5-prob">
                <span style={{ width: pct(item.probability) }} />
                {pct(item.probability)}
              </span>
            </button>
            {open === i && <Explanation item={item} verdicts={result.justification} />}
          </li>
        ))}
      </ol>
    </div>
  );
}

function SeedPicker({ repo, seeds, setSeeds }) {
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState([]);
  useEffect(() => {
    if (!repo) return;
    const timer = setTimeout(() => {
      api(`/api/v5/files?repo=${encodeURIComponent(repo)}&query=${encodeURIComponent(query)}&limit=12`)
        .then((v) => setFiles(v.files))
        .catch(() => setFiles([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [repo, query]);
  return (
    <div className="v5-picker">
      <input
        aria-label="Search Python files"
        placeholder="Search Python files to add as changed seeds…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="v5-options">
        {query && files.length === 0 && <span className="v5-muted">No Python file path contains “{query}”.</span>}
        {files.filter((f) => !seeds.includes(f)).slice(0, 8).map((f) => (
          <button key={f} onClick={() => setSeeds([...seeds, f])}>＋ {f}</button>
        ))}
      </div>
      <div className="v5-chips">
        {seeds.map((s) => (
          <button key={s} onClick={() => setSeeds(seeds.filter((x) => x !== s))} aria-label={`Remove ${s}`}>
            {s} ×
          </button>
        ))}
      </div>
    </div>
  );
}

function Research({ research }) {
  if (!research) return <p className="v5-muted">Loading research results…</p>;
  const report = research.report;
  const development = research.development;
  if (!report && !development) return <p className="v5-muted">No V5 study results in this workspace yet.</p>;
  const j = report?.justification || {};
  const summary = report?.summary || development?.selection || {};
  const systems = Object.entries(summary).sort((a, b) => b[1].recall_at_5 - a[1].recall_at_5);
  const global = report?.global_explanation || development?.global_explanation_selection;
  return (
    <div className="v5-research">
      <p className="v5-muted">
        {report
          ? `Preregistered, frozen evaluation on ${report.queries} queries from ${Object.keys(report.per_repository_queries).length} projects never used in development (freeze ${report.freeze_sha256.slice(0, 12)}).`
          : "Development (selection) results only. The fresh-project test has not been run yet."}
      </p>
      {report && (
        <>
          <h3>Is each AI/ML component justified?</h3>
          <table className="v5-table">
            <thead>
              <tr><th>Component</th><th>Comparison</th><th>Effect [95% CI]</th><th>Verdict</th></tr>
            </thead>
            <tbody>
              {Object.entries(j).map(([key, v]) => (
                <tr key={key}>
                  <td>{J_LABEL[key] || key}</td>
                  <td>
                    {v.a ? `${v.a} vs ${v.b} (${v.metric})` : key === "J7_calibration"
                      ? `Brier ${v.brier_platt.toFixed(4)} vs ${v.brier_uncalibrated.toFixed(4)}`
                      : `miss rate ${pct(v.test_miss_rate, 1)} (target ≤ ${pct(v.alpha)}), mean set ${v.mean_set_size.toFixed(1)} files`}
                  </td>
                  <td>
                    {v.projects_fixed
                      ? `${signed(v.projects_fixed.estimate)} [${signed(v.projects_fixed.lower)}, ${signed(v.projects_fixed.upper)}]`
                      : v.difference ? `[${signed(v.difference.lower, 4)}, ${signed(v.difference.upper, 4)}]` : "—"}
                  </td>
                  <td><Verdict value={v.verdict} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h3>{report ? "Test results" : "Selection results"} (repository-macro)</h3>
      <table className="v5-table">
        <thead>
          <tr><th>System</th><th>Recall@5</th><th>Recall@10</th><th>NDCG@10</th><th>MRR</th></tr>
        </thead>
        <tbody>
          {systems.map(([name, m]) => (
            <tr key={name}>
              <td>{name}</td><td>{pct(m.recall_at_5, 1)}</td><td>{pct(m.recall_at_10, 1)}</td>
              <td>{m.ndcg_at_10.toFixed(3)}</td><td>{m.mrr.toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {global && (
        <>
          <h3>Global explanation: mean |SHAP| over top candidates</h3>
          <ChannelBars channels={global.channels} />
          <table className="v5-table">
            <thead><tr><th>Feature</th><th>Channel</th><th>Mean |SHAP|</th></tr></thead>
            <tbody>
              {global.features.slice(0, 12).map((f) => (
                <tr key={f.feature}><td>{f.label}</td><td>{CHANNEL_LABEL[f.channel]}</td><td>{f.mean_abs_shap.toFixed(4)}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

export default function V5Lab({ repo: initialRepo, catalog }) {
  const [repo, setRepo] = useState(initialRepo || "");
  const [mode, setMode] = useState("forecast");
  const [status, setStatus] = useState(null);
  const [seeds, setSeeds] = useState([]);
  const [patch, setPatch] = useState("");
  const [encoder, setEncoder] = useState("auto");
  const [topK, setTopK] = useState(10);
  const [alpha, setAlpha] = useState(0.2);
  const [result, setResult] = useState(null);
  const [coupling, setCoupling] = useState(null);
  const [research, setResearch] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const repos = useMemo(() => (catalog || []).filter((r) => r.available !== false).map((r) => r.repo), [catalog]);

  useEffect(() => { if (initialRepo) setRepo(initialRepo); }, [initialRepo]);
  useEffect(() => { setSeeds([]); setResult(null); setCoupling(null); }, [repo]);
  useEffect(() => {
    api("/api/v5/status").then(setStatus).catch((e) => setError(e.message));
    api("/api/v5/research").then(setResearch).catch(() => setResearch({}));
  }, []);

  async function run(body) {
    setBusy(true); setError("");
    try {
      setResult(await api("/api/v5/forecast", { repo, top_k: topK, explain_top: 5, encoder, alpha, ...body }));
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  async function loadCoupling() {
    setBusy(true); setError("");
    try { setCoupling(await api(`/api/v5/coupling?repo=${encodeURIComponent(repo)}`)); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <section className="v5-lab">
      <div className="v5-head">
        <div>
          <span className="section-tag">EXPLAINABLE IMPACT</span>
          <h2>Which files will this change also need, and why?</h2>
          <p className="v5-muted">
            Stacked LambdaMART over history, ownership, structure, UniXcoder + CoEmbed code semantics and a
            graph neural network. Each forecast carries calibrated chances, a conformal inspection set, TreeSHAP,
            counterfactuals and GNN evidence. Works on any connected repository.
          </p>
        </div>
        <div className="v5-status">
          {status ? (status.available ? <span className="v5-ok">● models ready</span> : <span className="v5-warn">● models not trained</span>) : "…"}
          {status?.justification && (
            <ul>
              {Object.entries(status.justification).map(([k, v]) => (
                <li key={k}>{J_LABEL[k] || k}: <Verdict value={v} /></li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="v5-controls">
        <label>
          Repository
          <select value={repo} onChange={(e) => setRepo(e.target.value)}>
            {!repos.includes(repo) && repo && <option>{repo}</option>}
            {repos.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
        <label>
          Results
          <select value={topK} onChange={(e) => setTopK(Number(e.target.value))}>
            {[5, 10, 20, 30].map((k) => <option key={k}>{k}</option>)}
          </select>
        </label>
        <label>
          Allowed miss rate
          <select value={alpha} onChange={(e) => setAlpha(Number(e.target.value))}>
            {[0.1, 0.2, 0.3, 0.4, 0.5].map((a) => <option key={a} value={a}>{Math.round(a * 100)}% (inspection set)</option>)}
          </select>
        </label>
        <label>
          Code encoder
          <select value={encoder} onChange={(e) => setEncoder(e.target.value)}>
            <option value="auto">UniXcoder (cached)</option>
            <option value="off">Off (history + structure + GNN)</option>
          </select>
        </label>
      </div>
      <div className="v5-tabs" role="tablist">
        {[["forecast", "Forecast"], ["check", "Change check (diff)"], ["coupling", "Hidden coupling"], ["trust", "Why trust it"]].map(([key, label]) => (
          <button key={key} role="tab" aria-selected={mode === key} className={mode === key ? "active" : ""} onClick={() => setMode(key)}>
            {label}
          </button>
        ))}
      </div>
      {error && <div className="alert" role="alert"><strong>Action needed</strong><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
      {mode === "forecast" && (
        <>
          <SeedPicker repo={repo} seeds={seeds} setSeeds={setSeeds} />
          <button className="primary" disabled={busy || !seeds.length || !status?.available} onClick={() => run({ seeds })}>
            {busy ? "Forecasting… (first run indexes history and embeds files)" : `Forecast impact of ${seeds.length || "…"} file${seeds.length === 1 ? "" : "s"}`}
          </button>
          <Results result={result} />
        </>
      )}
      {mode === "check" && (
        <>
          <p className="v5-muted">
            Paste a unified diff (for example <code>git diff main</code>). Every changed Python file becomes a seed and
            already-changed files are never suggested.
          </p>
          <textarea className="v5-patch" value={patch} onChange={(e) => setPatch(e.target.value)} placeholder="diff --git a/src/app.py b/src/app.py" aria-label="Unified diff" />
          <button className="primary" disabled={busy || !patch.trim() || !status?.available} onClick={() => run({ patch })}>
            {busy ? "Checking…" : "Did this change forget something?"}
          </button>
          <Results result={result} />
        </>
      )}
      {mode === "coupling" && (
        <>
          <p className="v5-muted">
            Pairs of files that keep changing together although no import path links them within two steps.
            These hidden dependencies often point to duplicated logic or implicit contracts.
          </p>
          <button className="primary" disabled={busy || !repo} onClick={loadCoupling}>{busy ? "Mining history…" : "Find hidden coupling"}</button>
          {coupling && coupling.pairs.length > 0 && (
            <table className="v5-table">
              <thead><tr><th>Files</th><th>Changed together</th><th>Confidence</th><th>Last together</th></tr></thead>
              <tbody>
                {coupling.pairs.map((p) => (
                  <tr key={p.files.join("|")}>
                    <td><code>{p.files[0]}</code><br /><code>{p.files[1]}</code></td>
                    <td>{p.cochanges}×</td>
                    <td>{pct(p.confidence[0])} / {pct(p.confidence[1])}</td>
                    <td>{p.last_together_days} days ago</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {coupling && !coupling.pairs.length && <p className="v5-muted">No hidden coupling found ({coupling.definition}).</p>}
        </>
      )}
      {mode === "trust" && <Research research={research} />}
    </section>
  );
}
