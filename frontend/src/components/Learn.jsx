// "Learn": the method from scratch, for someone who knows nothing about it.
import React from "react";
import { Card, Glossary, NextStep, PageHead, Pipeline, Plain, Term } from "./Explain.jsx";

const CHANNELS = [
  ["History", "13 facts", "How often and how recently the two files changed in the same commit, whether they did so in small focused commits, and how active and old each file is.", "If two files changed together 20 times before, they will probably change together again."],
  ["Structure", "12 facts", "Imports in both directions, import distance, folder distance, how many files import the candidate, whether one is the test of the other, file size.", "If the file you edit is imported by another, that other file may break."],
  ["Code meaning", "4 facts", "Shared identifier names, and how similar the two files' code is according to UniXcoder (an AI model pre-trained on large amounts of code) and a CoEmbed layer trained for this task.", "Two files that do similar things (say, two database adapters) often need the same fix."],
  ["Graph", "2 facts", "The score and rank from a graph neural network that looks at the whole network of files at once, not just the pair.", "A file two hops away, linked through a busy middle file, can still be affected."],
  ["Ownership", "2 facts", "Whether the same people edit both files, and how many people edit the candidate.", "The same team often maintains files that belong together."],
];

export default function Learn() {
  return (
    <>
      <PageHead eyebrow="Learn · start here if you are new" title="How Neural Cartographer works, from scratch"
        lead="No background needed. Read top to bottom; hover any dotted word for its meaning. A full dictionary is at the bottom." />

      <Card title="1. The problem">
        <p>
          Software projects are made of many files that depend on each other. When a developer changes one file, some other files
          usually have to change too: code that calls it, its tests, related modules. In real projects, the files that must change
          together are often <b>not</b> obviously linked in the code. Missing one is a common cause of bugs.
        </p>
        <Plain>It is like moving a wall in a house: you also need to move the light switch, the socket and the skirting board. The tool's job is to list those in advance.</Plain>
        <p>
          The task we solve: given the file being changed (the <Term t="Seed file" />) and the project at that moment, <b>rank every other
          file</b> by how likely it is to need a change too, give each an honest chance, and explain why.
        </p>
      </Card>

      <Card title="2. The pipeline, step by step">
        <Pipeline />
        <ol className="steps">
          <li><b>Index.</b> The tool reads the project at one exact <Term t="Revision" />: every Python file, its imports and calls, and the full Git history of which files changed together.</li>
          <li><b>Describe.</b> For the seed and each <Term t="Candidate file" />, it measures 33 facts (<Term t="Feature">features</Term>), grouped into five <Term t="Channel">channels</Term> (table below).</li>
          <li><b>Score with two AI models.</b> A <Term t="Graph neural network" /> sees the project as a network and scores files; <Term t="UniXcoder" /> plus <Term t="CoEmbed" /> judge how similar the code is. Their outputs become extra features (<Term t="Stacking" />).</li>
          <li><b>Rank.</b> <Term t="LambdaMART" />, a <Term t="Learning to rank" /> model made of decision trees, combines all 33 facts into one score and sorts the files.</li>
          <li><b>Calibrate.</b> <Term t="Platt scaling" /> turns scores into <Term t="Calibrated probability">honest chances</Term>. A <Term t="Conformal inspection set" /> then says how many files to check for the miss rate you accept.</li>
          <li><b>Explain.</b> <Term t="TreeSHAP" /> splits each score into the push from each channel; a <Term t="What-if test" /> removes one channel to see the rank move; <Term t="Precedent">past examples</Term> show similar commits.</li>
        </ol>
      </Card>

      <Card title="3. The five kinds of evidence">
        <table className="nice-table">
          <thead><tr><th>Channel</th><th>Size</th><th>What it measures</th><th>Intuition</th></tr></thead>
          <tbody>{CHANNELS.map(([n, c, w, i]) => <tr key={n}><td><b><Term t={n} /></b></td><td>{c}</td><td>{w}</td><td className="muted">{i}</td></tr>)}</tbody>
        </table>
        <Plain>No single kind of evidence is enough. History is the strongest, but new files have no history; imports catch obvious links but miss hidden ones; code meaning finds look-alikes. The ranking model learned how much to trust each kind in each situation.</Plain>
      </Card>

      <Card title="4. How the model learned">
        <p>
          We replayed thousands of real commits from 14 open-source Python projects (Flask, Django, scikit-learn, pytest and others). For each
          commit we hid everything except one changed file and the code just before the commit, and taught the model to put the other changed
          files at the top. Three more projects (FastAPI, SQLAlchemy, xarray) were used to pick settings (<Term t="Validation set" />).
        </p>
        <Plain>Like a student practising on past exam papers with the answers, then checking on a few mock exams, before sitting the real exam once.</Plain>
      </Card>

      <Card title="5. How it was tested, and how to read the numbers">
        <p>
          The real exam: 8 different projects (Starlette, Poetry, Pylint, NetworkX, HTTPie, flake8, Loguru, mitmproxy), 50 commits each, 400 in total.
          The models and the pass/fail rules were <Term t="Freeze">frozen</Term> and fingerprinted before the test ran (<Term t="Preregistration" />), and the test ran once.
        </p>
        <div className="example">
          <div><span className="k">Recall@5</span><b>58.1%</b><span>Of the files that really changed, 58 in 100 were in the top 5 suggestions.</span></div>
          <div><span className="k">Best rule (ROSE)</span><b>46.3%</b><span>The strongest hand-written rule, on the same 400 commits.</span></div>
          <div><span className="k">Gain</span><b>+11.8 pts</b><span>95% interval +8.4 to +15.2: the whole range is above zero, so it is not luck.</span></div>
        </div>
        <Plain>A percentage tells you "how many out of 100". A <Term t="95% confidence interval" /> tells you how sure we are: if it does not include zero, the improvement is real. "Pts" means <Term t="Percentage points" />.</Plain>
      </Card>

      <Card title="6. Reading a single prediction">
        <ul className="ticks">
          <li><b>Chance (e.g. 34%)</b>: about 3 in 10 files with this score really needed a change. Calibrated, so you can take it literally.</li>
          <li><b>Blast radius</b>: the expected number of other files to change, found by adding up the chances.</li>
          <li><b>Inspection list</b>: the files to open so that, on average, you miss at most the share you chose (default 20%).</li>
          <li><b>Bars to the right / left</b>: which evidence pushed the file up or down the list (SHAP).</li>
          <li><b>What-if table</b>: where the file would land if one kind of evidence were removed.</li>
          <li><b>Past examples</b>: real earlier commits that changed the same files, with their diffs.</li>
        </ul>
      </Card>

      <Card title="7. Honest limits">
        <ul className="ticks">
          <li>File level only: it says which files, not which lines.</li>
          <li>Python projects with Git history; very large changes (4+ files) remain hard for every method.</li>
          <li>The graph network and the code reader add small gains that the strict test could not prove; they are labelled "not demonstrated".</li>
          <li>Chances are calibrated on average over many changes, not guaranteed for any single file.</li>
        </ul>
      </Card>

      <Glossary />
      <NextStep to="forecast" label="Predict impact" why="Try it: pick a file and read the explanation for each suggestion." />
    </>
  );
}
