import { Effect } from "effect";
import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import { isVoiceEffectivelyActive } from "../oskState.ts";
import {
  asRecord,
  isSensitiveInputContext,
  normalizePadButtonArgs,
  purgeLongPressSlots,
  purgeNativeTouchState,
  triggerNativeKeyTap,
  unregisterSubscription,
  watchKeyboards,
  type KeyboardBinding,
  type NativeWatcher,
  type PadButtonCallbackArg,
  type Subscription,
} from "../osk-core/index.ts";
import type {
  PluginState,
  VoiceHoldKeyId,
  VoicePhysicalShortcutId,
  VoiceStateEvent,
} from "../types.ts";
import {
  detectVoiceInputContext,
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_LPAD_CLICK,
  PAD_BTN_RPAD_CLICK,
  PAD_BTN_RSTICK_CLICK,
  PAD_BTN_TRIGGER_LEFT,
  PAD_BTN_TRIGGER_RIGHT,
  PhysicalVoiceChordTracker,
  resolveVoiceHoldKeyElement,
  VOICE_KEY_HOLD_MS,
} from "./context-detector.ts";
import { VoiceBorderWaveformRenderer } from "./voice-waveform.ts";

const VOICE_DOC_CSS = `
[data-kb-voice-active="1"] {
  position: relative;
}
.kb-osk-voice-border {
  position: absolute;
  inset: -8px;
  width: calc(100% + 16px);
  height: calc(100% + 16px);
  pointer-events: none;
  z-index: 19;
  opacity: 0;
  transition: opacity 150ms ease;
}
[data-kb-voice-active="1"] .kb-osk-voice-border {
  opacity: 1;
}
.kb-osk-voice-gap-fallback {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0;
  transition: opacity 150ms ease;
}
[data-kb-voice-active="1"] .kb-osk-voice-gap-fallback {
  opacity: 1;
}
[data-kb-voice-active="1"]:not([data-kb-styled="1"]) > .Panel {
  position: relative;
  z-index: 1;
  background: transparent !important;
}
.kb-osk-voice-pill {
  position: absolute;
  top: 6px;
  right: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #e9f9ff;
  background: rgba(12, 18, 28, 0.88);
  border: 1px solid rgba(98, 217, 245, 0.26);
  box-shadow: 0 3px 12px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  z-index: 22;
  opacity: 0;
  transform: translateY(-3px);
  transition: opacity 140ms ease, transform 140ms ease;
}
.kb-osk-voice-pill[data-kb-open="1"] {
  opacity: 0.74;
  transform: translateY(0);
}
.kb-osk-voice-pill[data-kb-tone="err"] {
  color: #ffd8d6;
  border-color: rgba(255, 110, 105, 0.72);
}
[data-kb-voice-key="1"] {
  position: relative !important;
}
[data-kb-voice-key="1"]::after {
  content: "";
  position: absolute;
  top: 5px;
  right: 6px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--kb-voice-dot-color, var(--kb-voice-wave-color, #62d9f5));
  opacity: 0.72;
  box-shadow: 0 0 6px var(--kb-voice-dot-color, var(--kb-voice-wave-color, #62d9f5));
  pointer-events: none;
}
[data-kb-voice-active="1"] [data-kb-voice-key="1"]::after {
  opacity: 1;
  transform: scale(1.35);
}
`;

function ensureVoiceDocStyle(doc: Document): void {
  if (doc.querySelector('style[data-kb-voice-style="1"]')) return;
  const st = doc.createElement("style");
  st.setAttribute("data-kb-voice-style", "1");
  st.textContent = VOICE_DOC_CSS;
  (doc.head || doc.documentElement)?.appendChild(st);
}

interface VoiceBindingEntry {
  binding: KeyboardBinding;
  panel: HTMLElement;
  resetHolds: (cancelActivePtt: boolean) => void;
  cleanup: () => void;
}

