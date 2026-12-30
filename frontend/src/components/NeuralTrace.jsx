import React, { useState } from "react";
import { api } from "../api/client.js";
import { Plain } from "./Explain.jsx";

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
      <p className="v5-caption">Runs the Stage 1 graph network once on this pair of files and shows the numbers inside it.</p>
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
          <Plain>
            The network turns every file into a list of numbers. At each layer, a file mixes in the numbers of its neighbours (files it
            imports or changed with), so files with similar surroundings end up with similar numbers. The table shows the first eight
            numbers for the changed file and for the suggested one; single numbers have no meaning on their own. In the dot picture
            below, <b>dots close together</b> are files the network sees as similar.
          </Plain>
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
                  <th scope="row">Changed file</th>
                  <td>{active.seed.map((n) => n.toFixed(3)).join(", ")}</td>
                </tr>
                <tr>
                  <th scope="row">Suggested file</th>
                  <td>
                    {active.candidate.map((n) => n.toFixed(3)).join(", ")}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>How many neighbours each file received information from, by kind of link</p>
          <ul>
            {result.incoming_neighbors
              .filter((row) => row.seed_incoming || row.candidate_incoming)
              .map((row) => (
                <li key={row.relation}>
                  {row.relation.replaceAll("_", " ").toLowerCase()} · {row.seed_incoming} for the changed file,{" "}
                  {row.candidate_incoming} for the suggested file
                </li>
              ))}
          </ul>
          <h4>All files as the network sees them</h4>
          <p className="result-note">
            The long lists of numbers squeezed into two dimensions (PCA), so distances are only approximate. Click a dot to name it.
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
