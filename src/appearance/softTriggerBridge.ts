import { addEventListener, removeEventListener } from "@decky/api";
import { setTriggerWatch } from "../backend";
import type { SoftTriggerSide } from "../swipe/native-osk";

type SoftTriggerHandler = (side: SoftTriggerSide, isDown: boolean) => void;

const listeners = new Set<SoftTriggerHandler>();
const activeLeases = new Set<string>();
let currentThresholdPct = 35;
let eventBound = false;
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
let thresholdSyncTimer: ReturnType<typeof setTimeout> | undefined;

const onBackendSoftTrigger = (side: unknown, isDown: unknown) => {
  if (side !== "left" && side !== "right") return;
  const down = Boolean(isDown);
  for (const fn of Array.from(listeners)) {
    try {
      fn(side, down);
    } catch {
      /* isolate handler */
    }
  }
};

function ensureBackendEventBound(): void {
  if (eventBound) return;
  try {
    addEventListener<[string, boolean]>("kb_soft_trigger", onBackendSoftTrigger);
    eventBound = true;
  } catch {
    /* safe outside Decky runtime */
  }
}

function unbindBackendEventIfIdle(): void {
  if (!eventBound || listeners.size > 0 || activeLeases.size > 0) return;
  try {
    removeEventListener<[string, boolean]>("kb_soft_trigger", onBackendSoftTrigger);
  } catch {
    /* ignore */
  }
  eventBound = false;
}

function pushWatchStateNow(): void {
  const wantActive = activeLeases.size > 0 && currentThresholdPct < 92;
  void setTriggerWatch(wantActive, currentThresholdPct).catch(() => undefined);
}

export function subscribeSoftTrigger(handler: SoftTriggerHandler): () => void {
  listeners.add(handler);
  ensureBackendEventBound();
  return () => {
    listeners.delete(handler);
    unbindBackendEventIfIdle();
  };
}

export function setSoftTriggerLease(leaseId: string, active: boolean, thresholdPct?: number): void {
  if (typeof thresholdPct === "number" && Number.isFinite(thresholdPct)) {
    currentThresholdPct = Math.max(15, Math.min(95, Math.round(thresholdPct)));
  }
  const hadAny = activeLeases.size > 0;
  const hadThis = activeLeases.has(leaseId);
  if (active) {
    activeLeases.add(leaseId);
    ensureBackendEventBound();
  } else {
    activeLeases.delete(leaseId);
  }
  const hasAny = activeLeases.size > 0;

  if (hasAny && heartbeatTimer === undefined && typeof window !== "undefined") {
    heartbeatTimer = window.setInterval(() => {
      if (activeLeases.size > 0) {
        pushWatchStateNow();
      }
    }, 9000);
  } else if (!hasAny && heartbeatTimer !== undefined) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }

  if (hadAny !== hasAny || (active && !hadThis)) {
    pushWatchStateNow();
  }
  if (!hasAny) {
    unbindBackendEventIfIdle();
  }
}

export function syncSoftTriggerThreshold(thresholdPct: number): void {
  if (!Number.isFinite(thresholdPct)) return;
  const next = Math.max(15, Math.min(95, Math.round(thresholdPct)));
  if (next === currentThresholdPct) return;
  currentThresholdPct = next;
  if (thresholdSyncTimer !== undefined) {
    clearTimeout(thresholdSyncTimer);
  }
  thresholdSyncTimer = setTimeout(() => {
    thresholdSyncTimer = undefined;
    pushWatchStateNow();
  }, 55);
}

export function teardownSoftTriggerBridge(): void {
  activeLeases.clear();
  if (heartbeatTimer !== undefined) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
  if (thresholdSyncTimer !== undefined) {
    clearTimeout(thresholdSyncTimer);
    thresholdSyncTimer = undefined;
  }
  void setTriggerWatch(false, currentThresholdPct).catch(() => undefined);
  listeners.clear();
  unbindBackendEventIfIdle();
}
