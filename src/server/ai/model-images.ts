import "server-only";

import sharp from "sharp";
import { MAX_AI_IMAGE_DATA_URL_LENGTH, MAX_REPAIR_PHOTOS } from "@/lib/repair-limits";
import { readBoundedBody } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { getEvidencePhotoUrls } from "@/server/storage/evidence";
import { uploadMaxBytes } from "@/server/storage/settings";
import { RetryablePreparationError } from "./qwen-quota";

const MAX_ANALYSIS_PHOTO_DIMENSION = 1_280;

export async function loadModelImages(ownerId: string, requestId: string, preparationSignal: AbortSignal): Promise<string[]> {
  const photoUnavailable = () => new RetryablePreparationError(503, "The saved photos are temporarily unavailable for analysis. Try again shortly.");
  const urls = await getEvidencePhotoUrls(ownerId, requestId).catch((error: unknown) => {
    throw error instanceof RepairApiError ? error : photoUnavailable();
  });
  const images: string[] = [];
  // Decode one image at a time so a repair does not hold two uncompressed originals in memory.
  for (const url of urls.slice(0, MAX_REPAIR_PHOTOS)) {
    if (preparationSignal.aborted) throw photoUnavailable();
    const signal = AbortSignal.any([preparationSignal, AbortSignal.timeout(8_000)]);
    const response = await fetch(url, { cache: "no-store", redirect: "error", signal })
      .catch(() => { throw photoUnavailable(); });
    if (response.status >= 500 || response.status === 429) {
      void response.body?.cancel().catch(() => undefined);
      throw photoUnavailable();
    }
    try {
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new RepairApiError(502, "A saved photo is unavailable for analysis.");
      }
      const bytes = await readBoundedBody(response, uploadMaxBytes(), signal).catch((error: unknown) => {
        if (signal.aborted) throw photoUnavailable();
        throw error instanceof RepairApiError ? error : photoUnavailable();
      });
      if (preparationSignal.aborted) throw photoUnavailable();
      const jpeg = await sharp(bytes, { limitInputPixels: 25_000_000, failOn: "error" })
        .timeout({ seconds: 2 })
        .rotate()
        .resize(MAX_ANALYSIS_PHOTO_DIMENSION, MAX_ANALYSIS_PHOTO_DIMENSION, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 72 })
        .toBuffer();
      const content = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
      if (content.length > MAX_AI_IMAGE_DATA_URL_LENGTH) throw new Error("Photo too large after resizing");
      images.push(content);
    } catch (error) {
      if (error instanceof RetryablePreparationError) throw error;
      throw new RepairApiError(502, "The saved photos could not be prepared for analysis. Check the attachments before continuing.");
    }
  }
  return images;
}
