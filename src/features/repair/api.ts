type RepairEndpoint = "/api/problem-brief" | "/api/clarify" | "/api/confirm" | "/api/analyse";

export async function postRepair<T>(endpoint: RepairEndpoint, scope: string, input: object, fallback: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "x-reno-cache-scope": scope },
    body: JSON.stringify(input),
  });
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    const message = typeof body?.error === "string" ? body.error : fallback;
    if (response.status === 401 || (response.status === 409 && message.startsWith("Your signed-in account changed"))) {
      window.dispatchEvent(new Event("renoai:account-changed"));
    }
    throw new Error(message);
  }
  if (!body) throw new Error(fallback);
  return body as T;
}
