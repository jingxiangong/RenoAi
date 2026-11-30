const localOrigin = "https://renoai.invalid";
const protectedPage = /^\/(?:home|onboarding|requests|settings|repair)(?:\/|$)/;

export function isProtectedPage(pathname: string) {
  return protectedPage.test(pathname);
}

export function safeLoginCallback(value: string | string[] | undefined) {
  if (typeof value !== "string" || !value.startsWith("/") || value.length > 4_096) return "/onboarding";
  try {
    const url = new URL(value, localOrigin);
    if (url.origin === localOrigin && isProtectedPage(url.pathname)) {
      return url.pathname + url.search + url.hash;
    }
  } catch {
    // Invalid or unrecognized return targets use the normal onboarding entry.
  }
  return "/onboarding";
}
