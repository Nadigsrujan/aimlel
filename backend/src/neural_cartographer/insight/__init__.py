"""Practical views built on the frozen forecast model and the Git history cache.

* ``precedents``: past commits that made a similar change ("how was this done before?").
* ``hotspots``: per-file blast radius measured from history.
* ``reverse``: rank recent commits by how likely they are to have affected a failing file.
* ``szz``: SZZ-labelled regressions used to evaluate reverse mode.

Nothing here retrains or edits the frozen study models. Every history query is
restricted to ancestors of the revision being inspected, the same no-leakage
rule the study uses.
"""
