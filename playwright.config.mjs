import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";

const baseURL = "http://127.0.0.1:3301";
const secret = process.env.RENO_BROWSER_SESSION_SECRET ?? randomBytes(32).toString("hex");
process.env.RENO_BROWSER_SESSION_SECRET = secret;
const cloud = process.env.RENO_BROWSER_CLOUD === "1";
const supabaseURL = process.env.NEXT_PUBLIC_SUPABASE_URL;
if (cloud && (!supabaseURL || !["127.0.0.1", "localhost"].includes(new URL(supabaseURL).hostname)
    || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || !process.env.SUPABASE_SERVICE_ROLE_KEY)) {
  throw new Error("The cloud browser checks require credentials for a disposable Supabase on localhost.");
}

export default defineConfig({
  testDir: "tests/browser",
  testMatch: cloud ? "cloud.spec.mjs" : ["demo.spec.mjs", "security.spec.mjs"],
  timeout: 60_000,
  use: {
    baseURL,
    browserName: "chromium",
    viewport: { width: 390, height: 520 },
    launchOptions: process.env.RENO_BROWSER_EXECUTABLE
      ? { executablePath: process.env.RENO_BROWSER_EXECUTABLE }
      : {},
  },
  webServer: {
    command: process.env.RENO_BROWSER_USE_DEV === "1"
      ? "npm run dev -- --hostname 127.0.0.1 --port 3301"
      : "npm start -- --hostname 127.0.0.1 --port 3301",
    url: `${baseURL}/login`,
    timeout: 120_000,
    env: {
      AUTH_URL: baseURL,
      AUTH_SECRET: secret,
      AUTH_GOOGLE_ID: "synthetic-google-client",
      AUTH_GOOGLE_SECRET: "synthetic-google-secret",
      RENO_LEGACY_OWNER_SECRET: "",
      NEXT_PUBLIC_SUPABASE_URL: cloud ? supabaseURL : "",
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: cloud ? process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY : "",
      SUPABASE_SERVICE_ROLE_KEY: cloud ? process.env.SUPABASE_SERVICE_ROLE_KEY : "",
      QWEN_API_KEY: "",
      AI_DEMO_MODE: "true",
      AI_PAUSED: "false",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
