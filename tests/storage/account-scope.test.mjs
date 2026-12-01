import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";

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
  assert.equal(first.selectedProperty(), undefined);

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

test("a new repair rejected by capacity can be discarded without writing a tombstone", async (context) => {
  mockBrowser(context);
  const mutations = [];
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud();
    mutations.push(options.method);
    return response({ status: "active_limit", error: "Saved repair limit reached." }, 409);
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();

  assert.equal(store.saveRequest(repair("overflow")), true);
  await assert.rejects(() => store.flushRequest("overflow"), /Saved repair limit reached/);
  assert.equal(store.syncState().pending, 1);
  assert.equal(store.deleteRequest("overflow"), true);
  assert.equal(store.request("overflow"), undefined);
  assert.equal(store.syncState().pending, 0);
  assert.deepEqual(mutations, ["POST"]);
});

test("an unchanged complete cloud snapshot reuses the local records", async (context) => {
  mockBrowser(context);
  const tag = '"complete-version"';
  let requests = 0;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (++requests === 1) {
      return { ...cloud([repair("saved", undefined, { revision: 1 })]), headers: new Headers({ ETag: tag }) };
    }
    assert.equal(options.headers["If-None-Match"], tag);
    return new Response(null, { status: 304, headers: { ETag: tag } });
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  await store.syncFromCloud(true);
  assert.equal(store.request("saved")?.revision, 1);
  assert.equal(store.syncState().error, null);
});

test("locally confirmed rows invalidate a historical snapshot validator", async (context) => {
  mockBrowser(context);
  const tag = '"empty-history"';
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method === "POST") return acknowledge(JSON.parse(options.body), 1);
    assert.equal(options.headers["If-None-Match"], undefined);
    return { ...cloud(), headers: new Headers({ ETag: tag }) };
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.saveRequest(repair("created-then-deleted")), true);
  await store.flushRequest("created-then-deleted");
  assert.ok(store.request("created-then-deleted"));
  // The server history can return to the original version after deletion.
  await store.syncFromCloud(true);
  assert.equal(store.request("created-then-deleted"), undefined);
});

test("a snapshot changed between pages does not remove records or cache its validator", async (context) => {
  mockBrowser(context);
  let call = 0;
  context.mock.method(globalThis, "fetch", async (url, options) => {
    call++;
    if (call === 1) {
      return { ...cloud([repair("cached", undefined, { revision: 1 })]), headers: new Headers({ ETag: '"before"' }) };
    }
    if (call === 2) {
      assert.equal(options.headers["If-None-Match"], '"before"');
      const partial = cloud([repair("first-page", undefined, { revision: 1 })], {
        complete: false, nextCursor: { property: null, request: "first-page" },
      });
      return { ...partial, headers: new Headers({ ETag: '"page-start"' }) };
    }
    if (call === 3) {
      assert.match(url, /after_repair=first-page$/);
      return { ...cloud(), headers: new Headers({ ETag: '"different"' }) };
    }
    assert.equal(options.headers["If-None-Match"], undefined);
    return cloud();
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  await store.syncFromCloud(true);
  assert.ok(store.request("cached"));
  assert.match(store.syncState().error, /Some saved records/);
  await store.syncFromCloud(true);
  assert.equal(store.request("cached"), undefined);
});

test("large cloud snapshots stay visible if only the browser outbox fits on disk", async (context) => {
  const cache = mockBrowser(context);
  context.mock.method(localStorage, "setItem", (key, value) => {
    if (value.length > 1500) throw new Error("Quota exceeded");
    cache.set(key, value);
  });
  context.mock.method(globalThis, "fetch", async (_url, options) => options.method
    ? response({ error: "Save temporarily unavailable" }, 503)
    : cloud(Array.from({ length: 12 }, (_, index) => repair(`saved-${index}`, undefined, { revision: 1 }))));
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.requests().length, 12);
  assert.equal(store.saveRequest({ ...store.request("saved-0"), description: "Edited door issue" }), true);
  await assert.rejects(() => store.flushRequest("saved-0"), /Save temporarily unavailable/);
  const persisted = JSON.parse(cache.get("renoai.account.first.v1"));
  assert.equal(persisted.cachedRecordsInMemory, true);
  assert.deepEqual(persisted.requests, []);
  assert.equal(persisted.pending[0].data.description, "Edited door issue");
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
  assert.match(store.deleteProperty(home.id), /linked repair requests/);
});

test("local home deletion removes only its confirmed linked repairs", async (context) => {
  mockBrowser(context);
  context.mock.method(globalThis, "fetch", async () => response({ mode: "local" }));
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.saveProperty(home), true);
  assert.equal(store.saveProperty({ ...home, id: "home_b" }), true);
  assert.equal(store.saveRequest(repair("linked")), true);
  assert.equal(store.saveRequest(repair("unrelated", undefined, { property_id: "home_b" })), true);

  assert.equal(store.hasPropertyRepairs(home.id), true);
  assert.match(store.deleteProperty(home.id), /linked repair requests/);
  assert.equal(store.deleteProperty(home.id, true), null);
  assert.deepEqual(store.properties().map(({ id }) => id), ["home_b"]);
  assert.deepEqual(store.requests().map(({ id }) => id), ["unrelated"]);
  assert.equal(store.saveRequest(repair("linked")), false);
});

