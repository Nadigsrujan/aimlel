"""The controlled Flask demo change used by the in-app guided demo.

The patch is generated from the pinned Flask revision, so its context always
matches. It adds one definition (``helpers.get_debug_mode``), removes one
(``helpers.get_load_dotenv``) and moves a ``cli.py`` call from
``get_debug_flag`` to the new helper, which changes a cross-file CALLS edge.
"""

import difflib
import json
import re
import subprocess

REPO = "pallets/flask"
SEED = "src/flask/helpers.py"
# Exact, non-parametrized node IDs near the changed code. Running them needs a
# reviewed image with Flask's dependencies; the fixture image has only pytest
# and coverage.
TESTS = (
    "tests/test_cli.py::test_scriptinfo",
    "tests/test_cli.py::test_load_dotenv",
)


def _show(clone, revision, path):
    return subprocess.run(
        ["git", "-C", str(clone), "show", f"{revision}:{path}"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
        timeout=30,
    ).stdout


def _remove_function(source, name):
    match = re.search(rf"^def {name}\(.*?(?=^\S)", source, re.S | re.M)
    if not match:
        raise ValueError(f"{name} is absent from the pinned Flask helpers")
    return source[: match.start()] + source[match.end() :]


def flask_patch(clone, revision):
    helpers = _show(clone, revision, "src/flask/helpers.py")
    cli = _show(clone, revision, "src/flask/cli.py")
    if "get_debug_flag()" not in cli:
        raise ValueError("The pinned cli.py no longer calls get_debug_flag()")
    new_helpers = _remove_function(helpers, "get_load_dotenv") + (
        "\n\ndef get_debug_mode() -> bool:\n"
        '    """Demo helper added by the controlled V3 patch."""\n'
        "    return get_debug_flag()\n"
    )
    new_cli = cli.replace("get_debug_flag()", "get_debug_mode()", 1).replace(
        "from .helpers import get_debug_flag",
        "from .helpers import get_debug_flag\nfrom .helpers import get_debug_mode",
        1,
    )
    parts = []
    for path, before, after in (
        ("src/flask/helpers.py", helpers, new_helpers),
        ("src/flask/cli.py", cli, new_cli),
    ):
        parts.extend(
            difflib.unified_diff(
                before.splitlines(),
                after.splitlines(),
                f"a/{path}",
                f"b/{path}",
                lineterm="",
                n=3,
            )
        )
    return "\n".join(parts) + "\n"


def describe(root, manifests):
    """Everything the guided demo needs, or why it is unavailable."""
    entry = manifests.get(REPO)
    clone = root / "data/raw" / REPO.replace("/", "__")
    fixture = root / "artifacts/v3/runtime-fixture.json"
    value = {
        "repo": REPO,
        "seed": SEED,
        "suggested_tests": list(TESTS),
        "steps": [
            "Load the controlled patch",
            "Classify the change",
            "Rank and explain impacted files",
            "Review the inspection plan and patched graph",
            "Observe the authored fixture outcome",
            "Export the final plan",
        ],
        "fixture": None,
    }
    if fixture.is_file():
        report = json.loads(fixture.read_text(encoding="utf-8"))
        value["fixture"] = {
            "repo": report["repo"],
            "patch_sha256": report["patch_sha256"],
            "revision": report["verification"]["revision"],
            "outcomes": report["verification"]["outcomes"],
            "plan": report["plan"],
            "source": "Recorded run of the authored fixture repository in the reviewed Docker image (scripts/verify_v3_fixture.py).",
        }
    if entry is None or not clone.is_dir():
        return {**value, "available": False, "reason": "Prepare pallets/flask to run the guided demo"}
    try:
        patch = flask_patch(clone, entry["revision"])
    except (subprocess.SubprocessError, ValueError, OSError) as exc:
        return {**value, "available": False, "reason": str(exc)}
    return {**value, "available": True, "revision": entry["revision"], "patch": patch}
