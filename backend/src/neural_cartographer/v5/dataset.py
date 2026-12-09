"""Query sampling and cached per-query feature records for V5.

A record holds everything a model needs for one (commit, seed) query: the
candidate list, the past-only feature matrix, the import and co-change graph
over seed + candidates, and keys for the code-embedding cache. Labels are
stored separately in the record and are never read by feature code.
"""

import concurrent.futures
import hashlib
import json
import pickle
import random
import sqlite3
import threading
import time
import uuid

import numpy as np

from . import CACHE, PROTOCOL, clone_path, repo_key
from .features import PastHistory, query_features
from .gitdata import History, eligible
from .snapshot import Snapshot

RECORD_VERSION = "v5-record-1"


def load_protocol(path=PROTOCOL):
    return json.loads(path.read_text(encoding="utf-8"))


def node_key(path, blob):
    return hashlib.sha1(f"{path}\0{blob}".encode()).hexdigest()


def eligible_queries(history):
    """(commit index, seed, positives) for every eligible commit, oldest first."""
    queries = []
    for index in sorted(history.changes):
        total, changes = history.changes[index]
        if not 2 <= total <= 50 or len(history.parents[index]) != 1:
            continue
        if history.parents[index][0] not in history.index:
            continue
        touched = sorted({old for status, old, _ in changes if status in "MR" and eligible(old)})
        if len(touched) < 2:
            continue
        sha = history.shas[index]
        seed = min(touched, key=lambda p: hashlib.sha256((sha + "\0" + p).encode()).hexdigest())
        queries.append((index, seed, [p for p in touched if p != seed]))
    return queries


def stream_seed(seed, repo, stream):
    return int(hashlib.sha256(f"{seed}:{repo}:{stream}".encode()).hexdigest()[:16], 16)


def sample(history, repo, count, stream, seed, window=None):
    queries = eligible_queries(history)
    if window:
        queries = queries[-window:]
    rng = random.Random(stream_seed(seed, repo, stream))
    picked = rng.sample(queries, min(count, len(queries)))
    return sorted(picked, key=lambda q: history.shas[q[0]])


class TextStore:
    """Per-repository file summaries, keyed by node key, for the encoder."""

    def __init__(self, repo):
        folder = CACHE / "texts"
        folder.mkdir(parents=True, exist_ok=True)
        self.path = folder / f"{repo_key(repo)}.sqlite"
        self.local = threading.local()

    def db(self):
        db = getattr(self.local, "db", None)
        if db is None:
            db = sqlite3.connect(self.path, timeout=120)
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS texts (key TEXT PRIMARY KEY, text TEXT)")
            self.local.db = db
        return db

    def put(self, items):
        if items:
            db = self.db()
            db.executemany("INSERT OR IGNORE INTO texts VALUES (?, ?)", items)
            db.commit()

    def get(self, keys):
        db, found, keys = self.db(), {}, list(keys)
        for start in range(0, len(keys), 500):
            chunk = keys[start:start + 500]
            marks = ",".join("?" * len(chunk))
            for key, text in db.execute(f"SELECT key, text FROM texts WHERE key IN ({marks})", chunk):
                found[key] = text
        return found


def graph_inputs(snapshot, past, nodes):
    """Import and decayed co-change edges over ``nodes`` (seed first)."""
    position = {path: i for i, path in enumerate(nodes)}
    imports = [(position[a], position[b]) for a, b in snapshot.edges if a in position and b in position]
    lineage_node = {}
    for path in nodes:
        lineage = past.lineage(path)
        if lineage is not None:
            lineage_node[lineage] = position[path]
    pairs, weights = [], []
    for (a, b), w in past.cochange_graph().items():
        if a in lineage_node and b in lineage_node:
            pairs.append((lineage_node[a], lineage_node[b]))
            weights.append(w)
    return (
        np.asarray(imports, dtype=np.int32).reshape(-1, 2).T.copy(),
        np.asarray(pairs, dtype=np.int32).reshape(-1, 2).T.copy(),
        np.asarray(weights, dtype=np.float32),
    )


