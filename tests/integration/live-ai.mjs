import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { encode } from "next-auth/jwt";
import sharp from "sharp";

const supabaseURL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!supabaseURL || new URL(supabaseURL).hostname !== "127.0.0.1" || !serviceKey || !publishableKey) {
  throw new Error("Run this test only against an isolated Supabase on 127.0.0.1.");
}

const secret = randomBytes(32).toString("hex");
const browserCookieName = "authjs.session-token";
const nextBin = new URL("../../node_modules/next/dist/bin/next", import.meta.url).pathname;
const localDatabase = createClient(supabaseURL, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const processes = new Map();
const description = "My bedroom door rubs against the floor and will not close properly.";
const project = {
  likely_issue: "Door alignment", urgency: "Low", recommended_work: "Adjust the existing bedroom door alignment.",
  estimated_duration: "1 hour", site_visit_required: true, confidence: "Medium",
};

function problemEnvelope() {
  return {
    problem_brief: {
      request_id: "pending", property_id: "pending", property: "HDB", location: "Bedroom",
      affected_item: "Door", observed_problem: description, customer_goal: "Adjust the door alignment", dynamic_details: {},
    },
    is_complete: true,
    missing_questions: [],
  };
}

async function loopbackPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startApp(t, baseProviderURL, options = {}, processLog = []) {
  const port = await loopbackPort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
    env: {
      ...process.env,
      AUTH_SECRET: secret, AUTH_URL: origin, NEXT_TELEMETRY_DISABLED: "1",
      AI_DEMO_MODE: "false", AI_PAUSED: "false", QWEN_API_KEY: "isolated-qwen-stub", QWEN_BASE_URL: baseProviderURL,
      QWEN_REPAIR_MODEL: "repair-fixture", QWEN_MODEL: "",
      QWEN_ACCOUNT_DAILY_LIMIT: "2", QWEN_SITE_DAILY_LIMIT: "1000", QWEN_BETA_CALL_LIMIT: "500",
      QWEN_ACCOUNT_CONCURRENT_LIMIT: "1", QWEN_ACCOUNT_PER_MINUTE_LIMIT: "3", RENO_AI_STATUS_PER_MINUTE: "4",
      ...options,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (data) => processLog.push(String(data)));
  child.stderr.on("data", (data) => processLog.push(String(data)));
  processes.set(origin, child);
  t.after(() => stopApp(origin));
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) break;
    if (await fetch(`${origin}/login`).then((response) => response.ok).catch(() => false)) return origin;
    await delay(200);
  }
  throw new Error(`Next test server failed to start. ${processLog.join("").slice(-1800)}`);
}

async function stopApp(origin) {
  const child = processes.get(origin);
  if (!child) return;
  processes.delete(origin);
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill();
  });
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

async function account(maxAge) {
  const googleSubject = `ai-fixture-${randomUUID()}`;
  const email = `${googleSubject}@example.test`;
  const cookie = await encode({
    secret, salt: browserCookieName, maxAge,
    token: { sub: googleSubject, googleSubject, googleEmailVerified: true, email },
  });
  return {
    cookie: `${browserCookieName}=${cookie}`,
    scope: sha256(`renoai-browser-account:${sha256(`renoai-google-account:${googleSubject}`)}`),
    email,
  };
}

async function api(origin, identity, path, data, method = "POST", signal) {
  const response = await fetch(`${origin}/api/${path}`, {
    method,
    signal,
    headers: {
      "content-type": "application/json",
      ...(identity ? { cookie: identity.cookie, "x-reno-cache-scope": identity.scope } : {}),
    },
    body: data && JSON.stringify(data),
  });
  assert.equal(response.headers.getSetCookie().length, 0, `${path} verification must not refresh an older session`);
  return { status: response.status, body: await response.json() };
}

async function save(origin, identity, kind, data, baseRevision = 0) {
  const outcome = await api(origin, identity, "data", { kind, id: data.id, baseRevision, mutationId: randomUUID(), data });
  assert.equal(outcome.status, 200, JSON.stringify(outcome.body));
  return outcome.body.data;
}

