import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import type { SoftTriggerListener } from "../effect/services.ts";

const DEFAULT_BRIDGE_OWNER: object = Object.freeze({ __kbDefaultBridgeOwner: true });

interface OwnerBridgeRecord {
  readonly app: KeyboardBuddyApp;
  readonly activeLeases: Set<string>;
}

const ownerBindings = new Map<object, OwnerBridgeRecord>();

function resolveLatestApp(): KeyboardBuddyApp | undefined {
  let latest: KeyboardBuddyApp | undefined;
  for (const rec of ownerBindings.values()) {
    latest = rec.app;
  }
  return latest;
}

function resolveAppForOwner(owner?: object): KeyboardBuddyApp | undefined {
  if (owner) {
    return ownerBindings.get(owner)?.app;
  }
  return resolveLatestApp();
}

function releaseOwnerRecord(
  owner: object,
  rec: OwnerBridgeRecord,
  teardownWhenLastHolder: boolean,
): void {
  for (const leaseId of Array.from(rec.activeLeases)) {
    try {
      rec.app.setSoftTriggerLease?.(leaseId, false);
    } catch {
      /* ignore */
    }
  }
  rec.activeLeases.clear();
  ownerBindings.delete(owner);
  if (teardownWhenLastHolder) {
    const stillReferenced = Array.from(ownerBindings.values()).some((r) => r.app === rec.app);
    if (!stillReferenced) {
      void rec.app.teardownSoftTrigger?.();
    }
  }
}

export function bindAppearanceRuntimeApp(
  app: KeyboardBuddyApp | undefined,
  owner: object = DEFAULT_BRIDGE_OWNER,
): void {
  const prev = ownerBindings.get(owner);
  if (!app) {
    if (prev) {
      releaseOwnerRecord(owner, prev, false);
    }
    return;
  }
  if (prev && prev.app !== app) {
    releaseOwnerRecord(owner, prev, true);
  }
  const existing = ownerBindings.get(owner);
  ownerBindings.delete(owner);
  ownerBindings.set(owner, {
    app,
    activeLeases: existing ? existing.activeLeases : new Set<string>(),
  });
}

export function unbindAppearanceRuntimeApp(
  ownerOrExpected?: object | KeyboardBuddyApp,
  expectedApp?: KeyboardBuddyApp,
  teardownIfLastHolder = false,
): void {
  if (!ownerOrExpected) {
    for (const [owner, rec] of Array.from(ownerBindings.entries())) {
      releaseOwnerRecord(owner, rec, teardownIfLastHolder);
    }
    ownerBindings.clear();
    return;
  }
  const rec = ownerBindings.get(ownerOrExpected);
  if (rec) {
    if (!expectedApp || rec.app === expectedApp) {
      releaseOwnerRecord(ownerOrExpected, rec, teardownIfLastHolder);
    }
    return;
  }
  for (const [owner, boundRec] of Array.from(ownerBindings.entries())) {
    if (boundRec.app === ownerOrExpected) {
      releaseOwnerRecord(owner, boundRec, teardownIfLastHolder);
    }
  }
}

export function getAppearanceRuntimeApp(owner?: object): KeyboardBuddyApp | undefined {
  return resolveAppForOwner(owner);
}

export function subscribeSoftTrigger(
  handler: SoftTriggerListener,
  owner?: object,
): () => void {
  const app = resolveAppForOwner(owner);
  return app?.subscribeSoftTrigger ? app.subscribeSoftTrigger(handler) : () => {};
}

export function setSoftTriggerLease(
  leaseId: string,
  active: boolean,
  thresholdPct?: number,
  owner?: object,
): void {
  if (owner) {
    const rec = ownerBindings.get(owner);
    if (!rec) return;
    if (active) rec.activeLeases.add(leaseId);
    else rec.activeLeases.delete(leaseId);
    rec.app.setSoftTriggerLease?.(leaseId, active, thresholdPct);
    return;
  }
  let targetEntry: [object, OwnerBridgeRecord] | undefined;
  for (const entry of ownerBindings.entries()) {
    targetEntry = entry;
  }
  if (!targetEntry) return;
  const [, rec] = targetEntry;
  if (active) rec.activeLeases.add(leaseId);
  else rec.activeLeases.delete(leaseId);
  rec.app.setSoftTriggerLease?.(leaseId, active, thresholdPct);
}

export function syncSoftTriggerThreshold(
  thresholdPct: number,
  owner?: object,
): void {
  const app = resolveAppForOwner(owner);
  app?.syncSoftTriggerThreshold?.(thresholdPct);
}

export function teardownSoftTriggerBridge(
  clearBinding = false,
  owner?: object,
): void {
  if (owner) {
    const rec = ownerBindings.get(owner);
    if (!rec) return;
    releaseOwnerRecord(owner, rec, true);
    return;
  }
  const app = resolveLatestApp();
  if (clearBinding) {
    for (const [o, rec] of Array.from(ownerBindings.entries())) {
      releaseOwnerRecord(o, rec, false);
    }
    ownerBindings.clear();
  }
  if (app && (clearBinding || ownerBindings.size === 0)) {
    void app.teardownSoftTrigger?.();
  }
}
