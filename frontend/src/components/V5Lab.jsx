import React, { useEffect, useMemo, useState } from "react";
import { modelName } from "../labels.js";
import { api } from "../api/client.js";
import { demoDefaults, samplePatch } from "../demo.js";
import { SeedPicker, BlastRadius, CityOverlay, Precedents, Hotspots, Suspects } from "./Insight.jsx";
import { Info, Plain, Term, Th, Tip, inWords, GLOSSARY } from "./Explain.jsx";

const CHANNEL_LABEL = {
  history: "History",
  ownership: "Ownership",
  structure: "Structure",
  semantic: "Code meaning",
  graph: "Graph",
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
            <Term t={CHANNEL_LABEL[name] || name} />
            {verdicts && CHANNEL_TEST[name] && verdicts[CHANNEL_TEST[name]] !== "justified" && (
              <Tip text="This channel's added value was not demonstrated on the fresh test projects. It is still used, but its benefit is unproven."><small className="v5-unproven">unproven</small></Tip>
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
      <Plain>
        The model gave <code>{item.path}</code> a {pct(item.probability)} chance of needing a change: {inWords(item.probability)} files with a score like this really did change in past tests.
        The bars below show which kinds of evidence pushed it up (green, to the right) or down (red, to the left) compared with an average file.
      </Plain>
      <div className="v5-explain-grid">
        <section>
          <h4>Why it ranks here<Info k="SHAP" /></h4>
          <p className="v5-caption">Push of each kind of evidence on this file's score, compared with an average candidate file (TreeSHAP).</p>
          <ChannelBars channels={e.channels} verdicts={verdicts} />
        </section>
        <section>
          <h4>What-if: remove one kind of evidence<Info k="What-if test" /></h4>
          <p className="v5-caption">Where this file would rank if every file lost that evidence. Other files move too, so this can differ from the bar's direction.</p>
          <table className="v5-table">
            <thead>
              <tr><Th text="The kind of evidence removed for every file.">Without</Th><Th text="Rank now → rank without that evidence. Rank 1 is the top of the list.">Rank</Th><Th text="How far the file would move. 'Drops' means that evidence was helping it.">Shift</Th></tr>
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
      <h4>The individual facts that mattered most<Info k="Feature" /></h4>
      <table className="v5-table">
        <thead>
          <tr><Th k="Feature">Evidence</Th><Th k="Channel">Kind</Th><Th text="The measured value of this fact for this file pair (often on a log or 0–1 scale).">Value</Th><Th text="How much this one fact pushed the score up (+) or down (−). Bigger numbers matter more." >Push (SHAP)</Th></tr>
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
          <h4>Graph neural network evidence<Info k="Graph neural network" /></h4>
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

function Results({ result, repo, changed, alpha = 0.2 }) {
  const [open, setOpen] = useState(0);
  if (!result) return null;
  return (
    <div className="v5-results">
      <div className="v5-summary">
        <span><Tip text="The model that made this forecast: LambdaMART over 33 facts, with the graph network and the code reader stacked in."><span className="term">{modelName(result.model)}</span></Tip></span>
        <span>revision <code>{result.revision.slice(0, 10)}</code></span>
        <span>{result.files_considered} files considered<Info k="Candidate file" /></span>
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
      <BlastRadius result={result} />
      <CityOverlay
        repo={repo}
        scores={result.scores || result.results.map((r) => [r.path, r.probability])}
        highlight={result.seeds.map((s) => s.seed)}
        title="Forecast blast radius"
        caption="Height = calibrated chance of needing a change; seeds shown at full height."
      />
      <div className="v5-set">
        <strong>Files to check ({result.inspection_set.files.length})<Info k="Conformal inspection set" /></strong>
        <p>{result.inspection_set.statement}</p>
        <Plain>Open the files marked <em className="set-demo">in set</em> before you ship. On fresh test projects, a list sized like this caught {inWords(1 - alpha)} of the files that really changed. Want fewer misses? Lower the “Allowed miss rate” above: the list gets longer.</Plain>
      </div>
      <h4 className="list-title">Ranked files<span className="muted" style={{ marginLeft: 8, fontWeight: 400 }}>· click a row to see why</span></h4>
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
              <span className="v5-prob" title={`Calibrated chance: ${inWords(item.probability)} files like this needed a change`}>
                <span style={{ width: pct(item.probability) }} />
                {pct(item.probability)}
              </span>
            </button>
            {open === i && <Explanation item={item} verdicts={result.justification} />}
          </li>
        ))}
      </ol>
      <Precedents repo={repo} result={result} changed={changed} />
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

export default function V5Lab({ repo: initialRepo, catalog, mode: controlledMode }) {
  const [repo, setRepo] = useState(initialRepo || "");
  const [innerMode, setMode] = useState("forecast");
  const mode = controlledMode || innerMode;
  const embedded = Boolean(controlledMode);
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
  const patchFiles = useMemo(
    () => [...new Set([...patch.matchAll(/^(?:\+\+\+ b\/|--- a\/)(.+?)\s*$/gm)].map((m) => m[1]).filter((p) => p !== "/dev/null"))],
    [patch],
  );
  const repos = useMemo(() => (catalog || []).filter((r) => r.available !== false).map((r) => r.repo), [catalog]);

  useEffect(() => { if (initialRepo) setRepo(initialRepo); }, [initialRepo]);
  useEffect(() => {
    let live = true;
    setSeeds([]); setPatch(""); setResult(null); setCoupling(null);
    // Preload a ready example so the page can be run with one click.
    demoDefaults(repo).then(({ seed }) => {
      if (!live || !seed) return;
      setSeeds([seed]);
      setPatch(samplePatch(seed));
    });
    return () => { live = false; };
  }, [repo]);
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
      {!embedded && <div className="v5-head">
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
      </div>}
      {embedded && status && !status.available && <div className="alert" role="alert"><strong>Models not trained</strong><span>The prediction models are missing in this workspace. Run the training step (see the README) and reload.</span></div>}
      {(mode === "forecast" || mode === "check") && <div className="v5-controls">
        {!embedded && <label>
          Repository
          <select value={repo} onChange={(e) => setRepo(e.target.value)}>
            {!repos.includes(repo) && repo && <option>{repo}</option>}
            {repos.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>}
        <label>
          <span>Results to show<Info text="How many ranked files to list. Explanations are computed for the top 5." /></span>
          <select value={topK} onChange={(e) => setTopK(Number(e.target.value))}>
            {[5, 10, 20, 30].map((k) => <option key={k}>{k}</option>)}
          </select>
        </label>
        <label>
          <span>Allowed miss rate<Info k="Allowed miss rate" /></span>
          <select value={alpha} onChange={(e) => setAlpha(Number(e.target.value))}>
            {[0.1, 0.2, 0.3, 0.4, 0.5].map((a) => <option key={a} value={a}>{Math.round(a * 100)}% (inspection set)</option>)}
          </select>
        </label>
        <label>
          <span>Code reader<Info text="Whether to use UniXcoder to compare what the code does. 'Off' is faster and uses history, structure and the graph network only." /></span>
          <select value={encoder} onChange={(e) => setEncoder(e.target.value)}>
            <option value="auto">UniXcoder (cached)</option>
            <option value="off">Off (history + structure + GNN)</option>
          </select>
        </label>
      </div>}
      {!embedded && <div className="v5-tabs" role="tablist">
        {[["forecast", "Forecast"], ["check", "Change check (diff)"], ["broke", "What broke this?"], ["hotspots", "Blast-radius map"], ["coupling", "Hidden coupling"], ["trust", "Why trust it"]].map(([key, label]) => (
          <button key={key} role="tab" aria-selected={mode === key} className={mode === key ? "active" : ""} onClick={() => setMode(key)}>
            {label}
          </button>
        ))}
      </div>}
      {error && <div className="alert" role="alert"><strong>Action needed</strong><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
      {mode === "forecast" && (
        <>
          <SeedPicker repo={repo} seeds={seeds} setSeeds={setSeeds} />
          <button className="primary" disabled={busy || !seeds.length || !status?.available} onClick={() => run({ seeds })}>
            {busy ? "Forecasting… (the first run on a project reads its history and code, so it takes longer)" : seeds.length ? `Forecast impact of ${seeds.length} file${seeds.length === 1 ? "" : "s"}` : "Add a file above to start"}
          </button>
          <Results result={result} repo={repo} alpha={alpha} />
        </>
      )}
      {mode === "check" && (
        <>
          {!embedded && <p className="v5-muted">
            Paste a unified diff (for example <code>git diff main</code>). Every changed Python file becomes a seed and
            already-changed files are never suggested.
          </p>}
          <textarea className="v5-patch" value={patch} onChange={(e) => setPatch(e.target.value)} placeholder="diff --git a/src/app.py b/src/app.py" aria-label="Unified diff" />
          <button className="primary" disabled={busy || !patch.trim() || !status?.available} onClick={() => run({ patch })}>
            {busy ? "Checking…" : "Did this change forget something?"}
          </button>
          <Results result={result} repo={repo} changed={patchFiles} alpha={alpha} />
        </>
      )}
      {mode === "broke" && <Suspects repo={repo} embedded={embedded} />}
      {mode === "hotspots" && <Hotspots repo={repo} embedded={embedded} />}
      {mode === "coupling" && (
        <>
          {!embedded && <p className="v5-muted">
            Pairs of files that keep changing together although no import path links them within two steps.
            These hidden dependencies often point to duplicated logic or implicit contracts.
          </p>}
          <button className="primary" disabled={busy || !repo} onClick={loadCoupling}>{busy ? "Mining history…" : "Find hidden coupling"}</button>
          {coupling && coupling.pairs.length > 0 && (
            <table className="v5-table">
              <thead><tr><Th text="The two files of the pair.">Files</Th><Th k="Co-change">Changed together</Th><Th text="When the first file changed, how often the second changed too (and the other way round).">How reliably</Th><Th text="Days since the last commit that changed both.">Last together</Th></tr></thead>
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
          {coupling && coupling.pairs.length > 0 && <Plain>Read the first row like this: these two files changed in the same commit {coupling.pairs[0].cochanges} times. When the first one changed, the second changed {pct(coupling.pairs[0].confidence[0])} of the time. Yet neither imports the other, so nothing in the code warns you that they belong together.</Plain>}
          {coupling && !coupling.pairs.length && <p className="v5-muted">No hidden coupling found ({coupling.definition}).</p>}
        </>
      )}
      {mode === "trust" && <Research research={research} />}
    </section>
  );
}
