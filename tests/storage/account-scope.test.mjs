import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (specifier.startsWith(".") && context.parentURL?.includes("/src/") && !specifier.endsWith(".ts")) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
const { createLocalStore } = await import("../../src/features/account-data/store.ts");
const { RepairRequestSchema } = await import("../../src/schemas/repair-request.schema.ts");

const created_at = "2026-11-29T12:00:00.000Z";
const home = {
  id: "home_a", user_id: "user_local", home_type: "HDB", name: "My Home",
  address: { postal_code: "", address_line: "Thomson" }, created_at, revision: 1,
};

function repair(id, description = "Door rubbing the floor", fields = {}) {
  return {
    id, property_id: home.id, description, status: "analysing", analysis_stage: "extract",
    created_at, evidence: { photos: [], videos: [] }, ...fields,
  };
}

function mockBrowser(context) {
  const cache = new Map();
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: new EventTarget() },
    localStorage: {
      configurable: true,
      value: { getItem: (key) => cache.get(key), setItem: (key, value) => cache.set(key, value) },
    },
  });
  context.after(() => {
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  return cache;
}

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

function cloud(requests = [], fields = {}) {
  return response({ mode: "cloud", complete: true, skipped: 0, properties: [home], requests, ...fields });
}

function acknowledge(operation, revision) {
  const data = operation.data ? { ...operation.data, revision } : undefined;
  return response({ status: "ok", revision, data });
}

test("account scopes and signed-out access keep independent local data", async (context) => {
  const cache = mockBrowser(context);
  const fetch = context.mock.method(globalThis, "fetch", async () => response({ mode: "local" }));
  cache.set("renoai.requests", JSON.stringify([repair("unattributed")]));
  const first = createLocalStore("first");
  const second = createLocalStore("second");
  await first.syncFromCloud();
  await second.syncFromCloud();

  assert.equal(first.saveRequest(repair("first-request")), true);
  assert.equal(second.saveRequest(repair("second-request")), true);
  assert.deepEqual(first.requests().map(({ id }) => id), ["first-request"]);
  assert.deepEqual(second.requests().map(({ id }) => id), ["second-request"]);
  assert.deepEqual(createLocalStore(null).requests(), []);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [, options] }) => options.headers["x-reno-cache-scope"]), ["first", "second"]);
});

test("an old tab hides its browser cache after the session-scope check fails", async (context) => {
  mockBrowser(context);
  let changed = false;
  context.mock.method(globalThis, "fetch", async () =>
    changed ? response({ error: "Account changed" }, 409) : cloud([repair("original", undefined, { revision: 1 })]));
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.ok(store.request("original"));

  changed = true;
  await store.syncFromCloud(true);
  assert.equal(store.syncState().staleAccount, true);
  assert.deepEqual(store.requests(), []);
  assert.equal(store.saveRequest(repair("old-tab")), false);
});

test("malformed request entries are skipped and legacy media links are omitted", () => {
  const original = repair("legacy", undefined, {
    analysis_stage: undefined,
    evidence: {
      photos: [{ id: "image", type: "photo", storage_path: "owner/legacy/image.jpg", storage_url: "old-signed-url" }],
      videos: [{ id: "video", type: "video", storage_path: "owner/legacy/image.mp4", storage_url: "old-video-url" }],
    },
  });
  const parsed = RepairRequestSchema.parse(original);
  assert.equal(parsed.schema_version, 1);
  assert.equal(parsed.analysis_stage, "extract");
  assert.deepEqual(parsed.evidence.photos, [{ id: "image", type: "photo", storage_path: "owner/legacy/image.jpg" }]);
  assert.equal(parsed.evidence.videos[0].storage_path, "owner/legacy/image.mp4");
  assert.equal(RepairRequestSchema.safeParse({ ...original, schema_version: 999 }).success, false);
  assert.equal(RepairRequestSchema.safeParse({ ...original, status: "ready" }).success, false);
  assert.equal(RepairRequestSchema.safeParse({ ...original, analysis_stage: "final" }).success, false);
});

test("current records reject mismatched brief IDs while legacy data normalizes the links", () => {
  const request = repair("review", undefined, {
    status: "review", analysis_stage: "review",
    analysis: {
      is_complete: true, missing_questions: [],
      problem_brief: {
        request_id: "wrong", property_id: "wrong", property: "HDB", location: "Bedroom",
        affected_item: "Door", observed_problem: "Rubbing", customer_goal: "Adjust", dynamic_details: {},
      },
    },
  });
  const legacy = RepairRequestSchema.parse(request);
  assert.equal(legacy.analysis.problem_brief.request_id, request.id);
  assert.equal(legacy.analysis.problem_brief.property_id, request.property_id);
  assert.equal(RepairRequestSchema.safeParse({ ...request, schema_version: 1 }).success, false);
  assert.equal(RepairRequestSchema.safeParse(legacy).success, true);
});

