import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import type { SoftTriggerListener } from "../effect/services.ts";

let activeAppearanceApp: KeyboardBuddyApp | undefined;

export function bindAppearanceRuntimeApp(app: KeyboardBuddyApp | undefined): void {
  activeAppearanceApp = app;
}

export function unbindAppearanceRuntimeApp(expected?: KeyboardBuddyApp): void {
  if (!expected || activeAppearanceApp === expected) {
    activeAppearanceApp = undefined;
  }
}

export function getAppearanceRuntimeApp(): KeyboardBuddyApp | undefined {
  return activeAppearanceApp;
}

export function subscribeSoftTrigger(handler: SoftTriggerListener): () => void {
  return activeAppearanceApp ? activeAppearanceApp.subscribeSoftTrigger(handler) : () => {};
}

export function setSoftTriggerLease(leaseId: string, active: boolean, thresholdPct?: number): void {
  activeAppearanceApp?.setSoftTriggerLease(leaseId, active, thresholdPct);
}

export function syncSoftTriggerThreshold(thresholdPct: number): void {
  activeAppearanceApp?.syncSoftTriggerThreshold(thresholdPct);
}

export function teardownSoftTriggerBridge(clearBinding = false): void {
  const app = activeAppearanceApp;
  if (clearBinding) {
    activeAppearanceApp = undefined;
  }
  if (app) {
    void app.teardownSoftTrigger();
  }
}
