import "server-only";

import { z } from "zod";
import { createRenoPrivateSupabase, EVIDENCE_BUCKET } from "@/server/supabase";
import { retentionDays } from "./settings";

const BATCH_SIZE = 100;
const MAX_BATCHES = 4;
// An in-flight batch may take three upstream calls at up to ten seconds each.
const START_BATCH_BUDGET_MS = 25_000;

const CleanupClaim = z.object({
  entries: z.array(z.object({
    path: z.string(), owner_id: z.string(), request_id: z.string(), cleanup_attempts: z.number().int().positive(),
  })).max(BATCH_SIZE),
  expired_repairs: z.number().int().nonnegative(),
  removed_operations: z.number().int().nonnegative(),
  more_work: z.boolean(),
});

export async function runRetentionCleanup() {
  const supabase = createRenoPrivateSupabase();
  const startedAt = Date.now();
  const cutoff = new Date(startedAt - retentionDays() * 86_400_000).toISOString();
  const counts = { removed: 0, expiredRepairs: 0, removedOperations: 0, moreWork: true };

  for (let batch = 0; batch < MAX_BATCHES && counts.moreWork; batch++) {
    if (batch > 0 && Date.now() - startedAt >= START_BATCH_BUDGET_MS) break;
    const [claim, ...pruning] = await Promise.all([
      supabase.rpc("reno_claim_evidence_cleanup_batch", { p_before: cutoff, p_limit: BATCH_SIZE }).single(),
      supabase.rpc("reno_prune_media_link_windows", { p_limit: BATCH_SIZE }),
      supabase.rpc("reno_prune_ai_status_windows", { p_limit: BATCH_SIZE }),
      supabase.rpc("reno_prune_account_data_windows", { p_limit: BATCH_SIZE }),
    ]);
    if (claim.error) throw claim.error;
    const { entries, expired_repairs, removed_operations, more_work } = CleanupClaim.parse(claim.data);
    counts.expiredRepairs += expired_repairs;
    counts.removedOperations += removed_operations;

    if (entries.length) {
      const { error } = await supabase.storage.from(EVIDENCE_BUCKET).remove(entries.map(({ path }) => path));
      if (error) throw error;
      const finished = await supabase.rpc("reno_finish_evidence_cleanup", { p_entries: entries });
      if (finished.error || finished.data !== entries.length) throw new Error("Evidence cleanup did not complete.");
      counts.removed += finished.data;
    }

    if (pruning.some(({ error }) => error)) throw new Error("Rate limit cleanup did not complete.");
    counts.moreWork = more_work || pruning.some(({ data }) => data === BATCH_SIZE);
  }

  return counts;
}
