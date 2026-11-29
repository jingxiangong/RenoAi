export function clarificationDraftKey(scope: string | null, requestId: string) {
  return scope && `renoai.account.${scope}.clarification.${requestId}`;
}

export function clearClarificationDraft(scope: string | null, requestId: string) {
  const key = clarificationDraftKey(scope, requestId);
  if (!key) return;
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Session storage may be unavailable in this browser.
  }
}
