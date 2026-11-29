# Dependency map

| V3 capability | Current source | V3 dependency |
| --- | --- | --- |
| Live LambdaMART | Frozen v2 archive, history features and API analysis | Verified artifact, exact ordered feature mapping, CPU XGBoost |
| Change intelligence | Pinned Git blobs, Python parser, entity graph | Versioned change-event contract, bounded in-memory patch processing and symbol lookup |
| Temporal intelligence | Git reachability and recorded change events | Revision cutoff, configurable windows and time decay |
| Symbol propagation | Graph relations and source spans | Conservative cross-file resolution and bounded provenance-bearing traversal |
| Candidate and test ranking | Existing saved runs and test views | Change-specific features and validated ranking artifacts |
| Model inspection | Captured inputs, tree contributions and saved runs | Real inference, compatible interventions and shared selection |
| Experimental verification | Job lifecycle and local storage | Approved isolated runner, pinned environment, bounded outputs and genuine coverage |
| Research Bench | Existing v1 and v2 reports | V3 datasets, separate model freezes and held-out evaluation |
