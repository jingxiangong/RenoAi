import type { Property } from "@/schemas/property.schema";
import { clearClarificationDraft } from "@/features/repair/brief/clarification-draft";
import { RecordRevisionSchema, RepairRequestSchema, type RepairRequest, type RepairRequestInput } from "@/schemas/repair-request.schema";
import { AccountSnapshotAccessError, fetchCloudSnapshot } from "./cloud-snapshot";
import {
  PendingMutationSchema, TombstoneSchema, VersionedPropertySchema,
  mutationIdentity, parseList, reconcile, sameRecord, sameRecordVersions, upsert,
  type DiskState, type PendingMutation, type RecordKind, type VersionedProperty,
} from "./records";

export type SyncState = {
  mode: "loading" | "local" | "cloud" | "unavailable";
  loading: boolean;
  error: string | null;
  pending: number;
  skipped: number;
  staleAccount: boolean;
};

const ACCOUNT_API_TIMEOUT_MS = 15_000;
const ACCOUNT_REFRESH_INTERVAL_MS = 30_000;
const OUTBOX_CONCURRENCY = 4;
const REMOVED_RECORD_MESSAGE = "This record was deleted. Pending changes were kept on this device.";
const LINKED_REPAIRS_MESSAGE = "This home now has linked repair requests. Review them before deleting the home.";
const DeletedRepairSchema = TombstoneSchema.pick({ id: true, revision: true });

function linkedRepairs(state: DiskState, homeId: string) {
  const records = new Map(state.requests.filter((item) => item.property_id === homeId).map((item) => [item.id, item]));
  for (const change of state.pending) {
    if (change.kind === "request" && !change.removedElsewhere && change.data?.property_id === homeId) {
      records.set(change.id, change.data);
    }
  }
  return [...records.values()];
}

function removesHomeAndRepairs(change: PendingMutation, homeId?: string) {
  return change.kind === "property" && !change.data && change.cascadeRepairs === true
    && (homeId === undefined || change.id === homeId);
}

function removeLinkedRepairs(state: DiskState, homeId: string, deleted: { id: string; revision: number }[] = []) {
  const revisions = new Map(linkedRepairs(state, homeId).map(({ id, revision }) => [id, revision + 1]));
  for (const { id, revision } of deleted) revisions.set(id, revision);
  state.requests = state.requests.filter(({ id }) => !revisions.has(id));
  state.pending = state.pending.filter(({ kind, id }) => kind !== "request" || !revisions.has(id));
  const removed = new Set(state.removed.map(mutationIdentity));
  for (const [id, revision] of revisions) {
    if (!removed.has(`request:${id}`)) state.removed.push({ kind: "request", id, revision });
  }
  return [...revisions.keys()];
}

