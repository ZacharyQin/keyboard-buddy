import type { CaptureFeedback } from "./feedback.ts";
import { installSafeCallbackInterceptor, type SafeInterceptorHandle } from "./safety-contract.ts";
import {
  asRecord,
  BIMANUAL_HANDOFF_MS,
  BUTTON_LPAD_CLICK,
  BUTTON_RPAD_CLICK,
  BUTTON_TRIGGER_LEFT,
  BUTTON_TRIGGER_RIGHT,
  clamp,
  discoverDocuments,
  ENGLISH_EXTENDED_LONG_PRESS_MS,
  EXTENDED_LONG_PRESS_MS,
  findKeyboard,
  findPadButtons,
  isSensitiveInputContext,
  normalizePadButtonArgs,
  TRACKPAD_POPUP_BREAKOUT_RAW_Y,
  unregisterSubscription,
  VZ_LPAD,
  VZ_RPAD,
  VZ_TOUCH,
  type InputContext,
  type InputTrace,
  type KeyboardBinding,
  type KeyboardManager,
  type NativeKeyboard,
  type NormalizedPadButtonEvent,
  type PadButtonCallbackArg,
  type PadButtonEvent,
  type Subscription,
  type TrackpadInput,
} from "./fiber-probe.ts";
import {
  computeCoordinateScales,
  extractSwipeGeometry,
  refreshSwipeGeometryIfMoved,
  type KeyGeometry,
  type SwipeGeometry,
  type SwipeGeometryResult,
} from "./geometry-extractor.ts";
import {
  computeImeInvariantTrackpadY,
  computeTrackpadSpanRatio,
  measureKeyboardPanelAndSpan,
  projectTrackpadAnalog,
  resolveKeyboardPanelElement,
  STEAM_DECK_PAD_HALF_MM,
  STEAM_DECK_PAD_SIZE_MM,
  TrackpadDirectMapper,
  type TrackpadDirectConfig,
  type TrackpadDirectStepResult,
  type TrackpadVerticalAnchor,
} from "./trackpad-mapper.ts";
import {
  SoftTriggerArbitrator,
  type SoftTriggerArbitratorOptions,
  type SoftTriggerSide,
} from "./soft-trigger-arbitrator.ts";

export {
  computeCoordinateScales,
  computeImeInvariantTrackpadY,
  computeTrackpadSpanRatio,
  ENGLISH_EXTENDED_LONG_PRESS_MS,
  EXTENDED_LONG_PRESS_MS,
  extractSwipeGeometry,
  isSensitiveInputContext,
  normalizePadButtonArgs,
  projectTrackpadAnalog,
  refreshSwipeGeometryIfMoved,
  SoftTriggerArbitrator,
  STEAM_DECK_PAD_HALF_MM,
  STEAM_DECK_PAD_SIZE_MM,
  TRACKPAD_POPUP_BREAKOUT_RAW_Y,
  TrackpadDirectMapper,
  type InputContext,
  type InputTrace,
  type KeyboardBinding,
  type KeyboardManager,
  type KeyGeometry,
  type NativeKeyboard,
  type NormalizedPadButtonEvent,
  type PadButtonCallbackArg,
  type PadButtonEvent,
  type SoftTriggerArbitratorOptions,
  type SoftTriggerSide,
  type Subscription,
  type SwipeGeometry,
  type SwipeGeometryResult,
  type TrackpadDirectConfig,
  type TrackpadDirectStepResult,
  type TrackpadInput,
  type TrackpadVerticalAnchor,
};

const activeWatcherScans = new Set<() => void>();

export function triggerKeyboardGeometryScan(): void {
  for (const fn of activeWatcherScans) {
    try {
      fn();
    } catch {
      /* isolate watcher scan */
    }
  }
}

export interface NativeWatcher {
  stop(): void;
  scan(): void;
}

