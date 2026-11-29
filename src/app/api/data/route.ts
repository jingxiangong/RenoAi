import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { PropertySchema } from "@/schemas/property.schema";
import { RecordIdSchema, RecordRevisionSchema, RepairRequestSchema } from "@/schemas/repair-request.schema";
import { AccountAccessError, authenticateAccount } from "@/server/account";
import { listAccountRecords, mutateAccountRecord } from "@/server/account-data/repository";
import { getAnalysisAvailability } from "@/server/ai/config";
import { readBoundedJson } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { privateCloudConfigured } from "@/server/supabase";

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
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

export const HEAD = accountRoute("Unable to check your session.", async () =>
  new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } })
);

export const GET = accountRoute("Unable to load saved data.", async (_request, account) => {
  if (!privateCloudConfigured() && getAnalysisAvailability().mode === "demo") return json({ mode: "local" });
  const { ownerId } = await account.getCloudIdentity();
  return json({ mode: "cloud", ...await listAccountRecords(ownerId) });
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
      return json({ ...result, error: "A saved repair still uses this home. Delete its repair records first." }, 409);
    case "evidence":
      return json({ ...result, error: "These photos are unavailable for this repair." }, 409);
    default:
      return json({ ...result, error: "Invalid record or version." }, 400);
  }
}

export const POST = accountRoute("Unable to save data.", async (request, account) => {
  const input = SaveMutationSchema.parse(await readBoundedJson(request, 128 * 1024));
  if (input.data.id !== input.id) return json({ error: "Mismatched record ID." }, 400);
  const { ownerId } = await account.getCloudIdentity();
  return mutationResponse(await mutateAccountRecord(ownerId, input));
});

export const DELETE = accountRoute("Unable to delete data.", async (request, account) => {
  const input = MutationSchema.parse(await readBoundedJson(request, 4 * 1024));
  const { ownerId } = await account.getCloudIdentity();
  return mutationResponse(await mutateAccountRecord(ownerId, input));
});
