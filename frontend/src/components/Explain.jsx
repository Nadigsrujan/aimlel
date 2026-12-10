// Shared "explainable" layer for every page: plain-words boxes, hover/tap help on
// every term and column, a searchable glossary, page headers, stat cards and small
// charts. Written so that someone with no background in AI or statistics can follow.
import React, { createContext, Fragment, useContext, useState } from "react";
import { createPortal } from "react-dom";

/* ---------- glossary ---------- */
export const GLOSSARY = {
  "Seed file": "The file you are about to change (or just changed). Everything the tool predicts is relative to it.",
  "Candidate file": "Any other Python file in the project. The tool scores every candidate and sorts them, most likely first.",
  "Change impact": "The set of other files that end up needing an edit because of your change.",
  "Blast radius": "How far a change spreads: how many other files are expected to need edits along with it.",
  "Co-change": "Two files changing in the same commit. Files that keep changing together usually depend on each other.",
  "Commit": "One saved change in Git, with a message, an author, a date and the files it touched.",
  "Revision": "One exact version of the code, named by a commit SHA (a 40-character ID).",
  "Diff": "The text that shows exactly which lines a change added and removed.",
  "Query": "One test case: a real past commit, where we hide everything except the seed file and ask the tool to find the rest.",
  "Recall@5": "Of the files that really changed, the share that appear in the tool's top 5 suggestions. 58% means: look at 5 files and you find about 6 in 10 of the real ones.",
  "Recall@10": "Same as Recall@5 but looking at the top 10 suggestions.",
  "NDCG@10": "A 0-to-1 score for the top 10 that also rewards putting the right files near the top. 1 is a perfect order.",
  "MRR": "Mean reciprocal rank: 1 if the first correct file is ranked 1st, 0.5 if 2nd, 0.33 if 3rd, and so on, averaged over all tests.",
  "MAP@10": "Mean average precision over the top 10: rewards lists where the correct files come early and wrong ones late.",
  "Repository-macro": "Each project's score is computed first and the projects are then averaged, so a big project cannot dominate the result.",
  "Percentage points": "The plain difference between two percentages: 58% minus 46% is 12 percentage points.",
  "95% confidence interval": "The range the true value very likely lies in, given the test data. If the whole range is above zero, the gain is real, not luck.",
  "Bootstrap": "A way to get confidence intervals: re-run the scoring many times on random re-samples of the tests and see how much the answer moves.",
  "Paired comparison": "Both systems are scored on exactly the same tests, and we look at the difference test by test. This removes most of the noise.",
  "Wins / losses": "In how many tests system A did better than system B, and in how many it did worse (ties are not counted).",
  "p-value": "How surprising the result would be if there were really no difference. Below 0.05 is the usual bar for 'not luck'.",
  "Holm correction": "A stricter p-value used when several questions are tested at once, so one lucky result cannot slip through.",
  "Held-out projects": "Projects the model never saw while being built or tuned. Scores on them show how it behaves on new code.",
  "Training set": "Projects whose history the model learns from.",
  "Validation set": "Projects used to make design choices and tune settings. Not used for the final score.",
  "Test set": "The fresh projects used once, at the very end, for the reported results.",
  "Preregistration": "Writing down the test, the metrics and the pass/fail rules before running it, so results cannot be cherry-picked.",
  "Freeze": "Locking the models and the test plan with a SHA-256 fingerprint before the final test. Any later change would show.",
  "SHA-256": "A digital fingerprint of a file. If even one byte changes, the fingerprint changes completely.",
  "Leakage": "Accidentally letting the model see the answer (for example, future commits) during testing. The study blocks it.",
  "Parent snapshot": "The code exactly as it was just before the commit being tested, so the tool cannot peek at the change itself.",
  "Cold start": "A seed file with little or no change history, so history-based rules have almost nothing to go on.",
  "Feature": "One measured fact about a (seed, candidate) pair, such as 'changed together 12 times' or 'imports it directly'.",
  "Channel": "A family of features. The model has five: History, Ownership, Structure, Code meaning and Graph.",
  "History": "Channel: how often and how recently the two files changed together in the past.",
  "Ownership": "Channel: whether the same people tend to edit both files.",
  "Structure": "Channel: imports, calls, folders and other links you can see in the code itself.",
  "Code meaning": "Channel: whether the two files do similar things, judged by an AI model that reads code (UniXcoder).",
  "Graph": "Channel: the score from a graph neural network that looks at the whole web of imports and co-changes.",
  "Learning to rank": "Training a model to put items in the right order, instead of giving each one a yes/no answer.",
  "LambdaMART": "A learning-to-rank method built from many small decision trees (here with XGBoost). It is trained to put the right files at the top.",
  "XGBoost": "A popular, fast library for decision-tree models.",
  "Stacking": "Feeding the outputs of some models (the graph network, the code reader) into another model as extra features.",
  "Graph neural network": "An AI model for networks. Each file is a node; imports and co-changes are links; the model passes information along links to score files.",
  "GNN": "Short for graph neural network.",
  "GraphSAGE": "A kind of graph neural network that builds each node's view from a sample of its neighbours.",
  "UniXcoder": "A pre-trained AI model (from Microsoft) that turns code into a list of numbers capturing what it does.",
  "Embedding": "A list of numbers that represents a piece of code or text, so that similar things get similar numbers.",
  "CoEmbed": "A small extra layer trained on this project's data so that files that change together end up with similar embeddings.",
  "Contrastive learning": "Training by pulling matching pairs together and pushing non-matching pairs apart (here with the InfoNCE loss).",
  "Calibration": "Making the scores honest probabilities: of all files shown as '30%', about 30 in 100 really change.",
  "Calibrated probability": "A chance you can take literally: 0.3 means about 3 in 10 such files really needed a change.",
  "Platt scaling": "A simple calibration method that fits an S-shaped curve to turn raw scores into probabilities.",
  "Brier score": "Average squared error of the probabilities. 0 is perfect; lower is better.",
  "ECE": "Expected calibration error: the average gap between the stated chance and what really happened. Lower is better.",
  "Conformal inspection set": "A list sized so that, on average, it misses no more than the chosen share of the files that really change.",
  "Allowed miss rate": "The share of real impacted files you accept missing. Lower means a safer but longer list to check.",
  "Miss rate": "The share of really impacted files that were not in the inspection list.",
  "SHAP": "A method that splits a model's score into the push from each feature: how much each piece of evidence raised or lowered it.",
  "TreeSHAP": "The exact, fast version of SHAP for tree models like LambdaMART.",
  "What-if test": "Remove one channel of evidence for every file, re-rank, and see where this file lands. Also called a counterfactual.",
  "Deletion test": "A check that the explanations are honest: removing the evidence SHAP says matters most should hurt the ranking far more than removing the least important.",
  "Faithfulness": "Whether an explanation reflects what the model really used, rather than a nice-sounding story.",
  "Baseline": "A simpler method we compare against. Beating strong baselines shows the extra complexity is worth it.",
  "Heuristic": "A hand-written rule of thumb, such as 'files that changed together before will change together again'.",
  "ROSE": "A classic rule-based tool that suggests files from past co-change patterns. The strongest simple rule in our tests.",
  "Random baseline": "Picking files at random. Anything useful must beat it by a wide margin.",
  "Ablation": "Removing one part of the system and measuring how much worse it gets, to see if that part earns its place.",
  "Verdict": "The preregistered pass/fail decision for one part of the system: 'justified' if its gain held on fresh projects, otherwise 'not demonstrated'.",
  "Justified": "The part's benefit was shown on fresh projects with a confidence interval above zero.",
  "Not demonstrated": "The part might help, but the fresh-project test could not prove it. It is reported honestly, not hidden.",
  "Precedent": "A similar past commit that changed the same files, shown as an example of how this kind of change was done before.",
  "Hotspot": "A file whose changes historically drag many other files with them.",
  "Hidden coupling": "Two files that keep changing together even though neither imports the other within two steps: a hidden dependency.",
  "Reverse mode": "'What broke this?': start from a failing file or test and rank recent commits by how likely they caused it.",
  "SZZ": "A standard method to find which earlier commit introduced a bug, by tracing the lines a bug fix changed back to where they came from.",
  "Culprit": "The commit that introduced the bug.",
  "git bisect": "A Git command that finds the bad commit by testing halfway points, cutting the search in half each time.",
  "Candidate ceiling": "The best Recall any method could reach, because some real files are not in the candidate pool at all.",
  "BM25": "A classic text-search scoring method, used by search engines.",
  "LSA": "Latent semantic analysis: an older way to compare text by meaning using matrix maths.",
  "Optuna": "A tool that automatically tries many settings to find good ones (hyperparameter tuning).",
  "Reciprocal rank fusion": "A simple way to merge several ranked lists: each file gets 1/(60 + its rank) from every list, and the totals are sorted. A file ranked high in any list rises to the top.",
  "Ranking value": "A score used only to sort files: higher means more related. Unlike a calibrated chance, 0.8 does not mean 80%.",
  "Change-aware ranker": "An experimental model that also looks at what kind of edit is planned (for example removing a parameter). It did not beat the plain ranker for files, so it is shown for comparison only.",
  "Static propagation": "Following the code's own links (calls, imports, inheritance) outward from the changed function, step by step, without any learning.",
  "Feature intervention": "Re-running the same trained model with one kind of input set to zero, to see how much the ranking depends on it.",
  "Inspection plan": "An exportable checklist of the files, functions and tests to review for a change, with the evidence for each.",
  "APFD": "Average percentage of faults detected: how early a test order finds the failures. Higher is better.",
  "Inspection list": "The files the tool says you should open and check before shipping the change.",
};