export function watchKeyboards(
  attached: (binding: KeyboardBinding) => void,
  detached: (binding: KeyboardBinding) => void,
  invalidated: (binding: KeyboardBinding, reason: "target" | "geometry") => void,
): NativeWatcher {
  const bindings = new Map<HTMLElement, { binding: KeyboardBinding; cleanup: () => void; checkGeometry: () => void }>();
  const observedDocs = new Map<Document, MutationObserver>();
  let nextId = 1;
  let stopped = false;
  let scanQueued = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const queueScan = () => {
    if (stopped || scanQueued) return;
    scanQueued = true;
    queueMicrotask(() => {
      scanQueued = false;
      scan();
    });
  };

  const observeDocuments = (docs: readonly Document[]) => {
    for (const doc of docs) {
      if (observedDocs.has(doc) || typeof MutationObserver === "undefined") continue;
      const target = doc.body || doc.documentElement;
      if (!target) continue;
      const isIgnorableTransientNode = (node: Node): boolean => {
        if (node.nodeType !== 1) return true;
        const el = node as HTMLElement;
        if (
          el.hasAttribute("data-kb-injected") ||
          el.hasAttribute("data-kb-swipe-trail") ||
          el.hasAttribute("data-kb-pad-layer")
        ) {
          return true;
        }
        if (el.tagName === "DIV" && el.childElementCount === 1 && el.firstElementChild?.tagName?.toLowerCase() === "svg") {
          return true;
        }
        return false;
      };
      const observer = new MutationObserver(mutations => {
        for (const m of mutations) {
          for (let i = 0; i < m.addedNodes.length; i++) {
            if (!isIgnorableTransientNode(m.addedNodes[i])) {
              queueScan();
              return;
            }
          }
          for (let i = 0; i < m.removedNodes.length; i++) {
            if (!isIgnorableTransientNode(m.removedNodes[i])) {
              queueScan();
              return;
            }
          }
        }
      });
      observer.observe(target, { childList: true, subtree: true });
      observedDocs.set(doc, observer);
    }
    for (const [doc, observer] of observedDocs) {
      if (!docs.includes(doc)) {
        observer.disconnect();
        observedDocs.delete(doc);
      }
    }
  };

  const scan = () => {
    if (stopped) return;
    const docs = discoverDocuments();
    observeDocuments(docs);
    const roots = new Set(docs.flatMap(owner => Array.from(owner.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'))));

    for (const root of roots) {
      const old = bindings.get(root);
      if (old && old.binding.keyboard.m_keyboardDiv.isConnected) {
        old.checkGeometry();
        continue;
      }
      if (old) {
        old.cleanup();
        bindings.delete(root);
        detached(old.binding);
      }
      const keyboard = findKeyboard(root);
      const manager = keyboard?.props?.VirtualKeyboardManager;
      if (!keyboard || !manager) continue;

      const hasAlphaKeysNow = () => Boolean(root.querySelector?.('[data-key="a"]') && root.querySelector?.('[data-key="d"]'));
      const measureEffectiveRect = () => {
        const panelEl = keyboard.m_keyboardDiv && keyboard.m_keyboardDiv !== root ? keyboard.m_keyboardDiv : root;
        return typeof panelEl.getBoundingClientRect === "function"
          ? panelEl.getBoundingClientRect()
          : root.getBoundingClientRect();
      };
      let rect = measureEffectiveRect();
      let hasAlpha = rect.width > 0 && rect.height > 0 && hasAlphaKeysNow();
      const binding: KeyboardBinding = {
        id: nextId++,
        root,
        keyboard,
        manager,
        padButtons: findPadButtons(root, keyboard),
      };
      const geometryChanged = () => {
        const next = measureEffectiveRect();
        const nextAlpha = next.width > 0 && next.height > 0 && hasAlphaKeysNow();
        if (
          Math.abs(next.x - rect.x) < 0.25 &&
          Math.abs(next.y - rect.y) < 0.25 &&
          Math.abs(next.width - rect.width) < 0.25 &&
          Math.abs(next.height - rect.height) < 0.25 &&
          nextAlpha === hasAlpha
        ) {
          return;
        }
        rect = next;
        hasAlpha = nextAlpha;
        invalidated(binding, "geometry");
      };
      const view = root.ownerDocument.defaultView;
      const resize = view && typeof view.ResizeObserver === "function" ? new view.ResizeObserver(geometryChanged) : undefined;
      resize?.observe(root);
      if (keyboard.m_keyboardDiv && keyboard.m_keyboardDiv !== root) resize?.observe(keyboard.m_keyboardDiv);
      view?.addEventListener("resize", geometryChanged);
      root.addEventListener?.("transitionend", geometryChanged);
      root.addEventListener?.("animationend", geometryChanged);
      const cleanup = () => {
        resize?.disconnect();
        view?.removeEventListener("resize", geometryChanged);
        root.removeEventListener?.("transitionend", geometryChanged);
        root.removeEventListener?.("animationend", geometryChanged);
      };
      bindings.set(root, { binding, cleanup, checkGeometry: geometryChanged });
      attached(binding);
    }

    for (const [root, entry] of bindings) {
      if (!roots.has(root) || !root.isConnected) {
        entry.cleanup();
        bindings.delete(root);
        detached(entry.binding);
      }
    }
  };

  activeWatcherScans.add(scan);
  scan();
  if (typeof window !== "undefined") timer = window.setInterval(scan, 1500);

  return {
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
      activeWatcherScans.delete(scan);
      if (timer !== undefined) clearInterval(timer);
      for (const observer of observedDocs.values()) observer.disconnect();
      observedDocs.clear();
      for (const entry of bindings.values()) {
        entry.cleanup();
        detached(entry.binding);
      }
      bindings.clear();
    },
  };
}

export function isPinyinKeyboardLayout(
  binding: KeyboardBinding,
  fallbackLanguage?: "en" | "pinyin",
): boolean {
  const std = asRecord(binding.keyboard.state?.standardLayout);
  if (std) {
    const layoutId = std.layout;
    // SteamUI LY map: layout 2 = Simplified Chinese Pinyin, layout 3 = Traditional Chinese Pinyin
    if (layoutId === 2 || layoutId === 3) return true;
    const token = String(std.locToken ?? std.name ?? "");
    if (/pinyin|chinese_simplified|chinese_traditional/i.test(token)) return true;
    if (typeof layoutId === "number" && layoutId !== 2 && layoutId !== 3) return false;
  }
  return fallbackLanguage === "pinyin";
}

export {
  acquireLongPressDelayHook,
  findExtendedPopupElement,
  hitKeyAt,
  isPadClampedToExtendedPopup,
  openNativeExtendedMenuNow,
  outsideRectWithMargin,
  purgeLongPressSlots,
  purgeNativeTouchState,
  resolveKeyElement,
  resolvePopupElementAt,
} from "./long-press-popup.ts";
export { NativeTouchCapture, type TouchCaptureOptions } from "./touch-capture.ts";
export { DualPadSwipeCapture, type PadCaptureOptions } from "./dual-pad-capture.ts";
