import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";

const LABELS = {
  confirmed: "Confirmed affected",
  rejected: "Rejected (not affected)",
  missed: "Missed by the forecast",
};

/**
 * Confirmed, rejected and missed feedback for one saved forecast. Stored
 * locally apart from the frozen labels; it feeds error analysis only.
 */
export default function FeedbackPanel({ scenario, selected }) {
  const [rows, setRows] = useState([]);
  const [missed, setMissed] = useState("");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = "/api/v3/scenarios/" + scenario + "/feedback";

  useEffect(() => {
    let active = true;
    api(endpoint)
      .then((value) => active && setRows(value))
      .catch((reason) => active && setError(reason.message));
    return () => {
      active = false;
    };
  }, [endpoint]);

  async function send(path, state) {
    setBusy(true);
    setError("");
    try {
      const row = await api(endpoint, { path, state, note });
      setRows((current) => [...current.filter((r) => r.path !== row.path), row]);
      setStatus(LABELS[state] + ": " + row.path);
      if (state === "missed") setMissed("");
      setNote("");
    } catch (reason) {
      setStatus("");
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  async function withdraw(path) {
    setBusy(true);
    setError("");
    try {
      await api(endpoint + "?path=" + encodeURIComponent(path), undefined, "DELETE");
      setRows((current) => current.filter((r) => r.path !== path));
      setStatus("Withdrawn: " + path);
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="v3-model-details" open={rows.length > 0 || undefined}>
      <summary>Outcome feedback ({rows.length})</summary>
      <p className="result-note">
        Tell the tool what really happened: was the suggested file affected, or did the forecast miss one? Your answers stay on this
        computer and only help to study mistakes; the model does not learn from them.
      </p>
      <label className="v3-fields">
        Note (optional)
        <input
          maxLength={500}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      {selected && (
        <div className="v3-actions">
          <button type="button" disabled={busy} onClick={() => send(selected, "confirmed")}>
            Confirm {selected} is affected
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => send(selected, "rejected")}
          >
            Reject {selected}
          </button>
        </div>
      )}
      <form
        className="v3-fields"
        onSubmit={(event) => {
          event.preventDefault();
          if (missed.trim()) send(missed.trim(), "missed");
        }}
      >
        <label>
          Affected file the forecast did not show
          <input
            placeholder="src/package/module.py"
            maxLength={512}
            value={missed}
            disabled={busy}
            onChange={(event) => setMissed(event.target.value)}
          />
        </label>
        <button type="submit" disabled={busy || !missed.trim()}>
          Report missed file
        </button>
      </form>
      {rows.length > 0 && (
        <div className="v3-table">
        <table>
          <caption>Recorded feedback</caption>
          <thead>
            <tr>
              <th scope="col">File</th>
              <th scope="col">State</th>
              <th scope="col">Shown rank</th>
              <th scope="col">Note</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.path}>
                <td>{row.path}</td>
                <td>{LABELS[row.state]}</td>
                <td>{row.rank ?? "not shown"}</td>
                <td>{row.note}</td>
                <td>
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={() => withdraw(row.path)}
                  >
                    Withdraw
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
