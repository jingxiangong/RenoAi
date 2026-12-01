import "server-only";

import { z } from "zod";
import { PropertySchema } from "@/schemas/property.schema";
import { RecordRevisionSchema, RepairRequestSchema } from "@/schemas/repair-request.schema";
import { createRenoPrivateSupabase } from "@/server/supabase";

export type AccountRecordKind = "property" | "request";
export type AccountSnapshotCursor = Record<AccountRecordKind, string | null>;

const recordTables = {
  property: "reno_properties",
  request: "reno_requests",
} satisfies Record<AccountRecordKind, string>;

const VersionedPropertySchema = PropertySchema.extend({ revision: RecordRevisionSchema });

type Row = { id: string; data: Record<string, unknown>; revision: number };

function parseRecord<Schema extends z.ZodType>(
  schema: Schema,
  row: Row,
): z.output<Schema> | null {
  const parsed = schema.safeParse({ ...row.data, id: row.id, revision: row.revision });
  return parsed.success ? parsed.data : null;
}

const SNAPSHOT_PAGE_SIZE = 24;
const SNAPSHOT_KIND_BYTES = 1_750_000;

async function listRecords<Schema extends z.ZodType>(
  ownerId: string, kind: AccountRecordKind, schema: Schema, after: string | null,
) {
  if (after === null) return { records: [], skipped: 0, complete: true, next: null };
  const client = createRenoPrivateSupabase();
  const { data, count, error } = await client.from(recordTables[kind])
    .select("id,data,revision", { count: "exact" })
    .eq("owner_id", ownerId)
    .is("deleted_at", null)
    .gt("id", after)
    .order("id")
    .limit(SNAPSHOT_PAGE_SIZE)
    .abortSignal(AbortSignal.timeout(8_000))
    .returns<Row[]>();
  if (error) throw error;
  const records: z.output<Schema>[] = [];
  let skipped = 0;
  let processed = 0;
  let bytes = 0;
  for (const row of data) {
    const record = parseRecord(schema, row);
    const recordBytes = record ? Buffer.byteLength(JSON.stringify(record)) + 1 : 0;
    if (record && recordBytes <= SNAPSHOT_KIND_BYTES) {
      if (bytes + recordBytes > SNAPSHOT_KIND_BYTES) break;
      bytes += recordBytes;
      records.push(record);
    } else {
      skipped++;
    }
    processed++;
  }
  // A lower PostgREST row limit or the response byte budget may split a page.
  const complete = count === processed;
  return { records, skipped, complete, next: complete || !processed ? null : data[processed - 1].id };
}

async function getRecord<Schema extends z.ZodType>(
  ownerId: string, kind: AccountRecordKind, id: string, schema: Schema,
) {
  const { data, error } = await createRenoPrivateSupabase().from(recordTables[kind])
    .select("id,data,revision")
    .eq("owner_id", ownerId)
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle<Row>();
  if (error) throw error;
  return data ? parseRecord(schema, data) : null;
}

export async function listAccountRecords(ownerId: string, cursor: AccountSnapshotCursor = { property: "", request: "" }) {
  const [properties, requests] = await Promise.all([
    listRecords(ownerId, "property", VersionedPropertySchema, cursor.property),
    listRecords(ownerId, "request", RepairRequestSchema, cursor.request),
  ]);
  // A page without rows when more rows were counted cannot safely advance its cursor.
  const stalled = [properties, requests].some(({ complete, next }) => !complete && next === null);
  const nextCursor = !stalled && (properties.next || requests.next)
    ? { property: properties.next, request: requests.next }
    : null;
  return {
    properties: properties.records.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    requests: requests.records.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    complete: properties.complete && requests.complete,
    skipped: properties.skipped + requests.skipped,
    nextCursor,
  };
}

export async function reserveAccountDataRequest(ownerId: string) {
  const { data, error } = await createRenoPrivateSupabase().rpc("reno_take_account_data_slot", { p_owner_id: ownerId });
  if (error) throw error;
  return data === true;
}

export async function reserveAccountSnapshot(ownerId: string) {
  const { data, error } = await createRenoPrivateSupabase().rpc("reno_take_account_snapshot", { p_owner_id: ownerId });
  if (error) throw error;
  return z.string().regex(/^[a-f0-9]{32}$/).nullable().parse(data);
}

export function getAccountRequest(ownerId: string, id: string) {
  return getRecord(ownerId, "request", id, RepairRequestSchema);
}

export function getAccountProperty(ownerId: string, id: string) {
  return getRecord(ownerId, "property", id, VersionedPropertySchema);
}

const MutationResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"), revision: RecordRevisionSchema, data: z.unknown().optional(),
    deletedRepairs: z.array(z.object({ id: z.string(), revision: RecordRevisionSchema })).optional(),
  }),
  z.object({ status: z.enum(["conflict", "deleted", "invalid", "evidence", "property", "property_in_use", "active_limit", "record_limit"]) }),
]);

export async function mutateAccountRecord(ownerId: string, input: {
  kind: AccountRecordKind;
  id: string;
  baseRevision: number;
  mutationId: string;
  data?: object;
  cascadeRepairs?: boolean;
}) {
  const { kind, id, baseRevision, mutationId, data, cascadeRepairs } = input;
  const client = createRenoPrivateSupabase();
  const precondition = {
    p_owner_id: ownerId,
    p_id: id,
    p_base_revision: baseRevision,
    p_mutation_id: mutationId,
  };
  const result = await (kind === "property" && data === undefined && cascadeRepairs
    ? client.rpc("reno_delete_home_and_repairs", precondition)
    : client.rpc("reno_mutate_record", {
      ...precondition, p_kind: kind, p_delete: data === undefined, p_data: data ?? null,
    }));
  if (result.error?.code === "RA001") return { status: "record_limit" as const };
  if (result.error?.code === "RA002") return { status: "active_limit" as const };
  if (result.error) throw result.error;
  const response = MutationResponseSchema.parse(result.data);
  if (response.status !== "ok" || !data) return response;
  const schema = kind === "request" ? RepairRequestSchema : VersionedPropertySchema;
  return { ...response, data: schema.parse({ ...response.data as object, id, revision: response.revision }) };
}
