import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import { addHome, captureBrowserDialogs, signInLocally, submitRepair } from "./session-fixtures.mjs";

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

test("the sign-in document has browser security headers", async ({ request }) => {
  const response = await request.get("/login");
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("same-origin");
  expect(headers["x-powered-by"]).toBeUndefined();
});

test("a legacy session without its Google subject gets a fresh sign-in screen", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "legacy-session", { legacy: true });
  await page.goto("/home");
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
  await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
});

test("an expired session cannot use a private API or revisit account pages", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "expired-session", { maxAge: -120 });
  expect((await context.request.get("/api/data")).status()).toBe(401);
  await page.goto("/requests");
  await expect(page).toHaveURL(/\/login\?callbackUrl=/);
});

test("home area guidance stays readable in a narrow viewport", async ({ context, page, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await signInLocally(context, baseURL, "onboarding-width-fixture");
  await page.goto("/onboarding");
  const firstType = page.getByRole("radio", { name: "HDB" });
  await firstType.focus();
  await firstType.press("ArrowDown");
  await expect(page.getByRole("radio", { name: "Condo" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Condo" })).toBeFocused();
  await page.getByRole("button", { name: "Continue" }).click();

  const hint = page.getByText(/neighborhood or town/);
  await expect(hint).toBeVisible();
  const textFits = await hint.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    return Array.from(range.getClientRects()).every((line) => line.right <= bounds.right + 1);
  });
  expect(textFits).toBe(true);

  const area = page.getByRole("textbox", { name: "Home area" });
  await expect(area).toHaveAccessibleDescription(/neighborhood or town/);
  await area.fill("   ");
  await page.getByRole("button", { name: "Get Started" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Enter your neighborhood or town." })).toBeVisible();
  await expect(area).toBeFocused();
  await area.fill("Tampines");
  await page.getByRole("button", { name: "Get Started" }).click();
  await expect(page.getByRole("heading", { name: "What needs fixing?" })).toBeVisible();
  await page.goto("/onboarding");
  await expect(page).toHaveURL(/\/home$/);
  await expect(page.getByRole("button", { name: "Condo · My Home", exact: true })).toBeVisible();
  await page.goto("/onboarding?mode=new");
  await page.getByRole("link", { name: "Cancel adding home" }).click();
  await expect(page).toHaveURL(/\/home$/);
});

test("short-screen Demo keeps the confirmed brief, original home and account boundary", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "test-a");
  await addHome(page, "HDB", "Tampines fixture");
  await expect(page.getByText("Text demo.", { exact: true })).toBeVisible();
  const privacy = page.getByText("Privacy & limits", { exact: true });
  await expect(page.getByText(/Preset repair rules choose questions and suggestions/)).toBeHidden();
  await privacy.click();
  await expect(page.getByText(/Preset repair rules choose questions and suggestions/)).toBeVisible();
  await expect(page.getByText("Photo uploads are off for this demo.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Privacy notice" })).toHaveAttribute("href", "/privacy");
  await privacy.click();
  await expect(page.getByRole("button", { name: "Add photos" })).toHaveCount(0);
  const voice = page.getByRole("button", { name: "Start voice input" });
  await expect(voice).toHaveAccessibleDescription(/may send audio to your browser’s speech service/);
  const propertyTrigger = page.getByRole("button", { name: "HDB · My Home", exact: true });
  await propertyTrigger.press("Enter");
  await propertyTrigger.press("Tab");
  const propertyOption = page.getByRole("button", { name: /HDB · My Home.*Tampines fixture/ });
  await expect(propertyOption).toBeFocused();
  await propertyOption.press("Escape");
  await expect(propertyTrigger).toBeFocused();
  const extraction = await submitRepair(page, "My door rubs against the floor and will not close properly. I want to repair it.");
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
  const clarification = Promise.withResolvers();
  await page.route("**/api/clarify", async (route) => {
    await clarification.promise;
    await route.continue();
  }, { times: 1 });
  await continueButton.press("Enter");
  try {
    await expect(dialog.getByRole("button", { name: "Updating..." })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Stop waiting" })).toHaveCount(0);
  } finally {
    clarification.resolve();
  }
  await page.setViewportSize({ width: 390, height: 520 });

  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "affected item" }).fill("Discarded fixture");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Confirm and generate report" }).click();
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
  const originalContractorUrl = page.url();
  expect(analysisOnReload).toEqual([]);

  await addHome(page, "Condo", "Jurong fixture", "/onboarding?mode=new");
  await page.goto("/requests");
  await expect(page.getByText(/HDB.*My Home/)).toBeVisible();
  await page.goto(originalContractorUrl);
  await expect(page.getByText("My Home · HDB", { exact: true })).toBeVisible();
  await expect(page.getByText(/My Home 2/)).toHaveCount(0);

  await page.goto("/home");
  await submitRepair(page, "The bedroom door is rubbing the floor and needs a small hinge adjustment.");
  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "affected item" }).fill("Saved fixture");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Confirm and generate report" }).click();
  await expect(page.getByRole("heading", { name: "Saved fixture", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Back to saved requests" }).click();
  const browserDialogs = captureBrowserDialogs(page);
  const removeRequest = page.getByRole("button", { name: /delete .*saved fixture/i });
  const deleteRequest = page.getByRole("alertdialog", { name: "Delete request?" });
  await removeRequest.click();
  expect(browserDialogs).toEqual([]);
  await expect(deleteRequest).toBeVisible();
  const cancelDelete = deleteRequest.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancelDelete).toBeFocused();
  await cancelDelete.click();
  await expect(deleteRequest).toBeHidden();
  await expect(removeRequest).toBeFocused();
  await expect(page.getByRole("heading", { name: /saved fixture/i })).toBeVisible();
  await removeRequest.click();
  await deleteRequest.getByRole("button", { name: "Delete request", exact: true }).click();
  await expect(deleteRequest).toBeHidden();
  expect(browserDialogs).toEqual([]);
  await expect(page.getByRole("heading", { name: /saved fixture/i })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: /bedroom door/i })).toBeVisible();
  await expect(page.getByRole("heading", { name: /saved fixture/i })).toHaveCount(0);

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

