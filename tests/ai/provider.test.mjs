import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";
import { z } from "zod";

const { requestQwen } = await import("../../src/server/ai/qwen.ts");
const { getAnalysisAvailability, qwenLimits } = await import("../../src/server/ai/config.ts");

function providerEnvironment(t) {
  const settings = {
    AI_DEMO_MODE: "false", AI_PAUSED: "false", QWEN_API_KEY: "local-test", QWEN_MODEL: "", QWEN_BASE_URL: "",
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:1", SUPABASE_SERVICE_ROLE_KEY: "local-test",
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, old] of Object.entries(previous)) {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  });
}

test("the Beta reservation limit can be configured below 500 but cannot be raised above it", (t) => {
  const previous = process.env.QWEN_BETA_CALL_LIMIT;
  t.after(() => {
    if (previous === undefined) delete process.env.QWEN_BETA_CALL_LIMIT;
    else process.env.QWEN_BETA_CALL_LIMIT = previous;
  });
  delete process.env.QWEN_BETA_CALL_LIMIT;
  assert.equal(qwenLimits().p_beta_call_limit, 500);
  process.env.QWEN_BETA_CALL_LIMIT = "175";
  assert.equal(qwenLimits().p_beta_call_limit, 175);
  process.env.QWEN_BETA_CALL_LIMIT = "1000";
  assert.equal(qwenLimits().p_beta_call_limit, 500);
});

test("live Qwen requires explicit opt-in and a pause prevents dispatch", async (t) => {
  providerEnvironment(t);
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected model fetch"));
  const callbacks = {
    beforeDispatch: async () => assert.fail("Unexpected dispatch"),
    onUsage: () => assert.fail("Unexpected usage"),
    onReceipt: () => assert.fail("Unexpected receipt"),
  };
  delete process.env.AI_DEMO_MODE;
  assert.equal(getAnalysisAvailability().mode, "demo");
  await assert.rejects(requestQwen({ ...modelInput(), callbacks }), { status: 503 });
  process.env.AI_DEMO_MODE = "flase";
  await assert.rejects(requestQwen({ ...modelInput(), callbacks }), { status: 503 });
  process.env.AI_DEMO_MODE = "false";
  assert.equal(getAnalysisAvailability().mode, "live");
  process.env.AI_PAUSED = " TRUE ";
  assert.equal(getAnalysisAvailability().paused, true);
  await assert.rejects(requestQwen({ ...modelInput(), callbacks }), { status: 503 });
  assert.equal(fetch.mock.callCount(), 0);
});

function modelInput() {
  return {
    stage: "extract", system: "Return JSON.", input: { report: "synthetic" },
    schema: z.object({ answer: z.string() }),
  };
}

test("model credentials require HTTPS outside loopback", async (t) => {
  providerEnvironment(t);
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected model fetch"));
  const callbacks = {
    beforeDispatch: async () => assert.fail("Unexpected dispatch"),
    onUsage: () => assert.fail("Unexpected usage"),
    onReceipt: () => assert.fail("Unexpected receipt"),
  };
  for (const url of ["http://provider.example.test/v1", "https://user@provider.example.test/v1", "https://provider.example.test/v1?query=1"]) {
    process.env.QWEN_BASE_URL = url;
    await assert.rejects(requestQwen({ ...modelInput(), callbacks }), { status: 503 });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("invalid model inputs do not download attached photos or authorize dispatch", async (t) => {
  providerEnvironment(t);
  const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected model fetch"));
  await assert.rejects(requestQwen({
    ...modelInput(),
    input: { description: "x".repeat(12_001) },
    prepareImages: async () => assert.fail("A rejected model request downloaded photos"),
    callbacks: {
      beforeDispatch: async () => assert.fail("Unexpected dispatch"),
      onUsage: () => assert.fail("Unexpected usage"),
      onReceipt: () => assert.fail("Unexpected receipt"),
    },
  }), { status: 400 });
  assert.equal(fetch.mock.callCount(), 0);
});

test("Qwen is never fetched when the final dispatch checkpoint denies the call", async (t) => {
  providerEnvironment(t);
  const fetch = t.mock.method(globalThis, "fetch", () => { assert.fail("Provider was called after dispatch was denied"); });
  const reason = new Error("Reservation was deleted");
  await assert.rejects(requestQwen({
    ...modelInput(),
    callbacks: {
      beforeDispatch: async () => { throw reason; },
      onUsage: () => assert.fail("Usage was invented"),
      onReceipt: () => assert.fail("Provider receipt was invented"),
    },
  }), reason);
  assert.equal(fetch.mock.callCount(), 0);
});

test("provider usage is recorded without accepting a non-stop tool-style completion", async (t) => {
  providerEnvironment(t);
  let dispatched = false;
  const observed = [];
  const usage = [];
  const fetch = t.mock.method(globalThis, "fetch", (_url, options) => {
    assert.equal(dispatched, true);
    assert.equal(JSON.parse(options.body).model, "qwen3.7-flash");
    assert.equal(JSON.parse(options.body).enable_thinking, false);
    return Promise.resolve(Response.json({
      choices: [{ message: { content: '{"answer":"well formed text"}' }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    }));
  });
  await assert.rejects(requestQwen({
    ...modelInput(),
    callbacks: {
      beforeDispatch: async () => { dispatched = true; },
      onUsage: (value) => usage.push(value),
      onReceipt: (value) => observed.push(value),
    },
  }), { status: 502 });
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(usage, [{ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 }]);
  assert.deepEqual(observed, [{ httpStatus: 200 }]);
});
