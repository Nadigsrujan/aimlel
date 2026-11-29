import React, { useEffect, useState } from "react";
import { api } from "../api/client.js";

export default function CandidateReview({ scenario, path }) {
  const [verdict, setVerdict] = useState("unsure");
  const [note, setNote] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = "/api/v3/scenarios/" + scenario + "/reviews";

  useEffect(() => {
    let active = true;
    setBusy(true);
    api(endpoint)
      .then((rows) => {
        if (!active) return;
        const previous = rows.find((row) => row.path === path);
        if (previous) {
          setVerdict(previous.verdict);
          setNote(previous.note);
          setStatus("Saved review loaded");
        }
      })
      .catch((reason) => active && setError(reason.message))
      .finally(() => active && setBusy(false));
    return () => {
      active = false;
    };
  }, [endpoint, path]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(endpoint, { path, verdict, note });
      setStatus("Review saved locally");
    } catch (reason) {
      setStatus("");
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="v3-model-details">
      <summary>Review this file suggestion</summary>
      <form className="v3-fields" onSubmit={save}>
        <label>
          Your assessment of {path}
          <select
            value={verdict}
            disabled={busy}
            onChange={(event) => setVerdict(event.target.value)}
          >
            <option value="unsure">Unsure</option>
            <option value="relevant">Relevant to the change</option>
            <option value="unrelated">Unrelated to the change</option>
          </select>
        </label>
        <label>
          Evidence or reason (optional)
          <textarea
            rows={2}
            maxLength={500}
            value={note}
            disabled={busy}
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <button type="submit" disabled={busy}>
          Save review
        </button>
      </form>
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
