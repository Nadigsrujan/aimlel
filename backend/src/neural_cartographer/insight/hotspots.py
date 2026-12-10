"""Per-file blast radius measured from history, without choosing a seed.

For every Python file at the revision:

* ``commits``: past commits that changed it;
* ``typical_followers``: mean number of other Python files changed in the same
  commit (commits with more than ``MAX_FILES`` files are skipped as tangled);
* ``reach``: distinct files that changed together with it at least ``MINIMUM`` times;
* ``blast``: ``reach`` scaled to [0, 1] across the repository, for display.
"""

from collections import Counter, defaultdict

from neural_cartographer.v5.features import PastHistory
from neural_cartographer.v5.gitdata import tree

MAX_FILES = 20
MINIMUM = 2


def compute(history, clone, revision, limit=25):
    past = PastHistory(history, revision)
    current = {}
    for path in tree(clone, revision):
        lineage = past.lineage(path)
        if lineage is not None:
            current[lineage] = path
    commits, followers, partners = Counter(), defaultdict(list), defaultdict(Counter)
    for event in past.past_events:
        _, lineages, _ = history.events[event]
        present = [l for l in lineages if l in current]
        for l in present:
            commits[l] += 1
        if len(lineages) > MAX_FILES:
            continue
        for l in present:
            followers[l].append(len(lineages) - 1)
            for other in present:
                if other != l:
                    partners[l][other] += 1
    rows = []
    for lineage, path in current.items():
        counted = followers.get(lineage, [])
        reach = sum(1 for c in partners[lineage].values() if c >= MINIMUM)
        rows.append({
            "path": path, "commits": commits.get(lineage, 0),
            "typical_followers": round(sum(counted) / len(counted), 2) if counted else 0.0,
            "reach": reach,
            "top_partners": [current[o] for o, c in partners[lineage].most_common(3) if c >= MINIMUM],
        })
    maximum = max([r["reach"] for r in rows] + [1])
    for row in rows:
        row["blast"] = round(row["reach"] / maximum, 4)
    rows.sort(key=lambda r: (-r["reach"], -r["typical_followers"], r["path"]))
    return {
        "revision": revision, "files": len(rows), "top": rows[:limit],
        "all": [[r["path"], r["blast"], r["reach"], r["typical_followers"], r["commits"]] for r in rows],
        "definition": f"reach = distinct files that changed together with the file at least {MINIMUM} times; "
                      f"typical followers = mean other Python files per commit (commits over {MAX_FILES} files skipped)",
    }
