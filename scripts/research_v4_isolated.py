r"""Collect V4 test cases with the legacy relation reader bound to the V4 data root.

    .venv\Scripts\python.exe scripts\research_v4_isolated.py

The frozen scripts/research_v4.py reads fresh test clones from
artifacts/jobs/v4, but `enrich_relations` binds its default data root when it
is imported. As with scripts/evaluate_v3_isolated.py, this wrapper supplies
the experiment root without changing any frozen file. The first unwrapped
test collection stopped on its first query with a missing-object error from
the main data root, before any case or outcome was recorded.
"""

from functools import partial
import sys
from unittest.mock import patch

from research_v4 import EXP, collect, conditioned
from neural_cartographer.graph.relations import enrich_relations


if __name__ == "__main__":
    sys.setrecursionlimit(10_000)
    with patch.object(conditioned, "enrich_relations", partial(enrich_relations, root=EXP)):
        collect("test")
