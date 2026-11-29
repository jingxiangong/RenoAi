import { timingSafeEqual } from "node:crypto";
import { retentionDays } from "@/server/storage/settings";
import { createRenoPrivateSupabase, EVIDENCE_BUCKET, privateCloudConfigured } from "@/server/supabase";

const headers = { "Cache-Control": "no-store" };

function authorized(request: Request) {
  const secret = process.env.RENO_CLEANUP_SECRET?.trim();
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(request.headers.get("Authorization") ?? "");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export async function POST(request: Request) {
  if (!authorized(request)) return Response.json({ error: "Authentication required." }, { status: 401, headers });
  if (!privateCloudConfigured()) return Response.json({ error: "Private cloud data is disabled." }, { status: 503, headers });
  const supabase = createRenoPrivateSupabase();
  const cutoff = new Date(Date.now() - retentionDays() * 86_400_000).toISOString();
  let claimed = 0;
  try {
    const [{ data, error }, ...prunedWindows] = await Promise.all([
      supabase.rpc("reno_claim_evidence_cleanup", { p_before: cutoff, p_limit: 50 }),
      supabase.rpc("reno_prune_media_link_windows", { p_limit: 50 }),
      supabase.rpc("reno_prune_ai_status_windows", { p_limit: 50 }),
    ]);
    if (error) throw error;
    const pruningFailed = prunedWindows.some(({ error }) => error);
    const entries = data as { path: string; owner_id: string; request_id: string; cleanup_attempts: number }[];
    claimed = entries.length;
    if (!claimed) {
      if (pruningFailed) throw new Error("Rate limit cleanup did not complete.");
      return Response.json({ removed: 0 }, { headers });
    }

    const bucket = supabase.storage.from(EVIDENCE_BUCKET);
    const { data: deleted, error: removalError } = await bucket.remove(entries.map((entry) => entry.path));
    if (removalError) throw removalError;
    const deletedPaths = new Set(deleted.map(({ name }) => name));
    let removed = 0;
    for (let start = 0; start < entries.length; start += 10) {
      const settled = await Promise.allSettled(entries.slice(start, start + 10).map(async (entry) => {
        if (!deletedPaths.has(entry.path)) {
          const { error: lookupError } = await bucket.info(entry.path);
          if (lookupError?.status !== 404 && lookupError?.statusCode !== "404") return false;
        }
        const { error: inventoryError } = await supabase.from("reno_evidence_objects").delete()
          .eq("path", entry.path).eq("owner_id", entry.owner_id).eq("request_id", entry.request_id)
          .eq("state", "deleting").eq("cleanup_attempts", entry.cleanup_attempts);
        return !inventoryError;
      }));
      removed += settled.filter((result) => result.status === "fulfilled" && result.value).length;
    }
    if (removed !== claimed || pruningFailed) throw new Error("Evidence cleanup did not complete.");
    return Response.json({ removed }, { headers });
  } catch {
    console.error("RenoAI retention cleanup failed. Claimed entries remain retryable.", { claimed });
    return Response.json({ error: "Cleanup did not complete. Retry after the cleanup lease expires." }, { status: 503, headers });
  }
}

// Vercel Cron uses GET; configure CRON_SECRET to the same value as RENO_CLEANUP_SECRET.
export const GET = POST;
