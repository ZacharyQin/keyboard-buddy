import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { KeyboardBuddyApp, KbStoreSnapshot, SimulatorAsyncController } from "./runtime.ts";

export function useKbStore(app: KeyboardBuddyApp): KbStoreSnapshot {
  return useSyncExternalStore(
    (listener) => app.subscribeStore(listener),
    () => app.getStore(),
    () => app.getStore(),
  );
}

export function useKbPollingSession(app: KeyboardBuddyApp, active = true): void {
  const ownerRef = useRef<symbol | null>(null);
  if (!ownerRef.current) ownerRef.current = Symbol("kb-ui-session");
  useEffect(() => {
    const owner = ownerRef.current!;
    app.setSessionActive(owner, active);
    return () => {
      app.setSessionActive(owner, false);
    };
  }, [app, active]);
}

export function useSimulatorController(app: KeyboardBuddyApp): SimulatorAsyncController {
  const ctrlRef = useRef<SimulatorAsyncController | null>(null);
  if (!ctrlRef.current) {
    ctrlRef.current = app.createSimulatorController();
  }
  useEffect(() => {
    const ctrl = ctrlRef.current ?? app.createSimulatorController();
    ctrlRef.current = ctrl;
    return () => {
      ctrl.dispose();
      ctrlRef.current = null;
    };
  }, [app]);
  return ctrlRef.current;
}

export function useKbManagerSession(app: KeyboardBuddyApp) {
  useKbPollingSession(app, true);
  const store = useKbStore(app);
  const refresh = useCallback(async () => {
    await app.refreshNow();
  }, [app]);
  const runAction = useCallback(
    async (action: () => Promise<unknown>): Promise<void> => {
      await app.runAction(action);
    },
    [app],
  );
  return {
    state: store.effectiveState,
    serverState: store.serverState,
    error: store.error,
    busy: store.busy,
    loading: store.loading,
    refresh,
    runAction,
    patchAppearanceLive: app.patchAppearanceLive,
    flushAppearanceNow: app.flushAppearanceNow,
  };
}
