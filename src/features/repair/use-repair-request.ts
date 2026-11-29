"use client";

import { useEffect, useState } from "react";
import type { RepairRequest } from "@/features/account-data/store";
import { useLocalStore, useSyncState } from "@/features/account-data/context";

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

  return [request?.id === requestId ? request : undefined, setRequest, syncState] as const;
}
