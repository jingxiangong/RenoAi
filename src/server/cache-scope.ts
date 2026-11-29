import "server-only";

import { createHash } from "node:crypto";

// Legacy cache and Qwen quota namespace.
export function cacheScopeForEmail(email: string) {
  return createHash("sha256").update("renoai-browser-cache:").update(email.trim().toLowerCase()).digest("hex");
}

export function cacheScopeForAccount(accountId: string) {
  return createHash("sha256").update("renoai-browser-account:").update(accountId).digest("hex");
}
