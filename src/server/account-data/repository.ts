import "server-only";

import { z } from "zod";
import { PropertySchema } from "@/schemas/property.schema";
import { RecordRevisionSchema, RepairRequestSchema } from "@/schemas/repair-request.schema";
import { createRenoPrivateSupabase } from "@/server/supabase";

export type AccountRecordKind = "property" | "request";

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

async function listRecords<Schema extends z.ZodType>(ownerId: string, kind: AccountRecordKind, schema: Schema) {
  const client = createRenoPrivateSupabase();
  const records: z.output<Schema>[] = [];
  let lastId = "";
  let skipped = 0;
  const pageSize = 250;
  while (true) {
    const { data, count, error } = await client.from(recordTables[kind])
      .select("id,data,revision", { count: "exact" })
      .eq("owner_id", ownerId)
      .is("deleted_at", null)
      .gt("id", lastId)
      .order("id")
      .limit(pageSize)
      .returns<Row[]>();
    if (error) throw error;

    for (const row of data) {
      const record = parseRecord(schema, row);
      if (record) records.push(record);
      else skipped++;
    }
    // PostgREST can enforce a lower server-wide max-rows than this page size.
    // A short page only completes the snapshot if the total for this cursor agrees.
    if (count === data.length) break;
    if (data.length === 0) return { records, skipped, complete: false };
    lastId = data[data.length - 1].id;
  }
  return { records, skipped, complete: true };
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

export async function listAccountRecords(ownerId: string) {
  const [properties, requests] = await Promise.all([
    listRecords(ownerId, "property", VersionedPropertySchema),
    listRecords(ownerId, "request", RepairRequestSchema),
  ]);
  const skipped = properties.skipped + requests.skipped;
  return {
    properties: properties.records.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    requests: requests.records.sort((a, b) => b.created_at.localeCompare(a.created_at)),
    complete: properties.complete && requests.complete,
    skipped,
  };
}

export function getAccountRequest(ownerId: string, id: string) {
  return getRecord(ownerId, "request", id, RepairRequestSchema);
}

export function getAccountProperty(ownerId: string, id: string) {
  return getRecord(ownerId, "property", id, VersionedPropertySchema);
}

const MutationResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), revision: RecordRevisionSchema, data: z.unknown().optional() }),
  z.object({ status: z.enum(["conflict", "deleted", "invalid", "evidence", "property", "property_in_use"]) }),
]);

export async function mutateAccountRecord(ownerId: string, input: {
  kind: AccountRecordKind;
  id: string;
  baseRevision: number;
  mutationId: string;
  data?: object;
}) {
  const { kind, id, baseRevision, mutationId, data } = input;
  const result = await createRenoPrivateSupabase().rpc("reno_mutate_record", {
    p_owner_id: ownerId,
    p_kind: kind,
    p_id: id,
    p_base_revision: baseRevision,
    p_mutation_id: mutationId,
    p_delete: data === undefined,
    p_data: data ?? null,
  });
  if (result.error) throw result.error;
  const response = MutationResponseSchema.parse(result.data);
  if (response.status !== "ok" || !data) return response;
  const schema = kind === "request" ? RepairRequestSchema : VersionedPropertySchema;
  return { ...response, data: schema.parse({ ...response.data as object, id, revision: response.revision }) };
}
