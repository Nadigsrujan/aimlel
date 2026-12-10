# Change Intelligence implementation plan

Begin with the existing file forecast. Serve the frozen v2 LambdaMART model through the current ranker picker and saved runs. Compare it against the existing rankers and show its original training and evaluation evidence.

1. Add inspectable change events for intent, hypothetical operations and concrete source changes. Reuse immutable Git snapshots. Build a conservative symbol graph and past-only temporal features on top of the existing graph.
2. Train and evaluate a separately versioned change-aware ranker on reproducible data. Use the v2 model as the practical seed-only baseline. Compare like-for-like queries and report fixture measurements separately from research on held-out projects.
3. Integrate propagation, contributions, scenario comparison, counterfactuals and test planning into the existing workspaces. Show the evidence source for each result.
4. Collect test observations only under approved isolation. Until a compatible runner is ready, keep local planning available with explicit evidence and availability states.

Use the V3 status document to record coverage and executed checks. New research data and model outputs belong under V3 paths.
