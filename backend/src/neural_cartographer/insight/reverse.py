"""Reverse mode: which recent commit most likely affected a failing file?

The forward model answers "if I change X, what else needs to change?". Reverse
mode asks it the other way round. For each recent commit, the frozen forecast
is run at that commit's parent with the commit's own files as seeds, and the
calibrated chance that the failing files needed a change is read off:

    implicated(c) = 1 - prod_t (1 - p_t(c))

Commits that touched a failing file directly come first. A cheap pre-score
(historical co-change confidence plus import distance) picks the shortlist the
full model is run on, so the cost stays bounded.
"""

from collections import Counter
import re

from neural_cartographer.v5 import repo_key
from neural_cartographer.v5.features import PastHistory
from neural_cartographer.v5.gitdata import eligible
from neural_cartographer.v5.snapshot import Snapshot

from .precedents import _iso, is_test

TRACE = re.compile(r'File "([^"]+\.py)", line (\d+)|((?:[\w.\-]+[\\/])*[\w.\-]+\.py)(?::(\d+))?')


def targets_from_text(text, files):
    """Repository files named in a stack trace or free text, most specific match first."""
    files = list(files)
    found = []
    for match in TRACE.finditer(text or ""):
        raw = (match.group(1) or match.group(3) or "").replace("\\", "/")
        if not raw:
            continue
        if raw in files:
            hit = raw
        else:
            suffixes = [f for f in files if raw.endswith("/" + f) or f.endswith("/" + raw.lstrip("./"))]
            hit = max(suffixes, key=len) if suffixes else None
        if hit and hit not in found:
            found.append(hit)
    return found


def commit_files(history, index):
    """Eligible paths a commit changed: new names, plus old names of deletions and renames."""
    _, changes = history.changes.get(index, (0, ()))
    paths = []
    for status, old, new in changes:
        for path in ((old,) if status == "D" else (new, old) if status == "R" else (new,)):
            if eligible(path) and path not in paths:
                paths.append(path)
    return paths


def candidate_commits(history, revision, good=None, window=30):
    """Non-merge commits after ``good`` (or the last ``window``) that lead to ``revision``."""
    reachable = history.ancestors(revision)
    excluded = history.ancestors(good) if good else frozenset()
    rows = [i for i in sorted(reachable - excluded, reverse=True) if i in history.changes and history.changes[i][1]]
    return rows[:window]


class Linker:
    """Cheap pre-score: co-change confidence and import distance to the targets."""

    def __init__(self, history, revision, snapshot, targets):
        self.history = history
        self.past = PastHistory(history, revision)
        self.targets = {t: self.past.lineage(t) for t in targets}
        self.hops = {t: snapshot.hops_from(t, limit=3) for t in targets if t in snapshot.files}
        self.together = {t: Counter() for t in targets}
        self.changes = Counter()
        wanted = {l for l in self.targets.values() if l is not None}
        for event in self.past.past_events:
            _, lineages, _ = history.events[event]
            for l in lineages:
                self.changes[l] += 1
            hit = wanted.intersection(lineages)
            if hit:
                for t, tl in self.targets.items():
                    if tl in hit:
                        for l in lineages:
                            if l != tl:
                                self.together[t][l] += 1

    def links(self, index, paths):
        """Evidence that a commit at ``index`` touching ``paths`` reaches each target."""
        rows = []
        for t, tl in self.targets.items():
            for path in paths:
                lineage = self.history.lineage_at(path, index)
                direct = tl is not None and lineage == tl
                confidence = 0.0
                if lineage is not None and not direct and self.changes[lineage]:
                    confidence = self.together[t][lineage] / self.changes[lineage]
                hops = self.hops.get(t, {}).get(path)
                rows.append({"from": path, "to": t, "direct": direct, "cochange": round(confidence, 4), "hops": hops})
        return rows

    @staticmethod
    def cheap(links):
        best = 0.0
        for link in links:
            if link["direct"]:
                return 2.0
            proximity = 0.0 if link["hops"] is None else 1.0 / (1 + link["hops"])
            best = max(best, link["cochange"] + 0.25 * proximity)
        return best


