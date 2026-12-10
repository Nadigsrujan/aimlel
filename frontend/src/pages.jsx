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
    steps: ["Type part of a file name and click it to add it as a seed.", "Press “Forecast impact”. The first run on a project takes a little longer.", "Read the blast-radius summary, then open the top rows to see their reasons.", "Scroll down for similar past commits and files you may have forgotten."],
  },
  check: {
    title: "Check a change before you commit",
    lead: "Paste the diff of your change. Every changed Python file becomes a seed, and the tool lists files that probably also need changes but are not in your diff.",
    plain: <>This is a safety net before you commit. Run <code>git diff</code>, paste the output, and the tool asks: “given what you changed, what did you probably forget?” Files already in your diff are never suggested.</>,
    steps: ["In your project, run git diff (or git diff main) and copy the output.", "Paste it in the box and press the button.", "Check the top suggestions, and the 'often changed in similar past changes' hints."],
  },
  broke: {
    title: "What broke this?",
    lead: "A test or file started failing. Name it (or paste the error trace) and the recent commits are ranked by how likely they caused it.",
    plain: <>This runs the prediction backwards. Instead of “I change file A, what else changes?”, it asks “file B is broken, which recent commit most likely affected it?”. Each commit gets a reason and a link to its diff, and you get the <Term t="git bisect" /> commands to confirm.</>,
    steps: ["Search for the failing test or file, or paste a stack trace.", "Optionally give the last commit you know was fine.", "Press “What broke this?” and open the top suspects."],
  },
  hotspots: {
    title: "Risk map: which files have the biggest blast radius?",
    lead: "Measured from history alone: for each file, how many different files have repeatedly changed together with it.",
    plain: <>Some files are “hubs”: whenever they change, many other files change too. These are the riskiest files to edit and the ones that most need tests and careful review. Here they are ranked, and drawn as a 3D city where taller buildings have a bigger <Term t="Blast radius" />.</>,
  },
  coupling: {
    title: "Hidden links between files",
    lead: "Pairs of files that keep changing together, although no import connects them within two steps.",
    plain: <>If two files always change together but the code never links them, there is a hidden dependency: duplicated logic, a shared format, or an unwritten rule. These are easy to miss in a review, and good candidates for refactoring or a comment. See <Term t="Hidden coupling" />.</>,
  },
  city: {
    title: "Code city",
    lead: "The whole project as a 3D city. Each building is a file or code element, grouped into districts by folder.",
    plain: <>Drag to rotate, scroll to zoom, click a building to open its source code. Use the search box to find any file, class or function. After a forecast, predicted files light up in amber, so you can see where a change ripples to. The numbers below count files, code elements and import links.</>,
  },
  rehearse: {
    title: "Rehearse a change",
    lead: "Try out a change scenario with one or more seed files, compare ranking models, and save scenarios side by side.",
    plain: <>A sandbox for “what if I change these files?”. You can pick several seeds, choose which model ranks the results, and save the scenario to compare with another (for example, two ways of implementing the same feature).</>,
  },
  intel: {
    title: "Change intelligence",
    lead: "Describe or paste a proposed change and get file-level and function-level suggestions, plus tests to run.",
    plain: <>This page goes one level deeper than files: it can point to the functions and classes likely to be affected, and suggest which tests to run first. You can describe the change in words, as an operation, or as a real patch, and export an inspection plan at the end.</>,
  },
  evolution: {
    title: "History timeline",
    lead: "The project's real Git history, drawn over time. Pick any past commit to see the code as it was.",
    plain: <>Each point is a real commit. Choosing one moves the whole app back to the code as it was just before that commit, so you can replay an old change and check whether the tool would have predicted it.</>,
  },
  evidence: {
    title: "Evidence & AI reading",
    lead: "Every piece of evidence behind a forecast, grouped by kind, with an optional written summary from a local or cloud language model.",
    plain: <>After a forecast, this page lists the raw evidence for each suggested file: co-change counts, import paths, similar code. “Ask the Cartographer” writes a short summary in words; it only summarises the evidence shown and is never used for the ranking itself.</>,
  },
  tests: {
    title: "Tests to run",
    lead: "Test files linked to the forecast, ordered so the most relevant run first.",
    plain: <>When you change code you should run the tests most likely to catch a mistake. This page ranks test files by how connected they are to your change, shown as a star map and as a queue.</>,
  },
  quick: {
    title: "Quick impact search",
    lead: "The simplest view: one seed file, one ranking method, a ranked list and an import graph.",
    plain: <>A fast, no-frills search using the earlier ranking methods. Scores here are ranking values (higher = more related), <b>not</b> chances. For calibrated chances and explanations use <b>Predict impact</b>.</>,
  },
  provenance: {
    title: "Data & run log",
    lead: "Exactly which code version, data and model every result came from, plus a log of saved runs.",
    plain: <>Results are only trustworthy if they can be reproduced. This page records the exact revision, model fingerprints and settings behind each saved forecast.</>,
  },
  archive: {
    title: "Earlier studies",
    lead: "How the design got here: the earlier models, development experiments and checks that came before the final test.",
    plain: <>The project was built in stages. Each stage was tested, and ideas that did not help were dropped. These results are kept for transparency; the final, headline numbers are on the <b>Results</b> page. Every table below has a plain-words reading.</>,
  },
  connect: {
    title: "Add a repository",
    lead: "Index any public GitHub Python repository: its code structure and its Git history.",
    plain: <>Paste a GitHub address. The tool downloads the history, reads every Python file (without running any of the code), and builds the map. After that, every page works on the new project.</>,
  },
};
