import React, { useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";
import CodeMetropolis from "./CodeMetropolis.jsx";
import {
  diffMarks,
  diffMatches,
  diffRows,
  patchedCityGraph,
} from "../v3/diff.js";

function DiffTable({ diff, selected, onSelect }) {
  const rows = diffRows(diff);
  return (
    <div className="v3-table">
      <table>
        <caption>
          Structural differences · base <code>{diff.base_revision.slice(0, 12)}</code>{" "}
          · patch <code>{diff.patch_sha256.slice(0, 12)}</code>
        </caption>
        <thead>
          <tr>
            <th>Kind</th>
            <th>Change</th>
            <th>Entity</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={row.group + row.text + i}>
              <td>{row.group}</td>
              <td>{row.change}</td>
              <th scope="row">
                <button
                  type="button"
                  className="secondary"
                  aria-pressed={row.path === selected}
                  onClick={() => onSelect(row.path)}
                >
                  {row.text}
                </button>
              </th>
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <p>The patch changes no parsed structure.</p>}
    </div>
  );
}

export default function ScenarioTwins({
  graph,
  forecast,
  reference,
  selected,
  onSelect,
  change,
}) {
  const [open, setOpen] = useState(false);
  const [diff, setDiff] = useState(null);
  const [error, setError] = useState("");
  const cameraBus = useMemo(() => ({ listeners: new Set(), state: null }), []);
  const concrete = Boolean(forecast.patch_sha256);
  const patch = change?.mode === "patch" ? change.patch : "";

  useEffect(() => {
    setDiff(null);
    setError("");
    if (!open || !concrete) return;
    if (!patch) {
      setError(
        "The patch text for this saved forecast is not available. Forecast the patch again to see its patched graph.",
      );
      return;
    }
    let alive = true;
    api("/api/v3/graph-diff", {
      repo: forecast.repo,
      revision: forecast.revision,
      mode: "patch",
      patch,
    })
      .then((value) => {
        if (!alive) return;
        if (diffMatches(value, forecast)) setDiff(value);
        else
          setError(
            "The patch no longer matches this forecast. Forecast it again to compare graphs.",
          );
      })
      .catch((reason) => alive && setError(reason.message));
    return () => {
      alive = false;
    };
  }, [open, concrete, patch, forecast]);

  const earlier =
    reference?.seed === forecast.seed && reference !== forecast
      ? reference
      : null;
  const marks = useMemo(() => diffMarks(diff), [diff]);
  const right = diff ? patchedCityGraph(diff, graph) : graph;
  return (
    <details
      className="v3-model-details"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        {concrete
          ? "Compare the pinned and patched repository maps"
          : "Compare synchronized repository maps"}
      </summary>
      {open && (
        <>
          <p className="result-note">
            {concrete
              ? "Left: the pinned revision. Right: the graph rebuilt in memory from the patched source. The clone is not modified. Cameras and file selection are shared."
              : "Both maps use the same pinned source revision. Move either camera or select a file to compare the two rankings in the same place."}
          </p>
          {error && (
            <p className="alert" role="alert">
              {error}
            </p>
          )}
          {concrete && !diff && !error && (
            <p role="status">Rebuilding the patched graph…</p>
          )}
          <div className="v3-twin-grid">
            <div>
              <CodeMetropolis
                title={
                  concrete
                    ? "Pinned revision"
                    : earlier
                      ? "Earlier proposal"
                      : "Seed-only v2 forecast"
                }
                graph={graph}
                selected={selected}
                onSelect={onSelect}
                marks={marks.base}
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
              <CodeMetropolis
                title={
                  diff ? "Patched source" : "Current change-aware forecast"
                }
                graph={right}
                selected={selected}
                onSelect={onSelect}
                marks={marks.patched}
                result={forecast}
                cameraBus={cameraBus}
              />
            </div>
          </div>
          {diff && (
            <>
              <p className="result-note">
                {diff.correspondence} {diff.symbols.added.length} added,{" "}
                {diff.symbols.removed.length} removed and{" "}
                {diff.symbols.changed.length} changed definitions ·{" "}
                {diff.edges.added.length} links added ·{" "}
                {diff.edges.removed.length} links removed
                {diff.clone_unchanged === true &&
                  " · Git status of the clone unchanged"}
              </p>
              <DiffTable diff={diff} selected={selected} onSelect={onSelect} />
            </>
          )}
        </>
      )}
    </details>
  );
}
