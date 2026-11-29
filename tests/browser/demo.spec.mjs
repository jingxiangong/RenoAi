import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { addHome, signInLocally, submitRepair } from "./session-fixtures.mjs";

const repairEndpoints = ["/api/problem-brief", "/api/clarify", "/api/analyse"];
const privatePostEndpoints = ["/api/uploads", "/api/confirm", ...repairEndpoints];

test("private application entry points require a session", async ({ request, page }) => {
  await page.goto("/requests/anonymous-demo/contractor");
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
  const data = await request.get("/api/data");
  expect(data.status()).toBe(401);
  for (const path of [...privatePostEndpoints, "/api/internal/cleanup"]) {
    const response = await request.post(path, { data: {} });
    expect(response.status(), path).toBe(401);
  }
});

test("a legacy session without its Google subject gets a fresh sign-in screen", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "legacy-session", { legacy: true });
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

test("short-screen Demo keeps the confirmed brief, original home and account boundary", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "test-a");
  await addHome(page, "HDB", "Tampines fixture");
  const extraction = await submitRepair(page, "My door rubs against the floor and will not close properly.");
  const originalScope = (await extraction.allHeaders())["x-reno-cache-scope"];
  expect(originalScope).toBeTruthy();

  const dialog = page.getByRole("dialog");
  const question = dialog.getByRole("heading");
  const answer = dialog.getByRole("textbox", { name: "Your answer" });
  await expect(dialog).toBeVisible();
  await expect(question).toBeFocused();
  await question.press("Tab");
  await expect(answer).toBeFocused();
  await page.setViewportSize({ width: 390, height: 350 });
  await answer.fill("Bedroom");
  const continueButton = dialog.getByRole("button", { name: /continue|update brief/i });
  await answer.press("Tab");
  await expect(continueButton).toBeFocused();
  await continueButton.press("Enter");
  await page.setViewportSize({ width: 390, height: 520 });

  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "affected item" }).fill("Discarded fixture");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/result(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Door", exact: true })).toBeVisible();
  await expect(page.getByText("Demo assessment", { exact: true })).toBeVisible();
  const resultUrl = page.url();

  const analysisOnReload = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (repairEndpoints.includes(path)) analysisOnReload.push(path);
  });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Door", exact: true })).toBeVisible();
  const contractor = page.getByRole("link", { name: /contractor/i });
  await contractor.click();
  await expect(page).toHaveURL(/\/requests\/[^/]+\/contractor$/);
  await expect(page.getByText("Demo assessment", { exact: true })).toBeVisible();
  expect(analysisOnReload).toEqual([]);

  await addHome(page, "Condo", "Jurong fixture", "/onboarding?mode=new");
  await page.goto("/requests");
  await expect(page.getByText(/HDB.*My Home/)).toBeVisible();

  await page.goto("/home");
  await submitRepair(page, "The bedroom door is rubbing the floor and needs a small hinge adjustment.");
  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "affected item" }).fill("Saved fixture");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Saved fixture", exact: true })).toBeVisible();

  await signInLocally(context, baseURL, "test-b");
  for (const path of privatePostEndpoints) {
    const response = await page.request.post(path, {
      headers: { "x-reno-cache-scope": originalScope },
      data: {},
    });
    expect([403, 409], path).toContain(response.status());
  }
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("alert").filter({ hasText: "Your signed-in account changed" })).toBeVisible();
  await page.goto(resultUrl);
  await expect(page.getByText(/project not found|request not found|repair not found/i)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Door", exact: true })).toHaveCount(0);
});

