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
            {ranking.candidate_count} functions, methods and classes from {ranking.files_scanned} of {ranking.eligible_files} files were
            compared. Check the ones at the top first; click one to see what pushed it up.
          </p>
          <div className="v3-table">
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Function, method or class</th>
                  <th>Where it is</th>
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
                Open its code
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
