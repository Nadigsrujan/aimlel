// Front page: what the tool is, the headline result, and where to start.
import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";
import { GoLink, Pipeline, Plain, Term, inWords, pct, pts, useNav } from "./Explain.jsx";

export const TOOLS = [
  ["forecast", "◎", "Predict impact", "Pick the file you are changing. Get the other files that will probably need edits, each with a chance and a reason."],
  ["check", "±", "Check a change", "Paste a diff before you commit. See which files your change probably forgot."],
  ["broke", "⚑", "What broke this?", "A test started failing. Rank the recent commits by how likely they caused it."],
  ["hotspots", "◉", "Risk map", "Which files drag the most other files with them when they change? See them as a 3D city."],
  ["coupling", "⇄", "Hidden links", "Files that always change together although the code never connects them."],
  ["city", "▦", "Code city", "The whole project as a 3D city: each building is a file, grouped by folder; taller means more code."],
];

export default function Home({ catalog, repo }) {
  const { go } = useNav();
  const [study, setStudy] = useState(null);
  const [status, setStatus] = useState(null);
  useEffect(() => {
    api("/api/v5/research").then((v) => setStudy(v.report)).catch(() => {});
    api("/api/v5/status").then(setStatus).catch(() => {});
  }, []);
  const s = study?.summary, ours = s?.["stacked-v5"]?.recall_at_5 ?? 0.581, rose = s?.[study?.best_heuristic || "rose"]?.recall_at_5 ?? 0.463;
  const gain = study?.justification?.J1_learning_to_rank?.projects_fixed;
  const cold = study?.slices?.cold_start_seed;
  const ready = (catalog || []).filter((r) => r.available).length;
  return (
    <div className="home">
      <section className="hero">
        <div className="hero-text">
          <div className="eyebrow">Neural Cartographer · change impact prediction for Python projects</div>
          <h1>Change one file.<br /><span>See what else will need to change, and why.</span></h1>
          <p className="lead">
            In a real codebase, editing one file usually means editing others too: callers, tests, configuration, related modules.
            Missing one causes bugs. Neural Cartographer reads a project's code and its Git history, predicts which other files your
            change will touch, gives each one an honest chance, and explains every prediction in plain words.
          </p>
          <div className="hero-cta">
            <button className="primary" onClick={() => go("forecast")}>Try it: predict impact →</button>
            <button className="secondary" onClick={() => go("learn")}>How it works, in 3 minutes</button>
            <button className="ghost" onClick={() => go("results")}>See the results</button>
          </div>
        </div>
        <div className="hero-numbers" aria-label="Headline results">
          <div className="hn main">
            <span className="hn-v">{pct(ours, 0)}</span>
            <span className="hn-l">of the real files are in its top 5 suggestions</span>
            <span className="hn-s">{inWords(ours)} · <Term t="Recall@5" /></span>
          </div>
          <div className="hn">
            <span className="hn-v muted">{pct(rose, 0)}</span>
            <span className="hn-l">for the best rule of thumb (<Term t="ROSE" />)</span>
          </div>
          <div className="hn">
            <span className="hn-v good">{gain ? pts(gain.estimate, 0) : "+12"} pts</span>
            <span className="hn-l">gain, measured on 8 projects it never saw</span>
          </div>
          {cold && (
            <div className="hn">
              <span className="hn-v good">{pct(cold["stacked-v5"], 0)} <small>vs {pct(cold.rose, 0)}</small></span>
              <span className="hn-l">on new files with almost no history</span>
            </div>
          )}
        </div>
      </section>

      <Plain>
        Think of it as a map of hidden connections in a codebase. You tell it where you are making a change; it shows where the ripples
        will land. It learned these ripples from thousands of real past changes in 14 open-source projects, and it was then tested once,
        fairly, on 8 projects it had never seen.
      </Plain>

      <h2 className="section-title">What you can do with it</h2>
      <div className="tool-grid">
        {TOOLS.map(([key, icon, title, text]) => (
          <button key={key} className="tool-card" onClick={() => go(key)}>
            <span className="tool-icon">{icon}</span>
            <b>{title}</b>
            <span>{text}</span>
            <span className="tool-go">Open →</span>
          </button>
        ))}
      </div>

      <h2 className="section-title">How a prediction is made</h2>
      <Pipeline />
      <Plain>
        First the tool reads the project at one exact version. For every other file it measures 33 facts, such as how often the two
        files changed together, whether one imports the other, and whether their code does similar things. Two AI models (a graph neural
        network and a code reader) add their own opinions. A ranking model (LambdaMART) combines everything into a sorted list. The scores
        are turned into honest chances, and each suggestion comes with its reasons. <GoLink to="learn">Read the full walk-through →</GoLink>
      </Plain>

      <div className="grid-3">
        <div className="card soft">
          <h3>What is new here</h3>
          <ul className="ticks">
            <li>One model combines history, structure, code meaning and a graph network, and beats the best rule by {gain ? pts(gain.estimate, 1) : "+11.8"} points.</li>
            <li>Chances are calibrated, and the "files to check" list comes with a miss-rate guarantee.</li>
            <li>Every prediction is explained, and the explanations were tested for honesty.</li>
            <li>Also works backwards: "what broke this?" for failing tests.</li>
          </ul>
        </div>
        <div className="card soft">
          <h3>Why you can trust the numbers</h3>
          <ul className="ticks">
            <li>Tested on 8 projects that were never used while building it.</li>
            <li>The test plan and pass rules were locked (fingerprinted) before the test ran.</li>
            <li>No peeking: each test commit is replayed on the code just before it.</li>
            <li>Parts that did not prove themselves are reported as such. <GoLink to="results">See the results →</GoLink></li>
          </ul>
        </div>
        <div className="card soft">
          <h3>This workspace</h3>
          <ul className="status-list">
            <li><span className={"led " + (ready ? "ok" : "")} />{ready} of {(catalog || []).length} repositories ready</li>
            <li><span className={"led " + (status?.available ? "ok" : "")} />{status ? (status.available ? "Prediction models loaded" : "Prediction models not trained") : "Checking models…"}</li>
            <li><span className="led ok" />Current repository: <code>{repo || "none"}</code></li>
          </ul>
          <button className="secondary small" onClick={() => go("connect")}>Add a GitHub repository</button>
        </div>
      </div>
    </div>
  );
}
