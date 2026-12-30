// Plain-language views of the explore pages' results: reasons, tests, evidence, rank lists.
import React, { useState } from "react";
import { Info, Plain } from "./Explain.jsx";

const base = (p) => (p || "").split("/").pop();
const stem = (p) => base(p).replace(/\.py$/, "");
export const isTest = (p) => /(^|\/)(tests?|testing)\//.test(p || "") || /(^|\/)test_[^/]*\.py$|_test\.py$/.test(p || "");
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const pct = (v) => `${Math.round(100 * v)}%`;

/** The explore pages' features, in words. */
export const FEATURE_WORDS = {
  directory_proximity: ["Folder closeness", "How close the two files sit in the folder tree (1 = same folder)."],
  structural_proximity: ["Import closeness", "How close they are through imports (1 = one imports the other, 0 = no import path)."],
  structural_hops: ["Import steps", "How many import links separate the two files (fewer = closer). Empty = no import path."],
  cochange_jaccard: ["Co-change overlap", "Of the commits that touched either file, the share that touched both."],
  past_cochange_count: ["Changed together", "Earlier commits that changed both files."],
  past_cochange_count_log: ["Changed together", "Earlier commits that changed both files, on a log scale."],
  past_change_count: ["Candidate's past changes", "How many earlier commits changed this file."],
  past_change_count_log: ["Candidate's past changes", "How many earlier commits changed this file, on a log scale."],
  commits_since_change: ["Commits since its last edit", "How many commits ago this file last changed (smaller = more recently active)."],
  recency: ["Recently active", "Higher when the file changed recently."],
  semantic_cosine: ["Similar code", "How similar the two files' code is, from a code-embedding model (0 when unavailable)."],
};
const fw = (name) => FEATURE_WORDS[name]?.[0] || name.replaceAll("_", " ");

/** Short, factual reasons for one ranked file (an observatory candidate row). */
export function reasons(row, seed) {
  const f = row?.features || {};
  const ev = row?.evidence || {};
  const out = [];
  if (f.past_cochange_count > 0) {
    out.push({
      kind: "history",
      text: `Changed together with ${base(seed)} in ${plural(f.past_cochange_count, "earlier commit")}` +
        (f.cochange_jaccard ? ` (${pct(f.cochange_jaccard)} of the commits that touched either file)` : ""),
    });
  }
  const chain = ev.import_path || [];
  if (chain.length >= 2) {
    out.push({
      kind: "imports",
      text: chain.length === 2 ? `Directly linked by an import to ${base(seed)}` : `Linked to ${base(seed)} through imports, ${plural(chain.length - 1, "step")}`,
      chain,
    });
  }
  if (isTest(row.path) && (stem(row.path) === "test_" + stem(seed) || stem(row.path) === stem(seed) + "_test")) {
    out.push({ kind: "name", text: `Named after the changed file (${base(row.path)})` });
  }
  if (f.directory_proximity >= 0.999) out.push({ kind: "folder", text: "In the same folder" });
  if (typeof f.commits_since_change === "number") {
    out.push({ kind: "recent", text: f.commits_since_change === 0 ? "Edited in the latest commit" : `Last edited ${plural(f.commits_since_change, "commit")} ago` });
  }
  if (!out.length) out.push({ kind: "weak", text: "No direct history or import link: ranked from weaker signals (folder, activity)" });
  return out;
}

export function ImportChain({ chain }) {
  if (!chain?.length) return <p className="v5-caption">No import path between the two files was found.</p>;
  return (
    <div className="rd-chain">
      {chain.map((p, i) => (
        <React.Fragment key={p + i}>
          {i > 0 && <span className="rd-arrow" aria-hidden>→</span>}
          <code title={p} className={i === 0 ? "seed" : i === chain.length - 1 ? "end" : ""}>{p}</code>
        </React.Fragment>
      ))}
    </div>
  );
}

