import React from "react";
import { Background, Controls, ReactFlow } from "@xyflow/react";

const LAYER_STYLE = {
  static: { borderColor: "#6aa5c9" },
  seed: { borderColor: "#f4c377" },
  model: { borderColor: "#efab69", borderStyle: "dashed" },
  observed: { borderColor: "#b69cff", borderWidth: 3 },
};

/**
 * Staged propagation with three labelled evidence layers:
 * static (resolved source links, by traversal depth), model (files ranked by
 * the change-aware model) and observed (definitions covered in a matching
 * verification run).
 */
export default function PropagationFlow({
  graph,
  depth,
  onSelect,
  layers = { static: true, model: false, observed: false },
  ranked = [],
  covered = [],
}) {
  const counts = new Map();
  const observedKeys = new Set(covered.map((link) => link.path + "::" + link.symbol));
  const visible = graph.nodes
    .filter((node) => node.depth <= depth && (layers.static || node.depth === 0))
    .slice(0, 32);
  if (!visible.length) return null;
  const ids = new Set(visible.map((node) => node.id));
  const nodes = visible.map((node) => {
    const i = counts.get(node.depth) || 0;
    counts.set(node.depth, i + 1);
    const observed = layers.observed && observedKeys.has(node.path + "::" + node.symbol);
    return {
      id: node.id,
      position: { x: node.depth * 245, y: i * 74 },
      data: {
        label:
          node.symbol +
          (node.depth ? " · static d" + node.depth : " · changed") +
          (observed ? " · observed" : ""),
      },
      style: {
        width: 205,
        ...(node.depth ? LAYER_STYLE.static : LAYER_STYLE.seed),
        ...(observed ? LAYER_STYLE.observed : {}),
      },
      draggable: false,
    };
  });
  const edges = graph.edges
    .filter((edge) => layers.static && ids.has(edge.source) && ids.has(edge.target))
    .map((edge, i) => ({
      id: edge.source + edge.target + i,
      source: edge.source,
      target: edge.target,
      label: "static · " + edge.relation.toLowerCase(),
      markerEnd: { type: "arrowclosed" },
    }));
  const seed = visible.find((node) => node.depth === 0);
  const column = (Math.max(...visible.map((node) => node.depth)) + 1) * 245;
  if (layers.model && seed) {
    ranked.slice(0, 6).forEach((row, i) => {
      const id = "model:" + row.path;
      nodes.push({
        id,
        position: { x: column, y: i * 74 },
        data: { label: "model #" + (i + 1) + " · " + row.path },
        style: { width: 230, ...LAYER_STYLE.model },
        draggable: false,
      });
      edges.push({
        id: "model-edge:" + row.path,
        source: seed.id,
        target: id,
        label: "model rank " + (i + 1),
        style: { strokeDasharray: "6 4" },
      });
    });
  }
  if (layers.observed) {
    const shown = new Set(visible.map((node) => node.path + "::" + node.symbol));
    covered
      .filter((link) => !shown.has(link.path + "::" + link.symbol))
      .slice(0, 6)
      .forEach((link, i) => {
        nodes.push({
          id: "observed:" + link.test + link.symbol_id,
          position: { x: column + 260, y: i * 74 },
          data: { label: "observed · " + link.symbol + " ← " + link.test.split("::").pop() },
          style: { width: 230, ...LAYER_STYLE.observed },
          draggable: false,
        });
      });
  }
  return (
    <>
      <div className="v3-propagation-flow" aria-label="Staged propagation with static, model and observed evidence">
        <ReactFlow nodes={nodes} edges={edges} fitView minZoom={0.1}
          onNodeClick={(_, node) => {
            if (node.id.startsWith("model:")) return onSelect(node.id.slice(6));
            const item = visible.find((entry) => entry.id === node.id);
            if (item) onSelect(item.path);
          }}>
          <Background /><Controls />
        </ReactFlow>
      </div>
      {visible.length === 32 && <p className="result-note">The graph shows up to 32 symbols. The list below retains the traversal results.</p>}
    </>
  );
}