async function createHome(origin, identity) {
  const id = randomUUID();
  await save(origin, identity, "property", {
    id, user_id: "fixture", name: "Test home", home_type: "HDB", address: { postal_code: "", address_line: "Synthetic home" },
    created_at: new Date().toISOString(),
  });
  return id;
}

function newRepair(home) {
  return {
    id: randomUUID(), property_id: home, description, created_at: new Date().toISOString(),
    status: "analysing", analysis_stage: "extract", evidence: { photos: [], videos: [] },
  };
}

async function transferPhoto({ bucket, path, token }, bytes) {
  const client = createClient(supabaseURL, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const file = new File([bytes], "fixture.png", { type: "image/png" });
  const upload = await client.storage.from(bucket).uploadToSignedUrl(path, token, file, {
    contentType: file.type, cacheControl: "0",
  });
  assert.ifError(upload.error);
}

async function uploadPhotos(origin, identity, draft, backgrounds = ["#3a5d72", "#743e5e"]) {
  const photos = [];
  for (const background of backgrounds) {
    const bytes = await sharp({ create: { width: 1600, height: 1000, channels: 3, background } }).png().toBuffer();
    const reservation = await api(origin, identity, "uploads", { requestId: draft.id, contentType: "image/png", size: bytes.length });
    assert.equal(reservation.status, 200, JSON.stringify(reservation.body));
    const { path } = reservation.body;
    await transferPhoto(reservation.body, bytes);
    const finalization = await api(origin, identity, "uploads", { requestId: draft.id, path }, "PUT");
    assert.equal(finalization.status, 200, JSON.stringify(finalization.body));
    photos.push({ id: randomUUID(), type: "photo", storage_path: path });
  }
  return photos;
}

async function waitForCalls(calls, count) {
  for (let attempt = 0; attempt < 200 && calls.length < count; attempt++) await delay(50);
  assert.equal(calls.length, count);
}

test("Next and Supabase enforce live operation reuse and fail closed before calling the Qwen stub", { timeout: 95_000 }, async (t) => {
  const calls = [];
  const provider = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      const defaultResult = payload.model === "repair-fixture" ? project : problemEnvelope();
      const entry = {
        model: payload.model, thinking: payload.enable_thinking, system: payload.messages[0].content,
        input: payload.messages.at(-1).content, complete: null,
      };
      const resume = new Promise((resolve) => {
        entry.complete = (result = defaultResult) => resolve(result);
        response.once("close", () => resolve(undefined));
      });
      calls.push(entry);
      const result = await resume;
      if (!result) {
        response.destroy();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(result) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      }));
    } catch {
      response.destroy();
    }
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  const providerURL = `http://127.0.0.1:${provider.address().port}/v1`;
  const authenticationLog = [];
  let app = await startApp(t, providerURL, {}, authenticationLog);
  const expired = await account(-120);
  assert.equal((await api(app, expired, "data", undefined, "GET")).status, 401);
  const first = await account();
  const second = await account();
  const home = await createHome(app, first);
  const otherHome = await createHome(app, second);
  const draft = await save(app, first, "request", { ...newRepair(home), status: "draft" });
  assert.equal((await api(app, first, "problem-brief", { request_id: draft.id, revision: draft.revision })).status, 409);
  const photos = await uploadPhotos(app, first, draft);
  const initial = await save(app, first, "request", { ...draft, status: "analysing", evidence: { photos, videos: [] } }, draft.revision);
  const other = await save(app, first, "request", newRepair(home));
  const uncertain = await save(app, second, "request", newRepair(otherHome));
  const operation = { request_id: initial.id, revision: initial.revision };
  const otherOperation = { request_id: other.id, revision: other.revision };

  assert.equal((await api(app, null, "problem-brief", operation)).status, 401);
  assert.equal((await api(app, { ...second, scope: first.scope }, "problem-brief", operation)).status, 409);
  assert.equal((await api(app, second, "problem-brief", operation)).status, 404);
  assert.equal(calls.length, 0);

  const extracting = api(app, first, "problem-brief", operation);
  await waitForCalls(calls, 1);
  assert.equal(calls[0].model, "qwen3.7-flash");
  assert.equal(calls[0].thinking, false);
  const providerImages = calls[0].input.slice(1).map(({ image_url }) => image_url.url);
  assert.equal(providerImages.length, 2);
  for (const image of providerImages) {
    const prefix = "data:image/jpeg;base64,";
    assert.ok(image.startsWith(prefix));
    const decoded = await sharp(Buffer.from(image.slice(prefix.length), "base64")).metadata();
    assert.equal(decoded.width, 1280);
    assert.equal(decoded.height, 800);
  }
  assert.equal((await api(app, first, "problem-brief", { ...operation, status_only: true })).status, 202);
  assert.equal((await api(app, first, "problem-brief", operation)).status, 202);
  assert.equal((await api(app, first, "problem-brief", otherOperation)).status, 429);
  assert.equal(calls.length, 1);
  const knownBrief = problemEnvelope();
  knownBrief.problem_brief.duration = "Unknown";
  calls[0].complete(knownBrief);
  const extraction = await extracting;
  assert.equal(extraction.status, 200, JSON.stringify(extraction.body));
  assert.equal(extraction.body.request.analysis_stage, "review");
  assert.equal(extraction.body.request.analysis.problem_brief.duration, "Unknown");
  assert.deepEqual(extraction.body.request.analysis.missing_questions, []);
  assert.equal(extraction.body.request.property_id, home);
  assert.deepEqual(extraction.body.request.evidence.photos.map(({ storage_path }) => storage_path), photos.map(({ storage_path }) => storage_path));
  assert.equal((await api(app, first, "problem-brief", operation)).status, 200);
  assert.equal((await api(app, first, "problem-brief", { ...otherOperation, status_only: true })).status, 404);
  const limitedStatus = await api(app, first, "problem-brief", operation);
  assert.equal(limitedStatus.status, 429);
  assert.match(limitedStatus.body.error, /status is being checked too often/);
  assert.equal(calls.length, 1);

  const confirmation = await api(app, first, "confirm", { request_id: initial.id, revision: extraction.body.request.revision });
  assert.equal(confirmation.status, 200, JSON.stringify(confirmation.body));
  assert.equal(confirmation.body.request.confirmation.brief_version, 1);
  const finalOperation = { request_id: initial.id, revision: confirmation.body.request.revision };
  const analysing = api(app, first, "analyse", finalOperation);
  await waitForCalls(calls, 2);
  assert.equal(calls[1].model, "repair-fixture");
  assert.equal(typeof calls[1].input, "string");
  assert.equal(JSON.parse(calls[1].input).request_id, undefined);
  const edit = confirmation.body.request;
  edit.analysis.problem_brief.customer_goal = "Inspect only";
  const edited = await save(app, first, "request", edit, edit.revision);
  assert.equal(edited.analysis_stage, "review");
  calls[1].complete();
  const final = await analysing;
  assert.equal(final.status, 409, JSON.stringify(final.body));
  const snapshot = await api(app, first, "data", undefined, "GET");
  assert.equal(snapshot.body.requests.find(({ id }) => id === initial.id).analysis.problem_brief.customer_goal, "Inspect only");
  assert.equal(snapshot.body.requests.find(({ id }) => id === initial.id).project, undefined);
  assert.equal((await api(app, first, "problem-brief", otherOperation)).status, 429);
  assert.equal(calls.length, 2);

  const uncertainOperation = { request_id: uncertain.id, revision: uncertain.revision };
  const startedAt = Date.now();
  const hanging = api(app, second, "problem-brief", uncertainOperation);
  await waitForCalls(calls, 3);
  const unknown = await hanging;
  assert.ok(Date.now() - startedAt >= 29_000, "The production provider timeout was not exercised.");
  assert.equal(unknown.status, 502, JSON.stringify(unknown.body));
  assert.match(unknown.body.error, /outcome is unknown/);
  await stopApp(app);
  app = await startApp(t, providerURL);
  const replay = await api(app, second, "problem-brief", { ...uncertainOperation, status_only: true });
  assert.equal(replay.status, 502, JSON.stringify(replay.body));
  assert.match(replay.body.error, /outcome is unknown/);
  assert.equal(calls.length, 3);

  const fresh = await save(app, second, "request", newRepair(otherHome));
  const pausedApp = await startApp(t, providerURL, { AI_PAUSED: "true" });
  const paused = await api(pausedApp, second, "problem-brief", { request_id: fresh.id, revision: fresh.revision });
  assert.equal(paused.status, 503, JSON.stringify(paused.body));
  assert.match(paused.body.error, /paused/);
  await stopApp(pausedApp);
  const disconnectedApp = await startApp(t, providerURL, { SUPABASE_SERVICE_ROLE_KEY: "" });
  assert.equal((await api(disconnectedApp, second, "problem-brief", uncertainOperation)).status, 503);
  await stopApp(disconnectedApp);

  const pendingUpload = await save(app, second, "request", { ...newRepair(otherHome), status: "draft" });
  const fixture = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#963f51" } }).png().toBuffer();
  const uploadInput = { requestId: pendingUpload.id, contentType: "image/png", size: fixture.length };
  const existingToken = await api(app, second, "uploads", uploadInput);
  assert.equal(existingToken.status, 200);
  const uploadsPausedApp = await startApp(t, providerURL, { RENO_UPLOADS_PAUSED: "true" });
  const blockedUpload = await api(uploadsPausedApp, second, "uploads", uploadInput);
  assert.equal(blockedUpload.status, 503);
  assert.equal(blockedUpload.body.token, undefined);
  await transferPhoto(existingToken.body, fixture);
  assert.equal((await api(uploadsPausedApp, second, "uploads", {
    requestId: pendingUpload.id, path: existingToken.body.path,
  }, "PUT")).status, 200);
  assert.equal(calls.length, 3);
  await stopApp(uploadsPausedApp);

  const client = new AbortController();
  const cancelOperation = { request_id: fresh.id, revision: fresh.revision };
  const canceled = api(app, second, "problem-brief", cancelOperation, "POST", client.signal);
  const stopped = assert.rejects(canceled, { name: "AbortError" });
  await waitForCalls(calls, 4);
  client.abort();
  await stopped;
  calls[3].complete();
  let observed;
  for (let attempt = 0; attempt < 3; attempt++) {
    observed = await api(app, second, "problem-brief", { ...cancelOperation, status_only: true });
    if (observed.status !== 202) break;
    await delay(150);
  }
  assert.equal(observed.status, 200, JSON.stringify(observed.body));
  assert.equal(calls.length, 4);

  // Use separate accounts and Next processes with the same final site slot.
  const today = new Date().toISOString().slice(0, 10);
  const { count, error } = await localDatabase.from("reno_qwen_calls").select("id", { count: "exact", head: true }).eq("usage_day", today);
  assert.ifError(error);
  assert.equal(typeof count, "number");
  const limits = { QWEN_SITE_DAILY_LIMIT: String(count + 1) };
  const [appA, appB] = await Promise.all([startApp(t, providerURL, limits), startApp(t, providerURL, limits)]);
  const [userA, userB] = await Promise.all([account(), account()]);
  const [homeA, homeB] = await Promise.all([createHome(appA, userA), createHome(appB, userB)]);
  const [requestA, requestB] = await Promise.all([
    save(appA, userA, "request", newRepair(homeA)),
    save(appB, userB, "request", newRepair(homeB)),
  ]);
  const contenders = [
    api(appA, userA, "problem-brief", { request_id: requestA.id, revision: requestA.revision }),
    api(appB, userB, "problem-brief", { request_id: requestB.id, revision: requestB.revision }),
  ];
  await waitForCalls(calls, 5);
  calls[4].complete();
  assert.deepEqual((await Promise.all(contenders)).map(({ status }) => status).sort(), [200, 429]);
  assert.equal(calls.length, 5);

  const total = await localDatabase.from("reno_qwen_calls").select("id", { count: "exact", head: true });
  assert.ifError(total.error);
  assert.ok(total.count >= 5 && total.count <= 500);
  const cappedApp = await startApp(t, providerURL, { QWEN_BETA_CALL_LIMIT: String(total.count) });
  const userC = await account();
  const homeC = await createHome(cappedApp, userC);
  const requestC = await save(cappedApp, userC, "request", newRepair(homeC));
  const overBudget = await api(cappedApp, userC, "problem-brief", { request_id: requestC.id, revision: requestC.revision });
  assert.equal(overBudget.status, 429);
  assert.match(overBudget.body.error, /total Beta AI allowance/);
  assert.equal(calls.length, 5);
  assert.ok(!authenticationLog.join("").includes(expired.email), "Auth logs must exclude expired session claims");

  await t.test("provider questions take priority over a contradictory completeness flag", async (t) => {
    const preview = await startApp(t, providerURL, {
      QWEN_ACCOUNT_DAILY_LIMIT: "6", QWEN_BETA_CALL_LIMIT: "50", RENO_UPLOADS_PAUSED: "true",
    });
    const user = await account();
    const home = await createHome(preview, user);
    const table = await save(preview, user, "request", { ...newRepair(home), description: "table broke", category_hint: "Water" });
    const question = "Which part of the table broke, and what is it doing now?";
    const extracting = api(preview, user, "problem-brief", { request_id: table.id, revision: table.revision });
    await waitForCalls(calls, 6);
    assert.match(calls[5].system, /hint conflicts with the reported item or symptoms, prioritize the concrete evidence/);
    const input = JSON.parse(calls[5].input);
    assert.equal(input.description, "table broke");
    assert.equal(input.selected_issue_type, "Water");
    const brief = {
      ...problemEnvelope().problem_brief, location: "Unknown", affected_item: "Table",
      observed_problem: "table broke", customer_goal: "Unknown", dynamic_details: { selected_issue_type: "Water" },
    };
    calls[5].complete({ problem_brief: brief, is_complete: true, missing_questions: [question] });
    const extracted = await extracting;
    assert.equal(extracted.status, 200, JSON.stringify(extracted.body));
    assert.equal(extracted.body.request.analysis_stage, "clarify");
    assert.equal(extracted.body.request.analysis.is_complete, false);
    assert.deepEqual(extracted.body.request.analysis.missing_questions, [question]);

    const answers = [{ question, answer: "A kitchen table leg joint came loose. I want to repair it." }];
    const clarifying = api(preview, user, "clarify", { request_id: table.id, revision: extracted.body.request.revision, answers });
    await waitForCalls(calls, 7);
    const clarification = JSON.parse(calls[6].input);
    assert.deepEqual(clarification.clarification_history, answers);
    assert.equal(clarification.existing_problem_brief.affected_item, "Table");
    const updatedBrief = { ...brief, location: "Kitchen", observed_problem: "A table leg joint came loose", customer_goal: "Repair the existing table" };
    calls[6].complete({ problem_brief: updatedBrief, is_complete: true, missing_questions: [] });
    const clarified = await clarifying;
    assert.equal(clarified.status, 200, JSON.stringify(clarified.body));
    assert.equal(clarified.body.request.analysis_stage, "review");
    const confirmed = await api(preview, user, "confirm", { request_id: table.id, revision: clarified.body.request.revision });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

    const analysing = api(preview, user, "analyse", { request_id: table.id, revision: confirmed.body.request.revision });
    await waitForCalls(calls, 8);
    assert.match(calls[7].system, /The confirmed facts take priority over that hint/);
    assert.equal(JSON.parse(calls[7].input).customer_goal, updatedBrief.customer_goal);
    const work = "Inspect the loosened joint and secure it before using the table again.";
    calls[7].complete({ ...project, likely_issue: "Loose table leg joint", recommended_work: work });
    const analysed = await analysing;
    assert.equal(analysed.status, 200, JSON.stringify(analysed.body));
    assert.equal(analysed.body.request.project.source, "live");
    assert.equal(analysed.body.request.project.problem.affected_item, "Table");
    assert.equal(analysed.body.request.project.repair.recommended_work, work);
  });

  await t.test("a photo does not replace a needed clarification about the homeowner's goal", async (t) => {
    const app = await startApp(t, providerURL);
    const user = await account();
    const home = await createHome(app, user);
    const draft = await save(app, user, "request", {
      ...newRepair(home), status: "draft", description: "The door is broken.", category_hint: "Door / Cabinet",
    });
    const photos = await uploadPhotos(app, user, draft, ["#3a5d72"]);
    const door = await save(app, user, "request", { ...draft, status: "analysing", evidence: { photos, videos: [] } }, draft.revision);
    const brief = {
      ...problemEnvelope().problem_brief,
      affected_item: "Wooden door", observed_problem: "Part of the lower door panel is detached", customer_goal: "Unknown",
    };
    const operation = { request_id: door.id, revision: door.revision };
    const extracting = api(app, user, "problem-brief", operation);
    await waitForCalls(calls, 9);
    const [text, photo] = calls[8].input;
    assert.equal(JSON.parse(text.text).description, draft.description);
    assert.equal(photo.type, "image_url");
    calls[8].complete({ problem_brief: brief, is_complete: true, missing_questions: [] });

    const extracted = await extracting;
    assert.equal(extracted.status, 200, JSON.stringify(extracted.body));
    const { request } = extracted.body;
    assert.equal(request.analysis_stage, "clarify");
    assert.equal(request.analysis.is_complete, false);
    assert.equal(request.analysis.problem_brief.customer_goal, "Unknown");
    assert.equal(request.analysis.missing_questions.length, 1);
    const [question] = request.analysis.missing_questions;
    assert.match(question, /\brepair\b.*\breplace\b.*\binspect\b/i);
    const replayed = await api(app, user, "problem-brief", operation);
    assert.equal(replayed.status, 200, JSON.stringify(replayed.body));
    assert.deepEqual(replayed.body.request.analysis.missing_questions, [question]);
    assert.equal(calls.length, 9);

    const answers = [{ question, answer: "I don't know yet and would like an assessment." }];
    const clarifying = api(app, user, "clarify", { request_id: door.id, revision: request.revision, answers });
    await waitForCalls(calls, 10);
    assert.deepEqual(JSON.parse(calls[9].input).clarification_history, answers);
    calls[9].complete({ problem_brief: brief, is_complete: false, missing_questions: [question] });
    const clarified = await clarifying;
    assert.equal(clarified.status, 200, JSON.stringify(clarified.body));
    assert.equal(clarified.body.request.analysis_stage, "review");
    assert.deepEqual(clarified.body.request.analysis.missing_questions, []);
    assert.equal(clarified.body.request.analysis.problem_brief.observed_problem, brief.observed_problem);
    assert.equal(calls.length, 10);
  });
});

