import { Effect, SubscriptionRef } from "effect";
import { useSyncExternalStore } from "react";
import type { ManagerPageId } from "./types.ts";

export interface ViewState {
  page: ManagerPageId;
  focus: "nav" | "content";
  fromQam: boolean;
}

const initial: ViewState = { page: "repos", focus: "nav", fromQam: false };
const viewRef = Effect.runSync(SubscriptionRef.make<ViewState>({ ...initial }));
const listeners = new Set<() => void>();

export function getView(): ViewState {
  return SubscriptionRef.getUnsafe(viewRef);
}

export function updateView(patch: Partial<ViewState>): ViewState {
  const prev = SubscriptionRef.getUnsafe(viewRef);
  const next: ViewState = { ...prev, ...patch };
  Effect.runSync(SubscriptionRef.set(viewRef, next));
  listeners.forEach((listener) => listener());
  return next;
}

export function resetView(): ViewState {
  const next: ViewState = { ...initial };
  Effect.runSync(SubscriptionRef.set(viewRef, next));
  listeners.forEach((listener) => listener());
  return next;
}

export function subscribeView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useView(): ViewState {
  return useSyncExternalStore(subscribeView, getView, getView);
}
