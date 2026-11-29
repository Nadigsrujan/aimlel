import React, { useMemo, useState } from "react";
import CodeMetropolis from "./CodeMetropolis.jsx";

export default function ScenarioTwins({
  graph,
  forecast,
  reference,
  selected,
  onSelect,
}) {
  const [open, setOpen] = useState(false);
  const cameraBus = useMemo(() => ({ listeners: new Set(), state: null }), []);
  const earlier =
    reference?.seed === forecast.seed && reference !== forecast
      ? reference
      : null;
  return (
    <details
      className="v3-model-details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Compare synchronized repository maps</summary>
      {open && (
        <>
          <p className="result-note">
            Both maps use the same pinned source revision. Move either camera or
            select a file to compare the two rankings in the same place.
          </p>
          <div className="v3-twin-grid">
            <div>
              <h4>{earlier ? "Earlier proposal" : "Seed-only v2 forecast"}</h4>
              <CodeMetropolis
                graph={graph}
                selected={selected}
                onSelect={onSelect}
                result={
                  earlier || {
                    seed: forecast.seed,
                    candidates: forecast.baseline,
                  }
                }
                cameraBus={cameraBus}
              />
            </div>
            <div>
              <h4>Current change-aware forecast</h4>
              <CodeMetropolis
                graph={graph}
                selected={selected}
                onSelect={onSelect}
                result={forecast}
                cameraBus={cameraBus}
              />
            </div>
          </div>
        </>
      )}
    </details>
  );
}
