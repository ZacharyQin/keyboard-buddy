import { Focusable, NavEntryPositionPreferences, TextField } from "@decky/ui";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from "react";
import { voiceCancel, voiceStart, voiceStop } from "../backend.ts";
import { kbApp } from "../effect/live.ts";
import { bindAppearanceRuntimeApp, unbindAppearanceRuntimeApp } from "./softTriggerBridge.ts";
import {
  applySimCaretEdit,
  computeSchemeACandidateWindow,
  readSimulatorClipboardText,
  resolveSimulatorPointerReleaseKey,
  SCHEME_A_MAX_CANDIDATE_POOL,
  shouldAllowSimSpaceCursorScrub,
  stepSchemeACandidatePage,
  stepSimulatorCompactSymbolKey,
} from "./sim-symbol-state.ts";
import { useSimulatorController } from "../effect/react.ts";
import { getLocale, t } from "../i18n.ts";
import { KeyboardFeedback, type FeedbackKey } from "../swipe/feedback.ts";
import { computeCornerResizeStep, computeTrackpadSpanRatio, type OskResizeCorner } from "../osk-core/index.ts";
import {
  isShuangpinEffectivelyActive,
  isShuangpinKeycapHintsEffectivelyActive,
  resolveShuangpinScheme,
} from "../oskState.ts";
import { lookupShuangpinKeycapHint, shouldUseCompactShuangpinHints } from "../shuangpin.ts";
import { isSteamVkmShowing } from "../osk-core/safety-contract.ts";
import {
  applyClampedDomCursorStep,
  SPACE_CURSOR_HOLD_MS,
  SpacebarCursorScrubber,
} from "../cursor/SpacebarCursorScrubber.ts";
import { VOICE_KEY_HOLD_MS } from "../voice/context-detector.ts";
import type {
  AppearanceConfig,
  OskAnchorPreset,
  ShuangpinSchemeId,
  VoiceHoldKeyId,
  VoicePhysicalShortcutId,
} from "../types.ts";
import { shouldUseCompactModifierIcons } from "./dom-stamper.ts";
import { SimKeyIcon } from "./SimKeyIcon.tsx";
import type { SimIconKind } from "./sim-layouts.ts";

const SIM_MOD_ICON_MAP: Readonly<Record<string, SimIconKind>> = {
  Backspace: "backspace",
  Enter: "enter",
  Shift: "shift",
  ShiftR: "shift",
  Tab: "tab",
  Caps: "caps",
  Paste: "paste",
};
import { VoiceBorderWaveformRenderer } from "../voice/voice-waveform.ts";
import {
  appendCommittedWord,
  BOTTOM_ANCHOR_HOTSPOTS,
  buildCompactRows,
  buildCompactSymbolRows,
  buildFullRows,
  type CompactSymbolPageId,
  SHIFT_SYMBOL_MAP,
  TOP_ANCHOR_HOTSPOTS,
} from "./sim-layouts.ts";
import {
  computeFloatingPlacement,
  computeSimStageVerticalMetrics,
  DRAGBAR_TAP_DEADZONE_PX,
  isGamescopeCursorParkWarp,
  isPureNativeStockConfig,
  resolveOskTheme,
  rgbaString,
  SIM_STAGE_TOP_HUD_PX,
  STEAM_SCREEN_H,
  STEAM_SCREEN_W,
} from "./themes.ts";
import { useSimulatedTrackpadBridge } from "./useSimulatedTrackpadBridge.ts";

export type VoiceStudioSpotlight =
  | "none"
  | "hold_globe"
  | "hold_emoji"
  | "phys_both"
  | "phys_l1_r1"
  | "phys_r3"
  | "wave_listening"
  | "wave_transcribing"
  | "wave_sweep"
  | "space_cursor";

export type VoiceStudioDemoMode = "idle" | "listening" | "transcribing" | "sweep" | "cycle";

export interface VoiceStudioStageProps {
  enabled: boolean;
  ready?: boolean;
  waveformEnabled: boolean;
  waveformOpacityPct: number;
  waveformScalePct?: number;
  waveformColor?: string;
  holdKey: VoiceHoldKeyId;
  physicalShortcut: VoicePhysicalShortcutId;
  spaceCursorEnabled: boolean;
  spotlight: VoiceStudioSpotlight;
  demoMode: VoiceStudioDemoMode;
  demoNonce: number;
}

function makeSimSpeechFrame(step: number): { level: number; bands: number[] } {
  const phase = step * 0.32;
  // Realistic conversational speech cadence: silent pause (0.00) -> soft onset -> accented syllable peak (0.94)
  const rawEnv = Math.sin(phase * 0.92) * 0.62 + Math.sin(phase * 1.95 + 0.6) * 0.38;
  const syllable = rawEnv <= -0.18 ? 0 : Math.min(0.96, Math.pow((rawEnv + 0.18) / 1.12, 1.15));
  const bands = Array.from({ length: 8 }, (_, idx) => {
    if (syllable <= 0.005) return 0;
    const formant = Math.sin(phase * (1.24 + idx * 0.21) + idx * 0.77);
    const harmonic = Math.cos(phase * (0.73 + idx * 0.16) - idx * 0.52);
    return Number(Math.max(0, Math.min(0.98, syllable * (0.62 + 0.24 * formant + 0.14 * harmonic))).toFixed(3));
  });
  return {
    level: Number(Math.max(0, Math.min(0.96, syllable)).toFixed(3)),
    bands,
  };
}

