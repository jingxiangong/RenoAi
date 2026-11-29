import "server-only";

import { createClient } from "@supabase/supabase-js";

export const EVIDENCE_BUCKET = "repair-evidence";

function required(name: "NEXT_PUBLIC_SUPABASE_URL" | "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY" | "SUPABASE_SERVICE_ROLE_KEY") {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not configured`);
  return value;
}

const authOptions = { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false };
const privateFetch: typeof fetch = (input, init) => {
  const timeout = AbortSignal.timeout(10_000);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(input, { ...init, signal });
};

export function privateCloudConfigured() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function createRenoPrivateSupabase() {
  return createClient(
    required("NEXT_PUBLIC_SUPABASE_URL"),
    required("SUPABASE_SERVICE_ROLE_KEY"),
    { auth: authOptions, global: { fetch: privateFetch } },
  );
}

export function createRenoPublicSupabase() {
  return createClient(
    required("NEXT_PUBLIC_SUPABASE_URL"),
    required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
    { auth: authOptions },
  );
}

export const createRenoQuotaSupabase = createRenoPrivateSupabase;
