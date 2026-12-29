import type { CaptureFeedback, TracePoint } from "./feedback.ts";
import { EXTENDED_LONG_PRESS_MS, VZ_TOUCH, type InputTrace, type KeyboardBinding } from "../osk-core/fiber-probe.ts";
import { isCompactSymbolPanelOpen, subscribeCompactSymbolPanelState } from "../osk-core/watcher.ts";
import { refreshSwipeGeometryIfMoved, type KeyGeometry, type SwipeGeometry } from "../osk-core/geometry-extractor.ts";
import {
  acquireLongPressDelayHook,
  findExtendedPopupElement,
  hitKeyAt,
  openNativeExtendedMenuNow,
  outsideRectWithMargin,
  purgeLongPressSlots,
  purgeNativeTouchState,
  resolvePopupElementAt,
} from "../osk-core/long-press-popup.ts";

function isInsideOskImeRowOrChrome(el: HTMLElement | null | undefined): boolean {
  if (!el || typeof el.closest !== "function") return false;
  const hit = el.closest<HTMLElement>(".Row_IME, [data-kb-ime-row], .kb-osk-ime-chrome");
  if (!hit) return false;
  return Boolean(
    hit.classList?.contains?.("Row_IME") ||
      hit.classList?.contains?.("kb-osk-ime-chrome") ||
      hit.getAttribute?.("data-kb-ime-row") === "1",
  );
}

export interface TouchCaptureOptions {
  feedback?: CaptureFeedback | (() => CaptureFeedback | undefined);
  longPressDelayMs?: number;
  isPinyinMode?: () => boolean;
  isLayoutActive?: () => boolean;
  syncGeometry?: () => SwipeGeometry | undefined;
  onComplete(trace: InputTrace): void;
}

/**
 * Route 2 Touchscreen Capture:
 * - Instance-level `StartLongPressTimer` hook uniformly delays all 26 `[a-z]` top-bar popups to 900ms
 *   while preserving 0ms native single-key taps (`m_mapTouched` -> `HandleTouchEnd`).
 * - 0~899ms: zero popup occlusion; dragging in ANY direction (including upward `d->e`, `n->i`) claims swipe immediately.
 * - >=900ms: native top bar (`[# | D | d]`, `[ñ | N | n]`, etc.) opens normally; sliding onto `[parent-row]`
 *   and lifting types that symbol, whereas sliding off `[parent-row]` across other alphabet keys closes the popup
 *   and seamlessly enters swipe mode.
 */
export class NativeTouchCapture {
  private disposed = false;
  private releaseHook: () => void;
  private unsubSymState: () => void;
  private sequence?: {
    id: number;
    startKey: KeyGeometry;
    startKeyEl?: HTMLElement;
    startedAt: number;
    claimed: boolean;
    extendedMenuOpened: boolean;
    holdTimer?: ReturnType<typeof setTimeout>;
    visitedKeys: Set<string>;
    pathLength: number;
    trace: InputTrace;
    feedback?: CaptureFeedback;
  };
  private readonly binding: KeyboardBinding;
  private geometry: SwipeGeometry;
  private readonly options: TouchCaptureOptions;

