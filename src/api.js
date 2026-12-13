// Identifies this tab, so live updates can skip changes it made itself.
export const tabId = crypto.randomUUID?.() ?? String(Math.random());

let signedOut = () => {};
export const onSignedOut = (fn) => (signedOut = fn);

export async function api(method, path, body, options = {}) {
  const isBlob = body instanceof Blob;
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: {
        "x-tab-id": tabId,
        ...(body !== undefined && { "content-type": isBlob ? body.type : "application/json" }),
      },
      body: body === undefined || isBlob ? body : JSON.stringify(body),
      ...options,
    });
  } catch {
    throw Object.assign(new Error("Can't reach the server. Check your connection."), { offline: true });
  }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401 && !path.startsWith("/auth/")) signedOut();
  throw Object.assign(new Error(data.error ?? "Something went wrong"), { status: res.status, data });
}

// ---------- live updates ----------

const listeners = new Set();
let source;

export function connectEvents() {
  let dropped = false;
  source = new EventSource("/api/events");
  source.onmessage = (event) => {
    const change = JSON.parse(event.data);
    for (const fn of listeners) fn({ ...change, mine: change.by === tabId });
  };
  source.onerror = () => (dropped = true);
  source.onopen = () => {
    // Anything could have changed while disconnected.
    if (dropped) for (const fn of listeners) fn({ everything: true });
    dropped = false;
  };
  return () => source.close();
}

export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
