// Pure helpers for the V3 patch graph diff (graph-diff-v1).

/** Map file paths to marks for the base (left) and patched (right) cities. */
export function diffMarks(diff) {
  const base = new Map();
  const patched = new Map();
  if (!diff) return { base, patched };
  for (const file of diff.files) {
    if (file.status === "added") patched.set(file.path, "added");
    else if (file.status === "deleted") base.set(file.path, "removed");
    else {
      base.set(file.path, "changed");
      patched.set(file.path, "changed");
    }
  }
  return { base, patched };
}

/** The patched graph in the shape the city expects. */
export function patchedCityGraph(diff, baseGraph) {
  return {
    repo: baseGraph.repo,
    revision: diff.identity.patched,
    nodes: diff.patched_graph.nodes,
    edges: diff.patched_graph.edges,
    quality: diff.patched_graph.quality,
  };
}

/**
 * Only use a diff that belongs to this forecast: same repository, base
 * revision and patch digest. Anything else is stale and must not be shown.
 */
export function diffMatches(diff, forecast) {
  return Boolean(
    diff &&
      forecast?.patch_sha256 &&
      diff.patch_sha256 === forecast.patch_sha256 &&
      diff.base_revision === forecast.revision &&
      diff.repo === forecast.repo,
  );
}

/** Flat, readable rows for the accessible table view. */
export function diffRows(diff) {
  if (!diff) return [];
  const symbol = (side) => side.symbol + " · " + side.path;
  return [
    ...diff.files.map((row) => ({
      group: "File",
      change: row.status,
      path: row.path,
      text: row.path,
    })),
    ...["added", "removed", "changed"].flatMap((change) =>
      diff.symbols[change].map((row) => ({
        group: "Definition",
        change,
        path: row.path,
        text:
          row.symbol +
          " (" +
          row.kind +
          ") · " +
          row.path +
          (row.confidence ? " · error-tolerant parse, " + row.confidence : ""),
      })),
    ),
    ...["added", "removed"].flatMap((change) =>
      diff.edges[change].map((edge) => ({
        group: edge.cross_file ? "Cross-file link" : "Same-file link",
        change,
        path: edge.source.path,
        text:
          symbol(edge.source) +
          " " +
          edge.relation.toLowerCase() +
          " " +
          symbol(edge.target),
      })),
    ),
    ...diff.broken_references.map((edge) => ({
      group: "Broken reference",
      change: "target removed",
      path: edge.source.path,
      text:
        symbol(edge.source) +
        " still " +
        edge.relation.toLowerCase() +
        " removed " +
        symbol(edge.target),
    })),
    ...(diff.unparsed || []).map((row) => ({
      group: "Syntax error",
      change: "parsed with " + (row.fallback || "no fallback"),
      path: row.path,
      text: row.path + " (" + row.side + "): " + row.error,
    })),
    ...diff.rename_candidates.map((row) => ({
      group: "Possible rename",
      change: "identity unresolved",
      path: row.path,
      text: row.removed + " → " + row.added + " · " + row.path,
    })),
  ];
}
