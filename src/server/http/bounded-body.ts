import { RepairApiError } from "./repair-error";

const BODY_READ_TIMEOUT_MS = 10_000;

export async function readBoundedBody(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const size = request.headers.get("content-length");
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > maxBytes)) {
    throw new RepairApiError(413, "The request exceeds its size limit.");
  }
  if (!request.body) return new Uint8Array(0);

  const reader = request.body.getReader();
  const cancelRead = () => void reader.cancel().catch(() => undefined);
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    if (signal?.aborted) cancelRead();
    signal?.addEventListener("abort", cancelRead, { once: true });
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw new RepairApiError(408, "The request body timed out.");
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        cancelRead();
        throw new RepairApiError(413, "The request exceeds its size limit.");
      }
      chunks.push(value);
    }
  } finally {
    signal?.removeEventListener("abort", cancelRead);
    reader.releaseLock();
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function readBoundedJson(request: Pick<Request, "headers" | "body">, maxBytes: number, signal?: AbortSignal): Promise<unknown> {
  const bytes = await readBoundedBody(request, maxBytes, signal);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new RepairApiError(400, "The request body must contain valid JSON.");
  }
}

export function readBoundedRequestJson(request: Request, maxBytes: number) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(BODY_READ_TIMEOUT_MS)]);
  return readBoundedJson(request, maxBytes, signal);
}