export class VoiceController {
  private readonly app: KeyboardBuddyApp;
  private state?: PluginState;
  private watcher?: NativeWatcher;
  private attached = new Map<number, VoiceBindingEntry>();
  private readonly waveform = new VoiceBorderWaveformRenderer(() => this.handleWaveformAutoReset());
  private unsubVoiceEvents?: () => void;
  private activeVoiceBinding?: KeyboardBinding;
  private pttHeld = false;
  private inFlightTranscribing = false;
  private pttGen = 0;
  private disposed = false;

  constructor(app: KeyboardBuddyApp) {
    this.app = app;
    this.unsubVoiceEvents = this.app.subscribeVoiceState((evt) => this.handleVoiceEvent(evt));
  }

  private get hasActiveVoiceWork(): boolean {
    return this.pttHeld || this.inFlightTranscribing;
  }

  private handleWaveformAutoReset(): void {
    const shouldCancel = this.hasActiveVoiceWork;
    this.pttHeld = false;
    this.inFlightTranscribing = false;
    for (const entry of this.attached.values()) {
      entry.resetHolds(false);
    }
    if (shouldCancel) {
      this.pttGen += 1;
      void this.app
        .runRpc((rpc) => (rpc.voiceCancel ? rpc.voiceCancel() : Effect.succeed({ ok: false })))
        .catch(() => {});
    }
  }

  setState(state?: PluginState): void {
    if (this.disposed) return;
    this.state = state;
    this.waveform.setOpacityPct(state?.voice?.waveformOpacityPct);
    this.waveform.setScalePct(state?.voice?.waveformScalePct);
    this.waveform.setColorHex(state?.voice?.waveformColor);
    if (!isVoiceEffectivelyActive(state)) {
      if (this.hasActiveVoiceWork) this.cancelVoicePtt();
      this.teardown();
      return;
    }
    if (!this.watcher) {
      this.startWatcher();
    }
    if (state?.voice && !state.voice.waveformEnabled) {
      this.waveform.reset();
    }
    for (const entry of this.attached.values()) {
      this.stampVoiceHoldKey(entry.panel);
    }
  }