test("confirmed cloud home deletion retries as one mutation and keeps linked reports hidden", async (context) => {
  mockBrowser(context);
  const saved = repair("linked", undefined, { revision: 2 });
  const operations = [];
  let offline = true;
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud([saved]);
    operations.push(JSON.parse(options.body));
    if (offline) throw new Error("Network failed");
    return response({ status: "ok", revision: 2, deletedRepairs: [{ id: saved.id, revision: 3 }] });
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.deleteProperty(home.id, true), null);
  assert.equal(store.property(home.id), undefined);
  assert.equal(store.request(saved.id), undefined);
  await store.retrySync();
  assert.equal(store.syncState().pending, 1);

  const refreshed = createLocalStore("first");
  await refreshed.syncFromCloud();
  assert.equal(refreshed.request(saved.id), undefined);
  offline = false;
  await refreshed.retrySync();
  await refreshed.syncFromCloud(true);
  assert.equal(refreshed.syncState().pending, 0);
  assert.equal(refreshed.property(home.id), undefined);
  assert.equal(refreshed.request(saved.id), undefined);
  assert.ok(operations.every(({ kind, cascadeRepairs }) => kind === "property" && cascadeRepairs));
  assert.equal(new Set(operations.map(({ mutationId }) => mutationId)).size, 1);
});

test("an unlisted linked repair requires a new confirmation to remove a home", async (context) => {
  mockBrowser(context);
  const operations = [];
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return cloud();
    const operation = JSON.parse(options.body);
    operations.push(operation);
    return operation.cascadeRepairs
      ? response({ status: "ok", revision: 2, deletedRepairs: [{ id: "unlisted", revision: 2 }] })
      : response({ status: "property_in_use", error: "This home now has linked repair requests." }, 409);
  });
  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.hasPropertyRepairs(home.id), false);
  assert.equal(store.deleteProperty(home.id), null);
  await store.retrySync();
  assert.equal(store.property(home.id)?.id, home.id);
  assert.equal(store.hasPropertyRepairs(home.id), true);
  assert.match(store.deleteProperty(home.id), /linked repair requests/);

  assert.equal(store.deleteProperty(home.id, true), null);
  await store.retrySync();
  assert.equal(store.property(home.id), undefined);
  assert.deepEqual(operations.map(({ cascadeRepairs }) => cascadeRepairs), [undefined, true]);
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

test("a cloud cache keeps pending edits when the server falls back to local mode", async (context) => {
  mockBrowser(context);
  const saved = repair("existing", "Cloud description", { revision: 6 });
  const mutations = [];
  let server = "offline";
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    if (!options.method) return server === "local" ? response({ mode: "local" }) : cloud([saved]);
    const operation = JSON.parse(options.body);
    mutations.push(operation);
    if (server === "offline") return response({ error: "Cloud is unavailable." }, 503);
    return acknowledge(operation, 7);
  });

  const store = createLocalStore("first");
  await store.syncFromCloud();
  assert.equal(store.saveRequest({ ...saved, description: "Updated description" }), true);
  await assert.rejects(store.flushRequest(saved.id), /Cloud is unavailable/);

  server = "local";
  const reopened = createLocalStore("first");
  await reopened.syncFromCloud();
  assert.equal(reopened.syncState().mode, "unavailable");
  assert.equal(reopened.syncState().pending, 1);
  assert.match(reopened.syncState().error, /Private cloud data is disabled/);
  assert.equal(reopened.request(saved.id).description, "Updated description");
  assert.equal(mutations.length, 1);

  server = "online";
  await reopened.retrySync();
  assert.equal(reopened.syncState().pending, 0);
  assert.equal(reopened.request(saved.id).revision, 7);
  assert.equal(mutations[1].mutationId, mutations[0].mutationId);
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
