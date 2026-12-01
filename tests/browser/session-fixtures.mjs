import { expect } from "@playwright/test";
import { encode } from "next-auth/jwt";

export function captureBrowserDialogs(page) {
  const messages = [];
  page.on("dialog", async (dialog) => {
    messages.push(dialog.message());
    await dialog.dismiss();
  });
  return messages;
}

export async function signInLocally(context, baseURL, account, { legacy = false, maxAge } = {}) {
  const name = "authjs.session-token";
  const value = await encode({
    secret: process.env.RENO_BROWSER_SESSION_SECRET,
    salt: name,
    maxAge,
    token: {
      sub: account,
      ...(legacy ? {} : { googleSubject: account, googleEmailVerified: true }),
      name: `Beta test ${account}`,
      email: `${account}@example.test`,
    },
  });
  await context.addCookies([{ name, value, url: baseURL, httpOnly: true, sameSite: "Lax" }]);
}

export async function addHome(page, homeType, area, path = "/onboarding") {
  await page.goto(path);
  await page.getByRole("radio", { name: homeType }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("textbox", { name: "Home area" }).fill(area);
  await page.getByRole("button", { name: "Get Started" }).click();
  await expect(page.getByRole("heading", { name: "What needs fixing?" })).toBeVisible();
}

export async function submitRepair(page, description) {
  const extraction = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/problem-brief", { timeout: 20_000 });
  await page.getByRole("textbox", { name: "Describe the repair" }).fill(description);
  await page.getByRole("button", { name: "Send repair description" }).click();
  return extraction;
}
