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
const verificationClaim = z.discriminatedUnion("status", [
  z.object({ status: z.literal("allowed"), content_type: z.enum(["image/jpeg", "image/png", "image/webp"]), declared_bytes: z.number().int().positive() }),
  z.object({ status: z.enum(["not_found", "ready", "rate_limit"]) }),
]);

function isOwnedPath(ownerId: string, requestId: string, path: string) {
  return mediaPath.test(path) && path.startsWith(`${ownerId}/${requestId}/`);
}

function assertOwnedPath(ownerId: string, requestId: string, path: string) {
  if (!isOwnedPath(ownerId, requestId, path)) throw new RepairApiError(404, "Photo or video not found.");
}

async function requestPaths(supabase: PrivateClient, ownerId: string, requestId: string) {
  const { data, error } = await supabase.from("reno_requests").select("evidence:data->evidence")
    .eq("owner_id", ownerId).eq("id", requestId).is("deleted_at", null).maybeSingle();
  if (error) throw error;
  if (!data) throw new RepairApiError(404, "Repair request not found.");
  const parsed = evidenceData.safeParse({ evidence: data.evidence ?? undefined });
  if (!parsed.success) throw new RepairApiError(409, "The saved attachments could not be read.");
  const paths = (items: unknown[]) => items.flatMap((item) => {
    const media = evidencePaths.safeParse(item);
    return media.success && isOwnedPath(ownerId, requestId, media.data.storage_path) ? [media.data.storage_path] : [];
  });
  const photos = parsed.data.evidence?.photos ?? [];
  return { photos: paths(photos), photoCount: photos.length };
}

function enforceDailyEvidenceLimit(status: unknown, action: "upload" | "photo access") {
  if (status === "daily_account_limit") throw new RepairApiError(429, `Your daily ${action} limit has been reached.`);
  if (status === "daily_site_limit") throw new RepairApiError(429, `RenoAI has reached its daily ${action} limit.`);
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
  enforceDailyEvidenceLimit(status, "upload");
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
  const { data, error } = await supabase.rpc("reno_claim_evidence_verification", {
    p_owner_id: ownerId, p_request_id: requestId, p_path: path,
  }).single();
  if (error) throw error;
  const claim = verificationClaim.parse(data);
  if (claim.status === "ready") return { path };
  if (claim.status === "rate_limit") {
    throw new RepairApiError(429, "The photo verification limit has been reached. Wait or attach the photo again.");
  }
  if (claim.status !== "allowed") throw new RepairApiError(404, "Photo upload reservation not found.");

  const bucket = supabase.storage.from(EVIDENCE_BUCKET);
  const info = await bucket.info(path);
  if (info.error) throw new RepairApiError(409, "The upload has not been verified. Try again.");
  if (info.data.size !== claim.declared_bytes
    || info.data.contentType !== claim.content_type || info.data.size > uploadMaxBytes()
    || !["max-age=0", "no-store"].includes(info.data.cacheControl?.trim().toLowerCase() ?? "")) {
    await cancel(supabase, ownerId, requestId, [path]);
    throw new RepairApiError(400, "The uploaded file does not match the declared photo.");
  }

  const signal = AbortSignal.timeout(10_000);
  const download = await bucket.download(path, {}, { cache: "no-store", signal }).asStream();
  if (download.error) throw new RepairApiError(409, "The upload could not be verified. Try again.");
  const bytes = await readBoundedBody({ body: download.data, headers: new Headers() }, claim.declared_bytes, signal);
  if (bytes.byteLength !== claim.declared_bytes || !await isSupportedPhoto(bytes, claim.content_type)) {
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
  enforceDailyEvidenceLimit(status, "photo access");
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
