import { expect, test } from "@playwright/test";
import { signInLocally } from "./session-fixtures.mjs";

function pageNonce(response) {
  const policy = response.headers()["content-security-policy"];
  const scriptDirective = policy?.split("; ").find((directive) => directive.startsWith("script-src "));
  expect(scriptDirective).toContain("'strict-dynamic'");
  expect(scriptDirective).not.toContain("'unsafe-inline'");
  const nonce = scriptDirective?.match(/'nonce-([^']+)'/)?.[1];
  expect(nonce).toBeTruthy();
  expect(response.headers()["cache-control"]).toMatch(/\bno-store\b/);
  return nonce;
}

test("the privacy notice is available before sign-in and documents repair processing", async ({ page }) => {
  const first = await page.goto("/login");
  const loginNonce = pageNonce(first);
  await expect(page.locator("script[nonce]").first()).toHaveJSProperty("nonce", loginNonce);
  await page.getByRole("link", { name: "Privacy and your data" }).click();
  await expect(page.getByRole("heading", { name: "Privacy and your repair data" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Model Studio data retention policy" })).toBeVisible();
  const second = await page.reload();
  expect(pageNonce(second)).not.toBe(loginNonce);
});

test("account pages hydrate under a fresh script policy and deny private data without a session", async ({ baseURL, context, page, request }) => {
  const violations = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });

  await signInLocally(context, baseURL, "security-policy");
  const response = await page.goto("/settings");
  const nonce = pageNonce(response);
  await expect(page.locator("script[nonce]").first()).toHaveJSProperty("nonce", nonce);
  await expect(page.getByText("security-policy@example.test").first()).toBeVisible();
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(violations).toEqual([]);

  const unauthenticated = await request.post("/api/problem-brief", { data: {} });
  expect(unauthenticated.status()).toBe(401);
  expect(unauthenticated.headers()["cache-control"]).toContain("no-store");
});

function verifyGoogleRedirect(location, baseURL) {
  const url = new URL(location);
  expect(url.origin).toBe("https://accounts.google.com");
  expect(url.searchParams.get("redirect_uri")).toBe(`${baseURL}/api/auth/callback/google`);
}

test("opening the public notice with a session does not synchronize private records", async ({ baseURL, context, page }) => {
  await signInLocally(context, baseURL, "privacy-only");
  const dataRequests = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/data") dataRequests.push(request.method());
  });
  await page.goto("/privacy", { waitUntil: "networkidle" });
  await expect(page.getByRole("heading", { name: "Privacy and your repair data" })).toBeVisible();
  expect(dataRequests).toEqual([]);
});

test("Google sign-in begins with JavaScript on", async ({ baseURL, page }) => {
  await page.route("https://accounts.google.com/**", (route) => route.fulfill({ body: "Synthetic Google sign-in endpoint" }));
  await page.goto("/login");
  await Promise.all([
    page.waitForURL("https://accounts.google.com/**"),
    page.getByRole("button", { name: "Sign in with Google" }).click(),
  ]);
  verifyGoogleRedirect(page.url(), baseURL);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the Google form initiates the provider redirect without a script", async ({ baseURL, page }) => {
    let redirect;
    await page.route("**/login", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      const response = await route.fetch({ maxRedirects: 0 });
      redirect = { status: response.status(), location: response.headers().location };
      return route.fulfill({ status: 200, body: "Captured sign-in redirect" });
    });
    await page.goto("/login");
    await page.getByRole("button", { name: "Sign in with Google" }).click();
    await expect(page.getByText("Captured sign-in redirect")).toBeVisible();
    expect(redirect?.status).toBe(303);
    verifyGoogleRedirect(redirect.location, baseURL);
  });
});
