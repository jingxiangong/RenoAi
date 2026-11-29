import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") return next("data:text/javascript,export%20%7B%7D", context);
    if (specifier.startsWith("@/")) return next(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (specifier.startsWith(".") && context.parentURL?.includes("/src/") && !specifier.endsWith(".ts")) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
const { listAccountRecords } = await import("../../src/server/account-data/repository.ts");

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

test("a shorter PostgREST page does not truncate an owner snapshot", async (context) => {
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
  const snapshot = await listAccountRecords("owner-a");
  assert.equal(snapshot.complete, true);
  assert.deepEqual(snapshot.requests.map(({ id }) => id), ["a", "b", "c"]);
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
