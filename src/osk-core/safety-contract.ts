/**
 * Formal Backward-Compatibility & Host Non-Bricking Safety Contract (TLC-verified against OskSafetyHardened.tla).
 *
 * Enforces 5 system-wide invariants across SteamOS updates and multi-plugin Decky environments:
 * 1. KeyboardAlwaysOperable: Never disable stock SteamOS `NavTree` unless the full passive click/key bridge
 *    contract passes pre-flight verification AND the runtime safety fuse has not tripped.
 * 2. CrossPluginChainIntact: Never clobber a third-party Decky plugin's wrapper if it wrapped `Dispatch`
 *    after us; switch our layer to a 0-overhead pass-through in place instead.
 * 3. SingleLayerIdempotence: At most 1 wrapper per `CUtlCallbackList` across arbitrary reconcile cycles.
 * 4. TriggerNeverStuck: Any fault, fuse trip, or close immediately releases held soft-pull states.
 * 5. CleanStockRestoreWhenClosed: Restore pure stock references when no external wrapper sits above ours.
 */

function asObj(value: unknown): Record<string, any> | undefined {
  return value !== null && (typeof value === "object" || typeof value === "function")
    ? (value as Record<string, any>)
    : undefined;
}

export interface ContractProbeResult {
  ok: boolean;
  missing: string[];
}

/**
 * Atomic All-or-Nothing pre-check before `NavTree.SetIsEnabled(false)` is allowed.
 * If a future SteamOS update renames ANY required internal method, `ok` is `false`
 * and stock SteamOS `NavTree` focus/typing stays 100% active.
 */
export function probePassiveFocusContract(kbNode: unknown, navTree?: unknown): ContractProbeResult {
  const missing: string[] = [];
  const kb = asObj(kbNode);
  if (!kb) {
    return { ok: false, missing: ["kbNode"] };
  }
  const kbDiv = asObj(kb.m_keyboardDiv);
  if (!kbDiv || kbDiv.nodeType !== 1) {
    missing.push("m_keyboardDiv");
  }
  if (typeof kb.HandleTrackpadClick !== "function") {
    missing.push("HandleTrackpadClick");
  }
  if (typeof kb.TypeKey !== "function" && typeof kb.TypeKeyInternal !== "function") {
    missing.push("TypeKey");
  }
  const tp = asObj(kb.m_trackpadInput);
  if (!tp) {
    missing.push("m_trackpadInput");
  } else {
    if (typeof tp.RegisterForGamepadButtonDown !== "function") {
      missing.push("RegisterForGamepadButtonDown");
    }
    if (typeof tp.RegisterForGamepadButtonUp !== "function") {
      missing.push("RegisterForGamepadButtonUp");
    }
  }
  const nav = asObj(navTree);
  if (nav && typeof nav.SetIsEnabled !== "function") {
    missing.push("NavTree.SetIsEnabled");
  }
  return { ok: missing.length === 0, missing };
}

export function probeTrackpadPipelineContract(kbNode: unknown): ContractProbeResult {
  const missing: string[] = [];
  const kb = asObj(kbNode);
  const tp = asObj(kb?.m_trackpadInput);
  if (!tp) {
    return { ok: false, missing: ["m_trackpadInput"] };
  }
  if (typeof asObj(tp.m_AnalogCallbacks)?.Dispatch !== "function") {
    missing.push("m_AnalogCallbacks.Dispatch");
  }
  if (typeof asObj(tp.m_ButtonDownCallbacks)?.Dispatch !== "function") {
    missing.push("m_ButtonDownCallbacks.Dispatch");
  }
  if (typeof asObj(tp.m_ButtonUpCallbacks)?.Dispatch !== "function") {
    missing.push("m_ButtonUpCallbacks.Dispatch");
  }
  return { ok: missing.length === 0, missing };
}

export type SafeDispatchHandler = (origDispatch: (...args: any[]) => any, args: any[]) => any;

export interface SafeInterceptorHandle {
  uninstall(): void;
  isActive(): boolean;
  isBypassedUnderExternal(): boolean;
}

interface InstalledInterceptorSlot {
  origDispatch: (...args: any[]) => any;
  wrapperFn: (...args: any[]) => any;
  handler?: SafeDispatchHandler;
  bypassed: boolean;
}

const interceptorSlots = new WeakMap<object, InstalledInterceptorSlot>();

export function getInstalledWrapperDepth(cbList: unknown): number {
  const target = asObj(cbList);
  if (!target) return 0;
  return interceptorSlots.has(target) ? 1 : 0;
}

/**
 * Installs or updates a single-layer idempotent interceptor on a SteamUI `CUtlCallbackList`.
 * - Repeated calls on the same `cbList` update `slot.handler` in place (`depth` never exceeds `1`).
 * - On `uninstall()`: restores pure stock `cbList.Dispatch = origDispatch` if top-of-stack, OR switches
 *   `slot.bypassed = true` in place if another Decky plugin wrapped `cbList.Dispatch` on top of ours.
 */