  private startWatcher(): void {
    if (this.watcher || this.disposed) return;
    this.watcher = watchKeyboards(
      (b) => this.attachBinding(b),
      (b) => this.detachBinding(b.id),
      (b) => this.refreshBindingStamps(b),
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

  private get voiceEnabled(): boolean {
    return this.state ? isVoiceEffectivelyActive(this.state) : false;
  }

  private get waveformEnabled(): boolean {
    return this.voiceEnabled && (this.state?.voice?.waveformEnabled ?? true);
  }

  private get holdKeyPref(): VoiceHoldKeyId {
    return this.state?.voice?.holdKey ?? "SwitchKeys_Layout";
  }

  private get physicalShortcutPref(): VoicePhysicalShortcutId {
    return this.state?.voice?.physicalShortcut ?? "both";
  }

  private handleVoiceEvent(evt: VoiceStateEvent): void {
    if (this.disposed || evt.stageOnly) return;
    if (!evt.telemetryOnly) {
      if (evt.phase === "transcribing") {
        this.inFlightTranscribing = true;
      } else if (evt.phase === "idle" || evt.phase === "committed" || evt.phase === "error") {
        this.inFlightTranscribing = false;
      }
    }
    if (evt.telemetryOnly) return;
    this.waveform.onVoiceEvent(evt, this.waveformEnabled);
    if (evt.phase === "committed" && evt.text && !evt.committedViaIbus) {
      const targetBinding = this.activeVoiceBinding ?? Array.from(this.attached.values())[0]?.binding;
      const targetEntry = targetBinding ? this.attached.get(targetBinding.id) : undefined;
      if (!targetEntry || !this.isBindingEffectivelyVisible(targetEntry.binding, targetEntry.panel)) {
        return;
      }
      try {
        targetBinding?.manager?.HandleVirtualKeyDown?.(evt.text, false);
      } catch {
        /* resilient across SteamUI builds */
      }
    }
  }

  private startVoicePtt(binding: KeyboardBinding, source: string): void {
    if (!this.voiceEnabled || this.pttHeld) return;
    if (isSensitiveInputContext(binding)) return;
    const panel = this.attached.get(binding.id)?.panel;
    const inputContext = detectVoiceInputContext(binding, panel);
    const gen = ++this.pttGen;
    this.pttHeld = true;
    this.inFlightTranscribing = false;
    this.activeVoiceBinding = binding;
    if (this.waveformEnabled) {
      this.waveform.onVoiceEvent({ phase: "listening", sessionId: 0, level: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0] }, true);
    }
    void this.app
      .runRpc((rpc) =>
        rpc.voiceStart
          ? rpc.voiceStart(source, false, inputContext)
          : Effect.succeed({ ok: false, error: "voiceStart unavailable" }),
      )
      .then((res) => {
        if (this.disposed || gen !== this.pttGen) return;
        if (!res || !res.ok) {
          this.pttHeld = false;
          this.inFlightTranscribing = false;
          this.waveform.onVoiceEvent(
            { phase: "error", sessionId: 0, error: res?.error || "Voice unavailable" },
            this.waveformEnabled,
          );
          return;
        }
        if (!this.pttHeld) {
          if (panel && !this.isBindingEffectivelyVisible(binding, panel)) {
            this.cancelVoicePtt();
          } else {
            this.issueVoiceStopRpc(gen);
          }
        }
      })
      .catch(() => {
        if (this.disposed || gen !== this.pttGen) return;
        this.pttHeld = false;
        this.inFlightTranscribing = false;
        this.waveform.reset();
      });
  }

  private issueVoiceStopRpc(genAtStop: number): void {
    this.inFlightTranscribing = true;
    void this.app
      .runRpc((rpc) => (rpc.voiceStop ? rpc.voiceStop() : Effect.succeed({ ok: false })))
      .then((res) => {
        if (this.disposed || this.pttHeld || this.pttGen !== genAtStop) return;
        const rec = asRecord(res);
        if (!rec || !rec.ok || rec.stopping === false) {
          this.inFlightTranscribing = false;
          if (this.waveform.getPhase() === "listening") {
            this.waveform.reset();
          }
        }
      })
      .catch(() => {
        if (!this.disposed && !this.pttHeld && this.pttGen === genAtStop) {
          this.inFlightTranscribing = false;
          this.waveform.reset();
        }
      });
  }

  private stopVoicePtt(): void {
    const wasHeld = this.pttHeld;
    this.pttHeld = false;
    if (!wasHeld && this.waveform.getPhase() !== "listening") return;
    const activeEntry = this.activeVoiceBinding ? this.attached.get(this.activeVoiceBinding.id) : undefined;
    if (activeEntry && !this.isBindingEffectivelyVisible(activeEntry.binding, activeEntry.panel)) {
      this.cancelVoicePtt();
      return;
    }
    this.issueVoiceStopRpc(this.pttGen);
  }

  private cancelVoicePtt(): void {
    this.pttGen += 1;
    this.pttHeld = false;
    this.inFlightTranscribing = false;
    this.waveform.reset();
    void this.app.runRpc((rpc) => (rpc.voiceCancel ? rpc.voiceCancel() : Effect.succeed({ ok: false }))).catch(() => {});
  }

  private stampVoiceHoldKey(panel: HTMLElement): void {
    for (const old of Array.from(panel.querySelectorAll<HTMLElement>('[data-kb-voice-key="1"]'))) {
      old.removeAttribute("data-kb-voice-key");
    }
    const customWaveColor = this.waveform.getColorHex();
    if (panel.style?.setProperty && panel.style?.removeProperty) {
      if (customWaveColor !== "theme") panel.style.setProperty("--kb-voice-dot-color", customWaveColor);
      else panel.style.removeProperty("--kb-voice-dot-color");
    }
    if (!this.voiceEnabled) return;
    const target = resolveVoiceHoldKeyElement(panel, this.holdKeyPref);
    if (target) {
      target.setAttribute("data-kb-voice-key", "1");
    }
  }

  private refreshBindingStamps(binding: KeyboardBinding): void {
    const entry = this.attached.get(binding.id);
    if (!entry) return;
    this.stampVoiceHoldKey(entry.panel);
  }

  private isElementCssHidden(el: HTMLElement | undefined): boolean {
    if (!el) return false;
    if (el.hidden || el.getAttribute?.("hidden") !== null) return true;
    const inlineDisplay = el.style?.display?.trim().toLowerCase();
    const inlineVis = el.style?.visibility?.trim().toLowerCase();
    const inlineOpacity = el.style?.opacity?.trim();
    if (inlineDisplay === "none" || inlineVis === "hidden" || inlineVis === "collapse" || inlineOpacity === "0") {
      return true;
    }
    try {
      const cs = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
      if (cs) {
        const compDisplay = cs.display?.trim().toLowerCase();
        const compVis = cs.visibility?.trim().toLowerCase();
        const compOpacity = cs.opacity?.trim();
        if (compDisplay === "none" || compVis === "hidden" || compVis === "collapse" || compOpacity === "0") {
          return true;
        }
      }
    } catch {
      /* synthetic test DOMs may omit defaultView.getComputedStyle */
    }
    return false;
  }

  private isBindingVisible(panel: HTMLElement): boolean {
    if (!panel.isConnected) return false;
    if (panel.ownerDocument?.visibilityState === "hidden") return false;
    if (this.isElementCssHidden(panel)) return false;
    const r = panel.getBoundingClientRect();
    return r.width > 40 && r.height > 40;
  }

  private isBindingEffectivelyVisible(binding: KeyboardBinding, panel: HTMLElement): boolean {
    const vkm = asRecord(binding.manager);
    const vkmShowingObj = asRecord(vkm?.m_bIsVirtualKeyboardShowing);
    const vkmExplicitlyHidden =
      typeof vkm?.m_bIsVirtualKeyboardShowing === "boolean"
        ? !vkm.m_bIsVirtualKeyboardShowing
        : typeof vkmShowingObj?.Value === "boolean"
          ? !vkmShowingObj.Value
          : false;
    if (binding.root !== panel && this.isElementCssHidden(binding.root)) return false;
    return !vkmExplicitlyHidden && this.isBindingVisible(panel);
  }

  private hasAnyVisibleAttachedPanel(): boolean {
    for (const entry of this.attached.values()) {
      if (this.isBindingEffectivelyVisible(entry.binding, entry.panel)) return true;
    }
    return false;
  }

  private attachBinding(binding: KeyboardBinding): void {
    this.detachBinding(binding.id);
    const panel =
      binding.keyboard.m_keyboardDiv && binding.keyboard.m_keyboardDiv !== binding.root
        ? binding.keyboard.m_keyboardDiv
        : binding.root;
    const doc = binding.root.ownerDocument;
    if (!doc) return;
    ensureVoiceDocStyle(doc);

    this.waveform.attachPanel(panel);
    this.stampVoiceHoldKey(panel);

    const chordTracker = new PhysicalVoiceChordTracker();
    let touchVoiceId: number | undefined;
    let touchVoiceLatched = false;
    let touchVoiceTimer: ReturnType<typeof setTimeout> | undefined;

    let padVoiceHand: "left" | "right" | "ok" | undefined;
    let padVoiceEl: HTMLElement | undefined;
    let padVoiceLatched = false;
    let padVoiceTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimer = (t: ReturnType<typeof setTimeout> | undefined) => {
      if (t !== undefined) clearTimeout(t);
    };

    const releasePadVoiceHold = (isCancel: boolean) => {
      if (padVoiceHand === undefined) return;
      clearTimer(padVoiceTimer);
      padVoiceTimer = undefined;
      const keyEl = padVoiceEl;
      const wasLatched = padVoiceLatched;
      padVoiceHand = undefined;
      padVoiceEl = undefined;
      padVoiceLatched = false;
      if (wasLatched) {
        if (isCancel) this.cancelVoicePtt();
        else this.stopVoicePtt();
      } else if (!isCancel && keyEl && this.isBindingVisible(panel)) {
        const dk = keyEl.getAttribute("data-key") || "SwitchKeys_Layout";
        triggerNativeKeyTap(binding, keyEl, dk);
      }
    };

    const resetHolds = (cancelActivePtt: boolean) => {
      clearTimer(touchVoiceTimer);
      touchVoiceTimer = undefined;
      const hadTouchLatch = touchVoiceLatched;
      touchVoiceId = undefined;
      touchVoiceLatched = false;

      clearTimer(padVoiceTimer);
      padVoiceTimer = undefined;
      const hadPadLatch = padVoiceLatched;
      padVoiceHand = undefined;
      padVoiceEl = undefined;
      padVoiceLatched = false;

      const hadChord = chordTracker.forceReleaseIfActive() === "stop";
      const ownsActiveVoice = this.activeVoiceBinding?.id === binding.id && this.hasActiveVoiceWork;
      if (cancelActivePtt && (hadTouchLatch || hadPadLatch || hadChord || ownsActiveVoice)) {
        this.cancelVoicePtt();
      }
    };

    const onTouchStart = (ev: TouchEvent) => {
      if (this.disposed || !this.voiceEnabled || ev.changedTouches.length !== 1 || touchVoiceId !== undefined) return;
      const touch = ev.changedTouches[0];
      const target = touch.target as HTMLElement | null;
      if (!target || !panel.contains(target)) return;
      const keyEl = target.closest<HTMLElement>("[data-key]");
      if (!keyEl) return;
      const voiceEl = resolveVoiceHoldKeyElement(panel, this.holdKeyPref);
      if (voiceEl && keyEl === voiceEl) {
        touchVoiceId = touch.identifier;
        touchVoiceLatched = false;
        clearTimer(touchVoiceTimer);
        touchVoiceTimer = setTimeout(() => {
          if (touchVoiceId === touch.identifier) {
            touchVoiceLatched = true;
            purgeNativeTouchState(binding);
            purgeLongPressSlots(binding);
            this.startVoicePtt(binding, "osk_touch");
          }
        }, VOICE_KEY_HOLD_MS);
      }
    };

    const onTouchEndOrCancel = (ev: TouchEvent, isCancel: boolean) => {
      if (touchVoiceId === undefined) return;
      for (let i = 0; i < ev.changedTouches.length; i++) {
        const t = ev.changedTouches[i];
        if (t.identifier === touchVoiceId) {
          clearTimer(touchVoiceTimer);
          touchVoiceTimer = undefined;
          touchVoiceId = undefined;
          if (touchVoiceLatched) {
            touchVoiceLatched = false;
            if (isCancel) this.cancelVoicePtt();
            else this.stopVoicePtt();
            purgeNativeTouchState(binding);
            ev.stopImmediatePropagation();
            ev.preventDefault();
          }
        }
      }
    };

    const onTouchEnd = (ev: TouchEvent) => onTouchEndOrCancel(ev, false);
    const onTouchCancel = (ev: TouchEvent) => onTouchEndOrCancel(ev, true);

    doc.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    doc.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
    doc.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: false });

