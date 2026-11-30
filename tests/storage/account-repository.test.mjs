import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";

const { listAccountRecords } = await import("../../src/server/account-data/repository.ts");
const { createRenoPrivateSupabase, localStorageModeConfigured, privateCloudConfigured } = await import("../../src/server/supabase.ts");

function privateClientFixture(context) {
  const values = { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:39999", SUPABASE_SERVICE_ROLE_KEY: "test-only" };
  const prior = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  context.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function row(id) {
  return {
    id, revision: 1, data: {
      id, property_id: "home", description: "Door rubs floor", status: "draft",
      created_at: "2026-11-29T00:00:00.000Z", evidence: { photos: [], videos: [] },
    },
  };
}

function page(rows, remaining) {
  const range = rows.length ? `0-${rows.length - 1}` : "*";
  return new Response(JSON.stringify(rows), {
    headers: { "Content-Type": "application/json", "Content-Range": `${range}/${remaining}` },
  });
}

test("a shorter PostgREST page still supplies a continuation for that owner", async (context) => {
  privateClientFixture(context);
  const seen = [];
  context.mock.method(globalThis, "fetch", async (input) => {
    const url = new URL(input);
    assert.equal(url.searchParams.get("owner_id"), "eq.owner-a");
    assert.equal(url.searchParams.get("deleted_at"), "is.null");
    if (url.pathname.endsWith("/reno_properties")) return page([], 0);
    const cursor = url.searchParams.get("id");
    seen.push(cursor);
    return cursor === "gt." ? page([row("a"), row("b")], 3) : page([row("c")], 1);
  });
  const first = await listAccountRecords("owner-a");
  assert.equal(first.complete, false);
  assert.deepEqual(first.nextCursor, { property: null, request: "b" });
  const next = await listAccountRecords("owner-a", first.nextCursor);
  assert.equal(next.complete, true);
  assert.deepEqual([...first.requests, ...next.requests].map(({ id }) => id), ["a", "b", "c"]);
  assert.deepEqual(seen, ["gt.", "gt.b"]);
});

test("an upstream page missing counted records produces an incomplete snapshot", async (context) => {
  privateClientFixture(context);
  context.mock.method(globalThis, "fetch", async (input) => (
    new URL(input).pathname.endsWith("/reno_properties") ? page([], 0) : page([], 4)
  ));
  const snapshot = await listAccountRecords("owner-a");
  assert.equal(snapshot.complete, false);
});

test("partial cloud settings and remote plaintext endpoints cannot select local Demo or send a service key", (context) => {
  privateClientFixture(context);
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  assert.equal(privateCloudConfigured(), false);
  assert.equal(localStorageModeConfigured(), false);
  for (const url of ["http://storage.example", "https://user@storage.example", "https://storage.example?key=fixture"]) {
    process.env.NEXT_PUBLIC_SUPABASE_URL = url;
    assert.throws(createRenoPrivateSupabase, /Private cloud data is unavailable/);
  }
});

test("a failed database read uses one uncached request and rejects transport redirects", async (context) => {
  privateClientFixture(context);
  const read = context.mock.method(globalThis, "fetch", async (_input, init) => {
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    return new Response("unavailable", { status: 503 });
  });
  const { error } = await createRenoPrivateSupabase().from("reno_requests").select("id").limit(1);
  assert.ok(error);
  assert.equal(read.mock.callCount(), 1);
});
