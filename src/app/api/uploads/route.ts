import { z } from "zod";
import { auth } from "@/auth";
import { AccountAccessError, authenticateAccount } from "@/server/account";
import { readBoundedRequestJson } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { cancelEvidenceUploads, completeEvidenceUpload, prepareEvidenceUpload, signEvidenceRead } from "@/server/storage/evidence";
import { STORAGE_FILE_LIMIT_BYTES, UPLOAD_CONTENT_TYPES, uploadsAvailable } from "@/server/storage/settings";

const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const path = z.string().min(1).max(256);
const prepareBody = z.object({
  requestId, contentType: z.enum(UPLOAD_CONTENT_TYPES), size: z.number().int().positive().max(STORAGE_FILE_LIMIT_BYTES),
});
const pathBody = z.object({ requestId, path });
const cancelBody = z.object({ requestId, paths: z.array(path).min(1).max(2) });
const headers = { "Cache-Control": "private, no-store" };

function evidenceRoute<T>(schema: z.ZodType<T>, operation: (ownerId: string, input: T) => Promise<unknown>) {
  return async (request: Request) => {
    try {
      const account = authenticateAccount({ auth: await auth(), headers: request.headers });
      if (request.method === "POST" && !uploadsAvailable()) {
        throw new RepairApiError(503, "Photo uploads are currently unavailable.");
      }
      const result = schema.safeParse(await readBoundedRequestJson(request, 4_096));
      if (!result.success) throw new RepairApiError(400, "Invalid photo upload request.");
      const { ownerId } = await account.getCloudIdentity();
      return Response.json(await operation(ownerId, result.data), { headers });
    } catch (error) {
      if (error instanceof AccountAccessError || error instanceof RepairApiError) {
        const code = error instanceof AccountAccessError && error.status === 409 ? "account_changed" : undefined;
        return Response.json({ error: error.message, code }, { status: error.status, headers });
      }
      console.error("RenoAI evidence operation failed", error instanceof Error ? error.name : "Storage error");
      return Response.json({ error: "Photo storage is temporarily unavailable." }, { status: 503, headers });
    }
  };
}

export const POST = evidenceRoute(prepareBody, prepareEvidenceUpload);

export const PUT = evidenceRoute(pathBody, (ownerId, { requestId, path }) => completeEvidenceUpload(ownerId, requestId, path));

export const PATCH = evidenceRoute(pathBody, (ownerId, { requestId, path }) => signEvidenceRead(ownerId, requestId, path));

export const DELETE = evidenceRoute(cancelBody, async (ownerId, { requestId, paths }) => {
  await cancelEvidenceUploads(ownerId, requestId, paths);
  return { cancelled: true };
});