export function CommitLinks({ repo, shas }) {
  if (!shas?.length) return <p className="v5-caption">No earlier commit changed both files.</p>;
  return (
    <ul className="rd-commits">
      {shas.map((s) => (
        <li key={s}>
          <a href={`https://github.com/${repo}/commit/${s}`} target="_blank" rel="noreferrer"><code>{s.slice(0, 10)}</code> ↗</a>
        </li>
      ))}
    </ul>
  );
}

/** What pushed one file up or down (TreeSHAP from the explore-page ranker), in words. */
export function PushBars({ explanation }) {
  const rows = (explanation?.features || []).filter((r) => Math.abs(r.contribution) > 1e-4).sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));
  if (!rows.length) return <p className="v5-caption">This ranking method has no per-file breakdown. LambdaMART (the default) has one.</p>;
  const max = Math.max(...rows.map((r) => Math.abs(r.contribution)));
  const top = rows.find((r) => r.contribution > 0);
  return (
    <div className="rd-push">
      {top && <p className="v5-caption">Biggest push up: <b>{fw(top.name)}</b>. Green pushes the file up the list, red pushes it down; longer means a bigger effect.</p>}
      {rows.map((r) => (
        <div className="rd-push-row" key={r.name}>
          <span>{fw(r.name)}<Info text={FEATURE_WORDS[r.name]?.[1] || r.name} /></span>
          <span className="rd-push-track">
            <i className={r.contribution > 0 ? "up" : "down"} style={{ width: `${Math.max(3, (100 * Math.abs(r.contribution)) / max)}%` }} />
          </span>
          <small>{r.contribution > 0 ? "+" : "−"}{Math.abs(r.contribution).toFixed(2)}</small>
        </div>
      ))}
    </div>
  );
}

