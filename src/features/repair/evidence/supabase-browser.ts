"use client";

import { createClient } from "@supabase/supabase-js";

export function createEvidenceUploadClient(signal?: AbortSignal) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error("Supabase is not configured");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: false },
    global: {
      fetch(input, init) {
        const timeout = AbortSignal.timeout(60_000);
        const signals = [timeout];
        if (signal) signals.push(signal);
        if (init?.signal) signals.push(init.signal);
        return fetch(input, { ...init, signal: AbortSignal.any(signals) });
      },
    },
  });
}