export function createLocalStore(scope: string | null, verifiedLegacyScope?: string | null) {
  const prefix = `renoai.account.${scope}`;
  const diskKey = `${prefix}.v1`;
  const selectedPropertyKey = `${prefix}.selected-property`;
  const writes = new Map<string, Promise<void>>();
  const homesWithUnlistedRepairs = new Set<string>();
  let outboxFlush: Promise<void> | undefined;
  let cloudSync: Promise<void> | undefined;
  let sessionCheck: Promise<void> | undefined;
  let sessionCheckQueued = false;
  let lastCloudCheck = 0;
  let memoryRecords: Pick<DiskState, "properties" | "requests"> | undefined;
  let mode: SyncState["mode"] = scope ? "loading" : "unavailable";
  let error: string | null = null;
  let skipped = 0;
  let invalidScope = false;
  let loginEpoch = 0;

  function read(key: string): unknown {
    if (!scope || typeof window === "undefined") return undefined;
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null");
    } catch {
      return undefined;
    }
  }

  function readState(): DiskState {
    const value = read(diskKey);
    if (value && typeof value === "object" && "version" in value && value.version === 1) {
      const disk = value as Record<string, unknown>;
      const memory = disk.cachedRecordsInMemory === true ? memoryRecords : undefined;
      const completeCachePresent = disk.cachedRecordsInMemory !== true || Boolean(memory);
      return {
        version: 1,
        properties: memory?.properties ?? parseList(VersionedPropertySchema, disk.properties),
        requests: memory?.requests ?? parseList(RepairRequestSchema, disk.requests),
        pending: parseList(PendingMutationSchema, disk.pending),
        removed: parseList(TombstoneSchema, disk.removed),
        cloudBacked: disk.cloudBacked === true,
        snapshotTag: completeCachePresent && typeof disk.snapshotTag === "string" && /^"[A-Za-z0-9-]{1,80}"$/.test(disk.snapshotTag)
          ? disk.snapshotTag
          : undefined,
      };
    }
    return {
      version: 1,
      properties: parseList(VersionedPropertySchema, read(`${prefix}.properties`)),
      requests: parseList(RepairRequestSchema, read(`${prefix}.requests`)),
      pending: [],
      removed: [],
    };
  }

  function notify() {
    if (scope && typeof window !== "undefined") window.dispatchEvent(new Event("renoai:change"));
  }

  function markAccountChanged() {
    invalidScope = true;
    loginEpoch++;
    homesWithUnlistedRepairs.clear();
    memoryRecords = undefined;
    mode = "unavailable";
    error = "Your signed-in account changed. Reload this page to continue.";
    notify();
  }

  function saveToStorage(key: string, value: unknown) {
    if (!scope || invalidScope) return false;
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function write(key: string, value: unknown) {
    if (saveToStorage(key, value)) return true;
    error = "Could not save changes on this device. Free some browser storage and try again.";
    notify();
    return false;
  }

  function persist(state: DiskState) {
    if (saveToStorage(diskKey, state)) {
      memoryRecords = undefined;
    } else if (state.cloudBacked && saveToStorage(diskKey, {
      ...state, properties: [], requests: [], cachedRecordsInMemory: true,
    })) {
      // A large cloud history can exceed the disk quota. Keep it visible while
      // persisting pending edits and tombstones for the next visit.
      memoryRecords = { properties: state.properties, requests: state.requests };
    } else {
      error = "Could not save changes on this device. Free some browser storage and try again.";
      notify();
      return false;
    }
    notify();
    return true;
  }

  function view() {
    const state = readState();
    if (invalidScope) return { properties: [], requests: [] };
    const properties = new Map(state.properties.map((record) => [record.id, record]));
    const requests = new Map(state.requests.map((record) => [record.id, record]));
    for (const { kind, id } of state.removed) {
      (kind === "property" ? properties : requests).delete(id);
    }
    for (const change of state.pending) {
      if (change.kind === "property") {
        if (change.data && !change.removedElsewhere) properties.set(change.id, change.data);
        else properties.delete(change.id);
      } else {
        if (change.data && !change.removedElsewhere) requests.set(change.id, change.data);
        else requests.delete(change.id);
      }
    }
    const deletingHomes = new Set(state.pending.filter((change) => removesHomeAndRepairs(change)).map(({ id }) => id));
    return {
      properties: [...properties.values()],
      requests: [...requests.values()].filter(({ property_id }) => !deletingHomes.has(property_id)),
    };
  }

  function properties() { return view().properties; }
  function requests() { return view().requests; }
  function property(id: string) { return properties().find((item) => item.id === id); }
  function request(id: string) { return requests().find((item) => item.id === id); }

  function syncState(): SyncState {
    const state = readState();
    return {
      mode,
      loading: mode === "loading",
      pending: state.pending.length,
      error: error ?? state.pending.find((change) => change.error)?.error ?? null,
      skipped,
      staleAccount: invalidScope,
    };
  }

  function discardRejectedCreation(state: DiskState, key: string) {
    const first = state.pending.find((item) => mutationIdentity(item) === key);
    if (!first?.newRecordRejected) return false;
    state.pending = state.pending.filter((item) => mutationIdentity(item) !== key);
    return true;
  }

  function enqueue(change: PendingMutation) {
    if (!scope || invalidScope) return false;
    const state = readState();
    if (state.removed.some((item) => mutationIdentity(item) === mutationIdentity(change))) return false;
    if (mode === "local" || mode === "cloud") error = null;
    if (mode === "local") {
      const revision = change.baseRevision + 1;
      const cleared = removesHomeAndRepairs(change) ? removeLinkedRepairs(state, change.id) : [];
      if (change.kind === "property") {
        state.properties = change.data ? upsert(state.properties, { ...change.data, revision }) :
          state.properties.filter((item) => item.id !== change.id);
      } else {
        state.requests = change.data ? upsert(state.requests, { ...change.data, revision }) :
          state.requests.filter((item) => item.id !== change.id);
      }
      if (!change.data) state.removed.push({ kind: change.kind, id: change.id, revision });
      if (!persist(state)) return false;
      for (const id of cleared) clearClarificationDraft(scope, id);
      return true;
    }
    const key = mutationIdentity(change);
    if (!change.data && discardRejectedCreation(state, key)) return persist(state);
    state.pending = state.pending.filter((previous) => previous.attempted || mutationIdentity(previous) !== key);
    state.pending.push(change);
    if (!persist(state)) return false;
    if (mode === "cloud") void flush(key);
    else void syncFromCloud();
    return true;
  }

  function adoptLegacyDemo(state: DiskState) {
    if (!verifiedLegacyScope || verifiedLegacyScope === scope || read(diskKey)) return;
    if (state.properties.length || state.requests.length || state.pending.length) return;

    const oldPrefix = `renoai.account.${verifiedLegacyScope}`;
    const claimKey = `${oldPrefix}.adopted-by`;
    if (read(claimKey)) return;
    const properties = parseList(VersionedPropertySchema, read(`${oldPrefix}.properties`));
    const requests = parseList(RepairRequestSchema, read(`${oldPrefix}.requests`))
      .filter(({ evidence }) => !evidence.photos.length && !evidence.videos.length);
    if ((!properties.length && !requests.length) || !write(claimKey, scope)) return;

    state.properties = properties;
    state.requests = requests;
  }

  function settleLocally(state: DiskState) {
    const current = view();
    const cleared = [];
    for (const change of state.pending) {
      if (removesHomeAndRepairs(change)) cleared.push(...removeLinkedRepairs(state, change.id));
    }
    for (const change of state.pending) {
      if (!change.data) state.removed.push({ kind: change.kind, id: change.id, revision: change.baseRevision + 1 });
    }
    state.properties = current.properties;
    state.requests = current.requests;
    state.pending = [];
    return cleared;
  }

  function keepRemovedRecord(state: DiskState, item: { kind: RecordKind; id: string; revision: number }) {
    const key = mutationIdentity(item);
    if (!state.removed.some((existing) => mutationIdentity(existing) === key)) state.removed.push(item);
    state.pending = state.pending.filter((change) => {
      if (mutationIdentity(change) !== key) return true;
      if (!change.data) return false;
      change.removedElsewhere = true;
      change.error = REMOVED_RECORD_MESSAGE;
      return true;
    });
  }

  function handleFailedWrite(operation: PendingMutation, message: string, status?: string) {
    const state = readState();
    const current = state.pending.find((item) => item.mutationId === operation.mutationId);
    if (!current) return;
    if (status === "property_in_use" || (current.kind === "property" && !current.data && status === "conflict")) {
      state.pending = state.pending.filter((item) => item.mutationId !== operation.mutationId);
      if (status === "property_in_use") homesWithUnlistedRepairs.add(current.id);
      error = status === "conflict" ? "This home changed elsewhere. Refresh saved data before deleting it." : message;
    } else {
      current.error = message;
      if (current.data && current.baseRevision === 0 && (status === "active_limit" || status === "record_limit")) {
        current.newRecordRejected = true;
        const key = mutationIdentity(current);
        const last = state.pending.findLast((item) => mutationIdentity(item) === key);
        if (!last?.data) discardRejectedCreation(state, key);
      }
      if (status === "deleted") {
        state.snapshotTag = undefined;
        keepRemovedRecord(state, { kind: current.kind, id: current.id, revision: current.baseRevision });
        if (current.kind === "request") state.requests = state.requests.filter(({ id }) => id !== current.id);
        else state.properties = state.properties.filter(({ id }) => id !== current.id);
      }
    }
    persist(state);
  }

  function acceptMutation(operation: PendingMutation, revision: number, result: unknown, deletedRepairs: unknown) {
    const state = readState();
    const index = state.pending.findIndex(({ mutationId }) => mutationId === operation.mutationId);
    if (index < 0 || state.pending[index].removedElsewhere) return;
    state.snapshotTag = undefined;
    const key = mutationIdentity(operation);
    const next = state.pending.slice(index + 1).find((item) => mutationIdentity(item) === key);
    if (operation.kind === "property") {
      if (operation.data) {
        const item = VersionedPropertySchema.parse(result);
        const current = state.properties.find(({ id }) => id === item.id);
        if (!current || item.revision >= current.revision) state.properties = upsert(state.properties, item);
      } else {
        state.properties = state.properties.filter((item) => item.id !== operation.id || item.revision > revision);
        homesWithUnlistedRepairs.delete(operation.id);
      }
    } else if (operation.data) {
      const item = RepairRequestSchema.parse(result);
      const current = state.requests.find(({ id }) => id === item.id);
      if (!current || item.revision >= current.revision) state.requests = upsert(state.requests, item);
    } else {
      state.requests = state.requests.filter((item) => item.id !== operation.id || item.revision > revision);
    }
    if (!operation.data) state.removed.push({ kind: operation.kind, id: operation.id, revision });
    if (next) {
      next.baseRevision = revision;
      if (next.data) next.data.revision = revision;
    }
    state.pending.splice(index, 1);
    const cleared = removesHomeAndRepairs(operation)
      ? removeLinkedRepairs(state, operation.id, parseList(DeletedRepairSchema, deletedRepairs))
      : [];
    if (!persist(state)) throw new Error("The server saved this change, but device storage is unavailable.");
    for (const id of cleared) clearClarificationDraft(scope, id);
  }

  async function send(operation: PendingMutation) {
    // Commit the attempt before the fetch so a refresh retries with the same mutation ID.
    const state = readState();
    const current = state.pending.find((item) => item.mutationId === operation.mutationId);
    if (!current || invalidScope) return false;
    current.attempted = true;
    current.newRecordRejected = undefined;
    if (!persist(state)) return false;

    const { kind, id, baseRevision, mutationId, data } = current;
    try {
      const response = await fetch("/api/data", {
        method: data ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json", "x-reno-cache-scope": scope! },
        body: JSON.stringify({ kind, id, baseRevision, mutationId, data, cascadeRepairs: removesHomeAndRepairs(current) || undefined }),
        signal: AbortSignal.timeout(ACCOUNT_API_TIMEOUT_MS),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 401 || (response.status === 409 && !result.status)) {
          markAccountChanged();
        } else {
          handleFailedWrite(current, result.error ?? "Cloud save failed. Try again.", result.status);
        }
        return false;
      }
      acceptMutation(current, RecordRevisionSchema.parse(result.revision), result.data, result.deletedRepairs);
      return true;
    } catch {
      handleFailedWrite(current, "Cloud save failed. Try again when you are online.");
      return false;
    }
  }

  function flush(key: string) {
    const active = writes.get(key);
    if (active) return active;
    const pending = Promise.resolve().then(async () => {
      while (mode === "cloud" && !invalidScope) {
        const state = readState();
        const operation = state.pending.find((item) => mutationIdentity(item) === key);
        if (!operation || operation.removedElsewhere) return;
        if (operation.kind === "request" && operation.data) {
          const propertyId = operation.data.property_id;
          if (state.pending.some((item) => removesHomeAndRepairs(item, propertyId))) {
            await flush(`property:${propertyId}`);
            if (readState().pending.some((item) => removesHomeAndRepairs(item, propertyId))) return;
          }
          const propertyWritePending = (item: PendingMutation) => item.kind === "property" && item.id === propertyId && item.data;
          if (state.pending.some(propertyWritePending)) await flush(`property:${propertyId}`);
          if (readState().pending.some(propertyWritePending)) {
            handleFailedWrite(operation, "Save the repair's home before syncing this repair.");
            return;
          }
        }
        if (!await send(operation)) return;
      }
    }).finally(() => { writes.delete(key); });
    writes.set(key, pending);
    return pending;
  }

  function flushAll() {
    if (outboxFlush) return outboxFlush;
    const keys = [...new Set(readState().pending.map(mutationIdentity))];
    outboxFlush = (async () => {
      for (let start = 0; start < keys.length && !invalidScope; start += OUTBOX_CONCURRENCY) {
        await Promise.all(keys.slice(start, start + OUTBOX_CONCURRENCY).map(flush));
      }
    })().finally(() => { outboxFlush = undefined; });
    return outboxFlush;
  }

  function recordMissingFromSnapshot(
    state: DiskState, before: DiskState, kind: RecordKind, retained: { id: string; revision: number }[],
  ) {
    const seen = new Set(retained.map(({ id }) => id));
    const records = kind === "property" ? before.properties : before.requests;
    for (const { id, revision } of records) {
      if (kind === "property" && state.pending.some((item) => removesHomeAndRepairs(item, id))) continue;
      if (revision > 0 && !seen.has(id)) keepRemovedRecord(state, { kind, id, revision });
    }
  }

  function syncFromCloud(reload = false) {
    if (cloudSync) return cloudSync;
    if (!scope || (!reload && (mode === "cloud" || mode === "local"))) return Promise.resolve();
    const before = readState();
    const startingEpoch = loginEpoch;
    const knownTag = before.cloudBacked ? before.snapshotTag : undefined;
    cloudSync = fetchCloudSnapshot(scope, knownTag, AbortSignal.timeout(ACCOUNT_API_TIMEOUT_MS))
      .then((result) => {
        if (loginEpoch !== startingEpoch) return;
        if (result.result === "unchanged") {
          mode = "cloud";
          error = null;
          lastCloudCheck = Date.now();
          notify();
          void flushAll();
          return;
        }
        const { snapshot } = result;
        const state = readState();
        state.snapshotTag = undefined;
        invalidScope = false;
        error = null;
        if (snapshot.mode === "local" && state.cloudBacked) throw new Error("Private cloud data is disabled. Pending changes were kept on this device.");
        mode = snapshot.mode;
        lastCloudCheck = Date.now();
        let cleared: string[] = [];
        if (snapshot.mode === "cloud") {
          state.cloudBacked = true;
          const propertyList = parseList(VersionedPropertySchema, snapshot.properties);
          const requestList = parseList(RepairRequestSchema, snapshot.requests);
          const deleted = new Set(state.removed.map(mutationIdentity));
          skipped = snapshot.skipped + snapshot.properties.length + snapshot.requests.length - propertyList.length - requestList.length;
          const complete = snapshot.complete && skipped === 0;
          state.properties = reconcile(before.properties, state.properties, propertyList, complete)
            .filter(({ id }) => !deleted.has(`property:${id}`))
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
          state.requests = reconcile(before.requests, state.requests, requestList, complete)
            .filter(({ id }) => !deleted.has(`request:${id}`))
            .sort((a, b) => b.created_at.localeCompare(a.created_at));
          if (!snapshot.complete) error = "Some saved records could not be loaded. Try again.";
          if (complete && before.cloudBacked) {
            recordMissingFromSnapshot(state, before, "property", state.properties);
            recordMissingFromSnapshot(state, before, "request", state.requests);
          }
          if (complete && "tag" in result &&
              sameRecordVersions(state.properties, propertyList) && sameRecordVersions(state.requests, requestList)) {
            state.snapshotTag = result.tag;
          }
        } else {
          cleared = settleLocally(state);
          adoptLegacyDemo(state);
        }
        if (persist(state)) for (const id of cleared) clearClarificationDraft(scope, id);
        if (mode === "cloud") void flushAll();
      })
      .catch((reason: unknown) => {
        if (loginEpoch !== startingEpoch) return;
        if (reason instanceof AccountSnapshotAccessError) {
          markAccountChanged();
          return;
        }
        mode = "unavailable";
        error = reason instanceof Error ? reason.message : "Unable to load saved records. Try again.";
        notify();
      })
      .finally(() => { cloudSync = undefined; });
    return cloudSync;
  }

  function syncOnFocus() {
    if (!scope || invalidScope) return;
    if (sessionCheck) {
      // The earlier request can carry the session cookie from before this focus event.
      sessionCheckQueued = true;
      return sessionCheck;
    }
    if (Date.now() - lastCloudCheck >= ACCOUNT_REFRESH_INTERVAL_MS && !cloudSync) return syncFromCloud(true);

    const check = async () => {
      do {
        sessionCheckQueued = false;
        try {
          const response = await fetch("/api/data", {
            method: "HEAD",
            headers: { "x-reno-cache-scope": scope },
            cache: "no-store",
            signal: AbortSignal.timeout(ACCOUNT_API_TIMEOUT_MS),
          });
          if (response.status === 401 || response.status === 409) markAccountChanged();
        } catch {
          // The next full account refresh exposes connectivity failures and offers a retry.
        }
      } while (sessionCheckQueued && !invalidScope);
    };
    sessionCheck = check().finally(() => { sessionCheck = undefined; });
    return sessionCheck;
  }

  function selectedProperty(): VersionedProperty | undefined {
    const available = properties();
    const selected = read(selectedPropertyKey);
    return available.find(({ id }) => id === selected) ?? available[0];
  }

  function hasPropertyRepairs(id: string) {
    return homesWithUnlistedRepairs.has(id) || linkedRepairs(readState(), id).length > 0;
  }

  function queue(kind: "property", id: string, baseRevision: number, data?: VersionedProperty): boolean;
  function queue(kind: "request", id: string, baseRevision: number, data?: RepairRequest): boolean;
  function queue(kind: RecordKind, id: string, baseRevision: number, data?: VersionedProperty | RepairRequest) {
    const pending = PendingMutationSchema.safeParse({
      kind, id, baseRevision, data, mutationId: crypto.randomUUID(), attempted: false,
    });
    return pending.success && enqueue(pending.data);
  }

  function saveRequest(input: RepairRequestInput, expected?: RepairRequest) {
    if (readState().pending.some((item) => removesHomeAndRepairs(item, input.property_id))) return false;
    const previous = request(input.id);
    if (expected && (!previous || !sameRecord(previous, expected))) return false;
    if ((!previous && input.revision) ||
        (previous && (previous.property_id !== input.property_id ||
        (input.revision !== undefined && previous.revision !== input.revision)))) return false;
    const next = RepairRequestSchema.safeParse(input);
    if (!next.success) {
      error = "Check the repair details before saving.";
      notify();
      return false;
    }
    return queue("request", next.data.id, previous?.revision ?? 0, next.data);
  }

  return {
    scope,
    markAccountChanged,
    properties,
    property,
    requests,
    request,
    saveProperty(input: Property, expected?: VersionedProperty) {
      const previous = property(input.id);
      if (expected && (!previous || !sameRecord(previous, expected))) return false;
      const parsed = VersionedPropertySchema.safeParse({ ...input, revision: previous?.revision ?? 0 });
      if (!parsed.success) {
        error = "Check the home details before saving.";
        notify();
        return false;
      }
      if (!queue("property", input.id, parsed.data.revision, parsed.data)) return false;
      write(selectedPropertyKey, input.id);
      notify();
      return true;
    },
    selectProperty(id: string) {
      if (property(id) && write(selectedPropertyKey, id)) notify();
    },
    hasPropertyRepairs,
    deleteProperty(id: string, cascadeRepairs = false) {
      const current = property(id);
      if (!current) return "This home is unavailable.";
      if (!cascadeRepairs && hasPropertyRepairs(id)) return LINKED_REPAIRS_MESSAGE;
      if (!enqueue({
        kind: "property", id, baseRevision: current.revision, mutationId: crypto.randomUUID(),
        attempted: false, cascadeRepairs: cascadeRepairs || undefined,
      })) return "The deletion could not be saved on this device.";
      return null;
    },
    selectedProperty,
    saveRequest,
    deleteRequest(id: string) {
      const current = request(id);
      if (current) return queue("request", id, current.revision);
      return false;
    },
    async flushRequest(id: string) {
      await syncFromCloud();
      if (mode === "cloud") await flush(`request:${id}`);
      const state = syncState();
      const pending = readState().pending.find((item) => item.kind === "request" && item.id === id);
      if (pending || (mode !== "cloud" && mode !== "local")) throw new Error(pending?.error ?? state.error ?? "Sync this repair before continuing.");
      const record = request(id);
      if (!record) throw new Error("This repair is unavailable.");
      return record;
    },
    acceptServerRequest(input: unknown) {
      const parsed = RepairRequestSchema.safeParse(input);
      if (!parsed.success || invalidScope) return false;
      const record = parsed.data;
      const state = readState();
      const current = state.requests.find(({ id }) => id === record.id);
      if (!current || record.property_id !== current.property_id || record.revision < current.revision ||
          state.pending.some((item) => item.kind === "request" && item.id === record.id)) return false;
      if (record.revision === current.revision) return sameRecord(current, record);
      state.snapshotTag = undefined;
      state.requests = upsert(state.requests, record);
      return persist(state);
    },
    syncFromCloud,
    syncOnFocus,
    syncState,
    async retrySync() {
      await syncFromCloud(true);
      if (mode === "cloud") await flushAll();
    },
    subscribe(listener: () => void) {
      function onStorage(event: StorageEvent) {
        if (event.key === diskKey || event.key === selectedPropertyKey) listener();
      }
      window.addEventListener("renoai:change", listener);
      window.addEventListener("storage", onStorage);
      return () => {
        window.removeEventListener("renoai:change", listener);
        window.removeEventListener("storage", onStorage);
      };
    },
  };
}

export type LocalStore = ReturnType<typeof createLocalStore>;
