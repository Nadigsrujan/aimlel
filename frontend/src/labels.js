// Display names for model and ranker identifiers. The identifiers keep their
// internal suffixes (they name frozen, checksummed artifacts); the interface
// shows these names instead.
export const RANKER_NAMES = {
  "combined-v1": "Combined evidence",
  "path-distance-v1": "Directory proximity",
  "imports-v1": "Static imports",
  "cochange-v1": "Historical co-change",
  "semantic-v1": "Code similarity",
  "popularity-v1": "Change frequency",
  "heterogeneous-v1": "GraphSAGE · learned fusion",
  "heterogeneous": "GraphSAGE · learned fusion",
  "xgboost-ltr-v2": "LambdaMART · frozen",
  "random-v1": "Random baseline",
  "change-ltr-v3": "Change-aware LambdaMART",
  "stacked-v5": "Stacked explainable ranker",
  "v5 stacked-v5": "Stacked explainable ranker",
  "rose-v1": "ROSE association rules",
  "change-ltr-v3-mask-change": "Change-aware LambdaMART (change features masked)",
  "symbol-ltr-v3": "Symbol LambdaMART",
  "temporal-gnn-v4-exp": "Temporal GNN",
  "temporal-gnn-v4-exp-static-only": "Temporal GNN (static graph only)",
  "xgboost-ltr": "LambdaMART",
};

// Protocol identifiers such as "v4-exploratory-v1" are shown without suffixes.
export function protocolName(id) {
  if (!id) return id;
  return String(id)
    .replace(/^v\d+-/i, "")
    .replace(/-v\d+\b/gi, "")
    .replace(/-/g, " ");
}

export function modelName(id) {
  if (!id) return id;
  if (RANKER_NAMES[id]) return RANKER_NAMES[id];
  return String(id)
    .replace(/^v\d+\s+/i, "")
    .replace(/-v\d+(-exp)?\b/gi, "");
}
