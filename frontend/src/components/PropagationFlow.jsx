import React from "react";
import { Background, Controls, ReactFlow } from "@xyflow/react";

export default function PropagationFlow({ graph, depth, onSelect }) {
  const counts = new Map();
  const visible = graph.nodes.filter((node) => node.depth <= depth).slice(0, 32);
  if (!visible.length) return null;
  const ids = new Set(visible.map((node) => node.id));
  const nodes = visible.map((node) => {
    const i = counts.get(node.depth) || 0;
    counts.set(node.depth, i + 1);
    return {
      id: node.id,
      position: { x: node.depth * 245, y: i * 74 },
      data: { label: node.symbol },
      style: { width: 205, borderColor: node.depth ? "#6aa5c9" : "#f4c377" },
      draggable: false,
    };
  });
  const edges = graph.edges
    .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
    .map((edge, i) => ({
      id: edge.source + edge.target + i,
      source: edge.source,
      target: edge.target,
      label: edge.relation.toLowerCase(),
      markerEnd: { type: "arrowclosed" },
    }));
  return (
    <>
      <div className="v3-propagation-flow" aria-label="Resolved static dependency paths">
        <ReactFlow nodes={nodes} edges={edges} fitView minZoom={0.1}
          onNodeClick={(_, node) => onSelect(visible.find((item) => item.id === node.id).path)}>
          <Background /><Controls />
        </ReactFlow>
      </div>
      {visible.length === 32 && <p className="result-note">The graph shows up to 32 symbols. The list below retains the traversal results.</p>}
    </>
  );
}
