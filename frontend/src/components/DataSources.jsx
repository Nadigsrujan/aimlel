// Data sources: which public data the models used, how examples are built, and real cached examples.
import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";
import { Info, Plain, Th } from "./Explain.jsx";

const DEFAULT = { repo: "pallets/flask", index: 37 };
const ROLE = {
  train: ["Training", "The models learned from these projects."],
  validation: ["Validation", "Used to pick settings and to fit the honest-percentage (calibration) step. Never used for the final score."],
  test: ["Test", "Downloaded only after everything was frozen; used once for the final results."],
};
const GROUP_NAMES = { history: "History", ownership: "Ownership", structure: "Structure", semantic: "Code meaning", graph: "Graph" };
const NEVER = Math.log1p(36500);
const fmt = (n) => (n == null ? "—" : Number(n).toLocaleString());
const year = (t) => (t ? new Date(t * 1000).getFullYear() : "—");
const base = (p) => (p || "").split("/").pop();

/** Turn a stored feature value back into words a person can read. */
function show(name, v) {
  if (v == null) return "—";
  if (name.includes("days") && v >= NEVER - 1e-3) return "never";
  if (name.endsWith("_log")) {
    const n = Math.expm1(v);
    return name.includes("days") || name.includes("age") ? `${Math.round(n)} days` : n >= 10 ? Math.round(n).toLocaleString() : n.toFixed(1).replace(/\.0$/, "");
  }
  if (["same_directory", "seed_imports_candidate", "candidate_imports_seed", "test_name_match", "candidate_is_test", "seed_is_test", "candidate_is_init", "semantic_missing"].includes(name))
    return v >= 0.5 ? "yes" : "no";
  if (name.includes("proximity") || name.includes("overlap") || name.includes("jaccard") || name.includes("confidence") || name === "size_discounted_cochange")
    return name === "size_discounted_cochange" ? v.toFixed(2) : `${Math.round(100 * v)}%`;
  return Number.isInteger(v) ? v : v.toFixed(2);
}

