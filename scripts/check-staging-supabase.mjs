import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import catalog from "../data/pricing/beta-price-catalog.json" with { type: "json" };

const {
  RENO_ACCEPTANCE_SUPABASE_URL: url,
  RENO_ACCEPTANCE_SUPABASE_PUBLISHABLE_KEY: publishableKey,
  RENO_ACCEPTANCE_SUPABASE_SERVICE_ROLE_KEY: serviceKey,
} = process.env;

assert(url && publishableKey && serviceKey, "Set the three RENO_ACCEPTANCE_SUPABASE_* staging variables.");
assert.notEqual(publishableKey, serviceKey, "Use distinct staging publishable and server keys.");

const options = {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15_000) }) },
};
const admin = createClient(url, serviceKey, options);
const visitor = createClient(url, publishableKey, {
  ...options,
  global: { ...options.global, headers: { "x-reno-owner": "invalid-acceptance-owner" } },
});

const serverReadTables = [
  "reno_properties",
  "reno_requests",
  "reno_accounts",
  "reno_evidence_objects",
  "reno_qwen_calls",
  "reno_repair_operations",
  "reno_media_link_windows",
];

for (const table of serverReadTables) {
  const appRead = await admin.from(table).select("*", { head: true }).limit(1);
  assert(!appRead.error, `Server key cannot read ${table}: ${appRead.error?.code}`);
}

const internalTables = [
  "reno_account_data_windows",
  "reno_ai_admission_windows",
  "reno_ai_status_windows",
  "reno_evidence_daily_usage",
];

for (const table of [...serverReadTables, ...internalTables]) {
  const outsideRead = await visitor.from(table).select("*").limit(1);
  assert(["42501", "PGRST205"].includes(outsideRead.error?.code), `Expected denied REST access to ${table}.`);
}

const publicCatalog = await visitor.from("reno_price_catalog")
  .select("catalog_version,job_code,source_status")
  .order("job_code");
assert(!publicCatalog.error, `Current price view is unavailable: ${publicCatalog.error?.code}`);
assert.deepEqual(publicCatalog.data, catalog.rows.filter(({ live }) => live)
  .map(({ job_code }) => ({ catalog_version: catalog.version, job_code, source_status: "verified" }))
  .sort((a, b) => a.job_code.localeCompare(b.job_code)), "Public rows do not match the verified live catalog.");
const retiredCatalog = await visitor.from("reno_price_knowledge").select("*").limit(1);
assert(["42501", "PGRST205"].includes(retiredCatalog.error?.code), "Retired catalog is still readable.");

const bucketName = "repair-evidence";
const serverBucket = admin.storage.from(bucketName);
const visitorBucket = visitor.storage.from(bucketName);
const prefix = `beta-acceptance-${randomUUID()}`;
const readPath = `${prefix}/read.png`;
const unsignedPath = `${prefix}/unsigned.png`;
const signedUploadPath = `${prefix}/signed.png`;
const wrongSignedUploadPath = `${prefix}/different.png`;
const oversizedPath = `${prefix}/oversized.png`;
const videoPath = `${prefix}/blocked.mp4`;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+qkAAAAASUVORK5CYII=", "base64");
const fileOptions = { contentType: "image/png", cacheControl: "0", upsert: false };

const bucket = await admin.storage.getBucket(bucketName);
assert(!bucket.error && bucket.data?.public === false, "Server cannot access a private evidence bucket.");

