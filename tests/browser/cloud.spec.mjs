import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { addHome, captureBrowserDialogs, signInLocally, submitRepair } from "./session-fixtures.mjs";

test("signed upload and cloud deep links are available only to their account", async ({ browser, context, page, baseURL }) => {
  const firstAccount = `cloud-a-${randomUUID()}`;
  await signInLocally(context, baseURL, firstAccount);
  await addHome(page, "HDB", "Cloud browser fixture");
  const privacy = page.getByText("Privacy & limits", { exact: true });
  const demoPhotoNote = page.getByText(/Demo saves photos as private attachments.*Demo does not analyze photos/);
  await expect(demoPhotoNote).toBeHidden();
  await privacy.click();
  await expect(demoPhotoNote).toBeVisible();
  await privacy.click();
  const addPhotos = page.getByRole("button", { name: "Add photos", exact: true });
  await expect(addPhotos).toBeEnabled();
  const buffer = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#525672" } }).jpeg().toBuffer();
  await page.locator('input[type="file"]').setInputFiles([1, 2].map((number) => ({
    name: `fixture-${number}.jpg`, mimeType: "image/jpeg", buffer,
  })));
  await expect(addPhotos).toBeDisabled();
  const signedUpload = page.waitForResponse((response) => new URL(response.url()).pathname.includes("/object/upload/sign/"));
  const extraction = await submitRepair(page, "My door rubs against the floor and will not close properly. I want to repair it.");
  expect((await signedUpload).ok()).toBe(true);
  const scopeA = (await extraction.allHeaders())["x-reno-cache-scope"];
  await expect(page).toHaveURL(/\/clarify(?:\?|$)/);
  const clarificationUrl = page.url();

  const newDevice = await browser.newContext();
  try {
    await signInLocally(newDevice, baseURL, firstAccount);
    const review = await newDevice.newPage();
    await review.goto(clarificationUrl);
    await review.getByRole("textbox", { name: "Your answer" }).fill("Bedroom");
    await review.getByRole("button", { name: "Update brief" }).click();
    await expect(review).toHaveURL(/\/review(?:\?|$)/);
    const reviewUrl = review.url();
    await review.evaluate(() => localStorage.clear());
    await review.goto(reviewUrl);
    await expect(review.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    await review.getByRole("button", { name: "Confirm and generate report" }).click();
    await expect(review).toHaveURL(/\/result(?:\?|$)/);
    await expect(review.getByRole("heading", { name: "Door", exact: true })).toBeVisible();
    const resultUrl = review.url();
    const requestId = new URL(resultUrl).pathname.split("/")[2];
    const contractorUrl = `${baseURL}/requests/${requestId}/contractor`;

    await review.evaluate(() => localStorage.clear());
    await review.goto(contractorUrl);
    await expect(review.getByText("Demo assessment", { exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "Open repair photo 1" })).toBeVisible();
    await expect(review.getByRole("button", { name: "Open repair photo 2" })).toBeVisible();
    await expect.poll(() => review.getByAltText("Repair photo 1", { exact: true }).evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
    await review.evaluate(() => localStorage.clear());
    await review.goto(resultUrl);
    await expect(review.getByRole("heading", { name: "Door", exact: true })).toBeVisible();

    const firstSnapshot = await page.request.get(`${baseURL}/api/data`, { headers: { "x-reno-cache-scope": scopeA } });
    expect(firstSnapshot.ok()).toBe(true);
    const snapshotTag = firstSnapshot.headers().etag;
    expect(snapshotTag).toMatch(/^"[a-f0-9]{32}"$/);
    const unchanged = await page.request.get(`${baseURL}/api/data`, {
      headers: { "x-reno-cache-scope": scopeA, "if-none-match": snapshotTag },
    });
    expect(unchanged.status()).toBe(304);
    expect(unchanged.headers()["cache-control"]).toBe("private, no-store");
    expect(await unchanged.text()).toBe("");
    const accountData = await firstSnapshot.json();
    const record = accountData.requests.find(({ id }) => id === requestId);
    const home = accountData.properties.find(({ id }) => id === record.property_id);
    expect(record.evidence.photos).toHaveLength(2);
    expect(record.evidence.photos[0].storage_path).toBeTruthy();
    expect(record.evidence.photos[0].storage_url).toBeFalsy();

    const secondAccount = await browser.newContext();
    try {
      await signInLocally(secondAccount, baseURL, `cloud-b-${randomUUID()}`);
      const second = await secondAccount.newPage();
      const snapshot = second.waitForResponse((response) => new URL(response.url()).pathname === "/api/data");
      await second.goto(contractorUrl);
      const response = await snapshot;
      expect((await response.json()).requests).toEqual([]);
      const scopeB = (await response.request().allHeaders())["x-reno-cache-scope"];
      expect(scopeB).toBeTruthy();
      await expect(second.getByText("Project not found.", { exact: true })).toBeVisible();

      const headers = { "x-reno-cache-scope": scopeB };
      const differentAccount = await second.request.get(`${baseURL}/api/data`, {
        headers: { ...headers, "if-none-match": snapshotTag },
      });
      expect(differentAccount.status()).toBe(200);
      expect((await differentAccount.json()).requests).toEqual([]);
      const attempt = await second.request.patch(`${baseURL}/api/uploads`, {
        headers,
        data: { requestId, path: record.evidence.photos[0].storage_path },
      });
      expect([403, 404, 409]).toContain(attempt.status());
      expect(await attempt.json()).not.toHaveProperty("url");

      const upload = await second.request.post(`${baseURL}/api/uploads`, {
        headers,
        data: { requestId, size: buffer.length, contentType: "image/jpeg" },
      });
      expect([403, 404, 409]).toContain(upload.status());
      expect(await upload.json()).not.toHaveProperty("token");

      const analysis = await second.request.post(`${baseURL}/api/problem-brief`, {
        headers,
        data: { request_id: requestId, revision: record.revision },
      });
      expect([403, 404, 409]).toContain(analysis.status());

      const homeChange = await second.request.delete(`${baseURL}/api/data`, {
        headers,
        data: { kind: "property", id: home.id, baseRevision: home.revision, mutationId: randomUUID() },
      });
      expect([403, 404, 409]).toContain(homeChange.status());

      for (const method of ["POST", "DELETE"]) {
        const change = await second.request.fetch(`${baseURL}/api/data`, {
          method,
          headers,
          data: { kind: "request", id: requestId, baseRevision: record.revision, mutationId: randomUUID(), data: record },
        });
        expect([403, 404, 409], method).toContain(change.status());
      }
    } finally {
      await secondAccount.close();
    }

    const finalSnapshot = await page.request.get(`${baseURL}/api/data`, { headers: { "x-reno-cache-scope": scopeA } });
    expect((await finalSnapshot.json()).requests.find(({ id }) => id === requestId)?.revision).toBe(record.revision);

    await addHome(page, "Condo", "Unrelated cloud home", "/onboarding?mode=new");
    const browserDialogs = captureBrowserDialogs(page);
    await page.getByRole("button", { name: "Condo · My Home 2", exact: true }).click();
    await page.getByRole("button", { name: `Delete ${home.home_type} · ${home.name}`, exact: true }).click();
    const confirmation = page.getByRole("alertdialog", { name: "Delete home?" });
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toContainText(/all its repair requests, reports, and photos/i);
    const deletion = page.waitForResponse((response) => {
      const request = response.request();
      return request.method() === "DELETE" && new URL(response.url()).pathname === "/api/data"
        && request.postDataJSON().id === home.id;
    });
    await confirmation.getByRole("button", { name: "Delete home", exact: true }).click();
    expect((await deletion).ok()).toBe(true);
    await expect(confirmation).toBeHidden();
    expect(browserDialogs).toEqual([]);

    const ownerHeaders = { "x-reno-cache-scope": scopeA };
    const afterResponse = await page.request.get(`${baseURL}/api/data`, { headers: ownerHeaders });
    expect(afterResponse.ok()).toBe(true);
    const afterDeletion = await afterResponse.json();
    expect(afterDeletion.properties.map(({ name }) => name)).toEqual(["My Home 2"]);
    expect(afterDeletion.requests).toEqual([]);
    const deletedPhoto = await page.request.patch(`${baseURL}/api/uploads`, {
      headers: ownerHeaders,
      data: { requestId, path: record.evidence.photos[0].storage_path },
    });
    expect(deletedPhoto.status()).toBe(404);
    expect(await deletedPhoto.json()).not.toHaveProperty("url");
    await review.evaluate(() => localStorage.clear());
    await review.goto(contractorUrl);
    await expect(review.getByText("Project not found.", { exact: true })).toBeVisible();
  } finally {
    await newDevice.close();
  }
});