test("cloud Demo analysis respects admission while saved status remains available", { timeout: 20_000 }, async (t) => {
  const app = await startApp(t, "http://127.0.0.1:1/v1", { AI_DEMO_MODE: "true", RENO_AI_STATUS_PER_MINUTE: "120" });
  const user = await account();
  const home = await createHome(app, user);
  const repair = await save(app, user, "request", newRepair(home));
  const input = { request_id: repair.id, revision: repair.revision };
  const { count: before, error } = await localDatabase.from("reno_qwen_calls").select("id", { count: "exact", head: true });
  assert.ifError(error);

  const first = await api(app, user, "problem-brief", input);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.request.analysis_source, "demo");

  // The loop also covers a fixture run spanning a UTC-minute boundary.
  let limited;
  for (let attempt = 0; attempt < 48; attempt++) {
    limited = await api(app, user, "problem-brief", input);
    if (limited.status !== 200) break;
  }
  assert.equal(limited?.status, 429, JSON.stringify(limited?.body));
  assert.match(limited.body.error, /Too many cloud analysis requests/);

  const saved = await api(app, user, "problem-brief", { ...input, status_only: true });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.request.revision, first.body.request.revision);
  const { count: after, error: ledgerError } = await localDatabase.from("reno_qwen_calls").select("id", { count: "exact", head: true });
  assert.ifError(ledgerError);
  assert.equal(after, before);
});

