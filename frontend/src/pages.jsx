// Navigation and the plain-language introduction shown at the top of every page.
import React from "react";
import { Term } from "./components/Explain.jsx";

export const NAV = [
  ["Start here", [
    ["home", "⌂", "Home"],
    ["learn", "?", "Learn the basics"],
  ]],
  ["Predict & explain", [
    ["forecast", "◎", "Predict impact"],
    ["check", "±", "Check a change"],
    ["broke", "⚑", "What broke this?"],
    ["hotspots", "◉", "Risk map"],
    ["coupling", "⇄", "Hidden links"],
  ]],
  ["Explore the code", [
    ["city", "▦", "Code city"],
    ["rehearse", "▶", "Rehearse a change"],
    ["intel", "≋", "Change intelligence"],
    ["evolution", "↻", "History timeline"],
    ["evidence", "✎", "Evidence & AI reading"],
    ["tests", "✓", "Tests to run"],
    ["quick", "⌕", "Quick impact search"],
    ["provenance", "⚙", "Data & run log"],
  ]],
  ["Evidence", [
    ["results", "★", "Results"],
    ["data", "◫", "Data sources"],
    ["archive", "▥", "Earlier studies"],
  ]],
  ["Setup", [
    ["connect", "＋", "Add a repository"],
  ]],
];
export const PAGE_IDS = NAV.flatMap(([, items]) => items.map(([id]) => id));
export const pageLabel = (id) => NAV.flatMap(([g, items]) => items.map((i) => [g, ...i])).find((i) => i[1] === id) || ["", id, "", id];

// Observatory pages driven from the sidebar.
export const OBSERVATORY = {
  city: "Command Deck",
  rehearse: "Impact Lab",
  intel: "Change Intelligence",
  evolution: "Evolution Observatory",
  evidence: "Evidence & Explainability",
  tests: "Test Constellation",
  provenance: "Settings & Provenance",
};
export const FROM_OBSERVATORY = {
  "Command Deck": "city", "Code Metropolis": "city", "Impact Lab": "rehearse", "Change Intelligence": "intel",
  "Evolution Observatory": "evolution", "Evidence & Explainability": "evidence", "Test Constellation": "tests",
  "Settings & Provenance": "provenance",
};

export const V5_MODES = ["forecast", "check", "broke", "hotspots", "coupling"];

