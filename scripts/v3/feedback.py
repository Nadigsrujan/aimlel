"""Confirmed, rejected and missed feedback on saved V3 forecasts.

Feedback is local reviewer judgement, kept in its own table. It is never
merged into the frozen co-edit labels or used for training, and the error
analysis states this. States:

* confirmed: a shown candidate that the reviewer says the change does affect;
* rejected: a shown candidate that the change does not affect;
* missed: a repository file the change affects that the forecast did not show.
"""

from collections import defaultdict
from datetime import datetime, timezone
import json

STATES = ("confirmed", "rejected", "missed")
SIZE_BUCKETS = ((100, "under 100 files"), (500, "100-499 files"), (None, "500+ files"))


def _size(files):
    if files is None:
        return "unknown size"
    for limit, label in SIZE_BUCKETS:
        if limit is None or files < limit:
            return label


def _table(connection):
    connection.execute(
        "CREATE TABLE IF NOT EXISTS feedback "
        "(scenario TEXT, path TEXT, state TEXT, rank INTEGER, note TEXT, "
        "updated TEXT, PRIMARY KEY (scenario, path))"
    )


class FeedbackStore:
    """Uses the scenario database so feedback always names a saved forecast."""

    def __init__(self, scenarios):
        self.scenarios = scenarios

    def record(self, identifier, path, state, note, exists, files=None):
        if state not in STATES:
            raise ValueError("Unknown feedback state")
        with self.scenarios.open() as connection:
            _table(connection)
            row = connection.execute(
                "SELECT body FROM scenarios WHERE id=?", (identifier,)
            ).fetchone()
            if row is None:
                return None
            body = json.loads(row[0])
            shown = [candidate["path"] for candidate in body["candidates"]]
            if state == "missed":
                if path in shown:
                    raise ValueError("A missed file must be one the forecast did not show")
                if path == body.get("seed"):
                    raise ValueError("The starting file is not a forecast candidate")
                if not exists(body["repo"], body["revision"], path):
                    raise ValueError("The missed file is not in this repository revision")
                rank = None
            else:
                if path not in shown:
                    raise ValueError("Confirm or reject a candidate shown in this forecast")
                rank = shown.index(path) + 1
            updated = datetime.now(timezone.utc).isoformat()
            connection.execute(
                "INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(scenario, path) DO UPDATE SET state=excluded.state, "
                "rank=excluded.rank, note=excluded.note, updated=excluded.updated",
                (identifier, path, state, rank, note, updated),
            )
        return {"scenario": identifier, "path": path, "state": state, "rank": rank,
                "note": note, "updated": updated}

    def remove(self, identifier, path):
        with self.scenarios.open() as connection:
            _table(connection)
            return connection.execute(
                "DELETE FROM feedback WHERE scenario=? AND path=?", (identifier, path)
            ).rowcount > 0

    def rows(self, identifier=None):
        with self.scenarios.open() as connection:
            _table(connection)
            query = (
                "SELECT f.scenario,f.path,f.state,f.rank,f.note,f.updated,s.body "
                "FROM feedback f JOIN scenarios s ON s.id=f.scenario"
            )
            args = ()
            if identifier:
                query += " WHERE f.scenario=?"
                args = (identifier,)
            found = connection.execute(query + " ORDER BY f.updated", args).fetchall()
        result = []
        for scenario, path, state, rank, note, updated, body in found:
            body = json.loads(body)
            result.append(
                {
                    "scenario": scenario,
                    "path": path,
                    "state": state,
                    "rank": rank,
                    "note": note,
                    "updated": updated,
                    "repo": body["repo"],
                    "revision": body["revision"],
                    "mode": (body.get("change") or {}).get("mode") or body.get("mode"),
                    "categories": sorted(
                        {c for event in body.get("events", []) for c in event["categories"]}
                    ) or ["uncategorised"],
                    "shown": len(body["candidates"]),
                }
            )
        return result


def analysis(rows, files_for=lambda repo: None, top_k=5):
    """Group feedback by change category and by repository conditions."""

    def empty():
        return {"confirmed": 0, "rejected": 0, "missed": 0, "confirmed_in_top_k": 0,
                "scenarios": set()}

    groups = {"change category": defaultdict(empty), "repository": defaultdict(empty),
              "repository size": defaultdict(empty)}
    for row in rows:
        keys = {
            "change category": row["categories"],
            "repository": [row["repo"]],
            "repository size": [_size(files_for(row["repo"]))],
        }
        for group, values in keys.items():
            for value in values:
                cell = groups[group][value]
                cell[row["state"]] += 1
                cell["scenarios"].add(row["scenario"])
                if row["state"] == "confirmed" and row["rank"] and row["rank"] <= top_k:
                    cell["confirmed_in_top_k"] += 1

    def finish(cell):
        reviewed = cell["confirmed"] + cell["rejected"]
        relevant = cell["confirmed"] + cell["missed"]
        return {
            "confirmed": cell["confirmed"],
            "rejected": cell["rejected"],
            "missed": cell["missed"],
            "scenarios": len(cell["scenarios"]),
            "reviewed_precision": round(cell["confirmed"] / reviewed, 3) if reviewed else None,
            "reviewed_miss_rate": round(cell["missed"] / relevant, 3) if relevant else None,
            f"confirmed_in_top_{top_k}": cell["confirmed_in_top_k"],
        }

    return {
        "source": "Local reviewer feedback on saved forecasts. Kept apart from the frozen co-edit labels and never used for training.",
        "definitions": {
            "reviewed_precision": "confirmed / (confirmed + rejected) among reviewed shown candidates",
            "reviewed_miss_rate": "missed / (confirmed + missed) among files a reviewer called affected",
        },
        "caution": "Reviewers choose what to review, so these are descriptive rates for error analysis, not unbiased model metrics.",
        "total": len(rows),
        "groups": {
            group: {key: finish(cell) for key, cell in sorted(cells.items())}
            for group, cells in groups.items()
        },
    }