test("Vercel Cron expires a repair and its stored photos while keeping the home", { timeout: 25_000 }, async (t) => {
  const cronSecret = randomBytes(32).toString("hex");
  const app = await startApp(t, "http://127.0.0.1:1/v1", {
    AI_DEMO_MODE: "true", CRON_SECRET: cronSecret, RENO_CLEANUP_SECRET: "", RENO_RETENTION_DAYS: "7",
  });
  const user = await account();
  const home = await createHome(app, user);
  const draft = await save(app, user, "request", { ...newRepair(home), status: "draft" });
  const photos = await uploadPhotos(app, user, draft);
  const paths = photos.map(({ storage_path }) => storage_path);
  const owner = paths[0].split("/")[0];
  const storage = localDatabase.storage.from("repair-evidence");
  const homeRow = () => localDatabase.from("reno_properties").select("data,deleted_at").eq("owner_id", owner).eq("id", home).single();
  const repairRow = () => localDatabase.from("reno_requests").select("data,deleted_at,revision").eq("owner_id", owner).eq("id", draft.id).single();
  const operationRows = () => localDatabase.from("reno_repair_operations").select("state").eq("owner_id", owner).eq("request_id", draft.id);

  t.after(async () => {
    assert.ifError((await storage.remove(paths)).error);
    assert.ifError((await localDatabase.from("reno_evidence_objects").delete().eq("owner_id", owner).in("path", paths)).error);
    assert.ifError((await localDatabase.from("reno_requests").delete().eq("owner_id", owner).eq("id", draft.id)).error);
    assert.ifError((await localDatabase.from("reno_properties").delete().eq("owner_id", owner).eq("id", home)).error);
  });

  const submitted = await save(app, user, "request", { ...draft, status: "analysing", evidence: { photos, videos: [] } }, draft.revision);
  const extraction = await api(app, user, "problem-brief", { request_id: draft.id, revision: submitted.revision });
  assert.equal(extraction.status, 200, JSON.stringify(extraction.body));
  const beforeOperations = await operationRows();
  assert.ifError(beforeOperations.error);
  assert.deepEqual(beforeOperations.data, [{ state: "complete" }]);
  const expiredAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
  assert.ifError((await localDatabase.from("reno_properties").update({ updated_at: expiredAt }).eq("owner_id", owner).eq("id", home)).error);
  assert.ifError((await localDatabase.from("reno_requests").update({ updated_at: expiredAt }).eq("owner_id", owner).eq("id", draft.id)).error);
  assert.ifError((await localDatabase.from("reno_evidence_objects")
    .update({ cleanup_after: expiredAt, token_expires_at: expiredAt }).eq("owner_id", owner).in("path", paths)).error);

  const cleanupUrl = `${app}/api/internal/cleanup`;
  assert.equal((await fetch(cleanupUrl)).status, 401);
  assert.equal((await fetch(cleanupUrl, { headers: { Authorization: "Bearer invalid-fixture" } })).status, 401);
  for (const path of paths) assert.ifError((await storage.info(path)).error);

  const headers = { Authorization: `Bearer ${cronSecret}` };
  const cleared = await fetch(cleanupUrl, { headers });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.headers.get("cache-control"), "no-store");
  const { removedOperations, ...clearedCounts } = await cleared.json();
  assert.deepEqual(clearedCounts, { removed: photos.length, expiredRepairs: 1, moreWork: false });
  // Cron can also remove operations on tombstoned repairs from earlier browser tests.
  assert.ok(Number.isSafeInteger(removedOperations) && removedOperations >= beforeOperations.data.length);
  const afterOperations = await operationRows();
  assert.ifError(afterOperations.error);
  assert.deepEqual(afterOperations.data, []);

  const repaired = await repairRow();
  assert.ifError(repaired.error);
  assert.ok(repaired.data.deleted_at);
  assert.deepEqual(repaired.data.data, { id: draft.id });
  const property = await homeRow();
  assert.ifError(property.error);
  assert.equal(property.data.deleted_at, null);
  assert.equal(property.data.data.name, "Test home");
  const inventory = await localDatabase.from("reno_evidence_objects").select("path").eq("owner_id", owner).in("path", paths);
  assert.ifError(inventory.error);
  assert.deepEqual(inventory.data, []);
  for (const path of paths) {
    const { error } = await storage.info(path);
    assert.equal(Number(error?.statusCode ?? error?.status), 404);
  }

  const repeated = await fetch(cleanupUrl, { headers });
  assert.equal(repeated.status, 200);
  const { removedOperations: furtherOperations, ...repeatedCounts } = await repeated.json();
  assert.deepEqual(repeatedCounts, { removed: 0, expiredRepairs: 0, moreWork: false });
  assert.ok(Number.isSafeInteger(furtherOperations) && furtherOperations >= 0);
  const tombstone = await repairRow();
  assert.ifError(tombstone.error);
  assert.deepEqual(tombstone.data, repaired.data);
});
