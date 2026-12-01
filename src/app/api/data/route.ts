import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { PropertySchema } from "@/schemas/property.schema";
import { RecordIdSchema, RecordRevisionSchema, RepairRequestSchema } from "@/schemas/repair-request.schema";
import { AccountAccessError, authenticateAccount } from "@/server/account";
import { listAccountRecords, mutateAccountRecord, reserveAccountDataRequest, reserveAccountSnapshot } from "@/server/account-data/repository";
import { getAnalysisAvailability } from "@/server/ai/config";
import { readBoundedRequestJson } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { localStorageModeConfigured } from "@/server/supabase";

const cacheControl = { "Cache-Control": "private, no-store" };

function json(data: unknown, status = 200) {
  const headers = status === 429 ? { ...cacheControl, "Retry-After": "60" } : cacheControl;
  return NextResponse.json(data, { status, headers });
}

type SessionAccount = ReturnType<typeof authenticateAccount>;

function accountRoute(fallback: string, operation: (request: Request, account: SessionAccount) => Promise<Response>) {
  return async (request: Request) => {
    try {
      // A slow response must not refresh the session cookie after the user switches accounts.
      const account = authenticateAccount({ auth: await auth(), headers: request.headers });
      return await operation(request, account);
    } catch (error) {
      if (error instanceof AccountAccessError || error instanceof RepairApiError) {
        return json({ error: error.message }, error.status);
      }
      if (error instanceof z.ZodError) return json({ error: "Invalid record or version." }, 400);
      console.error(fallback, error instanceof Error ? error.name : "database error");
      return json({ error: fallback }, 503);
    }
  };
}

async function reserveDataRequest(account: SessionAccount) {
  const { ownerId } = await account.getCloudIdentity();
  if (!await reserveAccountDataRequest(ownerId)) {
    throw new RepairApiError(429, "Too many saved-data requests. Try again in a minute.");
  }
  return ownerId;
}

export const HEAD = accountRoute("Unable to check your session.", async () =>
  new Response(null, { status: 204, headers: cacheControl })
);

const snapshotCursor = z.string().max(200).nullable();

export const GET = accountRoute("Unable to load saved data.", async (request, account) => {
  if (localStorageModeConfigured() && getAnalysisAvailability().mode === "demo") return json({ mode: "local" });
  const params = new URL(request.url).searchParams;
  const fromFirstPage = !params.has("after_home") && !params.has("after_repair");
  const pagination = fromFirstPage ? undefined : {
    property: snapshotCursor.parse(params.get("after_home")),
    request: snapshotCursor.parse(params.get("after_repair")),
  };
  const { ownerId } = await account.getCloudIdentity();
  const version = await reserveAccountSnapshot(ownerId);
  if (!version) throw new RepairApiError(429, "Too many saved-data requests. Try again in a minute.");
  const etag = `"${version}"`;
  const headers = { ...cacheControl, ETag: etag };
  if (fromFirstPage && request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return NextResponse.json({ mode: "cloud", ...await listAccountRecords(ownerId, pagination) }, { headers });
});

const MutationSchema = z.object({
  kind: z.enum(["property", "request"]),
  id: RecordIdSchema,
  baseRevision: RecordRevisionSchema,
  mutationId: z.uuid(),
});

const SaveMutationSchema = z.discriminatedUnion("kind", [
  MutationSchema.extend({ kind: z.literal("property"), data: PropertySchema }),
  MutationSchema.extend({ kind: z.literal("request"), data: RepairRequestSchema }),
]);

const DeleteMutationSchema = z.discriminatedUnion("kind", [
  MutationSchema.extend({ kind: z.literal("property"), cascadeRepairs: z.boolean().optional() }),
  MutationSchema.extend({ kind: z.literal("request"), cascadeRepairs: z.never().optional() }),
]);

function mutationResponse(result: Awaited<ReturnType<typeof mutateAccountRecord>>) {
  switch (result.status) {
    case "ok":
      return json(result);
    case "deleted":
      return json({ ...result, error: "This record was deleted. Pending changes were kept on this device." }, 409);
    case "conflict":
      return json({ ...result, error: "This record changed elsewhere. Pending changes were kept on this device." }, 409);
    case "property":
      return json({ ...result, error: "The home for this repair is missing." }, 409);
    case "property_in_use":
      return json({ ...result, error: "This home now has linked repair requests. Review them before deleting the home." }, 409);
    case "evidence":
      return json({ ...result, error: "These photos are unavailable for this repair." }, 409);
    case "active_limit":
      return json({ ...result, error: "You reached the saved home or repair limit. Delete an existing record before trying again." }, 409);
    case "record_limit":
      return json({ ...result, error: "You reached the Beta limit for new records. You can still edit and delete saved records." }, 409);
    default:
      return json({ ...result, error: "Invalid record or version." }, 400);
  }
}

export const POST = accountRoute("Unable to save data.", async (request, account) => {
  const input = SaveMutationSchema.parse(await readBoundedRequestJson(request, 128 * 1024));
  if (input.data.id !== input.id) return json({ error: "Mismatched record ID." }, 400);
  const ownerId = await reserveDataRequest(account);
  return mutationResponse(await mutateAccountRecord(ownerId, input));
});

export const DELETE = accountRoute("Unable to delete data.", async (request, account) => {
  const input = DeleteMutationSchema.parse(await readBoundedRequestJson(request, 4 * 1024));
  const ownerId = await reserveDataRequest(account);
  return mutationResponse(await mutateAccountRecord(ownerId, input));
});