const lookup = (k) => GLOSSARY[k] ?? GLOSSARY[Object.keys(GLOSSARY).find((g) => g.toLowerCase() === String(k).toLowerCase())];

/** Natural-frequency wording: 0.58 -> "about 6 in 10". */
export function inWords(v) {
  if (v == null || isNaN(v)) return "";
  if (v >= 0.995) return "all or nearly all";
  if (v <= 0.005) return "none or almost none";
  if (v < 0.095) return `about ${Math.max(1, Math.round(v * 100))} in 100`;
  return `about ${Math.round(v * 10)} in 10`;
}
export const pct = (v, d = 1) => (v == null || isNaN(v) ? "—" : `${(v * 100).toFixed(d)}%`);
export const pts = (v, d = 1) => (v == null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(d)}`);

/* ---------- plain-words mode ---------- */
const PlainCtx = createContext({ on: true, set: () => {} });
export function PlainProvider({ children }) {
  const [on, setOn] = useState(() => {
    try { return localStorage.getItem("nc-plain") !== "off"; } catch { return true; }
  });
  const set = (b) => { try { localStorage.setItem("nc-plain", b ? "on" : "off"); } catch { /* storage unavailable */ } setOn(b); };
  return <PlainCtx.Provider value={{ on, set }}>{children}</PlainCtx.Provider>;
}
export const usePlain = () => useContext(PlainCtx);
export function PlainToggle({ compact }) {
  const { on, set } = usePlain();
  return (
    <button className={"plain-toggle" + (on ? " on" : "")} onClick={() => set(!on)} aria-pressed={on}
      title="Show or hide the plain-language explanations on every page">
      <span className="dot" />{compact ? "Plain words" : on ? "Plain words: on" : "Plain words: off"}
    </button>
  );
}
/** "In plain words" box: a no-jargon explanation of the panel it sits in. Hidden when plain words are off. */
export function Plain({ children, title = "In plain words" }) {
  const { on } = usePlain();
  if (!on) return null;
  return <div className="plain"><span className="k">{title}</span><div>{children}</div></div>;
}

/* ---------- page navigation (set by the app shell) ---------- */
export const NavCtx = createContext({ go: () => {}, page: "home" });
export const useNav = () => useContext(NavCtx);
export function GoLink({ to, children, className = "golink" }) {
  const { go } = useNav();
  return <button type="button" className={className} onClick={() => go(to)}>{children}</button>;
}

/* ---------- hover / tap help ---------- */
export function Tip({ text, children, className = "" }) {
  const [pos, setPos] = useState(null);
  if (!text) return <>{children}</>;
  const show = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const up = r.bottom > window.innerHeight - 170;
    setPos({ x: r.left + r.width / 2, y: up ? r.top : r.bottom, up });
  };
  const left = pos ? Math.min(Math.max(pos.x - 160, 8), window.innerWidth - 328) : 0;
  return (
    <span className={"tipwrap " + className} tabIndex={0} onMouseEnter={show} onFocus={show}
      onMouseLeave={() => setPos(null)} onBlur={() => setPos(null)}
      onClick={(e) => { e.stopPropagation(); if (pos) setPos(null); else show(e); }}>
      {children}
      {pos && createPortal(
        <div className="tipbox" role="tooltip"
          style={{ left, top: pos.up ? undefined : pos.y + 8, bottom: pos.up ? window.innerHeight - pos.y + 8 : undefined }}>{text}</div>,
        document.body)}
    </span>
  );
}
/** Small "i" that explains the thing next to it. Pass a glossary key (k) or free text. */
export function Info({ k, text }) {
  const t = text ?? (k ? lookup(k) : null);
  if (!t) return null;
  return <Tip text={k && !text ? <><b>{k}</b>: {t}</> : t} className="info"><span aria-label={"Explain " + (k || "")}>i</span></Tip>;
}
/** Inline jargon with a dotted underline and a hover/tap definition. */
export function Term({ t, children }) {
  const d = lookup(t);
  return <Tip text={d ? <><b>{t}</b>: {d}</> : null} className="term">{children ?? t}</Tip>;
}
/** Table header cell with an explanation. */
export function Th({ children, k, text, num }) {
  return <th className={num ? "num" : undefined}>{children}{(k || text) && <Info k={k} text={text} />}</th>;
}

/* ---------- page structure ---------- */
export function PageHead({ eyebrow, title, lead, right, children }) {
  return (
    <header className="page-head">
      <div className="page-head-top">
        <div>
          {eyebrow && <div className="eyebrow">{eyebrow}</div>}
          <h1>{title}</h1>
          {lead && <p className="lead">{lead}</p>}
        </div>
        {right && <div className="page-head-right">{right}</div>}
      </div>
      {children}
    </header>
  );
}
export function Guide({ title = "How to read this page", children, open = false }) {
  return <details className="guide" open={open}><summary>{title}</summary><div className="guide-body">{children}</div></details>;
}
/** One-line question and one-line answer above a result. */
export function Context({ q, take }) {
  return (
    <div className="context">
      <div><span className="k">Question</span><p>{q}</p></div>
      <div className="take"><span className="k">Answer</span><p>{take}</p></div>
    </div>
  );
}
export function Card({ title, info, sub, children, className = "", right }) {
  return (
    <section className={"card " + className}>
      {(title || right) && (
        <div className="card-head">
          <div>
            {title && <h3>{title}{info && <Info k={typeof info === "string" ? info : undefined} text={typeof info === "string" ? undefined : info} />}</h3>}
            {sub && <p className="card-sub">{sub}</p>}
          </div>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}
export function NextStep({ to, label, why }) {
  const { go } = useNav();
  return (
    <button type="button" className="next" onClick={() => go(to)}>
      <span className="k">Next</span><span className="t">{label} →</span><span className="w">{why}</span>
    </button>
  );
}

/* ---------- numbers ---------- */
export function Stat({ label, value, sub, tone, k, hint, big }) {
  return (
    <div className={"stat" + (tone ? " " + tone : "") + (big ? " big" : "")}>
      <div className="l">{label}{(k || hint) && <Info k={k} text={hint} />}</div>
      <div className="v">{value}</div>
      {sub && <div className="s">{sub}</div>}
    </div>
  );
}
export function StatRow({ children }) {
  return <div className="stat-row">{children}</div>;
}
export function Verdict({ value }) {
  if (!value) return <span className="verdict pending">pending</span>;
  const label = value;
  return (
    <Tip text={value === "justified" ? GLOSSARY["Justified"] : value === "harmful" ? "The part made results worse on fresh projects." : GLOSSARY["Not demonstrated"]}>
      <span className={"verdict " + value.replace(/\s+/g, "-")}>{value === "justified" ? "✓ " : "○ "}{label}</span>
    </Tip>
  );
}

/* ---------- charts ---------- */
/** Horizontal bars. rows: [{label, value, tone?, note?, tip?}] ; value in 0..max. */
export function Bars({ rows, max, format = (v) => pct(v), unit, highlight }) {
  const top = max ?? Math.max(1e-9, ...rows.map((r) => Math.abs(r.value)));
  return (
    <div className="bars" role="list">
      {rows.map((r) => (
        <div key={r.key || r.label} className={"bar-row" + (r.tone ? " " + r.tone : "") + (highlight && highlight === (r.key || r.label) ? " hl" : "")} role="listitem">
          <span className="bar-label">{r.tip ? <Tip text={r.tip}><span className="term">{r.label}</span></Tip> : r.label}{r.note && <small>{r.note}</small>}</span>
          <span className="bar-track"><span className="bar-fill" style={{ width: `${Math.max(0.5, (Math.abs(r.value) / top) * 100)}%` }} /></span>
          <span className="bar-value">{format(r.value)}{unit}</span>
        </div>
      ))}
    </div>
  );
}
/** Two bars per row (e.g. our model vs the best rule), sharing one scale. */
export function PairBars({ rows, a, b, format = (v) => pct(v, 0) }) {
  const top = Math.max(1e-9, ...rows.flatMap((r) => [r.a, r.b]));
  return (
    <div className="pairbars">
      <div className="legend"><span className="sw a" />{a}<span className="sw b" />{b}</div>
      {rows.map((r) => (
        <div key={r.label} className="pair-row">
          <span className="bar-label">{r.label}{r.note && <small>{r.note}</small>}</span>
          <span className="pair-tracks">
            <span className="pair-line"><span className="bar-track"><span className="bar-fill a" style={{ width: `${(r.a / top) * 100}%` }} /></span><em className="a">{format(r.a)}</em></span>
            <span className="pair-line"><span className="bar-track"><span className="bar-fill b" style={{ width: `${(r.b / top) * 100}%` }} /></span><em>{format(r.b)}</em></span>
          </span>
        </div>
      ))}
    </div>
  );
}
/** Effect with its 95% interval against a zero line ("forest plot"). values in fractions. */
export function Forest({ rows, format = (v) => pts(v) }) {
  const lo = Math.min(0, ...rows.map((r) => r.lower)), hi = Math.max(0, ...rows.map((r) => r.upper));
  const span = hi - lo || 1, x = (v) => ((v - lo) / span) * 100;
  return (
    <div className="forest">
      {rows.map((r) => (
        <div key={r.label} className="forest-row">
          <span className="bar-label">{r.tip ? <Tip text={r.tip}><span className="term">{r.label}</span></Tip> : r.label}</span>
          <span className="forest-track">
            <span className="zero" style={{ left: `${x(0)}%` }} />
            <span className={"ci " + (r.tone || (r.lower > 0 ? "pos" : r.upper < 0 ? "neg" : "mid"))} style={{ left: `${x(r.lower)}%`, width: `${Math.max(0.6, x(r.upper) - x(r.lower))}%` }} />
            <span className="dotm" style={{ left: `${x(r.estimate)}%` }} />
          </span>
          <span className="bar-value">{format(r.estimate)} <small>[{format(r.lower)}, {format(r.upper)}]</small></span>
        </div>
      ))}
      <div className="forest-axis"><span /><span className="ax"><span style={{ left: `${x(0)}%` }} className="z">0 = no gain</span><span className="r">bigger gain →</span></span><span /></div>
    </div>
  );
}

/* ---------- glossary page block ---------- */
export function Glossary({ only, title = "Dictionary of terms", open = true }) {
  const [q, setQ] = useState("");
  const keys = (only ?? Object.keys(GLOSSARY)).filter((k) => !q || (k + " " + GLOSSARY[k]).toLowerCase().includes(q.toLowerCase()));
  return (
    <Card title={title} sub={`${Object.keys(GLOSSARY).length} terms, each in one or two plain sentences. Type to filter.`}>
      <input className="glossary-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a term, e.g. recall, SHAP, calibration…" aria-label="Search the dictionary" />
      <dl className="terms">{keys.map((k) => <Fragment key={k}><dt>{k}</dt><dd>{GLOSSARY[k]}</dd></Fragment>)}</dl>
      {!keys.length && <p className="muted">No term matches “{q}”.</p>}
    </Card>
  );
}

/** The six stages of the method, shown as a strip. */
export const PIPELINE = [
  ["Index", "read the code and its Git history at a fixed revision"],
  ["Describe", "measure 33 facts about every file pair, in 5 channels"],
  ["Score", "a graph network and a code reader add their opinions"],
  ["Rank", "LambdaMART sorts every file, most likely first"],
  ["Calibrate", "scores become honest chances; a safe list is sized"],
  ["Explain", "SHAP, what-if tests and past examples say why"],
];
export function Pipeline({ active }) {
  return (
    <ol className="pipeline">
      {PIPELINE.map(([k, d], i) => <li key={k} className={active === k ? "on" : ""}><span className="n">{i + 1}</span><b>{k}</b><span>{d}</span></li>)}
    </ol>
  );
}
