import "server-only";

import { privateCloudConfigured } from "@/server/supabase";

export type AnalysisSource = "demo" | "live";

export function getAnalysisAvailability() {
  const mode: AnalysisSource = process.env.AI_DEMO_MODE === "true" ? "demo" : "live";
  const paused = process.env.AI_PAUSED === "true";
  const available = mode === "demo" || (!paused && privateCloudConfigured() && Boolean(process.env.QWEN_API_KEY?.trim()));
  return { mode, available, paused };
}

type LimitName =
  | "QWEN_ACCOUNT_DAILY_LIMIT"
  | "QWEN_SITE_DAILY_LIMIT"
  | "QWEN_ACCOUNT_CONCURRENT_LIMIT"
  | "QWEN_ACCOUNT_PER_MINUTE_LIMIT"
  | "QWEN_BETA_CALL_LIMIT"
  | "RENO_AI_STATUS_PER_MINUTE";

function positiveLimit(name: LimitName, fallback: number, max = 2_147_483_647) {
  const configured = process.env[name]?.trim();
  if (!configured) return fallback;
  const value = Number(configured);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`Invalid ${name}: expected an integer from 1 to ${max}`);
  }
  return value;
}

export function qwenLimits() {
  return {
    p_account_daily_limit: positiveLimit("QWEN_ACCOUNT_DAILY_LIMIT", 12),
    p_site_daily_limit: positiveLimit("QWEN_SITE_DAILY_LIMIT", 120),
    p_account_concurrent_limit: positiveLimit("QWEN_ACCOUNT_CONCURRENT_LIMIT", 1),
    p_account_per_minute_limit: positiveLimit("QWEN_ACCOUNT_PER_MINUTE_LIMIT", 3),
    p_beta_call_limit: positiveLimit("QWEN_BETA_CALL_LIMIT", 500),
  };
}

export function analysisStatusLimit() {
  return positiveLimit("RENO_AI_STATUS_PER_MINUTE", 30, 120);
}
