import "server-only";

import { createHash, createHmac } from "node:crypto";
import type { Session } from "next-auth";
import { verifiedLegacyGoogleEmail } from "@/lib/legacy-google-email";
import { cacheScopeForAccount, cacheScopeForEmail } from "./cache-scope";
import { createRenoPrivateSupabase, privateCloudConfigured } from "./supabase";

export class AccountAccessError extends Error {
  constructor(readonly status: 401 | 403 | 409 | 429 | 503, message: string) {
    super(message);
  }
}

export function accountForSession(session: Session | null) {
  const subject = session?.googleSubject;
  if (!subject) return null;
  const accountId = createHash("sha256").update("renoai-google-account:").update(subject).digest("hex");
  const legacyEmail = verifiedLegacyGoogleEmail(session.user?.email, session.googleEmailVerified);
  const legacyScope = legacyEmail ? cacheScopeForEmail(legacyEmail) : null;
  const scope = cacheScopeForAccount(accountId);
  let identity: Promise<{ ownerId: string; quotaId: string }> | undefined;

  async function resolveCloudIdentity(analysisSignal?: AbortSignal) {
    if (!privateCloudConfigured()) throw new AccountAccessError(503, "Private cloud data is disabled.");
    // Keep existing storage paths and their physical owner key across Auth.js secret rotations.
    const secret = process.env.RENO_LEGACY_OWNER_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
    const legacyOwnerId = legacyEmail && secret ? createHmac("sha256", secret).update(legacyEmail).digest("hex") : null;
    const mapping = createRenoPrivateSupabase().rpc(analysisSignal ? "reno_resolve_account_for_analysis" : "reno_resolve_account", {
      p_account_id: accountId,
      p_legacy_owner_id: legacyOwnerId,
      p_legacy_quota_id: legacyScope,
    });
    if (analysisSignal) mapping.abortSignal(analysisSignal);
    const { data, error } = await mapping.single<{ owner_id: string | null; quota_id: string | null }>();
    if (error || !data) {
      if (error) console.error("RenoAI account mapping failed", error.code);
      throw new AccountAccessError(503, "Private cloud data is temporarily unavailable.");
    }
    if (analysisSignal && data.owner_id === null && data.quota_id === null) {
      throw new AccountAccessError(429, "Too many cloud analysis requests. Try again later.");
    }
    if (!data.owner_id || !data.quota_id) throw new AccountAccessError(503, "Private cloud data is temporarily unavailable.");
    return { ownerId: data.owner_id, quotaId: data.quota_id };
  }

  return {
    accountId, scope, legacyScope,
    getCloudIdentity: () => identity ??= resolveCloudIdentity(),
    getCloudAnalysisIdentity: (signal: AbortSignal) => resolveCloudIdentity(signal),
  };
}

export function authenticateAccount(request: { auth: Session | null; headers: Headers }) {
  const account = accountForSession(request.auth);
  if (!account) throw new AccountAccessError(401, "Sign in with Google to continue.");
  if (request.headers.get("x-reno-cache-scope") !== account.scope) {
    throw new AccountAccessError(409, "Your signed-in account changed. Reload this page before continuing.");
  }
  return account;
}
