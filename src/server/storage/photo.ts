import sharp from "sharp";

const formats = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
} as const;

export type PhotoContentType = keyof typeof formats;

export async function isSupportedPhoto(bytes: Uint8Array, contentType: PhotoContentType) {
  try {
    const image = sharp(bytes, { failOn: "warning", limitInputPixels: 25_000_000 });
    const metadata = await image.metadata();
    if (metadata.format !== formats[contentType] || (metadata.pages ?? 1) !== 1) return false;
    // Read the actual image, including its pixel data, within the decoder's input limit.
    await image.timeout({ seconds: 5 }).resize({ width: 64, height: 64, fit: "inside", withoutEnlargement: true }).raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}
