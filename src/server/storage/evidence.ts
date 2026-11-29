import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readBoundedBody } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { createRenoPrivateSupabase, EVIDENCE_BUCKET } from "@/server/supabase";
import { isSupportedPhoto, type PhotoContentType } from "./photo";
import { accountStorageMaxBytes, mediaReadLinksPerMinute, mediaReadTtlSeconds, siteStorageMaxBytes, uploadMaxBytes } from "./settings";

const extension: Record<PhotoContentType, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
};
const mediaPath = /^[0-9a-f]{64}\/[A-Za-z0-9_-]{1,128}\/[0-9a-f-]{36}\.[a-z0-9]{1,8}$/;

type PrivateClient = ReturnType<typeof createRenoPrivateSupabase>;
type EvidenceUpload = { requestId: string; contentType: PhotoContentType; size: number };

const evidencePaths = z.object({ storage_path: z.string().max(256) });
const evidenceData = z.object({
  evidence: z.object({
    photos: z.array(z.unknown()).max(50).optional(),
  }).optional(),
});

function isOwnedPath(ownerId: string, requestId: string, path: string) {
  return mediaPath.test(path) && path.startsWith(`${ownerId}/${requestId}/`);
}

function assertOwnedPath(ownerId: string, requestId: string, path: string) {
  if (!isOwnedPath(ownerId, requestId, path)) throw new RepairApiError(404, "Photo or video not found.");
}

async function requestPaths(supabase: PrivateClient, ownerId: string, requestId: string) {
  const { data, error } = await supabase.from("reno_requests").select("data")
    .eq("owner_id", ownerId).eq("id", requestId).is("deleted_at", null).maybeSingle();
  if (error) throw error;
  if (!data) throw new RepairApiError(404, "Repair request not found.");
  const parsed = evidenceData.safeParse(data.data);
  if (!parsed.success) throw new RepairApiError(409, "The saved attachments could not be read.");
  const paths = (items: unknown[]) => items.flatMap((item) => {
    const media = evidencePaths.safeParse(item);
    return media.success && isOwnedPath(ownerId, requestId, media.data.storage_path) ? [media.data.storage_path] : [];
  });
  const photos = parsed.data.evidence?.photos ?? [];
  return { photos: paths(photos), photoCount: photos.length };
}

async function cancel(supabase: PrivateClient, ownerId: string, requestId: string, paths: string[]) {
  const { error } = await supabase.rpc("reno_cancel_evidence", {
    p_owner_id: ownerId, p_request_id: requestId, p_paths: paths,
  });
  if (error) throw error;
}

export async function cancelEvidenceUploads(ownerId: string, requestId: string, paths: string[]) {
  for (const path of paths) assertOwnedPath(ownerId, requestId, path);
  await cancel(createRenoPrivateSupabase(), ownerId, requestId, paths);
}

export async function prepareEvidenceUpload(ownerId: string, { requestId, contentType, size }: EvidenceUpload) {
  if (size > uploadMaxBytes()) throw new RepairApiError(413, "The photo exceeds the configured upload size.");
  const path = `${ownerId}/${requestId}/${randomUUID()}.${extension[contentType]}`;
  const supabase = createRenoPrivateSupabase();
  const { data: status, error: reservationError } = await supabase.rpc("reno_reserve_evidence", {
    p_owner_id: ownerId, p_request_id: requestId, p_path: path, p_content_type: contentType, p_declared_bytes: size,
    p_account_limit: accountStorageMaxBytes(), p_site_limit: siteStorageMaxBytes(),
  });
  if (reservationError) throw reservationError;
  if (status === "not_found") throw new RepairApiError(404, "An owned draft with an active home is required.");
  if (status === "photo_limit") throw new RepairApiError(429, "A repair can have up to two photos.");
  if (status === "account_limit") throw new RepairApiError(429, "Your photo storage limit has been reached.");
  if (status === "site_limit") throw new RepairApiError(429, "Beta photo storage has reached its limit.");
  if (status !== "allowed") throw new Error("Unexpected photo reservation result.");

  try {
    const { data, error } = await supabase.storage.from(EVIDENCE_BUCKET).createSignedUploadUrl(path, { upsert: false });
    if (error) throw error;
    return { bucket: EVIDENCE_BUCKET, path, token: data.token };
  } catch (error) {
    // If the token may have been minted, keep its reservation until its lease expires.
    await cancel(supabase, ownerId, requestId, [path]).catch(() => undefined);
    throw error;
  }
}

