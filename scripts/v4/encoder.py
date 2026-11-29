"""Lightweight latent-semantic symbol encoder, compared against BM25 localization.

Each definition becomes a bag of identifier sub-tokens from its name (twice),
path and source span (docstring and body identifiers). TF-IDF is reduced with
truncated SVD and fitted once per repository revision; the fitted index is
cached by (repo, revision). No pretrained weights are downloaded.
"""

import re
from time import perf_counter

import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer

DIMENSIONS = 64
TEST_PATH = re.compile(r"(^|/)tests?(/|$)|(^|/)test_[^/]*\.py$|_test\.py$")
_CACHE = {}


def terms(text):
    split = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    return re.findall(r"[a-z0-9]+", split.lower())


def qualified(node):
    return re.sub(r"@\d+(?=::|$)", "", node["id"][len(node["path"]) + 2:])


def candidates(graph, query_terms):
    """The same definition set localize() scores."""
    return [
        node
        for node in graph["nodes"]
        if node["kind"] in ("class", "function", "test")
        and ("test" in query_terms or (node["kind"] != "test" and not TEST_PATH.search(node["path"])))
    ]


class Index:
    def __init__(self, nodes, sources, seed):
        started = perf_counter()
        self.nodes = nodes
        lines = {path: text.splitlines() for path, text in sources.items()}
        documents = []
        for node in nodes:
            name = qualified(node)
            body = lines.get(node["path"], [])[(node.get("start") or 1) - 1:node.get("end") or 0]
            documents.append(" ".join(terms(name) * 2 + terms(node["path"]) + terms("\n".join(body))))
        self.vectorizer = TfidfVectorizer(token_pattern=r"[a-z0-9]+", sublinear_tf=True, min_df=1)
        matrix = self.vectorizer.fit_transform(documents)
        components = max(1, min(DIMENSIONS, matrix.shape[0] - 1, matrix.shape[1] - 1))
        self.svd = TruncatedSVD(components, random_state=seed)
        dense = self.svd.fit_transform(matrix)
        norms = np.linalg.norm(dense, axis=1, keepdims=True)
        self.vectors = dense / np.where(norms == 0, 1, norms)
        self.preparation_seconds = perf_counter() - started

    def rank(self, query):
        started = perf_counter()
        vector = self.svd.transform(self.vectorizer.transform([" ".join(terms(query))]))[0]
        norm = np.linalg.norm(vector)
        scores = self.vectors @ (vector / norm if norm else vector)
        order = sorted(range(len(self.nodes)), key=lambda i: (-scores[i], self.nodes[i]["path"], qualified(self.nodes[i])))
        ranked = [(self.nodes[i]["path"], qualified(self.nodes[i])) for i in order]
        return ranked, perf_counter() - started


def index(repo, revision, with_tests, nodes, sources, seed):
    """Fit once per repository revision and candidate filter, then reuse."""
    key = (repo, revision, with_tests)
    if key not in _CACHE:
        _CACHE[key] = Index(nodes, sources, seed)
        _CACHE[key].cached = False
    else:
        _CACHE[key].cached = True
    return _CACHE[key]


def fuse(*rankings, k=60):
    """Reciprocal-rank fusion; items absent from a ranking get rank len + 1."""
    scores = {}
    for ranking in rankings:
        positions = {item: i + 1 for i, item in enumerate(ranking)}
        missing = len(ranking) + 1
        for item in set().union(*map(set, rankings)):
            scores[item] = scores.get(item, 0) + 1 / (k + positions.get(item, missing))
    return [item for item, _ in sorted(scores.items(), key=lambda pair: (-pair[1], pair[0]))]
