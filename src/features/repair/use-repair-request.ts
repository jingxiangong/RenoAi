"use client";

import { useEffect, useState } from "react";
import { useLocalStore, useSyncState } from "@/features/account-data/context";
import type { RepairRequest } from "@/schemas/repair-request.schema";

export function useRepairRequest(requestId: string) {
  const localStore = useLocalStore();
  const syncState = useSyncState();
  const [request, setRequest] = useState<RepairRequest>();

  useEffect(() => {
    const hydrate = () => setRequest(localStore.request(requestId));
    const unsubscribe = localStore.subscribe(hydrate);
    hydrate();
    return unsubscribe;
  }, [localStore, requestId]);

  return { request: request?.id === requestId ? request : undefined, sync: syncState };
}