async function saveDoorReport(page, room) {
  await submitRepair(page, `The ${room} door is rubbing the floor and needs a small hinge adjustment.`);
  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Confirm and generate report" }).click();
  await expect(page).toHaveURL(/\/result(?:\?|$)/);
  return page.url();
}

test("deleting a home in Demo removes only its repairs and preserves cancellation", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "home-delete-fixture");
  await addHome(page, "HDB", "Home to delete");
  const deletedReport = await saveDoorReport(page, "bedroom");
  await page.goto("/home");
  await saveDoorReport(page, "kitchen");
  await addHome(page, "Condo", "Home to keep", "/onboarding?mode=new");
  const keptReport = await saveDoorReport(page, "bathroom");

  const browserDialogs = captureBrowserDialogs(page);
  await page.goto("/home");
  const keptHome = page.getByRole("button", { name: "Condo · My Home 2", exact: true });
  await keptHome.click();
  await page.getByRole("button", { name: /HDB · My Home.*Home to delete/ }).click();
  const selectedHome = page.getByRole("button", { name: "HDB · My Home", exact: true });
  const removeHome = page.getByRole("button", { name: "Delete HDB · My Home", exact: true });
  const deleteHome = page.getByRole("alertdialog", { name: "Delete home?" });
  await selectedHome.click();
  await removeHome.click();
  expect(browserDialogs).toEqual([]);
  await expect(deleteHome).toContainText(/all its repair requests, reports, and photos/i);
  const cancel = deleteHome.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeFocused();
  await cancel.press("Escape");
  await expect(deleteHome).toBeHidden();
  await expect(selectedHome).toBeVisible();

  await page.goto("/requests");
  const bedroomDoor = page.getByRole("heading", { name: /bedroom door/i });
  const kitchenDoor = page.getByRole("heading", { name: /kitchen door/i });
  const bathroomDoor = page.getByRole("heading", { name: /bathroom door/i });
  await expect(bedroomDoor).toBeVisible();
  await expect(kitchenDoor).toBeVisible();
  await expect(bathroomDoor).toBeVisible();

  await page.goto("/home");
  await selectedHome.click();
  await removeHome.click();
  await deleteHome.getByRole("button", { name: "Delete home", exact: true }).click();
  await expect(deleteHome).toBeHidden();
  await expect(keptHome).toBeVisible();
  expect(browserDialogs).toEqual([]);
  await page.goto("/requests");
  await expect(bedroomDoor).toHaveCount(0);
  await expect(kitchenDoor).toHaveCount(0);
  await expect(bathroomDoor).toBeVisible();
  await page.goto(deletedReport);
  await expect(page.getByText(/project not found|repair not found|request not found/i)).toBeVisible();
  await page.goto(keptReport);
  await expect(page.getByRole("heading", { name: "Door", exact: true })).toBeVisible();
});

