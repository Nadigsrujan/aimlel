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
  "xgboost-ltr-v2": "LambdaMART, 7 features (Stage 2 winner)",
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
  // earlier research arms
  "xgboost": "Boosted-tree classifier (XGBoost)",
  "full-gnn": "Graph neural network (all evidence)",
  "history-gnn": "Graph neural network (history only)",
  "hybrid": "Hybrid: co-change + graph network",
  "history-only": "GraphSAGE (history only)",
  "semantic-only": "GraphSAGE (code meaning only)",
  "static-only": "GraphSAGE (imports only)",
  "static-propagation": "Import propagation",
  "bm25": "BM25 text search",
  "lsa": "LSA text similarity",
  "platt": "Platt calibration",
  "isotonic": "Isotonic calibration",
  "reference": "Uncalibrated scores",
  // final study systems
  "stacked-v5-no-graph": "Stacked ranker without the graph network",
  "stacked-v5-no-semantic": "Stacked ranker without code meaning",
  "ltr-v5-tuned": "LambdaMART, extended features, tuned",
  "ltr-v5-default": "LambdaMART, extended features, default settings",
  "ltr-v2-features": "LambdaMART, original 7 features",
  "gnn-v5": "Graph neural network alone",
  "coembed-v5": "Code meaning alone (CoEmbed)",
  "embedding-cosine": "Code meaning alone (raw UniXcoder)",
  "rose": "ROSE association rules",
  "cochange-jaccard": "Co-change overlap (Jaccard)",
  "decayed-cochange": "Recent co-change (time-decayed)",
  "import-proximity": "Import distance",
  "directory-proximity": "Folder distance",
  "random": "Random baseline",
  "recall_at_5": "Recall@5",
  "recall_at_10": "Recall@10",
  "ndcg_at_10": "NDCG@10",
  "map_at_10": "MAP@10",
  "mrr": "MRR",
};

// Which family a system belongs to, for colouring charts.
export function systemKind(id) {
  if (/^stacked/.test(id)) return "ours";
  if (/rose|cochange|proximity|random|popularity|path-distance|imports-v1|combined|bm25|lsa/.test(id)) return "rule";
  return "learned";
}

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
