"""SZZ-labelled regressions for evaluating reverse mode.

A query is a bug-fix commit F that edits at least one existing test file and at
least one existing non-test source file:

* failing files (the symptom) = the test files F modified;
* revision = F's first parent (nothing after it is used for ranking);
* culprits = commits that last touched the source lines F removed or changed
  (``git blame -w`` at the parent: the B-SZZ rule), kept only if they fall in
  the candidate window of recent commits before F.

Pure additions are not blamed. SZZ labels are noisy; the report says so.
"""

import random
import re

from neural_cartographer.v5.gitdata import eligible, git

from . import reverse
from .precedents import is_test

FIX = re.compile(r"\b(fix(e[sd])?|bug(s|fix)?|regress(ion)?|broken|crash(es)?)\b", re.I)
HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@", re.M)
SHA_LINE = re.compile(r"^([0-9a-f]{40}) \d+ \d+", re.M)


def fix_commits(history):
    """Indices of non-merge commits whose subject looks like a bug fix and that edit tests and source."""
    rows = []
    for index, (_, changes) in history.changes.items():
        if not FIX.search(history.subjects[index]) or len(history.parents[index]) != 1:
            continue
        modified = [new for status, old, new in changes if status == "M" and eligible(new)]
        tests = [p for p in modified if is_test(p)]
        sources = [p for p in modified if not is_test(p)]
        if tests and sources and len(modified) <= 20:
            rows.append((index, tests, sources))
    rows.sort(key=lambda r: -r[0])
    return rows


def blamed(clone, parent, fix, path):
    """Commits that last touched lines of ``path`` that ``fix`` removed or modified."""
    diff = git(clone, "diff", "-U0", "--no-color", parent, fix, "--", path)
    shas = set()
    for match in HUNK.finditer(diff):
        start, count = int(match.group(1)), int(match.group(2) or 1)
        if count == 0:
            continue  # pure addition: nothing to blame
        out = git(clone, "blame", "-w", "--porcelain", "-L", f"{start},+{count}", parent, "--", path)
        shas.update(SHA_LINE.findall(out))
    return shas


def queries(history, clone, window, per_repository, max_scan=300):
    """Labelled queries, most recent first, capped per repository (at most ``max_scan`` fixes examined)."""
    found = []
    for index, tests, sources in fix_commits(history)[:max_scan]:
        fix = history.shas[index]
        parent = history.parents[index][0]
        if parent not in history.index:
            continue
        candidates = reverse.candidate_commits(history, parent, None, window)
        if len(candidates) < window:
            continue
        candidate_shas = {history.shas[i] for i in candidates}
        culprits = set()
        for path in sources:
            try:
                culprits |= blamed(clone, parent, fix, path)
            except Exception:
                continue
        culprits &= candidate_shas
        if not culprits:
            continue
        touched_target = any(
            set(tests) & set(reverse.commit_files(history, history.index[c])) for c in culprits)
        found.append({"fix": fix, "subject": history.subjects[index], "revision": parent, "targets": tests,
                      "sources": sources, "culprits": sorted(culprits), "culprit_touched_target": touched_target})
        if len(found) >= per_repository:
            break
    return found


ORDERINGS = {
    "recency": lambda r: (r["position"],),
    "direct_then_recency": lambda r: (not r["direct"], r["position"]),
    "prescore": lambda r: (not r["direct"], -r["cheap"], r["position"]),
    # The full ordering is rank()'s own: direct, model chance, pre-score, recency.
    "model": lambda r: (not r["direct"], -(r["chance"] if r["chance"] is not None else -1.0), -r["cheap"], r["position"]),
}


def score(history, rows, culprits):
    """Rank of the first culprit under each ordering (rows from reverse.rank)."""
    out = {}
    culprits = set(culprits)
    for name, key in ORDERINGS.items():
        ordered = sorted(rows, key=key)
        rank = next((i + 1 for i, r in enumerate(ordered) if history.shas[r["index"]] in culprits), None)
        out[name] = rank
    return out


def metrics(ranks):
    ranks = [r for r in ranks]
    n = max(1, len(ranks))
    return {
        "queries": len(ranks),
        "hit_at_1": sum(1 for r in ranks if r and r <= 1) / n,
        "hit_at_3": sum(1 for r in ranks if r and r <= 3) / n,
        "hit_at_5": sum(1 for r in ranks if r and r <= 5) / n,
        "mrr": sum(1 / r for r in ranks if r) / n,
    }


def bootstrap(per_repo_a, per_repo_b, draws=4000, seed=0):
    """Repository-resampled 95% interval for the macro difference a - b."""
    names = sorted(set(per_repo_a) & set(per_repo_b))
    rng = random.Random(seed)
    diffs = []
    for _ in range(draws):
        sample = [rng.choice(names) for _ in names]
        diffs.append(sum(per_repo_a[n] - per_repo_b[n] for n in sample) / len(sample))
    diffs.sort()
    estimate = sum(per_repo_a[n] - per_repo_b[n] for n in names) / max(1, len(names))
    return {"estimate": estimate, "lower": diffs[int(0.025 * draws)], "upper": diffs[int(0.975 * draws) - 1]}
