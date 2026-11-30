import { MAX_REPAIR_PHOTOS } from "@/lib/repair-limits";
import type { MediaItem } from "@/schemas/project-brief.schema";
import { requestPrivateMedia } from "./private-media";

export const SUPPORTED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];

export type RepairAttachment = { id: string; file: File };
export type AttachmentSelection = { attachments: RepairAttachment[]; error: string };

export function appendAttachments(current: RepairAttachment[], additions: RepairAttachment[], maxBytes: number, slots = MAX_REPAIR_PHOTOS): AttachmentSelection {
  const attachments = [...current];
  let error = "";

  for (const attachment of additions) {
    const { file } = attachment;
    if (!SUPPORTED_PHOTO_TYPES.includes(file.type) || file.size === 0) {
      error = "Choose a JPEG, PNG, or WebP photo.";
    } else if (file.size > maxBytes) {
      error = `${file.name} exceeds the photo size limit.`;
    } else if (attachments.length >= slots) {
      error = `You can add up to ${MAX_REPAIR_PHOTOS} photos per repair.`;
    } else {
      attachments.push(attachment);
    }
  }
  return { attachments, error };
}

export async function cancelRepairEvidence(requestId: string, paths: string[], scope: string) {
  if (!paths.length) return;
  await requestPrivateMedia("DELETE", scope, { requestId, paths }).catch(() => {
    // Unlinked reservations remain tracked for server cleanup even if this request fails.
  });
}

export async function prepareRepairEvidence(requestId: string, attachments: RepairAttachment[], scope: string, signal?: AbortSignal): Promise<MediaItem[]> {
  const reserved: string[] = [];
  const photos: MediaItem[] = [];
  const { createEvidenceUploadClient } = await import("./supabase-browser");
  signal?.throwIfAborted();
  const client = createEvidenceUploadClient(signal);
  try {
    for (const { id, file } of attachments) {
      signal?.throwIfAborted();
      const contentType = file.type;
      const size = file.size;
      const { bucket, path, token } = await requestPrivateMedia<{ bucket: string; path: string; token: string }>(
        "POST", scope, { requestId, contentType, size }, signal,
      );
      reserved.push(path);
      const upload = await client.storage.from(bucket)
        .uploadToSignedUrl(path, token, file, { contentType, cacheControl: "0" });
      signal?.throwIfAborted();
      if (upload.error) throw new Error(`Couldn't upload ${file.name}. Try again.`);
      await requestPrivateMedia("PUT", scope, { requestId, path }, signal);
      photos.push({ id, type: "photo", storage_path: path });
    }
    return photos;
  } catch (error) {
    await cancelRepairEvidence(requestId, reserved, scope);
    throw error;
  }
}