test("cloud deep links hydrate from a fresh account and retain their own home", async (context) => {
  mockBrowser(context);
  context.mock.method(globalThis, "fetch", async () => cloud([repair("deep-link", undefined, { revision: 3 }), { id: "damaged" }], {
    properties: [home, { ...home, id: "home_b", name: "Another Home" }],
  }));
  const store = createLocalStore("first");
  assert.equal(store.request("deep-link"), undefined);
  await store.syncFromCloud();
  store.selectProperty("home_b");
  const item = store.request("deep-link");
  assert.equal(store.selectedProperty().id, "home_b");
  assert.equal(store.property(item.property_id).id, home.id);
  assert.equal(store.syncState().skipped, 1);
  assert.match(store.deleteProperty(home.id), /still uses this home/);
});

test("a failed edit survives refresh and retries the same version and mutation ID", async (context) => {
  mockBrowser(context);
  const saved = repair("existing", "Original description", { revision: 6 });
  const writeAttempts = [];
  let offline = true;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud([saved]);
    const operation = JSON.parse(options.body);
    writeAttempts.push(operation);
    if (offline) throw new Error("Network failed");
    return acknowledge(operation, 7);
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.saveRequest({ ...store.request("existing"), description: "My revised description" }), true);
  await assert.rejects(store.flushRequest("existing"), /Cloud save failed/);
  assert.equal(store.syncState().pending, 1);

  const refreshed = createLocalStore("first");
  await refreshed.syncFromCloud();
  assert.equal(refreshed.request("existing").description, "My revised description");
  assert.match(refreshed.syncState().error, /Cloud save failed/);
  offline = false;
  await refreshed.retrySync();
  assert.equal(refreshed.syncState().pending, 0);
  assert.equal(refreshed.request("existing").revision, 7);
  assert.equal(writeAttempts[0].baseRevision, 6);
  assert.equal(new Set(writeAttempts.map(({ mutationId }) => mutationId)).size, 1);
});

test("a failed deletion stays hidden after refresh and a stale cloud read", async (context) => {
  mockBrowser(context);
  const existing = repair("deleted", undefined, { revision: 4 });
  let offline = true;
  const delayedPull = Promise.withResolvers();
  let delayPull = false;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return delayPull ? delayedPull.promise : cloud([existing]);
    if (offline) throw new Error("Network failed");
    return acknowledge(JSON.parse(options.body), 5);
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  store.deleteRequest(existing.id);
  await assert.rejects(store.flushRequest(existing.id), /Cloud save failed/);

  const refreshed = createLocalStore("first");
  await refreshed.syncFromCloud();
  assert.equal(refreshed.request(existing.id), undefined);
  offline = false;
  await refreshed.retrySync();
  assert.equal(refreshed.syncState().pending, 0);
  delayPull = true;
  const pendingPull = refreshed.syncFromCloud(true);
  delayedPull.resolve(cloud([existing]));
  await pendingPull;
  assert.equal(refreshed.request(existing.id), undefined);
});

test("another device's deletion rejects a stale save and a late result", async (context) => {
  mockBrowser(context);
  const existing = repair("deleted-elsewhere", undefined, { revision: 2 });
  context.mock.method(globalThis, "fetch", async (_url, options) => !options.method
    ? cloud([existing])
    : response({ status: "deleted", error: "This record was deleted. Pending changes were kept on this device." }, 409));
  const store = createLocalStore("first");
  await store.syncFromCloud();
  const staleRequest = store.request(existing.id);
  store.saveRequest({ ...staleRequest, description: "My revised description" });
  await assert.rejects(store.flushRequest(existing.id), /record was deleted/);
  assert.equal(store.request(existing.id), undefined);
  assert.equal(store.syncState().pending, 1);
  assert.equal(store.acceptServerRequest({ ...staleRequest, revision: 3 }), false);
  assert.equal(store.saveRequest({ ...staleRequest, description: "Late stale update" }), false);
});

