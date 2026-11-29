// Managed Workspace addresses can be reassigned. A third-party email on a
// Google account may only have been verified when it was first associated.
export function verifiedLegacyGoogleEmail(email: string | null | undefined, verified: boolean | undefined) {
  const normalized = email?.trim().toLowerCase();
  return verified && normalized && /^[^@\s]+@gmail\.com$/.test(normalized) ? normalized : null;
}
