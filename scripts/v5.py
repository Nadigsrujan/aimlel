"""V5 study and service command line. Run with the project virtual environment.

  prepare-dev   sample and build development query records (train/validation)
  embed         encode file summaries for every cached record (UniXcoder)
  train         fit CoEmbed, GNN folds, LambdaMART variants and calibrators
  freeze        hash protocol, code and models before any test cloning
  prepare-test  clone the preregistered test repositories and build records
  evaluate      score every system once on the frozen test records
  report        write artifacts/v5/report.json and the justification table
"""

import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend/src"))
sys.setrecursionlimit(10000)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("stage", choices=["prepare-dev", "embed", "train", "freeze", "prepare-test", "evaluate", "report"])
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--threads", type=int, default=16, help="embed: torch threads")
    parser.add_argument("--repos", nargs="*", help="embed: only these repositories")
    args = parser.parse_args()
    from neural_cartographer.v5 import study

    if args.stage == "embed":
        study.embed(workers=args.workers, repos=args.repos or None, threads=args.threads)
        return
    getattr(study, args.stage.replace("-", "_"))(workers=args.workers)


if __name__ == "__main__":
    main()
