import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { persistedAnalysisStage } from "../../src/lib/analysis-stage.ts";
import { executeClaimedOperation } from "../../src/server/repair/operation.ts";

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return nextResolve("data:text/javascript,export{}", context);
    if (specifier === "./repair-error" || specifier === "@/server/http/repair-error") {
      return nextResolve(new URL("../../src/server/http/repair-error.ts", import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
});
const { readBoundedJson } = await import("../../src/server/http/bounded-body.ts");
const { createLocalConfirmation, checkLocalConfirmation } = await import("../../src/server/repair/local-confirmation.ts");
after(() => hook.deregister());

test("denied quota, existing pending operations, and completed replays make zero provider calls", async () => {
  const run = () => { assert.fail("Provider was invoked without a fresh operation claim"); };
  const finish = () => { assert.fail("Operation finish was invoked without a fresh claim"); };
  await assert.rejects(executeClaimedOperation(async () => { throw new Error("Quota unavailable"); }, run, finish), /Quota unavailable/);
  await assert.rejects(executeClaimedOperation(async () => { throw new Error("Model outcome is unknown"); }, run, finish), /outcome is unknown/);
  assert.deepEqual(await executeClaimedOperation(async () => ({ state: "pending" }), run, finish), { state: "pending" });
  const saved = { state: "complete", request: { revision: 4 } };
  assert.deepEqual(await executeClaimedOperation(async () => saved, run, finish), saved);
});

test("a fresh claim sends one operation and records available usage even if provider validation fails", async () => {
  let providerCalls = 0;
  let finishCalls = 0;
  const error = new Error("Malformed provider JSON");
  const usage = { prompt_tokens: 32, total_tokens: 40 };
  const outcome = await executeClaimedOperation(async () => ({ state: "claimed" }), async (recordUsage) => {
    providerCalls++;
    recordUsage(usage);
    throw error;
  }, async (result, reportedUsage) => {
    finishCalls++;
    assert.equal(result.error, error);
    assert.deepEqual(reportedUsage, usage);
    return { state: "pending" };
  });
  assert.equal(providerCalls, 1);
  assert.equal(finishCalls, 1);
  assert.equal(outcome.state, "pending");
});

test("an uncertain database finish is reconciled by a later claim, not resubmitted as provider failure", async () => {
  let calls = 0;
  let finishes = 0;
  await assert.rejects(executeClaimedOperation(
    async () => ({ state: "claimed" }),
    async () => { calls++; return { analysis_stage: "review" }; },
    async (result) => {
      finishes++;
      assert.ok(result.data);
      throw new Error("Database receipt lost");
    },
  ), /Database receipt lost/);
  assert.equal(calls, 1);
  assert.equal(finishes, 1);
});

test("restored stage follows saved final or completed state and legacy unknown work returns to review", () => {
  const analysis = { missing_questions: [] };
  assert.equal(persistedAnalysisStage({ status: "analysing", analysis, analysis_stage: "final" }), "final");
  assert.equal(persistedAnalysisStage({ status: "analysing", analysis }), "review");
  assert.equal(persistedAnalysisStage({ status: "analysing" }), "extract");
  assert.equal(persistedAnalysisStage({ status: "collecting_info", analysis: { missing_questions: ["Where?"] } }), "clarify");
  assert.equal(persistedAnalysisStage({ status: "ready", analysis, project: {} }), "complete");
});

test("body cap rejects a declared oversized body without pulling it, and measures chunked bytes", async () => {
  let pulled = false;
  const stream = new ReadableStream({ pull() { pulled = true; } }, { highWaterMark: 0 });
  await assert.rejects(readBoundedJson({ headers: new Headers({ "content-length": "128" }), body: stream }, 32), { status: 413 });
  assert.equal(pulled, false);
  const bytes = new TextEncoder().encode('{"text":"é"}');
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 7));
      controller.enqueue(bytes.slice(7));
      controller.close();
    },
  });
  await assert.rejects(readBoundedJson({ headers: new Headers({ "content-length": "10" }), body }, 12), { status: 413 });
  assert.deepEqual(await readBoundedJson(new Response(bytes), 13), { text: "é" });
  await assert.rejects(readBoundedJson(new Response("{"), 10), { status: 400 });
});

test("local Demo confirmation binds the exact account, brief and version", () => {
  const prior = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = "unit-test-only-secret";
  try {
    const problem = {
      request_id: "repair",
      property_id: "home",
      property: "HDB",
      location: "Interior",
      affected_item: "Door",
      observed_problem: "The door sticks.",
      customer_goal: "Adjust the door",
      dynamic_details: {},
    };
    const confirmation = createLocalConfirmation("account-a", problem, 4);
    assert.doesNotThrow(() => checkLocalConfirmation("account-a", problem, confirmation));
    assert.throws(() => checkLocalConfirmation("account-b", problem, confirmation), { status: 409 });
    assert.throws(() => checkLocalConfirmation("account-a", { ...problem, customer_goal: "Replace it" }, confirmation), { status: 409 });
    assert.throws(() => checkLocalConfirmation("account-a", problem, { ...confirmation, brief_version: 5 }), { status: 409 });
  } finally {
    if (prior === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prior;
  }
});
