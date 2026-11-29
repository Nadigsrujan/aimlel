r"""Check the published V3 holdout freeze against the files on disk.

    .venv\Scripts\python.exe scripts\verify_v3_freeze.py

Each input in artifacts/v3/holdout-freeze.json is classified as exact,
line_endings (same content after CRLF/LF normalisation), changed or missing.
Exit status is non-zero only for changed or missing inputs. Byte-exact
replay of the published run needs every input exact; .gitattributes keeps the
LF-frozen inputs exact on Windows checkouts.
"""
from hashlib import sha256
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]


def classify(path, expected):
    if not path.is_file():
        return "missing"
    data = path.read_bytes()
    if sha256(data).hexdigest() == expected:
        return "exact"
    lf = data.replace(b"\r\n", b"\n")
    if expected in (sha256(lf).hexdigest(), sha256(lf.replace(b"\n", b"\r\n")).hexdigest()):
        return "line_endings"
    return "changed"


def main():
    freeze = json.loads((ROOT / "artifacts/v3/holdout-freeze.json").read_text(encoding="utf-8"))
    counts = {}
    for name, expected in freeze["sha256"].items():
        state = classify(ROOT / name, expected)
        counts[state] = counts.get(state, 0) + 1
        if state != "exact":
            print(f"{state}: {name}")
    print(" ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    bad = counts.get("changed", 0) + counts.get("missing", 0)
    print("OK: no frozen V3 content has changed" if not bad else "FAIL: frozen V3 content differs")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
