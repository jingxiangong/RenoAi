import { z } from "zod";
import { PropertySchema } from "@/schemas/property.schema";
import { RecordIdSchema, RecordRevisionSchema, RepairRequestSchema, type RepairRequest } from "@/schemas/repair-request.schema";

export const VersionedPropertySchema = PropertySchema.extend({ revision: RecordRevisionSchema.default(0) });
export type VersionedProperty = z.output<typeof VersionedPropertySchema>;

const MutationFields = {
  id: RecordIdSchema,
  baseRevision: RecordRevisionSchema,
  mutationId: z.uuid(),
  attempted: z.boolean(),
  error: z.string().optional(),
  removedElsewhere: z.boolean().optional(),
  newRecordRejected: z.boolean().optional(),
};
export const PendingMutationSchema = z.discriminatedUnion("kind", [
  z.object({ ...MutationFields, kind: z.literal("property"), data: VersionedPropertySchema.optional(), cascadeRepairs: z.literal(true).optional() }),
  z.object({ ...MutationFields, kind: z.literal("request"), data: RepairRequestSchema.optional() }),
]);
export type PendingMutation = z.output<typeof PendingMutationSchema>;
export type RecordKind = PendingMutation["kind"];

export const TombstoneSchema = z.object({
  kind: z.enum(["property", "request"]), id: RecordIdSchema, revision: RecordRevisionSchema,
});

export type DiskState = {
  version: 1;
  properties: VersionedProperty[];
  requests: RepairRequest[];
  pending: PendingMutation[];
  removed: z.output<typeof TombstoneSchema>[];
  cloudBacked?: boolean;
  snapshotTag?: string;
};

export const CloudSnapshotSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("local") }),
  z.object({
    mode: z.literal("cloud"),
    complete: z.boolean(),
    skipped: z.number().int().nonnegative(),
    properties: z.array(z.unknown()),
    requests: z.array(z.unknown()),
    nextCursor: z.object({ property: z.string().nullable(), request: z.string().nullable() }).nullish(),
  }),
]);

export const mutationIdentity = (change: { kind: RecordKind; id: string }) => `${change.kind}:${change.id}`;

export function parseList<Schema extends z.ZodType>(schema: Schema, value: unknown): z.output<Schema>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

export function upsert<T extends { id: string }>(records: T[], record: T) {
  return [record, ...records.filter((item) => item.id !== record.id)];
}

export function reconcile<T extends { id: string; revision: number }>(
  before: T[], current: T[], incoming: T[], complete: boolean,
) {
  const known = new Map(current.map((item) => [item.id, item]));
  const incomingIds = new Set(incoming.map(({ id }) => id));
  const beforeRevisions = new Map(before.map(({ id, revision }) => [id, revision]));
  const retained = current.filter((item) => {
    if (incomingIds.has(item.id)) return false;
    return !complete || item.revision > (beforeRevisions.get(item.id) ?? -1);
  });
  return [...incoming.map((item) => {
    const previous = known.get(item.id);
    return previous && previous.revision > item.revision ? previous : item;
  }), ...retained];
}

export function sameRecord(first: RepairRequest | VersionedProperty, second: RepairRequest | VersionedProperty) {
  return JSON.stringify(first) === JSON.stringify(second);
}

export function sameRecordVersions<T extends { id: string; revision: number }>(first: T[], second: T[]) {
  const revisions = new Map(second.map(({ id, revision }) => [id, revision]));
  return first.length === second.length && first.every(({ id, revision }) => revisions.get(id) === revision);
}