test("an old write acknowledgement advances the base version without rolling back a newer edit", async (context) => {
  mockBrowser(context);
  const existing = repair("edited", "Before changes", { revision: 1 });
  const firstWrite = Promise.withResolvers();
  const started = Promise.withResolvers();
  const nextStarted = Promise.withResolvers();
  const nextWrite = Promise.withResolvers();
  let calls = 0;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud([existing]);
    const operation = JSON.parse(options.body);
    calls++;
    if (calls === 1) {
      started.resolve(operation);
      return firstWrite.promise;
    }
    nextStarted.resolve(operation);
    return nextWrite.promise;
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  store.saveRequest({ ...store.request(existing.id), description: "First change" });
  const first = await started.promise;
  store.saveRequest({ ...store.request(existing.id), description: "Second change" });
  firstWrite.resolve(acknowledge(first, 2));
  const latest = await nextStarted.promise;
  assert.equal(latest.baseRevision, 2);
  assert.equal(store.request(existing.id).description, "Second change");
  assert.equal(store.syncState().pending, 1);
  nextWrite.resolve(acknowledge(latest, 3));
  assert.equal((await store.flushRequest(existing.id)).description, "Second change");
  assert.equal(store.syncState().pending, 0);
});

test("partial cloud snapshots preserve cached records, complete ones remove absent records", async (context) => {
  mockBrowser(context);
  let snapshot = cloud([repair("cached", undefined, { revision: 2 })]);
  context.mock.method(globalThis, "fetch", async () => snapshot);
  const store = createLocalStore("first");
  await store.syncFromCloud();
  snapshot = cloud([], { complete: false });
  await store.syncFromCloud(true);
  assert.ok(store.request("cached"));
  snapshot = cloud([]);
  await store.syncFromCloud(true);
  assert.equal(store.request("cached"), undefined);
});

test("verified legacy Demo records are adopted once after authenticated local-mode initialization", async (context) => {
  const cache = mockBrowser(context);
  cache.set("renoai.account.verified-email.properties", JSON.stringify([home]));
  cache.set("renoai.account.verified-email.requests", JSON.stringify([
    repair("local-demo"),
    repair("cloud-photo", undefined, {
      evidence: { photos: [{ id: "photo", type: "photo", storage_path: "owner/folder/photo.jpg" }], videos: [] },
    }),
  ]));
  let snapshot = response({ error: "Unavailable" }, 503);
  context.mock.method(globalThis, "fetch", async () => snapshot);
  const verified = createLocalStore("verified-account", "verified-email");
  await verified.syncFromCloud();
  assert.deepEqual(verified.requests(), []);
  assert.equal(cache.has("renoai.account.verified-email.adopted-by"), false);

  snapshot = cloud([]);
  const cloudAccount = createLocalStore("cloud-account", "verified-email");
  await cloudAccount.syncFromCloud();
  assert.deepEqual(cloudAccount.requests(), []);
  assert.equal(cache.has("renoai.account.verified-email.adopted-by"), false);

  snapshot = response({ mode: "local" });
  await verified.syncFromCloud(true);
  assert.deepEqual(verified.requests().map(({ id }) => id), ["local-demo"]);
  assert.equal(verified.property(home.id).id, home.id);
  assert.equal(cache.has("renoai.account.verified-email.requests"), true);
  const unverified = createLocalStore("another-account");
  await unverified.syncFromCloud();
  assert.deepEqual(unverified.requests(), []);
  const alreadyClaimedEmail = createLocalStore("new-account", "verified-email");
  await alreadyClaimedEmail.syncFromCloud();
  assert.deepEqual(alreadyClaimedEmail.requests(), []);
});

test("legacy records never infer review evidence from the old result timestamp", () => {
  const problem_brief = {
    request_id: "legacy-result", property_id: "different_home", property: "HDB", location: "Bedroom",
    affected_item: "Door", observed_problem: "Door rubs the floor", customer_goal: "Repair", dynamic_details: {},
  };
  const analysis = { problem_brief, is_complete: true, missing_questions: [] };
  const analysing = repair("legacy-result", undefined, { analysis_stage: undefined, analysis });
  const fromLegacy = RepairRequestSchema.parse(analysing);
  assert.equal(fromLegacy.analysis_stage, "review");
  assert.equal(fromLegacy.analysis.problem_brief.property_id, home.id);
  assert.equal(fromLegacy.confirmation, undefined);

  const legacy = {
    ...analysing, status: "ready",
    project: {
      request_id: "legacy-result", status: "ready", problem: problem_brief, evidence: analysing.evidence,
      pricing: { estimated_min_price: null, estimated_max_price: null, currency: "SGD", available: false },
      repair: { likely_issue: "Door hinge", urgency: "Low", recommended_work: "Inspect the hinge", estimated_duration: "Unknown", site_visit_required: true, confidence: "Low" },
      user_confirmation: { confirmed: true, confirmed_at: "2026-10-11T12:00:00.000Z" },
    },
  };
  const oldResult = RepairRequestSchema.parse(legacy);
  assert.deepEqual(oldResult.project.user_confirmation, { confirmed: false, confirmed_at: "" });
  assert.equal(oldResult.project.source, undefined);

  const newResult = RepairRequestSchema.parse({
    ...legacy, analysis_source: "demo", analysis_stage: "complete", brief_version: 2,
    confirmation: { confirmed: true, confirmed_at: created_at, brief_version: 2 },
    project: { ...legacy.project, source: "demo" },
  });
  assert.deepEqual(newResult.project.user_confirmation, { confirmed: true, confirmed_at: created_at, brief_version: 2 });
  assert.equal(newResult.project.source, "demo");
  assert.equal(RepairRequestSchema.safeParse({ ...newResult, brief_version: 3 }).success, false);
});

