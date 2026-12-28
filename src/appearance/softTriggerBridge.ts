import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import type { SoftTriggerListener } from "../effect/services.ts";

const DEFAULT_BRIDGE_OWNER: object = Object.freeze({ __kbDefaultBridgeOwner: true });
const ownerBindings = new Map<object, KeyboardBuddyApp>();

function resolveActiveApp(): KeyboardBuddyApp | undefined {
  let latest: KeyboardBuddyApp | undefined;
  for (const app of ownerBindings.values()) {
    latest = app;
  }
  return latest;
}

export function bindAppearanceRuntimeApp(
  app: KeyboardBuddyApp | undefined,
  owner: object = DEFAULT_BRIDGE_OWNER,
): void {
  if (!app) {
    ownerBindings.delete(owner);
    return;
  }
  ownerBindings.delete(owner);
  ownerBindings.set(owner, app);
}

export function unbindAppearanceRuntimeApp(
  ownerOrExpected?: object | KeyboardBuddyApp,
  expectedApp?: KeyboardBuddyApp,
): void {
  if (!ownerOrExpected) {
    ownerBindings.clear();
    return;
  }
  if (ownerBindings.has(ownerOrExpected)) {
    if (!expectedApp || ownerBindings.get(ownerOrExpected) === expectedApp) {
      ownerBindings.delete(ownerOrExpected);
    }
    return;
  }
  for (const [owner, boundApp] of Array.from(ownerBindings.entries())) {
    if (boundApp === ownerOrExpected) {
      ownerBindings.delete(owner);
    }
  }
}

export function getAppearanceRuntimeApp(): KeyboardBuddyApp | undefined {
  return resolveActiveApp();
}

export function subscribeSoftTrigger(handler: SoftTriggerListener): () => void {
  const app = resolveActiveApp();
  return app ? app.subscribeSoftTrigger(handler) : () => {};
}

export function setSoftTriggerLease(leaseId: string, active: boolean, thresholdPct?: number): void {
  resolveActiveApp()?.setSoftTriggerLease(leaseId, active, thresholdPct);
}

export function syncSoftTriggerThreshold(thresholdPct: number): void {
  resolveActiveApp()?.syncSoftTriggerThreshold(thresholdPct);
}

export function teardownSoftTriggerBridge(
  clearBinding = false,
  owner?: object,
): void {
  if (owner) {
    const ownedApp = ownerBindings.get(owner);
    ownerBindings.delete(owner);
    if (!ownedApp) return;
    const stillReferenced = Array.from(ownerBindings.values()).some((a) => a === ownedApp);
    if (!stillReferenced) {
      void ownedApp.teardownSoftTrigger();
    }
    return;
  }
  const app = resolveActiveApp();
  if (clearBinding) {
    ownerBindings.clear();
  }
  if (app && (clearBinding || ownerBindings.size === 0)) {
    void app.teardownSoftTrigger();
  }
}