export default function DataSources() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api("/api/v5/data").then(setData).catch((e) => setError(e.message));
  }, []);
  const [pick, setPick] = useState(DEFAULT);
  if (error) return <p className="v5-note">Data summary unavailable: {error}</p>;
  if (!data) return <p className="v5-muted">Reading the data caches…</p>;
  const t = data.totals;
  return (
    <div className="ds">
      <section className="card">
        <div className="ds-stats">
          {[
            [t.projects, "open-source Python projects", "All public on GitHub. 14 for training, 3 for validation, 8 kept aside for the test."],
            [t.commits, "commits read", "Every commit in their Git history, read with git log (rename-aware)."],
            [t.queries, "real changes sampled", "Each one is a past commit that changed 2 or more Python files: one training or test example."],
            [t.pairs, "(changed file, candidate file) pairs", "Every other Python file is scored against the changed file; each pair gets measured numbers."],
            [t.positive_pairs, "pairs that really changed together", "The answers (label 1). All other pairs are label 0."],
          ].map(([n, label, help]) => (
            <div key={label} className="ds-stat">
              <strong>{fmt(n)}</strong>
              <span>{label}<Info text={help} /></span>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <h3>Where the data comes from</h3>
        <div className="ds-sources">
          {[
            ["Git commit history", "Who changed which files, together, and when. Read with git log -M, so renamed files keep their history. Gives the History and Ownership numbers, and the labels.", "history"],
            ["Source code at one moment", "The Python files as they were just before each change, parsed with tree-sitter (never run). Gives imports, folders, names and sizes: the Structure numbers and the graph.", "structure"],
            ["File summaries for the code model", "For each file, a short text: its path, first docstring line, imported modules and defined names. UniXcoder turns it into 768 numbers that describe what the file does.", "semantic"],
            ["Bug fixes (reverse mode only)", "In the 8 test projects, commits whose message says they fix a bug; the commit that introduced the bug was traced back with SZZ (git blame on the fixed lines).", "graph"],
          ].map(([h, d, c]) => (
            <div key={h} className={"ds-source " + c}>
              <h4>{h}</h4>
              <p>{d}</p>
            </div>
          ))}
        </div>
        <Plain>
          No private data, issue trackers or user information are used. Author e-mails are reduced to anonymous tokens, used only to
          count who edits what. Code is read, never executed.
        </Plain>
      </section>

      <section className="card">
        <h3>How one example is made</h3>
        <div className="ds-flow">
          {[
            ["1", "Pick a real commit", "A past commit that changed 2 to 50 files, at least 2 of them existing Python files."],
            ["2", "Rewind", "Rebuild the code as it was just before the commit, and read only older history. Nothing from the future."],
            ["3", "Split the changed files", "One changed file is the starting point (the seed). The other changed files are the answers."],
            ["4", "List candidates", "Every other Python file in the project at that moment is a candidate."],
            ["5", "Measure", "For each (seed, candidate) pair: 28 numbers from history, ownership and structure, plus 5 added by the neural models."],
            ["6", "Label", "1 if the commit really changed the candidate, 0 if not. The model learns to put the 1s at the top."],
          ].map(([n, h, d]) => (
            <div key={n} className="ds-flow-step">
              <span className="step-n">{n}</span>
              <strong>{h}</strong>
              <p>{d}</p>
            </div>
          ))}
        </div>
        <p className="v5-caption">
          Commits are drawn at random (fixed seed, so it can be repeated). During training each example keeps all its answers, up to
          150 candidates with some evidence and 50 random ones, so the model sees both easy and hard “no” cases.
        </p>
      </section>

      <Splits projects={data.projects} totals={t} />
      <Projects projects={data.projects} onExample={(repo) => setPick({ repo, index: 0 })} />
      <Example pick={pick} setPick={setPick} projects={data.projects} />
      <Features features={data.features} />
    </div>
  );
}

function Splits({ projects, totals }) {
  const sum = (role, stream) => projects.filter((p) => p.role === role).reduce((a, p) => a + (stream ? p.streams?.[stream] || 0 : p.queries), 0);
  const parts = [
    ["train", "Training", sum("train"), "Learn the model"],
    ["selection", "Selection", sum("validation", "selection"), "Choose settings and models"],
    ["calibration", "Calibration", sum("validation", "calibration"), "Fit honest % and the check list"],
    ["test", "Test", sum("test"), "Final results, used once"],
  ];
  const all = parts.reduce((a, p) => a + p[2], 0) || 1;
  return (
    <section className="card">
      <h3>How the examples were split</h3>
      <div className="ds-split">
        {parts.map(([k, label, n]) => (
          <div key={k} className={"ds-split-part " + k} style={{ flexGrow: n }} title={`${label}: ${n}`}>
            <span>{label}</span>
            <b>{fmt(n)}</b>
          </div>
        ))}
      </div>
      <div className="ds-split-legend">
        {parts.map(([k, label, n, use]) => (
          <span key={k}><i className={k} /> <b>{label}</b> {fmt(n)} ({Math.round((100 * n) / all)}%): {use}</span>
        ))}
      </div>
      <Plain>
        Projects, not just commits, are kept apart: no test project was ever seen while building the model, so the {fmt(totals.test_queries)} test
        examples measure how it works on a brand-new codebase. Validation projects are split in two halves: one to choose settings,
        one to fit the percentages.
      </Plain>
    </section>
  );
}

function Projects({ projects, onExample }) {
  return (
    <section className="card">
      <h3>The 25 projects</h3>
      <div className="table-scroll">
        <table className="v5-table">
          <thead>
            <tr>
              <Th text="The GitHub project. Click to open it.">Project</Th>
              <Th text="What the project was used for.">Role</Th>
              <Th num text="Commits in its Git history (up to the pinned version).">Commits</Th>
              <Th num text="Different people who made commits.">Authors</Th>
              <Th text="Year of the first and last commit read.">Years</Th>
              <Th num text="Commits that qualify as an example (2–50 files changed, 2 or more existing Python files).">Usable changes</Th>
              <Th num text="How many of those were drawn at random and used.">Used</Th>
              <Th num text="Average number of other Python files scored per example.">Candidates per example</Th>
              <Th num text="Average number of files that really changed with the seed (the answers).">Answers per example</Th>
              <th />
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.repo}>
                <td><a href={p.url} target="_blank" rel="noreferrer">{p.repo}</a></td>
                <td><span className={"ds-role " + p.role} title={ROLE[p.role][1]}>{ROLE[p.role][0]}</span></td>
                <td className="num">{fmt(p.history?.commits)}</td>
                <td className="num">{fmt(p.history?.authors)}</td>
                <td>{p.history ? `${year(p.history.first)}–${year(p.history.last)}` : "—"}</td>
                <td className="num">{fmt(p.history?.eligible_queries)}</td>
                <td className="num">{fmt(p.queries)}</td>
                <td className="num">{p.queries ? Math.round(p.mean_candidates) : "—"}</td>
                <td className="num">{p.queries ? p.mean_positives.toFixed(1) : "—"}</td>
                <td>{p.queries > 0 && <button className="link" onClick={() => onExample(p.repo)}>See an example ↓</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="v5-caption">
        Small projects (itsdangerous, markupsafe) had fewer than 300 usable changes, so all of them were used. Test projects were sampled
        from their 1,500 most recent usable changes, so they reflect how the projects look today.
      </p>
    </section>
  );
}

function Example({ pick, setPick, projects }) {
  const [ex, setEx] = useState(null);
  const [error, setError] = useState("");
  const [row, setRow] = useState(null);
  useEffect(() => {
    let live = true;
    setError("");
    api(`/api/v5/data/example?repo=${encodeURIComponent(pick.repo)}&index=${pick.index}`)
      .then((v) => { if (live) { setEx(v); setRow(v.rows.find((r) => r.label)?.node ?? v.rows[0]?.node); } })
      .catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [pick.repo, pick.index]);
  const usable = projects.filter((p) => p.queries > 0);
  const current = ex?.rows.find((r) => r.node === row);
  return (
    <section className="card" id="ds-example">
      <h3>Look inside one example</h3>
      <Plain>
        These are the real examples the models were trained and tested on, read from the cache on this computer. Step through them, or
        pick another project. Green rows are the answers (files the commit really changed); grey rows are a few of the files it did not
        change, the strongest “no” cases. Click a row to see all its measured numbers and the text the code model read.
      </Plain>
      <div className="ds-controls">
        <label>
          <span>Project</span>
          <select value={pick.repo} onChange={(e) => setPick({ repo: e.target.value, index: 0 })}>
            {usable.map((p) => <option key={p.repo} value={p.repo}>{p.repo} ({ROLE[p.role][0].toLowerCase()})</option>)}
          </select>
        </label>
        <button className="secondary" onClick={() => setPick({ ...pick, index: Math.max(0, (ex?.index ?? pick.index) - 1) })}>◀ Previous</button>
        <span className="muted">{ex ? `Example ${ex.index + 1} of ${ex.count}` : "…"}</span>
        <button className="secondary" onClick={() => setPick({ ...pick, index: (ex?.index ?? pick.index) + 1 })}>Next ▶</button>
        <button className="secondary" onClick={() => setPick({ ...pick, index: Math.floor(Math.random() * (ex?.count || 50)) })}>Random</button>
      </div>
      {error && <p className="v5-note">{error}</p>}
      {ex && (
        <>
          <div className="ds-commit">
            <div>
              <span className="muted">Commit</span>
              <a href={`https://github.com/${ex.repo}/commit/${ex.commit}`} target="_blank" rel="noreferrer"><code>{ex.commit?.slice(0, 10)}</code> ↗</a>
              <strong>“{ex.subject}”</strong>
              <span className="muted">code as it was on {new Date(ex.parent_time * 1000).toLocaleDateString()} · used for {ex.stream === "train" ? "training" : ex.stream}</span>
            </div>
            <div className="ds-io">
              <div><span className="muted">Input (seed)</span><code className="seed">{ex.seed}</code></div>
              <span className="rd-arrow">→</span>
              <div><span className="muted">Answers (label 1)</span>{ex.positives.map((p) => <code key={p} className="pos">{p}</code>)}</div>
              <span className="rd-arrow">among</span>
              <div><span className="muted">Candidates</span><b>{ex.candidate_count}</b><small>{ex.with_evidence} with some history, import or folder link</small></div>
            </div>
          </div>
          <div className="ds-example-grid">
            <ExampleGraph ex={ex} row={row} onRow={setRow} />
            <table className="v5-table ds-rows">
              <thead>
                <tr>
                  <th>Candidate file</th>
                  <Th text="1 = the commit really changed this file (an answer). 0 = it did not.">Label</Th>
                  <Th num text="Earlier commits that changed both files.">Changed together</Th>
                  <Th num text="How close they are through imports: 100% = direct import, 0% = no path.">Import link</Th>
                  <Th num text="How close they are in the folder tree.">Folder</Th>
                  <Th num text="How similar their file summaries are, from the UniXcoder code model (cosine similarity).">Code similarity</Th>
                </tr>
              </thead>
              <tbody>
                {ex.rows.map((r) => (
                  <tr key={r.node} className={(r.label ? "pos" : "neg") + (r.node === row ? " active" : "")} onClick={() => setRow(r.node)}>
                    <td><code>{r.path}</code></td>
                    <td>{r.label ? "1 ✓" : "0"}</td>
                    <td className="num">{show("cochange_count_log", r.features.cochange_count_log)}</td>
                    <td className="num">{show("import_proximity", r.features.import_proximity)}</td>
                    <td className="num">{show("directory_proximity", r.features.directory_proximity)}</td>
                    <td className="num">{r.embedding_cosine == null ? "—" : r.embedding_cosine.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {current && <RowDetail ex={ex} r={current} />}
        </>
      )}
    </section>
  );
}

function ExampleGraph({ ex, row, onRow }) {
  const W = 420, H = 360, cx = W / 2, cy = H / 2, R = 140;
  const pos = useMemo(() => {
    const m = new Map([[0, [cx, cy]]]);
    ex.rows.forEach((r, i) => {
      const a = (i / ex.rows.length) * Math.PI * 2 - Math.PI / 2;
      m.set(r.node, [cx + R * Math.cos(a), cy + R * Math.sin(a)]);
    });
    return m;
  }, [ex]);
  const label = new Map(ex.rows.map((r) => [r.node, r]));
  return (
    <figure className="ds-graph">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Links between the seed and the shown candidates">
        {ex.edges.filter((e) => e.source === 0 || e.target === 0).map((e, i) => {
          const [x1, y1] = pos.get(e.source), [x2, y2] = pos.get(e.target);
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className={"ds-edge " + e.relation}
            strokeWidth={e.relation === "cochange" ? 1 + Math.min(4, (e.weight || 0) * 2) : 1.5} />;
        })}
        {[...pos.entries()].map(([node, [x, y]]) => {
          const r = label.get(node);
          const cls = node === 0 ? "seed" : r?.label ? "pos" : "neg";
          return (
            <g key={node} className={"ds-node " + cls + (node === row ? " active" : "")} onClick={() => node && onRow(node)}>
              <circle cx={x} cy={y} r={node === 0 ? 16 : 10} />
              <text x={x} y={y + (node === 0 ? 30 : 22)} textAnchor="middle">{base(node === 0 ? ex.seed : r.path)}</text>
            </g>
          );
        })}
      </svg>
      <figcaption>
        <span><i className="seed" /> seed</span> <span><i className="pos" /> answer (1)</span> <span><i className="neg" /> not changed (0)</span>
        <span><i className="line imports" /> import link to the seed</span> <span><i className="line cochange" /> changed with the seed before (thicker = more)</span>
      </figcaption>
    </figure>
  );
}

function RowDetail({ ex, r }) {
  const groups = {};
  ex.measured_features.forEach((name) => {
    const g = FEATURE_GROUP[name] || "structure";
    (groups[g] = groups[g] || []).push(name);
  });
  return (
    <div className="ds-detail">
      <h4>
        <code>{r.path}</code> {r.label ? <span className="ds-role train">answer: changed</span> : <span className="ds-role">not changed</span>}
      </h4>
      <div className="ds-detail-grid">
        <div>
          <h5>The 28 numbers measured for this pair<Info text="These are the exact values stored in the training record, shown in readable units. The other 5 of the 33 (code-model and graph-network scores) are added when the models are stacked." /></h5>
          {Object.entries(groups).map(([g, names]) => (
            <table key={g} className="v5-table compact ds-feat">
              <thead><tr><th colSpan="2">{GROUP_NAMES[g]}</th></tr></thead>
              <tbody>
                {names.map((n) => (
                  <tr key={n}><td>{FEATURE_TEXT[n] || n}</td><td className="num">{show(n, r.features[n])}</td></tr>
                ))}
              </tbody>
            </table>
          ))}
        </div>
        <div>
          <h5>What the code model reads<Info text="UniXcoder never sees the whole file. It reads this short summary (up to 256 tokens) and turns it into 768 numbers." /></h5>
          <div className="ds-texts">
            <div><span className="muted">Seed: {base(ex.seed)}</span><pre>{ex.seed_summary || "(not cached)"}</pre></div>
            <div><span className="muted">Candidate: {base(r.path)}</span><pre>{r.summary || "(not cached)"}</pre></div>
          </div>
          {ex.seed_vector_preview && (
            <>
              <p className="v5-caption">First 24 of the seed's {ex.vector_size} numbers (green = positive, purple = negative, stronger colour = larger):</p>
              <div className="ds-vector">
                {(() => {
                  const top = Math.max(...ex.seed_vector_preview.map(Math.abs), 1e-6);
                  return ex.seed_vector_preview.map((v, i) => (
                    <i key={i} title={v} style={{ background: `rgba(${v >= 0 ? "126,232,196" : "180,162,255"},${0.15 + 0.85 * (Math.abs(v) / top)})` }} />
                  ));
                })()}
              </div>
              <p className="v5-caption">
                Similarity of the two summaries: <b>{r.embedding_cosine == null ? "not available" : r.embedding_cosine.toFixed(2)}</b> (1 = same
                meaning, 0 = unrelated). This is the “code meaning” evidence.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Features({ features }) {
  return (
    <section className="card">
      <h3>All 33 numbers the model reads</h3>
      <Plain>
        Each (seed, candidate) pair is described by these 33 numbers, in five groups. The first 28 are measured directly from history and
        code; the last 5 come from the code model (UniXcoder, CoEmbed) and the graph network, whose scores are fed into the final ranker.
      </Plain>
      <div className="table-scroll">
        <table className="v5-table compact">
          <thead><tr><th>Group</th><th>Number</th><th>Meaning</th><th>Source</th></tr></thead>
          <tbody>
            {features.map((f) => (
              <tr key={f.name}>
                <td>{GROUP_NAMES[f.group] || f.group}</td>
                <td><code>{f.name}</code></td>
                <td>{f.description}</td>
                <td className="muted">{f.measured_in_record ? "measured" : f.group === "graph" ? "graph network" : "code model"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const FEATURE_GROUP = {
  cochange_count_log: "history", cochange_jaccard: "history", confidence: "history", reverse_confidence: "history", lift_log: "history",
  decayed_cochange_log: "history", size_discounted_cochange: "history", days_since_cochange_log: "history", candidate_changes_log: "history",
  candidate_recent_changes_log: "history", candidate_age_days_log: "history", candidate_days_since_change_log: "history", seed_changes_log: "history",
  author_overlap: "ownership", candidate_author_count_log: "ownership", identifier_overlap: "semantic",
};
const FEATURE_TEXT = {
  cochange_count_log: "Changed together before (commits)",
  cochange_jaccard: "Co-change overlap",
  confidence: "When seed changed, candidate changed too",
  reverse_confidence: "When candidate changed, seed changed too",
  lift_log: "Lift over chance (×)",
  decayed_cochange_log: "Recent-weighted co-changes",
  size_discounted_cochange: "Small-commit-weighted co-changes",
  days_since_cochange_log: "Days since last changed together",
  candidate_changes_log: "Candidate's past changes",
  candidate_recent_changes_log: "Candidate's recent changes",
  candidate_age_days_log: "Candidate's age",
  candidate_days_since_change_log: "Days since candidate last changed",
  seed_changes_log: "Seed's past changes",
  author_overlap: "Shared authors",
  candidate_author_count_log: "Candidate's authors",
  directory_proximity: "Folder closeness",
  same_directory: "Same folder",
  import_proximity: "Import closeness",
  seed_imports_candidate: "Seed imports candidate",
  candidate_imports_seed: "Candidate imports seed",
  candidate_importers_log: "Files importing the candidate",
  candidate_imports_log: "Files the candidate imports",
  test_name_match: "Test named after the other file",
  candidate_is_test: "Candidate is a test",
  seed_is_test: "Seed is a test",
  candidate_is_init: "Candidate is __init__.py",
  candidate_lines_log: "Candidate's lines of code",
  identifier_overlap: "Shared names",
};
