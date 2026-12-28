import {
  asRecord,
  BUTTON_LPAD_CLICK,
  BUTTON_RPAD_CLICK,
  BUTTON_TRIGGER_LEFT,
  BUTTON_TRIGGER_RIGHT,
  DEFAULT_LPAD_TOUCH,
  DEFAULT_RPAD_TOUCH,
  discoverDocuments,
  isCompactSymbolPanelOpen,
  subscribeCompactSymbolPanelState,
  isEditableTextTarget,
  normalizePadButtonArgs,
  purgeLongPressSlots,
  purgeNativeTouchState,
  resolveFocusedEditableElement,
  triggerNativeKeyTap,
  unregisterSubscription,
  watchKeyboards,
  type KeyboardBinding,
  type NativeWatcher,
  type PadButtonCallbackArg,
  type Subscription,
} from "../osk-core/index.ts";
import type { PluginState } from "../types.ts";
import {
  applyClampedDomCursorStep,
  SPACE_CURSOR_HOLD_MS,
  SpacebarCursorScrubber,
} from "./SpacebarCursorScrubber.ts";

const CURSOR_DOC_CSS = `
[data-kb-cursor-scrub="1"] {
  position: relative;
}
[data-kb-cursor-scrub="1"] [data-key]:not([data-key=" "]) {
  opacity: 0.34 !important;
  transition: opacity 110ms ease !important;
}
[data-kb-cursor-scrub="1"] [data-key=" "] {
  position: relative !important;
}
[data-kb-cursor-scrub="1"] [data-key=" "]::after {
  content: "◀   ●   ▶";
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--kb-accent-color, #62d9f5);
  pointer-events: none;
}
`;

function ensureCursorDocStyle(doc: Document): void {
  if (doc.querySelector('style[data-kb-cursor-style="1"]')) return;
  const st = doc.createElement("style");
  st.setAttribute("data-kb-cursor-style", "1");
  st.textContent = CURSOR_DOC_CSS;
  (doc.head || doc.documentElement)?.appendChild(st);
}

interface CursorBindingEntry {
  binding: KeyboardBinding;
  panel: HTMLElement;
  cleanup: () => void;
}

export class SpaceCursorController {
  private state?: PluginState;
  private watcher?: NativeWatcher;
  private attached = new Map<number, CursorBindingEntry>();
  private disposed = false;

  constructor() {}

  setState(state?: PluginState): void {
    if (this.disposed) return;
    this.state = state;
    const enabled = Boolean(state && (state.cursor?.spaceCursorEnabled ?? true));
    if (!enabled) {
      this.teardown();
      return;
    }
    if (!this.watcher) {
      this.startWatcher();
    }
  }

  private get enabled(): boolean {
    return this.state?.cursor?.spaceCursorEnabled ?? true;
  }

  private startWatcher(): void {
    if (this.watcher || this.disposed) return;
    this.watcher = watchKeyboards(
      (b) => this.attachBinding(b),
      (b) => this.detachBinding(b.id),
      () => {},
    );
  }

  private teardown(): void {
    this.watcher?.stop();
    this.watcher = undefined;
    for (const entry of this.attached.values()) {
      entry.cleanup();
    }
    this.attached.clear();
  }

  private dispatchArrowSteps(binding: KeyboardBinding, panel: HTMLElement, steps: number): void {
    if (steps === 0) return;
    const clampedSteps = steps > 0 ? Math.min(16, steps) : Math.max(-16, steps);
    const shiftState = Number(asRecord(asRecord(binding.keyboard.state)?.toggleStates)?.Shift ?? 0);
    const shifted = shiftState > 0;

    const editable = resolveFocusedEditableElement(binding, panel);
    if (editable && applyClampedDomCursorStep(editable, clampedSteps, shifted) === "handled") {
      return;
    }

    const key = clampedSteps > 0 ? "ArrowRight" : "ArrowLeft";
    const count = Math.abs(clampedSteps);
    const mgr = asRecord(binding.manager);
    const customOnText =
      mgr?.m_fnVROnTextEnteredOverride ?? asRecord(mgr?.m_ActiveElementProps)?.onTextEntered;
    if (typeof customOnText === "function") {
      for (let i = 0; i < count; i++) {
        try {
          customOnText(key);
        } catch {
          /* isolate */
        }
      }
      return;
    }

    for (let i = 0; i < count; i++) {
      try {
        binding.manager.HandleVirtualKeyDown(key, shifted);
      } catch {
        /* isolate */
      }
    }
  }