test("leaving the progress page preserves the repair and stops browser status requests", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "leave-progress-fixture");
  await addHome(page, "HDB", "Leave progress fixture");
  await page.clock.install();
  const calls = [];
  await page.route("**/api/problem-brief", async (route) => {
    calls.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, json: { state: "pending" } });
  });
  await submitRepair(page, "My bedroom door rubs against the floor and will not close properly.");
  await expect(page.getByRole("heading", { name: "Preparing your repair brief" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop waiting" })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/home$/);
  await page.clock.fastForward(10_000);
  await page.getByRole("link", { name: "Requests", exact: true }).click();
  await expect(page).toHaveURL(/\/requests$/);
  await expect(page.getByRole("link", { name: /My bedroom door rubs/ })).toBeVisible();
  expect(calls).toHaveLength(1);
  expect(calls[0]).not.toHaveProperty("status_only", true);
});

test("a stalled analysis response reaches the browser deadline without an automatic retry", async ({ context, page, baseURL }) => {
  await page.addInitScript(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => timeout(ms === 45_000 ? 1_000 : ms);
  });
  await signInLocally(context, baseURL, "stalled-analysis-fixture");
  await addHome(page, "HDB", "Analysis deadline fixture");
  let calls = 0;
  // Keep the request pending so the browser deadline must abort it.
  await page.route("**/api/problem-brief", () => { calls++; });
  await submitRepair(page, "My bedroom door rubs against the floor and will not close properly.");
  await expect(page.getByText("Analysis is taking longer than expected.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume analysis" })).toBeVisible();
  expect(calls).toBe(1);
});