test("a confirmed remote deletion cannot be revived by a delayed save receipt", async (context) => {
  mockBrowser(context);
  const existing = repair("deleted-after-save", undefined, { revision: 6 });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  let removed = false;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud(removed ? [] : [existing]);
    started.resolve(JSON.parse(options.body));
    return delayed.promise;
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  const previous = store.request(existing.id);
  assert.equal(store.saveRequest({ ...previous, description: "User's retained edit" }, previous), true);
  const operation = await started.promise;
  const writing = store.flushRequest(existing.id);
  removed = true;
  await store.syncFromCloud(true);

  assert.equal(store.request(existing.id), undefined);
  assert.match(store.syncState().error, /record was deleted/);
  delayed.resolve(acknowledge(operation, 7));
  await assert.rejects(writing, /record was deleted/);
  assert.equal(store.request(existing.id), undefined);

  const reopened = createLocalStore("first");
  await reopened.syncFromCloud();
  assert.equal(reopened.request(existing.id), undefined);
  assert.equal(reopened.syncState().pending, 1);
});

test("focus rechecks the account while the outbox is busy without reading all records again", async (context) => {
  mockBrowser(context);
  const existing = repair("updated", undefined, { revision: 3 });
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const fetch = context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method === "HEAD") return response(null, 409);
    if (!options.method) return cloud([existing]);
    started.resolve(JSON.parse(options.body));
    return delayed.promise;
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  const previous = store.request(existing.id);
  store.saveRequest({ ...previous, description: "Pending edit" }, previous);
  const operation = await started.promise;
  await store.syncOnFocus();

  assert.equal(store.syncState().staleAccount, true);
  assert.equal(store.request(existing.id), undefined);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [, init] }) => init.method), [undefined, "POST", "HEAD"]);
  delayed.resolve(acknowledge(operation, 4));
});

test("an open home editor cannot overwrite a newer optimistic home edit from another tab", async (context) => {
  mockBrowser(context);
  const firstPost = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud([]);
    firstPost.resolve(JSON.parse(options.body));
    return delayed.promise;
  });
  const first = createLocalStore("first");
  const second = createLocalStore("first");
  await first.syncFromCloud();
  await second.syncFromCloud();
  const firstCopy = first.property(home.id);
  const secondCopy = second.property(home.id);
  assert.equal(first.saveProperty({ ...firstCopy, name: "Updated by first tab" }, firstCopy), true);
  const operation = await firstPost.promise;
  assert.equal(second.property(home.id).revision, secondCopy.revision);
  assert.equal(second.saveProperty({ ...secondCopy, name: "Stale second tab" }, secondCopy), false);
  assert.equal(second.property(home.id).name, "Updated by first tab");
  delayed.resolve(acknowledge(operation, 2));
});

test("a focus while the old session response is pending rechecks current cookies", async (context) => {
  mockBrowser(context);
  const existing = repair("account-a-record", undefined, { revision: 1 });
  const oldSessionResponse = Promise.withResolvers();
  let sessionChecks = 0;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud([existing]);
    assert.equal(options.method, "HEAD");
    sessionChecks++;
    return sessionChecks === 1 ? oldSessionResponse.promise : response(null, 409);
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  const firstFocus = store.syncOnFocus();
  assert.equal(sessionChecks, 1);

  const nextFocus = store.syncOnFocus();
  store.syncOnFocus();
  assert.equal(sessionChecks, 1);
  oldSessionResponse.resolve(response(null, 204));
  await Promise.all([firstFocus, nextFocus]);

  assert.equal(sessionChecks, 2);
  assert.equal(store.syncState().staleAccount, true);
  assert.equal(store.request(existing.id), undefined);
});
