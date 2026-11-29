import "server-only";

import { createHash, createHmac } from "node:crypto";
import type { Session } from "next-auth";
import { cacheScopeForAccount, cacheScopeForEmail } from "./cache-scope";
import { createRenoPrivateSupabase, privateCloudConfigured } from "./supabase";

export class AccountAccessError extends Error {
  constructor(readonly status: 401 | 403 | 409 | 503, message: string) {
    super(message);
  }
}

export function accountForSession(session: Session | null) {
  const subject = session?.googleSubject;
  if (!subject) return null;
  const accountId = createHash("sha256").update("renoai-google-account:").update(subject).digest("hex");
  const email = session.user?.email?.trim().toLowerCase() ?? "";
  const legacyScope = session.googleEmailVerified && email ? cacheScopeForEmail(email) : null;
  const scope = cacheScopeForAccount(accountId);
  let identity: Promise<{ ownerId: string; quotaId: string }> | undefined;

  async function resolveCloudIdentity() {
    if (!privateCloudConfigured()) throw new AccountAccessError(503, "Private cloud data is disabled.");
    // Keep existing storage paths and their physical owner key across Auth.js secret rotations.
    const secret = process.env.RENO_LEGACY_OWNER_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
    const legacyOwnerId = legacyScope && secret ? createHmac("sha256", secret).update(email).digest("hex") : null;
    const { data, error } = await createRenoPrivateSupabase().rpc("reno_resolve_account", {
      p_account_id: accountId,
      p_legacy_owner_id: legacyOwnerId,
      p_legacy_quota_id: legacyScope,
    }).single<{ owner_id: string; quota_id: string }>();
    if (error || !data) {
      if (error) console.error("RenoAI account mapping failed", error.code);
      throw new AccountAccessError(503, "Private cloud data is temporarily unavailable.");
    }
    return { ownerId: data.owner_id, quotaId: data.quota_id };
  }

  return { accountId, email, scope, legacyScope, getCloudIdentity: () => identity ??= resolveCloudIdentity() };
}

export function authenticateAccount(
  request: { auth: Session | null; headers: Headers },
  { requireScope = true }: { requireScope?: boolean } = {},
) {
  const account = accountForSession(request.auth);
  if (!account) throw new AccountAccessError(401, "Sign in with Google to continue.");
  if (requireScope && request.headers.get("x-reno-cache-scope") !== account.scope) {
    throw new AccountAccessError(409, "Your signed-in account changed. Reload this page before continuing.");
  }
  return account;
}