    const onPanelVgpDownCapture = (ev: Event) => {
      if (this.disposed || !this.voiceEnabled || padVoiceHand !== undefined) return;
      const detail = asRecord((ev as CustomEvent).detail);
      const btn = Number(detail?.button);
      // Only intercept OK / A / trackpad-OK activation (GamepadButton.OK === 1); let D-pad, B, X, Y pass cleanly!
      if (!Number.isFinite(btn) || btn !== 1) return;

      const target = ev.target as HTMLElement | null;
      if (!target || !panel.contains(target)) return;
      const keyEl = target.closest<HTMLElement>("[data-key]");
      if (!keyEl) return;
      const voiceEl = resolveVoiceHoldKeyElement(panel, this.holdKeyPref);
      if (!voiceEl || keyEl !== voiceEl) return;

      const src = Number(detail?.source);
      const hand: "left" | "right" | "ok" = src === 5 ? "left" : src === 6 ? "right" : "ok";

      ev.stopImmediatePropagation();
      ev.preventDefault();
      padVoiceHand = hand;
      padVoiceEl = keyEl;
      padVoiceLatched = false;
      clearTimer(padVoiceTimer);
      padVoiceTimer = setTimeout(() => {
        if (padVoiceHand === hand) {
          padVoiceLatched = true;
          this.startVoicePtt(binding, "osk_pad_key");
        }
      }, VOICE_KEY_HOLD_MS);
    };