/** title, one-line lead, plain explanation, optional "how to use" steps. */
export const PAGE_INFO = {
  forecast: {
    title: "Predict impact",
    lead: "Pick the file(s) you are about to change. The tool lists the other files that will probably need changes too, with a chance and an explanation for each.",
    plain: <>Add one or more files you plan to edit, then press the button. You get a ranked list: the top files are the ones most likely to need an edit as well. The percentage is an honest chance (<Term t="Calibration">calibrated</Term>): 30% means about 3 in 10 such files really change. Click any row to see <b>why</b> it is there.</>,
    steps: ["An example file is already added (for Flask: src/flask/blueprints.py). Keep it, or remove it with × and search for another; you can add several.", "Optionally change how many results to show, the allowed miss rate (it sizes the “files to check” list) and whether the code reader is used.", "Press “Forecast impact”. The first run on a project takes a little longer.", "Read the blast-radius summary, then click the top rows to see why each file is there.", "Scroll down for similar past commits and files you may have forgotten."],
  },
  check: {
    title: "Check a change before you commit",
    lead: "Paste the diff of your change. Every changed Python file becomes a seed, and the tool lists files that probably also need changes but are not in your diff.",
    plain: <>This is a safety net before you commit. Run <code>git diff</code>, paste the output, and the tool asks: “given what you changed, what did you probably forget?” Files already in your diff are never suggested.</>,
    steps: ["A small example diff is already in the box, so you can press the button straight away.", "For your own change: run git diff (or git diff main) in the project and paste the output instead.", "Press “Did this change forget something?” and check the top suggestions and the “often changed in similar past changes” hints."],
  },
  broke: {
    title: "What broke this?",
    lead: "A test or file started failing. Name it (or paste the error trace) and the recent commits are ranked by how likely they caused it.",
    plain: <>This runs the prediction backwards. Instead of “I change file A, what else changes?”, it asks “file B is broken, which recent commit most likely affected it?”. Each commit gets a reason and a link to its diff, and you get the <Term t="git bisect" /> commands to confirm.</>,
    steps: ["An example failing test is already selected (for Flask: tests/test_blueprints.py). Keep it, or search for another file, or paste a stack trace.", "Optionally give the last commit you know was fine, and how many recent commits to examine (30 by default).", "Press “What broke this?”, read the timeline, then open the top suspects and their git bisect commands."],
  },
  hotspots: {
    title: "Risk map: which files have the biggest blast radius?",
    lead: "Measured from history alone: for each file, how many different files have repeatedly changed together with it.",
    plain: <>Some files are “hubs”: whenever they change, many other files change too. These are the riskiest files to edit and the ones that most need tests and careful review. Here they are ranked, and drawn as a 3D city where taller buildings have a bigger <Term t="Blast radius" />.</>,
    steps: ["Press “Map the blast radius”. It needs no input: it reads the whole history of the selected repository.", "Read the table: reach (how many different files changed with it at least twice), typical files per change, commits, and its most frequent partners.", "Press “Show in 3D city” to see the same ranking as building heights."],
  },
  coupling: {
    title: "Hidden links between files",
    lead: "Pairs of files that keep changing together, although no import connects them within two steps.",
    plain: <>If two files always change together but the code never links them, there is a hidden dependency: duplicated logic, a shared format, or an unwritten rule. These are easy to miss in a review, and good candidates for refactoring or a comment. See <Term t="Hidden coupling" />.</>,
    steps: ["Press “Find hidden coupling”. It needs no input.", "Read each pair: how many commits changed both, how reliably one follows the other (both directions), and how long ago they last changed together.", "Pairs that changed together recently and reliably are the most worth a look."],
  },
  city: {
    title: "Code city",
    lead: "The whole project as a 3D city. Each building is a file or code element, grouped into districts by folder.",
    plain: <>Drag to rotate, scroll to zoom, click a building to open its source code. Use the search box to find any file, class or function. After a forecast, predicted files light up in amber, so you can see where a change ripples to. The numbers below count files, code elements and links between them.</>,
    steps: ["An example file is preselected. Press “Forecast <file>” at the top to light up the files likely to change with it.", "Drag, scroll and click buildings; the source of the clicked file opens below.", "Optional: “Show risk terrain” draws each folder as a hill, and the Code MRI shows one file's classes and functions as floors."],
  },
  rehearse: {
    title: "Rehearse a change",
    lead: "“If I edit this file, what else will I probably have to touch?” Pick the file, get a short list.",
    plain: <>Files in a project depend on each other, so one edit often forces others. Before you start, name the file you plan to edit. The tool looks at which files changed together with it in the past and which ones import it, and tells you <b>which files to check</b> and <b>which tests to run</b>. It is only a practice run: no code is touched.</>,
    steps: ["One example is already worked out. Click “Two files together” or “Three files together” to see how it works when you change several files, or choose your own.", "Press “Show what else may need changes”.", "Read step 2: files to check on the left, tests to run on the right, each with the reason. You can stop there; the closed sections below are extra."],
  },
  intel: {
    title: "Change intelligence",
    lead: "“If I rename this function, or make it return something else, who is affected?” Works on single functions, not just files.",
    plain: <>Different edits cause different damage. This page takes one exact edit (which function, and what kind of change) and answers three questions: <b>what code uses it</b> (real links, read from the code), <b>which other files may need changes</b> (a prediction), and <b>which tests to run</b>. Nothing is really edited.</>,
    steps: ["The first example is already worked out. Read its before and after, then its answer.", "Click other examples to see how the kind of edit changes the answer.", "For your own change, open “Or describe your own change”, pick a file, a function and a kind of edit, and press “Forecast change”.", "Optional: “All details” has the diagram, the full ranking and a plan you can download."],
  },
  evolution: {
    title: "History timeline",
    lead: "The project's real Git history, drawn over time. Pick any past commit to see the code as it was.",
    plain: <>Each slab or point is a real commit. Choosing one opens Rehearse a change set to the code as it was just before that commit, so you can replay an old change and, after the forecast, reveal which files it really changed.</>,
    steps: ["Click a commit in the list (only commits that can be replayed are listed).", "On Rehearse a change, press “Show what else may need changes”.", "Press “Reveal what the commit really changed” to compare the forecast with what really happened."],
  },
  evidence: {
    title: "Evidence & AI reading",
    lead: "Every piece of evidence behind a forecast, grouped by kind, with an optional short written summary that cites its sources.",
    plain: <>After a forecast, this page lists the raw evidence for each suggested file: the import path, the past commits that changed both files, and every number the model received. “Explain with verified citations” writes a short summary with a link for each statement. The local option uses fixed templates (no AI model); Groq or Gemini, if configured, only word the evidence and never change the ranking.</>,
    steps: ["An example is already loaded. To use another file, choose it under “File you are changing”.", "Pick a file under “Suggested file to explain” and read its evidence boxes.", "Choose a provider and style and press “Explain with verified citations”."],
  },
  tests: {
    title: "Tests to run",
    lead: "Answers one question: after changing this file, which test files should I run first?",
    plain: <>When you change a file, some tests are far more likely than others to catch a mistake. This page finds the test files tied to your file, either because they changed together in the past or because they reach it through imports, and puts them in order: <b>Run first</b>, <b>Then run</b>, <b>If time allows</b>. Each test shows the reasons in words, and a ready <code>pytest</code> command runs them. Nothing is executed here; you run the command yourself.</>,
    steps: ["The answer for an example file is already shown (for Flask: blueprints.py). To use another file, choose it under “File you are changing” and press “Find tests for this file”.", "Read the answer box and the ordered list; each test lists why it was chosen.", "Copy the pytest command and run it in the project.", "Optional: the map shows which tests import which source files."],
  },
  quick: {
    title: "Quick impact search",
    lead: "The simplest view: one seed file, one ranking method, a ranked list and an import graph.",
    plain: <>A fast, no-frills search using the earlier ranking methods. Scores here are ranking values (higher = more related), <b>not</b> chances. For calibrated chances and explanations use <b>Predict impact</b>.</>,
    steps: ["An example seed file is already selected; pick another from the list if you like.", "Choose a ranking method and how many results to show.", "Press “Find related files”, then click a file to see its evidence."],
  },
  data: {
    title: "Data sources",
    lead: "What the models learned from and were tested on, and how each training example is built, shown on real records.",
    plain: <>All data is public: the Git history and Python source code of 25 open-source projects on GitHub. Nothing private is used and no project code is ever run. Each training example is one real commit: the code is rewound to just before it, one changed file is the starting point, and every other Python file becomes a candidate labelled 1 if the commit really changed it and 0 if not. The page shows the projects and their role, the rules, and real examples you can step through.</>,
    steps: ["Read the totals and the four sources at the top.", "The projects table shows each project's role: training, validation or test.", "Under “Look inside one example”, step through real cached examples; click a row to see the numbers and the text the code model reads."],
  },
  provenance: {
    title: "Data & run log",
    lead: "Exactly which code version, data and model every result came from, plus a log of saved runs.",
    plain: <>Results are only trustworthy if they can be reproduced. This page states the exact code version used, which model the explore pages use and what its scores mean, how the models were tested, what (if anything) is sent to outside services, and a live log of server events.</>,
  },
  archive: {
    title: "Earlier studies",
    lead: "How the design got here: the earlier models, development experiments and checks that came before the final test.",
    plain: <>The project was built in stages. Each stage was tested, and ideas that did not help were dropped. These results are kept for transparency; the final, headline numbers are on the <b>Results</b> page. Every table below has a plain-words reading.</>,
  },
  connect: {
    title: "Add a repository",
    lead: "Index any public GitHub Python repository: its code structure and its Git history.",
    plain: <>Paste a GitHub address. The tool downloads the history, reads every Python file (without running any of the code), and builds the map. After that, every page works on the new project. Flask and the other study projects are already indexed, so this is only needed for a new project.</>,
    steps: ["Paste a public GitHub address, e.g. https://github.com/owner/repository.", "Press “Index repository” and watch progress in the status line at the bottom.", "When it finishes, choose the project in the Repository picker at the top."],
  },
};
