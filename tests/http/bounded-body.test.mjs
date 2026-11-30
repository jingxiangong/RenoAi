import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";

const { readBoundedRequestJson } = await import("../../src/server/http/bounded-body.ts");

test("an abandoned request releases a stalled body reader", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const request = new Request("https://renoai.invalid/api/data", {
    method: "POST", duplex: "half", signal: controller.signal, body,
  });

  const pending = readBoundedRequestJson(request, 10);
  controller.abort();

  await assert.rejects(pending, { status: 408 });
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});
