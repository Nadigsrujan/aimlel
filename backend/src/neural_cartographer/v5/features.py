"""Past-only candidate features for one seed file at one parent revision.

Every value is computed from the parent snapshot and from commits that are
ancestors of the parent. Labels never enter this module. Features are
grouped into explanation channels (history, ownership, structure, semantic,
graph) so SHAP values and counterfactuals can be reported per channel.
"""

from collections import defaultdict
import math
import re

import numpy as np

DAY = 86400.0
HALF_LIFE_DAYS = 90.0
RECENT_DAYS = 90.0
AUTHOR_WINDOW = 30
NEVER = math.log1p(36500.0)

FEATURES = (
    # history
    ("cochange_count_log", "history"),
    ("cochange_jaccard", "history"),
    ("confidence", "history"),
    ("reverse_confidence", "history"),
    ("lift_log", "history"),
    ("decayed_cochange_log", "history"),
    ("size_discounted_cochange", "history"),
    ("days_since_cochange_log", "history"),
    ("candidate_changes_log", "history"),
    ("candidate_recent_changes_log", "history"),
    ("candidate_age_days_log", "history"),
    ("candidate_days_since_change_log", "history"),
    ("seed_changes_log", "history"),
    # ownership
    ("author_overlap", "ownership"),
    ("candidate_author_count_log", "ownership"),
    # structure
    ("directory_proximity", "structure"),
    ("same_directory", "structure"),
    ("import_proximity", "structure"),
    ("seed_imports_candidate", "structure"),
    ("candidate_imports_seed", "structure"),
    ("candidate_importers_log", "structure"),
    ("candidate_imports_log", "structure"),
    ("test_name_match", "structure"),
    ("candidate_is_test", "structure"),
    ("seed_is_test", "structure"),
    ("candidate_is_init", "structure"),
    ("candidate_lines_log", "structure"),
    # semantic
    ("identifier_overlap", "semantic"),
    ("code_embedding_cosine", "semantic"),
    ("coembed_score", "semantic"),
    ("semantic_missing", "semantic"),
    # graph neural network (stacked, out-of-fold during training)
    ("gnn_score", "graph"),
    ("gnn_rank_percentile", "graph"),
)
NAMES = tuple(name for name, _ in FEATURES)
GROUPS = tuple(group for _, group in FEATURES)
INDEX = {name: i for i, name in enumerate(NAMES)}
CHANNELS = ("history", "ownership", "structure", "semantic", "graph")
TOKEN = re.compile(r"[A-Za-z][a-z]+|[A-Z]+(?![a-z])|\d+")


def columns(group):
    return [i for i, g in enumerate(GROUPS) if g == group]


def is_test(path):
    name = path.rsplit("/", 1)[-1]
    return name.startswith("test_") or name.endswith("_test.py") or "/tests/" in "/" + path or name == "conftest.py"


def stem(path):
    name = path.rsplit("/", 1)[-1][:-3]
    for prefix in ("test_",):
        if name.startswith(prefix):
            name = name[len(prefix):]
    if name.endswith("_test"):
        name = name[:-5]
    return name


def directory_proximity(a, b):
    x, y = a.split("/")[:-1], b.split("/")[:-1]
    shared = 0
    while shared < min(len(x), len(y)) and x[shared] == y[shared]:
        shared += 1
    return shared / max(1, len(x), len(y)) if (x or y) else 1.0


def tokens(info, path):
    words = set()
    for text in [path] + list(info.get("names", [])):
        words.update(t.lower() for t in TOKEN.findall(text) if len(t) > 2)
    return words


class PastHistory:
    """History statistics restricted to ancestors of one parent commit."""

    def __init__(self, history, parent):
        self.history = history
        self.position = history.index[parent]
        self.ancestors = history.ancestors(parent)
        self.now = history.times[self.position]
        events = history.events
        self.past_events = [e for e, item in enumerate(events) if item[0] in self.ancestors]
        self._lineage_cache = {}

    def lineage(self, path):
        return self.history.lineage_at(path, self.position)

    def events_of(self, lineage):
        if lineage is None:
            return []
        cached = self._lineage_cache.get(lineage)
        if cached is None:
            ancestors, events = self.ancestors, self.history.events
            cached = [e for e in self.history.lineage_events.get(lineage, ()) if events[e][0] in ancestors]
            self._lineage_cache[lineage] = cached
        return cached

    def authors(self, lineage):
        h = self.history
        return {h.authors[h.events[e][0]] for e in self.events_of(lineage)[-AUTHOR_WINDOW:]}

    def cochange_graph(self, max_files=20, top=16):
        """Weighted, decayed, size-discounted co-change edges among lineages."""
        h, weights = self.history, defaultdict(float)
        for e in self.past_events:
            index, lineages, _ = h.events[e]
            if len(lineages) < 2 or len(lineages) > max_files:
                continue
            age = max(0.0, (self.now - h.times[index]) / DAY)
            w = 0.5 ** (age / HALF_LIFE_DAYS) / (len(lineages) - 1) + 0.05 / (len(lineages) - 1)
            for i, a in enumerate(lineages):
                for b in lineages[i + 1:]:
                    weights[(a, b)] += w
        neighbors = defaultdict(list)
        for (a, b), w in weights.items():
            neighbors[a].append((w, b))
            neighbors[b].append((w, a))
        kept = set()
        for a, items in neighbors.items():
            for w, b in sorted(items, reverse=True)[:top]:
                kept.add((min(a, b), max(a, b)))
        return {pair: weights[pair] for pair in kept}