try {
  const stored = await serverBucket.upload(readPath, png, fileOptions);
  assert(!stored.error, `Could not create the staging fixture: ${stored.error?.message}`);

  const adminDownload = await serverBucket.download(readPath);
  assert(!adminDownload.error && adminDownload.data?.size === png.length, "Server cannot download its fixture.");

  const anonymousList = await visitorBucket.list(prefix);
  assert(!anonymousList.data?.some(({ name }) => name === "read.png"), "Anonymous Storage list disclosed private evidence.");
  const anonymousDownload = await visitorBucket.download(readPath);
  assert(anonymousDownload.error, "Anonymous Storage download succeeded.");
  const anonymousReadToken = await visitorBucket.createSignedUrl(readPath, 600);
  assert(anonymousReadToken.error, "Anonymous Storage read signing succeeded.");
  const anonymousWriteToken = await visitorBucket.createSignedUploadUrl(unsignedPath);
  assert(anonymousWriteToken.error, "Anonymous Storage upload signing succeeded.");
  const unsignedUpload = await visitorBucket.upload(unsignedPath, png, fileOptions);
  assert(unsignedUpload.error, "Anonymous unsigned Storage upload succeeded.");
  await visitorBucket.remove([readPath]);
  const afterRemove = await serverBucket.download(readPath);
  assert(!afterRemove.error && afterRemove.data?.size === png.length, "Anonymous Storage removal succeeded.");

  const { data: signed, error: signError } = await serverBucket.createSignedUrl(readPath, 600);
  assert(!signError && signed?.signedUrl, "Server could not create a signed read link.");
  const signedRead = await fetch(signed.signedUrl, { signal: AbortSignal.timeout(15_000) });
  assert.equal(signedRead.status, 200, "Signed read must return the fixture.");
  assert.deepEqual(Buffer.from(await signedRead.arrayBuffer()), png, "Signed read returned the wrong bytes.");

  // Use a fresh signed URL and allow it to expire without warming the CDN.
  const expiring = await serverBucket.createSignedUrl(readPath, 1);
  assert(!expiring.error && expiring.data?.signedUrl, "Could not create the expiry test link.");
  await delay(2100);
  const expiredRead = await fetch(expiring.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
  assert(!expiredRead.ok, "Storage origin accepted an expired read token.");
  const renewed = await serverBucket.createSignedUrl(readPath, 600, { cacheNonce: randomUUID() });
  assert(!renewed.error && renewed.data?.signedUrl, "An expired read token could not be renewed.");
  const renewedRead = await fetch(renewed.data.signedUrl, { signal: AbortSignal.timeout(15_000) });
  assert(renewedRead.ok, "Renewed signed token could not read the fixture.");

  const publicRead = await fetch(visitorBucket.getPublicUrl(readPath).data.publicUrl, {
    signal: AbortSignal.timeout(15_000),
  });
  assert(!publicRead.ok, "Public URL returned evidence from a private bucket.");

  const signedUpload = await serverBucket.createSignedUploadUrl(signedUploadPath, { upsert: false });
  assert(!signedUpload.error && signedUpload.data?.token, "Server could not sign a fixture upload.");
  const wrongTarget = await visitorBucket.uploadToSignedUrl(wrongSignedUploadPath, signedUpload.data.token, png, fileOptions);
  assert(wrongTarget.error, "An upload token could be used for a different path.");
  const uploaded = await visitorBucket.uploadToSignedUrl(signedUploadPath, signedUpload.data.token, png, fileOptions);
  assert(!uploaded.error, `Authorized direct transfer failed: ${uploaded.error?.message}`);
  const overwritten = await visitorBucket.uploadToSignedUrl(
    signedUploadPath, signedUpload.data.token, Buffer.alloc(8), { ...fileOptions, upsert: true },
  );
  assert(overwritten.error, "Reusing a non-upsert token overwrote an existing object.");
  const info = await serverBucket.info(signedUploadPath);
  assert(!info.error, "Server cannot inspect its signed upload.");
  assert.equal(info.data?.cacheControl, "max-age=0", "Signed upload did not get the expected short cache policy.");
  assert.equal(info.data?.contentType, "image/png", "Signed upload has incorrect MIME metadata.");
  assert.equal(info.data?.size, png.length, "Signed upload has incorrect byte metadata.");
  const uploadRead = await serverBucket.download(signedUploadPath);
  assert(!uploadRead.error && uploadRead.data?.size === png.length, "Server cannot read finalized signed-upload bytes.");

  const oversizedUpload = await serverBucket.createSignedUploadUrl(oversizedPath, { upsert: false });
  assert(!oversizedUpload.error && oversizedUpload.data?.token, "Could not mint the size-limit test token.");
  const oversized = await visitorBucket.uploadToSignedUrl(
    oversizedPath, oversizedUpload.data.token, Buffer.alloc(5242881), fileOptions,
  );
  assert(oversized.error, "Storage accepted a signed upload above its 5 MiB limit.");

  const videoUpload = await serverBucket.createSignedUploadUrl(videoPath, { upsert: false });
  assert(!videoUpload.error && videoUpload.data?.token, "Could not mint the media-type test token.");
  const video = await visitorBucket.uploadToSignedUrl(
    videoPath, videoUpload.data.token, Buffer.from("video fixture"), { ...fileOptions, contentType: "video/mp4" },
  );
  assert(video.error, "Storage accepted a signed video upload.");
} finally {
  const cleanup = await serverBucket.remove([readPath, unsignedPath, signedUploadPath, wrongSignedUploadPath, oversizedPath, videoPath]);
  assert(!cleanup.error, `Could not remove staging fixture ${prefix}: ${cleanup.error?.message}`);
}

const ownerId = createHash("sha256").update(prefix).digest("hex");
const linkedPath = `${ownerId}/${prefix}/${randomUUID()}.jpg`;
const signing = { p_owner_id: ownerId, p_request_id: prefix, p_path: linkedPath, p_per_minute_limit: 1 };
try {
  const linked = await admin.from("reno_requests").insert({
    owner_id: ownerId, id: prefix, data: { evidence: { photos: [{ storage_path: linkedPath }] } },
  });
  assert(!linked.error, "Could not create the media rate-limit fixture.");
  const denied = await visitor.rpc("reno_reserve_media_link", signing);
  assert(denied.error, "A public role could access the private media RPC.");
  const requests = await Promise.all(Array.from({ length: 2 }, () => admin.rpc("reno_reserve_media_link", signing)));
  assert(requests.every(({ error }) => !error), "A media rate reservation failed unexpectedly.");
  assert.deepEqual(requests.map(({ data }) => data).sort(), ["allowed", "rate_limit"], "Concurrent contenders used the last media slot twice.");
  const unlinked = await admin.rpc("reno_reserve_media_link", { ...signing, p_path: `${ownerId}/${prefix}/${randomUUID()}.jpg` });
  assert(!unlinked.error && unlinked.data === "not_found", "An unlinked object path passed media authorization.");
} finally {
  const cleanup = await admin.from("reno_requests").delete().eq("owner_id", ownerId).eq("id", prefix);
  assert(!cleanup.error, "Could not remove the media rate-limit fixture.");
}

console.log("Passed Supabase checks for PostgREST permissions, private Storage, signed transfers, bucket limits and concurrent link authorization.");
