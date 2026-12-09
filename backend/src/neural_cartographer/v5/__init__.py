"""Neural Cartographer V5: explainable, data-scaled change-impact ranking.

V5 is separately versioned. It never edits or retrains the frozen V1-V4
artifacts. Data (clones and caches) live under ``HOME``; the preregistered
protocol, models and reports live in the project checkout under ``PROJECT``.
Both are the same folder in a normal checkout.
"""

from pathlib import Path

from neural_cartographer.ingest.pipeline import ROOT as HOME

PROJECT = Path(__file__).resolve().parents[4]
VERSION = "v5"
PROTOCOL = PROJECT / "configs/experiments/v5.json"
MODELS = PROJECT / "artifacts/models/v5"
REPORTS = PROJECT / "artifacts/v5"
CACHE = HOME / "data/interim/v5"
RAW = HOME / "data/raw"


def repo_key(repo):
    return repo.replace("/", "__")


def clone_path(repo):
    return RAW / repo_key(repo)