  setGeometry(geometry: SwipeGeometry): void {
    this.geometry = geometry;
  }

  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: TouchCaptureOptions) {
    this.binding = binding;
    this.geometry = geometry;
    this.options = options;
    this.releaseHook = acquireLongPressDelayHook(
      binding.keyboard,
      () => this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS,
    );
    this.unsubSymState = subscribeCompactSymbolPanelState((kbRoot, panel, isOpen) => {
      if (
        isOpen &&
        (kbRoot === this.binding.root ||
          panel === this.binding.keyboard?.m_keyboardDiv ||
          panel === this.binding.root)
      ) {
        this.cancelActive("symbol panel open");
      }
    });
    const doc = binding.root.ownerDocument;
    doc.addEventListener("touchstart", this.onTouchStart, { capture: true, passive: false });
    doc.addEventListener("touchmove", this.onTouchMove, { capture: true, passive: false });
    doc.addEventListener("touchend", this.onTouchEnd, { capture: true, passive: false });
    doc.addEventListener("touchcancel", this.onTouchCancel, { capture: true, passive: false });
    doc.addEventListener("mousedown", this.onMouseDownGuard, { capture: true, passive: false });
  }

  private mapTouch(touch: Touch, now = performance.now()): TracePoint {
    const scale = this.geometry.touchScale || 1;
    return {
      time: now,
      x: touch.clientX / scale,
      y: touch.clientY / scale,
      seg: 0,
      mapped: true,
      contact: touch.identifier,
    };
  }

  private createFeedback(): CaptureFeedback | undefined {
    const f = this.options.feedback;
    return typeof f === "function" ? f() : f;
  }

  private clearSeqTimer(seq = this.sequence): void {
    if (seq?.holdTimer !== undefined) {
      clearTimeout(seq.holdTimer);
      seq.holdTimer = undefined;
    }
  }

  private isImeSheetExpanded(): boolean {
    const panel = this.binding.keyboard?.m_keyboardDiv;
    if (panel?.getAttribute?.("data-kb-ime-expanded") === "1") return true;
    if (this.binding.root?.getAttribute?.("data-kb-ime-expanded") === "1") return true;
    if (typeof this.binding.root?.querySelector === "function") {
      const found = this.binding.root.querySelector(
        '[data-kb-osk-panel="1"][data-kb-ime-expanded="1"], [data-kb-ime-expanded="1"]',
      );
      if (found?.getAttribute?.("data-kb-ime-expanded") === "1") return true;
    }
    return false;
  }

  cancelActive(reason = "symbol panel open"): void {
    if (this.sequence) {
      this.finish("canceled", reason);
    }
  }

  private finish(status: "completed" | "canceled", reason?: string): void {
    const seq = this.sequence;
    if (!seq) return;
    const effectiveStatus =
      status === "completed" &&
      (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv) ||
        this.isImeSheetExpanded())
        ? "canceled"
        : status;
    const effectiveReason =
      effectiveStatus !== status ? "symbol panel open" : reason;
    this.clearSeqTimer(seq);
    this.sequence = undefined;
    seq.trace.status = effectiveStatus;
    seq.trace.reason = effectiveReason;
    seq.trace.endedAt = performance.now();
    try {
      seq.feedback?.finish(effectiveStatus);
    } catch {
      /* visual cleanup */
    }
    if (
      effectiveStatus === "completed" &&
      seq.claimed &&
      (seq.visitedKeys.size >= 2 || seq.pathLength >= this.geometry.medianWidth * 0.9)
    ) {
      this.options.onComplete(seq.trace);
    }
  }

  private onTouchStart = (event: TouchEvent): void => {
    if (this.disposed) return;
    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      if (this.sequence) this.finish("canceled", "symbol panel open");
      return;
    }
    if (this.isImeSheetExpanded()) {
      if (this.sequence) this.finish("canceled", "ime sheet expanded");
      return;
    }
    if (this.options.isLayoutActive && !this.options.isLayoutActive()) return;
    if (this.sequence) {
      if (!this.sequence.claimed && event.touches.length > 1) {
        this.clearSeqTimer();
        this.sequence = undefined;
      }
      return;
    }
    if (event.touches.length !== 1 || event.changedTouches.length !== 1) return;

    const touch = event.changedTouches[0];
    const target = touch.target as HTMLElement | null;
    if (findExtendedPopupElement(target)) return;
    if (isInsideOskImeRowOrChrome(target)) {
      return;
    }

    const synced = this.options.syncGeometry?.() ?? refreshSwipeGeometryIfMoved(this.binding.root, this.geometry)?.geometry;
    if (synced) this.geometry = synced;

    const now = performance.now();
    const pt = this.mapTouch(touch, now);
    const keyEl =
      target && typeof target.closest === "function" && this.binding.root.contains(target)
        ? target.closest<HTMLElement>("[data-key]") ?? undefined
        : undefined;
    const domKey = keyEl?.getAttribute("data-key")?.toLowerCase() || "";
    if (domKey && !/^[a-z]$/.test(domKey)) return;
    const startKey =
      (/^[a-z]$/.test(domKey) ? this.geometry.keys.find(item => item.key === domKey) : undefined) ||
      hitKeyAt(this.geometry, pt.x, pt.y);
    if (!startKey) return;

    const seq: NonNullable<NativeTouchCapture["sequence"]> = {
      id: touch.identifier,
      startKey,
      startKeyEl: keyEl,
      startedAt: now,
      claimed: false,
      extendedMenuOpened: false,
      visitedKeys: new Set([startKey.key]),
      pathLength: 0,
      trace: {
        bindingId: this.binding.id,
        mode: "touch",
        startedAt: now,
        status: "recording",
        points: { touch: [pt], left: [], right: [] },
      },
    };
    this.sequence = seq;

    // Fallback 900ms timer for environments where keyboard.LongPressSlot isn't present (e.g. unit test mocks)
    const kbHasSlot = typeof this.binding.keyboard.LongPressSlot === "function";
    const hasExtended = Boolean(keyEl && typeof keyEl.hasAttribute === "function" && keyEl.hasAttribute("data-extended-chars"));
    const delay = this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS;
    if (hasExtended && keyEl) {
      seq.holdTimer = setTimeout(() => {
        seq.holdTimer = undefined;
        if (this.disposed || this.sequence !== seq || seq.claimed) return;
        seq.extendedMenuOpened = true;
        if (!kbHasSlot) {
          openNativeExtendedMenuNow(this.binding, keyEl, VZ_TOUCH);
        }
      }, delay);
    }
  };

  private onTouchMove = (event: TouchEvent): void => {
    const seq = this.sequence;
    if (!seq) return;
    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      this.finish("canceled", "symbol panel open");
      return;
    }
    if (this.isImeSheetExpanded()) {
      this.finish("canceled", "ime sheet expanded");
      return;
    }
    if (!seq.claimed && event.touches.length > 1) {
      this.clearSeqTimer(seq);
      this.sequence = undefined;
      return;
    }
    const touch = Array.from(event.changedTouches).find(item => item.identifier === seq.id);
    if (!touch) return;

    // Non-sticky check: while the finger is CURRENTLY inside an open [parent-row] top bar, let Valve highlight/pick it;
    // the moment the finger glides off [parent-row] onto other alphabet keys, close the popup and claim swipe!
    if (!seq.claimed && seq.extendedMenuOpened) {
      const popupEl = resolvePopupElementAt(this.binding, touch.clientX, touch.clientY);
      if (popupEl) {
        return;
      }
    }

    const pt = this.mapTouch(touch);
    const pts = seq.trace.points.touch;
    const prev = pts[pts.length - 1];
    const stepDist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
    const minStep = Math.min(0.75, Math.max(0.28, (this.geometry.medianWidth || 60) * 0.012));
    if (stepDist < minStep && pt.time - prev.time < 12) {
      if (seq.claimed) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    seq.pathLength += stepDist;
    pts.push(pt);
    const hit = hitKeyAt(this.geometry, pt.x, pt.y);
    if (hit) seq.visitedKeys.add(hit.key);

    if (!seq.claimed) {
      const disp = Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y);
      const exitedStart =
        (hit !== undefined && hit.key !== seq.startKey.key) ||
        outsideRectWithMargin(seq.startKey, pt.x, pt.y, seq.startKey.width * 0.1);
      if (exitedStart && disp >= seq.startKey.width * 0.52) {
        this.clearSeqTimer(seq);
        seq.extendedMenuOpened = false;
        seq.claimed = true;
        event.preventDefault();
        event.stopImmediatePropagation();
        purgeNativeTouchState(this.binding);
        seq.feedback = this.createFeedback();
        try {
          for (const buffered of pts) seq.feedback?.point("touch", buffered);
        } catch {
          /* visual cleanup */
        }
        return;
      }
    }

    if (seq.claimed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        seq.feedback?.point("touch", pt);
      } catch {
        /* visual cleanup */
      }
    }
  };

  private onMouseDownGuard = (event: MouseEvent): void => {
    if (this.disposed || !this.sequence) return;
    const target = event.target as HTMLElement | null;
    if (!target || !this.binding.root.contains(target) || findExtendedPopupElement(target)) return;
    // Prevent touch-synthesized mousedown during active touch from double-arming mouse slot
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private onTouchEnd = (event: TouchEvent): void => {
    this.endTouch(event, "completed");
  };

  private onTouchCancel = (event: TouchEvent): void => {
    this.endTouch(event, "canceled");
  };

  private endTouch(event: TouchEvent, status: "completed" | "canceled"): void {
    const seq = this.sequence;
    if (!seq) return;
    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      this.finish("canceled", "symbol panel open");
      return;
    }
    if (this.isImeSheetExpanded()) {
      this.finish("canceled", "ime sheet expanded");
      return;
    }
    const touch = Array.from(event.changedTouches).find(item => item.identifier === seq.id);
    if (!touch) return;
    this.clearSeqTimer(seq);
    if (seq.claimed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const pt = this.mapTouch(touch);
      const prev = seq.trace.points.touch[seq.trace.points.touch.length - 1];
      seq.pathLength += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      seq.trace.points.touch.push(pt);
      const hit = hitKeyAt(this.geometry, pt.x, pt.y);
      if (hit) seq.visitedKeys.add(hit.key);
    }
    this.finish(status);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubSymState();
    this.releaseHook();
    this.finish("canceled", "capture disposed");
    const doc = this.binding.root.ownerDocument;
    doc.removeEventListener("touchstart", this.onTouchStart, true);
    doc.removeEventListener("touchmove", this.onTouchMove, true);
    doc.removeEventListener("touchend", this.onTouchEnd, true);
    doc.removeEventListener("touchcancel", this.onTouchCancel, true);
    doc.removeEventListener("mousedown", this.onMouseDownGuard, true);
  }
}

