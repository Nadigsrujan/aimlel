"""Run the frozen holdout with the legacy relation reader bound to its data root."""

from functools import partial
import sys
from unittest.mock import patch

from evaluate_v3 import EXP, conditioned, evaluate
from neural_cartographer.graph.relations import enrich_relations


if __name__ == "__main__":
    sys.setrecursionlimit(10_000)
    # The legacy reader binds its default root at definition time.
    # Point that reader at the same isolated clones as the frozen evaluator.
    with patch.object(
        conditioned, "enrich_relations", partial(enrich_relations, root=EXP)
    ):
        evaluate()
