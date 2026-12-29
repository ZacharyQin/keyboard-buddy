import type { CaptureFeedback, TracePoint } from "./feedback.ts";
import {
  asRecord,
  BIMANUAL_HANDOFF_MS,
  BUTTON_LPAD_CLICK,
  BUTTON_RPAD_CLICK,
  BUTTON_TRIGGER_LEFT,
  BUTTON_TRIGGER_RIGHT,
  clamp,
  DEFAULT_LPAD_TOUCH,
  DEFAULT_RPAD_TOUCH,
  EXTENDED_LONG_PRESS_MS,
  normalizePadButtonArgs,
  TRACKPAD_POPUP_BREAKOUT_RAW_Y,
  unregisterSubscription,
  VZ_LPAD,
  VZ_RPAD,
  VZ_TOUCH,
  type InputTrace,
  type KeyboardBinding,
  type PadButtonCallbackArg,
  type Subscription,
} from "../osk-core/fiber-probe.ts";
import { refreshSwipeGeometryIfMoved, type KeyGeometry, type SwipeGeometry } from "../osk-core/geometry-extractor.ts";
import { SoftTriggerArbitrator } from "../osk-core/soft-trigger-arbitrator.ts";
import { measureKeyboardPanelAndSpan, projectTrackpadAnalog } from "../osk-core/trackpad-mapper.ts";
import { isCompactSymbolPanelOpen, subscribeCompactSymbolPanelState } from "../osk-core/watcher.ts";
import {
  acquireLongPressDelayHook,
  findExtendedPopupElement,
  hitKeyAt,
  isPadClampedToExtendedPopup,
  openNativeExtendedMenuNow,
  outsideRectWithMargin,
  purgeLongPressSlots,
  resolveKeyElement,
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

export interface PadCaptureOptions {
  feedback?: CaptureFeedback | (() => CaptureFeedback | undefined);
  handoffGraceMs?: number;
  longPressDelayMs?: number;
  isPinyinMode?: () => boolean;
  isLayoutActive?: () => boolean;
  syncGeometry?: () => SwipeGeometry | undefined;
  onComplete(trace: InputTrace): void;
}

interface ActiveHandPress {
  keyGeom: KeyGeometry;
  keyEl?: HTMLElement;
  source: number;
  startedAt: number;
  startPt: { x: number; y: number };
  lastRawX: number;
  lastRawY: number;
  popupRawY?: number;
  dragged: boolean;
  extendedMenuOpened: boolean;
  hoveredExtendedEl?: HTMLElement;
  holdTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Route 2 + Scheme B Cooperative Bimanual Dual-Trackpad Capture:
 * - Capacitive touch (`LPAD_TOUCH=19`, `RPAD_TOUCH=21`) is pure hover pre-aiming.
 * - Pressing (`LPAD_CLICK`/`RPAD_CLICK` or `L2`/`R2`) on `Row_IME` or functional keys passes through natively at 0ms.
 * - Pressing on any `[a-z]` key gives a full 900ms aiming/thinking window with ZERO popup occlusion:
 *     (1) Release < 900ms without dragging -> native single-key tap (`TypeKey`);
 *     (2) Drag in ANY direction < 900ms -> bimanual multi-`seg` swipe;
 *     (3) Hold still >= 900ms -> opens 100% native full-precision locked top bar (`[# | D | d]`, `[ñ | N | n]`, etc.)
 *         in slot `LPAD(5)`/`RPAD(6)` (`10mm` cell width + midline clamp); horizontal slide + release types `#`/`D`;
 *     (4) Reverse Breakout: even after >= 900ms locked top bar opens, pulling thumb vertically (`|ΔrawY| >= 0.42`)
 *         dismisses the lock box, remounts the full half-keyboard trackpad, and seamlessly enters swipe mode!
 */
export class DualPadSwipeCapture {
  private disposed = false;
  private releaseHook: () => void;
  private unsubSymState: () => void;
  private touching: { left: boolean; right: boolean } = { left: false, right: false };
  private lastHoverCoords: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
  private lastRawAnalog: { left: { x: number; y: number }; right: { x: number; y: number } } = {
    left: { x: 0, y: 0 },
    right: { x: 0, y: 0 },
  };
  private handPressed: { left?: ActiveHandPress; right?: ActiveHandPress } = {};
  private suppressVgpUpUntil: { left: number; right: number } = { left: 0, right: 0 };
  private swipeClaimed = false;
  private trace?: InputTrace;
  private visitedKeys = new Set<string>();
  private streamLengths: { left: number; right: number } = { left: 0, right: 0 };
  private segIds: { left: number; right: number } = { left: -1, right: -1 };
  private inputScale = 1.25;
  private cachedPanelMetrics?: {
    kbRect?: { x: number; y: number; width: number; height: number };
    spanRatio: number;
    at: number;
  };
  private lastSeenPadPos: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
  private lastSeenRawForSubframe: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
  private touchExpiryTimers: { left?: ReturnType<typeof setTimeout>; right?: ReturnType<typeof setTimeout> } = {};
  private feedbackView?: CaptureFeedback;
  private trailStarted = false;
  private handoffTimer: ReturnType<typeof setTimeout> | undefined;
  private handles: Subscription[] = [];

  private readonly binding: KeyboardBinding;
  private geometry: SwipeGeometry;
  private readonly options: PadCaptureOptions;

  setGeometry(geometry: SwipeGeometry): void {
    this.geometry = geometry;
    this.cachedPanelMetrics = undefined;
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

  private getPanelMetrics(forceRefresh = false): {
    kbRect?: { x: number; y: number; width: number; height: number };
    spanRatio: number;
  } {
    const now = performance.now();
    if (
      !forceRefresh &&
      this.cachedPanelMetrics &&
      (this.handPressed.left !== undefined ||
        this.handPressed.right !== undefined ||
        now - this.cachedPanelMetrics.at < 250)
    ) {
      return this.cachedPanelMetrics;
    }
    const measured = measureKeyboardPanelAndSpan(this.binding);
    const rectSnap = measured.kbRect
      ? {
          x: measured.kbRect.x,
          y: measured.kbRect.y,
          width: measured.kbRect.width,
          height: measured.kbRect.height,
        }
      : undefined;
    this.cachedPanelMetrics = { kbRect: rectSnap, spanRatio: measured.spanRatio, at: now };
    return this.cachedPanelMetrics;
  }

  private clearTouchExpiryTimer(hand: "left" | "right"): void {
    const t = this.touchExpiryTimers[hand];
    if (t !== undefined) {
      clearTimeout(t);
      delete this.touchExpiryTimers[hand];
    }
  }

  private armTouchExpiryTimer(hand: "left" | "right"): void {
    this.clearTouchExpiryTimer(hand);
    this.touchExpiryTimers[hand] = setTimeout(() => {
      delete this.touchExpiryTimers[hand];
      if (this.disposed || this.handPressed[hand]) return;
      const padObj = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
      if (!padObj?.active) {
        this.touching[hand] = false;
        if (
          this.swipeClaimed &&
          this.handoffTimer !== undefined &&
          !this.handPressed.left &&
          !this.handPressed.right &&
          !this.touching.left &&
          !this.touching.right &&
          this.options.handoffGraceMs === undefined &&
          this.getPanelMetrics(false).spanRatio >= 0.99
        ) {
          this.clearHandoffTimer();
          this.completeIfValid();
        }
      }
    }, 115);
  }

  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: PadCaptureOptions) {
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

    try {
      binding.root.setAttribute?.("data-kb-pad-swipe-active", "1");
      binding.keyboard.m_keyboardDiv?.setAttribute?.("data-kb-pad-swipe-active", "1");
    } catch {
      /* mock DOM without setAttribute */
    }

    if (typeof binding.root.addEventListener === "function") {
      binding.root.addEventListener("vgp_onbuttondown", this.onVgpButtonDown as EventListener, { capture: true });
      binding.root.addEventListener("vgp_onbuttonup", this.onVgpButtonUp as EventListener, { capture: true });
    }

    const input = binding.keyboard.m_trackpadInput;
    if (!input) return;
    this.handles.push(
      input.RegisterForAnalog((pad, controller, x, y) => this.onAnalog(pad, controller, x, y)),
      input.RegisterForGamepadButtonDown((btnOrEv, src, ctrl, rep) => this.onButton(btnOrEv, true, src, ctrl, rep)),
      input.RegisterForGamepadButtonUp((btnOrEv, src, ctrl) => this.onButton(btnOrEv, false, src, ctrl, false)),
    );
  }

  private touchHand(button: number): "left" | "right" | undefined {
    if (button === this.binding.padButtons.left) return "left";
    if (button === this.binding.padButtons.right) return "right";
    return undefined;
  }

  private pressHand(button: number): "left" | "right" | undefined {
    if (button === BUTTON_LPAD_CLICK) return "left";
    if (button === BUTTON_RPAD_CLICK) return "right";
    if (button === BUTTON_TRIGGER_LEFT && (this.touching.left || this.binding.keyboard.m_leftTrackpad?.active)) {
      return "left";
    }
    if (button === BUTTON_TRIGGER_RIGHT && (this.touching.right || this.binding.keyboard.m_rightTrackpad?.active)) {
      return "right";
    }
    return undefined;
  }

  private clearHandoffTimer(): void {
    if (this.handoffTimer !== undefined) {
      clearTimeout(this.handoffTimer);
      this.handoffTimer = undefined;
    }
  }

  private clearHoldTimer(hand: "left" | "right"): void {
    const press = this.handPressed[hand];
    if (press?.holdTimer !== undefined) {
      clearTimeout(press.holdTimer);
      press.holdTimer = undefined;
    }
  }

  private createFeedback(): CaptureFeedback | undefined {
    const f = this.options.feedback;
    return typeof f === "function" ? f() : f;
  }

  private ensureSession(): void {
    if (this.trace) return;
    this.trace = {
      bindingId: this.binding.id,
      mode: "pads",
      startedAt: performance.now(),
      status: "recording",
      points: { touch: [], left: [], right: [] },
    };
    this.visitedKeys.clear();
    this.streamLengths = { left: 0, right: 0 };
    this.segIds = { left: -1, right: -1 };
    this.swipeClaimed = false;
    this.trailStarted = false;
  }

  private claimSwipe(): void {
    if (!this.swipeClaimed) {
      this.swipeClaimed = true;
      this.clearHoldTimer("left");
      this.clearHoldTimer("right");
      if (this.handPressed.left) {
        this.handPressed.left.extendedMenuOpened = false;
        this.handPressed.left.hoveredExtendedEl = undefined;
      }
      if (this.handPressed.right) {
        this.handPressed.right.extendedMenuOpened = false;
        this.handPressed.right.hoveredExtendedEl = undefined;
      }
      for (const pad of [this.binding.keyboard.m_leftTrackpad, this.binding.keyboard.m_rightTrackpad]) {
        if (pad && findExtendedPopupElement(pad.lastElement)) {
          pad.lastElement = undefined;
        }
      }
      purgeLongPressSlots(this.binding, [VZ_TOUCH, VZ_LPAD, VZ_RPAD]);
    }
    if (!this.trailStarted && this.trace) {
      this.trailStarted = true;
      this.feedbackView = this.createFeedback();
      try {
        for (const p of this.trace.points.left) this.feedbackView?.point("left", p);
        for (const p of this.trace.points.right) this.feedbackView?.point("right", p);
      } catch {
        /* visual cleanup */
      }
    }
  }

  private currentHoverCoords(hand: "left" | "right"): { x: number; y: number } | undefined {
    if (this.lastSeenPadPos[hand] && this.lastHoverCoords[hand]) {
      return this.lastHoverCoords[hand];
    }
    const pos = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
    if (pos?.active && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      return { x: pos.x, y: pos.y };
    }
    return this.lastHoverCoords[hand];
  }

  private beginHandPress(
    hand: "left" | "right",
    keyGeom: KeyGeometry,
    keyEl: HTMLElement | undefined,
    source: number,
  ): void {
    if (this.handPressed[hand]) return;
    this.getPanelMetrics(true);
    this.clearHandoffTimer();
    this.ensureSession();
    purgeLongPressSlots(this.binding, [source]);

    const now = performance.now();
    const hover = this.currentHoverCoords(hand) || {
      x: keyGeom.x + 0.5 * keyGeom.width,
      y: keyGeom.y + 0.5 * keyGeom.height,
    };
    this.lastHoverCoords[hand] = hover;
    const rawSnap = this.lastRawAnalog[hand];

    this.segIds[hand] += 1;
    const seg = Math.max(0, this.segIds[hand]);
    const resolvedKeyEl = keyEl ?? resolveKeyElement(this.binding.root, keyGeom.key);
    const press: ActiveHandPress = {
      keyGeom,
      keyEl: resolvedKeyEl,
      source,
      startedAt: now,
      startPt: hover,
      lastRawX: rawSnap.x,
      lastRawY: rawSnap.y,
      dragged: false,
      extendedMenuOpened: false,
    };
    this.handPressed[hand] = press;

    const pt: TracePoint = {
      time: now,
      x: hover.x,
      y: hover.y,
      seg,
      mapped: true,
    };
    this.trace!.points[hand].push(pt);
    this.visitedKeys.add(keyGeom.key);

    const otherHand = hand === "left" ? "right" : "left";
    if (this.swipeClaimed || this.handPressed[otherHand] !== undefined) {
      this.claimSwipe();
      try {
        this.feedbackView?.point(hand, pt);
      } catch {
        /* visual cleanup */
      }
      return;
    }

    // Route 2: ALL 26 [a-z] keys keep their native locked top bar ([ # | D | d ], [ ñ | N | n ], etc.), delayed uniformly to 900ms!
    this.armExtendedHoldTimer(hand, press);
  }

  private armExtendedHoldTimer(hand: "left" | "right", press: ActiveHandPress): void {
    if (press.holdTimer !== undefined || this.swipeClaimed || press.dragged) return;
    const el = press.keyEl;
    const hasExtended = Boolean(el && typeof el.hasAttribute === "function" && el.hasAttribute("data-extended-chars"));
    if (!hasExtended || !el) return;
    const delay = this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS;
    press.holdTimer = setTimeout(() => {
      press.holdTimer = undefined;
      if (this.disposed || this.handPressed[hand] !== press || this.swipeClaimed || press.dragged) return;
      press.extendedMenuOpened = true;
      press.popupRawY = press.lastRawY;
      openNativeExtendedMenuNow(this.binding, el, press.source);
    }, delay);
  }

  private emitSingleKeyTap(press: ActiveHandPress, targetEl?: HTMLElement): void {
    const el = targetEl ?? press.keyEl;
    try {
      if (el && typeof this.binding.keyboard.TypeKey === "function") {
        this.binding.keyboard.TypeKey(el);
        return;
      }
    } catch {
      /* fallback to manager virtual key */
    }
    const rawKey = el?.getAttribute?.("data-key") || press.keyGeom.key;
    this.binding.manager.HandleVirtualKeyDown(rawKey, false);
  }

  private releaseHandPress(hand: "left" | "right", releaseTargetEl?: HTMLElement): void {
    const press = this.handPressed[hand];
    if (!press) return;
    this.clearHoldTimer(hand);
    delete this.handPressed[hand];
    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      this.handPressed = {};
      this.finish("canceled", "symbol panel open");
      return;
    }
    if (this.isImeSheetExpanded()) {
      this.handPressed = {};
      this.finish("canceled", "ime sheet expanded");
      return;
    }
    this.suppressVgpUpUntil[hand] = performance.now() + 120;

    try {
      this.feedbackView?.release(hand);
    } catch {
      /* visual cleanup */
    }

    if (!this.swipeClaimed) {
      let chosenExtended: HTMLElement | undefined =
        findExtendedPopupElement(releaseTargetEl) ?? press.hoveredExtendedEl;
      if (press.extendedMenuOpened && !chosenExtended) {
        const hover = this.currentHoverCoords(hand);
        const scale = this.geometry.rectToViewportScale || 1;
        if (hover) {
          chosenExtended = resolvePopupElementAt(this.binding, hover.x * scale, hover.y * scale, hand);
        }
      }
      const wasExtended = press.extendedMenuOpened;
      this.finish("canceled", wasExtended ? "trackpad extended long-press" : "single-key press tap");
      this.emitSingleKeyTap(press, chosenExtended);
      if (wasExtended) {
        purgeLongPressSlots(this.binding, [VZ_TOUCH, press.source]);
      }
      return;
    }

    purgeLongPressSlots(this.binding, [VZ_TOUCH, press.source]);

    if (!this.handPressed.left && !this.handPressed.right && this.trace) {
      const otherHand = hand === "left" ? "right" : "left";
      const { spanRatio } = this.getPanelMetrics(false);
      const singlePadFullCoverage =
        this.options.handoffGraceMs === undefined && spanRatio >= 0.99 && !this.touching[otherHand];
      const grace = singlePadFullCoverage ? 0 : (this.options.handoffGraceMs ?? BIMANUAL_HANDOFF_MS);
      if (grace <= 0) {
        this.completeIfValid();
      } else {
        this.clearHandoffTimer();
        this.handoffTimer = setTimeout(() => {
          this.handoffTimer = undefined;
          if (!this.disposed && !this.handPressed.left && !this.handPressed.right) {
            this.completeIfValid();
          }
        }, grace);
      }
    }
  }

  private onVgpButtonDown = (event: Event): void => {
    if (this.disposed) return;
    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      if (this.trace || this.handPressed.left || this.handPressed.right) {
        this.handPressed = {};
        this.finish("canceled", "symbol panel open");
      }
      return;
    }
    if (this.isImeSheetExpanded()) {
      if (this.swipeClaimed && this.handoffTimer !== undefined) {
        this.clearHandoffTimer();
        this.completeIfValid();
      } else if (this.trace || this.handPressed.left || this.handPressed.right) {
        this.handPressed = {};
        this.finish("canceled", "ime sheet expanded");
      }
      return;
    }
    if (this.options.isLayoutActive && !this.options.isLayoutActive()) return;
    const detail = asRecord((event as CustomEvent).detail);
    const source = detail?.source;
    const rawTarget = event.target as HTMLElement | null;
    if (
      (this.handPressed.left || this.handPressed.right) &&
      detail?.is_repeat &&
      rawTarget &&
      typeof rawTarget.closest === "function" &&
      /^[a-z]$/i.test(rawTarget.closest("[data-key]")?.getAttribute("data-key") || "")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const hand = source === VZ_LPAD ? "left" : source === VZ_RPAD ? "right" : undefined;
    if (!hand) return;

    if (findExtendedPopupElement(rawTarget)) {
      return;
    }
    if (isInsideOskImeRowOrChrome(rawTarget)) {
      if (this.swipeClaimed && this.handoffTimer !== undefined) {
        this.clearHandoffTimer();
        this.completeIfValid();
      }
      return;
    }

    const keyEl =
      rawTarget && typeof rawTarget.closest === "function"
        ? (rawTarget.closest("[data-key]") as HTMLElement | null)
        : null;
    const rawKey = keyEl?.getAttribute("data-key") || "";

    // Non-alphabet targets (`IME_LUT_Select_0..4`, `IME_LUT_Up/Down`, Space, Enter, Backspace, etc.):
    // Flush any waiting completed swipe immediately, then let native press selection run untouched!
    if (!/^[a-z]$/i.test(rawKey)) {
      if (this.swipeClaimed && this.handoffTimer !== undefined) {
        this.clearHandoffTimer();
        this.completeIfValid();
      }
      return;
    }

    if (!this.handPressed.left && !this.handPressed.right) {
      const synced = this.options.syncGeometry?.() ?? refreshSwipeGeometryIfMoved(this.binding.root, this.geometry)?.geometry;
      if (synced) this.geometry = synced;
    }
    const lower = rawKey.toLowerCase();
    const keyGeom =
      this.geometry.keys.find(item => item.key === lower) ||
      (this.currentHoverCoords(hand) ? hitKeyAt(this.geometry, this.currentHoverCoords(hand)!.x, this.currentHoverCoords(hand)!.y) : undefined);
    if (!keyGeom) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const existing = this.handPressed[hand];
    if (existing) {
      if (!existing.keyEl && keyEl) {
        existing.keyEl = keyEl;
        this.armExtendedHoldTimer(hand, existing);
      }
      return;
    }
    this.beginHandPress(hand, keyGeom, keyEl ?? undefined, source);
  };

  private onVgpButtonUp = (event: Event): void => {
    if (this.disposed) return;
    const detail = asRecord((event as CustomEvent).detail);
    const source = detail?.source;
    const hand = source === VZ_LPAD ? "left" : source === VZ_RPAD ? "right" : undefined;
    if (!hand) return;

    const press = this.handPressed[hand];
    if (!press) {
      if (performance.now() < this.suppressVgpUpUntil[hand]) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    this.releaseHandPress(hand, (event.target as HTMLElement | null) ?? undefined);
  };

  private onButton(
    buttonOrEvent: PadButtonCallbackArg,
    down: boolean,
    sourceType?: number,
    controllerIndex?: number,
    bRepeat?: boolean,
  ): void {
    const normalized = normalizePadButtonArgs(buttonOrEvent, sourceType, controllerIndex, bRepeat);
    if (this.disposed || !normalized || normalized.bRepeat) return;

    const tHand = this.touchHand(normalized.button);
    if (tHand) {
      this.touching[tHand] = down;
      if (!down) {
        this.clearTouchExpiryTimer(tHand);
        this.lastHoverCoords[tHand] = undefined;
        this.lastSeenPadPos[tHand] = undefined;
        this.lastSeenRawForSubframe[tHand] = undefined;
        if (
          this.swipeClaimed &&
          this.handoffTimer !== undefined &&
          !this.handPressed.left &&
          !this.handPressed.right &&
          !this.touching.left &&
          !this.touching.right &&
          this.options.handoffGraceMs === undefined &&
          this.getPanelMetrics(false).spanRatio >= 0.99
        ) {
          this.clearHandoffTimer();
          this.completeIfValid();
        }
      }
      return;
    }

    const pHand = this.pressHand(normalized.button);
    if (pHand) {
      if (down) {
        if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
          if (this.trace || this.handPressed.left || this.handPressed.right) {
            this.handPressed = {};
            this.finish("canceled", "symbol panel open");
          }
          return;
        }
        if (this.isImeSheetExpanded()) {
          if (this.swipeClaimed && this.handoffTimer !== undefined) {
            this.clearHandoffTimer();
            this.completeIfValid();
          } else if (this.trace || this.handPressed.left || this.handPressed.right) {
            this.handPressed = {};
            this.finish("canceled", "ime sheet expanded");
          }
          return;
        }
        if (this.options.isLayoutActive && !this.options.isLayoutActive()) return;
        if (!this.handPressed[pHand]) {
          const padState = pHand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
          const lastEl = padState?.lastElement;
          if (lastEl && findExtendedPopupElement(lastEl)) {
            return;
          }
          if (isInsideOskImeRowOrChrome(lastEl)) {
            if (this.swipeClaimed && this.handoffTimer !== undefined) {
              this.clearHandoffTimer();
              this.completeIfValid();
            }
            return;
          }
          const lastKeyEl =
            lastEl && typeof lastEl.closest === "function"
              ? (lastEl.closest("[data-key]") as HTMLElement | null)
              : lastEl ?? null;
          const lastRawKey = lastKeyEl?.getAttribute?.("data-key") || "";
          // If Valve's live trackpad hover explicitly targets a non-[a-z] key (number row, Backspace, Space, Row_IME),
          // flush any pending swipe handoff and defer to native/passive non-alpha click dispatch.
          if (lastRawKey && !/^[a-z]$/i.test(lastRawKey)) {
            if (this.swipeClaimed && this.handoffTimer !== undefined) {
              this.clearHandoffTimer();
              this.completeIfValid();
            }
            return;
          }

          if (!this.handPressed.left && !this.handPressed.right) {
            const synced =
              this.options.syncGeometry?.() ??
              refreshSwipeGeometryIfMoved(this.binding.root, this.geometry)?.geometry;
            if (synced) this.geometry = synced;
          }

          let hover = this.currentHoverCoords(pHand);
          if (!hover) {
            const raw = this.lastRawAnalog[pHand];
            const { kbRect, spanRatio } = this.getPanelMetrics(false);
            if (kbRect && (raw.x !== 0 || raw.y !== 0)) {
              const projected = projectTrackpadAnalog(pHand, raw.x, raw.y, kbRect, this.inputScale, spanRatio);
              if (projected) {
                const scale = this.geometry.rectToViewportScale || 1;
                hover = { x: projected.x / scale, y: projected.y / scale };
                this.lastHoverCoords[pHand] = hover;
              }
            }
          }

          const hit =
            (/^[a-z]$/i.test(lastRawKey)
              ? this.geometry.keys.find(item => item.key === lastRawKey.toLowerCase())
              : undefined) ?? (hover ? hitKeyAt(this.geometry, hover.x, hover.y) : undefined);

          if (hit) {
            this.beginHandPress(
              pHand,
              hit,
              /^[a-z]$/i.test(lastRawKey) ? (lastKeyEl ?? undefined) : undefined,
              pHand === "left" ? VZ_LPAD : VZ_RPAD,
            );
          } else if (this.swipeClaimed && this.handoffTimer !== undefined) {
            this.clearHandoffTimer();
            this.completeIfValid();
          }
        }
      } else if (this.handPressed[pHand]) {
        const padState = pHand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
        this.releaseHandPress(pHand, padState?.lastElement);
      }
      return;
    }
  }

  private resolveScreenCoordinates(
    hand: "left" | "right",
    rawX: number,
    rawY: number,
  ): { x: number; y: number } | undefined {
    const position = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
    const { kbRect, spanRatio } = this.getPanelMetrics(false);

    const clampedToPopup =
      Boolean(this.handPressed[hand]?.extendedMenuOpened) || isPadClampedToExtendedPopup(this.binding, hand);

    if (clampedToPopup && this.swipeClaimed && kbRect && (rawX !== 0 || rawY !== 0)) {
      return projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
    }

    if (position?.active && Number.isFinite(position.x) && Number.isFinite(position.y)) {
      const prevRaw = this.lastSeenRawForSubframe[hand];
      const rawChanged =
        Boolean(prevRaw) && (Math.abs(rawX - prevRaw!.x) > 0.0005 || Math.abs(rawY - prevRaw!.y) > 0.0005);
      if (rawChanged) {
        // Real hardware stream where `(rawX, rawY)` updates continuously: stick to ONE consistent projection
        // source for the entire touch stroke so 60Hz delayed `position.x` NEVER snaps coordinates backward!
        this.lastSeenPadPos[hand] = { x: 1, y: 1 };
      }
      this.lastSeenRawForSubframe[hand] = { x: rawX, y: rawY };

      const liveHardwareStream = Boolean(this.lastSeenPadPos[hand]);
      if (liveHardwareStream && !clampedToPopup && kbRect && kbRect.width > 0) {
        const projected = projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
        if (projected) return projected;
      }
      return { x: position.x, y: position.y };
    }

    if (kbRect && (rawX !== 0 || rawY !== 0)) {
      return projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
    }
    return undefined;
  }

  private onAnalog(pad: number, controller: number, rawX: number, rawY: number): void {
    if (this.disposed) return;
    const hand = this.touchHand(pad);
    if (!hand) return;

    this.touching[hand] = true;
    this.armTouchExpiryTimer(hand);
    this.lastRawAnalog[hand] = { x: rawX, y: rawY };
    const press = this.handPressed[hand];
    if (press) {
      press.lastRawX = rawX;
      press.lastRawY = rawY;
    }

    const coords = this.resolveScreenCoordinates(hand, rawX, rawY);
    if (!coords) return;
    this.lastHoverCoords[hand] = coords;

    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      if (this.trace || this.handPressed.left || this.handPressed.right) {
        this.handPressed = {};
        this.finish("canceled", "symbol panel open");
      }
      return;
    }
    if (this.isImeSheetExpanded()) {
      if (this.trace || this.handPressed.left || this.handPressed.right) {
        this.handPressed = {};
        this.finish("canceled", "ime sheet expanded");
      }
      return;
    }

    if (!press || !this.trace) return;

    // Route 2 locked top-bar handling (>=900ms):
    // - Horizontal thumb sliding stays inside Valve's native 10mm-precision RenderExtendedRowTouchpad (`[# | D | d]`).
    // - Pulling thumb vertically (`|ΔrawY| >= 0.42`) OR unmounting popup (`!popupEl` while moving outside start key)
    //   immediately breaks out of the lock box, remounts the full half-keyboard trackpad, and claims swipe!
    if (!this.swipeClaimed && press.extendedMenuOpened) {
      const anchorRawY = press.popupRawY ?? rawY;
      const brokeOutByRawY = Math.abs(rawY - anchorRawY) >= TRACKPAD_POPUP_BREAKOUT_RAW_Y;
      const scale = this.geometry.rectToViewportScale || 1;
      const popupEl = resolvePopupElementAt(this.binding, coords.x * scale, coords.y * scale, hand);

      if (!brokeOutByRawY && popupEl) {
        press.hoveredExtendedEl = popupEl;
        return;
      }

      const { kbRect, spanRatio } = this.getPanelMetrics(false);
      if (brokeOutByRawY && kbRect && (rawX !== 0 || rawY !== 0)) {
        const projected = projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
        if (projected) {
          coords.x = projected.x;
          coords.y = projected.y;
        }
      }
      press.hoveredExtendedEl = undefined;
      if (brokeOutByRawY) {
        press.dragged = true;
        this.claimSwipe();
      }
    }

    const seg = Math.max(0, this.segIds[hand]);
    const point: TracePoint = {
      time: performance.now(),
      x: coords.x,
      y: coords.y,
      seg,
      rawX,
      rawY,
      controller,
      mapped: true,
    };
    const stream = this.trace.points[hand];
    const prev = stream[stream.length - 1];
    if (prev && prev.seg === seg) {
      const dist = Math.hypot(point.x - prev.x, point.y - prev.y);
      if (dist < 0.75 && point.time - prev.time < 12) return;
      this.streamLengths[hand] += dist;
    }
    stream.push(point);

    const hit = hitKeyAt(this.geometry, point.x, point.y);
    if (hit) this.visitedKeys.add(hit.key);

    if (!press.dragged) {
      const disp = Math.hypot(point.x - press.startPt.x, point.y - press.startPt.y);
      const exited =
        (hit !== undefined && hit.key !== press.keyGeom.key) ||
        outsideRectWithMargin(press.keyGeom, point.x, point.y, press.keyGeom.width * 0.1);
      if (exited && disp >= press.keyGeom.width * 0.46) {
        press.dragged = true;
        this.claimSwipe();
        return;
      }
    }

    if (this.swipeClaimed) {
      try {
        this.feedbackView?.point(hand, point);
      } catch {
        /* visual cleanup */
      }
    }
  }

  cancelActive(reason = "symbol panel open"): void {
    this.clearHoldTimer("left");
    this.clearHoldTimer("right");
    this.handPressed = {};
    purgeLongPressSlots(this.binding, [VZ_TOUCH, VZ_LPAD, VZ_RPAD]);
    if (this.trace || this.handoffTimer !== undefined || this.swipeClaimed) {
      this.finish("canceled", reason);
    }
  }

  private completeIfValid(): void {
    const trace = this.trace;
    if (!trace) return;
    if (isCompactSymbolPanelOpen(this.binding.root, this.binding.keyboard?.m_keyboardDiv)) {
      this.handPressed = {};
      this.finish("canceled", "symbol panel open");
      return;
    }
    const maxStream = Math.max(this.streamLengths.left, this.streamLengths.right);
    const bothHandsParticipated = trace.points.left.length > 0 && trace.points.right.length > 0;
    const validBimanualWord =
      this.swipeClaimed &&
      (this.visitedKeys.size >= 2 || maxStream >= this.geometry.medianWidth * 0.85 || bothHandsParticipated);
    if (validBimanualWord) {
      this.finish("completed");
    } else {
      this.finish("canceled", "insufficient glide");
    }
  }

  private finish(status: "completed" | "canceled", reason?: string): void {
    this.clearHandoffTimer();
    this.clearHoldTimer("left");
    this.clearHoldTimer("right");
    const trace = this.trace;
    this.trace = undefined;
    this.swipeClaimed = false;
    const fb = this.feedbackView;
    this.feedbackView = undefined;
    this.trailStarted = false;
    if (!trace) return;
    trace.status = status;
    trace.reason = reason;
    trace.endedAt = performance.now();
    try {
      fb?.finish(status);
    } catch {
      /* visual cleanup */
    }
    if (status === "completed") {
      this.options.onComplete(trace);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTouchExpiryTimer("left");
    this.clearTouchExpiryTimer("right");
    try {
      this.binding.root.removeAttribute?.("data-kb-pad-swipe-active");
      this.binding.keyboard.m_keyboardDiv?.removeAttribute?.("data-kb-pad-swipe-active");
    } catch {
      /* mock DOM without removeAttribute */
    }
    this.unsubSymState();
    this.releaseHook();
    this.finish("canceled", "capture disposed");
    this.handPressed = {};
    this.touching = { left: false, right: false };
    this.lastHoverCoords = {};
    if (typeof this.binding.root.removeEventListener === "function") {
      this.binding.root.removeEventListener("vgp_onbuttondown", this.onVgpButtonDown as EventListener, true);
      this.binding.root.removeEventListener("vgp_onbuttonup", this.onVgpButtonUp as EventListener, true);
    }
    for (const handle of this.handles.splice(0)) unregisterSubscription(handle);
  }
}
