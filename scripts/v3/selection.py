"""Test selection evidence from measured runs: line sets, outcome classes,
repeated-run stability and test-ordering comparisons.

Everything here is a pure function of recorded observations. Nothing is
predicted: there is no learned failure model, by design, until enough
genuine regression runs exist to train and hold one out.
"""

from difflib import SequenceMatcher
import random

# Where a set of changed lines comes from. Kept in every plan so a reader can
# tell measured evidence from context.
BASES = {
    "parent": "Deleted or replaced parent lines, measured by the baseline run's coverage",
    "context": "Parent lines adjacent to inserted code; pre-change context, not the new lines themselves",
    "patched": "Inserted or replaced lines in the patched source, measured by the patched run's coverage",
}


def line_sets(changes):
    """Return parent, context and patched line sets for ``(path, before, after)``.

    ``after`` is ``None`` for deleted files, which then have no patched lines.
    """
    parent, context, patched = set(), set(), set()
    for path, before, after in changes:
        old, new = before.splitlines(), (after or "").splitlines()
        for tag, i1, i2, j1, j2 in SequenceMatcher(None, old, new, autojunk=False).get_opcodes():
            if tag in ("replace", "delete"):
                parent.update((path, line + 1) for line in range(i1, i2))
            if tag == "insert":
                # The parent lines around the insertion point, when they exist.
                context.update(
                    (path, line) for line in (i1, i1 + 1) if 1 <= line <= len(old)
                )
            if tag in ("replace", "insert") and after is not None:
                patched.update((path, line + 1) for line in range(j1, j2))
    return {"parent": parent, "context": context, "patched": patched}


def failure_class(row):
    """Classify one recorded test case from the evidence the runner kept."""
    status = row.get("status")
    if status == "passed":
        return "passed"
    if status == "skipped":
        return "skipped"
    if status == "timeout":
        return "timeout"
    if status == "infrastructure_error":
        return "infrastructure"
    reports = row.get("reports") or []
    failed = [item for item in reports if item.get("status") == "failed"]
    if not failed:
        return "unclassified"
    phase = failed[0].get("phase")
    if phase == "setup":
        return "setup"
    if phase == "teardown":
        return "teardown"
    text = failed[0].get("failure", "")
    if "AssertionError" in text or "\nE       assert " in text or text.lstrip().startswith("assert "):
        return "assertion"
    return "exception"


def classes(observations):
    return {row["test"]: failure_class(row) for row in observations}


def stability(attempts):
    """Summarize repeated observations of the same tests on the same inputs.

    ``attempts`` is a list of ``{"baseline": [...], "patched": [...]}``. A
    case is flaky only when at least two observations disagree on pass/fail.
    """
    summary = {}
    for stage in ("baseline", "patched"):
        seen = {}
        for attempt in attempts:
            for row in attempt.get(stage) or []:
                seen.setdefault(row["test"], []).append(failure_class(row))
        stage_summary = {}
        for test, observed in sorted(seen.items()):
            outcomes = {"passed" if c == "passed" else "failed" if c in ("assertion", "exception", "setup", "teardown") else c for c in observed}
            if len(observed) < 2:
                verdict = "single observation"
            elif {"passed", "failed"} <= outcomes:
                verdict = "flaky"
            elif outcomes == {"passed"}:
                verdict = "stable pass"
            elif outcomes == {"failed"}:
                verdict = "stable failure"
            else:
                verdict = "inconsistent infrastructure"
            stage_summary[test] = {"observations": observed, "verdict": verdict}
        summary[stage] = stage_summary
    return summary


def _apfd(order, faults):
    n, m = len(order), len(faults)
    if m == 0 or n < 2:
        return None
    position = {test: i + 1 for i, test in enumerate(order)}
    return 1 - sum(position[f] for f in faults) / (n * m) + 1 / (2 * n)


def _apfdc(order, faults, cost):
    """Cost-aware APFD with unit fault severity (Elbaum et al. 2001)."""
    m = len(faults)
    if m == 0 or len(order) < 2:
        return None
    costs = [cost[test] for test in order]
    total = sum(costs)
    if total <= 0:
        return None
    value = 0.0
    for fault in faults:
        index = order.index(fault)
        value += sum(costs[index:]) - costs[index] / 2
    return value / (total * m)


def orderings(baseline, patched, newly_failed, parent_lines, budget, seed=17):
    """Compare three orderings on the same executed cases and budget.

    Faults are the patched-run cases that newly fail. Durations come from the
    patched run, which is what a reordered run would pay. The coverage
    ordering uses only baseline coverage of changed parent lines, so it is
    available before the patched run.
    """
    cost = {
        row["test"]: row["duration_seconds"]
        for row in patched
        if isinstance(row.get("duration_seconds"), (int, float)) and row["duration_seconds"] > 0
    }
    tests = sorted(cost)
    faults = [test for test in newly_failed if test in cost]
    hits = {
        row["test"]: {
            (path, line)
            for path, lines in (row.get("coverage") or {}).items()
            for line in lines
            if (path, line) in parent_lines
        }
        for row in baseline
    }
    shuffled = list(tests)
    random.Random(seed).shuffle(shuffled)
    covered, remaining, greedy = set(), list(tests), []
    while remaining:
        best = max(
            remaining,
            key=lambda t: (len(hits.get(t, set()) - covered) / cost[t], -cost[t], t),
        )
        greedy.append(best)
        covered |= hits.get(best, set())
        remaining.remove(best)
    candidates = {
        "seeded random": shuffled,
        "shortest first": sorted(tests, key=lambda t: (cost[t], t)),
        "coverage per second": greedy,
    }
    rows = []
    for name, order in candidates.items():
        spent, first, found, run = 0.0, None, [], []
        for test in order:
            if spent + cost[test] > budget:
                break
            spent += cost[test]
            run.append(test)
            if test in faults:
                found.append(test)
                if first is None:
                    first = spent
        rows.append(
            {
                "ordering": name,
                "order": order,
                "executed_within_budget": run,
                "seconds_used": spent,
                "time_to_first_failure": first,
                "failures_found": len(found),
                "missed_failures": [f for f in faults if f not in found],
                "apfd": _apfd(order, faults),
                "apfd_c": _apfdc(order, faults, cost),
            }
        )
    return {
        "cases": tests,
        "faults": faults,
        "budget_seconds": budget,
        "seed": seed,
        "orderings": rows,
        "note": (
            "APFD and APFDc need at least one newly failing case and two executed cases; "
            "they are null otherwise. Results describe these executed cases only."
        ),
    }
