"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createLocalStore, type SyncState } from "./store";

const LocalStoreContext = createContext(createLocalStore(null));

export function useLocalStore() {
  return useContext(LocalStoreContext);
}

export function useSyncState() {
  const store = useLocalStore();
  const [state, setState] = useState<SyncState>({
    mode: store.scope ? "loading" : "unavailable",
    loading: Boolean(store.scope),
    error: null,
    pending: 0,
    skipped: 0,
    staleAccount: false,
  });
  useEffect(() => {
    const refresh = () => setState(store.syncState());
    refresh();
    return store.subscribe(refresh);
  }, [store]);
  return state;
}

function AccountSync({ children }: { children: ReactNode }) {
  const store = useLocalStore();
  const state = useSyncState();
  useEffect(() => {
    if (!store.scope) return;
    void store.syncFromCloud();
    const refresh = () => { void store.syncOnFocus(); };
    const retryWhenOnline = () => { void store.retrySync(); };
    const refreshWhenVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("renoai:account-changed", store.markAccountChanged);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", retryWhenOnline);
    return () => {
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("renoai:account-changed", store.markAccountChanged);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", retryWhenOnline);
    };
  }, [store]);

  if (state.staleAccount) {
    return (
      <main className="card">
        <p role="alert">Your signed-in account changed. Reload this page to continue.</p>
        <button type="button" className="secondary-btn" onClick={() => window.location.reload()}>Reload</button>
      </main>
    );
  }
  return (
    <>
      {store.scope && Boolean(state.error || state.pending || state.skipped) && (
        <aside className="account-sync-notice no-print" aria-live="polite">
          <span>
            {state.pending > 0 && (state.error ? "Not synced. " : "Syncing changes… ")}
            {state.error || (state.skipped > 0 ? "Some saved records could not be loaded." : "")}
          </span>
          {(state.error || state.skipped > 0) && <button type="button" onClick={() => void store.retrySync()}>Retry</button>}
        </aside>
      )}
      {children}
    </>
  );
}

export function LocalStoreProvider({ scope, verifiedLegacyScope, children }: {
  scope: string | null;
  verifiedLegacyScope?: string | null;
  children: ReactNode;
}) {
  const store = useMemo(() => createLocalStore(scope, verifiedLegacyScope), [scope, verifiedLegacyScope]);
  return (
    <LocalStoreContext.Provider key={scope ?? "signed-out"} value={store}>
      <AccountSync>{children}</AccountSync>
    </LocalStoreContext.Provider>
  );
}