/** Tests to run, as a prioritised plan with reasons and a ready command. */
export function TestPlan({ result, onSelect, selected, testCount }) {
  const [copied, setCopied] = useState(false);
  const tests = (result?.recommended_tests || []).filter((t) => isTest(t.path));
  const seed = result?.seed;
  if (!tests.length) {
    return (
      <Plain title="No test suggestion">
        No test file was linked to <code>{seed}</code> by history or imports in this forecast. That does not mean the file has no
        tests; search the test folder by hand, or try another starting file.
      </Plain>
    );
  }
  const scores = tests.map((t) => t.score ?? 0);
  const hi = Math.max(...scores), lo = Math.min(...scores);
  const strength = (s) => (hi === lo ? 1 : 0.12 + (0.88 * ((s ?? 0) - lo)) / (hi - lo));
  const tier = (i) => (i < 3 ? ["first", "Run first"] : i < 8 ? ["next", "Then run"] : ["opt", "If time allows"]);
  const first = tests.slice(0, 3).map((t) => t.path);
  const command = "python -m pytest " + tests.slice(0, 8).map((t) => t.path).join(" ");
  return (
    <div className="rd-tests">
      <div className="rd-steps">
        {[
          ["1", "Your change", <>You are changing <code>{base(seed)}</code>.</>],
          ["2", "Find linked tests", <>Out of {testCount ? plural(testCount, "test file") : "all test files"}, keep those that changed together with it before or reach it through imports.</>],
          ["3", "Order them", <>Sort by the ranking model, so the most related tests come first.</>],
          ["4", "You run them", <>Copy the command below. Nothing is run here.</>],
        ].map(([n, h, d]) => (
          <div key={n} className="rd-step"><span className="step-n">{n}</span><div><strong>{h}</strong><p>{d}</p></div></div>
        ))}
      </div>
      <Plain title="Answer">
        After changing <code>{seed}</code>, run <b>{first.map(base).join(", ")}</b> first
        {tests.length > 3 ? <>, then {plural(tests.length - 3, "more test file")}</> : null}. They are the tests most tied to this file
        in the project's history and import graph. This is a suggestion, not proof of coverage: the tests are not executed here.
      </Plain>
      <div className="rd-command">
        <code>{command}</code>
        <button className="secondary" onClick={() => { navigator.clipboard?.writeText(command); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          {copied ? "Copied" : "Copy command"}
        </button>
      </div>
      <ol className="rd-test-list">
        {tests.map((t, i) => {
          const [cls, label] = tier(i);
          return (
            <li key={t.path} className={selected === t.path ? "active" : ""}>
              <button className="rd-test-head" onClick={() => onSelect?.(t.path)}>
                <span className="rd-rank">{i + 1}</span>
                <code>{t.path}</code>
                <span className={"rd-tier " + cls}>{label}</span>
                <span className="rd-bar" title="Relative strength compared with the other tests listed"><i style={{ width: `${100 * strength(t.score)}%` }} /></span>
              </button>
              <ul className="rd-reasons">
                {reasons(t, seed).map((r) => <li key={r.text} className={r.kind}>{r.text}</li>)}
              </ul>
            </li>
          );
        })}
      </ol>
      <p className="v5-caption">
        Bar = how strongly each test is linked compared with the other tests in this list (from the model's ranking value; not a chance
        of failing). Click a test to see its code below.
      </p>
    </div>
  );
}

/** One ranked list for a run: the merged list for several changed files, else the single forecast. */
const runList = (run) => (run.results.length > 1 ? run.aggregate : run.results[0].candidates).filter((r) => !run.request.seeds.includes(r.path));
/** The row and changed file that support a path best. */
function support(run, path) {
  let best = null;
  for (const res of run.results) {
    const i = res.candidates.findIndex((c) => c.path === path);
    if (i >= 0 && (!best || i < best.i)) best = { i, row: res.candidates[i], seed: res.seed };
  }
  return best;
}
/** Short file name; the folder is added when two files of the project share the name. */
const label = (p, all) => (all.some((q) => q !== p && base(q) === base(p)) ? p.split("/").slice(-2).join("/") : base(p));
const names = (paths, all = paths) => paths.map((p) => label(p, all)).join(", ");

/** The whole answer of a practice run in one glance: files to check, why, and tests to run. */
export function RehearseAnswer({ run }) {
  const all = runList(run).map((r) => r.path);
  const files = all.filter((p) => !isTest(p)).slice(0, 5);
  const tests = all.filter(isTest).slice(0, 3);
  const seeds = run.request.seeds;
  const item = (p, i) => {
    const s = support(run, p);
    return (
      <li key={p}>
        <div className="rd-test-head"><span className="rd-rank">{i + 1}</span><code>{p}</code></div>
        {seeds.length > 1 && <p className="rd-because">Points to it: {run.results.map((res) => [base(res.seed), res.candidates.findIndex((c) => c.path === p) + 1]).filter(([, n]) => n > 0 && n <= 20).map(([f, n]) => `${f} (#${n})`).join(", ") || "all, weakly"}</p>}
        <p className="rd-because">Why: {s ? reasons(s.row, s.seed).filter((r) => r.kind !== "recent").slice(0, 2).map((r) => r.text).join(". ") || "weak signals only" : "linked in the forecast"}.</p>
      </li>
    );
  };
  return (
    <div className="rd-rehearse">
      <Plain title="Answer">
        If you change <b>{seeds.length > 2 ? seeds.slice(0, -1).map(base).join(", ") + " and " + base(seeds[seeds.length - 1]) : seeds.map(base).join(" and ")}</b>, look at <b>{names(files.slice(0, 3), all)}</b> next
        {tests.length ? <>, and run <b>{names(tests.slice(0, 2), all)}</b> afterwards</> : null}. In this project&#39;s past, these are the files
        most tied to your change.
      </Plain>
      <div className="rd-two">
        <div>
          <h4>Files to check, most likely first</h4>
          {files.length ? <ol className="rd-test-list">{files.map(item)}</ol> : <p>No other source file stands out.</p>}
        </div>
        <div>
          <h4>Tests to run after the change</h4>
          {tests.length ? <ol className="rd-test-list">{tests.map(item)}</ol> : <p>No test file stands out.</p>}
        </div>
      </div>
      <p className="v5-caption">
        This is a list of places to look, not a promise that they will break. The order comes from past commits and imports.
      </p>
    </div>
  );
}

/** Two runs compared in words. */
export function CompareAnswer({ left, right }) {
  const a = runList(left).slice(0, 5).map((r) => r.path), b = runList(right).slice(0, 5).map((r) => r.path);
  const both = a.filter((p) => b.includes(p));
  const list = (paths) => (paths.length ? <ul>{paths.map((p) => <li key={p}><code>{p}</code></li>)}</ul> : <p>None</p>);
  return (
    <div>
      <Plain title="Comparison">
        Of the top 5 files in each run, <b>{both.length}</b> {both.length === 1 ? "is" : "are"} the same.{" "}
        {both.length >= 4 ? "The two runs point to nearly the same places." : both.length >= 2 ? "They partly overlap." : "They point to mostly different places."}
        {left.results[0].graph_revision !== right.results[0].graph_revision && " They read different versions of the code, so compare them loosely."}
      </Plain>
      <div className="rd-three">
        <div><h4>Only in the open run ({names(left.request.seeds)})</h4>{list(a.filter((p) => !b.includes(p)))}</div>
        <div><h4>In both</h4>{list(both)}</div>
        <div><h4>Only in the other run ({names(right.request.seeds)})</h4>{list(b.filter((p) => !a.includes(p)))}</div>
      </div>
    </div>
  );
}

/** Multi-seed merged list as a readable table. */
export function MergedTable({ run, k, onPick }) {
  const rows = run.aggregate.slice(0, k);
  const max = Math.max(...rows.map((r) => r.rrf), 1e-9);
  return (
    <table className="v5-table rd-merged">
      <thead>
        <tr>
          <th>#</th>
          <th>File</th>
          <th>Place in each list<Info text="Where this file appeared in the separate forecast for each changed file. A dash means it was not in that list." /></th>
          <th>Combined<Info text="Reciprocal rank fusion: each list adds 1 / (60 + rank). Files ranked high in any list, or present in several lists, come first." /></th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.path}>
            <td>{i + 1}</td>
            <td><button className="link" onClick={() => onPick(r)}>{r.path}</button></td>
            <td>
              {run.results.map((res) => (
                <span key={res.seed} className="rd-seedrank">{r.seed_ranks?.[res.seed] ? `#${r.seed_ranks[res.seed]}` : "—"} <small>{base(res.seed)}</small></span>
              ))}
            </td>
            <td><span className="rd-bar"><i style={{ width: `${(100 * r.rrf) / max}%` }} /></span></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Revealed outcome of a replayed commit, in words. */
export function OutcomeView({ outcome, shown, k }) {
  const ranks = new Map((shown?.candidates || []).slice(0, k).map((c, i) => [c.path, i + 1]));
  const hits = outcome.paths.filter((p) => ranks.has(p));
  return (
    <div className="rd-outcome">
      <Plain title="How did the forecast do?">
        Commit <code>{String(outcome.commit).slice(0, 10)}</code> really changed {plural(outcome.paths.length, "other Python file")}.
        {" "}Starting from <code>{shown?.seed}</code>, the forecast had <b>{hits.length} of {outcome.paths.length}</b> in the {k} files shown
        {outcome.paths.length ? ` (${pct(hits.length / outcome.paths.length)})` : ""}.
        {" "}Files changed in the same commit are the training label; they show what developers did, not proof that the code would break.
      </Plain>
      <ul className="rd-hits">
        {outcome.paths.map((p) => (
          <li key={p} className={ranks.has(p) ? "hit" : "miss"}>
            <span>{ranks.has(p) ? "✓ found" : "✗ missed"}</span> <code>{p}</code> {ranks.has(p) && <small>ranked #{ranks.get(p)}</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}