test("history signs thumbnails only near the viewport", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "history-thumbnails");
  await addHome(page, "HDB", "Thumbnail fixture");
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((candidate) => candidate.startsWith("renoai.account.") && candidate.endsWith(".v1"));
    const state = JSON.parse(localStorage.getItem(key));
    for (let index = 1; index <= 12; index++) {
      const id = `thumbnail_${index}`;
      state.requests.push({
        id,
        property_id: state.properties[0].id,
        description: `Thumbnail fixture ${index}`,
        status: "draft",
        created_at: new Date().toISOString(),
        evidence: { photos: [{ id: `photo_${index}`, type: "photo", storage_path: `fixture/${id}/photo.jpg` }], videos: [] },
      });
    }
    localStorage.setItem(key, JSON.stringify(state));
  });
  const signed = new Set();
  const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#50588d" } }).jpeg().toBuffer();
  await page.route("**/synthetic-thumbnail.jpg", (route) => route.fulfill({ contentType: "image/jpeg", body: photo }));
  await page.route("**/api/uploads", async (route) => {
    expect(route.request().method()).toBe("PATCH");
    signed.add(route.request().postDataJSON().requestId);
    await route.fulfill({ json: { url: `${baseURL}/synthetic-thumbnail.jpg`, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
  });
  await page.goto("/requests");
  await expect.poll(() => signed.has("thumbnail_1")).toBe(true);
  expect(signed.size).toBeLessThan(12);
  expect(signed.has("thumbnail_12")).toBe(false);
  await page.getByRole("link", { name: /Thumbnail fixture 12/ }).scrollIntoViewIfNeeded();
  await expect.poll(() => signed.has("thumbnail_12")).toBe(true);
});

test("both reports print five complete recommendations and two photos on A4 and Letter", async ({ context, page, baseURL }, testInfo) => {
  await signInLocally(context, baseURL, "print-fixture");
  await addHome(page, "HDB", "Print fixture");
  await submitRepair(page, "My bedroom door rubs against the floor and will not close properly. I want to repair it.");
  await expect(page).toHaveURL(/\/review(?:\?|$)/);
  await page.getByRole("button", { name: "Confirm and generate report" }).click();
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
    record.project.problem.duration = " Unknown ";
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

  const reads = [];
  let clockAdvance = 0;
  await page.route("**/api/uploads", async (route) => {
    expect(route.request().method()).toBe("PATCH");
    const { requestId: id, path } = route.request().postDataJSON();
    expect(id).toBe(requestId);
    reads.push(path);
    await route.fulfill({ json: {
      url: `${baseURL}/synthetic-photo/${path.split("/").at(-1)}`,
      expiresAt: new Date(Date.now() + clockAdvance + 600_000).toISOString(),
    } });
  });
  const photos = await Promise.all(["#50588d", "#9b7a48"].map((background) => (
    sharp({ create: { width: 1600, height: 1200, channels: 3, background } }).jpeg().toBuffer()
  )));
  let allowDownloads;
  const downloadsReady = new Promise((resolve) => { allowDownloads = resolve; });
  await page.route("**/synthetic-photo/*.jpg", async (route) => {
    expect((await route.request().allHeaders()).referer).toBeUndefined();
    await downloadsReady;
    await route.fulfill({
      contentType: "image/jpeg",
      body: photos[route.request().url().endsWith("1.jpg") ? 0 : 1],
    });
  });

  await page.clock.install();

  const views = {
    homeowner: resultUrl,
    contractor: `/requests/${requestId}/contractor`,
  };
  for (const [view, path] of Object.entries(views)) {
    await page.emulateMedia({ media: "screen" });
    await page.goto(path, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Demo assessment", { exact: true })).toBeVisible();
    if (view === "homeowner") {
      await expect(page.getByRole("button", { name: "Loading photos…", exact: true })).toBeDisabled();
      allowDownloads();
    }
    for (const number of [1, 2]) {
      await expect(page.getByRole("button", { name: `Open repair photo ${number}` })).toBeVisible();
      await expect.poll(() => page.getByAltText(`Repair photo ${number}`, { exact: true }).evaluate((image) => image.naturalWidth)).toBe(1600);
    }
    if (view === "homeowner") {
      expect(reads).toHaveLength(2);
      clockAdvance = 615_000;
      await page.clock.fastForward(clockAdvance);
      expect(reads).toHaveLength(2);
      await page.getByRole("button", { name: "Open repair photo 1" }).click();
      await expect.poll(() => reads).toHaveLength(3);
      const viewer = page.getByRole("dialog", { name: "Repair photo 1" });
      await expect.poll(() => viewer.getByAltText("Repair photo 1 enlarged").evaluate((image) => image.naturalWidth)).toBe(1600);
      await expect(viewer.getByRole("button", { name: "Close photo" })).toBeFocused();
      await viewer.getByRole("button", { name: "Close photo" }).press("Escape");
      await expect(viewer).toBeHidden();
      await expect(page.getByRole("button", { name: "Open repair photo 1" })).toBeFocused();
    }
    await expect(page.getByText(/END FIFTH STEP/)).toBeVisible();
    await expect(page.getByRole("button", { name: /export pdf|save pdf/i })).toBeEnabled();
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
      expect(extractedText).not.toMatch(/Brief ready|Present for Unknown/);
      expect(extractedText).not.toMatch(/(Export|Save) PDF/);
      const embeddedImages = execFileSync("pdfimages", ["-list", destination], { encoding: "utf8" });
      expect(embeddedImages.match(/\bimage\s+1600\s+1200\b/g)).toHaveLength(2);
      const links = execFileSync("pdfinfo", ["-url", destination], { encoding: "utf8" });
      expect(links).not.toContain("/synthetic-photo/");
    }
  }
});

test("switching accounts hides an already open private tab on focus", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "focus-account-a");
  const initialRead = page.waitForRequest((request) => (
    new URL(request.url()).pathname === "/api/data" && request.method() === "GET"
  ));
  await addHome(page, "HDB", "Scope fixture");
  const scope = (await (await initialRead).allHeaders())["x-reno-cache-scope"];
  expect(scope).toBeTruthy();

  const verified = await context.request.head("/api/data", { headers: { "x-reno-cache-scope": scope } });
  expect(verified.status()).toBe(204);
  expect(await verified.text()).toBe("");
  expect(verified.headers()["set-cookie"]).toBeUndefined();
  const pageResponse = await context.request.get("/home");
  expect(pageResponse.status()).toBe(200);
  expect(pageResponse.headers()["set-cookie"]).toBeUndefined();
  const session = await context.request.get("/api/auth/session");
  expect(session.status()).toBe(200);
  expect(session.headers()["set-cookie"]).toBeUndefined();
  await signInLocally(context, baseURL, "focus-account-b");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("alert").filter({ hasText: "Your signed-in account changed." })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Describe the repair" })).toHaveCount(0);
});

