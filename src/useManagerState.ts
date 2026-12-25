import { kbApp } from "./effect/live.ts";
import { useKbManagerSession } from "./effect/react.ts";

export function useManagerState() {
  return useKbManagerSession(kbApp);
}
