import { useEffect, type MutableRefObject, type RefObject } from "react";
import { KeyboardFeedback, type FeedbackKey } from "../swipe/feedback.ts";
import {
  normalizePadButtonArgs,
  projectTrackpadAnalog,
  SoftTriggerArbitrator,
  TrackpadDirectMapper,
  type PadButtonCallbackArg,
} from "../osk-core/index.ts";
import { isSteamVkmShowing } from "../osk-core/safety-contract.ts";
import type { VoicePhysicalShortcutId } from "../types.ts";
import {
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_RSTICK_CLICK,
  PhysicalVoiceChordTracker,
  VOICE_KEY_HOLD_MS,
} from "../voice/context-detector.ts";
import { setSoftTriggerLease, subscribeSoftTrigger } from "./softTriggerBridge.ts";

export type SimSwipePt = { x: number; y: number; t: number; seg: number };

export interface SimTrackpadBridgeState {
  simSymPage: "123" | "sym2" | null;
  simSwipeEpoch: number;
  simBridgeOwner?: object;
  simLang: "zh" | "en";
  stagedWord: string;
  tapPinyin: string;
  simCands: string[];
  simCandOffset: number;
  imeExpanded: boolean;
  typedText: string;
  padSpanRatio: number;
  simCursorSize: number;
  unitScale: number;
  trailEnabled: boolean;
  directEnabledHere: boolean;
  directScaleX: number;
  directScaleY: number;
  directThumbBias: number;
  triggerSoftPullPct: number;
  isLiveVoiceReady?: boolean;
  activeHoldTargetKey?: string;
  voiceShortcutMode?: VoicePhysicalShortcutId;
  startStageVoice?: (source: string, heldKeyId?: string) => void;
  stopStageVoice?: () => void;
  cancelStageVoice?: () => void;
  toggleImeExpanded: () => void;
  pageSimCandidates: (dir: -1 | 1) => boolean;
  handleSingleKeyTap: (keyId: string) => void;
  commitCandidate: (cand: string) => void;
  hitSimTargetAtPoint: (clientX: number, clientY: number) => any;
  collectAlphaFeedbackKeys: (panelEl: HTMLElement) => FeedbackKey[];
  runSimSwipeDecode: (
    mode: "touch" | "pads",
    points: {
      touch: Array<{ x: number; y: number; t: number; seg: number }>;
      left: Array<{ x: number; y: number; t: number; seg: number }>;
      right: Array<{ x: number; y: number; t: number; seg: number }>;
    },
    startedAtEpoch?: number,
  ) => void;
}

