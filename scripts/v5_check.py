"""Forgot something? Check a branch or working tree of any local Git repository.

Examples (PowerShell, from the project folder):

  .venv\\Scripts\\python.exe scripts\\v5_check.py --repo C:\\code\\myproject --base origin/main
  .venv\\Scripts\\python.exe scripts\\v5_check.py --repo pallets/flask --files src/flask/app.py
  .venv\\Scripts\\python.exe scripts\\v5_check.py --repo C:\\code\\myproject --base main --markdown report.md

The files already changed on the branch (plus uncommitted edits) are the
seeds. The forecast runs at the merge base, so history and structure are
read from before the branch's own changes, and every suggestion is explained.
Exit code 1 with ``--fail-above P`` when an untouched file has a calibrated
co-edit chance of at least P, which makes the check usable in CI.
"""

import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend/src"))
sys.setrecursionlimit(10000)


def markdown(result):
    lines = [f"# Change-impact check: {result['repo']}", "",
             f"Base revision `{result['revision'][:12]}` · changed files: " + ", ".join(f"`{s['seed']}`" for s in result["seeds"]), ""]
    if result["notes"]:
        lines += [f"> {note}" for note in result["notes"]] + [""]
    lines += ["| # | File | Co-edit chance | In 80% set | Why |", "|---:|---|---:|:---:|---|"]
    for item in result["results"]:
        why = item.get("explanation", {}).get("narrative", "")
        lines.append(f"| {item['rank']} | `{item['path']}` | {item['probability']:.0%} | {'✓' if item['in_inspection_set'] else ''} | {why} |")
    lines += ["", result["inspection_set"]["statement"]]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", required=True, help="local repository path or a cataloged owner/name")
    parser.add_argument("--base", help="compare the current branch with this base (e.g. origin/main)")
    parser.add_argument("--files", nargs="*", default=[], help="seed files (repository-relative)")
    parser.add_argument("--top", type=int, default=10)
    parser.add_argument("--no-encoder", action="store_true", help="skip code embeddings (offline)")
    parser.add_argument("--markdown", help="also write a Markdown report to this file")
    parser.add_argument("--fail-above", type=float, help="exit 1 if an untouched file has at least this chance")
    args = parser.parse_args()
    from neural_cartographer.v5 import service

    local = Path(args.repo).is_absolute() or Path(args.repo).exists()
    repo = str(Path(args.repo).resolve()) if local else args.repo
    clone, _ = service.locate(repo, allow_local=True)
    seeds, revision, touched = list(args.files), None, []
    if args.base:
        revision, touched = service.branch_changes(clone, args.base)
        seeds += touched
    if not seeds:
        parser.error("no changed Python files found; pass --files or --base")
    result = service.forecast(repo, seeds, revision, args.top, explain_top=args.top,
                              use_encoder=not args.no_encoder, exclude=touched, allow_local=True)
    text = markdown(result)
    print(text)
    if args.markdown:
        Path(args.markdown).write_text(text + "\n", encoding="utf-8")
    if args.fail_above is not None and any(r["probability"] >= args.fail_above for r in result["results"]):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
