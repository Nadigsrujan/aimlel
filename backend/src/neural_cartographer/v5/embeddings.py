"""Pinned UniXcoder file-summary embeddings, cached by (path, blob).

UniXcoder (Guo et al., ACL 2022) was pretrained with contrastive code
representation objectives, unlike the masked-LM CodeBERT used by V1. It loads
with the native RoBERTa implementation: no downloaded code is executed.
A file is represented by its path, module docstring line, imported modules
and definition names (``Snapshot.summary_text``), truncated to 256 tokens.
Inference runs under bfloat16 autocast: 1.75x faster on CPU, mean cosine
0.9999 to float32 vectors (measured on 384 django summaries).
"""

import hashlib
import sqlite3
import threading

import numpy as np

from . import CACHE, repo_key

MODEL = "microsoft/unixcoder-base"
REVISION = "5604afdc964f6c53782a6813140ade5216b99006"
MAX_TOKENS = 256
DIMENSION = 768
ENCODER_VERSION = "unixcoder-summary-bf16-v1"

_model_lock = threading.Lock()
_model = None


class EmbeddingStore:
    def __init__(self, repo):
        folder = CACHE / "embeddings"
        folder.mkdir(parents=True, exist_ok=True)
        self.path = folder / f"{repo_key(repo)}-{ENCODER_VERSION}.sqlite"
        self.local = threading.local()

    def db(self):
        db = getattr(self.local, "db", None)
        if db is None:
            db = sqlite3.connect(self.path, timeout=120)
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS vectors (key TEXT PRIMARY KEY, vector BLOB)")
            self.local.db = db
        return db

    def known(self, keys):
        db, keys, found = self.db(), list(keys), set()
        for start in range(0, len(keys), 500):
            chunk = keys[start:start + 500]
            marks = ",".join("?" * len(chunk))
            found.update(k for (k,) in db.execute(f"SELECT key FROM vectors WHERE key IN ({marks})", chunk))
        return found

    def get(self, keys):
        db, keys, found = self.db(), list(keys), {}
        for start in range(0, len(keys), 500):
            chunk = keys[start:start + 500]
            marks = ",".join("?" * len(chunk))
            for key, blob in db.execute(f"SELECT key, vector FROM vectors WHERE key IN ({marks})", chunk):
                found[key] = np.frombuffer(blob, dtype=np.float16).astype(np.float32)
        return found

    def put(self, items):
        db = self.db()
        db.executemany(
            "INSERT OR REPLACE INTO vectors VALUES (?, ?)",
            [(key, np.asarray(vector, dtype=np.float16).tobytes()) for key, vector in items],
        )
        db.commit()


def encoder():
    global _model
    with _model_lock:
        if _model is None:
            import torch
            from transformers import AutoModel, AutoTokenizer

            tokenizer = AutoTokenizer.from_pretrained(MODEL, revision=REVISION)
            model = AutoModel.from_pretrained(MODEL, revision=REVISION).eval()
            _model = (tokenizer, model, torch)
        return _model


def encode(texts, batch_size=32):
    tokenizer, model, torch = encoder()
    output = []
    with torch.inference_mode():
        for start in range(0, len(texts), batch_size):
            batch = tokenizer(
                texts[start:start + batch_size], padding=True, truncation=True,
                max_length=MAX_TOKENS, return_tensors="pt",
            )
            with torch.autocast("cpu", dtype=torch.bfloat16):
                hidden = model(**batch).last_hidden_state.float()
            mask = batch["attention_mask"].unsqueeze(-1).to(hidden.dtype)
            pooled = (hidden * mask).sum(1) / mask.sum(1).clamp_min(1)
            pooled = torch.nn.functional.normalize(pooled, dim=1)
            output.append(pooled.numpy())
    return np.concatenate(output) if output else np.zeros((0, DIMENSION), np.float32)


def text_key(text):
    """Vectors are keyed by summary text: a body-only edit reuses the vector."""
    return hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()


def ensure_texts(repo, texts, batch_size=64, progress=None):
    """Encode every distinct summary text not cached yet, shortest first."""
    store = EmbeddingStore(repo)
    unique = {text_key(t): t for t in texts}
    missing = sorted(set(unique) - store.known(unique), key=lambda k: (len(unique[k]), k))
    for start in range(0, len(missing), 1024):
        chunk = missing[start:start + 1024]
        vectors = encode([unique[k] for k in chunk], batch_size)
        store.put(zip(chunk, vectors))
        if progress:
            progress(start + len(chunk), len(missing))
    return len(missing)


def matrix(repo, node_keys, texts=None):
    """Embeddings aligned with ``node_keys`` and a 0/1 missing indicator.

    ``texts`` maps node keys to summary texts; by default the repository's
    TextStore is read.
    """
    if texts is None:
        from .dataset import TextStore

        texts = TextStore(repo).get(node_keys)
    hashed = {key: text_key(texts[key]) for key in node_keys if key in texts}
    found = EmbeddingStore(repo).get(set(hashed.values()))
    output = np.zeros((len(node_keys), DIMENSION), dtype=np.float32)
    missing = np.ones(len(node_keys), dtype=np.float32)
    for i, key in enumerate(node_keys):
        vector = found.get(hashed.get(key))
        if vector is not None:
            output[i] = vector
            missing[i] = 0.0
    return output, missing
