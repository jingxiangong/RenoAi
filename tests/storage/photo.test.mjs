import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { isSupportedPhoto } from "../../src/server/storage/photo.ts";

const pixels = { create: { width: 32, height: 48, channels: 3, background: "#336699" } };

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
