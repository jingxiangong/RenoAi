import "server-only";

import { privateCloudConfigured } from "@/server/supabase";

const MiB = 1024 * 1024;
export const STORAGE_FILE_LIMIT_BYTES = 5 * MiB;
export const UPLOAD_CONTENT_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

function integerSetting(name: string, fallback: number, maximum: number) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, maximum) : fallback;
}

export function uploadMaxBytes() {
  return integerSetting("RENO_UPLOAD_MAX_BYTES", STORAGE_FILE_LIMIT_BYTES, STORAGE_FILE_LIMIT_BYTES);
}

export function accountStorageMaxBytes() {
  return integerSetting("RENO_ACCOUNT_STORAGE_BYTES", 50 * MiB, Number.MAX_SAFE_INTEGER);
}

export function siteStorageMaxBytes() {
  return integerSetting("RENO_SITE_STORAGE_BYTES", 1024 * MiB, Number.MAX_SAFE_INTEGER);
}

export function mediaReadTtlSeconds() {
  return integerSetting("RENO_MEDIA_READ_TTL_SECONDS", 600, 600);
}

export function mediaReadLinksPerMinute() {
  return integerSetting("RENO_MEDIA_READ_LINKS_PER_MINUTE", 60, 10_000);
}

export function retentionDays() {
  return integerSetting("RENO_RETENTION_DAYS", 7, 365);
}

export function uploadsPaused() {
  return /^(?:1|true)$/i.test(process.env.RENO_UPLOADS_PAUSED?.trim() ?? "");
}

export function uploadsAvailable() {
  return privateCloudConfigured()
    && Boolean(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim())
    && !uploadsPaused();
}
