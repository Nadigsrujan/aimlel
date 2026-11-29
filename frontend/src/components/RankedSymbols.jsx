import React, { useState } from "react";
import ModelDetails from "./ModelDetails.jsx";

export default function RankedSymbols({ ranking, onSelectPath }) {
  const [selection, setSelection] = useState("");
  if (!ranking) return null;
  const active = ranking.candidates?.find((row) => row.id === selection);
  return (
    <details className="v3-model-details">
      <summary>Learned function, method and class rankings</summary>
      {ranking.candidates ? (
        <>
          <p className="result-note">
            {ranking.candidate_count} existing definitions from{" "}
            {ranking.files_scanned}/{ranking.eligible_files} files scanned.
            Higher positions mean the model suggests inspecting these symbols
            sooner.
          </p>
          <div className="v3-table">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Symbol</th>
                  <th>Pinned location</th>
                </tr>
              </thead>
              <tbody>
                {ranking.candidates.map((row, i) => (
                  <tr key={row.id}>
                    <td>{i + 1}</td>
                    <th scope="row">
                      <button
                        type="button"
                        className="secondary"
                        aria-pressed={row.id === selection}
                        onClick={() => setSelection(row.id)}
                      >
                        {row.symbol}
                      </button>
                    </th>
                    <td>
                      {row.path} · L{row.span[0]}–{row.span[1]}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {active && (
            <>
              <button
                type="button"
                onClick={() => onSelectPath(active.path, active.symbol)}
              >
                Open pinned symbol source
              </button>
              <ModelDetails candidate={active} model={ranking} />
            </>
          )}
        </>
      ) : (
        <p role="status">Symbol model unavailable. {ranking.reason}</p>
      )}
    </details>
  );
}