  private attachBinding(binding: KeyboardBinding): void {
    this.detachBinding(binding.id);
    const panel =
      binding.keyboard.m_keyboardDiv && binding.keyboard.m_keyboardDiv !== binding.root
        ? binding.keyboard.m_keyboardDiv
        : binding.root;
    const doc = binding.root.ownerDocument;
    if (!doc) return;
    ensureCursorDocStyle(doc);

    const touchSpace = new SpacebarCursorScrubber();
    const padSpace = new SpacebarCursorScrubber();

    let touchSpaceId: number | undefined;
    let touchSpaceTimer: ReturnType<typeof setTimeout> | undefined;

    let padSpaceHand: "left" | "right" | undefined;
    let padSpaceEl: HTMLElement | undefined;
    let padSpaceTimer: ReturnType<typeof setTimeout> | undefined;

    const lastPadAnalog: { left: { x: number; y: number }; right: { x: number; y: number } } = {
      left: { x: 0, y: 0 },
      right: { x: 0, y: 0 },
    };

    let scrubShieldReleaseTimer: ReturnType<typeof setTimeout> | undefined;
    const activeShieldSpans = new Set<HTMLElement>();

    const onBoundaryKeyDownCapture = (ev: KeyboardEvent) => {
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      const target = ev.target;
      if (!isEditableTextTarget(target)) return;
      const rec = asRecord(target);
      if (rec && typeof rec.selectionStart === "number") {
        const len = typeof rec.value === "string" ? rec.value.length : 0;
        const s = rec.selectionStart;
        const e = typeof rec.selectionEnd === "number" ? rec.selectionEnd : s;
        if ((ev.key === "ArrowLeft" && s <= 0 && e <= 0) || (ev.key === "ArrowRight" && s >= len && e >= len)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      }
    };

    const releaseScrubFocusShield = () => {
      if (scrubShieldReleaseTimer !== undefined) {
        clearTimeout(scrubShieldReleaseTimer);
        scrubShieldReleaseTimer = undefined;
      }
      for (const sp of Array.from(activeShieldSpans)) {
        sp.ownerDocument?.removeEventListener("keydown", onBoundaryKeyDownCapture, true);
        sp.remove();
      }
      activeShieldSpans.clear();
    };

    const engageScrubFocusShield = () => {
      if (scrubShieldReleaseTimer !== undefined) {
        clearTimeout(scrubShieldReleaseTimer);
        scrubShieldReleaseTimer = undefined;
      }
      const docs = new Set<Document>([doc, ...discoverDocuments()]);
      const ownerDoc = asRecord(asRecord(binding.manager)?.m_ownerWindow)?.document as Document | undefined;
      if (ownerDoc?.nodeType === 9) docs.add(ownerDoc);
      for (const d of docs) {
        if (d.querySelector('[data-kb-injected="scrub-guard"]')) continue;
        const guard = d.createElement("span");
        guard.className = "gpfocus virtualkeyboard_kb_scrub_guard";
        guard.setAttribute("data-kb-injected", "scrub-guard");
        guard.setAttribute("aria-hidden", "true");
        guard.style.display = "none";
        const host = d === doc ? panel : (d.body || d.documentElement);
        host?.appendChild(guard);
        d.addEventListener("keydown", onBoundaryKeyDownCapture, true);
        activeShieldSpans.add(guard);
      }
    };

    const setScrubVisual = (on: boolean) => {
      if (on) {
        panel.setAttribute("data-kb-cursor-scrub", "1");
        engageScrubFocusShield();
      } else {
        panel.removeAttribute("data-kb-cursor-scrub");
        if (scrubShieldReleaseTimer !== undefined) clearTimeout(scrubShieldReleaseTimer);
        scrubShieldReleaseTimer = setTimeout(releaseScrubFocusShield, 220);
      }
    };

    const hasImeCandidates = (): boolean =>
      Boolean(panel.querySelector('[data-key^="IME_LUT_Select_"]'));

    const clearTimer = (t: ReturnType<typeof setTimeout> | undefined) => {
      if (t !== undefined) clearTimeout(t);
    };

    const abortActiveSpaceScrub = () => {
      const hadTouch = touchSpaceId !== undefined || touchSpace.isActive();
      const hadPad = padSpaceHand !== undefined || padSpace.isActive();
      clearTimer(touchSpaceTimer);
      touchSpaceTimer = undefined;
      touchSpaceId = undefined;
      if (hadTouch) touchSpace.end();

      clearTimer(padSpaceTimer);
      padSpaceTimer = undefined;
      padSpaceHand = undefined;
      padSpaceEl = undefined;
      if (hadPad) padSpace.end();

      if (hadTouch || hadPad || panel.hasAttribute("data-kb-cursor-scrub")) {
        panel.removeAttribute("data-kb-cursor-scrub");
        releaseScrubFocusShield();
      }
    };

    const unsubSymState = subscribeCompactSymbolPanelState((kbRoot, symPanel, isOpen) => {
      if (isOpen && (kbRoot === binding.root || symPanel === panel || symPanel === binding.root)) {
        abortActiveSpaceScrub();
      }
    });

    const onTouchStart = (ev: TouchEvent) => {
      if (this.disposed || !this.enabled || ev.changedTouches.length !== 1 || isCompactSymbolPanelOpen(binding.root, panel)) return;
      const touch = ev.changedTouches[0];
      const target = touch.target as HTMLElement | null;
      if (!target || !panel.contains(target)) return;
      const keyEl = target.closest<HTMLElement>("[data-key]");
      if (!keyEl || keyEl.getAttribute("data-key") !== " ") return;
      if (touchSpaceId === undefined) {
        touchSpaceId = touch.identifier;
        touchSpace.begin(touch.clientX, touch.clientY, performance.now(), hasImeCandidates());
        clearTimer(touchSpaceTimer);
        touchSpaceTimer = setTimeout(() => {
          if (touchSpace.latchByTimer(performance.now())) {
            purgeNativeTouchState(binding);
            purgeLongPressSlots(binding);
            setScrubVisual(true);
          }
        }, SPACE_CURSOR_HOLD_MS);
      }
    };

    const onTouchMove = (ev: TouchEvent) => {
      if (touchSpaceId === undefined) return;
      if (isCompactSymbolPanelOpen(binding.root, panel)) {
        abortActiveSpaceScrub();
        return;
      }
      for (let i = 0; i < ev.changedTouches.length; i++) {
        const t = ev.changedTouches[i];
        if (t.identifier !== touchSpaceId) continue;
        const res = touchSpace.move(t.clientX, t.clientY, performance.now());
        if (res.newlyLatched) {
          clearTimer(touchSpaceTimer);
          touchSpaceTimer = undefined;
          purgeNativeTouchState(binding);
          purgeLongPressSlots(binding);
          setScrubVisual(true);
        }
        if (touchSpace.isLatched()) {
          if (res.steps !== 0) this.dispatchArrowSteps(binding, panel, res.steps);
          ev.stopImmediatePropagation();
          ev.preventDefault();
        }
        break;
      }
    };

    const onTouchEndOrCancel = (ev: TouchEvent) => {
      if (touchSpaceId === undefined) return;
      for (let i = 0; i < ev.changedTouches.length; i++) {
        const t = ev.changedTouches[i];
        if (t.identifier === touchSpaceId) {
          clearTimer(touchSpaceTimer);
          touchSpaceTimer = undefined;
          touchSpaceId = undefined;
          const wasLatched = touchSpace.isLatched();
          touchSpace.end();
          setScrubVisual(false);
          if (wasLatched) {
            purgeNativeTouchState(binding);
            ev.stopImmediatePropagation();
            ev.preventDefault();
          }
        }
      }
    };

    doc.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    doc.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    doc.addEventListener("touchend", onTouchEndOrCancel, { capture: true, passive: false });
    doc.addEventListener("touchcancel", onTouchEndOrCancel, { capture: true, passive: false });

    const onPanelVgpDownCapture = (ev: Event) => {
      if (this.disposed || !this.enabled || padSpaceHand !== undefined || hasImeCandidates() || isCompactSymbolPanelOpen(binding.root, panel)) return;
      const target = ev.target as HTMLElement | null;
      if (!target || !panel.contains(target)) return;
      const keyEl = target.closest<HTMLElement>("[data-key]");
      if (!keyEl || keyEl.getAttribute("data-key") !== " ") return;
      const detail = asRecord((ev as CustomEvent).detail);
      const src = Number(detail?.source);
      const hand: "left" | "right" = src === 5 ? "left" : "right";

      ev.stopImmediatePropagation();
      ev.preventDefault();
      padSpaceHand = hand;
      padSpaceEl = keyEl;
      const raw = lastPadAnalog[hand];
      const panelWidth = Math.max(320, panel.getBoundingClientRect().width || 640);
      padSpace.begin(raw.x * panelWidth * 0.5, raw.y * 120, performance.now(), false);
      clearTimer(padSpaceTimer);
      padSpaceTimer = setTimeout(() => {
        if (padSpace.latchByTimer(performance.now())) {
          setScrubVisual(true);
        }
      }, SPACE_CURSOR_HOLD_MS);
    };

    const onPanelVgpUpCapture = (ev: Event) => {
      if (padSpaceHand !== undefined) {
        const target = ev.target as HTMLElement | null;
        if (target && panel.contains(target)) {
          ev.stopImmediatePropagation();
          ev.preventDefault();
        }
      }
    };

    panel.addEventListener("vgp_onbuttondown", onPanelVgpDownCapture, true);
    panel.addEventListener("vgp_onbuttonup", onPanelVgpUpCapture, true);

    const subs: Subscription[] = [];
    const tp = binding.keyboard.m_trackpadInput;
    if (tp) {
      if (typeof tp.RegisterForAnalog === "function") {
        subs.push(
          tp.RegisterForAnalog((pad: number, _ctrl: number, rx: number, ry: number) => {
            const hand: "left" | "right" | undefined =
              pad === DEFAULT_LPAD_TOUCH ? "left" : pad === DEFAULT_RPAD_TOUCH ? "right" : undefined;
            if (!hand) return;
            lastPadAnalog[hand] = { x: rx, y: ry };
            if (padSpaceHand === hand && padSpace.isActive()) {
              if (isCompactSymbolPanelOpen(binding.root, panel)) {
                abortActiveSpaceScrub();
                return;
              }
              const panelWidth = Math.max(320, panel.getBoundingClientRect().width || 640);
              const res = padSpace.move(rx * panelWidth * 0.5, ry * 120, performance.now());
              if (res.newlyLatched) {
                clearTimer(padSpaceTimer);
                padSpaceTimer = undefined;
                setScrubVisual(true);
              }
              if (padSpace.isLatched() && res.steps !== 0) {
                this.dispatchArrowSteps(binding, panel, res.steps);
              }
            }
          }),
        );
      }

      if (typeof tp.RegisterForGamepadButtonUp === "function") {
        subs.push(
          tp.RegisterForGamepadButtonUp((btnOrEv: PadButtonCallbackArg | undefined, s?: number, c?: number) => {
            const norm = normalizePadButtonArgs(btnOrEv, s, c, false);
            if (!norm) return;
            const btn = norm.button;
            const releasedLeft = btn === BUTTON_LPAD_CLICK || btn === BUTTON_TRIGGER_LEFT;
            const releasedRight = btn === BUTTON_RPAD_CLICK || btn === BUTTON_TRIGGER_RIGHT;
            if ((padSpaceHand === "left" && releasedLeft) || (padSpaceHand === "right" && releasedRight)) {
              clearTimer(padSpaceTimer);
              padSpaceTimer = undefined;
              const keyEl = padSpaceEl;
              padSpaceHand = undefined;
              padSpaceEl = undefined;
              const { shouldTypeNativeSpace } = padSpace.end();
              setScrubVisual(false);
              if (shouldTypeNativeSpace && keyEl) {
                triggerNativeKeyTap(binding, keyEl, " ");
              }
            }
          }),
        );
      }
    }

    const cleanup = () => {
      unsubSymState();
      clearTimer(touchSpaceTimer);
      clearTimer(padSpaceTimer);
      panel.removeAttribute("data-kb-cursor-scrub");
      releaseScrubFocusShield();
      doc.removeEventListener("touchstart", onTouchStart, true);
      doc.removeEventListener("touchmove", onTouchMove, true);
      doc.removeEventListener("touchend", onTouchEndOrCancel, true);
      doc.removeEventListener("touchcancel", onTouchEndOrCancel, true);
      panel.removeEventListener("vgp_onbuttondown", onPanelVgpDownCapture, true);
      panel.removeEventListener("vgp_onbuttonup", onPanelVgpUpCapture, true);
      for (const s of subs) unregisterSubscription(s);
    };

    this.attached.set(binding.id, { binding, panel, cleanup });
  }

  private detachBinding(id: number): void {
    const entry = this.attached.get(id);
    if (!entry) return;
    entry.cleanup();
    this.attached.delete(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardown();
  }
}
