"""Live V3 extensions over the frozen analysis and catalog handlers."""

from hashlib import sha256
import json

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field
from typing import Annotated, Literal

from . import (
    calibrated,
    changes,
    conditioned,
    demo,
    feedback,
    graphdiff,
    neural,
    patches,
    ranking,
    relations,
    runtime,
    symbols,
    temporal,
)
from .snapshots import Snapshot, python_path
from .scenarios import ScenarioStore


class Intervention(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repo: str = Field(min_length=3, max_length=256)
    seed: str = Field(min_length=1, max_length=4096)
    target: str = Field(default="", pattern=r"^(?:[0-9a-f]{40})?$")
    top_k: int = Field(default=10, ge=1, le=100)
    group: str = Field(pattern=r"^(history|structure)$")


class Location(BaseModel):
    model_config = ConfigDict(extra="forbid")
    repo: str = Field(min_length=3, max_length=256)
    revision: str = Field(default="", pattern=r"^(?:[0-9a-f]{40})?$")


class Intent(Location):
    mode: Literal["intent"]
    intent: str = Field(min_length=3, max_length=3000)


class Hypothesis(Location):
    mode: Literal["hypothesis"]
    path: str = Field(min_length=1, max_length=512)
    symbol: str = Field(min_length=1, max_length=300)
    operations: list[str] = Field(min_length=1, max_length=8)


class SourceChange(Location):
    mode: Literal["source"]
    path: str = Field(min_length=1, max_length=512)
    after: str = Field(max_length=180_000)


class PatchChange(Location):
    mode: Literal["patch"]
    patch: str = Field(min_length=1, max_length=180_000)


ChangeRequest = Annotated[
    Intent | Hypothesis | SourceChange | PatchChange, Field(discriminator="mode")
]


class Scenario(BaseModel):
    model_config = ConfigDict(extra="forbid")
    change: ChangeRequest
    seed: str = Field(default="", max_length=512)
    top_k: int = Field(default=10, ge=1, le=30)
    mask: Literal["none", "history", "relationships", "change"] = "none"
    persist: bool = True


class TemporalRequest(Location):
    seed: str = Field(min_length=1, max_length=512)
    window_days: int = Field(default=365, ge=1, le=3650)
    half_life_days: int = Field(default=90, ge=1, le=1825)


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(min_length=1, max_length=512)
    verdict: Literal["relevant", "unrelated", "unsure"]
    note: str = Field(default="", max_length=500)


class Feedback(BaseModel):
    model_config = ConfigDict(extra="forbid")
    path: str = Field(min_length=1, max_length=512)
    state: Literal["confirmed", "rejected", "missed"]
    note: str = Field(default="", max_length=500)


class NeuralRequest(TemporalRequest):
    candidate: str = Field(min_length=1, max_length=512)


def change_events(core, request):
    snapshot = Snapshot(core, request.repo, request.revision)
    identity = {"repo": request.repo, "revision": snapshot.revision}
    matches = []
    if isinstance(request, Intent):
        matches = changes.localize(snapshot.graph(), request.intent)
        events = [
            changes.ChangeEvent(
                **identity,
                path=row["path"],
                symbol=row["symbol"],
                kind=row["kind"],
                symbol_id=changes.identifier(
                    request.repo, snapshot.revision, row["path"], row["symbol"]
                ),
                categories=changes.intent_categories(request.intent),
                provenance="intent_inferred",
                confidence="inferred",
                unresolved=["The intent does not specify verified source edits."],
                old_span=(
                    (row["start"], row["end"]) if row["start"] and row["end"] else None
                ),
            )
            for row in matches[:1]
        ]
    elif isinstance(request, Hypothesis):
        import ast

        path = python_path(request.path)
        source = snapshot.source(path)
        if set(request.operations) - set(changes.OPERATIONS):
            raise ValueError("Unsupported hypothetical operation")
        definitions, _ = changes.definitions(ast.parse(source))
        if request.symbol not in definitions:
            raise ValueError("Symbol is absent or ambiguous in this revision")
        kind, node = definitions[request.symbol]
        events = [
            changes.ChangeEvent(
                **identity,
                path=path,
                symbol=request.symbol,
                kind=kind,
                symbol_id=changes.identifier(
                    request.repo, snapshot.revision, path, request.symbol
                ),
                categories=list(dict.fromkeys(request.operations)),
                provenance="user_hypothesis",
                confidence="inferred",
                old_span=(node.lineno, node.end_lineno),
                before_sha256=changes.digest(ast.dump(node)),
                unresolved=[
                    "The hypothetical edit does not create replacement source."
                ],
            )
        ]
    elif isinstance(request, SourceChange):
        path = python_path(request.path)
        prior = snapshot.source(path, missing_ok=True)
        events = changes.compare(
            request.repo, snapshot.revision, path, prior or "", request.after
        )
    else:
        events = [
            event
            for path, (before, after) in patches.sources(
                snapshot, request.patch
            ).items()
            for event in changes.compare(
                request.repo, snapshot.revision, path, before, after
            )
        ]
    return snapshot, events, matches


def install(core, replace_get):
    base_analyze = core.analyze
    base_models = core.models
    root = core.ROOT
    scenario_store = ScenarioStore(root / "artifacts/jobs/v3-scenarios.sqlite")
    feedback_store = feedback.FeedbackStore(scenario_store)

    def analyze(
        repo_id,
        seed,
        target=None,
        top_k=10,
        include_evidence=False,
        ranker="path-distance-v1",
    ):
        if ranker == ranking.RANKER:
            return ranking.analyze(base_analyze, root, repo_id, seed, target, top_k)
        return base_analyze(repo_id, seed, target, top_k, include_evidence, ranker)

    def models():
        value = base_models()
        try:
            _, release = ranking.release(root)
        except ValueError as exc:
            value["lambda_mart_v2"] = {"status": "unavailable", "reason": str(exc)}
        else:
            value["rankers"].append(ranking.RANKER)
            value["learned_models_available"] = True
            value["lambda_mart_v2"] = release
        return value

    core.analyze = analyze
    replace_get(base_models, models)
    core.models = models
    runtime.install(core)

    @core.app.post("/api/v3/neural")
    def trace(request: NeuralRequest):
        from neural_cartographer.candidates.ranking import add_evidence, rank
        from neural_cartographer.graph.relations import enrich_relations

        try:
            snapshot = Snapshot(core, request.repo, request.revision)
            seed, candidate = python_path(request.seed), python_path(request.candidate)
            graph, _ = enrich_relations(
                snapshot.repo, snapshot.revision, snapshot.graph()
            )
            pool = rank(
                [node["path"] for node in graph["nodes"] if node["kind"] == "file"],
                seed,
            )
            result = add_evidence(
                {
                    "graph": graph,
                    "graph_revision": snapshot.revision,
                    "repo": snapshot.repo,
                    "seed": seed,
                    "candidates": pool,
                },
                snapshot.clone,
                snapshot.entry,
            )
            return neural.inspect(result, candidate)
        except (ValueError, FileNotFoundError, ImportError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @core.app.post("/api/v3/changes")
    def classify(request: ChangeRequest):
        try:
            snapshot, events, matches = change_events(core, request)
        except (ValueError, SyntaxError, UnicodeError) as exc:
            raise HTTPException(422, str(exc)) from exc
        return {
            "schema_version": "change-analysis-v1",
            "revision": snapshot.revision,
            "mode": request.mode,
            "events": events,
            "matches": matches,
            "source_applied": False,
        }

    @core.app.get("/api/v3/demo")
    def guided_demo():
        return demo.describe(root, core.serve.load_manifests())

    @core.app.post("/api/v3/graph-diff")
    def graph_diff(request: PatchChange):
        import subprocess

        try:
            snapshot = Snapshot(core, request.repo, request.revision)

            def clone_status():
                return subprocess.run(
                    ["git", "-C", str(snapshot.clone), "status", "--porcelain=v1"],
                    capture_output=True,
                    timeout=30,
                ).stdout + subprocess.run(
                    ["git", "-C", str(snapshot.clone), "rev-parse", "HEAD"],
                    capture_output=True,
                    timeout=30,
                ).stdout

            return graphdiff.diff(snapshot, request.patch, clone_status)
        except patches.PatchError as exc:
            raise HTTPException(422, {"code": exc.code, "message": str(exc)}) from exc
        except (ValueError, SyntaxError, UnicodeError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @core.app.post("/api/v3/temporal")
    def temporal_features(request: TemporalRequest):
        try:
            snapshot = Snapshot(core, request.repo, request.revision)
            seed = python_path(request.seed)
            snapshot.source(seed)
            features = temporal.features(
                snapshot, {seed}, request.window_days, request.half_life_days
            )
        except (ValueError, SyntaxError, UnicodeError) as exc:
            raise HTTPException(422, str(exc)) from exc
        rows = sorted(
            features.pop("rows").items(),
            key=lambda row: (-row[1]["decayed_cochange"], row[0]),
        )
        return {
            "revision": snapshot.revision,
            **features,
            "rows": [{"path": path, **value} for path, value in rows[:100]],
        }

    @core.app.post("/api/v3/propagation")
    def propagate(request: ChangeRequest):
        try:
            snapshot, events, _ = change_events(core, request)
            graph = relations.build(
                snapshot, snapshot.graph(), {event.path for event in events}
            )
            view = relations.propagation(
                graph, [event.symbol_id for event in events if event.symbol]
            )
        except (ValueError, SyntaxError, UnicodeError) as exc:
            raise HTTPException(422, str(exc)) from exc
        return {
            "revision": snapshot.revision,
            "mode": "static traversal",
            "events": events,
            **view,
        }

    @core.app.post("/api/v3/scenarios")
    def scenario(request: Scenario):
        try:
            snapshot, events, matches = change_events(core, request.change)
            available = {e.path for e in events}
            seed = (
                python_path(request.seed)
                if request.seed
                else (events[0].path if events else None)
            )
            if seed not in available:
                raise ValueError(
                    "Select a starting file identified in the change analysis"
                )
            snapshot.source(seed)
            learned, report = conditioned.bundle(root)
            frozen, frozen_meta = ranking.release(root)
            symbol_graph = relations.build(snapshot, snapshot.graph(), {seed})
            rows, vectors, graph, history, tests = conditioned.inputs(
                snapshot, seed, events, symbol_graph
            )
        except (ValueError, FileNotFoundError, SyntaxError, UnicodeError) as exc:
            raise HTTPException(422, str(exc)) from exc
        rankings = conditioned.forecast(
            rows, vectors, learned, len(rows), explain_limit=request.top_k
        )
        selected = rankings[: request.top_k]
        baseline = sorted(
            (
                {**row, "score": score}
                for row, score in zip(rows, ranking.scores(rows, frozen))
            ),
            key=lambda row: (-row["score"], row["path"]),
        )
        try:
            symbol_model, symbol_report = symbols.bundle(root)
        except (FileNotFoundError, ValueError) as exc:
            symbol_ranking = {"status": "unavailable", "reason": str(exc)}
        else:
            nodes, inputs = symbols.inputs(
                symbol_graph,
                graph,
                history,
                seed,
                events,
                [row["path"] for row in baseline],
                tests,
            )
            symbol_ranking = {
                "status": symbol_report["status"],
                "ranker": symbol_report["ranker"],
                "feature_schema": symbol_report["feature_schema"],
                "model_sha256": symbol_report["model_sha256"],
                "candidate_count": len(nodes),
                "files_scanned": symbol_graph["files_scanned"],
                "eligible_files": symbol_graph["eligible_files"],
                "candidates": symbols.forecast(
                    nodes, inputs, symbol_model, request.top_k
                ),
            }
        mask = tuple(
            name
            for name in conditioned.TREE_FEATURES
            if (
                (
                    request.mask == "history"
                    and (
                        name in ranking.HISTORY
                        or name.startswith("temporal_")
                        or name
                        in {
                            "recent_change_count",
                            "changes_in_history",
                            "behavior_x_temporal",
                        }
                    )
                )
                or (
                    request.mask == "relationships"
                    and name
                    in {
                        "symbol_graph_proximity",
                        "direct_caller_count",
                        "direct_inheritance_count",
                        "interface_x_callers",
                        "inheritance_x_hierarchy",
                    }
                )
                or (
                    request.mask == "change"
                    and (
                        "_x_" in name
                        or name
                        in {
                            "event_magnitude_log",
                            "changed_symbols",
                            "interface_change",
                            "behavior_change",
                            "inheritance_change",
                            "dependency_change",
                        }
                    )
                )
            )
        )
        alternative = (
            conditioned.forecast(rows, vectors, learned, request.top_k, mask)
            if mask
            else []
        )
        result = {
            "schema_version": "change-scenario-v1",
            "repo": snapshot.repo,
            "revision": snapshot.revision,
            "seed": seed,
            "events": [event.model_dump(mode="json") for event in events],
            "matches": matches,
            "candidate_count": len(rows),
            "source_applied": False,
            "score_is_probability": False,
            "patch_sha256": (
                sha256(request.change.patch.encode()).hexdigest()
                if isinstance(request.change, PatchChange)
                else None
            ),
            "model": {
                key: report[key]
                for key in (
                    "ranker",
                    "status",
                    "feature_schema",
                    "feature_order",
                    "model_sha256",
                )
            },
            "baseline_model": frozen_meta,
            "baseline": baseline[: request.top_k],
            "candidates": [
                {**row, "temporal": history["rows"].get(row["path"])}
                for row in selected
            ],
            "symbols": [node for node in graph["nodes"] if node["depth"] > 0],
            "symbol_ranking": symbol_ranking,
            "propagation": graph,
            "test_files": [row for row in rankings if row["path"] in tests][:5],
            "test_evidence": "These suggestions rank test files. Experimental Verification measures coverage and outcomes for selected individual tests.",
            "intervention": (
                {
                    "kind": "inference_time_zero_mask",
                    "features": mask,
                    "candidates": alternative,
                }
                if mask
                else None
            ),
        }
        # Candidates carry unmasked scores; masked ones stay under "intervention".
        result["calibration"] = calibrated.attach(result["candidates"], root)
        return scenario_store.save(result) if request.persist else result

    @core.app.get("/api/v3/scenarios")
    def saved_scenarios(repo: str, revision: str):
        return scenario_store.list(repo, revision)

    @core.app.get("/api/v3/scenarios/{identifier}")
    def saved_scenario(identifier: str):
        saved = scenario_store.get(identifier)
        if saved is None:
            raise HTTPException(404, "Saved V3 scenario unavailable")
        return saved

    @core.app.get("/api/v3/scenarios/{identifier}/reviews")
    def scenario_reviews(identifier: str):
        reviews = scenario_store.reviews(identifier)
        if reviews is None:
            raise HTTPException(404, "Saved V3 scenario unavailable")
        return reviews

    @core.app.post("/api/v3/scenarios/{identifier}/reviews")
    def review_candidate(identifier: str, request: Review):
        try:
            reviewed = scenario_store.review(
                identifier, python_path(request.path), request.verdict, request.note
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if reviewed is None:
            raise HTTPException(404, "Saved V3 scenario unavailable")
        return reviewed

    @core.app.get("/api/v3/research/reviews")
    def research_reviews():
        return {
            "source": "manual reviews of shown candidates in saved local forecasts",
            "counts": scenario_store.review_counts(),
        }

    def exists(repo, revision, path):
        try:
            return Snapshot(core, repo, revision).source(path, missing_ok=True) is not None
        except (ValueError, KeyError):
            return False

    @core.app.post("/api/v3/scenarios/{identifier}/feedback")
    def give_feedback(identifier: str, request: Feedback):
        try:
            recorded = feedback_store.record(
                identifier, python_path(request.path), request.state, request.note, exists
            )
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        if recorded is None:
            raise HTTPException(404, "Saved V3 scenario unavailable")
        return recorded

    @core.app.get("/api/v3/scenarios/{identifier}/feedback")
    def scenario_feedback(identifier: str):
        if scenario_store.get(identifier) is None:
            raise HTTPException(404, "Saved V3 scenario unavailable")
        return feedback_store.rows(identifier)

    @core.app.delete("/api/v3/scenarios/{identifier}/feedback")
    def withdraw_feedback(identifier: str, path: str):
        if not feedback_store.remove(identifier, python_path(path)):
            raise HTTPException(404, "No feedback recorded for that file")
        return {"scenario": identifier, "path": path, "removed": True}

    @core.app.get("/api/v3/research/feedback")
    def research_feedback(top_k: int = 5):
        sizes = {}

        def files_for(repo):
            if repo not in sizes:
                try:
                    graph = Snapshot(core, repo).graph()
                    sizes[repo] = sum(1 for n in graph["nodes"] if n["kind"] == "file")
                except (ValueError, KeyError, FileNotFoundError):
                    sizes[repo] = None
            return sizes[repo]

        return feedback.analysis(feedback_store.rows(), files_for, max(1, min(top_k, 30)))

    @core.app.get("/api/v3/research/pilot")
    def research_pilot():
        path = root / "artifacts/v3/pilot.json"
        if not path.is_file():
            return {"status": "pilot artifact unavailable"}
        return json.loads(path.read_text(encoding="utf-8"))

    @core.app.get("/api/v3/research/symbols")
    def research_symbols():
        try:
            _, report = symbols.bundle(root)
        except (FileNotFoundError, ValueError) as exc:
            return {"status": "symbol ranking pilot unavailable", "reason": str(exc)}
        return report

    @core.app.get("/api/v3/research/holdout")
    def research_holdout():
        path = root / "artifacts/v3/holdout.json"
        freeze = root / "artifacts/v3/holdout-freeze.json"
        if not path.is_file() or not freeze.is_file():
            return {"status": "No completed V3 holdout report"}
        report = json.loads(path.read_bytes())
        if report["freeze_sha256"] != sha256(freeze.read_bytes()).hexdigest():
            raise HTTPException(409, "The held-out report and freeze do not match")
        return {key: value for key, value in report.items() if key != "queries"} | {
            "queries": len(report["queries"])
        }

    @core.app.get("/api/v3/research/runtime-fixture")
    def research_runtime_fixture():
        path = root / "artifacts/v3/runtime-fixture.json"
        if not path.is_file():
            return {"status": "No recorded fixture execution"}
        report = json.loads(path.read_bytes())
        observed = report["verification"]
        return {
            "status": "recorded isolated fixture execution",
            "revision": observed["revision"],
            "outcomes": observed["outcomes"],
            "plan": report["plan"],
        }

    @core.app.get("/api/v3/research/runtime-live")
    def research_runtime_live():
        path = root / "artifacts/v3/runtime-live.json"
        if not path.is_file():
            return {"status": "No live retry and ordering run recorded"}
        report = json.loads(path.read_bytes())
        extended = report.get("extended") or {}
        return {
            "status": "live Docker run of the authored fixture with two approved retries",
            "repo": report["repo"],
            "patch_sha256": report["patch_sha256"],
            "outcomes": report["verification"]["outcomes"],
            "failure_classes": report["verification"].get("failure_classes"),
            "retries": [
                {key: row[key] for key in ("attempt", "seconds")} for row in extended.get("retries", [])
            ],
            "stability": extended.get("stability"),
            "orderings": extended.get("orderings"),
            "bases": extended.get("bases"),
        }

    @core.app.get("/api/v3/research/performance")
    def research_performance():
        path = root / "artifacts/v3/performance.json"
        if not path.is_file():
            return {"status": "No performance measurement recorded"}
        return json.loads(path.read_bytes())

    @core.app.get("/api/v3/research/v4")
    def research_v4():
        report = root / "artifacts/v4/report.json"
        freeze = root / "artifacts/v4/freeze.json"
        if not freeze.is_file():
            return {"status": "V4 experiments are not preregistered"}
        if not report.is_file():
            return {"status": "V4 experiments are preregistered and not yet reported"}
        value = json.loads(report.read_bytes())
        normalised = sha256(freeze.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
        if value["freeze_sha256"] not in (normalised, sha256(freeze.read_bytes()).hexdigest()):
            return {"status": "The V4 report does not match its freeze"}
        value.pop("queries", None)
        return value

    @core.app.get("/api/v3/research/v2")
    def research_v2():
        path = root / "artifacts/reports/v2-final.json"
        if not path.is_file():
            raise HTTPException(404, "No frozen v2 evaluation is available")
        report = json.loads(path.read_text(encoding="utf-8"))
        return {
            key: report[key]
            for key in (
                "status",
                "choice",
                "macro",
                "per_repository",
                "pre_registered_gate",
                "pinned_revisions",
                "freeze_sha256",
            )
        } | {"queries": len(report["queries"])}

    @core.app.post("/api/v3/counterfactual")
    def counterfactual(request: Intervention):
        if request.repo not in core.serve.load_manifests():
            raise HTTPException(404, "Repository unavailable")
        try:
            model, metadata = ranking.release(root)
            result, _ = ranking.prepare(
                base_analyze, root, request.repo, request.seed, request.target or None
            )
        except (ValueError, FileNotFoundError) as exc:
            raise HTTPException(422, str(exc)) from exc
        rows = result["candidates"]
        masked = ranking.HISTORY if request.group == "history" else ranking.STRUCTURE
        paths = [row["path"] for row in rows]
        baseline = dict(zip(paths, ranking.scores(rows, model)))
        alternative = dict(zip(paths, ranking.scores(rows, model, masked)))
        original = sorted(paths, key=lambda path: (-baseline[path], path))
        modified = sorted(paths, key=lambda path: (-alternative[path], path))
        positions = {path: i for i, path in enumerate(original, 1)}
        intervened = {path: i for i, path in enumerate(modified, 1)}
        displayed = dict.fromkeys(original[: request.top_k] + modified[: request.top_k])
        return {
            "schema_version": 1,
            "revision": result["graph_revision"],
            "seed": request.seed,
            "model": metadata,
            "intervention": {"kind": "inference_time_zero_mask", "features": masked},
            "rows": [
                {
                    "path": path,
                    "original_rank": positions[path],
                    "modified_rank": intervened[path],
                    "original_score": baseline[path],
                    "modified_score": alternative[path],
                }
                for path in displayed
            ],
        }
