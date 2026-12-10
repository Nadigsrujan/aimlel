"""Past commits that made a change similar to the one being planned.

A precedent is a past commit that touched at least one seed file. Commits are
scored by how much of their change overlaps the seeds and the forecast, with
rarely changed files counting more (an inverse document frequency weight),
large commits discounted because they are often tangled, and a mild preference
for recent commits. Only ancestors of ``revision`` are considered.
"""

from collections import Counter
from datetime import datetime, timezone
import math
import re

from neural_cartographer.v5.features import PastHistory
from neural_cartographer.v5.gitdata import git

TANGLED = 10  # commits with more eligible files than this are discounted
YEAR = 365 * 86400.0
TEST = re.compile(r"(^|/)(tests?|testing)(/|$)|(^|/)test_[^/]*$|_tests?\.py$")
MAX_DIFF_BYTES = 24_000
# Repository-wide upkeep (dependency bumps, linters, dropping Python versions) touches
# many files for reasons unrelated to the change being planned, so it is discounted.
UPKEEP = re.compile(
    r"\b(bump|dependenc|requirement|pre-commit|ruff|flake8|mypy|pylint|lint|format|black|isort|typing|type hint|"
    r"end of life|drop support|release|changelog|copyright|licen|typo|whitespace|readme)\w*"
    r"|\bpython ?\d|\bversions?\b|\bdocs?\b|\bci\b", re.I)
UPKEEP_WEIGHT = 0.3


def is_test(path):
    return bool(TEST.search(path))


def _iso(stamp):
    return datetime.fromtimestamp(stamp, tz=timezone.utc).strftime("%Y-%m-%d")


class Index:
    """Lineage-level view of history as of one revision."""

    def __init__(self, history, revision):
        self.history = history
        self.past = PastHistory(history, revision)
        self.total = max(1, len(self.past.past_events))
        self._paths = {}

    def lineage(self, path):
        return self.past.lineage(path)

    def idf(self, lineage):
        n = len(self.past.events_of(lineage))
        return math.log((self.total + 1) / (n + 1)) + 1.0

    def path(self, lineage):
        """Path of ``lineage`` at the inspected revision (None if it no longer exists)."""
        if not self._paths:
            h, position = self.history, self.past.position
            for name in h.path_versions:
                current = h.lineage_at(name, position)
                if current is not None:
                    self._paths[current] = name
            self._paths.setdefault(-1, None)
        return self._paths.get(lineage)

    def commit(self, event):
        index, lineages, size = self.history.events[event]
        h = self.history
        return {
            "sha": h.shas[index], "subject": h.subjects[index], "date": _iso(h.times[index]),
            "time": h.times[index], "author": h.authors[index], "changed_files": size,
            "age_days": round((self.past.now - h.times[index]) / 86400),
        }


def find(history, revision, seeds, predicted=None, k=3):
    """Top ``k`` precedent commits for ``seeds`` with forecast ``predicted`` (path -> chance)."""
    index = Index(history, revision)
    predicted = predicted or {}
    seed_lineages = {l: s for s in seeds if (l := index.lineage(s)) is not None}
    predicted_lineages = {}
    for path, chance in predicted.items():
        lineage = index.lineage(path)
        if lineage is not None and lineage not in seed_lineages:
            predicted_lineages[lineage] = (path, float(chance))
    events = sorted({e for l in seed_lineages for e in index.past.events_of(l)})
    scored = []
    for event in events:
        item, lineages, _ = history.events[event]
        if len(lineages) < 2:
            continue  # the seed alone says nothing about what else changes
        seeds_hit = [l for l in lineages if l in seed_lineages]
        predicted_hit = [l for l in lineages if l in predicted_lineages]
        overlap = sum(index.idf(l) for l in seeds_hit)
        overlap += sum(predicted_lineages[l][1] * index.idf(l) for l in predicted_hit)
        # Share of the commit's Python files that the seeds and forecast explain.
        precision = (len(seeds_hit) + sum(predicted_lineages[l][1] for l in predicted_hit)) / len(lineages)
        score = overlap * precision ** 0.5
        if len(lineages) > TANGLED:
            score *= TANGLED / len(lineages)
        upkeep = bool(UPKEEP.search(history.subjects[item]))
        if upkeep:
            score *= UPKEEP_WEIGHT
        age = max(0.0, index.past.now - history.times[item])
        score *= 0.5 + 0.5 * 0.5 ** (age / YEAR)
        scored.append((score, event, seeds_hit, predicted_hit, lineages, upkeep))
    scored.sort(key=lambda row: (-row[0], -row[1]))
    results = []
    for score, event, seeds_hit, predicted_hit, lineages, upkeep in scored[:k]:
        entry = index.commit(event)
        others = [index.path(l) for l in lineages if l not in seed_lineages and l not in predicted_lineages]
        entry.update({
            "score": round(score, 4),
            "seeds": [seed_lineages[l] for l in seeds_hit],
            "forecast_files": [{"path": predicted_lineages[l][0], "chance": predicted_lineages[l][1]}
                               for l in predicted_hit],
            "other_files": [p for p in others if p],
            "python_files": len(lineages), "upkeep": upkeep,
        })
        results.append(entry)
    return {"revision": revision, "seeds": list(seed_lineages.values()), "candidates": len(scored),
            "precedents": results,
            "method": "past commits touching a seed, scored by rarity-weighted overlap with the seeds and the forecast, "
                      "times the square root of the share of the commit those files explain; commits with more than "
                      f"{TANGLED} Python files and repository upkeep (dependency, lint, version or docs commits) are "
                      "discounted; only ancestors of the revision are used"}


