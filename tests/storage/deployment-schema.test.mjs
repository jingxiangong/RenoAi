import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const scriptPath = fileURLToPath(new URL("../../scripts/check-deployment-schema.mjs", import.meta.url));
const syntheticKey = "only-a-test-credential";

test("the deployment check accepts the current schema and reports safe failure details", async (t) => {
  const migrations = await readdir(new URL("../../supabase/migrations/", import.meta.url));
  const currentVersion = migrations.sort().at(-1).split("_")[0];
  let reply;
  let received;
  const server = createServer((request, response) => {
    received = { url: request.url, profile: request.headers["accept-profile"] };
    response.writeHead(reply.status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(reply.body));
  });
  t.after(() => { server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const run = () => exec(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${server.address().port}`,
      SUPABASE_SERVICE_ROLE_KEY: syntheticKey,
    },
  });

  reply = { status: 200, body: currentVersion };
  const { stdout } = await run();
  assert.ok(stdout.includes(`verified Supabase schema ${currentVersion}`));
  assert.deepEqual(received, { url: "/rest/v1/rpc/reno_release_schema_version", profile: "public" });

  const failures = [
    { status: 200, body: "202611300005", message: /configured project reports 202611300005/ },
    { status: 401, body: { message: syntheticKey }, message: /rejected the schema check \(HTTP 401\)/ },
    { status: 404, body: { code: "PGRST202", message: syntheticKey }, message: /could not find the version function \(PGRST202\)/ },
    { status: 404, body: { message: syntheticKey }, message: /schema check returned HTTP 404/ },
    { status: 200, body: syntheticKey, message: /unexpected schema version response/ },
  ];
  for (const { status, body, message } of failures) {
    reply = { status, body };
    await assert.rejects(run, (error) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, message);
      assert.equal(error.stderr.includes(syntheticKey), false);
      return true;
    });
  }
});
