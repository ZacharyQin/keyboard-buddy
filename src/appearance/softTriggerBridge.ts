import { kbApp } from "../effect/live.ts";
import type { SoftTriggerListener } from "../effect/services.ts";

export function subscribeSoftTrigger(handler: SoftTriggerListener): () => void {
  return kbApp.subscribeSoftTrigger(handler);
}

export function setSoftTriggerLease(leaseId: string, active: boolean, thresholdPct?: number): void {
  kbApp.setSoftTriggerLease(leaseId, active, thresholdPct);
}

export function syncSoftTriggerThreshold(thresholdPct: number): void {
  kbApp.syncSoftTriggerThreshold(thresholdPct);
}

export function teardownSoftTriggerBridge(): void {
  void kbApp.teardownSoftTrigger();
}
