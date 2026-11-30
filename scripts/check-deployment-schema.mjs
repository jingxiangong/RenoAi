import { storageProjectUrl } from "../src/server/storage/project-url.ts";

const requiredVersion = "202611300005";
const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
const serverKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
const live = process.env.AI_DEMO_MODE?.trim().toLowerCase() === "false";

if (!rawUrl && !publicKey && !serverKey && !live) {
  console.log("RenoAI text-only Demo requires no database migration.");
} else {
  const url = storageProjectUrl();
  if (!url || !serverKey) throw new Error("RenoAI cloud deployment requires a valid Supabase URL and server key.");
  const endpoint = new URL("rest/v1/rpc/reno_release_schema_version", url.href.replace(/\/?$/, "/"));
  const version = await fetch(endpoint, {
    headers: { apikey: serverKey, Authorization: `Bearer ${serverKey}` },
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
    redirect: "error",
  }).then((response) => response.ok ? response.json() : null).catch(() => null);
  if (version !== requiredVersion) {
    throw new Error(`RenoAI could not verify Supabase schema ${requiredVersion}. Apply the pending migrations and confirm project credentials before redeploying.`);
  }
  console.log(`RenoAI verified Supabase schema ${requiredVersion}.`);
}
