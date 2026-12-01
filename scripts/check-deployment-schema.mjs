import { storageProjectUrl } from "../src/server/storage/project-url.ts";

const requiredVersion = "202612010001";
const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const publicKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
const serverKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
const live = process.env.AI_DEMO_MODE?.trim().toLowerCase() === "false";

async function readSchemaVersion(url, key) {
  const endpoint = new URL("rest/v1/rpc/reno_release_schema_version", url.href.replace(/\/?$/, "/"));
  const response = await fetch(endpoint, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Accept-Profile": "public" },
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
    redirect: "error",
  }).catch(() => {
    throw new Error("RenoAI could not reach the Supabase Data API. Verify the project URL and connectivity.");
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error(`Supabase rejected the schema check (HTTP ${response.status}). Verify the server key belongs to the same project and can execute the version function.`);
  }

  const body = await response.json().catch(() => null);
  if (response.status === 404 && body?.code === "PGRST202") {
    throw new Error(`Supabase could not find the version function (PGRST202). Check the migration history through ${requiredVersion} and the PostgREST schema cache.`);
  }
  if (!response.ok) {
    throw new Error(`Supabase schema check returned HTTP ${response.status}. Verify the project URL and Data API settings.`);
  }
  if (typeof body !== "string" || !/^\d{12}$/.test(body)) {
    throw new Error("Supabase returned an unexpected schema version response. Verify the release version function and project URL.");
  }
  return body;
}

if (!rawUrl && !publicKey && !serverKey && !live) {
  console.log("RenoAI text-only Demo requires no database migration.");
} else {
  const url = storageProjectUrl();
  if (!url || !serverKey) throw new Error("RenoAI cloud deployment requires a valid Supabase URL and server key.");
  const version = await readSchemaVersion(url, serverKey);
  if (version !== requiredVersion) {
    throw new Error(`RenoAI requires Supabase schema ${requiredVersion}. The configured project reports ${version}. Check the migration history before redeploying.`);
  }
  console.log(`RenoAI verified Supabase schema ${requiredVersion}.`);
}