def build(history, repo, parent, seed, positives=None, texts=None, snapshot=None):
    """Feature record for a seed at ``parent``. ``positives`` may be None (inference)."""
    clone = history.clone
    snapshot = snapshot or Snapshot(clone, parent, repo_key(repo))
    if seed not in snapshot.files:
        raise ValueError("Seed file is not an eligible Python file at the parent revision")
    past = PastHistory(history, parent)
    candidates = [path for path in snapshot.paths if path != seed]
    if not candidates:
        raise ValueError("The revision has no other Python files")
    nodes = [seed] + candidates
    imports, cochange, weights = graph_inputs(snapshot, past, nodes)
    keys = [node_key(path, snapshot.files[path][0]) for path in nodes]
    if texts is not None:
        texts.put([(key, snapshot.summary_text(path)) for key, path in zip(keys, nodes)])
    record = {
        "version": RECORD_VERSION,
        "repo": repo,
        "parent": parent,
        "seed": seed,
        "candidates": candidates,
        "features": query_features(snapshot, past, seed, candidates),
        "imports": imports,
        "cochange": cochange,
        "cochange_weight": weights,
        "node_keys": keys,
        "seed_changes": len(past.events_of(past.lineage(seed))),
        "parent_time": past.now,
        "unresolved_imports": snapshot.unresolved,
    }
    if positives is not None:
        wanted = set(positives)
        record["labels"] = np.asarray([path in wanted for path in candidates], dtype=bool)
        record["positives"] = sorted(wanted & set(candidates))
    return record


def record_path(repo, commit):
    return CACHE / "records" / repo_key(repo) / f"{commit}-{RECORD_VERSION}.pkl"


def _build_chunk(repo, items, stream):
    history = History.load(clone_path(repo))
    texts = TextStore(repo)
    done = []
    for index, seed, positives in items:
        commit = history.shas[index]
        path = record_path(repo, commit)
        if path.is_file():
            done.append(str(path))
            continue
        parent = history.parents[index][0]
        try:
            record = build(history, repo, parent, seed, positives, texts)
        except (ValueError, KeyError) as exc:
            print("skip", repo, commit[:10], exc, flush=True)
            continue
        if not record["labels"].any():
            continue
        record.update({"commit": commit, "stream": stream, "subject": history.subjects[index]})
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(uuid.uuid4().hex + ".tmp")
        with temporary.open("wb") as handle:
            pickle.dump(record, handle, protocol=pickle.HIGHEST_PROTOCOL)
        temporary.replace(path)
        done.append(str(path))
    return done


def prepare(plan, workers=6, chunk=10):
    """Build records for ``plan``: list of (repo, stream, sampled queries)."""
    tasks = []
    for repo, stream, queries in plan:
        for start in range(0, len(queries), chunk):
            tasks.append((repo, queries[start:start + chunk], stream))
    started, finished = time.monotonic(), 0
    with concurrent.futures.ProcessPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_build_chunk, *task) for task in tasks]
        for future in concurrent.futures.as_completed(futures):
            future.result()
            finished += 1
            if finished % 10 == 0 or finished == len(futures):
                print(f"chunks {finished}/{len(futures)} {time.monotonic() - started:.0f}s", flush=True)


def development_plan(protocol):
    plan = []
    seed = protocol["seed"]
    dev = protocol["development"]
    for repo in dev["train_repositories"]:
        history = History.load(clone_path(repo))
        plan.append((repo, "train", sample(history, repo, dev["train_queries_per_repository"], "train", seed)))
    for repo in dev["validation_repositories"]:
        history = History.load(clone_path(repo))
        plan.append((repo, "validation", sample(history, repo, dev["validation_queries_per_repository"], "validation", seed)))
    return plan


def load_records(repo, stream_queries, history):
    output = []
    for index, _, _ in stream_queries:
        path = record_path(repo, history.shas[index])
        if path.is_file():
            with path.open("rb") as handle:
                output.append(pickle.load(handle))
    return output
