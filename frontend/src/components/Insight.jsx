// Practical views on top of the explainable forecast: blast radius, past
// examples, completeness hints, a repository hotspot map and reverse mode.
import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";
import { demoDefaults } from "../demo.js";
import { CodeMetropolis } from "./Lazy3D.jsx";
import { Info, Plain, Term, Th, inWords } from "./Explain.jsx";

const pct = (v, d = 0) => (v == null ? "—" : `${(v * 100).toFixed(d)}%`);
const enc = encodeURIComponent;

export function SeedPicker({ repo, seeds, setSeeds, placeholder = "Search Python files to add as changed seeds…", label = "Search Python files" }) {
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState([]);
  useEffect(() => {
    if (!repo) return;
    const timer = setTimeout(() => {
      api(`/api/v5/files?repo=${enc(repo)}&query=${enc(query)}&limit=12`)
        .then((v) => setFiles(v.files))
        .catch(() => setFiles([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [repo, query]);
  return (
    <div className="v5-picker">
      <input aria-label={label} placeholder={placeholder} value={query} onChange={(e) => setQuery(e.target.value)} />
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

export function BlastRadius({ result }) {
  const b = result?.blast_radius;
  if (!b) return null;
  return (
    <div className="insight-blast" aria-label="Blast radius">
      <div><strong>{b.expected_files.toFixed(1)}</strong><span>other files expected to change<Info k="Blast radius" /></span></div>
      <div><strong>{b.likely_files}</strong><span>likely (chance ≥ 50%)<Info text="More likely than not to need a change." /></span></div>
      <div><strong>{b.possible_files}</strong><span>possible (chance ≥ 20%)<Info text="At least 1 in 5 chance of needing a change." /></span></div>
      <div><strong>{b.inspection_files}</strong><span>files to check<Info k="Conformal inspection set" /></span></div>
      <p className="v5-caption">
        The expected count is the sum of the calibrated chances over all {b.candidates} candidate files. Adding
        chances is valid only because they are calibrated; treat it as an average over many similar changes.
      </p>
      <Plain>
        Expect this change to ripple into about {Math.round(b.expected_files)} other file{Math.round(b.expected_files) === 1 ? "" : "s"}.
        {b.likely_files ? ` ${b.likely_files} of them are more likely than not.` : " No single file is more likely than not, so the impact is spread out."} To
        stay within your chosen miss rate, check the {b.inspection_files} files marked “in set” below.
      </Plain>
    </div>
  );
}

/** The repository's 3D city with one score per file (0–1) as building height and highlight. */
export function CityOverlay({ repo, scores, title, caption, highlight = [], heightLabel = "calibrated chance × 12 + 1" }) {
  const [graph, setGraph] = useState(null);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("terrain");
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setGraph(null); setOpen(false); }, [repo]);
  useEffect(() => {
    if (!open || graph || !repo) return;
    api("/api/v1/observatory/graph?" + new URLSearchParams({ repo }))
      .then(setGraph)
      .catch((e) => setError(e.message));
  }, [open, graph, repo]);
  const result = useMemo(() => {
    const extra = highlight.filter((p) => !scores.some(([path]) => path === p)).map((p) => [p, 1]);
    const rows = [...extra, ...scores].sort((a, b) => b[1] - a[1]);
    return { candidates: rows.map(([path, score]) => ({ path, score })) };
  }, [scores, highlight]);
  const known = useMemo(() => new Set((graph?.nodes || []).map((n) => n.path)), [graph]);
  const matched = result.candidates.filter((c) => known.has(c.path)).length;
  return (
    <div className="insight-city">
      <div className="insight-city-bar">
        <button className="secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide 3D city" : "Show in 3D city"}
        </button>
        {open && (
          <label>
            View
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              <option value="terrain">Height = chance</option>
              <option value="city">City with ranked highlights</option>
            </select>
          </label>
        )}
        {caption && <span className="v5-caption">{caption}</span>}
      </div>
      {open && error && <p className="v5-note">{error}</p>}
      {open && graph && (
        <>
          <p className="v5-caption">
            {matched} of {result.candidates.length} scored files are present in the pinned city snapshot
            ({graph.revision ? graph.revision.slice(0, 10) : "pinned revision"}); files are matched by path.
          </p>
          <CodeMetropolis graph={graph} selected={selected} onSelect={setSelected} result={result} mode={mode} title={title} heightLabel={heightLabel} />
        </>
      )}
      {open && !graph && !error && <p className="v5-muted">Loading the city…</p>}
    </div>
  );
}

function CommitDiff({ repo, sha, focus }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api(`/api/insight/commit?repo=${enc(repo)}&sha=${sha}&focus=${enc(focus.join(","))}`)
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, [repo, sha, focus.join(",")]);
  if (error) return <p className="v5-note">{error}</p>;
  if (!info) return <p className="v5-muted">Loading the commit…</p>;
  return (
    <div className="insight-diff">
      {info.body && <p className="v5-caption">{info.body}</p>}
      <table className="v5-table">
        <thead><tr><th>File changed in that commit</th><th>+</th><th>−</th></tr></thead>
        <tbody>
          {info.files.map((f) => (
            <tr key={f.path}>
              <td><code>{f.path}</code>{f.test && <em className="insight-tag">test</em>}</td>
              <td className="v5-up">{f.added ?? "bin"}</td><td className="v5-down">{f.removed ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {info.diff && (
        <>
          <p className="v5-caption">Diff of {info.diff_files.join(", ")}{info.diff_truncated ? " (truncated)" : ""}. Read-only, straight from Git.</p>
          <pre className="insight-patch">{info.diff}</pre>
        </>
      )}
    </div>
  );
}

export function Precedents({ repo, result, changed }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const seeds = (result?.seeds || []).map((s) => s.seed);
  const key = result ? result.revision + seeds.join("|") : "";
  useEffect(() => {
    if (!result || !seeds.length) return;
    setData(null); setError(""); setOpen("");
    const predicted = Object.fromEntries(result.results.slice(0, 15).map((r) => [r.path, r.probability]));
    api("/api/insight/precedents", {
      repo, revision: result.revision, seeds, predicted, changed: changed?.length ? changed : seeds, k: 3,
    }).then(setData).catch((e) => setError(e.message));
  }, [key]);
  if (!result) return null;
  if (error) return <p className="v5-note">Past examples unavailable: {error}</p>;
  if (!data) return <p className="v5-muted">Looking for similar past changes…</p>;
  const hints = data.completeness || [];
  return (
    <section className="insight-precedents">
      {hints.length > 0 && (
        <div className="insight-hints">
          <h4>Often changed in similar past changes, but not in yours<Info text="Files (any type, including docs and config) that were edited in most of the past commits most similar to yours, but are not in your change." /></h4>
          <Plain>A completeness check: when changes like yours were made before, these files were usually edited too. It often catches files the model does not rank, such as the changelog, docs or configuration. “Changed in 4 of the 5 most similar past commits” means 4 of those 5 commits edited it.</Plain>
          <ul>
            {hints.slice(0, 6).map((h) => (
              <li key={h.path}>
                <code>{h.path}</code>
                {!h.python && <em className="insight-tag">not Python</em>}
                {h.test && <em className="insight-tag">test</em>}
                <span>changed in {h.count} of the {h.of} most similar past commits</span>
              </li>
            ))}
          </ul>
          <p className="v5-caption">Includes docs, changelogs and config, which the forecast model does not rank.</p>
        </div>
      )}
      <h4>How was this done before?<Info k="Precedent" /></h4>
      <Plain>These are real earlier commits that changed the same file(s) as you. Files shown in amber are also in your forecast, which is independent evidence that the prediction is sensible. Click a commit to read its actual diff.</Plain>
      {data.precedents.length === 0 && (
        <p className="v5-muted">No past commit changed these files together with other files ({data.candidates} examined).</p>
      )}
      <ol className="insight-cards">
        {data.precedents.map((p) => (
          <li key={p.sha}>
            <button className="insight-card" onClick={() => setOpen(open === p.sha ? "" : p.sha)} aria-expanded={open === p.sha}>
              <span className="insight-card-head">
                <strong>{p.subject}</strong>
                <span>{p.date} · <code>{p.sha.slice(0, 10)}</code> · {p.changed_files} files{p.upkeep ? " · upkeep" : ""}</span>
              </span>
              <span className="insight-card-files">
                {p.forecast_files.map((f) => (
                  <code key={f.path} className="hit" title="Also in your forecast">{f.path} · {pct(f.chance)}</code>
                ))}
                {p.other_files.slice(0, 4).map((f) => <code key={f}>{f}</code>)}
                {p.tests?.length > 0 && <em className="insight-tag">{p.tests.length} test file{p.tests.length > 1 ? "s" : ""}</em>}
              </span>
            </button>
            {open === p.sha && (
              <CommitDiff repo={repo} sha={p.sha} focus={[...p.seeds, ...p.forecast_files.map((f) => f.path)].slice(0, 6)} />
            )}
          </li>
        ))}
      </ol>
      <p className="v5-caption">{data.method}.</p>
    </section>
  );
}

export function Hotspots({ repo, embedded }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setData(null); }, [repo]);
  async function load() {
    setBusy(true); setError("");
    try { setData(await api(`/api/insight/hotspots?repo=${enc(repo)}&limit=25`)); }
    catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <>
      {!embedded && <p className="v5-muted">
        Which files have the biggest blast radius? Measured from history alone, without picking a seed: how many
        different files have repeatedly changed together with each file.
      </p>}
      <button className="primary" disabled={busy || !repo} onClick={load}>{busy ? "Measuring…" : "Map the blast radius"}</button>
      {error && <p className="v5-note">{error}</p>}
      {data && (
        <>
          <CityOverlay
            repo={repo}
            scores={data.all.map(([path, blast]) => [path, blast])}
            title="Blast-radius map"
            heightLabel="reach ÷ largest reach × 12 + 1"
            caption="Height = reach, scaled to the largest in the repository."
          />
          <table className="v5-table">
            <thead><tr><Th>File</Th><Th text="How many different files have repeatedly changed together with this one. The bar compares it with the file that has the largest reach.">Reach</Th><Th text="When this file changes, how many other files usually change in the same commit.">Typical files per change</Th><Th text="How many commits changed this file.">Commits</Th><Th text="The files that most often change together with it.">Most frequent partners</Th></tr></thead>
            <tbody>
              {data.top.map((r) => (
                <tr key={r.path}>
                  <td><code>{r.path}</code></td>
                  <td>
                    <span className="insight-meter"><span style={{ width: pct(r.blast) }} /></span> {r.reach}
                  </td>
                  <td>{r.typical_followers.toFixed(1)}</td>
                  <td>{r.commits}</td>
                  <td>{r.top_partners.map((p) => <code key={p} className="insight-small">{p}</code>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="v5-caption">{data.definition}. {data.files} files at revision {data.revision.slice(0, 10)}.</p>
          <Plain>
            The top file, <code>{data.top[0]?.path}</code>, has changed together with {data.top[0]?.reach} different files. When it changes, about {data.top[0]?.typical_followers.toFixed(0)} other files usually change in the same commit.
            Treat the files at the top of this list as high-risk: change them carefully, review them closely, and make sure they are well tested.
          </Plain>
        </>
      )}
    </>
  );
}

function Timeline({ suspects, selected, onSelect }) {
  const rows = [...suspects].sort((a, b) => b.commits_ago - a.commits_ago);
  if (!rows.length) return null;
  const width = 640, height = 150, gap = width / rows.length;
  return (
    <svg className="insight-timeline" viewBox={`0 0 ${width} ${height + 24}`} role="img"
      aria-label="Suspect commits over time, oldest on the left; bar height is suspicion">
      {rows.map((s, i) => {
        const value = s.direct ? 1 : s.chance ?? s.prescore / 2;
        const h = Math.max(3, value * height);
        return (
          <g key={s.sha} onClick={() => onSelect(s.sha)} style={{ cursor: "pointer" }}>
            <title>{`${s.subject} (${s.date}) — ${s.direct ? "changed the failing file" : s.chance != null ? pct(s.chance) + " model chance" : "pre-score only"}`}</title>
            <rect x={i * gap + gap * 0.15} y={height - h} width={gap * 0.7} height={h}
              className={(s.direct ? "direct" : s.chance != null ? "model" : "cheap") + (selected === s.sha ? " selected" : "")} />
          </g>
        );
      })}
      <text x="0" y={height + 18} className="insight-axis">older</text>
      <text x={width} y={height + 18} textAnchor="end" className="insight-axis">newer</text>
    </svg>
  );
}

export function Suspects({ repo, embedded }) {
  const [targets, setTargets] = useState([]);
  const [trace, setTrace] = useState("");
  const [good, setGood] = useState("");
  const [windowSize, setWindowSize] = useState(30);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    let live = true;
    setTargets([]); setData(null);
    demoDefaults(repo).then(({ failing }) => { if (live && failing) setTargets([failing]); });
    return () => { live = false; };
  }, [repo]);
  async function run() {
    setBusy(true); setError(""); setSelected("");
    try {
      setData(await api("/api/insight/suspects", { repo, targets, trace, good: good.trim(), window: windowSize, shortlist: 8 }));
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  }
  const chosen = data?.suspects.find((s) => s.sha === selected) || data?.suspects[0];
  return (
    <>
      {!embedded && <p className="v5-muted">
        Something broke. Name the failing file or test, or paste a stack trace, and the recent commits are ranked by
        how likely they are to have affected it. The forecast model is run backwards: for each shortlisted commit it
        estimates the chance that the failing file needed a change alongside that commit.
      </p>}
      <SeedPicker repo={repo} seeds={targets} setSeeds={setTargets} label="Search the failing file"
        placeholder="Search the failing file or test…" />
      <textarea className="v5-patch insight-trace" value={trace} onChange={(e) => setTrace(e.target.value)}
        placeholder={'Optional: paste a traceback, e.g.  File "src/app/views.py", line 42, in render'} aria-label="Stack trace" />
      <div className="v5-controls">
        <label>
          Last known-good commit (optional)
          <input value={good} onChange={(e) => setGood(e.target.value)} placeholder="sha, e.g. 1a2b3c4d" />
        </label>
        <label>
          Commits to examine
          <select value={windowSize} onChange={(e) => setWindowSize(Number(e.target.value))}>
            {[15, 30, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      <button className="primary" disabled={busy || (!targets.length && !trace.trim())} onClick={run}>
        {busy ? "Ranking commits… (runs the model on a shortlist)" : "What broke this?"}
      </button>
      {error && <p className="v5-note">{error}</p>}
      {data && (
        <div className="insight-suspects">
          <div className="v5-summary">
            <span>failing: {data.targets.map((t) => <code key={t}>{t}</code>)}</span>
            <span>{data.window} commits examined<Info text="How many recent commits were considered as possible causes." /></span>
            <span>{data.model_runs} model runs<Info text="How many shortlisted commits were checked with the forecast model run backwards. The rest got only the quick history-and-imports score." /></span>
            <span>revision <code>{data.revision.slice(0, 10)}</code></span>
          </div>
          <Timeline suspects={data.suspects} selected={chosen?.sha} onSelect={setSelected} />
          <Plain>
            Each bar is one recent commit, oldest on the left. Taller means more suspicious. Amber bars changed the failing file directly;
            green bars were scored by the model; grey bars only got the quick history-and-imports score. The list below is sorted from most to least suspicious.
            The top suspect is <b>{data.suspects[0]?.subject}</b>. Confirm it with the <Term t="git bisect" /> commands at the end.
          </Plain>
          <p className="v5-caption">
            <span className="insight-key direct" /> changed the failing file
            <span className="insight-key model" /> model chance
            <span className="insight-key cheap" /> history/import pre-score only
          </p>
          <Plain>
            Click a suspect to open it. Each card says why it is suspected: it edited the failing file directly, or the model's chance
            that the failing file needed a change alongside it. Inside you see the files it changed, how each is linked to the failing
            file (past co-change and import steps) and the commit's real diff.
          </Plain>
          <ol className="insight-cards">
            {data.suspects.map((s, i) => (
              <li key={s.sha}>
                <button className={"insight-card" + (chosen?.sha === s.sha ? " active" : "")} onClick={() => setSelected(s.sha)}>
                  <span className="insight-card-head">
                    <strong>{i + 1}. {s.subject}</strong>
                    <span>
                      {s.date} · <code>{s.sha.slice(0, 10)}</code> · {s.commits_ago === 0 ? "latest" : `${s.commits_ago} commits back`}
                      {" · "}{s.direct ? "direct change" : s.chance != null ? `${pct(s.chance)} model chance` : "not run through the model"}
                    </span>
                  </span>
                  <span className="v5-caption">{s.reason}</span>
                </button>
                {chosen?.sha === s.sha && (
                  <div className="insight-diff">
                    <p className="v5-caption">Files in this commit: {s.files.map((f) => <code key={f} className="insight-small">{f}</code>)}
                      {s.file_count > s.files.length ? ` and ${s.file_count - s.files.length} more` : ""}</p>
                    {s.links.length > 0 && (
                      <table className="v5-table">
                        <thead><tr><Th text="A file this commit changed.">Changed file</Th><Th text="The file or test that is failing.">Failing file</Th><Th text="When the changed file changed in the past, how often the failing file changed too.">Co-change confidence</Th><Th text="How many import links separate the two files (fewer = closer).">Import steps</Th></tr></thead>
                        <tbody>
                          {s.links.map((l) => (
                            <tr key={l.from + l.to}>
                              <td><code>{l.from}</code></td><td><code>{l.to}</code></td>
                              <td>{l.direct ? "same file" : pct(l.cochange)}</td><td>{l.hops ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <CommitDiff repo={repo} sha={s.sha} focus={s.files.slice(0, 4)} />
                  </div>
                )}
              </li>
            ))}
          </ol>
          {data.bisect && (
            <div className="v5-set">
              <strong>Confirm with git bisect<Info k="git bisect" /></strong>
              <p className="v5-caption">The ranking says where to look first; these commands give the proof. Run them in the project: Git
                checks out halfway commits, you run the failing test and answer good or bad, and it narrows down to the commit that broke it.</p>
              <pre className="insight-patch">{data.bisect.commands.join("\n")}</pre>
            </div>
          )}
          {chosen && (
            <CityOverlay repo={repo} title="Suspect commit and failing files" heightLabel="failing files tallest, the commit's files lower"
              scores={chosen.files.map((f) => [f, 0.6])} highlight={data.targets}
              caption="Tallest: failing files. Lower: files the selected commit changed." />
          )}
          <p className="v5-caption">{data.method}. {data.caveat}</p>
          <p className="v5-caption">
            Measured once on 8 fresh projects (187 SZZ-labelled bug fixes): a culprit was in the top 5 for 84.5% of
            failing tests, against 45.5% for newest-first. The model step added +2.4 points over the history and
            import pre-score (95% interval −3.0 to +8.2), so its own contribution is <span className="v5-unproven" style={{ display: "inline" }}>unproven</span>.
          </p>
        </div>
      )}
    </>
  );
}
