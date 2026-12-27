import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import type { SoftTriggerListener } from "../effect/services.ts";

let activeAppearanceApp: KeyboardBuddyApp | undefined;

export function bindAppearanceRuntimeApp(app: KeyboardBuddyApp | undefined): void {
  activeAppearanceApp = app;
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

export function teardownSoftTriggerBridge(): void {
  if (activeAppearanceApp) {
    void activeAppearanceApp.teardownSoftTrigger();
  }
}