def query_features(snapshot, past, seed, candidates, semantic=None):
    """Matrix [len(candidates), len(NAMES)] with graph columns left at zero.

    ``semantic`` optionally maps feature names (code_embedding_cosine,
    coembed_score, semantic_missing) to arrays aligned with ``candidates``.
    """
    h = past.history
    matrix = np.zeros((len(candidates), len(NAMES)), dtype=np.float32)
    seed_lineage = past.lineage(seed)
    seed_events = past.events_of(seed_lineage)
    seed_count = len(seed_events)
    total_events = max(1, len(past.past_events))
    co_count, co_decay, co_discount, co_last = defaultdict(int), defaultdict(float), defaultdict(float), {}
    for e in seed_events:
        index, lineages, _ = h.events[e]
        age = max(0.0, (past.now - h.times[index]) / DAY)
        for lineage in lineages:
            if lineage == seed_lineage:
                continue
            co_count[lineage] += 1
            co_decay[lineage] += 0.5 ** (age / HALF_LIFE_DAYS)
            co_discount[lineage] += 1.0 / max(1, len(lineages) - 1)
            co_last[lineage] = min(co_last.get(lineage, age), age)
    seed_authors = past.authors(seed_lineage)
    hops = snapshot.hops_from(seed)
    seed_out, seed_in = snapshot.out.get(seed, set()), snapshot.into.get(seed, set())
    seed_tokens = tokens(snapshot.parsed.get(seed, {}), seed)
    seed_stem, seed_test = stem(seed), is_test(seed)
    seed_dir = seed.rsplit("/", 1)[0] if "/" in seed else ""
    for row, path in enumerate(candidates):
        lineage = past.lineage(path)
        events = past.events_of(lineage)
        count = len(events)
        c = co_count.get(lineage, 0) if lineage is not None else 0
        times = [h.times[h.events[e][0]] for e in events]
        values = matrix[row]
        values[0] = math.log1p(c)
        values[1] = c / max(1, seed_count + count - c)
        values[2] = c / max(1, seed_count)
        values[3] = c / max(1, count)
        values[4] = math.log1p(c * total_events / max(1, seed_count * count)) if c else 0.0
        values[5] = math.log1p(co_decay.get(lineage, 0.0))
        values[6] = co_discount.get(lineage, 0.0)
        values[7] = math.log1p(co_last[lineage]) if lineage in co_last else NEVER
        values[8] = math.log1p(count)
        values[9] = math.log1p(sum(1 for t in times if past.now - t <= RECENT_DAYS * DAY))
        values[10] = math.log1p(max(0.0, past.now - min(times)) / DAY) if times else 0.0
        values[11] = math.log1p(max(0.0, past.now - max(times)) / DAY) if times else NEVER
        values[12] = math.log1p(seed_count)
        authors = past.authors(lineage) if lineage is not None else set()
        union = seed_authors | authors
        values[13] = len(seed_authors & authors) / len(union) if union else 0.0
        values[14] = math.log1p(len(authors))
        values[15] = directory_proximity(seed, path)
        values[16] = float((path.rsplit("/", 1)[0] if "/" in path else "") == seed_dir)
        values[17] = 1.0 / (1 + hops[path]) if path in hops else 0.0
        values[18] = float(path in seed_out)
        values[19] = float(path in seed_in)
        values[20] = math.log1p(len(snapshot.into.get(path, ())))
        values[21] = math.log1p(len(snapshot.out.get(path, ())))
        candidate_test = is_test(path)
        values[22] = float(candidate_test != seed_test and stem(path) == seed_stem and len(seed_stem) > 1)
        values[23] = float(candidate_test)
        values[24] = float(seed_test)
        values[25] = float(path.endswith("__init__.py"))
        values[26] = math.log1p(snapshot.parsed.get(path, {}).get("lines", 0))
        other = tokens(snapshot.parsed.get(path, {}), path)
        union_tokens = seed_tokens | other
        values[27] = len(seed_tokens & other) / len(union_tokens) if union_tokens else 0.0
    if semantic:
        for name, array in semantic.items():
            matrix[:, INDEX[name]] = array
    else:
        matrix[:, INDEX["semantic_missing"]] = 1.0
    return matrix
