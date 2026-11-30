import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";


const { appendAttachments, prepareRepairEvidence } = await import("../../src/features/repair/evidence/repair-evidence.ts");
const { requestPrivateMedia } = await import("../../src/features/repair/evidence/private-media.ts");

const attachment = (id, type = "image/jpeg", size = 3) => ({ id, file: new File([new Uint8Array(size)], `${id}.sample`, { type }) });

function useStorageFixture(context) {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://supabase.fixture.test",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic-publishable-key",
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    context.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
}

test("attachment selection excludes video, oversized photos and a third photo", () => {
  const first = attachment("first");
  const second = attachment("second", "image/png");
  const video = appendAttachments([first], [attachment("video", "video/mp4")], 5);
  assert.deepEqual(video.attachments, [first]);
  assert.match(video.error, /Choose a JPEG, PNG, or WebP photo/);
  const oversized = appendAttachments([first], [attachment("oversize", "image/jpeg", 6)], 5);
  assert.deepEqual(oversized.attachments, [first]);
  assert.match(oversized.error, /exceeds the photo size limit/);
  const third = appendAttachments([first, second], [attachment("third")], 5);
  assert.deepEqual(third.attachments, [first, second]);
  assert.match(third.error, /up to 2 photos/);
});

test("a failed second direct upload cancels both granted reservations", async (context) => {
  useStorageFixture(context);
  const actions = [];
  let reserved = 0;
  context.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input, "https://app.fixture.test");
    if (url.origin === "https://supabase.fixture.test") {
      const key = url.pathname.split("/").at(-1);
      assert.equal(options.method, "PUT");
      assert.equal(url.searchParams.get("token"), `signed-${key}`);
      assert.equal(options.body.get("cacheControl"), "0");
      actions.push(["direct", key]);
      return key === "2.jpg"
        ? Response.json({ message: "Transfer failed" }, { status: 503 })
        : Response.json({ Key: `evidence/fixture/${key}` });
    }
    assert.equal(url.pathname, "/api/uploads");
    assert.equal(new Headers(options.headers).get("x-reno-cache-scope"), "account-a");
    const body = JSON.parse(options.body);
    assert.equal(body.requestId, "draft-repair");
    if (options.method === "POST") {
      assert.equal(body.size, 3);
      assert.equal(body.contentType, "image/jpeg");
      const key = `${++reserved}.jpg`;
      actions.push(["reserve", key]);
      return Response.json({ bucket: "evidence", path: `fixture/${key}`, token: `signed-${key}` });
    }
    if (options.method === "PUT") {
      actions.push(["finalize", body.path]);
      return Response.json({ path: body.path });
    }
    assert.equal(options.method, "DELETE");
    actions.push(["cancel", ...body.paths]);
    return Response.json({ cancelled: true });
  });

  await assert.rejects(prepareRepairEvidence("draft-repair", [attachment("first"), attachment("second")], "account-a"), /Couldn't upload second/);
  assert.deepEqual(actions, [
    ["reserve", "1.jpg"], ["direct", "1.jpg"], ["finalize", "fixture/1.jpg"],
    ["reserve", "2.jpg"], ["direct", "2.jpg"], ["cancel", "fixture/1.jpg", "fixture/2.jpg"],
  ]);
});

test("leaving the composer aborts the transfer and cancels its reservation", async (context) => {
  useStorageFixture(context);
  const controller = new AbortController();
  const actions = [];
  context.mock.method(globalThis, "fetch", async (input, options) => {
    assert.equal(options.signal.aborted, false);
    if (new URL(input, "https://app.fixture.test").origin === "https://supabase.fixture.test") {
      actions.push("transfer");
      controller.abort();
      options.signal.throwIfAborted();
    }
    actions.push(options.method);
    if (options.method === "POST") return Response.json({ bucket: "evidence", path: "fixture/1.jpg", token: "signed-1.jpg" });
    assert.deepEqual(JSON.parse(options.body).paths, ["fixture/1.jpg"]);
    return Response.json({ cancelled: true });
  });

  await assert.rejects(prepareRepairEvidence("draft-repair", [attachment("first")], "account-a", controller.signal), { name: "AbortError" });
  assert.deepEqual(actions, ["POST", "transfer", "DELETE"]);
});

test("a stale upload tab signals account invalidation on a scope mismatch", async (context) => {
  const browser = new EventTarget();
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  context.after(() => { delete globalThis.window; });
  let accountChecks = 0;
  browser.addEventListener("renoai:account-changed", () => { accountChecks++; });
  context.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(new Headers(options.headers).get("x-reno-cache-scope"), "original-account");
    return Response.json({ code: "account_changed", error: "Reload this page." }, { status: 409 });
  });
  await assert.rejects(requestPrivateMedia("POST", "original-account", { requestId: "draft" }), /Reload this page/);
  assert.equal(accountChecks, 1);
});
