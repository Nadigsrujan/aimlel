"""Persist V3 results separately from legacy Impact Lab scenarios."""

from contextlib import contextmanager
from hashlib import sha256
import json
import sqlite3
from datetime import datetime, timezone


class ScenarioStore:
    def __init__(self, path):
        self.path = path

    @contextmanager
    def open(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=15)
        try:
            with connection:
                connection.execute(
                    "CREATE TABLE IF NOT EXISTS scenarios "
                    "(id TEXT PRIMARY KEY, repo TEXT, revision TEXT, seed TEXT, body TEXT)"
                )
                connection.execute(
                    "CREATE TABLE IF NOT EXISTS reviews "
                    "(scenario TEXT, path TEXT, verdict TEXT, note TEXT, updated TEXT, "
                    "PRIMARY KEY (scenario, path))"
                )
                yield connection
        finally:
            connection.close()

    def save(self, result):
        body = json.dumps(result, sort_keys=True, separators=(",", ":"))
        identifier = sha256(body.encode()).hexdigest()[:24]
        with self.open() as connection:
            connection.execute(
                "INSERT OR IGNORE INTO scenarios VALUES (?, ?, ?, ?, ?)",
                (identifier, result["repo"], result["revision"], result["seed"], body),
            )
        return {"id": identifier, **result}

    def list(self, repo, revision):
        with self.open() as connection:
            rows = connection.execute(
                "SELECT id,seed,body FROM scenarios WHERE repo=? AND revision=? "
                "ORDER BY rowid DESC LIMIT 30",
                (repo, revision),
            ).fetchall()
        return [
            {
                "id": identifier,
                "seed": seed,
                "categories": sorted(
                    {
                        category
                        for event in json.loads(body)["events"]
                        for category in event["categories"]
                    }
                ),
            }
            for identifier, seed, body in rows
        ]

    def get(self, identifier):
        with self.open() as connection:
            row = connection.execute(
                "SELECT body FROM scenarios WHERE id=?", (identifier,)
            ).fetchone()
        return {"id": identifier, **json.loads(row[0])} if row else None

    def review(self, identifier, path, verdict, note):
        with self.open() as connection:
            row = connection.execute(
                "SELECT body FROM scenarios WHERE id=?", (identifier,)
            ).fetchone()
            if row is None:
                return None
            candidates = json.loads(row[0])["candidates"]
            if not any(candidate["path"] == path for candidate in candidates):
                raise ValueError("Review a candidate shown in this saved forecast")
            updated = datetime.now(timezone.utc).isoformat()
            connection.execute(
                "INSERT INTO reviews VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(scenario, path) DO UPDATE SET "
                "verdict=excluded.verdict, note=excluded.note, updated=excluded.updated",
                (identifier, path, verdict, note, updated),
            )
        return {"path": path, "verdict": verdict, "note": note, "updated": updated}

    def reviews(self, identifier):
        with self.open() as connection:
            if not connection.execute(
                "SELECT 1 FROM scenarios WHERE id=?", (identifier,)
            ).fetchone():
                return None
            rows = connection.execute(
                "SELECT path,verdict,note,updated FROM reviews WHERE scenario=? ORDER BY path",
                (identifier,),
            ).fetchall()
        return [dict(zip(("path", "verdict", "note", "updated"), row)) for row in rows]

    def review_counts(self):
        with self.open() as connection:
            rows = connection.execute(
                "SELECT verdict, COUNT(*) FROM reviews GROUP BY verdict"
            ).fetchall()
        return dict(rows)