    panel.addEventListener("vgp_onbuttondown", onPanelVgpDownCapture, true);

    const onDocVgpCapture = (ev: Event) => {
      const detail = asRecord((ev as CustomEvent).detail);
      const b = Number(detail?.button);
      if (ev.type === "vgp_onbuttonup" && padVoiceHand !== undefined && (!Number.isFinite(b) || b === 1)) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        releasePadVoiceHold(false);
        return;
      }
      if (!this.voiceEnabled || !this.isBindingVisible(panel)) return;
      const mode = this.physicalShortcutPref;
      if (
        (b === PAD_BTN_RSTICK_CLICK && (mode === "both" || mode === "r3")) ||
        ((b === PAD_BTN_BUMPER_LEFT || b === PAD_BTN_BUMPER_RIGHT) && chordTracker.isActive())
      ) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    doc.addEventListener("vgp_onbuttondown", onDocVgpCapture, true);
    doc.addEventListener("vgp_onbuttonup", onDocVgpCapture, true);

    const subs: Subscription[] = [];
    const tp = binding.keyboard.m_trackpadInput;
    if (tp) {
      const onPadBtn = (
        btnOrEv: PadButtonCallbackArg | undefined,
        isDown: boolean,
        sourceType?: number,
        controllerIndex?: number,
        bRepeat?: boolean,
      ) => {
        const norm = normalizePadButtonArgs(btnOrEv, sourceType, controllerIndex, bRepeat);
        if (!norm || (isDown && norm.bRepeat)) return;
        const btn = norm.button;

        if (!isDown && padVoiceHand !== undefined) {
          const releasedLeft = btn === PAD_BTN_LPAD_CLICK || btn === PAD_BTN_TRIGGER_LEFT;
          const releasedRight = btn === PAD_BTN_RPAD_CLICK || btn === PAD_BTN_TRIGGER_RIGHT;
          const releasedOk = btn === 1;
          if (
            (padVoiceHand === "left" && (releasedLeft || releasedOk)) ||
            (padVoiceHand === "right" && (releasedRight || releasedOk)) ||
            (padVoiceHand === "ok" && releasedOk)
          ) {
            releasePadVoiceHold(false);
          }
        }

        if (!isDown || (this.voiceEnabled && this.isBindingVisible(panel))) {
          const act = chordTracker.onButton(btn, isDown, this.voiceEnabled ? this.physicalShortcutPref : "off");
          if (act === "start") {
            this.startVoicePtt(binding, "gamepad_chord");
          } else if (act === "stop") {
            this.stopVoicePtt();
          }
        }
      };

      if (typeof tp.RegisterForGamepadButtonDown === "function") {
        subs.push(tp.RegisterForGamepadButtonDown((b, s, c, r) => onPadBtn(b, true, s, c, r)));
      }
      if (typeof tp.RegisterForGamepadButtonUp === "function") {
        subs.push(tp.RegisterForGamepadButtonUp((b, s, c) => onPadBtn(b, false, s, c, false)));
      }
    }

