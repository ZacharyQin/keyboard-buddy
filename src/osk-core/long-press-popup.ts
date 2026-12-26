import {
  asRecord,
  EXTENDED_LONG_PRESS_MS,
  VZ_LPAD,
  VZ_RPAD,
  VZ_TOUCH,
  type KeyboardBinding,
  type NativeKeyboard,
} from "./fiber-probe.ts";
import type { KeyGeometry, SwipeGeometry } from "./geometry-extractor.ts";
import { installSafeCallbackInterceptor, type SafeInterceptorHandle } from "./safety-contract.ts";

export function findExtendedPopupElement(target: unknown): HTMLElement | undefined {
  const rec = asRecord(target);
  if (!rec) return undefined;
  if (typeof rec.hasAttribute === "function" && rec.hasAttribute("parent-row")) {
    return target as HTMLElement;
  }
  if (typeof rec.closest === "function") {
    const hit = rec.closest("[parent-row]");
    if (hit) return hit as HTMLElement;
  }
  return undefined;
}

export function resolvePopupElementAt(
  binding: KeyboardBinding,
  clientX: number,
  clientY: number,
  hand?: "left" | "right",
): HTMLElement | undefined {
  if (hand) {
    const padState = hand === "left" ? binding.keyboard.m_leftTrackpad : binding.keyboard.m_rightTrackpad;
    const lastEl = findExtendedPopupElement(padState?.lastElement);
    if (lastEl) return lastEl;
  }
  const doc = binding.root?.ownerDocument;
  if (doc && typeof doc.elementFromPoint === "function") {
    try {
      return findExtendedPopupElement(doc.elementFromPoint(clientX, clientY));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function resolveKeyElement(root: HTMLElement, lowerKey: string): HTMLElement | undefined {
  if (typeof root.querySelector !== "function") return undefined;
  const upper = lowerKey.toUpperCase();
  return (root.querySelector(`[data-key="${lowerKey}"], [data-key="${upper}"]`) as HTMLElement | null) ?? undefined;
}

export function isPadClampedToExtendedPopup(binding: KeyboardBinding, hand: "left" | "right"): boolean {
  const slotIdx = hand === "left" ? 1 : 2;
  const stateSlot = binding.keyboard.state?.rgLongPress?.[slotIdx];
  if (stateSlot && (stateSlot.longPressRow != null || stateSlot.longPressCol != null)) return true;
  const liveSlot = binding.keyboard.m_rgLongPress?.[slotIdx];
  if (liveSlot && (liveSlot.longPressRow != null || liveSlot.longPressCol != null)) return true;
  const padState = hand === "left" ? binding.keyboard.m_leftTrackpad : binding.keyboard.m_rightTrackpad;
  if (findExtendedPopupElement(padState?.lastElement)) return true;
  return false;
}

export function purgeLongPressSlots(
  binding: KeyboardBinding,
  sources: readonly number[] = [VZ_TOUCH, VZ_LPAD, VZ_RPAD],
): void {
  const kb = binding.keyboard;
  for (const src of sources) {
    try {
      kb.CancelLongPressTimer?.(src);
      kb.DismissLongPress?.(src);
      kb.ClearHoldTarget?.(src);
    } catch {
      /* resilient across SteamUI builds */
    }
  }
}

const patchedKeyboards = new WeakMap<
  NativeKeyboard,
  { orig: NonNullable<NativeKeyboard["StartLongPressTimer"]>; refs: number; getDelayMs: () => number }
>();

export function acquireLongPressDelayHook(
  keyboard: NativeKeyboard,
  getDelayMs: () => number = () => EXTENDED_LONG_PRESS_MS,
): () => void {
  const origFn = keyboard.StartLongPressTimer;
  if (typeof origFn !== "function") return () => {};

  const existing = patchedKeyboards.get(keyboard);
  if (existing) {
    existing.refs += 1;
    existing.getDelayMs = getDelayMs;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      existing.refs -= 1;
      if (existing.refs <= 0) {
        keyboard.StartLongPressTimer = existing.orig;
        patchedKeyboards.delete(keyboard);
      }
    };
  }

  const state = { orig: origFn, refs: 1, getDelayMs };
  patchedKeyboards.set(keyboard, state);

  keyboard.StartLongPressTimer = function (el: HTMLElement, source: number, isRepeat = false): void {
    const keyAttr = el?.getAttribute?.("data-key") || "";
    if (
      !isRepeat &&
      /^[a-z]$/i.test(keyAttr) &&
      typeof keyboard.LongPressSlot === "function" &&
      typeof keyboard.LongPressTimerExpired === "function" &&
      typeof keyboard.CommitLongPressState === "function"
    ) {
      const slot = keyboard.LongPressSlot(source);
      if (slot) {
        if (slot.nTimer) clearTimeout(slot.nTimer as ReturnType<typeof setTimeout>);
        const delay = Math.max(50, state.getDelayMs());
        slot.nTimer = setTimeout(() => {
          keyboard.LongPressTimerExpired!(source);
        }, delay);
        slot.holdTarget = el;
        keyboard.CommitLongPressState();
        return;
      }
    }
    return state.orig.call(this, el, source, isRepeat);
  };

  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.refs -= 1;
    if (state.refs <= 0) {
      keyboard.StartLongPressTimer = state.orig;
      patchedKeyboards.delete(keyboard);
    }
  };
}

export function openNativeExtendedMenuNow(binding: KeyboardBinding, keyEl: HTMLElement, source: number): void {
  const kb = binding.keyboard;
  const entry = patchedKeyboards.get(kb);
  try {
    if (entry) {
      entry.orig.call(kb, keyEl, source, false);
    } else {
      kb.StartLongPressTimer?.(keyEl, source, false);
    }
    if (typeof kb.LongPressTimerExpired === "function") {
      kb.CancelLongPressTimer?.(source);
      kb.LongPressTimerExpired(source);
    }
  } catch {
    /* resilient across SteamUI builds */
  }
}

export function purgeNativeTouchState(binding: KeyboardBinding): void {
  const kb = binding.keyboard;
  purgeLongPressSlots(binding, [VZ_TOUCH, VZ_LPAD, VZ_RPAD]);
  try {
    kb.m_mapTouched?.clear?.();
    if (binding.root.ownerDocument) kb.UpdateTouchState?.(binding.root.ownerDocument, []);
  } catch {
    /* keep swipe capture resilient across SteamUI builds */
  }
}

export function hitKeyAt(geometry: SwipeGeometry, x: number, y: number): KeyGeometry | undefined {
  for (const k of geometry.keys) {
    if (x >= k.x && x <= k.x + k.width && y >= k.y && y <= k.y + k.height) return k;
  }
  return undefined;
}

export function outsideRectWithMargin(rect: KeyGeometry, x: number, y: number, margin: number): boolean {
  return x < rect.x - margin || x > rect.x + rect.width + margin || y < rect.y - margin || y > rect.y + rect.height + margin;
}