export async function completeEvidenceUpload(ownerId: string, requestId: string, path: string) {
  assertOwnedPath(ownerId, requestId, path);
  const supabase = createRenoPrivateSupabase();
  const request = await requestPaths(supabase, ownerId, requestId);
  if (request.photos.includes(path)) return { path };
  const { data: reservation, error } = await supabase.from("reno_evidence_objects")
    .select("state,content_type,declared_bytes,token_expires_at,verification_attempts")
    .eq("owner_id", ownerId).eq("request_id", requestId).eq("path", path).maybeSingle();
  if (error) throw error;
  if (!reservation || !["reserved", "ready"].includes(reservation.state) || Date.parse(reservation.token_expires_at) <= Date.now()) {
    throw new RepairApiError(404, "Photo upload reservation not found.");
  }
  if (reservation.state === "ready") return { path };

  // Only one verification may download and decode this object at a time. A
  // transport failure can be retried without unbounded Storage reads.
  const now = Date.now();
  const { data: claim, error: claimError } = await supabase.from("reno_evidence_objects")
    .update({ verification_attempts: reservation.verification_attempts + 1, verify_after: new Date(now + 30_000).toISOString() })
    .eq("owner_id", ownerId).eq("request_id", requestId).eq("path", path).eq("state", "reserved")
    .eq("verification_attempts", reservation.verification_attempts).lt("verification_attempts", 3)
    .lte("verify_after", new Date(now).toISOString()).select("path").maybeSingle();
  if (claimError) throw claimError;
  if (!claim) throw new RepairApiError(429, "The photo verification limit has been reached. Wait or attach the photo again.");

  const bucket = supabase.storage.from(EVIDENCE_BUCKET);
  const info = await bucket.info(path);
  if (info.error) throw new RepairApiError(409, "The upload has not been verified. Try again.");
  if (typeof info.data.size !== "number" || info.data.size !== reservation.declared_bytes
    || info.data.contentType !== reservation.content_type || info.data.size > uploadMaxBytes()
    || !["max-age=0", "no-store"].includes(info.data.cacheControl?.trim().toLowerCase() ?? "")) {
    await cancel(supabase, ownerId, requestId, [path]);
    throw new RepairApiError(400, "The uploaded file does not match the declared photo.");
  }

  const signed = await bucket.createSignedUrl(path, 60);
  if (signed.error) throw signed.error;
  const response = await fetch(signed.data.signedUrl, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new RepairApiError(409, "The upload could not be verified. Try again.");
  const bytes = await readBoundedBody(response, uploadMaxBytes());
  if (bytes.byteLength !== reservation.declared_bytes
    || !await isSupportedPhoto(bytes, reservation.content_type as PhotoContentType)) {
    await cancel(supabase, ownerId, requestId, [path]);
    throw new RepairApiError(400, "Choose a valid JPEG, PNG, or WebP photo up to 25 megapixels.");
  }

  const completed = await supabase.rpc("reno_complete_evidence", {
    p_owner_id: ownerId, p_request_id: requestId, p_path: path, p_bytes: bytes.byteLength,
  });
  if (completed.error) throw completed.error;
  if (completed.data !== true) throw new RepairApiError(409, "The draft or photo reservation changed.");
  return { path };
}

async function signPath(supabase: PrivateClient, path: string) {
  const ttl = mediaReadTtlSeconds();
  const { data, error } = await supabase.storage.from(EVIDENCE_BUCKET).createSignedUrl(path, ttl, { cacheNonce: randomUUID() });
  if (error?.status === 404 || error?.statusCode === "404") throw new RepairApiError(404, "Photo or video not found.");
  if (error) throw error;
  return { url: data.signedUrl, expiresAt: new Date(Date.now() + ttl * 1_000).toISOString() };
}

export async function signEvidenceRead(ownerId: string, requestId: string, path: string) {
  assertOwnedPath(ownerId, requestId, path);
  const supabase = createRenoPrivateSupabase();
  const { data: status, error } = await supabase.rpc("reno_reserve_media_link", {
    p_owner_id: ownerId, p_request_id: requestId, p_path: path, p_per_minute_limit: mediaReadLinksPerMinute(),
  });
  if (error) throw error;
  if (status === "not_found") throw new RepairApiError(404, "Photo or video not found.");
  if (status === "rate_limit") throw new RepairApiError(429, "Too many photo requests. Try again in a minute.");
  if (status !== "allowed") throw new Error("Unexpected evidence link reservation result.");
  return signPath(supabase, path);
}

export async function getEvidencePhotoUrls(ownerId: string, requestId: string) {
  const supabase = createRenoPrivateSupabase();
  const { photos, photoCount } = await requestPaths(supabase, ownerId, requestId);
  const paths = [...new Set(photos)];
  if (paths.length !== photoCount || paths.length > 2) {
    throw new RepairApiError(409, "A saved photo is unavailable for analysis. Start a new repair with photos you can access.");
  }
  if (!paths.length) return [];
  const manifest = await supabase.from("reno_evidence_objects").select("path,state,bytes")
    .eq("owner_id", ownerId).eq("request_id", requestId).in("path", paths);
  if (manifest.error) throw manifest.error;
  const approved = new Set(manifest.data.filter((row) => row.state === "ready" && row.bytes <= uploadMaxBytes()).map((row) => row.path));
  if (paths.some((path) => !approved.has(path))) {
    throw new RepairApiError(409, "A saved photo is unavailable for analysis. Start a new repair with photos you can access.");
  }
  return Promise.all(paths.map(async (path) => (await signPath(supabase, path)).url));
}
