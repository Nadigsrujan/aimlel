// "Results": the final, preregistered study as an explained dashboard.
// Data: /api/v5/research (frozen test on 8 fresh projects, 400 queries).
import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";
import { modelName, systemKind } from "../labels.js";
import {
  Bars, Card, Context, Forest, Guide, Info, NextStep, PageHead, PairBars, Plain, Stat, StatRow, Term, Th, Verdict, inWords, pct, pts,
} from "./Explain.jsx";

export const J_TEXT = {
  J1_learning_to_rank: ["Learning to rank beats the best rule", "Does a trained ranker find more of the real files than ROSE, the strongest hand-written rule?"],
  J2_feature_set: ["The new 33-feature evidence set helps", "Does the richer evidence beat the original 7 features, with the same ranker?"],
  J3_tuning: ["Automatic tuning helps", "Do settings picked by Optuna beat the default settings?"],
  J4_graph_neural_network: ["The graph neural network helps", "Does adding the graph network's opinion improve the final ranking?"],
  J5_code_embeddings: ["Reading the code (UniXcoder) helps", "Does adding code-meaning similarity improve the final ranking?"],
  J6_contrastive_head: ["The CoEmbed layer helps", "Is the trained CoEmbed layer better than raw UniXcoder similarity?"],
  J7_calibration: ["Calibration makes the chances honest", "After Platt scaling, do '30%' files really change about 30% of the time?"],
  J8_conformal: ["The inspection list keeps its promise", "With a 20% allowed miss rate, does the list really miss about 20% or less?"],
  J9_explanation_faithfulness: ["The explanations are faithful", "Removing the evidence SHAP calls most important should hurt far more than removing the least important."],
};
const CHANNEL = { history: "History", ownership: "Ownership", structure: "Structure", semantic: "Code meaning", graph: "Graph" };
const SLICE = {
  cold_start_seed: ["New files (cold start)", "Seed has fewer than 3 past changes"],
  single_partner: ["Small changes", "Exactly one other file really changed"],
  four_plus_partners: ["Big changes", "Four or more other files really changed"],
  large_snapshot: ["Large projects", "The biggest snapshots in the test"],
};
const REVERSE = [
  ["Newest commits first", 0.455, 0.333, "What most developers do by hand."],
  ["Commits that edited the failing test first", 0.715, 0.217, "A common shortcut."],
  ["History + imports pre-score", 0.821, 0.533, "Reverse mode's cheap first stage."],
  ["Full reverse mode (with the model)", 0.845, 0.6, "Pre-score plus the forecast model run backwards."],
];

