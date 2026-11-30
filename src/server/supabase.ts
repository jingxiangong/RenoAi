import "server-only";

import { createClient } from "@supabase/supabase-js";
import { storageProjectUrl } from "./storage/project-url";

export const EVIDENCE_BUCKET = "repair-evidence";

const authOptions = { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false };
const privateFetch: typeof fetch = (input, init) => {
  const timeout = AbortSignal.timeout(10_000);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal, cache: "no-store", redirect: "error" });
};

export function privateCloudConfigured() {
  return Boolean(storageProjectUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function localStorageModeConfigured() {
  return !process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
    && !process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
    && !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
}

export function createRenoPrivateSupabase() {
  const url = storageProjectUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new Error("Private cloud data is unavailable. Check the Supabase URL and server key.");
  return createClient(
    url.href,
    key,
    { auth: authOptions, db: { retry: false }, global: { fetch: privateFetch } },
  );
}
