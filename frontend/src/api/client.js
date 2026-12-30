/** One readable sentence from any error body the server can send. */
export function errorText(status, value) {
  const detail = value?.detail ?? value?.error;
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail)) {
    const parts = detail.map((d) => {
      const field = d.loc?.filter((x) => x !== "body").join(" ");
      return field ? `${field}: ${d.msg}` : d.msg;
    });
    return "Check what you entered. " + parts.join("; ");
  }
  return `The app had a problem (error ${status}). Try again; if it keeps happening, restart it.`;
}

export async function api(path, body, method = body ? "POST" : "GET") {
  let response;
  try {
    response = await fetch(path, {
      method,
      ...(body
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
  } catch {
    throw new Error("Cannot reach the app. Check that it is still running, then try again.");
  }
  const value = await response.json().catch(() => null);
  if (!response.ok || value === null) {
    throw new Error(errorText(response.status, value));
  }
  return value;
}
