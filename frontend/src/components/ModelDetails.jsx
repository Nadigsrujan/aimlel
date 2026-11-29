import React from "react";

export default function ModelDetails({ candidate, model }) {
  const detail = candidate?.model_explanation;
  if (!detail) return null;
  return (
    <details className="v3-model-details" open>
      <summary>Model inputs and signed contributions</summary>
      <p className="result-note">
        {detail.method} for {candidate.path}. The contribution values and bias
        reconstruct the raw model score. Scores are uncalibrated.
      </p>
      {model && (
        <p className="result-note">
          {model.status} · {model.feature_schema} ·{" "}
          <code>{(model.sha256 || model.model_sha256 || "").slice(0, 12)}</code>
        </p>
      )}
      {model?.training && (
        <p className="result-note">
          {model.training.queries} training queries · {model.training.trees}{" "}
          trees · depth {model.training.max_depth} · learning rate{" "}
          {model.training.learning_rate}
        </p>
      )}
      <div className="v3-table">
        <table>
          <thead>
            <tr>
              <th>Input</th>
              <th>Value</th>
              <th>Contribution</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Bias</th>
              <td>—</td>
              <td>{detail.bias.toFixed(5)}</td>
            </tr>
            {[...detail.features]
              .sort(
                (a, b) => Math.abs(b.contribution) - Math.abs(a.contribution),
              )
              .map((row) => (
                <tr key={row.name}>
                  <th scope="row">{row.name.replaceAll("_", " ")}</th>
                  <td>{row.value.toFixed(5)}</td>
                  <td>
                    {row.contribution > 0 ? "+" : ""}
                    {row.contribution.toFixed(5)}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
