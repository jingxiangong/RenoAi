import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";

const { runRetentionCleanup } = await import("../../src/server/storage/cleanup.ts");

test("the retention worker drains text-only batches and releases photos after Storage removal", async (context) => {
  const values = { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:39999", SUPABASE_SERVICE_ROLE_KEY: "test-only" };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  context.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const entry = { path: "owner/repair/photo.jpg", owner_id: "owner", request_id: "repair", cleanup_attempts: 1 };
  const order = [];
  let calls = 0;
  context.mock.method(globalThis, "fetch", async (input, init) => {
    const { pathname } = new URL(input);
    if (pathname.includes("/reno_prune_")) return Response.json(0);
    if (pathname.endsWith("/reno_claim_evidence_cleanup_batch")) {
      calls++;
      if (calls === 1) return Response.json({ entries: [], expired_repairs: 100, removed_operations: 0, more_work: true });
      assert.equal(calls, 2);
      return Response.json({ entries: [entry], expired_repairs: 1, removed_operations: 2, more_work: false });
    }
    if (pathname.endsWith("/object/repair-evidence")) {
      assert.equal(init.method, "DELETE");
      assert.deepEqual(JSON.parse(init.body), { prefixes: [entry.path] });
      order.push("storage");
      return Response.json([]);
    }
    assert.ok(pathname.endsWith("/reno_finish_evidence_cleanup"));
    assert.deepEqual(JSON.parse(init.body), { p_entries: [entry] });
    order.push("inventory");
    return Response.json(1);
  });

  assert.deepEqual(await runRetentionCleanup(), { removed: 1, expiredRepairs: 101, removedOperations: 2, moreWork: false });
  assert.deepEqual(order, ["storage", "inventory"]);
});