export default function Results() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [metric, setMetric] = useState("recall_at_5");
  useEffect(() => { api("/api/v5/research").then(setData).catch((e) => setError(e.message)); }, []);
  const head = (
    <PageHead eyebrow="Results · final preregistered test" title="Does it work? The measured answer."
      lead="Every number on this page comes from one frozen test on 8 open-source projects the model never saw while it was being built. Hover any ⓘ or dotted word for a definition." />
  );
  if (error) return <>{head}<div className="alert" role="alert">{error}</div></>;
  if (!data) return <>{head}<p className="muted">Loading the study…</p></>;
  const r = data.report;
  if (!r) return <>{head}<Card title="The final test has not been run in this workspace yet."><p className="muted">Only development results are available.</p></Card></>;
  const s = r.summary, ours = s["stacked-v5"], base = s[r.best_heuristic];
  const j = r.justification, j1 = j.J1_learning_to_rank.projects_fixed;
  const projects = Object.keys(r.per_repository_queries);
  const systems = Object.entries(s).sort((a, b) => b[1][metric] - a[1][metric]);
  const fmt = metric === "recall_at_5" || metric === "recall_at_10" ? (v) => pct(v) : (v) => v.toFixed(3);
  const forest = ["J1_learning_to_rank", "J2_feature_set", "J3_tuning", "J4_graph_neural_network", "J5_code_embeddings", "J6_contrastive_head"]
    .filter((k) => j[k]).map((k) => ({ label: J_TEXT[k][0], tip: J_TEXT[k][1], ...j[k].projects_fixed, tone: j[k].verdict === "justified" ? "pos" : j[k].verdict === "harmful" ? "neg" : "mid" }));
  const cal = j.J7_calibration, conf = j.J8_conformal, faith = j.J9_explanation_faithfulness;
  const channels = Object.entries(r.global_explanation.channels).sort((a, b) => b[1] - a[1]);
  return (
    <>
      {head}
      <Guide title="How to read this page (1 minute)">
        <ol>
          <li><b>The test.</b> We took {r.queries} real past commits from 8 projects. For each one we showed the tool only the first changed file (the <Term t="Seed file" />) and the code as it was just before the commit, and asked it to find the other files that changed.</li>
          <li><b>The main score</b> is <Term t="Recall@5" />: of the files that really changed, how many were in the tool's top 5. Higher is better.</li>
          <li><b>Fair comparison.</b> We compare with simpler methods, especially <Term t="ROSE" />, the best hand-written rule. Both are scored on exactly the same commits.</li>
          <li><b>Is it luck?</b> Each gain comes with a <Term t="95% confidence interval" />. If the whole range is above zero, the gain is real.</li>
          <li><b>Honesty.</b> The rules for passing were written down and locked before the test (<Term t="Preregistration" />, <Term t="Freeze" />). Parts that did not pass are shown, not hidden.</li>
        </ol>
      </Guide>

      <Context q="If a developer changes one file, does the tool point them to the other files that also need changing?"
        take={<>Yes, better than any rule we tested. Looking at just its top 5 suggestions finds {inWords(ours.recall_at_5)} of the real files ({pct(ours.recall_at_5)}), against {inWords(base.recall_at_5)} ({pct(base.recall_at_5)}) for the best rule.</>} />

      <StatRow>
        <Stat big tone="ours" label="Our tool: Recall@5" k="Recall@5" value={pct(ours.recall_at_5)} sub={`${inWords(ours.recall_at_5)} real files found in the top 5`} />
        <Stat big label={`Best rule (${modelName(r.best_heuristic)})`} value={pct(base.recall_at_5)} sub={`${inWords(base.recall_at_5)} real files found`} k="ROSE" />
        <Stat big tone="good" label="Gain" k="Percentage points" value={`${pts(j1.estimate)} pts`} sub={`95% interval ${pts(j1.lower)} to ${pts(j1.upper)}: entirely above zero`} />
        <Stat big label="Commits where we won / lost" k="Wins / losses" value={`${j1.wins} / ${j1.losses}`} sub="the rest were ties" />
      </StatRow>
      <Plain>
        Imagine 100 files that really needed to change across many commits. If a developer opens only the 5 files our tool suggests, they find about {Math.round(ours.recall_at_5 * 100)} of them. Using the best rule of thumb, they would find about {Math.round(base.recall_at_5 * 100)}. That is roughly {Math.round((ours.recall_at_5 / base.recall_at_5 - 1) * 100)}% more real files for the same effort, and the gain held on commits from 8 projects the tool had never seen.
      </Plain>

      <Card title="Every method, side by side" sub={`${r.queries} test commits from ${projects.length} fresh projects, averaged per project`} info="Repository-macro"
        right={<label className="inline-select">Score
          <select value={metric} onChange={(e) => setMetric(e.target.value)}>
            {["recall_at_5", "recall_at_10", "ndcg_at_10", "mrr"].map((m) => <option key={m} value={m}>{modelName(m)}</option>)}
          </select><Info k={modelName(metric)} /></label>}>
        <Bars rows={systems.map(([id, m]) => ({ key: id, label: modelName(id), value: m[metric], tone: systemKind(id), note: id === "stacked-v5" ? "our full tool" : undefined }))}
          max={metric.startsWith("recall") ? 1 : undefined} format={fmt} />
        <div className="legend"><span className="sw ours" />our full tool and its variants<span className="sw learned" />single learned parts<span className="sw rule" />hand-written rules</div>
        <Plain>
          Longer bar = better. Our full tool (top, green) is ahead of every alternative, but some come close: the graph network on its own (purple) is about one point behind, which is why its extra value counts as “not demonstrated” below. The code reader alone is much weaker; it helps only in combination. Rules (grey) look at just one thing, such as past co-changes, imports or folders. <b>Random</b> at the bottom shows how hard the task is: there are on average {Math.round(conf.mean_candidates)} candidate files per commit.
        </Plain>
      </Card>

      <div className="grid-2">
        <Card title="Per project" sub="Recall@5 on each fresh project">
          <PairBars a="Our tool" b={modelName(r.best_heuristic)}
            rows={projects.map((p) => ({ label: p.split("/")[1], note: `${r.per_repository_queries[p]} commits`, a: r.per_repository_recall_at_5["stacked-v5"][p], b: r.per_repository_recall_at_5[r.best_heuristic][p] }))} />
          <Plain>Each pair of bars is one project. The tool beats the rule on {projects.filter((p) => r.per_repository_recall_at_5["stacked-v5"][p] > r.per_repository_recall_at_5[r.best_heuristic][p]).length} of {projects.length} projects, so the overall gain is not driven by one lucky project.</Plain>
        </Card>
        <Card title="Hard situations" sub="Recall@5 on difficult slices of the test">
          <PairBars a="Our tool" b={modelName(r.best_heuristic)}
            rows={Object.entries(r.slices).map(([k, v]) => ({ label: SLICE[k]?.[0] || k, note: `${SLICE[k]?.[1] || ""} · ${v.queries} commits`, a: v["stacked-v5"], b: v[r.best_heuristic] }))} />
          <Plain>The biggest win is for <Term t="Cold start">new files</Term> with almost no history: {pct(r.slices.cold_start_seed["stacked-v5"], 0)} against {pct(r.slices.cold_start_seed[r.best_heuristic], 0)}. Rules that rely on history have nothing to go on there, while our tool can still read the code and its imports. Big changes (four or more files) stay hard for everyone.</Plain>
        </Card>
      </div>

      <Card title="Is each AI part worth it?" sub="Each part was tested by removing or replacing it, on the same commits. Dot = measured gain in Recall points; bar = 95% interval."
        info={<>A part is <b>justified</b> (green) when its gain is clearly above zero under every preregistered check. Otherwise (amber) the part may help, but the test could not prove it, and the verdict is <b>not demonstrated</b>.</>}>
        <Forest rows={forest} />
        <table className="nice-table">
          <thead><tr><Th>Part</Th><Th text="The question this check answers.">Question</Th><Th k="Wins / losses">Wins / losses</Th><Th k="Verdict">Verdict</Th></tr></thead>
          <tbody>
            {Object.entries(j).map(([k, v]) => (
              <tr key={k}>
                <td><b>{J_TEXT[k]?.[0] || k}</b></td>
                <td className="muted">{J_TEXT[k]?.[1]}</td>
                <td>{v.projects_fixed ? `${v.projects_fixed.wins} / ${v.projects_fixed.losses}` : "—"}</td>
                <td><Verdict value={v.verdict} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <Plain>
          The core idea (learning to rank), the richer evidence, calibration and the explanations clearly pass. The graph network and the code reader give small gains (about {pts(j.J4_graph_neural_network.projects_fixed.estimate)} and {pts(j.J5_code_embeddings.projects_fixed.estimate)} points) that did not survive the strict, preregistered checks, so they are marked "not demonstrated" rather than claimed. (The code reader's bar here sits just above zero, but the rules also required the gain to hold when the projects themselves are re-sampled and after correcting for testing several parts at once, and it did not.) Tuning made almost no difference, and the inspection list missed its target by a hair (see below). Reporting this honestly is part of the method.
        </Plain>
      </Card>

      <div className="grid-2">
        <Card title="Are the percentages honest?" info="Calibration" sub="Brier score: lower is better">
          <StatRow>
            <Stat label="Before calibration" k="Brier score" value={cal.brier_uncalibrated.toFixed(3)} sub={`ECE ${cal.ece_uncalibrated.toFixed(3)}`} />
            <Stat tone="good" label="After Platt scaling" k="Platt scaling" value={cal.brier_platt.toFixed(3)} sub={`ECE ${cal.ece_platt.toFixed(3)}`} />
          </StatRow>
          <Plain>
            Raw model scores are only good for sorting. After calibration, the error of the stated chances drops by about {Math.round((1 - cal.brier_platt / cal.brier_uncalibrated) * 100)}%, and on average a stated chance is within {Math.round(cal.ece_platt * 100)} points of what really happened. So when the tool says "30%", about 3 in 10 such files really change. That is what makes the blast-radius count meaningful.
          </Plain>
        </Card>
        <Card title="Does the inspection list keep its promise?" info="Conformal inspection set" sub="Allowed miss rate vs what really happened on the test">
          <table className="nice-table">
            <thead><tr><Th k="Allowed miss rate">You allow missing</Th><Th k="Miss rate">Really missed</Th><Th text="Average number of files in the list the tool asks you to check.">Files to check</Th></tr></thead>
            <tbody>
              {Object.entries(conf.levels).map(([a, v]) => (
                <tr key={a} className={Number(a) === conf.alpha ? "hl" : ""}>
                  <td>{pct(Number(a), 0)}</td><td>{pct(v.test_miss_rate)}</td><td>{v.mean_set_size.toFixed(1)} of ~{Math.round(conf.mean_candidates)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Plain>
            You choose how many real files you can afford to miss; the tool sizes the list to match. At the default 20%, the list averaged {conf.mean_set_size.toFixed(0)} files out of about {Math.round(conf.mean_candidates)} and really missed {pct(conf.test_miss_rate)}. The preregistered limit was {pct(conf.alpha + conf.margin)} (20% plus a {pct(conf.margin)} margin), so it missed the limit by {pts(conf.test_miss_rate - conf.alpha - conf.margin, 1)} points and is marked "not demonstrated": close, but honest. Asking to miss less gives a longer list, and the real miss rate follows it closely at every level.
          </Plain>
        </Card>
      </div>

      <div className="grid-2">
        <Card title="What the model looks at" info="SHAP" sub="Average push on the score (mean |SHAP|), top candidates, all test commits">
          <Bars rows={channels.map(([c, v]) => ({ label: CHANNEL[c] || c, value: v, tip: undefined }))} format={(v) => v.toFixed(2)} />
          <Bars rows={r.global_explanation.features.slice(0, 6).map((f) => ({ key: f.feature, label: f.label, value: f.mean_abs_shap, note: CHANNEL[f.channel] }))} format={(v) => v.toFixed(2)} />
          <Plain>
            Past co-change history carries most of the weight, then the graph network, then code structure and meaning. Who edited the files (ownership) barely matters. The single most used fact is the graph network's ranking, followed by "changed together in small, focused commits".
          </Plain>
        </Card>
        <Card title="Are the explanations truthful?" info="Deletion test">
          <StatRow>
            <Stat tone="good" label="Remove the top SHAP channel" value={`${faith.mean_top.toFixed(2)}`} sub="average drop in rank (log₂ scale)" />
            <Stat label="Remove the least SHAP channel" value={`${faith.mean_least.toFixed(2)}`} sub="almost no effect" />
          </StatRow>
          <Plain>
            For each suggestion, we deleted the evidence that the explanation said mattered most, and separately the evidence it said mattered least. Deleting the "most important" evidence pushed the file down the list about {Math.round(faith.mean_top / Math.max(faith.mean_least, 0.001))} times more. It held in {faith.projects_fixed.wins} of {faith.projects_fixed.wins + faith.projects_fixed.losses} cases. So the explanations describe what the model really used.
          </Plain>
        </Card>
      </div>

      <Card title="Reverse mode: “What broke this?”" sub="Separate frozen test: 187 real bug fixes from the same 8 fresh projects, bug-introducing commit found with SZZ. Top-5 hit rate among the last 30 commits." info="SZZ">
        <div className="grid-2 tight">
          <div><h4 className="mini">All 187 failing tests</h4><Bars rows={REVERSE.map(([l, a, , n]) => ({ label: l, value: a, note: n }))} max={1} format={(v) => pct(v)} /></div>
          <div><h4 className="mini">60 hard cases: the culprit never touched the failing test</h4><Bars rows={REVERSE.map(([l, , b]) => ({ label: l, value: b }))} max={1} format={(v) => pct(v)} /></div>
        </div>
        <Plain>
          When a test starts failing, developers usually look at the newest commits first: that finds the culprit in the first 5 only {inWords(0.455)} times. Reverse mode finds it {inWords(0.845)} times. Most of that comes from its cheap history-and-imports stage (82.1%); the model adds +2.4 points, with an interval of −3.0 to +8.2, so that last step is honestly reported as <b>not proven</b>. In the hard cases it is clearly better than the usual shortcuts.
        </Plain>
      </Card>

      <Guide title="Fine print: how the test was protected">
        <ul>
          <li>{r.queries} commits ({Object.values(r.per_repository_queries)[0]} per project) from {projects.join(", ")}.</li>
          <li>14 training projects, 3 validation projects, 8 test projects; no project appears in two groups.</li>
          <li>Each commit is replayed on its <Term t="Parent snapshot" />, and history features use only commits that came before it, so there is no <Term t="Leakage" />.</li>
          <li>Models and test plan were frozen before the test: fingerprint <code>{r.freeze_sha256.slice(0, 16)}…</code></li>
          <li>Intervals: paired <Term t="Bootstrap" /> with projects fixed; p-values with <Term t="Holm correction" /> across the parts tested together.</li>
        </ul>
      </Guide>
      <NextStep to="archive" label="Earlier studies" why="How the design got here: the earlier models and the experiments that were dropped." />
    </>
  );
}
