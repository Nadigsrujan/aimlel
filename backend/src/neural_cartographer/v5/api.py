"""FastAPI routes for V5: explainable forecasts, change checks, coupling, research."""

import re
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import service

REPO = r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"


def valid_repo(repo):
    return bool(re.fullmatch(REPO[1:-1], repo)) and not any(part in {".", ".."} for part in repo.split("/"))


class ForecastRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repo: str = Field(pattern=REPO, max_length=200)
    seeds: list[str] = Field(default_factory=list, max_length=20)
    patch: str = Field(default="", max_length=400_000)
    revision: str = Field(default="", pattern=r"^(?:[0-9a-f]{7,40})?$")
    top_k: int = Field(default=10, ge=1, le=50)
    explain_top: int = Field(default=5, ge=0, le=10)
    encoder: Literal["auto", "off"] = "auto"
    alpha: Literal[0.1, 0.2, 0.3, 0.4, 0.5] = 0.2

    @field_validator("repo")
    @classmethod
    def _repo(cls, value):
        if not valid_repo(value):
            raise ValueError("repository must be owner/name")
        return value


def install(core):
    app = core.app

    def run(function, *args, **kwargs):
        try:
            return function(*args, **kwargs)
        except service.Unavailable as exc:
            raise HTTPException(503, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/v5/status")
    def v5_status():
        return service.status()

    @app.post("/api/v5/forecast")
    def v5_forecast(request: ForecastRequest):
        seeds = list(request.seeds)
        if request.patch:
            seeds += service.changed_files_from_patch(request.patch)
        if not seeds:
            raise HTTPException(422, "Give at least one seed file or a unified diff")
        if any(len(s) > 512 or ".." in s.split("/") or s.startswith("/") for s in seeds):
            raise HTTPException(422, "Seed paths must be repository-relative")
        return run(
            service.forecast, request.repo, seeds, request.revision or None,
            request.top_k, request.explain_top, request.encoder == "auto", alpha=request.alpha,
        )

    @app.get("/api/v5/coupling")
    def v5_coupling(repo: str, revision: str = "", limit: int = 25):
        if not valid_repo(repo) or not re.fullmatch(r"(?:[0-9a-f]{7,40})?", revision):
            raise HTTPException(422, "Invalid repository or revision")
        return run(service.hidden_coupling, repo, revision or None, max(1, min(limit, 100)))

    @app.get("/api/v5/research")
    def v5_research():
        return service.research()

    @app.get("/api/v5/data")
    def v5_data():
        from . import datasource

        return run(datasource.summary)

    @app.get("/api/v5/data/example")
    def v5_data_example(repo: str, index: int = 0):
        from . import datasource

        if not valid_repo(repo):
            raise HTTPException(422, "Invalid repository")
        return run(datasource.example, repo, max(0, min(index, 100_000)))

    @app.get("/api/v5/files")
    def v5_files(repo: str, query: str = "", limit: int = 30):
        if not valid_repo(repo):
            raise HTTPException(422, "Invalid repository")
        from .gitdata import resolve, tree

        def listing():
            clone, _ = service.locate(repo)
            files = sorted(tree(clone, resolve(clone, "HEAD")))
            needle = query.lower()
            matches = [f for f in files if needle in f.lower()] if needle else files
            return {"files": matches[: max(1, min(limit, 200))], "total": len(files)}

        return run(listing)