export function SimulatedOskPreview({
  cfg,
  trailEnabled = true,
  onLivePatch,
  voiceStudio,
}: {
  cfg: AppearanceConfig;
  trailEnabled?: boolean;
  physicalMm?: number;
  onLivePatch: (updates: Partial<AppearanceConfig>, flushImmediate?: boolean) => void;
  voiceStudio?: VoiceStudioStageProps;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const oskRef = useRef<HTMLDivElement | null>(null);
  const hudInputWrapRef = useRef<HTMLDivElement | null>(null);
  const fallbackVkRef = useRef<any>(null);
  const [realOskOpen, setRealOskOpen] = useState(false);
  const leftPadLayerRef = useRef<HTMLDivElement | null>(null);
  const rightPadLayerRef = useRef<HTMLDivElement | null>(null);
  const leftPadCursorRef = useRef<SVGSVGElement | null>(null);
  const rightPadCursorRef = useRef<SVGSVGElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 780, h: 252 });
  const [wpDataUrl, setWpDataUrl] = useState<string>("");

  const [isDraggingBar, setIsDraggingBar] = useState(false);
  const [simResizeMode, setSimResizeMode] = useState(false);
  const [isResizingCorner, setIsResizingCorner] = useState(false);
  const simResizeIdleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const simCornerOriginRef = useRef<{
    corner: OskResizeCorner;
    pointerId: number;
    startX: number;
    startY: number;
    latestX: number;
    latestY: number;
    scaleX: number;
    scaleY: number;
    startLeft: number;
    startBodyTop: number;
    startWidth: number;
    startWidthPct: number;
    startKeyHeightPx: number;
    keyGapPx: number;
    compactLayout: boolean;
    panelPadPx: number;
  } | null>(null);
  const dragOriginRef = useRef<{
    modality: "touch" | "mouse";
    pointerId: number;
    moved: boolean;
    latestX: number;
    latestY: number;
    vw: number;
    vh: number;
    startX: number;
    startY: number;
    startLeft: number;
    startBodyTop: number;
    minX: number;
    maxX: number;
    bodyMinY: number;
    bodyMaxY: number;
  } | null>(null);

  // 1:1 authentic bilingual IME simulation state (matches real SteamOS OSK + ibus/engine.py)
  const [simLang, setSimLang] = useState<"zh" | "en">("zh");
  const [simSpSemiActive, setSimSpSemiActive] = useState<boolean>(false);
  const [simSpHintsActive, setSimSpHintsActive] = useState<boolean>(false);
  const [simSpScheme, setSimSpScheme] = useState<ShuangpinSchemeId>("flypy");
  useEffect(() => {
    return kbApp.subscribeEffectiveState((st) => {
      const sc = resolveShuangpinScheme(st);
      const semi = Boolean(
        isShuangpinEffectivelyActive(st) && (sc === "ms" || sc === "sogou"),
      );
      setSimSpScheme(sc);
      setSimSpSemiActive(semi);
      setSimSpHintsActive(isShuangpinKeycapHintsEffectivelyActive(st));
    });
  }, []);
  const [shifted, setShifted] = useState(false);
  const [capsLocked, setCapsLocked] = useState(false);
  const [simSymPage, setSimSymPage] = useState<CompactSymbolPageId | null>(null);
  const [tapPinyin, setTapPinyin] = useState("");
  const [stagedWord, setStagedWord] = useState("");
  const [simPreedit, setSimPreedit] = useState("");
  const [simCands, setSimCands] = useState<string[]>([]);
  const [simCandOffset, setSimCandOffset] = useState(0);
  const [imeExpanded, setImeExpanded] = useState(false);
  const simCandStateRef = useRef<{
    simCands: string[];
    simCandOffset: number;
    imeExpanded: boolean;
  }>({
    simCands: [],
    simCandOffset: 0,
    imeExpanded: false,
  });
  simCandStateRef.current = { simCands, simCandOffset, imeExpanded };

  const simPageSize = imeExpanded ? 30 : 5;
  const clampedSimOffset =
    simCands.length > 0 ? Math.min(simCandOffset, Math.max(0, simCands.length - 1)) : 0;
  const visibleSimCands = simCands.slice(clampedSimOffset, clampedSimOffset + simPageSize);
  const canSimPagePrev = clampedSimOffset > 0;
  const canSimPageNext = clampedSimOffset + simPageSize < simCands.length;
  const leadingSimCand = visibleSimCands[0] || simCands[0] || "";
  const isLiveVoiceReady = Boolean(voiceStudio?.enabled && voiceStudio?.ready);
  const [typedText, setTypedText] = useState(() =>
    voiceStudio && !isLiveVoiceReady ? t("voiceStageSampleText") : "",
  );
  const [pressedTapKey, setPressedTapKey] = useState("");
  const [heldStageVoiceKey, setHeldStageVoiceKey] = useState("");
  const [isSimSpaceScrubbing, setIsSimSpaceScrubbing] = useState(false);
  const stageVoiceActiveRef = useRef(false);
  const stageVoiceHeldRef = useRef(false);
  const stageVoiceGenRef = useRef(0);
  const voiceRendererRef = useRef<VoiceBorderWaveformRenderer | null>(null);
  const voiceDemoSessionRef = useRef(100);
  const voiceDemoTimersRef = useRef<{
    intervalId: ReturnType<typeof setInterval> | null;
    timeoutIds: Array<ReturnType<typeof setTimeout>>;
  }>({ intervalId: null, timeoutIds: [] });
  const simVoiceHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const simVoiceHoldLatchedRef = useRef(false);
  const simVoiceCommitToggleRef = useRef(false);
  const simSpaceScrubberRef = useRef(new SpacebarCursorScrubber());
  const simSpaceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const simImeRowRef = useRef<HTMLDivElement | null>(null);
  const imeScrollDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startScrollX: number;
    startScrollY: number;
    moved: boolean;
  } | null>(null);

  const simAsync = useSimulatorController(kbApp);
  const simBridgeOwnerRef = useRef<object>({});
  const simSwipeEpochRef = useRef(0);
  const simPasteSeqRef = useRef(0);
  const lastSimClipboardRef = useRef("");
  const simMountedRef = useRef(true);
  const pendingCaretRef = useRef<number | null>(null);
  useEffect(() => {
    simMountedRef.current = true;
    const owner = simBridgeOwnerRef.current;
    bindAppearanceRuntimeApp(kbApp, owner);
    return () => {
      simMountedRef.current = false;
      simPasteSeqRef.current += 1;
      unbindAppearanceRuntimeApp(owner, kbApp, true);
    };
  }, []);
  useEffect(() => {
    const targetCaret = pendingCaretRef.current;
    if (targetCaret === null) return;
    pendingCaretRef.current = null;
    const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
    if (inputEl && typeof inputEl.setSelectionRange === "function") {
      try {
        inputEl.setSelectionRange(targetCaret, targetCaret, "none");
      } catch {
        /* ignore */
      }
    }
  }, [typedText]);
  const activeFeedbackRef = useRef<KeyboardFeedback | null>(null);

  const swipeSessionRef = useRef<{
    active: boolean;
    pointerId: number;
    startEpoch: number;
    claimed: boolean;
    startClientX: number;
    startClientY: number;
    maxDist: number;
    startKey: string;
    startKeyRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    clientPts: Array<{ x: number; y: number; t: number; seg: number }>;
    feedback?: KeyboardFeedback;
  } | null>(null);

  const clearVoiceDemoTimers = (resetToIdle = false) => {
    if (voiceDemoTimersRef.current.intervalId !== null) {
      clearInterval(voiceDemoTimersRef.current.intervalId);
      voiceDemoTimersRef.current.intervalId = null;
    }
    for (const tid of voiceDemoTimersRef.current.timeoutIds) {
      clearTimeout(tid);
    }
    voiceDemoTimersRef.current.timeoutIds = [];
    if (resetToIdle && voiceRendererRef.current) {
      voiceRendererRef.current.onVoiceEvent({ phase: "idle", sessionId: voiceDemoSessionRef.current }, true);
    }
  };

  // Dispose any active KeyboardFeedback SVG/style and simulated voice timers cleanly on unmount
  useEffect(() => {
    return () => {
      activeFeedbackRef.current?.dispose();
      activeFeedbackRef.current = null;
      if (simVoiceHoldTimerRef.current !== null) clearTimeout(simVoiceHoldTimerRef.current);
      if (simSpaceTimerRef.current !== null) clearTimeout(simSpaceTimerRef.current);
      if (simResizeIdleRef.current !== null) clearTimeout(simResizeIdleRef.current);
      stageVoiceHeldRef.current = false;
      if (stageVoiceActiveRef.current) {
        stageVoiceActiveRef.current = false;
        void voiceCancel().catch(() => {});
      }
      clearVoiceDemoTimers(false);
      voiceRendererRef.current?.dispose();
      voiceRendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isLiveVoiceReady) return;
    setTypedText((prev) => {
      if (
        prev === t("voiceStageSampleText") ||
        prev === t("voiceStageSampleCommit1") ||
        prev === t("voiceStageSampleCommit2")
      ) {
        return "";
      }
      return prev;
    });
  }, [isLiveVoiceReady]);

  const hasVoiceStudio = Boolean(voiceStudio);
  useEffect(() => {
    if (!hasVoiceStudio || !oskRef.current) {
      clearVoiceDemoTimers(false);
      voiceRendererRef.current?.dispose();
      voiceRendererRef.current = null;
      return;
    }
    const renderer = new VoiceBorderWaveformRenderer(() => {
      stageVoiceHeldRef.current = false;
      stageVoiceActiveRef.current = false;
      simVoiceHoldLatchedRef.current = false;
      setHeldStageVoiceKey("");
    });
    renderer.setOpacityPct(voiceStudio?.waveformOpacityPct ?? 38);
    renderer.setScalePct(voiceStudio?.waveformScalePct ?? 100);
    renderer.setColorHex(voiceStudio?.waveformColor);
    renderer.attachPanel(oskRef.current);
    voiceRendererRef.current = renderer;
    return () => {
      clearVoiceDemoTimers(false);
      renderer.dispose();
      if (voiceRendererRef.current === renderer) {
        voiceRendererRef.current = null;
      }
    };
  }, [hasVoiceStudio]);

  useEffect(() => {
    if (voiceStudio && voiceRendererRef.current) {
      voiceRendererRef.current.setOpacityPct(voiceStudio.waveformOpacityPct);
      voiceRendererRef.current.setScalePct(voiceStudio.waveformScalePct);
      voiceRendererRef.current.setColorHex(voiceStudio.waveformColor);
    }
  }, [voiceStudio?.waveformOpacityPct, voiceStudio?.waveformScalePct, voiceStudio?.waveformColor]);

  useEffect(() => {
    if (!hasVoiceStudio) return;
    const unsub = kbApp.subscribeVoiceState((evt) => {
      if (evt.telemetryOnly || (!evt.stageOnly && !stageVoiceActiveRef.current)) return;
      clearVoiceDemoTimers(false);
      voiceRendererRef.current?.onVoiceEvent(evt, Boolean(voiceStudio?.waveformEnabled));
      if (evt.phase === "committed") {
        stageVoiceActiveRef.current = false;
        setHeldStageVoiceKey("");
        if (evt.text) {
          setTypedText((prev) => appendCommittedWord(prev, evt.text!));
        }
      } else if (evt.phase === "idle" || evt.phase === "error") {
        stageVoiceActiveRef.current = false;
        setHeldStageVoiceKey("");
      }
    });
    return () => unsub();
  }, [hasVoiceStudio, voiceStudio?.waveformEnabled]);

  const issueStageVoiceStop = (genAtStop: number) => {
    void voiceStop()
      .then((res) => {
        if (stageVoiceHeldRef.current || stageVoiceGenRef.current !== genAtStop) return;
        const rec = res as unknown as Record<string, unknown> | undefined;
        if (!rec || !rec.ok || rec.stopping === false) {
          stageVoiceActiveRef.current = false;
          if (voiceRendererRef.current?.getPhase() === "listening") {
            voiceRendererRef.current.reset();
          }
        }
      })
      .catch(() => {
        if (!stageVoiceHeldRef.current && stageVoiceGenRef.current === genAtStop) {
          stageVoiceActiveRef.current = false;
          voiceRendererRef.current?.reset();
        }
      });
  };

  const startStageVoice = (source: string, heldKeyId = "") => {
    if (realOskOpen) return;
    clearVoiceDemoTimers(false);
    if (heldKeyId) setHeldStageVoiceKey(heldKeyId);
    const renderer = voiceRendererRef.current;
    if (isLiveVoiceReady) {
      if (stageVoiceHeldRef.current) return;
      const gen = (stageVoiceGenRef.current += 1);
      stageVoiceHeldRef.current = true;
      stageVoiceActiveRef.current = true;
      if (renderer && voiceStudio?.waveformEnabled) {
        renderer.onVoiceEvent(
          { phase: "listening", sessionId: 0, stageOnly: true, level: 0, bands: [0, 0, 0, 0, 0, 0, 0, 0] },
          true,
        );
      }
      void voiceStart(source, false, "prose")
        .then((res) => {
          if (stageVoiceGenRef.current !== gen) return;
          if (!res || !res.ok) {
            stageVoiceHeldRef.current = false;
            stageVoiceActiveRef.current = false;
            setHeldStageVoiceKey("");
            renderer?.onVoiceEvent(
              { phase: "error", sessionId: 0, stageOnly: true, error: res?.error || "Voice unavailable" },
              Boolean(voiceStudio?.waveformEnabled),
            );
            return;
          }
          if (!stageVoiceHeldRef.current) {
            issueStageVoiceStop(gen);
          }
        })
        .catch(() => {
          if (stageVoiceGenRef.current !== gen) return;
          stageVoiceHeldRef.current = false;
          stageVoiceActiveRef.current = false;
          setHeldStageVoiceKey("");
          renderer?.reset();
        });
      return;
    }
    if (renderer && voiceStudio?.waveformEnabled) {
      const sid = (voiceDemoSessionRef.current += 1);
      let step = 0;
      const first = makeSimSpeechFrame(step++);
      renderer.onVoiceEvent(
        { phase: "listening", sessionId: sid, level: first.level, bands: first.bands },
        true,
      );
      voiceDemoTimersRef.current.intervalId = setInterval(() => {
        const f = makeSimSpeechFrame(step++);
        renderer.onVoiceEvent(
          { phase: "listening", sessionId: sid, level: f.level, bands: f.bands },
          true,
        );
      }, 45);
    }
  };

  const stopStageVoice = () => {
    setHeldStageVoiceKey("");
    const wasHeld = stageVoiceHeldRef.current;
    stageVoiceHeldRef.current = false;
    if (wasHeld || stageVoiceActiveRef.current) {
      issueStageVoiceStop(stageVoiceGenRef.current);
      return;
    }
    clearVoiceDemoTimers(true);
    if (!isLiveVoiceReady) {
      const renderer = voiceRendererRef.current;
      const sid = voiceDemoSessionRef.current;
      const samplePhrase = t(
        simVoiceCommitToggleRef.current ? "voiceStageSampleCommit2" : "voiceStageSampleCommit1",
      );
      simVoiceCommitToggleRef.current = !simVoiceCommitToggleRef.current;
      if (renderer && voiceStudio?.waveformEnabled) {
        renderer.onVoiceEvent({ phase: "transcribing", sessionId: sid }, true);
        voiceDemoTimersRef.current.timeoutIds.push(
          setTimeout(() => {
            setTypedText((prev) => appendCommittedWord(prev, samplePhrase));
            renderer.onVoiceEvent(
              {
                phase: "committed",
                sessionId: sid,
                text: samplePhrase,
                bands: [0.72, 0.88, 0.94, 0.8, 0.86, 0.72, 0.62, 0.54],
              },
              true,
            );
          }, 340),
        );
      } else {
        setTypedText((prev) => appendCommittedWord(prev, samplePhrase));
      }
    }
  };

  const cancelStageVoice = () => {
    stageVoiceGenRef.current += 1;
    stageVoiceHeldRef.current = false;
    setHeldStageVoiceKey("");
    simVoiceHoldLatchedRef.current = false;
    if (stageVoiceActiveRef.current) {
      stageVoiceActiveRef.current = false;
      void voiceCancel().catch(() => {});
    }
    clearVoiceDemoTimers(true);
  };

  useEffect(() => {
    if (realOskOpen && (stageVoiceHeldRef.current || stageVoiceActiveRef.current || simVoiceHoldLatchedRef.current)) {
      cancelStageVoice();
    }
  }, [realOskOpen]);

  useEffect(() => {
    const renderer = voiceRendererRef.current;
    if (!voiceStudio || !renderer || simVoiceHoldLatchedRef.current || stageVoiceActiveRef.current) return;
    clearVoiceDemoTimers(false);
    const sid = (voiceDemoSessionRef.current += 1);

    if (!voiceStudio.waveformEnabled || voiceStudio.demoMode === "idle") {
      renderer.onVoiceEvent({ phase: "idle", sessionId: sid }, Boolean(voiceStudio.waveformEnabled));
      return;
    }

    const startListeningStream = () => {
      let step = 0;
      const first = makeSimSpeechFrame(step++);
      renderer.onVoiceEvent({ phase: "listening", sessionId: sid, level: first.level, bands: first.bands }, true);
      voiceDemoTimersRef.current.intervalId = setInterval(() => {
        const f = makeSimSpeechFrame(step++);
        renderer.onVoiceEvent({ phase: "listening", sessionId: sid, level: f.level, bands: f.bands }, true);
      }, 45);
    };

    if (voiceStudio.demoMode === "listening") {
      startListeningStream();
      voiceDemoTimersRef.current.timeoutIds.push(
        setTimeout(() => {
          clearVoiceDemoTimers(false);
          renderer.onVoiceEvent({ phase: "idle", sessionId: sid }, true);
        }, 2200),
      );
      return;
    }

    if (voiceStudio.demoMode === "transcribing") {
      renderer.onVoiceEvent({ phase: "transcribing", sessionId: sid }, true);
      voiceDemoTimersRef.current.timeoutIds.push(
        setTimeout(() => {
          renderer.onVoiceEvent({ phase: "idle", sessionId: sid }, true);
        }, 2000),
      );
      return;
    }

    if (voiceStudio.demoMode === "sweep") {
      renderer.onVoiceEvent(
        {
          phase: "committed",
          sessionId: sid,
          text: "demo",
          bands: [0.68, 0.84, 0.91, 0.76, 0.85, 0.72, 0.61, 0.54],
        },
        true,
      );
      return;
    }

    if (voiceStudio.demoMode === "cycle") {
      startListeningStream();
      voiceDemoTimersRef.current.timeoutIds.push(
        setTimeout(() => {
          if (voiceDemoTimersRef.current.intervalId !== null) {
            clearInterval(voiceDemoTimersRef.current.intervalId);
            voiceDemoTimersRef.current.intervalId = null;
          }
          renderer.onVoiceEvent({ phase: "transcribing", sessionId: sid }, true);
        }, 880),
        setTimeout(() => {
          renderer.onVoiceEvent(
            {
              phase: "committed",
              sessionId: sid,
              text: "demo",
              bands: [0.7, 0.86, 0.92, 0.78, 0.84, 0.7, 0.6, 0.52],
            },
            true,
          );
        }, 1340),
      );
    }
  }, [voiceStudio?.demoMode, voiceStudio?.demoNonce, voiceStudio?.waveformEnabled]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const win = el.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : undefined);
    const measure = () => {
      const cw = el.clientWidth;
      const vh = win?.innerHeight || 534;
      const baseH = Math.max(252, Math.min(440, vh - 282));
      if (cw > 80) {
        setStageSize((prev) => (prev.w === cw && prev.h === baseH ? prev : { w: cw, h: baseH }));
      }
    };
    measure();
    const RO = (win as any)?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : undefined);
    let ro: ResizeObserver | undefined;
    if (typeof RO === "function") {
      ro = new RO(measure);
      ro?.observe(el);
    }
    win?.addEventListener("resize", measure);
    const navEl = el.closest(".kb-page-frame")?.querySelector(".kb-page-nav");
    navEl?.addEventListener("transitionend", measure);
    return () => {
      ro?.disconnect();
      win?.removeEventListener("resize", measure);
      navEl?.removeEventListener("transitionend", measure);
    };
  }, []);

  useEffect(() => {
    simAsync.loadWallpaper(cfg.wallpaperId, cfg.enabled, setWpDataUrl);
  }, [simAsync, cfg.enabled, cfg.wallpaperId]);

  const resetSimImeScroll = () => {
    if (simImeRowRef.current) {
      simImeRowRef.current.scrollLeft = 0;
      simImeRowRef.current.scrollTop = 0;
    }
  };

  const pageSimCandidates = (dir: -1 | 1): boolean => {
    const cur = simCandStateRef.current;
    if (cur.simCands.length === 0) return false;
    const step = stepSchemeACandidatePage(cur.simCands, cur.simCandOffset, cur.imeExpanded, dir);
    if (!step.moved) return false;
    simCandStateRef.current = { ...cur, simCandOffset: step.nextOffset };
    setSimCandOffset(step.nextOffset);
    resetSimImeScroll();
    return true;
  };

  const toggleImeExpanded = () => {
    const cur = simCandStateRef.current;
    const anchoredOffset =
      cur.simCands.length > 0 ? Math.min(cur.simCandOffset, Math.max(0, cur.simCands.length - 1)) : 0;
    const nextExpanded = !cur.imeExpanded;
    simCandStateRef.current = {
      ...cur,
      simCandOffset: anchoredOffset,
      imeExpanded: nextExpanded,
    };
    setSimCandOffset(anchoredOffset);
    setImeExpanded(nextExpanded);
    resetSimImeScroll();
  };

  const resolvePendingPrimaryCommit = (): string => {
    if (simCands.length > 0 && (stagedWord || (simLang === "zh" && tapPinyin))) {
      return leadingSimCand;
    }
    if (stagedWord) return stagedWord;
    if (simLang === "zh" && tapPinyin) return tapPinyin;
    return "";
  };

  const clearActiveIme = () => {
    simCandStateRef.current = { simCands: [], simCandOffset: 0, imeExpanded: false };
    setTapPinyin("");
    setStagedWord("");
    setSimPreedit("");
    setSimCands([]);
    setSimCandOffset(0);
    setImeExpanded(false);
    resetSimImeScroll();
  };

  const queryTapPinyin = (nextPy: string) => {
    setStagedWord("");
    setTapPinyin(nextPy);
    setSimCandOffset(0);
    setImeExpanded(false);
    simCandStateRef.current = { ...simCandStateRef.current, simCandOffset: 0, imeExpanded: false };
    if (!nextPy) {
      simAsync.cancelTapPinyin();
      simCandStateRef.current = { simCands: [], simCandOffset: 0, imeExpanded: false };
      setSimPreedit("");
      setSimCands([]);
      return;
    }
    setSimPreedit(nextPy);
    simAsync.queryTapPinyin(nextPy, (res) => {
      if (res?.candidates?.length) {
        const nextCands = res.candidates.slice(0, SCHEME_A_MAX_CANDIDATE_POOL);
        simCandStateRef.current = { simCands: nextCands, simCandOffset: 0, imeExpanded: false };
        setSimPreedit(res.preedit || nextPy);
        setSimCands(nextCands);
        setSimCandOffset(0);
        setImeExpanded(false);
      } else {
        simCandStateRef.current = { simCands: [], simCandOffset: 0, imeExpanded: false };
        setSimCands([]);
        setSimCandOffset(0);
        setImeExpanded(false);
      }
    });
  };

  const toggleLanguage = () => {
    simAsync.cancelTapPinyin();
    const pending = resolvePendingPrimaryCommit();
    if (pending) {
      setTypedText((prev) => appendCommittedWord(prev, pending));
    }
    if (simLang === "zh") {
      setSimLang("en");
    } else {
      setSimLang("zh");
      setShifted(false);
      setCapsLocked(false);
    }
    clearActiveIme();
  };

  const commitCandidate = (cand: string) => {
    if (!cand) return;
    simAsync.cancelTapPinyin();
    setTypedText((prev) => appendCommittedWord(prev, cand));
    clearActiveIme();
  };

  const pureStock = isPureNativeStockConfig(cfg);
  const effCfg: AppearanceConfig = cfg.enabled
    ? cfg
    : {
        ...cfg,
        floating: false,
        compactLayout: false,
        widthPct: 100,
        keyHeightPx: 44,
        themeId: "native-compat",
        bgOpacity: 1,
        keyOpacity: 1,
        backdropBlurPx: 0,
        keyRadiusPx: 0,
        keyGapPx: 3,
        wallpaperId: "",
      };

  const theme = useMemo(() => resolveOskTheme(effCfg), [effCfg]);
  const effFloating = Boolean(cfg.enabled && effCfg.floating);
  const effCompact = Boolean(effFloating && effCfg.compactLayout);
  useEffect(() => {
    if (!effCompact && simSymPage !== null) {
      simSwipeEpochRef.current += 1;
      simPasteSeqRef.current += 1;
      (oskRef.current as any)?.__kbSimTrackpad?.releaseAllStagePresses?.();
      setSimSymPage(null);
    }
  }, [effCompact, simSymPage]);
  useEffect(() => {
    const stageEl = stageRef.current;
    const doc = stageEl?.ownerDocument || (typeof document !== "undefined" ? document : undefined);
    if (!doc) return;
    const captureStageCopy = (ev: ClipboardEvent) => {
      const fromData = ev.clipboardData?.getData?.("text/plain");
      if (typeof fromData === "string" && fromData.length > 0) {
        lastSimClipboardRef.current = fromData;
        return;
      }
      const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
      if (inputEl && typeof inputEl.selectionStart === "number" && typeof inputEl.selectionEnd === "number") {
        const s = Math.min(inputEl.selectionStart, inputEl.selectionEnd);
        const e = Math.max(inputEl.selectionStart, inputEl.selectionEnd);
        if (e > s) {
          lastSimClipboardRef.current = inputEl.value.slice(s, e);
        }
      }
    };
    doc.addEventListener("copy", captureStageCopy, true);
    doc.addEventListener("cut", captureStageCopy, true);
    return () => {
      doc.removeEventListener("copy", captureStageCopy, true);
      doc.removeEventListener("cut", captureStageCopy, true);
    };
  }, []);
  const effWidthPct = effFloating ? effCfg.widthPct : 100;
  const effKeyHeightPx = effFloating ? effCfg.keyHeightPx : 44;
  const effKeyGapPx = effFloating ? effCfg.keyGapPx : 3;
  const pasteLabel = getLocale() === "en" ? "Paste" : "粘贴";
  const rows = useMemo(
    () =>
      effCompact
        ? simSymPage
          ? buildCompactSymbolRows(simSymPage, pasteLabel)
          : buildCompactRows(simLang, simSpSemiActive)
        : buildFullRows(simLang, pasteLabel),
    [effCompact, simSymPage, simLang, simSpSemiActive, pasteLabel],
  );

  // Conditional .Row_IME mounting: 5-row keyboard at rest, grows UPWARD only when preedit/candidates exist (0px key shift!)
  const hasActiveIme = Boolean(simPreedit || simCands.length > 0);
  useEffect(() => {
    resetSimImeScroll();
  }, [simPreedit, simCands, clampedSimOffset]);


  const stageTopHud = SIM_STAGE_TOP_HUD_PX;
  const imeRowBaseH = Math.max(25, Math.min(33, Math.round(effKeyHeightPx * 0.66)));
  const imeBottomGapBase = pureStock ? 0 : effFloating ? 5 : 3;
  const row0BaseH = effCompact ? Math.round(effKeyHeightPx * 0.96) : effKeyHeightPx;
  const panelPadBase = pureStock || !effFloating ? 2.5 : 5;
  const keysBodyBaseH =
    panelPadBase * 2 +
    (row0BaseH + effKeyGapPx) +
    4 * (effKeyHeightPx + effKeyGapPx);
  const totalWithImeBaseH = keysBodyBaseH + (imeRowBaseH + effKeyGapPx + imeBottomGapBase);

  const vertMetrics = computeSimStageVerticalMetrics({
    stageW: stageSize.w,
    stageH: stageSize.h,
    floating: effFloating,
    isVoiceStage: Boolean(voiceStudio),
    dragBarEnabled: Boolean(effCfg.dragBarEnabled),
    compactLayout: effCompact,
    pureStock: pureStock || !effFloating,
    keyHeightPx: effKeyHeightPx,
    keyGapPx: effKeyGapPx,
    totalWithImeBaseH,
  });

  const {
    unitScale,
    effectiveStageH,
    simKeyH,
    simRow0H,
    simGap,
    simPanelPad,
    simKeysBodyH,
    minSimPanelTop,
    bodyMinY,
    bodyMaxY,
  } = vertMetrics;

  const simPanelW = Math.max(
    120,
    Math.round(STEAM_SCREEN_W * ((effFloating ? effWidthPct : 100) / 100) * unitScale),
  );
  const simImeH = Math.max(11, Number((imeRowBaseH * unitScale).toFixed(1)));
  const simImeBottomGap = pureStock ? 0 : Math.max(1, Math.round(imeBottomGapBase * unitScale));
  const simPad = Number((simGap * 0.5).toFixed(2));
  const simRadius = pureStock ? 0 : Math.max(0, Number((effCfg.keyRadiusPx * unitScale).toFixed(1)));

  const simPreeditLipH = simPreedit ? Math.max(9, Math.round(13 * unitScale)) : 0;
  const simImeTotalH = Math.round(simPreeditLipH + simImeH + simGap + simImeBottomGap);
  const simActualPanelH = simKeysBodyH + (hasActiveIme ? simImeTotalH : 0);
  useEffect(() => {
    (oskRef.current as any)?.__kbSimTrackpad?.reprojectActivePads?.();
  }, [hasActiveIme, simPreeditLipH, imeExpanded, clampedSimOffset]);

  const activeAnchor: OskAnchorPreset = effCfg.anchor;
  const activeCustomX = effCfg.customX;
  const activeCustomY = effCfg.customY;

  const simEdgeMargin = effFloating ? 8 : 0;
  const minX = Math.min(simEdgeMargin, Math.max(0, Math.round((stageSize.w - simPanelW) * 0.5)));
  const maxX = Math.max(minX, stageSize.w - simPanelW - simEdgeMargin);

  const hasPhysSpotlight = Boolean(
    voiceStudio &&
      (voiceStudio.spotlight === "phys_both" ||
        voiceStudio.spotlight === "phys_l1_r1" ||
        voiceStudio.spotlight === "phys_r3"),
  );
  const voiceBaseTopHeadroom = hasPhysSpotlight ? 34 : effFloating ? 14 : 10;
  const voiceTopHeadroom = hasActiveIme
    ? Math.max(voiceBaseTopHeadroom, simImeTotalH + 8)
    : voiceBaseTopHeadroom;
  const voiceBottomPad = effFloating ? 8 : 0;
  const voiceStageHeightPx = stageTopHud + voiceTopHeadroom + simKeysBodyH + voiceBottomPad;

  const dockedCenteredLeft = Math.max(0, Math.round((stageSize.w - simPanelW) * 0.5));
  let simLeft = dockedCenteredLeft;
  let baseBodySimTop = bodyMaxY;
  if (voiceStudio) {
    simLeft = dockedCenteredLeft;
    baseBodySimTop = stageTopHud + voiceTopHeadroom;
  } else if (effFloating) {
    const virt = computeFloatingPlacement({
      viewportWidth: STEAM_SCREEN_W,
      viewportHeight: STEAM_SCREEN_H,
      panelHeight: keysBodyBaseH,
      widthPct: effWidthPct,
      anchor: activeAnchor,
      customX: activeCustomX,
      customY: activeCustomY,
    });
    const nx = activeAnchor === "custom" ? activeCustomX : virt.normX;
    const ny = activeAnchor === "custom" ? activeCustomY : virt.normY;
    simLeft = Math.round(minX + nx * (maxX - minX));
    baseBodySimTop = Math.round(bodyMinY + ny * (bodyMaxY - bodyMinY));
  }
  const neededWithImeH = effFloating
    ? minSimPanelTop + simActualPanelH + 6
    : SIM_STAGE_TOP_HUD_PX + 4 + simActualPanelH;
  const appearanceStageHeightPx = Math.max(effectiveStageH, neededWithImeH);

  const simTop = voiceStudio
    ? voiceStageHeightPx - voiceBottomPad - simActualPanelH
    : effFloating
      ? Math.max(
          minSimPanelTop,
          Math.min(
            appearanceStageHeightPx - simActualPanelH - 2,
            baseBodySimTop - (hasActiveIme ? simImeTotalH : 0),
          ),
        )
      : appearanceStageHeightPx - simActualPanelH;

  const hasWallpaper = Boolean(cfg.enabled && !pureStock && wpDataUrl);
  const scrimAlpha = pureStock ? 1 : hasWallpaper ? effCfg.wallpaperScrim : effCfg.bgOpacity;
  const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;
  const keyAlpha = pureStock ? 1 : effCfg.keyOpacity;
  const keyFill = rgbaString(theme.keyRgb, keyAlpha);
  const metaKeyFill = rgbaString(theme.metaKeyRgb, pureStock ? 1 : Math.min(1, keyAlpha + 0.04));
  const pointerKeyFill = rgbaString(theme.accentRgb, Math.max(0.18, effCfg.pointerOpacity * 0.85));

  const flatStockKeys =
    pureStock ||
    (theme.respectNativeColors && effCfg.keyRadiusPx === 0 && !hasWallpaper && keyAlpha >= 0.98);
  const keyBorderAlpha = Number(Math.max(0.11, Math.min(0.32, 0.1 + keyAlpha * 0.14)).toFixed(3));
  const keyBorder = flatStockKeys ? "transparent" : `rgba(255, 255, 255, ${keyBorderAlpha})`;
  const keyShadow = flatStockKeys
    ? "none"
    : "inset 0 1px 0 rgba(255,255,255,0.14), 0 1px 2px rgba(0,0,0,0.32)";

  const imeBaseRgb: [number, number, number] = theme.keyRgb;
  const imePillAlpha = pureStock
    ? 1
    : Number(Math.max(0.05, Math.min(0.96, keyAlpha * (0.24 + 0.74 * scrimAlpha))).toFixed(3));
  const imePillFill = rgbaString(imeBaseRgb, imePillAlpha);
  const imePrimaryBorder = flatStockKeys
    ? "transparent"
    : rgbaString(theme.accentRgb, Math.max(0.32, imePillAlpha * 0.8));

  const baseMainFont = Math.max(11.6, Math.min(16.2, 8.8 + effWidthPct * 0.052 + (effKeyHeightPx - 40) * 0.13));
  const simKeyFontPx = Math.max(8.2, Number((baseMainFont * unitScale).toFixed(1)));
  const simNumFontPx = Math.max(7.8, Number(((baseMainFont - 0.8) * unitScale).toFixed(1)));
  const simSubFontPx = Math.max(6.2, Number((baseMainFont * 0.64 * unitScale).toFixed(1)));
  const baseSpSubFont = Math.max(7.4, Math.min(9.6, 6.2 + effWidthPct * 0.024 + Math.max(0, effKeyHeightPx - 30) * 0.07));
  const simSpSubFontPx = Math.max(5.5, Number((baseSpSubFont * unitScale).toFixed(1)));
  const simSpInitFontPx = Math.max(5.2, Number(((baseSpSubFont - 0.4) * unitScale).toFixed(1)));
  const simSpCompact = shouldUseCompactShuangpinHints(effWidthPct, effCompact, effCompact && simSpSemiActive);
  const simModIcons = shouldUseCompactModifierIcons(effFloating, effWidthPct, effKeyHeightPx, effCompact);
  const simModFontPx = Math.max(7.0, Number((baseMainFont * 0.76 * unitScale).toFixed(1)));
  const simIconPx = Math.max(11, Math.round(baseMainFont * 1.14 * unitScale));

  const baseImeFont = Math.max(11.2, Math.min(15.0, 8.6 + effWidthPct * 0.062));
  const simImeFontPx = Math.max(8.0, Number((baseImeFont * unitScale).toFixed(1)));
  const simPreeditFontPx = Math.max(7.2, Number(((baseImeFont - 1.5) * unitScale).toFixed(1)));
  const imeRightGuardCss = pureStock ? "0%" : effCompact ? "14.5%" : effFloating ? "8.5%" : "6.5%";

  const isUpper = shifted || capsLocked;

  const computeNormFromPointer = (clientX: number, clientY: number) => {
    const orig = dragOriginRef.current;
    if (!orig) return null;
    const nextL = Math.max(orig.minX, Math.min(orig.maxX, orig.startLeft + (clientX - orig.startX)));
    const nextBodyT = Math.max(orig.bodyMinY, Math.min(orig.bodyMaxY, orig.startBodyTop + (clientY - orig.startY)));
    const nx = Number(Math.max(0, Math.min(1, (nextL - orig.minX) / Math.max(1, orig.maxX - orig.minX))).toFixed(4));
    const ny = Number(
      Math.max(0, Math.min(1, (nextBodyT - orig.bodyMinY) / Math.max(1, orig.bodyMaxY - orig.bodyMinY))).toFixed(4),
    );
    return { x: nx, y: ny };
  };

  const acceptSimDragPointer = (pointerType: string, pointerId: number, clientX: number, clientY: number) => {
    const orig = dragOriginRef.current;
    if (!orig) return false;
    if (orig.modality === "touch") {
      if (pointerType === "mouse") return false;
      if (pointerId !== orig.pointerId) return false;
      return true;
    }
    if (pointerType !== "mouse") return false;
    if (isGamescopeCursorParkWarp(clientX, clientY, orig.latestX, orig.latestY, orig.vw, orig.vh)) return false;
    return true;
  };

  const armSimResizeIdle = (open: boolean) => {
    if (simResizeIdleRef.current !== null) {
      clearTimeout(simResizeIdleRef.current);
      simResizeIdleRef.current = null;
    }
    setSimResizeMode(open);
    if (open) {
      simResizeIdleRef.current = setTimeout(() => {
        if (!simCornerOriginRef.current) setSimResizeMode(false);
      }, 2200);
    }
  };

  useEffect(() => {
    if (!effFloating && simResizeMode) {
      armSimResizeIdle(false);
    }
  }, [effFloating]);

  const computeSimCornerStepFromClient = (clientX: number, clientY: number) => {
    const orig = simCornerOriginRef.current;
    if (!orig) return null;
    return computeCornerResizeStep({
      corner: orig.corner,
      viewportWidth: STEAM_SCREEN_W,
      viewportHeight: STEAM_SCREEN_H,
      startLeft: orig.startLeft,
      startBodyTop: orig.startBodyTop,
      startWidth: orig.startWidth,
      startWidthPct: orig.startWidthPct,
      startKeyHeightPx: orig.startKeyHeightPx,
      dx: (clientX - orig.startX) / orig.scaleX,
      dy: (clientY - orig.startY) / orig.scaleY,
      keyGapPx: orig.keyGapPx,
      compactLayout: orig.compactLayout,
      panelPadPx: orig.panelPadPx,
    });
  };

  const onSimCornerDown = (corner: OskResizeCorner, e: ReactPointerEvent<HTMLDivElement>) => {
    if (!effFloating || !simResizeMode) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (simResizeIdleRef.current !== null) {
      clearTimeout(simResizeIdleRef.current);
      simResizeIdleRef.current = null;
    }
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
    const virtStart = computeFloatingPlacement({
      viewportWidth: STEAM_SCREEN_W,
      viewportHeight: STEAM_SCREEN_H,
      panelHeight: keysBodyBaseH,
      widthPct: effWidthPct,
      anchor: activeAnchor,
      customX: activeCustomX,
      customY: activeCustomY,
    });
    simCornerOriginRef.current = {
      corner,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      latestX: e.clientX,
      latestY: e.clientY,
      scaleX: Math.max(0.25, unitScale),
      scaleY: Math.max(0.25, unitScale),
      startLeft: virtStart.left,
      startBodyTop: virtStart.top,
      startWidth: virtStart.targetWidth,
      startWidthPct: effWidthPct,
      startKeyHeightPx: effKeyHeightPx,
      keyGapPx: effKeyGapPx,
      compactLayout: effCompact,
      panelPadPx: panelPadBase,
    };
    setIsResizingCorner(true);
  };

  useEffect(() => {
    if (!isResizingCorner) return;
    const win = stageRef.current?.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : undefined);
    if (!win) return;
    const onMove = (ev: PointerEvent) => {
      const orig = simCornerOriginRef.current;
      if (!orig || ev.pointerId !== orig.pointerId) return;
      orig.latestX = ev.clientX;
      orig.latestY = ev.clientY;
      const step = computeSimCornerStepFromClient(ev.clientX, ev.clientY);
      if (step) {
        onLivePatch(
          {
            widthPct: step.widthPct,
            scale: step.scale,
            keyHeightPx: step.keyHeightPx,
            anchor: "custom",
            layoutPreset: "custom",
            customX: step.customX,
            customY: step.customY,
          },
          false,
        );
      }
    };
    const onUp = (ev: PointerEvent) => {
      const orig = simCornerOriginRef.current;
      if (!orig || ev.pointerId !== orig.pointerId) return;
      const step = computeSimCornerStepFromClient(orig.latestX, orig.latestY);
      simCornerOriginRef.current = null;
      setIsResizingCorner(false);
      if (step) {
        onLivePatch(
          {
            widthPct: step.widthPct,
            scale: step.scale,
            keyHeightPx: step.keyHeightPx,
            anchor: "custom",
            layoutPreset: "custom",
            customX: step.customX,
            customY: step.customY,
          },
          true,
        );
      }
      armSimResizeIdle(true);
    };
    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("pointerup", onUp, true);
    win.addEventListener("pointercancel", onUp, true);
    return () => {
      win.removeEventListener("pointermove", onMove, true);
      win.removeEventListener("pointerup", onUp, true);
      win.removeEventListener("pointercancel", onUp, true);
    };
  }, [isResizingCorner]);

  const onDragBarDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!effFloating) return;
    if ((e.target as HTMLElement | null)?.closest?.(".kb-sim-resize-btn")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const win = e.currentTarget.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : undefined);
    const vw = win?.innerWidth || 854;
    const vh = win?.innerHeight || 534;
    if (e.pointerType === "mouse" && e.clientX >= vw - 3 && e.clientY >= vh - 3) return;
    if (e.pointerType !== "mouse") {
      try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
    }
    dragOriginRef.current = {
      modality: e.pointerType === "mouse" ? "mouse" : "touch",
      pointerId: e.pointerId,
      moved: false,
      latestX: e.clientX,
      latestY: e.clientY,
      vw,
      vh,
      startX: e.clientX,
      startY: e.clientY,
      startLeft: simLeft,
      startBodyTop: baseBodySimTop,
      minX,
      maxX,
      bodyMinY,
      bodyMaxY,
    };
    setIsDraggingBar(true);
  };

  const handleSimDragMove = (pointerType: string, pointerId: number, clientX: number, clientY: number) => {
    const orig = dragOriginRef.current;
    if (!orig || !acceptSimDragPointer(pointerType, pointerId, clientX, clientY)) return;
    if (!orig.moved) {
      if (Math.hypot(clientX - orig.startX, clientY - orig.startY) < DRAGBAR_TAP_DEADZONE_PX) return;
      orig.moved = true;
    }
    orig.latestX = clientX;
    orig.latestY = clientY;
    const next = computeNormFromPointer(clientX, clientY);
    if (next) onLivePatch({ anchor: "custom", customX: next.x, customY: next.y }, false);
  };

  const handleSimDragEnd = (pointerType: string, pointerId: number) => {
    const orig = dragOriginRef.current;
    if (!orig) return;
    if (orig.modality === "touch" && (pointerType === "mouse" || pointerId !== orig.pointerId)) return;
    if (orig.modality === "mouse" && pointerType !== "mouse") return;
    const finalPos = orig.moved ? computeNormFromPointer(orig.latestX, orig.latestY) : null;
    dragOriginRef.current = null;
    if (finalPos) {
      onLivePatch({ anchor: "custom", customX: finalPos.x, customY: finalPos.y }, true);
    }
    setIsDraggingBar(false);
  };

  const onDragBarMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    handleSimDragMove(e.pointerType, e.pointerId, e.clientX, e.clientY);
  };

  const onDragBarUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    handleSimDragEnd(e.pointerType, e.pointerId);
  };

  useEffect(() => {
    if (!isDraggingBar) return;
    const win = stageRef.current?.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : undefined);
    if (!win) return;
    const onWinMove = (ev: PointerEvent) => {
      handleSimDragMove(ev.pointerType, ev.pointerId, ev.clientX, ev.clientY);
    };
    const onWinUp = (ev: PointerEvent) => {
      handleSimDragEnd(ev.pointerType, ev.pointerId);
    };
    win.addEventListener("pointermove", onWinMove, true);
    win.addEventListener("pointerup", onWinUp, true);
    win.addEventListener("pointercancel", onWinUp, true);
    return () => {
      win.removeEventListener("pointermove", onWinMove, true);
      win.removeEventListener("pointerup", onWinUp, true);
      win.removeEventListener("pointercancel", onWinUp, true);
    };
  }, [isDraggingBar]);

  const hitSimTargetAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
    const panelEl = oskRef.current;
    if (!panelEl) return null;
    const doc = panelEl.ownerDocument || document;
    const allSel = "[data-sim-ime-expand], [data-sim-ime-pager], [data-sim-cand-idx], [data-sim-key]";
    const imeOnlySel = "[data-sim-ime-expand], [data-sim-ime-pager], [data-sim-cand-idx]";
    const expandedNow = simCandStateRef.current.imeExpanded;
    if (typeof doc.elementsFromPoint === "function") {
      for (const el of doc.elementsFromPoint(clientX, clientY)) {
        const targetNode = (el as HTMLElement)?.closest?.(
          expandedNow ? imeOnlySel : allSel,
        ) as HTMLElement | null;
        if (targetNode && panelEl.contains(targetNode)) {
          return targetNode;
        }
        if (expandedNow && (el as HTMLElement)?.closest?.(".kb-sim-ime-row.is-expanded")) {
          return null;
        }
      }
    }
    const expRow = expandedNow ? simImeRowRef.current : null;
    const expRect = expRow ? expRow.getBoundingClientRect() : null;
    const inExpOverlay = Boolean(
      expRect &&
        expRect.width > 0 &&
        expRect.height > 0 &&
        clientX >= expRect.left &&
        clientX <= expRect.right &&
        clientY >= expRect.top &&
        clientY <= expRect.bottom,
    );
    for (const node of Array.from(panelEl.querySelectorAll<HTMLElement>(inExpOverlay ? imeOnlySel : allSel))) {
      const r = node.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return node;
      }
    }
    return null;
  };

  const hitKeyNodeAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
    const target = hitSimTargetAtPoint(clientX, clientY);
    return target?.hasAttribute("data-sim-key") ? target : null;
  };

  const collectAlphaFeedbackKeys = (panelEl: HTMLElement): FeedbackKey[] => {
    if (simSymPage !== null) return [];
    const out: FeedbackKey[] = [];
    for (const node of Array.from(panelEl.querySelectorAll<HTMLElement>("[data-sim-key]"))) {
      const k = node.getAttribute("data-sim-key") || "";
      const isShuangpinSemiFinal =
      k === ";" &&
      simLang === "zh" &&
      !isUpper &&
      simSpSemiActive &&
      !stagedWord &&
      tapPinyin.replace(/'/g, "").length % 2 === 1;

    if (/^[a-z]$/.test(k) || isShuangpinSemiFinal) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          out.push({
            element: node,
            rect: { x: r.left, y: r.top, width: r.width, height: r.height },
          });
        }
      }
    }
    return out;
  };

  const abortSimSpaceScrubber = () => {
    if (simSpaceTimerRef.current !== null) {
      clearTimeout(simSpaceTimerRef.current);
      simSpaceTimerRef.current = null;
    }
    if (simSpaceScrubberRef.current.isActive()) {
      simSpaceScrubberRef.current.end();
      setIsSimSpaceScrubbing(false);
    }
  };

  const applySimDirectCaretDelta = (backspaces: number, insertText: string) => {
    const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
    const selS =
      inputEl && typeof inputEl.selectionStart === "number" ? inputEl.selectionStart : typedText.length;
    const selE =
      inputEl && typeof inputEl.selectionEnd === "number" ? inputEl.selectionEnd : selS;
    const edited = applySimCaretEdit(typedText, selS, selE, backspaces, insertText);
    pendingCaretRef.current = edited.caret;
    setTypedText(edited.typedText);
  };

  const handleSingleKeyTap = (k: string) => {
    if (!k) return;
    const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
    const curSelStart =
      inputEl && typeof inputEl.selectionStart === "number" ? inputEl.selectionStart : typedText.length;
    const curSelEnd =
      inputEl && typeof inputEl.selectionEnd === "number" ? inputEl.selectionEnd : curSelStart;

    const symStep = stepSimulatorCompactSymbolKey(
      {
        simSymPage,
        typedText,
        selectionStart: curSelStart,
        selectionEnd: curSelEnd,
        tapPinyin,
        stagedWord,
        simPreedit,
        simCands,
        imeExpanded,
        shifted,
        swipeEpoch: simSwipeEpochRef.current,
      },
      k,
      rows,
      { inputEl },
    );

    const runAsyncSimulatorPaste = (expectedSymPage: CompactSymbolPageId | null) => {
      const pasteEpoch = simSwipeEpochRef.current;
      const pasteSeq = (simPasteSeqRef.current += 1);
      const doc = oskRef.current?.ownerDocument || (typeof document !== "undefined" ? document : null);
      void readSimulatorClipboardText(doc, lastSimClipboardRef.current).then((clipText) => {
        if (
          !simMountedRef.current ||
          pasteSeq !== simPasteSeqRef.current ||
          pasteEpoch !== simSwipeEpochRef.current ||
          latestSimBridgeRef.current.simSymPage !== expectedSymPage ||
          !clipText
        ) {
          return;
        }
        const liveInput = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
        setTypedText((prev) => {
          const s = liveInput && typeof liveInput.selectionStart === "number" ? liveInput.selectionStart : prev.length;
          const e = liveInput && typeof liveInput.selectionEnd === "number" ? liveInput.selectionEnd : s;
          const edited = applySimCaretEdit(prev, s, e, 0, clipText);
          pendingCaretRef.current = edited.caret;
          return edited.typedText;
        });
      });
    };

    if (symStep.handled) {
      if (symStep.abortedSpaceScrub) {
        abortSimSpaceScrubber();
      }
      const pageTransitioned = symStep.next.simSymPage !== simSymPage;
      if ((pageTransitioned || k === "Close") && swipeSessionRef.current) {
        swipeSessionRef.current.feedback?.finish("canceled");
        swipeSessionRef.current = null;
      }
      if (pageTransitioned || k === "Close") {
        simPasteSeqRef.current += 1;
        (oskRef.current as any)?.__kbSimTrackpad?.releaseAllStagePresses?.();
      }
      if (symStep.canceledTapPinyin) {
        simAsync.cancelTapPinyin();
      }
      if (symStep.canceledSwipePreview) {
        simSwipeEpochRef.current = symStep.next.swipeEpoch;
        simAsync.cancelSwipePreview();
      }
      if (symStep.next.imeExpanded !== imeExpanded) {
        setImeExpanded(symStep.next.imeExpanded);
      }
      if (symStep.next.shifted !== shifted) {
        setShifted(symStep.next.shifted);
      }
      if (pageTransitioned) {
        setSimSymPage(symStep.next.simSymPage);
      }
      if (
        symStep.next.tapPinyin !== tapPinyin ||
        symStep.next.stagedWord !== stagedWord ||
        symStep.next.simPreedit !== simPreedit ||
        symStep.next.simCands.length !== simCands.length
      ) {
        const nextSimCands = [...symStep.next.simCands];
        const nextOffset = nextSimCands.length === 0 ? 0 : simCandOffset;
        simCandStateRef.current = {
          simCands: nextSimCands,
          simCandOffset: nextOffset,
          imeExpanded: symStep.next.imeExpanded,
        };
        setTapPinyin(symStep.next.tapPinyin);
        setStagedWord(symStep.next.stagedWord);
        setSimPreedit(symStep.next.simPreedit);
        setSimCands(nextSimCands);
        if (nextSimCands.length === 0) {
          setSimCandOffset(0);
        }
      }
      if (symStep.next.typedText !== typedText) {
        pendingCaretRef.current = symStep.next.selectionStart;
        setTypedText(symStep.next.typedText);
      }
      if (symStep.needsAsyncClipboardRead) {
        runAsyncSimulatorPaste(symStep.next.simSymPage);
      }
      return;
    }
    if (k === "Globe") {
      toggleLanguage();
      return;
    }
    if (k === "Shift" || k === "ShiftR") {
      setShifted((prev) => !prev);
      return;
    }
    if (k === "Caps") {
      setCapsLocked((prev) => !prev);
      setShifted(false);
      return;
    }
    if (k === "Backspace") {
      if (stagedWord) {
        // Cancel pending swipe word in 1 tap (exact ibus/engine.py cancel_pending behavior!)
        clearActiveIme();
      } else if (simLang === "zh" && tapPinyin) {
        queryTapPinyin(tapPinyin.slice(0, -1));
      } else {
        applySimDirectCaretDelta(1, "");
        clearActiveIme();
      }
      return;
    }
    if (k === "PageUp") {
      pageSimCandidates(-1);
      return;
    }
    if (k === "PageDown") {
      pageSimCandidates(1);
      return;
    }
    if (k === " ") {
      const pendingPrimary = resolvePendingPrimaryCommit();
      if (pendingPrimary) {
        commitCandidate(pendingPrimary);
      } else if (simCands.length > 0 && leadingSimCand) {
        commitCandidate(leadingSimCand);
      } else {
        applySimDirectCaretDelta(0, " ");
      }
      return;
    }
    if (k === "Enter") {
      if (stagedWord) {
        commitCandidate(leadingSimCand || stagedWord);
      } else if (simLang === "zh" && tapPinyin) {
        simAsync.cancelTapPinyin();
        setTypedText((prev) => appendCommittedWord(prev, tapPinyin));
        clearActiveIme();
      }
      return;
    }
    if (k === "Left" || k === "Right") {
      const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
      if (inputEl) {
        applyClampedDomCursorStep(inputEl, k === "Left" ? -1 : 1, false);
      }
      return;
    }
    if (k === "Close" || k === "Paste") {
      if (stagedWord || tapPinyin || simPreedit || simCands.length > 0) {
        simAsync.cancelTapPinyin();
        simSwipeEpochRef.current += 1;
        simAsync.cancelSwipePreview();
        clearActiveIme();
      }
      if (k === "Paste") {
        runAsyncSimulatorPaste(null);
      } else {
        simPasteSeqRef.current += 1;
        (oskRef.current as any)?.__kbSimTrackpad?.releaseAllStagePresses?.();
      }
      return;
    }
    if (k === "Tab" || k === "Sym") {
      return;
    }

    if (/^[a-z]$/.test(k)) {
      if (simLang === "zh" && !isUpper) {
        if (stagedWord) {
          const toCommit = leadingSimCand || stagedWord;
          setTypedText((prev) => appendCommittedWord(prev, toCommit));
          setStagedWord("");
        }
        queryTapPinyin(((stagedWord ? "" : tapPinyin) + k).slice(0, 24));
      } else {
        const ch = isUpper ? k.toUpperCase() : k;
        const flushed = stagedWord ? leadingSimCand || stagedWord : "";
        clearActiveIme();
        setTypedText((prev) => (appendCommittedWord(prev, flushed) + ch).slice(-36));
        if (shifted) setShifted(false);
      }
      return;
    }

    if (k.length === 1) {
      const hasComposingCands = Boolean(
        (stagedWord || (simLang === "zh" && tapPinyin) || simCands.length > 0) && !shifted,
      );
      if (hasComposingCands && /^[1-5]$/.test(k)) {
        const idx = Number(k) - 1;
        if (visibleSimCands[idx]) {
          commitCandidate(visibleSimCands[idx]);
          return;
        }
      }
      if (hasComposingCands && simCands.length > 0 && (k === "-" || k === "=")) {
        pageSimCandidates(k === "-" ? -1 : 1);
        return;
      }
      const keyDef = rows.flat().find((item) => item.id === k);
      const baseGlyph = keyDef?.label || k;
      const outChar =
        !simSymPage && shifted && (keyDef?.subLabel || SHIFT_SYMBOL_MAP[baseGlyph] || SHIFT_SYMBOL_MAP[k])
          ? (keyDef?.subLabel || SHIFT_SYMBOL_MAP[baseGlyph] || SHIFT_SYMBOL_MAP[k])
          : baseGlyph;

      const pending = resolvePendingPrimaryCommit();
      simAsync.cancelTapPinyin();
      clearActiveIme();
      setTypedText((prev) => (appendCommittedWord(prev, pending) + outChar).slice(-36));
      if (shifted) setShifted(false);
    }
  };

  const configuredHoldSimKey =
    !voiceStudio || !voiceStudio.enabled || voiceStudio.holdKey === "off"
      ? ""
      : voiceStudio.holdKey === "SwitchKeys_Steam"
        ? "Sym"
        : "Globe";
  const spotlightHoldSimKey =
    voiceStudio?.spotlight === "hold_globe"
      ? "Globe"
      : voiceStudio?.spotlight === "hold_emoji"
        ? "Sym"
        : "";
  const activeHoldTargetKey = spotlightHoldSimKey || configuredHoldSimKey;

  const latchSimSpaceFocus = () => {
    setIsSimSpaceScrubbing(true);
    setPressedTapKey(" ");
    const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
    if (inputEl) {
      try {
        inputEl.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }
  };

  const onKeysPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const panelEl = oskRef.current;
    if (!panelEl) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.(".kb-sim-dragbar, .kb-sim-resize-handle, .kb-sim-ime-shell")) return;
    if (simResizeMode) {
      e.preventDefault();
      e.stopPropagation();
      armSimResizeIdle(false);
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }

    const keyNode = hitKeyNodeAtPoint(e.clientX, e.clientY);
    const k = keyNode?.getAttribute("data-sim-key") || "";
    const kr = keyNode?.getBoundingClientRect();
    const now = Math.round(performance.now());

    if (k) setPressedTapKey(k);

    if (simVoiceHoldTimerRef.current !== null) {
      clearTimeout(simVoiceHoldTimerRef.current);
      simVoiceHoldTimerRef.current = null;
    }
    simVoiceHoldLatchedRef.current = false;

    if (voiceStudio && activeHoldTargetKey && k === activeHoldTargetKey) {
      simVoiceHoldTimerRef.current = setTimeout(() => {
        simVoiceHoldTimerRef.current = null;
        if (!swipeSessionRef.current?.active || swipeSessionRef.current.claimed) return;
        simVoiceHoldLatchedRef.current = true;
        startStageVoice("stage_touch", k);
      }, VOICE_KEY_HOLD_MS);
    }

    if (simSpaceTimerRef.current !== null) {
      clearTimeout(simSpaceTimerRef.current);
      simSpaceTimerRef.current = null;
    }
    if (
      voiceStudio &&
      shouldAllowSimSpaceCursorScrub(
        simSymPage,
        k,
        Boolean(voiceStudio.spaceCursorEnabled || voiceStudio.spotlight === "space_cursor"),
      )
    ) {
      simSpaceScrubberRef.current.begin(e.clientX, e.clientY, now, hasActiveIme);
      simSpaceTimerRef.current = setTimeout(() => {
        simSpaceTimerRef.current = null;
        if (simSpaceScrubberRef.current.latchByTimer(Math.round(performance.now()))) {
          latchSimSpaceFocus();
        }
      }, SPACE_CURSOR_HOLD_MS);
    }

    swipeSessionRef.current = {
      active: true,
      pointerId: e.pointerId,
      startEpoch: simSwipeEpochRef.current,
      claimed: false,
      startClientX: e.clientX,
      startClientY: e.clientY,
      maxDist: 0,
      startKey: k,
      startKeyRect: kr
        ? { left: kr.left, top: kr.top, right: kr.right, bottom: kr.bottom, width: kr.width, height: kr.height }
        : undefined,
      clientPts: [
        {
          x: Number(e.clientX.toFixed(2)),
          y: Number(e.clientY.toFixed(2)),
          t: now,
          seg: 0,
        },
      ],
    };
  };

  const onKeysPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const sess = swipeSessionRef.current;
    const panelEl = oskRef.current;
    if (!sess?.active || e.pointerId !== sess.pointerId || !panelEl) return;
    if (simSymPage !== null && !sess.claimed) {
      const hoverKey = hitKeyNodeAtPoint(e.clientX, e.clientY)?.getAttribute("data-sim-key") || "";
      setPressedTapKey(hoverKey);
    }

    const dx0 = e.clientX - sess.startClientX;
    const dy0 = e.clientY - sess.startClientY;
    const dist0 = Math.hypot(dx0, dy0);
    if (dist0 > sess.maxDist) sess.maxDist = dist0;

    if (simVoiceHoldTimerRef.current !== null && dist0 > 14) {
      clearTimeout(simVoiceHoldTimerRef.current);
      simVoiceHoldTimerRef.current = null;
    }
    if (simVoiceHoldLatchedRef.current) {
      return;
    }

    if (simSpaceScrubberRef.current.isActive()) {
      const scrubRes = simSpaceScrubberRef.current.move(e.clientX, e.clientY, Math.round(performance.now()));
      if (scrubRes.newlyLatched) {
        if (simSpaceTimerRef.current !== null) {
          clearTimeout(simSpaceTimerRef.current);
          simSpaceTimerRef.current = null;
        }
        latchSimSpaceFocus();
      }
      if (scrubRes.steps !== 0) {
        const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input");
        if (inputEl) {
          applyClampedDomCursorStep(inputEl, scrubRes.steps, isUpper);
        }
      }
      if (simSpaceScrubberRef.current.isLatched()) {
        return;
      }
    }

    const lastC = sess.clientPts[sess.clientPts.length - 1];
    const now = Math.round(performance.now());
    if (Math.hypot(e.clientX - lastC.x, e.clientY - lastC.y) < 1.5 && now - lastC.t < 12) return;

    const nextPt = {
      x: Number(e.clientX.toFixed(2)),
      y: Number(e.clientY.toFixed(2)),
      t: now,
      seg: 0,
    };
    sess.clientPts.push(nextPt);

    // Claim swipe ONLY when starting on [a-z] and exiting startKey by >= 0.52 * keyWidth (exact NativeTouchCapture parity!)
    if (!simSymPage && !sess.claimed && /^[a-z]$/.test(sess.startKey) && sess.startKeyRect) {
      const sr = sess.startKeyRect;
      const hitNode = hitKeyNodeAtPoint(e.clientX, e.clientY);
      const hitId = hitNode?.getAttribute("data-sim-key") || "";
      const outsideMargin =
        e.clientX < sr.left - sr.width * 0.1 ||
        e.clientX > sr.right + sr.width * 0.1 ||
        e.clientY < sr.top - sr.height * 0.1 ||
        e.clientY > sr.bottom + sr.height * 0.1;
      const exitedStart = (hitId !== "" && hitId !== sess.startKey) || outsideMargin;

      if (exitedStart && dist0 >= sr.width * 0.52) {
        sess.claimed = true;
        setPressedTapKey("");
        if (trailEnabled) {
          activeFeedbackRef.current?.dispose();
          const fbKeys = collectAlphaFeedbackKeys(panelEl);
          if (fbKeys.length === 26) {
            try {
              const fb = new KeyboardFeedback(panelEl, fbKeys, () => panelEl.isConnected, 1, unitScale);
              sess.feedback = fb;
              activeFeedbackRef.current = fb;
              for (const buffered of sess.clientPts) {
                fb.point("touch", { x: buffered.x, y: buffered.y, time: buffered.t, seg: 0 });
              }
            } catch {
              /* ignore transient DOM teardown */
            }
          }
        }
        return;
      }
    }

    if (sess.claimed && sess.feedback) {
      sess.feedback.point("touch", { x: nextPt.x, y: nextPt.y, time: nextPt.t, seg: 0 });
    }
  };

  const finishKeysPointer = (e?: ReactPointerEvent<HTMLDivElement>) => {
    const sess = swipeSessionRef.current;
    if (e && sess?.active && e.pointerId !== sess.pointerId) {
      return;
    }
    const isCancel = e?.type === "pointercancel";
    const panelEl = oskRef.current;
    setPressedTapKey("");
    if (simVoiceHoldTimerRef.current !== null) {
      clearTimeout(simVoiceHoldTimerRef.current);
      simVoiceHoldTimerRef.current = null;
    }
    if (simSpaceTimerRef.current !== null) {
      clearTimeout(simSpaceTimerRef.current);
      simSpaceTimerRef.current = null;
    }
    if (!sess?.active) return;
    sess.active = false;
    swipeSessionRef.current = null;

    if (simVoiceHoldLatchedRef.current) {
      simVoiceHoldLatchedRef.current = false;
      if (isCancel) {
        cancelStageVoice();
      } else {
        stopStageVoice();
      }
      return;
    }

    if (simSpaceScrubberRef.current.isActive()) {
      setIsSimSpaceScrubbing(false);
      const scrubEnd = simSpaceScrubberRef.current.end();
      if (isCancel || !scrubEnd.shouldTypeNativeSpace) {
        return;
      }
    }

    if (isCancel) {
      sess.feedback?.finish("canceled");
      return;
    }

    // Let KeyboardFeedback decay its 320ms comet tail & 100ms key highlights identically to the real OSK!
    if (sess.feedback) {
      sess.feedback.finish("completed");
    }

    if (!sess.claimed) {
      const releaseKey = resolveSimulatorPointerReleaseKey({
        simSymPage,
        isCancel,
        startKey: sess.startKey,
        maxDist: sess.maxDist,
        startKeyWidth: sess.startKeyRect?.width,
        endClientX: e?.clientX,
        endClientY: e?.clientY,
        hitKeyAtPoint: (cx, cy) => hitKeyNodeAtPoint(cx, cy)?.getAttribute("data-sim-key") || null,
      });
      if (releaseKey) {
        handleSingleKeyTap(releaseKey);
      }
      return;
    }

    if (panelEl && sess.clientPts.length >= 3) {
      runSimSwipeDecode("touch", { touch: sess.clientPts, left: [], right: [] }, sess.startEpoch);
    }
  };

  const padSpanRatio = computeTrackpadSpanRatio(effFloating ? effWidthPct : 100, 100);
  const padSpanPctCss = `${Number((padSpanRatio * 100).toFixed(2))}%`;
  const simCursorSize = Math.max(14, Math.round(30 * unitScale));
  const simPointerAlpha = pureStock ? 0.85 : effCfg.pointerOpacity;
  const simPointerFill = pureStock
    ? "rgba(98, 217, 245, 0.85)"
    : rgbaString(theme.accentRgb, simPointerAlpha);
  const simPointerStroke = rgbaString([0, 0, 0], Number((simPointerAlpha * 0.72).toFixed(3)));

  type SimSwipePt = { x: number; y: number; t: number; seg: number };

  const runSimSwipeDecode = (
    mode: "touch" | "pads",
    points: { touch: SimSwipePt[]; left: SimSwipePt[]; right: SimSwipePt[] },
    startedAtEpoch?: number,
  ) => {
    if (startedAtEpoch !== undefined && startedAtEpoch !== simSwipeEpochRef.current) {
      return;
    }
    const panelEl = oskRef.current;
    if (!panelEl) return;
    const fbKeys = collectAlphaFeedbackKeys(panelEl);
    if (fbKeys.length !== 26) return;
    const keyBoxes = fbKeys.map((fk) => ({
      key: fk.element.getAttribute("data-sim-key") || "",
      x: fk.rect.x,
      y: fk.rect.y,
      width: fk.rect.width,
      height: fk.rect.height,
    }));
    const live = latestSimBridgeRef.current;
    if (live.simSymPage !== null) return;
    const reqEpoch = simSwipeEpochRef.current;
    const decodeLang = live.simLang === "en" ? "en" : "pinyin";
    simAsync.querySwipePreview(
      decodeLang,
      {
        mode,
        sensitive: true,
        points,
      },
      keyBoxes,
      (res) => {
        const cur = latestSimBridgeRef.current;
        if (reqEpoch !== simSwipeEpochRef.current || cur.simSymPage !== null) {
          return;
        }
        if (res?.ok && res.candidates?.length) {
          const nextCands = res.candidates.slice(0, SCHEME_A_MAX_CANDIDATE_POOL);
          const topWord = nextCands[0] || res.word || "";
          const curWin = computeSchemeACandidateWindow(
            cur.simCands,
            cur.simCandOffset,
            cur.imeExpanded,
          );
          const prevPending = cur.stagedWord
            ? curWin.leadingCandidate || cur.stagedWord
            : cur.simLang === "zh" && cur.tapPinyin
              ? curWin.leadingCandidate || cur.tapPinyin
              : "";
          simAsync.cancelTapPinyin();
          if (prevPending) {
            setTypedText((prev) => appendCommittedWord(prev, prevPending));
          }
          simCandStateRef.current = { simCands: nextCands, simCandOffset: 0, imeExpanded: false };
          setTapPinyin("");
          setStagedWord(topWord);
          setSimCands(nextCands);
          setSimCandOffset(0);
          setImeExpanded(false);
          setSimPreedit(decodeLang === "pinyin" ? (res.pinyin || "").replace(/'/g, " ") : "");
        }
      },
    );
  };

  const directEnabledHere = Boolean(cfg.enabled && (effCfg.trackpadDirectEnabled ?? true));
  const directScaleX = effCfg.trackpadScaleX ?? 1.65;
  const directScaleY = effCfg.trackpadScaleY ?? 1.55;
  const directThumbBias = effCfg.trackpadThumbBias ?? 0.06;
  const triggerSoftPullPct = cfg.enabled ? (effCfg.trackpadTriggerSoftPullPct ?? 35) : 95;

  const latestSimBridgeRef = useRef({
    simSymPage,
    simSwipeEpoch: simSwipeEpochRef.current,
    simBridgeOwner: simBridgeOwnerRef.current,
    simLang,
    stagedWord,
    tapPinyin,
    simCands,
    simCandOffset,
    imeExpanded,
    typedText,
    padSpanRatio,
    simCursorSize,
    unitScale,
    trailEnabled,
    directEnabledHere,
    directScaleX,
    directScaleY,
    directThumbBias,
    triggerSoftPullPct,
    isLiveVoiceReady,
    activeHoldTargetKey,
    voiceShortcutMode: voiceStudio?.physicalShortcut ?? "off",
    startStageVoice,
    stopStageVoice,
    cancelStageVoice,
    toggleImeExpanded,
    pageSimCandidates,
    handleSingleKeyTap,
    commitCandidate,
    hitSimTargetAtPoint,
    collectAlphaFeedbackKeys,
    runSimSwipeDecode,
  });
  latestSimBridgeRef.current = {
    simSymPage,
    simSwipeEpoch: simSwipeEpochRef.current,
    simBridgeOwner: simBridgeOwnerRef.current,
    simLang,
    stagedWord,
    tapPinyin,
    simCands,
    simCandOffset,
    imeExpanded,
    typedText,
    padSpanRatio,
    simCursorSize,
    unitScale,
    trailEnabled,
    directEnabledHere,
    directScaleX,
    directScaleY,
    directThumbBias,
    triggerSoftPullPct,
    isLiveVoiceReady,
    activeHoldTargetKey,
    voiceShortcutMode: voiceStudio?.physicalShortcut ?? "off",
    startStageVoice,
    stopStageVoice,
    cancelStageVoice,
    toggleImeExpanded,
    pageSimCandidates,
    handleSingleKeyTap,
    commitCandidate,
    hitSimTargetAtPoint,
    collectAlphaFeedbackKeys,
    runSimSwipeDecode,
  };

  useSimulatedTrackpadBridge({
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
  });

  const activeComposingText =
    (stagedWord ? leadingSimCand || stagedWord : "") || (tapPinyin ? simPreedit || tapPinyin : "");
  const hasContent = Boolean(typedText || activeComposingText);

  const resolvePrimaryVkm = (): any => {
    const doc = stageRef.current?.ownerDocument || document;
    const win = (doc.defaultView || (typeof window !== "undefined" ? window : undefined)) as any;
    const sharedWin = typeof window !== "undefined" ? (window as any) : undefined;
    for (const w of [sharedWin, sharedWin?.opener, win?.opener, win].filter(Boolean)) {
      const windows = w?.SteamUIStore?.m_WindowStore?.SteamUIWindows;
      if (Array.isArray(windows) && windows.length > 0) {
        for (const uw of windows) {
          if (uw?.VirtualKeyboardManager && !uw?.IsStandaloneKeyboardWindow?.() && !uw?.IsDesktopOverlayWindow?.()) {
            return uw.VirtualKeyboardManager;
          }
        }
        if (windows[0]?.VirtualKeyboardManager) return windows[0].VirtualKeyboardManager;
      }
    }
    return undefined;
  };

  const clearAllHudText = () => {
    simAsync.cancelTapPinyin();
    setTypedText("");
    clearActiveIme();
  };

  const toggleRealOsk = () => {
    const vkm = resolvePrimaryVkm();
    const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input") || null;
    if (isSteamVkmShowing(vkm)) {
      try {
        vkm?.SetVirtualKeyboardHidden?.();
        inputEl?.blur?.();
      } catch {
        /* ignore */
      }
      setRealOskOpen(false);
      return;
    }

    const pending = resolvePendingPrimaryCommit();
    if (pending) {
      setTypedText((prev) => appendCommittedWord(prev, pending));
    }
    clearActiveIme();

    try {
      inputEl?.focus?.();
      inputEl?.click?.();
    } catch {
      /* ignore */
    }

    setTimeout(() => {
      const liveVkm = resolvePrimaryVkm();
      if (!liveVkm) return;
      if (!isSteamVkmShowing(liveVkm)) {
        try {
          if (!fallbackVkRef.current && typeof liveVkm.CreateVirtualKeyboardRef === "function") {
            fallbackVkRef.current = liveVkm.CreateVirtualKeyboardRef({
              onEnterKeyPress: () => liveVkm.SetVirtualKeyboardHidden?.(),
              BIsElementValidForInput: () => Boolean(hudInputWrapRef.current?.isConnected),
            });
          }
          inputEl?.focus?.();
          if (fallbackVkRef.current?.ShowModalKeyboard && effFloating) {
            fallbackVkRef.current.ShowModalKeyboard();
          } else if (fallbackVkRef.current?.ShowVirtualKeyboard) {
            fallbackVkRef.current.ShowVirtualKeyboard();
          } else {
            liveVkm.SetVirtualKeyboardVisible?.();
          }
        } catch {
          /* ignore */
        }
      }
      setRealOskOpen(isSteamVkmShowing(liveVkm));
    }, 24);
  };

  const scaleBadgePct = Math.round(unitScale * 100);

  // Override frozen kbCoreStyles `.kb-fullpage .kb-sim-osk.docked` (!important 100% width) in docked mode
  useLayoutEffect(() => {
    const el = oskRef.current;
    if (!el) return;
    if (effFloating) {
      el.style.setProperty("left", `${simLeft}px`);
      el.style.setProperty("top", `${simTop}px`);
      el.style.setProperty("right", "auto");
      el.style.setProperty("bottom", "auto");
      el.style.setProperty("width", `${simPanelW}px`);
    } else {
      const centeredLeft = Math.max(0, Math.round((stageSize.w - simPanelW) * 0.5));
      el.style.setProperty("left", `${centeredLeft}px`, "important");
      el.style.setProperty("right", "auto", "important");
      el.style.setProperty("bottom", "0px", "important");
      el.style.setProperty("top", "auto", "important");
      el.style.setProperty("width", `${simPanelW}px`, "important");
    }
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flexShrink: 0 }}>
      <div
        ref={stageRef}
        className={`kb-sim-stage${voiceStudio ? " is-voice-stage" : ""}`}
        style={{
          height: `${voiceStudio ? voiceStageHeightPx : appearanceStageHeightPx}px`,
          flexShrink: 0,
          transition: "height 160ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        aria-label={t("appearancePreviewStage")}
        onKeyDown={(ev) => {
          if (realOskOpen || ev.ctrlKey || ev.metaKey || ev.altKey) return;
          if (simCands.length === 0) return;
          const k = ev.key;
          const composing = Boolean(stagedWord || (simLang === "zh" && tapPinyin));
          if (k === "PageDown" || (composing && !ev.shiftKey && k === "=")) {
            ev.preventDefault();
            ev.stopPropagation();
            pageSimCandidates(1);
          } else if (k === "PageUp" || (composing && !ev.shiftKey && k === "-")) {
            ev.preventDefault();
            ev.stopPropagation();
            pageSimCandidates(-1);
          } else if (composing && !ev.shiftKey && /^[1-5]$/.test(k)) {
            const pick = visibleSimCands[Number(k) - 1];
            if (pick) {
              ev.preventDefault();
              ev.stopPropagation();
              commitCandidate(pick);
            }
          } else if (composing && k === " ") {
            ev.preventDefault();
            ev.stopPropagation();
            handleSingleKeyTap(" ");
          }
        }}
      >
        {/* Top Interactive HUD: Live Scale Ratio + Click-to-Summon Real 1:1 OSK Input + Direct 1:1 Toggle Button */}
        <Focusable
          className="kb-sim-hud"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          <span className="kb-sim-hud-scale" aria-hidden="true">
            {t("simHudScaleBadge", { pct: scaleBadgePct })}
          </span>

          <div
            ref={hudInputWrapRef}
            className={`kb-sim-hud-output${hasContent ? " has-text" : ""}${realOskOpen ? " is-live-osk" : ""}`}
            onClick={() => {
              if (!realOskOpen) {
                const pending = resolvePendingPrimaryCommit();
                if (pending) setTypedText((prev) => appendCommittedWord(prev, pending));
                clearActiveIme();
              }
            }}
          >
            <div className="kb-field-core kb-sim-hud-input-core">
              <TextField
                value={typedText}
                {...({ placeholder: t("simPreviewPlaceholder") } as Record<string, unknown>)}
                onChange={(ev: ChangeEvent<HTMLInputElement>) => setTypedText(ev.target.value)}
              />
            </div>
            {!realOskOpen && activeComposingText && (
              <span className="kb-sim-hud-composing">{activeComposingText}</span>
            )}
            {hasContent && (
              <Focusable
                noFocusRing
                className="kb-sim-hud-clear"
                role="button"
                aria-label={t("commonClear")}
                onOKActionDescription={t("commonClear")}
                onActivate={clearAllHudText}
                onOKButton={clearAllHudText}
                onClick={(e) => {
                  e.stopPropagation();
                  clearAllHudText();
                }}
              >
                ×
              </Focusable>
            )}
          </div>

          <Focusable
            noFocusRing
            className={`kb-sim-hud-realbtn${realOskOpen ? " active" : ""}`}
            role="button"
            aria-pressed={realOskOpen}
            aria-label={t(realOskOpen ? "simHideRealOsk" : "simOpenRealOsk")}
            onOKActionDescription={t(realOskOpen ? "simHideRealOsk" : "simOpenRealOsk")}
            onActivate={toggleRealOsk}
            onOKButton={toggleRealOsk}
            onClick={toggleRealOsk}
          >
            <SimKeyIcon kind="dismiss" size={11} />
            <span>{t(realOskOpen ? "simHideRealOsk" : "simOpenRealOsk")}</span>
          </Focusable>
        </Focusable>

        {/* Colorful Mock Steam Workshop Backdrop */}
        <div className="kb-sim-backdrop" aria-hidden="true">
          <div className="kb-sim-workshop-card c1">
            <div className="kb-sim-art" />
            <span style={{ width: "74%" }} />
            <span style={{ width: "52%" }} />
          </div>
          <div className="kb-sim-workshop-card c2">
            <div className="kb-sim-art" />
            <span style={{ width: "82%" }} />
            <span style={{ width: "60%" }} />
          </div>
          <div className="kb-sim-workshop-card c3">
            <div className="kb-sim-art" />
            <span style={{ width: "68%" }} />
            <span style={{ width: "46%" }} />
          </div>
        </div>

        {/* Upper 3 Snap Anchor Hotspots (2D X-Maintaining Row 1 — Appearance Studio only) */}
        {!voiceStudio && effFloating && (
          <Focusable
            className="kb-screen-anchor-row is-top"
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
          >
            {TOP_ANCHOR_HOTSPOTS.map((spot) => (
              <Focusable
                key={spot.id}
                noFocusRing
                className={`kb-screen-anchor-dot${effCfg.anchor === spot.id ? " active" : ""}`}
                style={spot.style}
                onActivate={() => onLivePatch({ anchor: spot.id }, true)}
                onOKButton={() => onLivePatch({ anchor: spot.id }, true)}
                onOKActionDescription={t(spot.labelKey)}
                onClick={() => onLivePatch({ anchor: spot.id }, true)}
                aria-label={t(spot.labelKey)}
              >
                <span />
              </Focusable>
            ))}
          </Focusable>
        )}

        {/* Live Simulated Keyboard Panel */}
        <div
          ref={oskRef}
          className={`kb-sim-osk${effFloating ? " floating" : " docked"}${realOskOpen ? " is-yielded" : ""}`}
          data-sim-stock-hover={pureStock || theme.respectNativeColors ? "1" : "0"}
          data-sim-spotlight={
            spotlightHoldSimKey
              ? "hold-key"
              : voiceStudio?.spotlight === "space_cursor"
                ? "space-cursor"
                : undefined
          }
          data-sim-space-scrub={isSimSpaceScrubbing ? "1" : undefined}
          data-sim-resize-mode={simResizeMode && effFloating && !voiceStudio ? "1" : undefined}
          style={{
            ...(effFloating
              ? {
                  left: `${simLeft}px`,
                  top: `${simTop}px`,
                  right: "auto",
                  bottom: "auto",
                  width: `${simPanelW}px`,
                }
              : {
                  left: `${Math.max(0, Math.round((stageSize.w - simPanelW) * 0.5))}px`,
                  right: "auto",
                  bottom: "0px",
                  top: "auto",
                  width: `${simPanelW}px`,
                }),
            padding: pureStock || !effFloating ? `${Math.max(1, Math.round(2.5 * unitScale))}px` : `${simPanelPad}px`,
            borderRadius: effFloating ? `${Math.max(8, Math.round(16 * unitScale))}px` : "0px",
            boxShadow: effFloating
              ? "0 16px 42px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.14)"
              : "none",
            backdropFilter: "none",
            WebkitBackdropFilter: "none",
            ["--sim-accent" as any]: theme.accentHex,
            ["--sim-sp-sub-size" as any]: `${simSpSubFontPx}px`,
            ["--sim-sp-init-size" as any]: `${simSpInitFontPx}px`,
            ["--kb-voice-wave-color" as any]: theme.waveformHex,
            ["--kb-trail-touch" as any]: theme.trailTouchHex,
            ["--kb-trail-left" as any]: theme.trailLeftHex,
            ["--kb-trail-right" as any]: theme.trailRightHex,
            transition: isDraggingBar || isResizingCorner
              ? "none"
              : "left 160ms cubic-bezier(0.22, 1, 0.36, 1), width 140ms ease",
          }}
          onPointerDown={onKeysPointerDown}
          onPointerMove={onKeysPointerMove}
          onPointerUp={finishKeysPointer}
          onPointerCancel={finishKeysPointer}
        >
          {/* Underlay Stack: Isolated Static GPU Backdrop-Blur + Custom Wallpaper + Scrim */}
          <div
            className="kb-sim-underlay"
            aria-hidden="true"
            style={{
              backdropFilter:
                cfg.enabled && !pureStock && !isDraggingBar && effCfg.backdropBlurPx > 0
                  ? `blur(${Math.round(effCfg.backdropBlurPx * 0.75)}px)`
                  : "none",
              WebkitBackdropFilter:
                cfg.enabled && !pureStock && !isDraggingBar && effCfg.backdropBlurPx > 0
                  ? `blur(${Math.round(effCfg.backdropBlurPx * 0.75)}px)`
                  : "none",
            }}
          >
            {hasWallpaper && (
              <div
                className="kb-sim-wallpaper"
                style={{
                  backgroundImage: `url("${wpDataUrl}")`,
                  backgroundSize: effCfg.wallpaperFit,
                  backgroundPosition: `50% ${effCfg.wallpaperPosY}%`,
                  filter: effCfg.wallpaperBlurPx > 0 ? `blur(${Math.round(effCfg.wallpaperBlurPx * unitScale)}px)` : "none",
                  transform: effCfg.wallpaperBlurPx > 0 ? "scale(1.06)" : "none",
                }}
              />
            )}
            <div
              className="kb-sim-scrim"
              style={{ background: rgbaString(scrimRgb, scrimAlpha) }}
            />
            {voiceStudio && <canvas className="kb-osk-layer-voice" data-kb-voice-slot="1" />}
          </div>
          {voiceStudio?.spotlight === "phys_both" && (
            <div className="kb-sim-phys-callout" aria-hidden="true">
              <span className="kb-sim-phys-pill">L1 + R1</span>
              <span className="kb-sim-phys-pill">R3</span>
              <span>{t("voiceStagePhysBothCallout")}</span>
            </div>
          )}
          {voiceStudio?.spotlight === "phys_l1_r1" && (
            <div className="kb-sim-phys-callout" aria-hidden="true">
              <span className="kb-sim-phys-pill">L1 + R1</span>
              <span>{t("voiceStagePhysChordCallout")}</span>
            </div>
          )}
          {voiceStudio?.spotlight === "phys_r3" && (
            <div className="kb-sim-phys-callout" aria-hidden="true">
              <span className="kb-sim-phys-pill">R3</span>
              <span>{t("voiceStagePhysR3Callout")}</span>
            </div>
          )}

          {/* Non-Intrusive Auto-Dimming Top Drag Bar + Dual-Corner Resize Handles (Appearance Studio only) */}
          {!voiceStudio && effFloating && effCfg.dragBarEnabled && (
            <div
              className={`kb-sim-dragbar${isDraggingBar ? " is-dragging" : ""}${simResizeMode ? " is-resize-unlocked" : ""}`}
              style={{ ["--sim-accent" as any]: theme.accentHex }}
              onPointerDown={onDragBarDown}
              onPointerMove={onDragBarMove}
              onPointerUp={onDragBarUp}
              onPointerCancel={onDragBarUp}
            >
              <div
                className="kb-sim-resize-btn"
                role="button"
                aria-label="Toggle Stage Resize"
                onPointerDown={(ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  armSimResizeIdle(!simResizeMode);
                }}
              >
                <svg width="9" height="9" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M10.5 3.5H12.5V5.5M5.5 12.5H3.5V10.5M12.2 3.8L9.2 6.8M3.8 12.2L6.8 9.2"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            </div>
          )}
          {!voiceStudio && effFloating && simResizeMode && (
            <>
              <div className="kb-sim-resize-hud" aria-hidden="true">
                {effWidthPct}% · {effKeyHeightPx}px
              </div>
              <div
                className="kb-sim-resize-handle is-bl"
                role="button"
                aria-label="Resize Bottom Left"
                onPointerDown={(ev) => onSimCornerDown("bl", ev)}
              >
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M3.5 6.5V12.5H9.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <div
                className="kb-sim-resize-handle is-br"
                role="button"
                aria-label="Resize Bottom Right"
                onPointerDown={(ev) => onSimCornerDown("br", ev)}
              >
                <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M12.5 6.5V12.5H6.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
            </>
          )}

          {/* Apple iOS-Style 2-Tier Pinyin Lip + Scheme A 5/30 Paged Ribbon & Expandable Candidate Sheet */}
          {hasActiveIme && (() => {
            const expandBtnW = Math.max(18, Math.round(24 * unitScale));
            const pagerBtnW = Math.max(17, Math.round(22 * unitScale));
            const rowH = simImeH + simGap;
            const pillRadiusCss = `${pureStock ? 0 : Math.max(2, Number((simRadius * 0.82).toFixed(1)))}px`;
            return (
              <div
                className="kb-sim-ime-shell"
                style={{
                  height: `${simPreeditLipH + rowH}px`,
                  marginBottom: `${simImeBottomGap}px`,
                }}
              >
                {simPreedit && (
                  <div
                    className="kb-sim-ime-preedit-lip"
                    style={{
                      height: `${simPreeditLipH}px`,
                      fontSize: `${simPreeditFontPx}px`,
                      color: pureStock ? "#ffffff" : theme.accentHex,
                    }}
                  >
                    {simPreedit}
                  </div>
                )}
                <div
                  ref={simImeRowRef}
                  style={{
                    width: imeExpanded ? undefined : `calc(100% - ${expandBtnW + 3}px)`,
                    ...(imeExpanded
                      ? {
                          position: "absolute",
                          left: 0,
                          right: 0,
                          top: `${simPreeditLipH}px`,
                          height: `${rowH + simImeBottomGap + Math.round(simKeysBodyH - simPanelPad * 2)}px`,
                          padding: `${Math.max(2, Math.round(3 * unitScale))}px ${expandBtnW + 4}px ${Math.max(3, Math.round(4 * unitScale))}px ${Math.max(2, Math.round(2 * unitScale))}px`,
                          background: rgbaString(scrimRgb, Math.max(0.92, scrimAlpha)),
                          borderRadius: `${Math.max(4, Math.round(simRadius * 0.9))}px`,
                          border: `1px solid ${keyBorder}`,
                          zIndex: 10,
                        }
                      : {
                          height: `${rowH}px`,
                        }),
                  }}
                  className={`kb-sim-ime-row${imeExpanded ? " is-expanded" : ""}`}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    if (!simImeRowRef.current) return;
                    imeScrollDragRef.current = {
                      pointerId: ev.pointerId,
                      startX: ev.clientX,
                      startY: ev.clientY,
                      startScrollX: simImeRowRef.current.scrollLeft,
                      startScrollY: simImeRowRef.current.scrollTop,
                      moved: false,
                    };
                  }}
                  onPointerMove={(ev) => {
                    const drag = imeScrollDragRef.current;
                    if (!drag || drag.pointerId !== ev.pointerId || !simImeRowRef.current) return;
                    if (imeExpanded) {
                      const dy = ev.clientY - drag.startY;
                      if (!drag.moved && Math.abs(dy) >= 5) {
                        drag.moved = true;
                        try { simImeRowRef.current.setPointerCapture?.(ev.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
                      }
                      if (drag.moved) {
                        simImeRowRef.current.scrollTop = drag.startScrollY - dy;
                      }
                    } else {
                      const dx = ev.clientX - drag.startX;
                      if (!drag.moved && Math.abs(dx) >= 5) {
                        drag.moved = true;
                        try { simImeRowRef.current.setPointerCapture?.(ev.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
                      }
                      if (drag.moved) {
                        simImeRowRef.current.scrollLeft = drag.startScrollX - dx;
                      }
                    }
                  }}
                  onPointerUp={(ev) => {
                    const drag = imeScrollDragRef.current;
                    if (drag && drag.pointerId === ev.pointerId) {
                      if (drag.moved) {
                        ev.preventDefault();
                        ev.stopPropagation();
                      }
                      setTimeout(() => {
                        if (imeScrollDragRef.current?.pointerId === ev.pointerId) {
                          imeScrollDragRef.current = null;
                        }
                      }, 0);
                    }
                  }}
                  onPointerCancel={() => {
                    imeScrollDragRef.current = null;
                  }}
                  onClickCapture={(ev) => {
                    if (imeScrollDragRef.current?.moved) {
                      ev.preventDefault();
                      ev.stopPropagation();
                    }
                  }}
                >
                  <Focusable
                    style={{ display: "contents" }}
                    flow-children="row"
                    navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
                  >
                    {visibleSimCands.map((cand, idx) => {
                      const globalIdx = clampedSimOffset + idx;
                      return (
                        <Focusable
                          key={`${globalIdx}-${cand}`}
                          noFocusRing
                          data-sim-cand-idx={globalIdx}
                          className="kb-sim-ime-cell"
                          style={{
                            padding: `${simPad}px`,
                            height: `${rowH}px`,
                          }}
                          onActivate={() => commitCandidate(cand)}
                          onOKButton={() => commitCandidate(cand)}
                          onOKActionDescription={cand}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            if (imeScrollDragRef.current?.moved) return;
                            commitCandidate(cand);
                          }}
                          role="button"
                          aria-label={cand}
                        >
                          <div
                            className="kb-sim-ime-pill"
                            style={{
                              background: imePillFill,
                              borderRadius: pillRadiusCss,
                              borderColor: idx === 0 ? imePrimaryBorder : keyBorder,
                              boxShadow: flatStockKeys ? "none" : "inset 0 1px 0 rgba(255, 255, 255, 0.09)",
                              fontSize: `${simImeFontPx}px`,
                              color: theme.keyTextHex,
                            }}
                          >
                            <span>{cand}</span>
                          </div>
                        </Focusable>
                      );
                    })}
                    {canSimPagePrev && (
                      <Focusable
                        key="sim-pager-prev"
                        noFocusRing
                        data-sim-ime-pager="prev"
                        className="kb-sim-ime-cell kb-sim-ime-pager-cell"
                        style={{
                          flex: `0 0 ${pagerBtnW + Math.round(simPad * 2)}px`,
                          width: `${pagerBtnW + Math.round(simPad * 2)}px`,
                          minWidth: `${pagerBtnW}px`,
                          padding: `${simPad}px`,
                          height: `${rowH}px`,
                        }}
                        onActivate={() => {
                          pageSimCandidates(-1);
                        }}
                        onOKButton={() => {
                          pageSimCandidates(-1);
                        }}
                        onOKActionDescription={t("licensesPrevPage")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (imeScrollDragRef.current?.moved) return;
                          pageSimCandidates(-1);
                        }}
                        role="button"
                        aria-label={t("licensesPrevPage")}
                      >
                        <div
                          className="kb-sim-ime-pill"
                          style={{
                            padding: "0px",
                            background: metaKeyFill,
                            borderRadius: pillRadiusCss,
                            borderColor: keyBorder,
                            boxShadow: flatStockKeys ? "none" : "inset 0 1px 0 rgba(255, 255, 255, 0.09)",
                            fontSize: `${simImeFontPx}px`,
                            color: theme.keyTextHex,
                          }}
                        >
                          <span>‹</span>
                        </div>
                      </Focusable>
                    )}
                    {canSimPageNext && (
                      <Focusable
                        key="sim-pager-next"
                        noFocusRing
                        data-sim-ime-pager="next"
                        className="kb-sim-ime-cell kb-sim-ime-pager-cell"
                        style={{
                          flex: `0 0 ${pagerBtnW + Math.round(simPad * 2)}px`,
                          width: `${pagerBtnW + Math.round(simPad * 2)}px`,
                          minWidth: `${pagerBtnW}px`,
                          padding: `${simPad}px`,
                          height: `${rowH}px`,
                        }}
                        onActivate={() => {
                          pageSimCandidates(1);
                        }}
                        onOKButton={() => {
                          pageSimCandidates(1);
                        }}
                        onOKActionDescription={t("licensesNextPage")}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (imeScrollDragRef.current?.moved) return;
                          pageSimCandidates(1);
                        }}
                        role="button"
                        aria-label={t("licensesNextPage")}
                      >
                        <div
                          className="kb-sim-ime-pill"
                          style={{
                            padding: "0px",
                            background: metaKeyFill,
                            borderRadius: pillRadiusCss,
                            borderColor: keyBorder,
                            boxShadow: flatStockKeys ? "none" : "inset 0 1px 0 rgba(255, 255, 255, 0.09)",
                            fontSize: `${simImeFontPx}px`,
                            color: theme.keyTextHex,
                          }}
                        >
                          <span>›</span>
                        </div>
                      </Focusable>
                    )}
                  </Focusable>
                </div>
                {simCands.length > 0 && (
                  <Focusable
                    noFocusRing
                    data-sim-ime-expand="1"
                    className="kb-sim-ime-expand-btn"
                    role="button"
                    aria-expanded={imeExpanded}
                    aria-label={imeExpanded ? t("imeCollapseCandidates") : t("imeExpandCandidates")}
                    onOKActionDescription={imeExpanded ? t("imeCollapseCandidates") : t("imeExpandCandidates")}
                    onActivate={toggleImeExpanded}
                    onOKButton={toggleImeExpanded}
                    style={{
                      top: `${simPreeditLipH + simPad}px`,
                      width: `${expandBtnW}px`,
                      height: `${Math.max(10, rowH - simPad * 2)}px`,
                      borderRadius: pillRadiusCss,
                    }}
                    onPointerDown={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                    }}
                    onClick={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      toggleImeExpanded();
                    }}
                  >
                    <svg
                      width={Math.max(9, Math.round(12 * unitScale))}
                      height={Math.max(9, Math.round(12 * unitScale))}
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      style={{
                        pointerEvents: "none",
                        transform: imeExpanded ? "rotate(180deg)" : "none",
                        transition: "transform 130ms ease",
                      }}
                    >
                      <path
                        d="M4.2 6.2L8 10L11.8 6.2"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </Focusable>
                )}
              </div>
            );
          })()}

          {/* 5 Key Rows matching SteamOS DOM structure & column proportions 1:1 */}
          {rows.map((row, rIdx) => {
            const rowOuterH = (rIdx === 0 ? simRow0H : simKeyH) + simGap;
            const isCompactRow1 = effCompact && rIdx === 1;
            const isCompactRow2 = effCompact && rIdx === 2;
            return (
              <div
                key={rIdx}
                className="kb-sim-row"
                style={{
                  height: `${rowOuterH}px`,
                  paddingLeft: isCompactRow1 ? "1%" : isCompactRow2 ? "1.8%" : "0px",
                  paddingRight: isCompactRow1 ? "1%" : "0px",
                }}
              >
                {row.map((k) => {
                  const isTapPressed = pressedTapKey === k.id;
                  const isShiftActive =
                    (k.id === "Shift" || k.id === "ShiftR") && shifted
                      ? true
                      : k.id === "Caps" && capsLocked;
                  const displayMain =
                    /^[a-z]$/.test(k.id)
                      ? isUpper
                        ? k.label.toUpperCase()
                        : k.label
                      : shifted && k.subLabel
                        ? k.subLabel
                        : k.label;
                  const displaySub = !shifted && k.subLabel ? k.subLabel : undefined;
                  const spHint =
                    !simSymPage && simLang === "zh" && !isUpper && simSpHintsActive && !k.meta && rIdx > 0
                      ? lookupShuangpinKeycapHint(simSpScheme, k.id)
                      : undefined;
                  const spInitText = spHint?.init;
                  const spSubText = spHint ? (simSpCompact ? spHint.subCompact : spHint.subFull) : undefined;
                  const mainShiftY = spSubText
                    ? -Math.max(1.5, Number((2.6 * unitScale).toFixed(1)))
                    : displaySub
                      ? 1
                      : 0;
                  const mainShiftX =
                    spSubText && spInitText && simSpCompact
                      ? -Math.max(1.2, Number((2.4 * unitScale).toFixed(1)))
                      : 0;

                  const isVoiceArmedKey = Boolean(configuredHoldSimKey && k.id === configuredHoldSimKey);
                  const isVoiceSpotlightKey = Boolean(spotlightHoldSimKey && k.id === spotlightHoldSimKey);
                  const isVoiceHeldKey = Boolean(heldStageVoiceKey && k.id === heldStageVoiceKey);
                  const isSpaceKey = k.id === " ";
                  const isSpaceSpotlightKey = Boolean(isSpaceKey && voiceStudio?.spotlight === "space_cursor");

                  return (
                    <div
                      key={k.id}
                      data-sim-key={k.id}
                      className="kb-sim-key-wrap"
                      style={{
                        position: "relative",
                        padding: pureStock ? "1px 1px 1.5px 1.5px" : `${simPad}px`,
                        ...(k.widthPct
                          ? { flex: "0 0 auto", width: k.widthPct }
                          : { flex: `${k.grow ?? 1} 1 0` }),
                      }}
                    >
                      {isVoiceSpotlightKey && (
                        <div className="kb-sim-key-callout" aria-hidden="true">
                          {t("voiceStageHoldCallout")}
                        </div>
                      )}
                      {(isVoiceSpotlightKey || isVoiceHeldKey) && (
                        <span
                          className={`kb-sim-voice-key-ripple${isVoiceHeldKey ? " is-live-hold" : ""}`}
                          style={{ borderRadius: `${simRadius}px` }}
                          aria-hidden="true"
                        />
                      )}
                      <div
                        className={`kb-sim-keycap${isVoiceArmedKey ? " is-sim-voice-armed" : ""}${isVoiceSpotlightKey ? " is-sim-voice-spotlight" : ""}${isVoiceHeldKey ? " is-sim-voice-held" : ""}${isSpaceKey ? " is-sim-space-key" : ""}${isSpaceSpotlightKey ? " is-sim-space-spotlight" : ""}`}
                        data-sim-sp-init={spInitText || undefined}
                        data-sim-sp-sub={spSubText || undefined}
                        style={{
                          position: "relative",
                          borderRadius: `${simRadius}px`,
                          background: isVoiceHeldKey
                            ? metaKeyFill
                            : isTapPressed
                              ? pointerKeyFill
                              : isShiftActive
                                ? rgbaString(theme.accentRgb, 0.34)
                                : k.accent
                                  ? rgbaString(theme.accentRgb, 0.2)
                                  : k.meta
                                    ? metaKeyFill
                                    : keyFill,
                          borderColor: isTapPressed || isShiftActive
                            ? theme.accentHex
                            : k.accent
                              ? rgbaString(theme.accentRgb, 0.52)
                              : keyBorder,
                          color: theme.keyTextHex,
                          fontSize: `${k.meta ? simModFontPx : rIdx === 0 && !simSymPage ? simNumFontPx : simKeyFontPx}px`,
                          boxShadow: keyShadow,
                        }}
                      >
                        {displaySub && (
                          <span
                            className="kb-sim-sublabel"
                            style={{
                              fontSize: `${simSubFontPx}px`,
                            }}
                          >
                            {displaySub}
                          </span>
                        )}
                        {(k.icon || (simModIcons ? SIM_MOD_ICON_MAP[k.id] : undefined)) ? (
                          <SimKeyIcon
                            kind={(k.icon || SIM_MOD_ICON_MAP[k.id])!}
                            size={
                              (k.icon || SIM_MOD_ICON_MAP[k.id]) === "backspace" ||
                              (k.icon || SIM_MOD_ICON_MAP[k.id]) === "enter" ||
                              (k.icon || SIM_MOD_ICON_MAP[k.id]) === "paste"
                                ? Math.round(simIconPx * 1.08)
                                : simIconPx
                            }
                            filled={isShiftActive}
                            langBadge={k.icon === "globe" ? (simLang === "zh" ? "中" : "EN") : undefined}
                          />
                        ) : isSpaceKey && (isSpaceSpotlightKey || isSimSpaceScrubbing) ? (
                          <span className="kb-sim-space-guide">{t("voiceStageSpaceGuide")}</span>
                        ) : (
                          <span
                            style={
                              mainShiftX || mainShiftY
                                ? { transform: `translate(${mainShiftX}px, ${mainShiftY}px)` }
                                : undefined
                            }
                          >
                            {displayMain}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}

          {/* 1:1 Left & Right Trackpad Coverage Layers + Native SVG Cursor Reticles */}
          <div
            ref={leftPadLayerRef}
            className="kb-sim-pad-layer is-left"
            style={{ width: padSpanPctCss }}
            aria-hidden="true"
          >
            <svg
              ref={leftPadCursorRef}
              className="kb-sim-pad-cursor"
              viewBox="0 0 30 30"
              width={simCursorSize}
              height={simCursorSize}
              style={{ opacity: 0 }}
            >
              <circle cx="15" cy="15" r="10" fill={simPointerFill} stroke={simPointerStroke} strokeWidth="3" />
            </svg>
          </div>
          <div
            ref={rightPadLayerRef}
            className="kb-sim-pad-layer is-right"
            style={{ width: padSpanPctCss }}
            aria-hidden="true"
          >
            <svg
              ref={rightPadCursorRef}
              className="kb-sim-pad-cursor"
              viewBox="0 0 30 30"
              width={simCursorSize}
              height={simCursorSize}
              style={{ opacity: 0 }}
            >
              <circle cx="15" cy="15" r="10" fill={simPointerFill} stroke={simPointerStroke} strokeWidth="3" />
            </svg>
          </div>
        </div>

        {/* Lower 3 Snap Anchor Hotspots (2D X-Maintaining Row 2 — Appearance Studio only) */}
        {!voiceStudio && effFloating && (
          <Focusable
            className="kb-screen-anchor-row is-bottom"
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
          >
            {BOTTOM_ANCHOR_HOTSPOTS.map((spot) => (
              <Focusable
                key={spot.id}
                noFocusRing
                className={`kb-screen-anchor-dot${effCfg.anchor === spot.id ? " active" : ""}`}
                style={spot.style}
                onActivate={() => onLivePatch({ anchor: spot.id }, true)}
                onOKButton={() => onLivePatch({ anchor: spot.id }, true)}
                onOKActionDescription={t(spot.labelKey)}
                onClick={() => onLivePatch({ anchor: spot.id }, true)}
                aria-label={t(spot.labelKey)}
              >
                <span />
              </Focusable>
            ))}
          </Focusable>
        )}
      </div>
    </div>
  );
}
