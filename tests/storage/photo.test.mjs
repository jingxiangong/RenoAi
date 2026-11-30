import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import test from "node:test";
import sharp from "sharp";
import { isSupportedPhoto } from "../../src/server/storage/photo.ts";

const pixels = { create: { width: 32, height: 48, channels: 3, background: "#336699" } };
const { uploadsAvailable } = await import("../../src/server/storage/settings.ts");

test("an invalid operator budget or pause setting stops new photo authorizations", (context) => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://storage.example",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-private",
    RENO_UPLOADS_PAUSED: "false",
    RENO_UPLOAD_MAX_BYTES: "5242880",
    RENO_SITE_STORAGE_BYTES: "900000000",
    RENO_ACCOUNT_STORAGE_BYTES: "52428800",
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    context.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  assert.equal(uploadsAvailable(), true);
  for (const key of ["RENO_UPLOADS_PAUSED", "RENO_UPLOAD_MAX_BYTES", "RENO_SITE_STORAGE_BYTES", "RENO_ACCOUNT_STORAGE_BYTES"]) {
    process.env[key] = "invalid";
    assert.equal(uploadsAvailable(), false);
    process.env[key] = env[key];
  }
});

test("Accepts decoded still JPEG, PNG and WebP files", async () => {
  for (const [format, contentType] of [["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]]) {
    assert.equal(await isSupportedPhoto(await sharp(pixels).toFormat(format).toBuffer(), contentType), true);
  }
});

test("Rejects declared MIME mismatches and truncated image data", async () => {
  const bytes = await sharp(pixels).png().toBuffer();
  assert.equal(await isSupportedPhoto(bytes, "image/jpeg"), false);
  assert.equal(await isSupportedPhoto(bytes.subarray(0, 35), "image/png"), false);
});

test("Rejects compressed photos that exceed the decoded pixel limit", async () => {
  const bytes = await sharp({ create: { ...pixels.create, width: 5_500, height: 5_500 } }).jpeg().toBuffer();
  assert.ok(bytes.byteLength < 5 * 1024 * 1024);
  assert.equal(await isSupportedPhoto(bytes, "image/jpeg"), false);
});
