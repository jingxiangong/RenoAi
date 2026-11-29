import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { z } from "zod";

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return nextResolve("data:text/javascript,export{}", context);
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    if (["./repair-error", "./qwen-quota", "./config"].includes(specifier)) {
      return nextResolve(`${new URL(specifier, context.parentURL).href}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const { requestQwen } = await import("../../src/server/ai/qwen.ts");
after(() => hook.deregister());

function providerEnvironment(t) {
  const keys = ["QWEN_API_KEY", "QWEN_MODEL", "AI_PAUSED"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  process.env.QWEN_API_KEY = "local-test";
  process.env.QWEN_MODEL = "";
  process.env.AI_PAUSED = "false";
  t.after(() => {
    for (const [key, old] of Object.entries(previous)) {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    }
  });
}

function modelInput() {
  return {
    stage: "extract", system: "Return JSON.", input: { report: "synthetic" },
    schema: z.object({ answer: z.string() }),
  };
}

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