def evidence(history, revision, seed, paths, limit=3):
    """For each path, the past commits where it changed together with ``seed``."""
    index = Index(history, revision)
    seed_lineage = index.lineage(seed)
    seed_events = set(index.past.events_of(seed_lineage)) if seed_lineage is not None else set()
    out = {}
    for path in paths:
        lineage = index.lineage(path)
        if lineage is None:
            out[path] = {"count": 0, "commits": []}
            continue
        shared = sorted(seed_events.intersection(index.past.events_of(lineage)), reverse=True)
        out[path] = {"count": len(shared), "commits": [index.commit(e) for e in shared[:limit]]}
    return out


def details(clone, sha, focus=(), max_bytes=MAX_DIFF_BYTES):
    """All files a commit changed (any type) and a capped diff of the ``focus`` files."""
    if not re.fullmatch(r"[0-9a-f]{7,40}", sha):
        raise ValueError("Invalid commit id")
    header = git(clone, "show", "-s", "--format=%H%x1f%at%x1f%s%x1f%b", sha)
    full, stamp, subject, body = (header.split("\x1f") + ["", "", "", ""])[:4]
    files = []
    for line in git(clone, "show", "--numstat", "-M", "--format=", sha).splitlines():
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        added, removed, path = parts[0], parts[1], parts[-1]
        if "=>" in path:  # rename shown as a/{x => y}/b
            path = re.sub(r"\{[^{}]*=> ([^{}]*)\}", r"\1", path).replace("//", "/")
            path = path.split(" => ")[-1]
        files.append({"path": path, "added": int(added) if added.isdigit() else None,
                      "removed": int(removed) if removed.isdigit() else None, "test": is_test(path)})
    focus = [f for f in focus if any(f == row["path"] for row in files)]
    diff = ""
    if focus:
        diff = git(clone, "show", "-M", "--format=", "-U3", sha, "--", *focus)
    truncated = len(diff.encode("utf-8", "replace")) > max_bytes
    if truncated:
        diff = diff.encode("utf-8", "replace")[:max_bytes].decode("utf-8", "ignore")
    return {"sha": full, "date": _iso(int(stamp or 0)), "subject": subject, "body": body.strip()[:2000],
            "files": files, "tests": [f["path"] for f in files if f["test"]],
            "diff": diff, "diff_files": focus, "diff_truncated": truncated}


def completeness(clone, revision, precedents, changed, minimum=2):
    """Files (any type) that most similar past changes also touched but ``changed`` does not."""
    existing = set(git(clone, "ls-tree", "-r", "--name-only", revision).splitlines())
    changed = set(changed)
    counts, examples = Counter(), {}
    for entry in precedents:
        for row in details(clone, entry["sha"])["files"]:
            path = row["path"]
            if path in changed or path not in existing:
                continue
            counts[path] += 1
            examples.setdefault(path, []).append(entry["sha"][:10])
    total = len(precedents)
    rows = [{"path": p, "count": c, "of": total, "test": is_test(p), "python": p.endswith(".py"), "commits": examples[p]}
            for p, c in counts.most_common() if c >= minimum]
    return rows
