"""Ancestor-only temporal features with an explicit commit timestamp cutoff."""

from collections import defaultdict
import math

from neural_cartographer.features.history import past_events
from neural_cartographer.ingest.pipeline import git


def features(snapshot, seeds, window_days=365, half_life_days=90):
    cutoff = int(git(snapshot.clone, "show", "-s", "--format=%ct", snapshot.revision))
    history = snapshot.processed / "events.jsonl"
    if not history.is_file():
        return {"status": "unavailable", "cutoff": cutoff, "rows": {}}
    counts = defaultdict(int)
    recent = defaultdict(int)
    times = defaultdict(list)
    overlap = defaultdict(int)
    decayed = defaultdict(float)
    seed_count = 0
    for event in past_events(snapshot.clone, snapshot.revision, history):
        timestamp = event["timestamp"]
        age = max(0, (cutoff - timestamp) / 86_400)
        paths = {row["path"] for row in event["changes"] if row["status"] == "M"}
        contains_seed = bool(seeds & paths)
        seed_count += contains_seed
        weight = math.exp(-math.log(2) * age / half_life_days)
        for path in paths:
            counts[path] += 1
            times[path].append(age)
            recent[path] += age <= window_days
            if contains_seed and path not in seeds:
                overlap[path] += 1
                decayed[path] += weight if age <= window_days else 0
    rows = {}
    for path, count in counts.items():
        ages = sorted(times[path])
        rows[path] = {
            "recent_changes": recent[path],
            "total_changes": count,
            "recent_fraction": recent[path] / count,
            "last_change_age_days": ages[0],
            "first_observed_change_age_days": ages[-1],
            "change_bursts": sum(
                right - left <= 7 for left, right in zip(ages, ages[1:])
            ),
            "cochange_jaccard": overlap[path]
            / max(1, count + seed_count - overlap[path]),
            "decayed_cochange": decayed[path],
        }
    return {
        "status": "observed_git_history",
        "cutoff": cutoff,
        "window_days": window_days,
        "half_life_days": half_life_days,
        "rows": rows,
    }
