"""FastAPI routes: past examples, completeness hints, hotspots and reverse mode."""

import re

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator

from neural_cartographer.v5 import service
from neural_cartographer.v5.api import REPO, valid_repo
from neural_cartographer.v5.gitdata import resolve, tree

from . import hotspots, precedents, reverse

SHA = r"^(?:[0-9a-f]{7,40})?$"


def safe_paths(paths):
    if any(len(p) > 512 or ".." in p.split("/") or p.startswith("/") for p in paths):
        raise HTTPException(422, "Paths must be repository-relative")
    return paths


class Repo(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repo: str = Field(pattern=REPO, max_length=200)
    revision: str = Field(default="", pattern=SHA)

    @field_validator("repo")
    @classmethod
    def _repo(cls, value):
        if not valid_repo(value):
            raise ValueError("repository must be owner/name")
        return value


class PrecedentRequest(Repo):
    seeds: list[str] = Field(min_length=1, max_length=20)
    predicted: dict[str, float] = Field(default_factory=dict, max_length=100)
    changed: list[str] = Field(default_factory=list, max_length=200)
    k: int = Field(default=3, ge=1, le=10)


class SuspectRequest(Repo):
    targets: list[str] = Field(default_factory=list, max_length=20)
    trace: str = Field(default="", max_length=50_000)
    good: str = Field(default="", pattern=SHA)
    window: int = Field(default=30, ge=2, le=200)
    shortlist: int = Field(default=8, ge=0, le=30)
    deep: bool = True


def install(core):
    app = core.app

    def run(function, *args, **kwargs):
        try:
            return function(*args, **kwargs)
        except service.Unavailable as exc:
            raise HTTPException(503, str(exc)) from exc
        except (ValueError, KeyError) as exc:
            raise HTTPException(422, str(exc)) from exc

    def context(repo, revision):
        clone, repo = service.locate(repo)
        revision = resolve(clone, revision or "HEAD")
        return clone, repo, revision, service.history_for(clone, revision)

    @app.post("/api/insight/precedents")
    def insight_precedents(request: PrecedentRequest):
        safe_paths(request.seeds + list(request.predicted) + request.changed)

        def work():
            clone, repo, revision, history = context(request.repo, request.revision)
            found = precedents.find(history, revision, request.seeds, request.predicted, max(request.k, 5))
            shown = found["precedents"][: request.k]
            for entry in shown:
                info = precedents.details(clone, entry["sha"])
                entry["all_files"] = info["files"]
                entry["tests"] = info["tests"]
            changed = request.changed or request.seeds
            hints = precedents.completeness(clone, revision, found["precedents"], changed) if found["precedents"] else []
            evidence = {seed: precedents.evidence(history, revision, seed, list(request.predicted)[:15])
                        for seed in found["seeds"]}
            return {**found, "precedents": shown, "considered_for_hints": len(found["precedents"]),
                    "completeness": hints, "evidence": evidence, "repo": repo}

        return run(work)

    @app.get("/api/insight/commit")
    def insight_commit(repo: str, sha: str, focus: str = ""):
        if not valid_repo(repo) or not re.fullmatch(r"[0-9a-f]{7,40}", sha):
            raise HTTPException(422, "Invalid repository or commit")
        paths = safe_paths([p for p in focus.split(",") if p][:10])
        return run(lambda: precedents.details(service.locate(repo)[0], sha, paths))

    @app.get("/api/insight/hotspots")
    def insight_hotspots(repo: str, revision: str = "", limit: int = 25):
        if not valid_repo(repo) or not re.fullmatch(SHA[1:-1], revision):
            raise HTTPException(422, "Invalid repository or revision")

        def work():
            clone, name, rev, history = context(repo, revision)
            return {"repo": name, **hotspots.compute(history, clone, rev, max(1, min(limit, 100)))}

        return run(work)

    @app.post("/api/insight/suspects")
    def insight_suspects(request: SuspectRequest):
        safe_paths(request.targets)

        def work():
            clone, repo, revision, history = context(request.repo, request.revision)
            targets = list(request.targets)
            if request.trace:
                files = tree(clone, revision)
                targets += [t for t in reverse.targets_from_text(request.trace, files) if t not in targets]
            if not targets:
                raise ValueError("Name a failing file or paste a stack trace that mentions one")
            good = resolve(clone, request.good) if request.good else None
            if good and history.index.get(good) is None:
                raise ValueError("The known-good commit is not in this repository's history")
            return reverse.report(history, clone, repo, revision, targets, good, request.window,
                                  request.shortlist, request.deep)

        return run(work)
