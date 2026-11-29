"""Run inside the configured disposable image, once per explicit test node ID."""

import json
from pathlib import Path
import sys
import time

import coverage
import pytest


def main():
    root = Path.cwd().resolve()
    reports = []

    class Result:
        def pytest_collection_modifyitems(self, config, items):
            dropped = [item for item in items if item.nodeid != sys.argv[1]]
            if dropped:
                config.hook.pytest_deselected(items=dropped)
            items[:] = [item for item in items if item.nodeid == sys.argv[1]]

        def pytest_runtest_logreport(self, report):
            reports.append(
                {
                    "id": report.nodeid,
                    "phase": report.when,
                    "status": report.outcome,
                    "duration": report.duration,
                    "failure": (
                        str(report.longrepr or "")[-1800:] if report.failed else ""
                    ),
                }
            )

    sys.path[:0] = [str(root), str(root / "src")]
    tracker = coverage.Coverage(source=[str(root)], data_file=None)
    start = time.monotonic()
    tracker.start()
    try:
        code = int(
            pytest.main(
                ["-q", "-p", "no:cacheprovider", sys.argv[1]], plugins=[Result()]
            )
        )
    finally:
        tracker.stop()
    data = tracker.get_data()
    lines = {}
    measured = sorted(data.measured_files())
    for name in measured[:300]:
        path = Path(name).resolve()
        if path.is_relative_to(root):
            lines[path.relative_to(root).as_posix()] = sorted(data.lines(name) or [])[
                :3000
            ]
    status = "infrastructure_error"
    if reports and code in (0, 1):
        status = (
            "failed"
            if any(item["status"] == "failed" for item in reports)
            else (
                "skipped"
                if any(item["status"] == "skipped" for item in reports)
                else "passed"
            )
        )
    outcome = {
        "test": sys.argv[1],
        "status": status,
        "pytest_code": code,
        "duration_seconds": time.monotonic() - start,
        "reports": reports[:30],
        "coverage": lines,
        "coverage_files_omitted": max(0, len(measured) - 300),
        "coverage_line_cap": 3000,
    }
    print("NC_V3_CASE:" + json.dumps(outcome, separators=(",", ":")))


if __name__ == "__main__":
    main()
