import "server-only";

import sharp from "sharp";
import { MAX_AI_IMAGE_DATA_URL_LENGTH, MAX_REPAIR_PHOTOS } from "@/lib/repair-limits";
import { readBoundedBody } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { getEvidencePhotoUrls } from "@/server/storage/evidence";
import { uploadMaxBytes } from "@/server/storage/settings";

const MAX_ANALYSIS_PHOTO_DIMENSION = 1_280;

export async function loadModelImages(ownerId: string, requestId: string): Promise<string[]> {
  const urls = await getEvidencePhotoUrls(ownerId, requestId);
  return Promise.all(urls.slice(0, MAX_REPAIR_PHOTOS).map(async (url) => {
    try {
      const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8_000) });
      if (!response.ok) throw new Error("Photo unavailable");
      const bytes = await readBoundedBody(response, uploadMaxBytes());
      const jpeg = await sharp(bytes, { limitInputPixels: 25_000_000, failOn: "error" })
        .rotate()
        .resize(MAX_ANALYSIS_PHOTO_DIMENSION, MAX_ANALYSIS_PHOTO_DIMENSION, { fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 72 })
        .toBuffer();
      const content = `data:image/jpeg;base64,${jpeg.toString("base64")}`;
      if (content.length > MAX_AI_IMAGE_DATA_URL_LENGTH) throw new Error("Photo too large after resizing");
      return content;
    } catch {
      throw new RepairApiError(502, "The saved photos could not be prepared for analysis. Check the attachments before continuing.");
    }
  }));
}