test("a restored draft protects changes made by another open tab", async ({ context, page, baseURL }) => {
  await signInLocally(context, baseURL, "same-account-draft");
  await addHome(page, "HDB", "Concurrent draft fixture");
  const requestId = "same_account_fixture";
  await page.evaluate((id) => {
    const key = Object.keys(localStorage).find((candidate) => candidate.startsWith("renoai.account.") && candidate.endsWith(".v1"));
    const state = JSON.parse(localStorage.getItem(key));
    state.requests.push({
      id, property_id: state.properties[0].id, description: "Draft loaded by the first tab",
      status: "draft", analysis_stage: "extract", schema_version: 1, revision: 1,
      created_at: new Date().toISOString(), evidence: { photos: [], videos: [] },
    });
    localStorage.setItem(key, JSON.stringify(state));
  }, requestId);
  await page.goto(`/home?draft=${requestId}`);
  const editor = page.getByRole("textbox", { name: "Describe the repair" });
  await expect(editor).toHaveValue("Draft loaded by the first tab");
  await editor.fill("Unsaved text in the original tab");

  const another = await context.newPage();
  try {
    await another.goto("/home");
    await expect(another.getByRole("heading", { name: "What needs fixing?" })).toBeVisible();
    await another.evaluate((id) => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith("renoai.account.") && candidate.endsWith(".v1"));
      const state = JSON.parse(localStorage.getItem(key));
      const current = state.requests.find((request) => request.id === id);
      current.description = "Updated in a second tab";
      current.revision++;
      localStorage.setItem(key, JSON.stringify(state));
    }, requestId);

    await page.getByRole("button", { name: "Send repair description" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "This repair draft changed elsewhere." })).toBeVisible();
    await expect(editor).toHaveValue("Unsaved text in the original tab");
    await page.reload();
    await expect(editor).toHaveValue("Updated in a second tab");
  } finally {
    await another.close();
  }
});