def rank(history, clone, repo, revision, targets, good=None, window=30, shortlist=10, deep=True,
         use_encoder=True, forecast=None):
    """Ranked suspect commits for ``targets`` at ``revision``. ``forecast`` defaults to the frozen model."""
    if forecast is None:
        from neural_cartographer.v5 import service
        forecast = service.forecast
    snapshot = Snapshot(clone, revision, repo_key(repo))
    targets = [t for t in dict.fromkeys(targets) if t]
    if not targets:
        raise ValueError("Name at least one failing file")
    linker = Linker(history, revision, snapshot, targets)
    rows = []
    for position, index in enumerate(candidate_commits(history, revision, good, window)):
        paths = commit_files(history, index)
        links = linker.links(index, paths)
        rows.append({"index": index, "position": position, "paths": paths, "links": links,
                     "direct": any(l["direct"] for l in links), "cheap": linker.cheap(links)})
    indirect = sorted((r for r in rows if not r["direct"]), key=lambda r: (-r["cheap"], r["position"]))
    chosen = {r["index"] for r in indirect[:shortlist]} if deep else set()
    target_lineages = {t: l for t, l in linker.targets.items() if l is not None}
    for row in rows:
        row["chance"], row["model_links"], row["model_note"] = None, [], None
        if row["index"] not in chosen:
            continue
        parents = history.parents[row["index"]]
        if not parents:
            continue
        parent = parents[0]
        try:
            result = forecast(repo, row["paths"], parent, top_k=50, explain_top=0,
                              use_encoder=use_encoder, history=history)
        except ValueError as exc:
            row["model_note"] = str(exc)
            continue
        position = history.index.get(parent)
        missing = 1.0
        for path, p in result.get("scores", [[r["path"], r["probability"]] for r in result["results"]]):
            lineage = history.lineage_at(path, position) if position is not None else None
            for t, tl in target_lineages.items():
                if lineage == tl:
                    missing *= 1 - p
                    row["model_links"].append({"target": t, "as": path, "chance": round(p, 4)})
        row["chance"] = round(1 - missing, 4)
    rows.sort(key=lambda r: (not r["direct"], -(r["chance"] if r["chance"] is not None else -1.0),
                             -r["cheap"], r["position"]))
    return rows


def describe(history, row):
    h, index = history, row["index"]
    if row["direct"]:
        touched = sorted({l["to"] for l in row["links"] if l["direct"]})
        reason = "Changed the failing file directly: " + ", ".join(touched) + "."
    elif row["model_links"]:
        best = max(row["model_links"], key=lambda l: l["chance"])
        reason = (f"The forecast model, run at this commit's parent with its own files as the change, gives "
                  f"{best['target']} a {best['chance']:.0%} chance of needing a change too.")
    else:
        best = max(row["links"], key=lambda l: (l["cochange"], -(l["hops"] or 9)), default=None)
        if best and best["cochange"] > 0:
            reason = (f"{best['from']} has changed together with {best['to']} in "
                      f"{best['cochange']:.0%} of its past commits.")
        elif best and best["hops"] is not None:
            reason = f"{best['from']} is {best['hops']} import step(s) from {best['to']}."
        else:
            reason = "No measured link to the failing files."
    strongest = sorted((l for l in row["links"] if l["direct"] or l["cochange"] > 0 or l["hops"] is not None),
                       key=lambda l: (not l["direct"], -l["cochange"], l["hops"] if l["hops"] is not None else 9))[:4]
    return {
        "sha": h.shas[index], "subject": h.subjects[index], "date": _iso(h.times[index]), "author": h.authors[index],
        "commits_ago": row["position"], "files": row["paths"][:15], "file_count": len(row["paths"]),
        "direct": row["direct"], "chance": row["chance"], "prescore": round(min(row["cheap"], 2.0), 4),
        "reason": reason, "links": strongest, "model_links": row["model_links"], "model_note": row["model_note"],
    }


def report(history, clone, repo, revision, targets, good=None, window=30, shortlist=10, deep=True, use_encoder=True,
           limit=15):
    rows = rank(history, clone, repo, revision, targets, good, window, shortlist, deep, use_encoder)
    suspects = [describe(history, r) for r in rows[:limit]]
    oldest = rows and min(rows, key=lambda r: -r["position"])
    good_ref = good or (history.parents[oldest["index"]][0] if oldest and history.parents[oldest["index"]] else None)
    tests = [t for t in targets if is_test(t)]
    bisect = None
    if good_ref:
        bisect = {"good": good_ref, "bad": revision,
                  "commands": [f"git bisect start {revision[:12]} {good_ref[:12]}"]
                  + ([f"git bisect run python -m pytest -x {' '.join(tests)}"] if tests else ["git bisect good|bad  # after testing each step"])
                  + ["git bisect reset"]}
    return {
        "repo": repo, "revision": revision, "targets": targets, "window": len(rows), "deep": deep,
        "model_runs": sum(1 for r in rows if r["chance"] is not None),
        "suspects": suspects, "bisect": bisect,
        "method": "direct changes to the failing files first, then the frozen forecast model's calibrated chance "
                  "that the failing files needed a change alongside the commit, then co-change and import distance",
        "caveat": "A ranking of where to look, not proof: a commit can break a file through runtime behaviour "
                  "that neither history nor imports record.",
    }
