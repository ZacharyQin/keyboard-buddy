import { useCallback, useEffect, useRef, useState } from "react";
import { getState } from "./backend";
import type { PluginState } from "./types";
import { notifyAppearanceStateChanged } from "./appearance/OskAppearanceController";
import { notifySwipeStateChanged } from "./swipe/InputCoordinator";

export function useManagerState() {
  const [state, setState] = useState<PluginState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const refreshInFlight = useRef(false);
  const executing = useRef(false);
  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    try { const next = await getState(); notifySwipeStateChanged(next); notifyAppearanceStateChanged(next); if (alive.current) { setState(next); setError(""); } }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { refreshInFlight.current = false; }
  }, []);
  const runAction = useCallback(async (action: () => Promise<unknown>) => {
    if (executing.current) return;
    executing.current = true; setBusy(true); setError("");
    try { await action(); await refresh(); }
    catch (e) { if (alive.current) setError(e instanceof Error ? e.message : String(e)); await refresh(); }
    finally { executing.current = false; if (alive.current) setBusy(false); }
  }, [refresh]);
  useEffect(() => { alive.current = true; void refresh(); const timer = window.setInterval(() => void refresh(), 2500); return () => { alive.current = false; window.clearInterval(timer); }; }, [refresh]);
  return { state, error, refresh, runAction, busy };
}
