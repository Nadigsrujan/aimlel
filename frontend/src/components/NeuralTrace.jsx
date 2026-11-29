import React, { useState } from "react";
import { api } from "../api/client.js";

export default function NeuralTrace({ repo, revision, seed, candidate }) {
  const [result, setResult] = useState(null);
  const [layer, setLayer] = useState("graph_input");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [selectedPoint, setSelectedPoint] = useState("");

  async function trace() {
    setLoading(true);
    setError("");
    try {
      const value = await api("/api/v3/neural", {
        repo,
        revision,
        seed,
        candidate,
      });
      setResult(value);
      setSelectedPoint(value.candidate);
    } catch (reason) {
      setError(reason.message);
    } finally {
      setLoading(false);
    }
  }

  const active = result?.layers.find((row) => row.layer === layer);
  const scale = (key, range, origin) => {
    const items = result.projection.map((p) => p[key]);
    const min = Math.min(...items),
      max = Math.max(...items);
    return (number) =>
      origin + (max === min ? 0.5 : (number - min) / (max - min)) * range;
  };
  const x = result && scale("x", 440, 20);
  const y = result && scale("y", -180, 200);

  return (
    <details className="v3-model-details">
      <summary>Neural Inference Observatory</summary>
      <p>
        Read intermediate tensors from the frozen v1 GraphSAGE checkpoint at
        this revision.
      </p>
      <button type="button" onClick={trace} disabled={loading}>
        {loading ? "Computing trace…" : "Inspect GraphSAGE forward pass"}
      </button>
      {error && (
        <p className="alert" role="alert">
          {error}
        </p>
      )}
      {active && (
        <>
          <p className="result-note">
            GraphSAGE ranking value {result.score.toFixed(5)} ·{" "}
            {result.aggregation} ·{" "}
            <code>{result.model_sha256.slice(0, 12)}</code>
          </p>
          <label>
            Model layer{" "}
            <select
              value={layer}
              onChange={(event) => setLayer(event.target.value)}
            >
              {result.layers.map((row) => (
                <option key={row.layer} value={row.layer}>
                  {
                    {
                      graph_input: "Projected input",
                      first: "First message passing layer",
                      second: "Second message passing layer",
                    }[row.layer]
                  }
                </option>
              ))}
            </select>
          </label>
          <div className="v3-table">
            <table>
              <thead>
                <tr>
                  <th>Tensor of width {active.dimension}</th>
                  <th>First eight values</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Seed</th>
                  <td>{active.seed.map((n) => n.toFixed(3)).join(", ")}</td>
                </tr>
                <tr>
                  <th scope="row">Candidate</th>
                  <td>
                    {active.candidate.map((n) => n.toFixed(3)).join(", ")}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>Incoming neighbors by relation</p>
          <ul>
            {result.incoming_neighbors
              .filter((row) => row.seed_incoming || row.candidate_incoming)
              .map((row) => (
                <li key={row.relation}>
                  {row.relation} · {row.seed_incoming} seed,{" "}
                  {row.candidate_incoming} candidate
                </li>
              ))}
          </ul>
          <h4>File representation projection</h4>
          <p className="result-note">
            PCA displays two dimensions from the final tensor. Distances are
            approximate in this view.
          </p>
          <svg
            className="v3-projection"
            viewBox="0 0 480 220"
            aria-label="Projected model file representations"
            role="img"
          >
            {result.projection.map((point) => (
              <circle
                key={point.path}
                cx={x(point.x)}
                cy={y(point.y)}
                r={point.path === selectedPoint ? 7 : 4}
                fill={point.path === selectedPoint ? "#ffe2a1" : "#74aee8"}
                onClick={() => setSelectedPoint(point.path)}
              >
                <title>{point.path}</title>
              </circle>
            ))}
          </svg>
          <label>
            Projected file{" "}
            <select
              value={selectedPoint}
              onChange={(event) => setSelectedPoint(event.target.value)}
            >
              {result.projection.map((point) => (
                <option key={point.path}>{point.path}</option>
              ))}
            </select>
          </label>
        </>
      )}
    </details>
  );
}
