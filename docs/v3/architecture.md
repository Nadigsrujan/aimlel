# Change Intelligence architecture and data flow

```mermaid
flowchart LR
    A[Catalog manifest and pinned Git history] --> B[Snapshot and existing repository graph]
    I[Intent or hypothetical operation or concrete patch] --> C[Revision-bound change events]
    B --> C
    B --> D[Past-only temporal features]
    B --> E[Conservative symbol relations]
    C --> F[Candidate feature matrix]
    D --> F
    E --> F
    F --> G[V3 development LambdaMART]
    E --> S[V3 symbol LambdaMART]
    F --> S
    B --> H[Frozen v2 seed-only LambdaMART]
    G --> O[Saved forecasts and provenance]
    H --> O
    S --> O
    O --> J[Comparison and TreeSHAP]
    O --> K[City overlay and inspection plan]
    O --> V[Paired cameras and local candidate review]
    B --> L[Frozen v1 GraphSAGE forward pass]
    L --> M[Actual tensors and PCA]
    I --> N[Explicit consent and approved local runner]
    B --> N
    N --> P[Baseline and patched observations]
    P --> Q[Coverage-based test budget]
    P --> R[Observed test-to-symbol links and coverage overlay]
```

The existing seed-only forecast routing remains the normal entry point. The runtime adapter augments the model catalog and dispatches the frozen v2 ranker through the existing analysis options. The new endpoints live under `/api/v3`. V3 scenarios have separate storage under `artifacts/jobs` so older Impact Lab saves keep their schema.

The training path reads recorded queries with the target's parent revision. It can see the child blob for the seed alone. Positives from other changed files are joined after feature computation. Symbol labels are exact AST edits to unambiguous definitions that already existed in the parent. The symbol model uses its own feature order, training groups and artifact. Serving validates each artifact checksum and its ordered feature schema before scoring.

The execution route checks for a local Linux Docker socket or named pipe and an approved local image ID. Archive input and patched source cross into disposable containers through standard input. Outcomes include the source revision, runner image, patch checksum, test IDs and measured results. A coverage edge records measured lines that overlap a definition in the corresponding source. The forecast remains pre-execution. Reviews and runtime measurements support inspection and future evaluation without retraining the released models.
