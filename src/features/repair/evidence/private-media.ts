type EvidenceMethod = "POST" | "PUT" | "PATCH" | "DELETE";

export async function requestPrivateMedia<T>(method: EvidenceMethod, scope: string, input: object, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(15_000);
  let response: Response;
  try {
    response = await fetch("/api/uploads", {
      method,
      headers: { "Content-Type": "application/json", "x-reno-cache-scope": scope },
      body: JSON.stringify(input),
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) throw new Error("Photo storage timed out. Try again.");
    throw error;
  }
  const body = await response.json().catch(() => null);
  if (response.status === 401 || body?.code === "account_changed") {
    window.dispatchEvent(new Event("renoai:account-changed"));
  }
  if (!response.ok || !body) {
    throw new Error(typeof body?.error === "string" ? body.error : "Photo storage is unavailable. Try again.");
  }
  return body as T;
}
