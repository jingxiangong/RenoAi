import { CloudSnapshotSchema } from "./records";

const MAX_SNAPSHOT_PAGES = 60;

export class AccountSnapshotAccessError extends Error {}

async function fetchPage(params: URLSearchParams, headers: Record<string, string>, signal: AbortSignal) {
  const path = params.size ? `/api/data?${params}` : "/api/data";
  const response = await fetch(path, { headers, cache: "no-store", signal });
  if (response.status === 304 || response.ok) return response;
  if (response.status === 401 || response.status === 409) throw new AccountSnapshotAccessError();
  const body = await response.json().catch(() => null);
  throw new Error(body?.error ?? "Unable to load saved records. Try again.");
}

export async function fetchCloudSnapshot(scope: string, knownTag: string | undefined, signal: AbortSignal) {
  const headers = { "x-reno-cache-scope": scope };
  const first = await fetchPage(new URLSearchParams(), knownTag ? { ...headers, "If-None-Match": knownTag } : headers, signal);
  if (first.status === 304 && knownTag) return { result: "unchanged" as const };

  const snapshot = CloudSnapshotSchema.parse(await first.json());
  if (snapshot.mode === "local") return { result: "snapshot" as const, snapshot };

  const tag = first.headers?.get("ETag") ?? undefined;
  let next = snapshot.nextCursor;
  let complete = snapshot.complete;
  for (let page = 1; next && page < MAX_SNAPSHOT_PAGES; page++) {
    const params = new URLSearchParams();
    if (next.property !== null) params.set("after_home", next.property);
    if (next.request !== null) params.set("after_repair", next.request);
    const response = await fetchPage(params, headers, signal);
    // A mixed revision must never be used to infer which records were deleted.
    if (!tag || response.headers?.get("ETag") !== tag) break;
    const data = CloudSnapshotSchema.parse(await response.json());
    if (data.mode !== "cloud") break;
    snapshot.properties.push(...data.properties);
    snapshot.requests.push(...data.requests);
    snapshot.skipped += data.skipped;
    complete = data.complete;
    next = data.nextCursor;
  }
  return {
    result: "snapshot" as const,
    snapshot: { ...snapshot, complete: complete && !next },
    tag,
  };
}
