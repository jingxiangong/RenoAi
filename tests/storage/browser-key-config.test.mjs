import assert from "node:assert/strict";
import test from "node:test";

const publicName = "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY";
const privateName = "SUPABASE_SERVICE_ROLE_KEY";

function syntheticJwt(role) {
  const payload = Buffer.from(JSON.stringify({ role })).toString("base64url");
  return `synthetic.${payload}.signature`;
}

test("Next config blocks private Supabase keys before bundling public environment values", async () => {
  const previousPublic = process.env[publicName];
  const previousPrivate = process.env[privateName];
  try {
    process.env[privateName] = "private-fixture";
    for (const [name, value] of Object.entries({
      matching: "private-fixture", secret: "sb_secret_synthetic", jwt: syntheticJwt("service_role"),
    })) {
      process.env[publicName] = value;
      await assert.rejects(import(`../../next.config.ts?fixture=${name}`), /must use a publishable or anon key/);
    }

    process.env[publicName] = syntheticJwt("anon");
    await assert.doesNotReject(import("../../next.config.ts?fixture=anon"));
  } finally {
    if (previousPublic === undefined) delete process.env[publicName];
    else process.env[publicName] = previousPublic;
    if (previousPrivate === undefined) delete process.env[privateName];
    else process.env[privateName] = previousPrivate;
  }
});