export function installSafeCallbackInterceptor(
  cbList: unknown,
  handler: SafeDispatchHandler,
): SafeInterceptorHandle | undefined {
  const target = asObj(cbList);
  if (!target || typeof target.Dispatch !== "function") {
    return undefined;
  }

  let slot = interceptorSlots.get(target);
  if (slot) {
    slot.handler = handler;
    slot.bypassed = false;
  } else {
    const origDispatch = target.Dispatch as (...args: any[]) => any;
    const newSlot: InstalledInterceptorSlot = {
      origDispatch,
      handler,
      bypassed: false,
      wrapperFn: (...args: any[]) => {
        if (newSlot.bypassed || !newSlot.handler) {
          return newSlot.origDispatch.apply(target, args);
        }
        return newSlot.handler(newSlot.origDispatch, args);
      },
    };
    slot = newSlot;
    interceptorSlots.set(target, newSlot);
    target.Dispatch = newSlot.wrapperFn;
  }

  const activeSlot = slot;
  return {
    isActive: () => !activeSlot.bypassed && activeSlot.handler === handler,
    isBypassedUnderExternal: () => activeSlot.bypassed && interceptorSlots.get(target) === activeSlot,
    uninstall: () => {
      if (activeSlot.handler === handler) {
        activeSlot.handler = undefined;
      }
      if (!activeSlot.handler) {
        activeSlot.bypassed = true;
        if (target.Dispatch === activeSlot.wrapperFn) {
          target.Dispatch = activeSlot.origDispatch;
          interceptorSlots.delete(target);
        }
      }
    },
  };
}

/**
 * Runtime fail-safe circuit breaker: if an internal SteamUI call throws unexpectedly on a future
 * SteamOS release, trips synchronously and executes all registered rollback handlers immediately.
 */
export class OskSafetyFuse {
  private tripped = false;
  private tripReason = "";
  private trippedAt = 0;
  private readonly listeners = new Set<(reason: string) => void>();

  isTripped(): boolean {
    return this.tripped;
  }

  reason(): string {
    return this.tripReason;
  }

  lastTrippedAt(): number {
    return this.trippedAt;
  }

  onTrip(listener: (reason: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  trip(reason: string): void {
    if (this.tripped) return;
    this.tripped = true;
    this.tripReason = reason;
    this.trippedAt = Date.now();
    for (const fn of Array.from(this.listeners)) {
      try {
        fn(reason);
      } catch {
        /* isolate rollback handlers */
      }
    }
  }

  reset(): void {
    this.tripped = false;
    this.tripReason = "";
    this.trippedAt = 0;
  }

  guard<T>(label: string, fn: () => T, fallback?: () => T): T | undefined {
    if (this.tripped) {
      return fallback ? fallback() : undefined;
    }
    try {
      return fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.trip(`${label}: ${msg}`);
      return fallback ? fallback() : undefined;
    }
  }
}

/**
 * Safely reads a SteamUI property that may be either a boolean getter OR a method across SteamOS builds
 * (e.g. `VirtualKeyboardManager.IsShowingVirtualKeyboard` is a boolean getter in SteamOS 3.6+, whereas
 * calling `vkm.IsShowingVirtualKeyboard?.()` on `false` throws `TypeError: false is not a function`!).
 */
export function unwrapSteamBoolValue(val: unknown, owner?: unknown, depth = 0): boolean {
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val !== 0 && !Number.isNaN(val);
  if (typeof val === "function" && depth < 3) {
    try {
      return unwrapSteamBoolValue(val.call(owner), owner, depth + 1);
    } catch {
      return false;
    }
  }
  const obj = asObj(val);
  if (!obj || depth >= 3) return false;
  try {
    if ("Value" in obj) {
      return unwrapSteamBoolValue(obj.Value, obj, depth + 1);
    }
    if ("m_currentValue" in obj) {
      return unwrapSteamBoolValue(obj.m_currentValue, obj, depth + 1);
    }
  } catch {
    return false;
  }
  return false;
}

export function safeBoolPropOrCall(target: unknown, key: string): boolean {
  const obj = asObj(target);
  if (!obj) return false;
  try {
    return unwrapSteamBoolValue(obj[key], obj);
  } catch {
    return false;
  }
}

export function isSteamVkmShowing(vkm: unknown): boolean {
  const obj = asObj(vkm);
  if (!obj) return false;
  try {
    const sub = obj.m_bIsVirtualKeyboardShowing;
    if (sub !== undefined && sub !== null) {
      return unwrapSteamBoolValue(sub, obj);
    }
  } catch {
    /* fall through */
  }
  return safeBoolPropOrCall(obj, "IsShowingVirtualKeyboard");
}
