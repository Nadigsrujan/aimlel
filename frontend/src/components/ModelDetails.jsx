import React from "react";
import { Info, Plain } from "./Explain.jsx";

export default function ModelDetails({ candidate, model }) {
  const detail = candidate?.model_explanation;
  if (!detail) return null;
  return (
    <details className="v3-model-details" open>
      <summary>Model inputs and signed contributions</summary>
      <Plain>
        How the score of <code>{candidate.path}</code> was built. Each row is one input the model received, with its value and how much
        it pushed the score up (positive) or down (negative). Bias is the starting point; adding all contributions to it gives the
        file's score exactly. Scores here rank files; they are not percentages.
      </Plain>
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
              <th>Input<Info text="One measured fact about this pair of files, such as import distance or how often they changed together." /></th>
              <th>Value<Info text="The measured number for this file." /></th>
              <th>Contribution<Info k="SHAP" /></th>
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
