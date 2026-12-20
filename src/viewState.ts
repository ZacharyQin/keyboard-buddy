import { useSyncExternalStore } from "react";
import type { ManagerPageId } from "./types";

export interface ViewState {
  page: ManagerPageId;
  focus: "nav" | "content";
  fromQam: boolean;
}

const initial: ViewState = { page: "repos", focus: "nav", fromQam: false };
let state: ViewState = { ...initial };
const listeners = new Set<() => void>();

export function getView(): ViewState { return state; }
export function updateView(patch: Partial<ViewState>): ViewState {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
  return state;
}
export function resetView(): ViewState { state = { ...initial }; listeners.forEach((listener) => listener()); return state; }
export function subscribeView(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }
export function useView(): ViewState { return useSyncExternalStore(subscribeView, getView, getView); }