export function useSimulatedTrackpadBridge(params: {
  stageRef: RefObject<HTMLDivElement | null>;
  oskRef: RefObject<HTMLDivElement | null>;
  leftPadLayerRef: RefObject<HTMLDivElement | null>;
  rightPadLayerRef: RefObject<HTMLDivElement | null>;
  leftPadCursorRef: RefObject<SVGSVGElement | null>;
  rightPadCursorRef: RefObject<SVGSVGElement | null>;
  latestSimBridgeRef: MutableRefObject<SimTrackpadBridgeState>;
  activeFeedbackRef: MutableRefObject<KeyboardFeedback | null>;
  setPressedTapKey: (key: string) => void;
  setRealOskOpen: (open: boolean) => void;
}): void {
  const {
    stageRef,
    oskRef,
    leftPadLayerRef,
    rightPadLayerRef,
    leftPadCursorRef,
    rightPadCursorRef,
    latestSimBridgeRef,
    activeFeedbackRef,
    setPressedTapKey,
    setRealOskOpen,
  } = params;

  // 1:1 Dual-Trackpad Hardware & Cursor Engine inside Hero Section (LPAD_TOUCH=19, LPAD_CLICK=20, RPAD_TOUCH=21, RPAD_CLICK=22, L2=7, R2=8)
  useEffect(() => {
    const stageEl = stageRef.current;
    const panelEl = oskRef.current;
    if (!stageEl || !panelEl) return;

    const doc = panelEl.ownerDocument || document;
    const win = (doc.defaultView || (typeof window !== "undefined" ? window : undefined)) as any;
    const sharedWin = typeof window !== "undefined" ? (window as any) : undefined;
    // IMPORTANT: `SP` (`doc.defaultView`) has a stub `SteamUIStore` WITHOUT `m_GamepadNavigationManager` (`spNavSources: 0`)
    // and without `SteamClient.Input`! Prioritize `SharedJSContext` (`sharedWin`) and require real `m_rgGamepadInputSources`.
    const candidateWins = [sharedWin, sharedWin?.opener, win?.opener, win].filter(Boolean);
    let steamUiStore: any;
    let steamClientInput: any;
    for (const w of candidateWins) {
      if (
        !steamUiStore &&
        Array.isArray(w?.SteamUIStore?.m_GamepadNavigationManager?.m_rgGamepadInputSources) &&
        w.SteamUIStore.m_GamepadNavigationManager.m_rgGamepadInputSources.length > 0
      ) {
        steamUiStore = w.SteamUIStore;
      }
      if (!steamClientInput && typeof w?.SteamClient?.Input?.SetKeyboardActionset === "function") {
        steamClientInput = w.SteamClient.Input;
      }
    }
    if (!steamUiStore) {
      for (const w of candidateWins) {
        if (w?.SteamUIStore) {
          steamUiStore = w.SteamUIStore;
          break;
        }
      }
    }

    const isAnyRealVkmShowing = (): boolean => {
      try {
        for (const uiWin of steamUiStore?.m_WindowStore?.SteamUIWindows || []) {
          const vkm = uiWin?.VirtualKeyboardManager;
          if (isSteamVkmShowing(vkm)) {
            return true;
          }
        }
      } catch {
        /* ignore */
      }
      return false;
    };

    const isHeroOnScreen = (): boolean => {
      if (!stageEl.isConnected || doc.visibilityState === "hidden") return false;
      const r = stageEl.getBoundingClientRect();
      const vh = win?.innerHeight || 534;
      return r.width > 40 && r.height > 40 && r.bottom > 44 && r.top < vh - 24;
    };

    let tpInput: any;
    try {
      const sources: any[] = steamUiStore?.m_GamepadNavigationManager?.m_rgGamepadInputSources || [];
      const protoSrc = sources.find(
        (s) => s && typeof s.EnableAnalogInputMessages === "function" && typeof s.RegisterForAnalog === "function",
      );
      if (protoSrc?.constructor) {
        tpInput = new protoSrc.constructor();
      }
    } catch {
      tpInput = undefined;
    }

    type PadHand = "left" | "right";
    type ActivePadPress =
      | { kind: "cand" }
      | { kind: "meta"; keyId: string }
      | { kind: "voice_hold"; keyId: string; latched: boolean }
      | {
          kind: "alpha";
          keyId: string;
          startEpoch: number;
          keyRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
          startX: number;
          startY: number;
          maxDist: number;
          seg: number;
        };

    const simMapper = new TrackpadDirectMapper();
    let xBtnDelayTimer: ReturnType<typeof setTimeout> | undefined;
    let xBtnRepeatTimer: ReturnType<typeof setInterval> | undefined;
    const clearXBtnTimers = () => {
      if (xBtnDelayTimer !== undefined) {
        clearTimeout(xBtnDelayTimer);
        xBtnDelayTimer = undefined;
      }
      if (xBtnRepeatTimer !== undefined) {
        clearInterval(xBtnRepeatTimer);
        xBtnRepeatTimer = undefined;
      }
    };
    const touching: Record<PadHand, boolean> = { left: false, right: false };
    const padActive: Record<PadHand, boolean> = { left: false, right: false };
    const lastRaw: Record<PadHand, { x: number; y: number }> = {
      left: { x: 0, y: 0 },
      right: { x: 0, y: 0 },
    };
    const lastClient: Record<PadHand, { x: number; y: number } | undefined> = {
      left: undefined,
      right: undefined,
    };
    const hoveredEl: Record<PadHand, HTMLElement | null> = { left: null, right: null };
    const pressed: Record<PadHand, ActivePadPress | undefined> = { left: undefined, right: undefined };
    const hideTimers: Record<PadHand, ReturnType<typeof setTimeout> | undefined> = {
      left: undefined,
      right: undefined,
    };
    const bsDelayTimers: Record<PadHand, ReturnType<typeof setTimeout> | undefined> = {
      left: undefined,
      right: undefined,
    };
    const bsRepeatTimers: Record<PadHand, ReturnType<typeof setInterval> | undefined> = {
      left: undefined,
      right: undefined,
    };
    const voiceHoldTimers: Record<PadHand, ReturnType<typeof setTimeout> | undefined> = {
      left: undefined,
      right: undefined,
    };
    const clearVoiceHoldTimer = (hand: PadHand) => {
      if (voiceHoldTimers[hand] !== undefined) {
        clearTimeout(voiceHoldTimers[hand]);
        voiceHoldTimers[hand] = undefined;
      }
    };
    const chordTracker = new PhysicalVoiceChordTracker();
    let l1Held = false;
    let r1Held = false;
    let singleBumperPageCandidate: typeof PAD_BTN_BUMPER_LEFT | typeof PAD_BTN_BUMPER_RIGHT | null = null;

    let padSwipeSess: {
      claimed: boolean;
      startEpoch: number;
      segIds: Record<PadHand, number>;
      points: Record<PadHand, SimSwipePt[]>;
      feedback?: KeyboardFeedback;
    } | null = null;
    let handoffTimer: ReturnType<typeof setTimeout> | undefined;
    let actionsetOwned = false;
    let disposed = false;

    const clampNum = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

    const clearHandoff = () => {
      if (handoffTimer !== undefined) {
        clearTimeout(handoffTimer);
        handoffTimer = undefined;
      }
    };

    const clearBackspaceTimers = (hand: PadHand) => {
      if (bsDelayTimers[hand] !== undefined) {
        clearTimeout(bsDelayTimers[hand]);
        bsDelayTimers[hand] = undefined;
      }
      if (bsRepeatTimers[hand] !== undefined) {
        clearInterval(bsRepeatTimers[hand]);
        bsRepeatTimers[hand] = undefined;
      }
    };

    const setHoveredNode = (hand: PadHand, nextEl: HTMLElement | null) => {
      const prevEl = hoveredEl[hand];
      if (prevEl === nextEl) return;
      hoveredEl[hand] = nextEl;
      const other: PadHand = hand === "left" ? "right" : "left";
      if (prevEl && hoveredEl[other] !== prevEl) {
        prevEl.removeAttribute("data-sim-pad-hover");
      }
      if (nextEl) {
        nextEl.setAttribute("data-sim-pad-hover", "1");
        if (nextEl.hasAttribute("data-sim-cand-idx") || nextEl.hasAttribute("data-sim-ime-pager")) {
          nextEl.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        }
      }
    };

    const lastRawIn: Record<PadHand, { x: number; y: number }> = {
      left: { x: 0, y: 0 },
      right: { x: 0, y: 0 },
    };
    let cachedRects: {
      at: number;
      panel: { left: number; top: number; right: number; bottom: number; width: number; height: number };
      keysZoneTop: number;
      leftW: number;
      leftH: number;
      rightW: number;
      rightH: number;
    } | null = null;
    let cursorRafId: number | undefined;
    const dirtyVisualHands = new Set<PadHand>();

    const getSimRects = (force = false) => {
      const now = performance.now();
      if (!force && cachedRects && (pressed.left || pressed.right || now - cachedRects.at < 120)) {
        return cachedRects;
      }
      const livePanel = oskRef.current;
      if (!livePanel) return null;
      const pr = livePanel.getBoundingClientRect();
      if (pr.width <= 20 || pr.height <= 20) return null;
      const row0 = livePanel.querySelector<HTMLElement>(".kb-sim-row");
      let keysZoneTop = pr.top;
      if (row0) {
        const r0 = row0.getBoundingClientRect();
        const padTop = parseFloat(livePanel.style.paddingTop || "3") || 3;
        const imeOff = Math.max(0, r0.top - (pr.top + padTop));
        if (imeOff > 1) {
          keysZoneTop = pr.top + imeOff;
        }
      }
      const ll = leftPadLayerRef.current?.getBoundingClientRect();
      const rl = rightPadLayerRef.current?.getBoundingClientRect();
      const spanW = pr.width * latestSimBridgeRef.current.padSpanRatio;
      cachedRects = {
        at: now,
        panel: {
          left: pr.left,
          top: pr.top,
          right: pr.right,
          bottom: pr.bottom,
          width: pr.width,
          height: pr.height,
        },
        keysZoneTop,
        leftW: ll && ll.width > 10 ? ll.width : spanW,
        leftH: ll && ll.height > 10 ? ll.height : pr.height,
        rightW: rl && rl.width > 10 ? rl.width : spanW,
        rightH: rl && rl.height > 10 ? rl.height : pr.height,
      };
      return cachedRects;
    };

    const hidePadCursor = (hand: PadHand) => {
      if (hideTimers[hand] !== undefined) {
        clearTimeout(hideTimers[hand]);
        hideTimers[hand] = undefined;
      }
      padActive[hand] = false;
      touching[hand] = false;
      simMapper.reset(hand);
      dirtyVisualHands.delete(hand);
      const curSvg = hand === "left" ? leftPadCursorRef.current : rightPadCursorRef.current;
      if (curSvg) {
        curSvg.style.opacity = "0";
      }
      setHoveredNode(hand, null);
    };

    const renderCursorAndHoverNow = (hand: PadHand) => {
      if (disposed || !padActive[hand]) return;
      const rects = getSimRects(false);
      if (!rects) return;
      const br = latestSimBridgeRef.current;
      const raw = lastRaw[hand];
      const curSvg = hand === "left" ? leftPadCursorRef.current : rightPadCursorRef.current;
      if (curSvg) {
        const lw = hand === "left" ? rects.leftW : rects.rightW;
        const lh = hand === "left" ? rects.leftH : rects.rightH;
        const sz = br.simCursorSize;
        const nx = 0.5 * (1 + clampNum(raw.x * 1.25, -1, 1));
        const ny = 0.5 * (1 - clampNum(raw.y * 1.25, -1, 1));
        const lx = clampNum(nx * lw - 0.5 * sz, 0, Math.max(0, lw - sz));
        const ly = clampNum(ny * lh - 0.5 * sz, 0, Math.max(0, lh - sz));
        const scale = pressed[hand] ? 0.84 : 1;
        curSvg.style.opacity = "1";
        curSvg.style.transform = `translate3d(${lx.toFixed(1)}px, ${ly.toFixed(1)}px, 0) scale(${scale})`;
      }
      const pt = lastClient[hand];
      if (pt) {
        const hitNode = br.hitSimTargetAtPoint(pt.x, pt.y);
        setHoveredNode(hand, hitNode);
      }
    };

    const flushDirtyCursors = () => {
      cursorRafId = undefined;
      for (const h of Array.from(dirtyVisualHands)) {
        dirtyVisualHands.delete(h);
        renderCursorAndHoverNow(h);
      }
    };

    const updateCursorAndHover = (
      hand: PadHand,
      rx: number,
      ry: number,
      immediateDom = false,
    ): { x: number; y: number } | undefined => {
      const wasInactive = !padActive[hand];
      const rects = getSimRects(wasInactive);
      if (!rects) return undefined;
      const panelRect = rects.panel;
      const br = latestSimBridgeRef.current;
      const pt = projectTrackpadAnalog(
        hand,
        rx,
        ry,
        { x: panelRect.left, y: panelRect.top, width: panelRect.width, height: panelRect.height },
        1.25,
        br.padSpanRatio,
      );
      if (!pt) return undefined;
      const cxClient = clampNum(pt.x, panelRect.left + 1, panelRect.right - 1);
      const cyClient = clampNum(pt.y, panelRect.top + 1, panelRect.bottom - 1);
      lastClient[hand] = { x: cxClient, y: cyClient };
      padActive[hand] = true;
      touching[hand] = true;

      if (hideTimers[hand] !== undefined) clearTimeout(hideTimers[hand]);
      hideTimers[hand] = setTimeout(() => {
        hideTimers[hand] = undefined;
        if (!pressed[hand]) {
          hidePadCursor(hand);
          if (
            padSwipeSess?.claimed &&
            handoffTimer !== undefined &&
            !pressed.left &&
            !pressed.right &&
            !touching.left &&
            !touching.right &&
            latestSimBridgeRef.current.padSpanRatio >= 0.99
          ) {
            commitPadSwipeNow();
          }
        }
      }, 105);

      if (immediateDom || wasInactive || typeof win?.requestAnimationFrame !== "function") {
        renderCursorAndHoverNow(hand);
      } else {
        dirtyVisualHands.add(hand);
        if (cursorRafId === undefined) {
          cursorRafId = win.requestAnimationFrame(flushDirtyCursors);
        }
      }
      return { x: cxClient, y: cyClient };
    };

    const claimPadSwipe = () => {
      if (!padSwipeSess) return;
      if (!padSwipeSess.claimed) {
        padSwipeSess.claimed = true;
        setPressedTapKey("");
      }
      const br = latestSimBridgeRef.current;
      const livePanel = oskRef.current;
      if (!padSwipeSess.feedback && br.trailEnabled && livePanel) {
        activeFeedbackRef.current?.dispose();
        const fbKeys = br.collectAlphaFeedbackKeys(livePanel);
        if (fbKeys.length === 26) {
          try {
            const fb = new KeyboardFeedback(livePanel, fbKeys, () => livePanel.isConnected, 1, br.unitScale);
            padSwipeSess.feedback = fb;
            activeFeedbackRef.current = fb;
            for (const p of padSwipeSess.points.left) {
              fb.point("left", { x: p.x, y: p.y, time: p.t, seg: p.seg });
            }
            for (const p of padSwipeSess.points.right) {
              fb.point("right", { x: p.x, y: p.y, time: p.t, seg: p.seg });
            }
          } catch {
            /* ignore transient DOM teardown */
          }
        }
      }
    };

    const commitPadSwipeNow = () => {
      clearHandoff();
      const sess = padSwipeSess;
      padSwipeSess = null;
      if (!sess) return;
      const curBr = latestSimBridgeRef.current;
      if (curBr.simSymPage !== null || sess.startEpoch !== curBr.simSwipeEpoch) {
        sess.feedback?.finish("canceled");
        return;
      }
      sess.feedback?.finish("completed");
      const totalPts = sess.points.left.length + sess.points.right.length;
      if (sess.claimed && totalPts >= 3) {
        curBr.runSimSwipeDecode(
          "pads",
          {
            touch: [],
            left: sess.points.left,
            right: sess.points.right,
          },
          sess.startEpoch,
        );
      }
    };

    const onAnalog = (pad: number, _ctrl: number, rawInX: number, rawInY: number) => {
      if (disposed || !isHeroOnScreen() || isAnyRealVkmShowing()) return;
      const hand: PadHand | undefined = pad === 19 ? "left" : pad === 21 ? "right" : undefined;
      if (!hand) return;
      lastRawIn[hand] = { x: rawInX, y: rawInY };
      const rectsNow = getSimRects(!padActive[hand]);
      const br = latestSimBridgeRef.current;
      const step = simMapper.transform(
        hand,
        rawInX,
        rawInY,
        performance.now(),
        {
          enabled: br.directEnabledHere,
          scaleX: br.directScaleX,
          scaleY: br.directScaleY,
          thumbBias: br.directThumbBias,
          spanRatio: br.padSpanRatio,
        },
        1.25,
        rectsNow
          ? {
              panelTop: rectsNow.panel.top,
              panelHeight: rectsNow.panel.height,
              keysZoneTop: rectsNow.keysZoneTop,
            }
          : undefined,
      );
      const rx = step.outRawX;
      const ry = step.outRawY;
      lastRaw[hand] = { x: rx, y: ry };
      const pt = updateCursorAndHover(hand, rx, ry);
      if (!pt) return;

      const curPress = pressed[hand];
      if (curPress?.kind === "alpha" && padSwipeSess) {
        const dist0 = Math.hypot(pt.x - curPress.startX, pt.y - curPress.startY);
        if (dist0 > curPress.maxDist) curPress.maxDist = dist0;

        const pts = padSwipeSess.points[hand];
        const lastP = pts[pts.length - 1];
        const now = Math.round(performance.now());
        if (lastP && Math.hypot(pt.x - lastP.x, pt.y - lastP.y) < 1.2 && now - lastP.t < 10) return;

        const nextPt: SimSwipePt = {
          x: Number(pt.x.toFixed(2)),
          y: Number(pt.y.toFixed(2)),
          t: now,
          seg: curPress.seg,
        };
        pts.push(nextPt);

        if (!padSwipeSess.claimed) {
          const sr = curPress.keyRect;
          const hitNode = latestSimBridgeRef.current.hitSimTargetAtPoint(pt.x, pt.y);
          const hitKey = hitNode?.getAttribute("data-sim-key") || "";
          const outsideMargin =
            pt.x < sr.left - sr.width * 0.1 ||
            pt.x > sr.right + sr.width * 0.1 ||
            pt.y < sr.top - sr.height * 0.1 ||
            pt.y > sr.bottom + sr.height * 0.1;
          const exitedStart = (hitKey !== "" && hitKey !== curPress.keyId) || outsideMargin;
          if (exitedStart && dist0 >= sr.width * 0.52) {
            claimPadSwipe();
            return;
          }
        }

        if (padSwipeSess.claimed) {
          padSwipeSess.feedback?.point(hand, { x: nextPt.x, y: nextPt.y, time: nextPt.t, seg: nextPt.seg });
        }
      }
    };

    const onPadButton = (
      isDown: boolean,
      btnOrEv: PadButtonCallbackArg | undefined,
      sourceType?: number,
      controllerIndex?: number,
      bRepeat?: boolean,
    ) => {
      if (disposed) return;
      const norm = normalizePadButtonArgs(btnOrEv, sourceType, controllerIndex, bRepeat);
      if (!norm || norm.bRepeat) return;
      const btn = norm.button;

      const touchHand: PadHand | undefined = btn === 19 ? "left" : btn === 21 ? "right" : undefined;
      if (touchHand) {
        touching[touchHand] = isDown;
        if (!isDown) {
          if (!pressed[touchHand]) hidePadCursor(touchHand);
          if (
            padSwipeSess?.claimed &&
            handoffTimer !== undefined &&
            !pressed.left &&
            !pressed.right &&
            !touching.left &&
            !touching.right &&
            latestSimBridgeRef.current.padSpanRatio >= 0.99
          ) {
            commitPadSwipeNow();
          }
        }
        return;
      }

      const heroActiveNow = isHeroOnScreen() && !isAnyRealVkmShowing();

      if (
        btn === PAD_BTN_BUMPER_LEFT ||
        btn === PAD_BTN_BUMPER_RIGHT ||
        btn === PAD_BTN_RSTICK_CLICK
      ) {
        const curBr = latestSimBridgeRef.current;
        const shortcutMode = curBr.isLiveVoiceReady ? (curBr.voiceShortcutMode ?? "off") : "off";
        const chordAllowed = shortcutMode === "l1_r1" || shortcutMode === "both";

        if (btn === PAD_BTN_BUMPER_LEFT || btn === PAD_BTN_BUMPER_RIGHT) {
          if (!chordAllowed) {
            l1Held = false;
            r1Held = false;
            singleBumperPageCandidate = null;
            if (!isDown && chordTracker.isActive()) {
              const act = chordTracker.onButton(btn, false, shortcutMode);
              if (act === "stop") {
                curBr.stopStageVoice?.();
              }
              return;
            }
            if (isDown && heroActiveNow && curBr.simCands.length > 0) {
              curBr.pageSimCandidates(btn === PAD_BTN_BUMPER_LEFT ? -1 : 1);
            }
            return;
          }

          if (btn === PAD_BTN_BUMPER_LEFT) l1Held = isDown;
          else r1Held = isDown;

          const wasChordActive = chordTracker.isActive();
          let act: "start" | "stop" | "ignore" = "ignore";
          if (!isDown || heroActiveNow) {
            act = chordTracker.onButton(btn, isDown, shortcutMode);
          }

          if (l1Held && r1Held) {
            singleBumperPageCandidate = null;
          }
          if (wasChordActive || chordTracker.isActive() || act === "start" || act === "stop") {
            singleBumperPageCandidate = null;
          }

          if (act === "start") {
            curBr.startStageVoice?.("stage_chord");
            return;
          }
          if (act === "stop") {
            curBr.stopStageVoice?.();
            return;
          }

          if (isDown) {
            if (
              heroActiveNow &&
              curBr.simCands.length > 0 &&
              ((btn === PAD_BTN_BUMPER_LEFT && !r1Held) || (btn === PAD_BTN_BUMPER_RIGHT && !l1Held))
            ) {
              singleBumperPageCandidate = btn;
            }
            return;
          }

          if (singleBumperPageCandidate === btn) {
            singleBumperPageCandidate = null;
            if (heroActiveNow && curBr.simCands.length > 0) {
              curBr.pageSimCandidates(btn === PAD_BTN_BUMPER_LEFT ? -1 : 1);
            }
          }
          return;
        }

        if (isDown) singleBumperPageCandidate = null;
        if (!isDown || (heroActiveNow && shortcutMode !== "off")) {
          const act = chordTracker.onButton(btn, isDown, shortcutMode);
          if (act === "start") {
            singleBumperPageCandidate = null;
            curBr.startStageVoice?.("stage_chord");
            return;
          }
          if (act === "stop") {
            curBr.stopStageVoice?.();
            return;
          }
        }
      }

      if (isDown && !heroActiveNow) return;

      if (btn === 3) {
        if (!isDown) {
          clearXBtnTimers();
          return;
        }
        // X button -> Backspace in Hero preview unless a KbSliderTile currently holds focus (where X resets slider!)
        const activeEl = doc.activeElement as HTMLElement | null;
        const onSliderTile = Boolean(activeEl?.closest?.(".kb-slider-tile"));
        if (isDown) {
          const curBr = latestSimBridgeRef.current;
          const hasHeroText = Boolean(
            curBr.typedText || curBr.stagedWord || curBr.tapPinyin || curBr.simCands.length > 0,
          );
          if (!onSliderTile && (hasHeroText || padActive.left || padActive.right)) {
            curBr.handleSingleKeyTap("Backspace");
            clearXBtnTimers();
            xBtnDelayTimer = setTimeout(() => {
              xBtnDelayTimer = undefined;
              xBtnRepeatTimer = setInterval(() => {
                if (disposed) {
                  clearXBtnTimers();
                  return;
                }
                latestSimBridgeRef.current.handleSingleKeyTap("Backspace");
              }, 75);
            }, 420);
          }
        }
        return;
      }

      if (btn === 4) {
        if (isDown && heroActiveNow) {
          const curBr = latestSimBridgeRef.current;
          const hasHeroText = Boolean(curBr.typedText || curBr.stagedWord || curBr.tapPinyin);
          if (hasHeroText || padActive.left || padActive.right) {
            curBr.handleSingleKeyTap(" ");
          }
        }
        return;
      }

      let pHand: PadHand | undefined;
      if (btn === 20) pHand = "left";
      else if (btn === 22) pHand = "right";
      else if (btn === 7 && (touching.left || padActive.left || Boolean(pressed.left))) pHand = "left";
      else if (btn === 8 && (touching.right || padActive.right || Boolean(pressed.right))) pHand = "right";
      if (!pHand) return;

      const br = latestSimBridgeRef.current;

      if (isDown) {
        if (pressed[pHand]) return;
        const stable = simMapper.getStablePressSample(pHand);
        if (stable) {
          lastRaw[pHand] = { x: stable.outRawX, y: stable.outRawY };
        }
        const pt =
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true) ??
          lastClient[pHand];
        if (!pt) return;

        const targetNode = hoveredEl[pHand] ?? br.hitSimTargetAtPoint(pt.x, pt.y);
        if (targetNode?.hasAttribute("data-sim-ime-expand")) {
          pressed[pHand] = { kind: "cand" };
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          br.toggleImeExpanded();
          return;
        }
        const pagerAttr = targetNode?.getAttribute("data-sim-ime-pager");
        if (pagerAttr === "prev" || pagerAttr === "next") {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          pressed[pHand] = { kind: "cand" };
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          br.pageSimCandidates(pagerAttr === "prev" ? -1 : 1);
          return;
        }
        const candIdxAttr = targetNode?.getAttribute("data-sim-cand-idx");
        if (candIdxAttr !== null && candIdxAttr !== undefined) {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          const cand = br.simCands[Number(candIdxAttr)];
          pressed[pHand] = { kind: "cand" };
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          if (cand) br.commitCandidate(cand);
          return;
        }

        const keyId = targetNode?.getAttribute("data-sim-key") || "";
        if (!keyId) {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          return;
        }

        if (!/^[a-z]$/.test(keyId)) {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          if (br.activeHoldTargetKey && keyId === br.activeHoldTargetKey) {
            const holdState: ActivePadPress = { kind: "voice_hold", keyId, latched: false };
            pressed[pHand] = holdState;
            setPressedTapKey(keyId);
            updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
            clearVoiceHoldTimer(pHand);
            const holdHand = pHand;
            voiceHoldTimers[holdHand] = setTimeout(() => {
              voiceHoldTimers[holdHand] = undefined;
              const cur = pressed[holdHand];
              if (disposed || !cur || cur.kind !== "voice_hold") return;
              cur.latched = true;
              latestSimBridgeRef.current.startStageVoice?.("stage_pad", keyId);
            }, VOICE_KEY_HOLD_MS);
            return;
          }
          pressed[pHand] = { kind: "meta", keyId };
          setPressedTapKey(keyId);
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          br.handleSingleKeyTap(keyId);
          if (keyId === "Backspace") {
            clearBackspaceTimers(pHand);
            const repeatHand = pHand;
            bsDelayTimers[repeatHand] = setTimeout(() => {
              bsDelayTimers[repeatHand] = undefined;
              if (disposed || pressed[repeatHand]?.kind !== "meta") return;
              bsRepeatTimers[repeatHand] = setInterval(() => {
                if (disposed || pressed[repeatHand]?.kind !== "meta") {
                  clearBackspaceTimers(repeatHand);
                  return;
                }
                latestSimBridgeRef.current.handleSingleKeyTap("Backspace");
              }, 75);
            }, 420);
          }
          return;
        }

        // Alphabet [a-z] press: single-key tap (< drag threshold) or single-pad / bimanual dual-pad swipe!
        clearHandoff();
        if (!padSwipeSess) {
          padSwipeSess = {
            claimed: false,
            startEpoch: br.simSwipeEpoch,
            segIds: { left: -1, right: -1 },
            points: { left: [], right: [] },
          };
        }
        padSwipeSess.segIds[pHand] += 1;
        const seg = Math.max(0, padSwipeSess.segIds[pHand]);
        const kr = targetNode!.getBoundingClientRect();
        const now = Math.round(performance.now());
        pressed[pHand] = {
          kind: "alpha",
          keyId,
          startEpoch: br.simSwipeEpoch,
          keyRect: {
            left: kr.left,
            top: kr.top,
            right: kr.right,
            bottom: kr.bottom,
            width: kr.width,
            height: kr.height,
          },
          startX: pt.x,
          startY: pt.y,
          maxDist: 0,
          seg,
        };
        const firstPt: SimSwipePt = {
          x: Number(pt.x.toFixed(2)),
          y: Number(pt.y.toFixed(2)),
          t: now,
          seg,
        };
        padSwipeSess.points[pHand].push(firstPt);
        updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);

        const otherHand: PadHand = pHand === "left" ? "right" : "left";
        if (padSwipeSess.claimed || pressed[otherHand]?.kind === "alpha") {
          claimPadSwipe();
          padSwipeSess.feedback?.point(pHand, { x: firstPt.x, y: firstPt.y, time: firstPt.t, seg });
        } else {
          setPressedTapKey(keyId);
        }
      } else {
        const curPress = pressed[pHand];
        clearBackspaceTimers(pHand);
        clearVoiceHoldTimer(pHand);
        delete pressed[pHand];
        setPressedTapKey("");
        if (padActive[pHand]) {
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
        }
        if (!curPress) return;
        if (curPress.kind === "voice_hold") {
          if (curPress.latched) {
            br.stopStageVoice?.();
          } else {
            br.handleSingleKeyTap(curPress.keyId);
          }
          return;
        }

        if (curPress.kind === "alpha" && padSwipeSess) {
          padSwipeSess.feedback?.release(pHand);
          if (br.simSymPage !== null || curPress.startEpoch !== br.simSwipeEpoch) {
            padSwipeSess.feedback?.finish("canceled");
            padSwipeSess = null;
            return;
          }
          if (!padSwipeSess.claimed) {
            padSwipeSess.feedback?.finish("canceled");
            padSwipeSess = null;
            br.handleSingleKeyTap(curPress.keyId);
            return;
          }
          if (!pressed.left && !pressed.right) {
            const otherHand: PadHand = pHand === "left" ? "right" : "left";
            const singlePadFull = br.padSpanRatio >= 0.99 && !touching[otherHand];
            if (singlePadFull) {
              commitPadSwipeNow();
            } else {
              clearHandoff();
              handoffTimer = setTimeout(() => {
                handoffTimer = undefined;
                if (!disposed && !pressed.left && !pressed.right) {
                  commitPadSwipeNow();
                }
              }, 210);
            }
          }
        }
      }
    };

    const releaseAllStagePresses = () => {
      clearXBtnTimers();
      clearHandoff();
      l1Held = false;
      r1Held = false;
      singleBumperPageCandidate = null;
      let cancelVoice = chordTracker.forceReleaseIfActive() === "stop";
      for (const h of ["left", "right"] as const) {
        clearBackspaceTimers(h);
        clearVoiceHoldTimer(h);
        const cur = pressed[h];
        if (cur) {
          if (cur.kind === "voice_hold" && cur.latched) cancelVoice = true;
          delete pressed[h];
        }
      }
      if (padSwipeSess) {
        padSwipeSess.feedback?.finish("canceled");
        padSwipeSess = null;
      }
      setPressedTapKey("");
      if (cancelVoice) {
        latestSimBridgeRef.current.cancelStageVoice?.();
      }
    };

    const syncActionset = () => {
      if (disposed) return;
      const shouldOwn = isHeroOnScreen() && !isAnyRealVkmShowing();
      if (!shouldOwn) {
        releaseAllStagePresses();
      }
      const pullPct = latestSimBridgeRef.current.triggerSoftPullPct ?? 35;
      setSoftTriggerLease("hero-sim", shouldOwn && pullPct < 92, pullPct, latestSimBridgeRef.current.simBridgeOwner);
      try {
        if (shouldOwn) {
          tpInput?.EnableAnalogInputMessages?.(true);
          steamClientInput?.SetKeyboardActionset?.(true, false);
          actionsetOwned = true;
        } else if (actionsetOwned) {
          actionsetOwned = false;
          hidePadCursor("left");
          hidePadCursor("right");
          if (!isAnyRealVkmShowing()) {
            tpInput?.EnableAnalogInputMessages?.(false);
            steamClientInput?.SetKeyboardActionset?.(false, false);
          }
        }
      } catch {
        /* resilient across SteamUI builds */
      }
    };

    let subAnalog: any;
    let subDown: any;
    let subUp: any;
    let softArb: SoftTriggerArbitrator | undefined;
    let unsubSoftTrigger: (() => void) | undefined;
    if (tpInput) {
      subAnalog = tpInput.RegisterForAnalog(onAnalog);
      subDown = tpInput.RegisterForGamepadButtonDown(
        (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number, rep?: boolean) =>
          onPadButton(true, btnOrEv, src, ctrl, rep),
      );
      subUp = tpInput.RegisterForGamepadButtonUp(
        (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number) =>
          onPadButton(false, btnOrEv, src, ctrl, false),
      );
      softArb = new SoftTriggerArbitrator(tpInput, {
        isEnabled: () =>
          !disposed &&
          isHeroOnScreen() &&
          !isAnyRealVkmShowing() &&
          (latestSimBridgeRef.current.triggerSoftPullPct ?? 35) < 92,
        isPadTouched: (side) => Boolean(touching[side] || padActive[side]),
      });
      unsubSoftTrigger = subscribeSoftTrigger(
        (side, down) => {
          softArb?.handleSoftTrigger(side, down);
        },
        latestSimBridgeRef.current.simBridgeOwner,
      );
    }

    const reprojectActivePads = () => {
      cachedRects = null;
      const fresh = getSimRects(true);
      if (!fresh) return;
      const br = latestSimBridgeRef.current;
      for (const h of ["left", "right"] as const) {
        if (!padActive[h]) continue;
        const step = simMapper.transform(
          h,
          lastRawIn[h].x,
          lastRawIn[h].y,
          performance.now(),
          {
            enabled: br.directEnabledHere,
            scaleX: br.directScaleX,
            scaleY: br.directScaleY,
            thumbBias: br.directThumbBias,
            spanRatio: br.padSpanRatio,
          },
          1.25,
          {
            panelTop: fresh.panel.top,
            panelHeight: fresh.panel.height,
            keysZoneTop: fresh.keysZoneTop,
          },
        );
        lastRaw[h] = { x: step.outRawX, y: step.outRawY };
        updateCursorAndHover(h, step.outRawX, step.outRawY, true);
      }
    };

    (panelEl as any).__kbSimTrackpad = {
      onAnalog,
      onPadButton,
      syncActionset,
      reprojectActivePads,
      releaseAllStagePresses,
      hasNativeTpInput: Boolean(tpInput),
      hasSteamClientInput: Boolean(steamClientInput),
    };
    const syncAll = () => {
      if (disposed) return;
      setRealOskOpen(isAnyRealVkmShowing());
      syncActionset();
    };
    const vkmUnsubs: Array<() => void> = [];
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      for (const uiWin of steamUiStore?.m_WindowStore?.SteamUIWindows || []) {
        const subObj = uiWin?.VirtualKeyboardManager?.m_bIsVirtualKeyboardShowing;
        if (subObj && typeof subObj.Subscribe === "function") {
          const sub = subObj.Subscribe(() => {
            syncAll();
            if (reopenTimer !== undefined) clearTimeout(reopenTimer);
            reopenTimer = setTimeout(syncAll, 70);
          });
          vkmUnsubs.push(() => {
            try {
              sub?.Unsubscribe?.();
              sub?.unsubscribe?.();
              if (typeof sub === "function") sub();
            } catch {
              /* ignore */
            }
          });
        }
      }
    } catch {
      /* ignore */
    }
    syncAll();
    const watchdog = setInterval(syncAll, 1000);
    const scroller = stageEl.closest(".kb-wysiwyg-studio") || stageEl.parentElement;
    scroller?.addEventListener("scroll", syncActionset, { passive: true });
    const onDocVgpCapture = (ev: Event) => {
      const curBr = latestSimBridgeRef.current;
      if (!isHeroOnScreen() || isAnyRealVkmShowing()) return;
      const detail = (ev as CustomEvent).detail as Record<string, unknown> | undefined;
      const rawSrc = typeof detail?.source === "number" ? detail.source : undefined;
      if (rawSrc === 5 || rawSrc === 6) return;
      const b = Number(detail?.button);
      if ((b === PAD_BTN_BUMPER_LEFT || b === PAD_BTN_BUMPER_RIGHT) && curBr.simCands.length > 0) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (!tpInput) {
          onPadButton(
            ev.type === "vgp_onbuttondown",
            b,
            rawSrc,
            0,
            Boolean(detail?.is_repeat ?? detail?.bRepeat),
          );
        }
        return;
      }
      if (!curBr.isLiveVoiceReady) return;
      const mode = curBr.voiceShortcutMode ?? "off";
      if (mode === "off") return;
      if (
        (b === PAD_BTN_RSTICK_CLICK && (mode === "both" || mode === "r3")) ||
        ((b === PAD_BTN_BUMPER_LEFT || b === PAD_BTN_BUMPER_RIGHT) && chordTracker.isActive())
      ) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (!tpInput) {
          onPadButton(
            ev.type === "vgp_onbuttondown",
            b,
            rawSrc,
            0,
            Boolean(detail?.is_repeat ?? detail?.bRepeat),
          );
        }
      }
    };
    doc.addEventListener("vgp_onbuttondown", onDocVgpCapture, true);
    doc.addEventListener("vgp_onbuttonup", onDocVgpCapture, true);
    doc.addEventListener("visibilitychange", syncAll);

    const unreg = (h: any) => {
      try {
        if (typeof h?.Unregister === "function") h.Unregister();
        else if (typeof h?.unregister === "function") h.unregister();
      } catch {
        /* ignore */
      }
    };

    return () => {
      disposed = true;
      if (cursorRafId !== undefined && typeof win?.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(cursorRafId);
        cursorRafId = undefined;
      }
      clearInterval(watchdog);
      if (reopenTimer !== undefined) clearTimeout(reopenTimer);
      for (const fn of vkmUnsubs) fn();
      scroller?.removeEventListener("scroll", syncActionset);
      doc.removeEventListener("vgp_onbuttondown", onDocVgpCapture, true);
      doc.removeEventListener("vgp_onbuttonup", onDocVgpCapture, true);
      doc.removeEventListener("visibilitychange", syncAll);
      clearHandoff();
      clearXBtnTimers();
      clearBackspaceTimers("left");
      clearBackspaceTimers("right");
      clearVoiceHoldTimer("left");
      clearVoiceHoldTimer("right");
      if (chordTracker.isActive()) {
        latestSimBridgeRef.current.cancelStageVoice?.();
      }
      hidePadCursor("left");
      hidePadCursor("right");
      delete (panelEl as any).__kbSimTrackpad;
      setSoftTriggerLease("hero-sim", false, undefined, latestSimBridgeRef.current.simBridgeOwner);
      unsubSoftTrigger?.();
      softArb?.detach();
      unreg(subAnalog);
      unreg(subDown);
      unreg(subUp);
      try {
        if (!isAnyRealVkmShowing()) {
          tpInput?.EnableAnalogInputMessages?.(false);
          steamClientInput?.SetKeyboardActionset?.(false, false);
        }
        tpInput?.Destroy?.();
      } catch {
        /* ignore */
      }
    };
  }, []);

}