    let wasPanelVisible = this.isBindingEffectivelyVisible(binding, panel);
    const checkPanelVisibility = () => {
      if (this.disposed) return;
      const nowVisible = this.isBindingEffectivelyVisible(binding, panel);
      const ownsActiveVoice = this.activeVoiceBinding?.id === binding.id && this.hasActiveVoiceWork;
      if (
        !nowVisible &&
        (wasPanelVisible ||
          padVoiceHand !== undefined ||
          touchVoiceId !== undefined ||
          chordTracker.isActive() ||
          ownsActiveVoice)
      ) {
        resetHolds(true);
        if (this.hasActiveVoiceWork && (ownsActiveVoice || !this.hasAnyVisibleAttachedPanel())) {
          this.cancelVoicePtt();
        } else if (!this.pttHeld && !this.hasAnyVisibleAttachedPanel() && this.waveform.getPhase() === "listening") {
          this.waveform.reset();
        }
      }
      wasPanelVisible = nowVisible;
    };

    const ResizeObsCtor =
      (doc.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver ??
      (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    let resizeObs: ResizeObserver | undefined;
    if (typeof ResizeObsCtor === "function") {
      try {
        resizeObs = new ResizeObsCtor(() => checkPanelVisibility());
        resizeObs.observe(panel);
      } catch {
        resizeObs = undefined;
      }
    }

    const MutationObsCtor =
      (doc.defaultView as unknown as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver ??
      (typeof MutationObserver !== "undefined" ? MutationObserver : undefined);
    let mutationObs: MutationObserver | undefined;
    if (typeof MutationObsCtor === "function") {
      try {
        mutationObs = new MutationObsCtor(() => checkPanelVisibility());
        mutationObs.observe(panel, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
        if (binding.root !== panel) {
          mutationObs.observe(binding.root, { attributes: true, attributeFilter: ["class", "style", "hidden"] });
        }
      } catch {
        mutationObs = undefined;
      }
    }

    let unsubVkmShowing: (() => void) | undefined;
    try {
      const subObj = asRecord(asRecord(binding.manager)?.m_bIsVirtualKeyboardShowing);
      if (subObj && typeof subObj.Subscribe === "function") {
        const sub = subObj.Subscribe(() => checkPanelVisibility());
        unsubVkmShowing = () => unregisterSubscription(sub);
      }
    } catch {
      unsubVkmShowing = undefined;
    }
    doc.addEventListener("visibilitychange", checkPanelVisibility);

    const cleanup = () => {
      resetHolds(false);
      resizeObs?.disconnect();
      mutationObs?.disconnect();
      unsubVkmShowing?.();
      doc.removeEventListener("visibilitychange", checkPanelVisibility);
      doc.removeEventListener("touchstart", onTouchStart, true);
      doc.removeEventListener("touchend", onTouchEnd, true);
      doc.removeEventListener("touchcancel", onTouchCancel, true);
      panel.removeEventListener("vgp_onbuttondown", onPanelVgpDownCapture, true);
      doc.removeEventListener("vgp_onbuttondown", onDocVgpCapture, true);
      doc.removeEventListener("vgp_onbuttonup", onDocVgpCapture, true);
      for (const s of subs) unregisterSubscription(s);
      for (const old of Array.from(panel.querySelectorAll<HTMLElement>('[data-kb-voice-key="1"]'))) {
        old.removeAttribute("data-kb-voice-key");
      }
      this.waveform.detachPanel(panel);
    };

    this.attached.set(binding.id, { binding, panel, resetHolds, cleanup });
  }

  private detachBinding(id: number): void {
    const entry = this.attached.get(id);
    if (!entry) return;
    if (this.activeVoiceBinding?.id === id && this.hasActiveVoiceWork) {
      this.cancelVoicePtt();
    }
    entry.cleanup();
    this.attached.delete(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.hasActiveVoiceWork) this.cancelVoicePtt();
    this.unsubVoiceEvents?.();
    this.unsubVoiceEvents = undefined;
    this.teardown();
    this.waveform.dispose();
  }
}
