r"""Write the controlled Flask demo patch used by the V3 guided demo.

    .venv\Scripts\python.exe scripts\make_v3_demo_patch.py

The same patch is served by GET /api/v3/demo; see scripts/v3/demo.py.
"""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from v3.demo import flask_patch  # noqa: E402

OUT = ROOT / "examples/v3/flask-graph-diff.patch"


def main():
    revision = json.loads((ROOT / "data/manifests/pallets__flask.json").read_text())["revision"]
    patch = flask_patch(ROOT / "data/raw/pallets__flask", revision)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(patch, encoding="utf-8", newline="\n")
    print(f"wrote {OUT.relative_to(ROOT)} for {revision[:12]}")


if __name__ == "__main__":
    main()