test("both reports print five complete recommendations and two photos on A4 and Letter", async ({ context, page, baseURL }, testInfo) => {
  await signInLocally(context, baseURL, "print-fixture");
  await addHome(page, "HDB", "Print fixture");
  await submitRepair(page, "My bedroom door rubs against the floor and will not close properly.");
  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/result(?:\?|$)/);
  await expect(page.getByRole("heading", { name: "Door", exact: true })).toBeVisible();
  const resultUrl = page.url();
  const requestId = new URL(resultUrl).pathname.split("/")[2];

  const fixtureSteps = ["FIRST", "SECOND", "THIRD", "FOURTH", "FIFTH"].map((word, index) => (
    `${index + 1}. ${word} STEP ${"Inspect the surrounding frame and document conditions before continuing. ".repeat(13)}END ${word} STEP.`
  ));
  await page.evaluate(({ requestId, fixtureSteps }) => {
    const key = Object.keys(localStorage).find((candidate) => (
      candidate.startsWith("renoai.account.") && candidate.endsWith(".v1")
    ));
    const cache = JSON.parse(localStorage.getItem(key));
    const record = cache.requests.find(({ id }) => id === requestId);
    const photos = [1, 2].map((number) => ({
      id: `fixture-${number}`,
      type: "photo",
      storage_path: `fixture/${requestId}/fixture-${number}.jpg`,
    }));
    record.evidence.photos = photos;
    record.project.evidence.photos = photos;
    record.project.repair.recommended_work = fixtureSteps.join("\n\n");
    record.project.pricing = {
      available: false,
      estimated_min_price: null,
      estimated_max_price: null,
      currency: "SGD",
      catalog_version: "print-fixture-v1",
      source_status: "unavailable",
      unavailable_reason: "An on-site inspection is needed to estimate the price.",
    };
    localStorage.setItem(key, JSON.stringify(cache));
  }, { requestId, fixtureSteps });

  await page.route("**/api/uploads", async (route) => {
    expect(route.request().method()).toBe("PATCH");
    const { requestId: id, path } = route.request().postDataJSON();
    expect(id).toBe(requestId);
    await route.fulfill({ json: {
      url: `${baseURL}/synthetic-photo/${path.split("/").at(-1)}`,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    } });
  });
  const photos = await Promise.all(["#50588d", "#9b7a48"].map((background) => (
    sharp({ create: { width: 1600, height: 1200, channels: 3, background } }).jpeg().toBuffer()
  )));
  await page.route("**/synthetic-photo/*.jpg", (route) => route.fulfill({
    contentType: "image/jpeg",
    body: photos[route.request().url().endsWith("1.jpg") ? 0 : 1],
  }));

  const views = {
    homeowner: resultUrl,
    contractor: `/requests/${requestId}/contractor`,
  };
  for (const [view, path] of Object.entries(views)) {
    await page.emulateMedia({ media: "screen" });
    await page.goto(path);
    await expect(page.getByText("Demo assessment", { exact: true })).toBeVisible();
    for (const number of [1, 2]) {
      await expect(page.getByRole("button", { name: `Open repair photo ${number}` })).toBeVisible();
      await expect.poll(() => page.getByAltText(`Repair photo ${number}`, { exact: true }).evaluate((image) => image.naturalWidth)).toBe(1600);
    }
    await expect(page.getByText(/END FIFTH STEP/)).toBeVisible();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("button", { name: /export pdf|save pdf/i })).toBeHidden();
    for (const format of ["A4", "Letter"]) {
      const destination = testInfo.outputPath(`${view}-${format}.pdf`);
      await page.pdf({ path: destination, format, printBackground: true });
      const extractedText = execFileSync("pdftotext", [destination, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
      for (const word of ["FIRST", "SECOND", "THIRD", "FOURTH", "FIFTH"]) {
        expect(extractedText, `${view} ${format}`).toContain(`END ${word} STEP.`);
      }
      expect(extractedText).toContain("Demo assessment");
      expect(extractedText).toContain("An on-site inspection is needed to estimate the price.");
      expect(extractedText).not.toMatch(/(Export|Save) PDF/);
      const embeddedImages = execFileSync("pdfimages", ["-list", destination], { encoding: "utf8" });
      expect(embeddedImages.match(/\bimage\s+1600\s+1200\b/g)).toHaveLength(2);
      const links = execFileSync("pdfinfo", ["-url", destination], { encoding: "utf8" });
      expect(links).not.toContain("/synthetic-photo/");
    }
  }
});
