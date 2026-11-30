import { timingSafeEqual } from "node:crypto";
import { runRetentionCleanup } from "@/server/storage/cleanup";
import { privateCloudConfigured } from "@/server/supabase";

export const maxDuration = 60;

const headers = { "Cache-Control": "no-store" };

function authorized(request: Request) {
  const secret = process.env.RENO_CLEANUP_SECRET?.trim() || process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(request.headers.get("Authorization") ?? "");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function POST(request: Request) {
  if (!authorized(request)) return Response.json({ error: "Authentication required." }, { status: 401, headers });
  if (!privateCloudConfigured()) return Response.json({ error: "Private cloud data is disabled." }, { status: 503, headers });

  try {
    const counts = await runRetentionCleanup();
    if (counts.moreWork) console.warn("RenoAI retention cleanup has a backlog.", counts);
    return Response.json(counts, { headers });
  } catch {
    console.error("RenoAI retention cleanup failed. Claimed entries remain retryable.");
    return Response.json({ error: "Cleanup did not complete. Retry after the cleanup lease expires." }, { status: 503, headers });
  }
}

// Vercel Cron invokes GET with its project-level bearer credential.
export const GET = POST;
