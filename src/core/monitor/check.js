const TIMEOUT_MS = 20_000;

// One HTTP check. Never throws: a network failure just counts as down.
export async function checkMonitor(monitor) {
  const headers = {};
  if (monitor.username || monitor.password) {
    const creds = `${monitor.username ?? ""}:${monitor.password ?? ""}`;
    headers.authorization = `Basic ${Buffer.from(creds).toString("base64")}`;
  }

  const started = Date.now();

  try {
    const response = await fetch(monitor.url, {
      method: monitor.method,
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => {});
    return { up: response.ok, code: response.status, ms: Date.now() - started };
  } catch {
    return { up: false, code: null, ms: Date.now() - started };
  }
}
