import { DownloadTaskControls, isTaskMatchingTarget } from "../DownloadTaskControls";
import {
  Focusable,
  Menu,
  MenuItem,
  MenuSeparator,
  NavEntryPositionPreferences,
  showContextMenu,
} from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  FaCheckCircle,
  FaDownload,
  FaExclamationTriangle,
  FaKey,
  FaPlay,
  FaSyncAlt,
  FaTrashAlt,
} from "react-icons/fa";
import {
  SimulatedOskPreview,
  type VoiceStudioDemoMode,
  type VoiceStudioSpotlight,
} from "../appearance/SimulatedOskPreview";
import {
  AsrProtocolGlyph,
  GamepadPttGlyph,
  OpacityGlyph,
  SpaceScrubGlyph,
  VoiceDockIcon,
  VoiceHoldKeyGlyph,
  WaveScaleGlyph,
} from "../appearance/StudioIcons";
import { DEFAULT_APPEARANCE_CONFIG, resolveOskTheme } from "../appearance/themes";
import {
  DEFAULT_VOICE_WAVEFORM_COLOR,
  DEFAULT_VOICE_WAVEFORM_OPACITY_PCT,
  DEFAULT_VOICE_WAVEFORM_SCALE_PCT,
  normalizeVoiceWaveformColor,
} from "../voice/voice-waveform";
import {
  installBundle,
  listVoiceModels,
  removeBundle,
  setBundleEnabled,
  setCursorConfig,
  setVoiceConfig,
  testVoiceConnection,
} from "../backend";
import {
  ActionButton,
  confirmDestructive,
  FocusGrid,
  KbSliderTile,
  LockableFocusable,
  LockedSection,
  TextInputField,
  ToggleRow,
} from "../components";
import { computeAssetUninstallPlan,
  isVoiceEffectivelyActive, isVoiceEngineReady, resolveVoiceMode } from "../oskState";
import { kbApp } from "../effect/live.ts";
import { OfflineSelfTestIcon, OfflineStageGlyph, OfflineVoiceEngineIcon } from "../FeatureIcons";
import { t } from "../i18n";
import type {
  AppearanceConfig,
  AppearanceState,
  OfflinePipelineTelemetry,
  PluginState,
  VoiceHoldKeyId,
  VoiceModeId,
  VoicePhysicalShortcutId,
  VoiceProviderId,
  VoiceRemoteModelItem,
  VoiceTestResult,
} from "../types";

type VoiceStudioDockId = "service" | "trigger" | "wave" | "cursor";

const FALLBACK_SPEECH_MODELS: Record<VoiceProviderId, VoiceRemoteModelItem[]> = {
  openai_compat: [
    { id: "gpt-4o-mini-transcribe", label: "gpt-4o-mini-transcribe", audioTagged: true },
    { id: "gpt-4o-transcribe", label: "gpt-4o-transcribe", audioTagged: true },
    { id: "whisper-1", label: "whisper-1", audioTagged: true },
  ],
  elevenlabs: [
    { id: "scribe_v2", label: "scribe_v2", audioTagged: true },
    { id: "scribe_v1", label: "scribe_v1", audioTagged: true },
  ],
};


const VOICE_WAVE_COLOR_SWATCHES: Array<{
  id: string;
  hex?: string;
  labelKey: Parameters<typeof t>[0];
}> = [
  { id: "theme", labelKey: "voiceWaveColorTheme" },
  { id: "#62d9f5", hex: "#62d9f5", labelKey: "voiceWaveColorCyan" },
  { id: "#52e5a8", hex: "#52e5a8", labelKey: "voiceWaveColorMint" },
  { id: "#c2a5ff", hex: "#c2a5ff", labelKey: "voiceWaveColorViolet" },
  { id: "#f4b266", hex: "#f4b266", labelKey: "voiceWaveColorAmber" },
  { id: "#ff7a8a", hex: "#ff7a8a", labelKey: "voiceWaveColorCoral" },
  { id: "#eef6ff", hex: "#eef6ff", labelKey: "voiceWaveColorIce" },
];

const DEMO_DURATION_MS: Record<Exclude<VoiceStudioDemoMode, "idle">, number> = {
  listening: 2200,
  transcribing: 2000,
  sweep: 560,
  cycle: 1900,
};

function defaultSpotlightForHoldKey(holdKey: VoiceHoldKeyId): VoiceStudioSpotlight {
  if (holdKey === "SwitchKeys_Layout") return "hold_globe";
  if (holdKey === "SwitchKeys_Steam") return "hold_emoji";
  return "none";
}

export function VoicePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const draftAppearance: AppearanceState = state?.appearance ?? {
    ...DEFAULT_APPEARANCE_CONFIG,
    wallpapers: [],
  };
  const voice = state?.voice;
  const voiceReady = isVoiceEngineReady(state);
  const voiceEnabled = isVoiceEffectivelyActive(state);
  const waveformEnabled = voice?.waveformEnabled ?? true;
  const holdKey: VoiceHoldKeyId = voice?.holdKey ?? "SwitchKeys_Layout";
  const physicalShortcut: VoicePhysicalShortcutId = voice?.physicalShortcut ?? "both";
  const spaceCursorEnabled = state?.cursor?.spaceCursorEnabled ?? true;
  const offlineBundle = state?.bundles?.find((b) => b.id === "voice-zh-offline");
  const offlineInstalled = Boolean(voice?.offlineInstalled ?? offlineBundle?.installed);
  const voiceMode: VoiceModeId = resolveVoiceMode(state);
  const provider: VoiceProviderId = voice?.provider === "elevenlabs" ? "elevenlabs" : "openai_compat";
  const [installingOffline, setInstallingOffline] = useState(false);
  const taskRunning = state?.task?.status === "running";
  const isOfflineTaskActive =
    installingOffline ||
    isTaskMatchingTarget(state?.task, "voice-zh-offline", undefined, taskRunning);

  const [dock, setDock] = useState<VoiceStudioDockId>("service");
  const [spotlight, setSpotlight] = useState<VoiceStudioSpotlight>(() =>
    defaultSpotlightForHoldKey(holdKey),
  );
  const [stageDemo, setStageDemo] = useState<{ mode: VoiceStudioDemoMode; nonce: number }>({
    mode: "idle",
    nonce: 0,
  });
  const [playingAudition, setPlayingAudition] = useState<VoiceStudioDemoMode>("idle");
  const playingResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [liveOpacityPct, setLiveOpacityPct] = useState(
    voice?.waveformOpacityPct ?? DEFAULT_VOICE_WAVEFORM_OPACITY_PCT,
  );
  const [liveScalePct, setLiveScalePct] = useState(
    voice?.waveformScalePct ?? DEFAULT_VOICE_WAVEFORM_SCALE_PCT,
  );
  const [liveWaveColor, setLiveWaveColor] = useState(() =>
    normalizeVoiceWaveformColor(voice?.waveformColor),
  );
  const opacityCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scaleCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWavePreviewAtRef = useRef(0);
  const resolvedThemeWaveHex = useMemo(() => resolveOskTheme(draftAppearance).waveformHex, [draftAppearance]);
  const effectiveWaveAccentHex = liveWaveColor !== DEFAULT_VOICE_WAVEFORM_COLOR ? liveWaveColor : resolvedThemeWaveHex;

  const [baseUrl, setBaseUrl] = useState(voice?.baseUrl ?? "https://api.openai.com/v1");
  const [model, setModel] = useState(voice?.model ?? "gpt-4o-mini-transcribe");
  const [language, setLanguage] = useState(voice?.language ?? "");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [manualModelMode, setManualModelMode] = useState(false);
  const [discoveredByProto, setDiscoveredByProto] = useState<
    Record<VoiceProviderId, VoiceRemoteModelItem[]>
  >({
    openai_compat: [],
    elevenlabs: [],
  });
  const [testResult, setTestResult] = useState<VoiceTestResult | null>(null);
  const [offlinePipeline, setOfflinePipeline] = useState<OfflinePipelineTelemetry | null>(null);

  useEffect(() => {
    const unsub = kbApp.subscribeVoiceState((evt) => {
      if (evt.offlinePipeline) {
        setOfflinePipeline(evt.offlinePipeline);
        return;
      }
      if (evt.phase === "listening" && voiceMode === "local") {
        setOfflinePipeline(null);
      }
    });
    return () => unsub();
  }, [voiceMode]);
  const autoFetchedKeyRef = useRef<string>("");
  const selectTriggerRef = useRef<HTMLDivElement | null>(null);

  const savedOpenaiEndpointRef = useRef<{ baseUrl: string; model: string }>({
    baseUrl:
      provider === "openai_compat" && voice?.baseUrl
        ? voice.baseUrl
        : "https://api.openai.com/v1",
    model:
      provider === "openai_compat" && voice?.model
        ? voice.model
        : "gpt-4o-mini-transcribe",
  });

  useEffect(() => {
    return () => {
      if (opacityCommitTimerRef.current !== null) {
        clearTimeout(opacityCommitTimerRef.current);
      }
      if (scaleCommitTimerRef.current !== null) {
        clearTimeout(scaleCommitTimerRef.current);
      }
      if (playingResetTimerRef.current !== null) {
        clearTimeout(playingResetTimerRef.current);
      }
      void kbApp.flushAppearanceNow();
    };
  }, []);

  useEffect(() => {
    if (voice?.waveformOpacityPct !== undefined) {
      setLiveOpacityPct(voice.waveformOpacityPct);
    }
  }, [voice?.waveformOpacityPct]);

  useEffect(() => {
    if (voice?.waveformScalePct !== undefined) {
      setLiveScalePct(voice.waveformScalePct);
    }
  }, [voice?.waveformScalePct]);

  useEffect(() => {
    if (voice?.waveformColor !== undefined) {
      setLiveWaveColor(normalizeVoiceWaveformColor(voice.waveformColor));
    }
  }, [voice?.waveformColor]);

  useEffect(() => {
    if (voice?.baseUrl !== undefined) setBaseUrl(voice.baseUrl);
    if (voice?.model !== undefined) setModel(voice.model);
    if (voice?.language !== undefined) setLanguage(voice.language);
    if (voice?.provider !== "elevenlabs" && voice?.baseUrl && !voice.baseUrl.includes("elevenlabs.io")) {
      savedOpenaiEndpointRef.current = {
        baseUrl: voice.baseUrl,
        model: voice.model || "gpt-4o-mini-transcribe",
      };
    }
  }, [voice?.provider, voice?.baseUrl, voice?.model, voice?.language]);

  const patchAppearanceLive = (updates: Partial<AppearanceConfig>, flushImmediate = false) => {
    kbApp.patchAppearanceLive(updates, flushImmediate);
  };

  const triggerStageDemo = (
    mode: VoiceStudioDemoMode,
    nextSpotlight?: VoiceStudioSpotlight,
    throttleMs = 0,
    markAuditionPill = false,
  ) => {
    if (nextSpotlight !== undefined) {
      setSpotlight(nextSpotlight);
    }
    const now = Date.now();
    if (throttleMs > 0 && now - lastWavePreviewAtRef.current < throttleMs) {
      return;
    }
    lastWavePreviewAtRef.current = now;
    setStageDemo((prev) => ({ mode, nonce: prev.nonce + 1 }));

    if (playingResetTimerRef.current !== null) {
      clearTimeout(playingResetTimerRef.current);
      playingResetTimerRef.current = null;
    }
    if (markAuditionPill && mode !== "idle") {
      setPlayingAudition(mode);
      playingResetTimerRef.current = setTimeout(() => {
        playingResetTimerRef.current = null;
        setPlayingAudition("idle");
      }, DEMO_DURATION_MS[mode]);
    } else if (mode === "idle") {
      setPlayingAudition("idle");
    }
  };

  const fetchSpeechModels = async (
    targetProvider: VoiceProviderId = provider,
    targetUrl: string = baseUrl,
    quiet = false,
  ) => {
    const cleanUrl = targetUrl.trim();
    if (!cleanUrl) return;
    setFetchingModels(true);
    try {
      const ov: Record<string, unknown> = {
        provider: targetProvider,
        baseUrl: cleanUrl,
      };
      if (apiKeyInput.trim()) {
        ov.apiKey = apiKeyInput.trim();
      }
      const res = await listVoiceModels(ov);
      if (res?.ok && Array.isArray(res.models) && res.models.length > 0) {
        setDiscoveredByProto((prev) => ({
          ...prev,
          [targetProvider]: res.models!,
        }));
        // Snap to first discovered speech model if current model is empty, cross-protocol, or a generic fallback absent on this gateway
        const currentTrim = model.trim();
        const inList = res.models.some((m) => m.id === currentTrim);
        const isGenericFallback = FALLBACK_SPEECH_MODELS[targetProvider].some((m) => m.id === currentTrim);
        if (
          !manualModelMode &&
          (!currentTrim ||
            (!inList && isGenericFallback) ||
            (targetProvider === "openai_compat" && currentTrim.startsWith("scribe_")) ||
            (targetProvider === "elevenlabs" && !inList && !currentTrim.startsWith("scribe_")))
        ) {
          const nextId = res.models[0].id;
          setModel(nextId);
          if (voice?.provider === targetProvider && (voice?.baseUrl ?? "").trim() === cleanUrl) {
            void setVoiceConfig({ provider: targetProvider, model: nextId });
          }
        }
        if (!quiet) {
          setTestResult({
            ...res,
            message: `${res.message} · ${t("voiceModelsDiscovered", { count: res.models.length })}`,
          });
        }
      } else if (!quiet && res && !res.ok) {
        setTestResult(res);
      }
    } catch (e) {
      if (!quiet) {
        setTestResult({
          ok: false,
          status: 0,
          latencyMs: 0,
          message: e instanceof Error ? e.message : String(e),
        });
      }
    } finally {
      setFetchingModels(false);
    }
  };

  // Auto-discover speech models only in Online mode when entering the Service dock
  useEffect(() => {
    if (dock !== "service" || voiceMode !== "online") return;
    const cleanUrl = baseUrl.trim();
    const canProbeWithoutNewKey =
      Boolean(voice?.hasApiKey) ||
      Boolean(apiKeyInput.trim()) ||
      cleanUrl.startsWith("http://127.") ||
      cleanUrl.startsWith("http://localhost") ||
      cleanUrl.startsWith("http://10.") ||
      cleanUrl.startsWith("http://192.168.") ||
      cleanUrl.startsWith("http://100.");
    if (!cleanUrl || !canProbeWithoutNewKey) return;
    const sig = `${provider}|${cleanUrl}|${Boolean(voice?.hasApiKey)}`;
    if (autoFetchedKeyRef.current === sig) return;
    autoFetchedKeyRef.current = sig;
    void fetchSpeechModels(provider, cleanUrl, true);
  }, [dock, voiceMode, provider, baseUrl, voice?.hasApiKey]);

  const switchDock = (nextDock: VoiceStudioDockId) => {
    setDock(nextDock);
    if (nextDock === "trigger") {
      triggerStageDemo("idle", defaultSpotlightForHoldKey(holdKey));
    } else if (nextDock === "wave") {
      triggerStageDemo("cycle", "wave_listening", 0, true);
    } else if (nextDock === "cursor") {
      triggerStageDemo("idle", "space_cursor");
    } else {
      triggerStageDemo("idle", "none");
    }
  };

  const handleOpacityScrub = (nextPct: number) => {
    setLiveOpacityPct(nextPct);
    triggerStageDemo("listening", "wave_listening", 420);
    if (opacityCommitTimerRef.current !== null) {
      clearTimeout(opacityCommitTimerRef.current);
    }
    opacityCommitTimerRef.current = setTimeout(() => {
      opacityCommitTimerRef.current = null;
      void runAction(() => setVoiceConfig({ waveformOpacityPct: nextPct }));
    }, 170);
  };

  const handleScaleScrub = (nextPct: number) => {
    setLiveScalePct(nextPct);
    triggerStageDemo("listening", "wave_listening", 420);
    if (scaleCommitTimerRef.current !== null) {
      clearTimeout(scaleCommitTimerRef.current);
    }
    scaleCommitTimerRef.current = setTimeout(() => {
      scaleCommitTimerRef.current = null;
      void runAction(() => setVoiceConfig({ waveformScalePct: nextPct }));
    }, 170);
  };

  const handleSelectWaveColor = (nextColor: string) => {
    const clean = normalizeVoiceWaveformColor(nextColor);
    setLiveWaveColor(clean);
    triggerStageDemo("listening", "wave_listening", 0, true);
    void runAction(() => setVoiceConfig({ waveformColor: clean }));
  };

  const selectVoiceMode = (nextMode: VoiceModeId) => {
    if (nextMode === voiceMode) return;
    setTestResult(null);
    void runAction(() => setVoiceConfig({ mode: nextMode }));
  };

  const handleInstallOfflineWorkflow = () => {
    setTestResult(null);
    setInstallingOffline(true);
    void runAction(async () => {
      const next = await installBundle("voice-zh-offline");
      if (next?.bundles?.some((b) => b.id === "voice-zh-offline" && b.installed)) {
        return setVoiceConfig({ mode: "local" });
      }
      return next;
    }).finally(() => setInstallingOffline(false));
  };

  const handleRemoveOfflineWorkflow = () => {
    confirmDestructive({
      title: t("storageAssetVoiceRemoveTitle"),
      description: t("storageAssetVoiceRemoveDesc"),
      cascadeItems: computeAssetUninstallPlan(state, "voice-zh-offline").cascadeKeys.map((k) => t(k)),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () => {
        setTestResult(null);
        void runAction(() => removeBundle("voice-zh-offline"));
      },
    });
  };

  const handleOfflineSelfTest = async () => {
    setTesting(true);
    setTestResult(null);
    setOfflinePipeline({
      runKind: "self_test",
      activeStage: 1,
      released: false,
      totalDurationMs: 0,
      peakMemMb: 0,
      stages: [1, 2, 3, 4, 5].map((stage) => ({
        stage,
        status: stage === 1 ? "running" : "idle",
        durationMs: 0,
        memMb: 0,
        cpuPct: 0,
      })),
    });
    try {
      const res = await testVoiceConnection({ mode: "local" });
      if (res.offlinePipeline) {
        setOfflinePipeline(res.offlinePipeline);
      }
      setTestResult(res);
    } catch (e) {
      setOfflinePipeline(null);
      setTestResult({
        ok: false,
        status: 0,
        latencyMs: 0,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTesting(false);
    }
  };

  const selectProtocol = (next: VoiceProviderId) => {
    if (next === provider) return;
    setTestResult(null);
    setManualModelMode(false);
    if (provider === "openai_compat" && baseUrl.trim() && !baseUrl.includes("elevenlabs.io")) {
      savedOpenaiEndpointRef.current = {
        baseUrl: baseUrl.trim(),
        model: model.trim() || "gpt-4o-mini-transcribe",
      };
    }
    const nextEndpoint =
      next === "elevenlabs"
        ? {
            provider: "elevenlabs" as const,
            baseUrl: "https://api.elevenlabs.io/v1",
            model: model.startsWith("scribe_") ? model : "scribe_v2",
          }
        : {
            provider: "openai_compat" as const,
            baseUrl: savedOpenaiEndpointRef.current.baseUrl || "https://api.openai.com/v1",
            model:
              savedOpenaiEndpointRef.current.model && !savedOpenaiEndpointRef.current.model.startsWith("scribe_")
                ? savedOpenaiEndpointRef.current.model
                : "gpt-4o-mini-transcribe",
          };
    setBaseUrl(nextEndpoint.baseUrl);
    setModel(nextEndpoint.model);
    void runAction(() => setVoiceConfig(nextEndpoint));
  };

  const saveEndpointAndKey = () => {
    setTestResult(null);
    const cleanUrl = baseUrl.trim();
    const cleanModel = model.trim();
    const hadTypedKey = Boolean(apiKeyInput.trim());
    if (provider === "openai_compat" && cleanUrl) {
      savedOpenaiEndpointRef.current = { baseUrl: cleanUrl, model: cleanModel };
    }
    const patch: Record<string, unknown> = {
      mode: "online",
      provider,
      baseUrl: cleanUrl,
      model: cleanModel,
      language: language.trim(),
    };
    if (hadTypedKey) {
      patch.apiKey = apiKeyInput.trim();
    }
    setApiKeyInput("");
    void runAction(async () => {
      const nextSt = await setVoiceConfig(patch);
      if (cleanUrl && (hadTypedKey || nextSt?.voice?.hasApiKey)) {
        autoFetchedKeyRef.current = "";
        void fetchSpeechModels(provider, cleanUrl, true);
      }
      return nextSt;
    });
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const ov: Record<string, unknown> = {
        mode: "online",
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        language: language.trim(),
      };
      if (apiKeyInput.trim()) {
        ov.apiKey = apiKeyInput.trim();
      }
      const res = await testVoiceConnection(ov);
      if (res?.ok && Array.isArray(res.models) && res.models.length > 0) {
        setDiscoveredByProto((prev) => ({
          ...prev,
          [provider]: res.models!,
        }));
        setTestResult({
          ...res,
          message: `${res.message} · ${t("voiceModelsDiscovered", { count: res.models.length })}`,
        });
      } else {
        setTestResult(res);
      }
    } catch (e) {
      setTestResult({
        ok: false,
        status: 0,
        latencyMs: 0,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setTesting(false);
    }
  };

  const remoteModels = discoveredByProto[provider];
  const modelDropdownItems = useMemo(() => {
    const baseList = remoteModels.length > 0 ? remoteModels : FALLBACK_SPEECH_MODELS[provider];
    const items: VoiceRemoteModelItem[] = [...baseList];
    const cur = model.trim();
    if (cur && !items.some((m) => m.id === cur)) {
      items.unshift({
        id: cur,
        label: cur,
        audioTagged: /transcribe|whisper|speech|scribe|asr|stt/i.test(cur),
      });
    }
    return items;
  }, [remoteModels, provider, model]);

  const selectedModelMeta = useMemo(
    () => modelDropdownItems.find((m) => m.id === model.trim()) ?? modelDropdownItems[0],
    [modelDropdownItems, model],
  );

  const openModelDropdownMenu = (anchorEl?: EventTarget | null) => {
    showContextMenu(
      <Menu label={t("voiceModel")}>
        {modelDropdownItems.map((item) => {
          const isSel = !manualModelMode && model.trim() === item.id;
          return (
            <MenuItem
              key={item.id}
              selected={isSel}
              onSelected={() => {
                setManualModelMode(false);
                setModel(item.id);
                void runAction(() => setVoiceConfig({ provider, model: item.id }));
              }}
            >
              {item.audioTagged ? `${item.label}  [${t("voiceModelAudioTag")}]` : item.label}
            </MenuItem>
          );
        })}
        <MenuSeparator />
        <MenuItem
          selected={manualModelMode}
          onSelected={() => {
            setManualModelMode(true);
          }}
        >
          ✎ {t("voiceModelCustomOption")}
        </MenuItem>
      </Menu>,
      (anchorEl || selectTriggerRef.current) ?? undefined,
    );
  };

  const docks: Array<{ id: VoiceStudioDockId; labelKey: Parameters<typeof t>[0]; icon: ReactNode }> = [
    { id: "service", labelKey: "voiceDockService", icon: <VoiceDockIcon kind="service" /> },
    { id: "trigger", labelKey: "voiceDockTrigger", icon: <VoiceDockIcon kind="trigger" /> },
    { id: "wave", labelKey: "voiceDockWave", icon: <VoiceDockIcon kind="wave" /> },
    { id: "cursor", labelKey: "voiceDockCursor", icon: <VoiceDockIcon kind="cursor" /> },
  ];

  const quickChips: Array<{
    id: string;
    labelKey: Parameters<typeof t>[0];
    active: boolean;
    disabled: boolean;
    icon: ReactNode;
    onFocusPreview: () => void;
    onToggle: () => void;
  }> = [
    {
      id: "master",
      labelKey: "voiceChipMaster",
      active: voiceEnabled,
      disabled: !state || !voiceReady,
      icon: <VoiceDockIcon kind="mic" />,
      onFocusPreview: () => triggerStageDemo("idle", defaultSpotlightForHoldKey(holdKey), 500),
      onToggle: () => {
        if (!voiceReady) return;
        const next = !voiceEnabled;
        if (next) triggerStageDemo("idle", defaultSpotlightForHoldKey(holdKey));
        else triggerStageDemo("idle", "none");
        void runAction(() => setVoiceConfig({ enabled: next }));
      },
    },
    {
      id: "wave",
      labelKey: "voiceChipWave",
      active: Boolean(voiceEnabled && waveformEnabled),
      disabled: !state || !voiceEnabled,
      icon: <VoiceDockIcon kind="waveform" />,
      onFocusPreview: () => {
        if (waveformEnabled) triggerStageDemo("listening", "wave_listening", 500);
      },
      onToggle: () => {
        const next = !waveformEnabled;
        if (next) triggerStageDemo("cycle", "wave_listening", 0, true);
        else triggerStageDemo("idle", "none");
        void runAction(() => setVoiceConfig({ waveformEnabled: next }));
      },
    },
    {
      id: "cursor",
      labelKey: "voiceChipCursor",
      active: spaceCursorEnabled,
      disabled: !state,
      icon: <VoiceDockIcon kind="space" />,
      onFocusPreview: () => triggerStageDemo("idle", "space_cursor"),
      onToggle: () => {
        const next = !spaceCursorEnabled;
        triggerStageDemo("idle", next ? "space_cursor" : "none");
        void runAction(() => setCursorConfig({ spaceCursorEnabled: next }));
      },
    },
  ];

  const holdCards: Array<{
    id: VoiceHoldKeyId;
    glyph: "globe" | "emoji" | "off";
    titleKey: Parameters<typeof t>[0];
    badgeKey: Parameters<typeof t>[0];
    spot: VoiceStudioSpotlight;
  }> = [
    {
      id: "SwitchKeys_Layout",
      glyph: "globe",
      titleKey: "voiceHoldGlobe",
      badgeKey: "voiceHoldGlobeBadge",
      spot: "hold_globe",
    },
    {
      id: "SwitchKeys_Steam",
      glyph: "emoji",
      titleKey: "voiceHoldEmoji",
      badgeKey: "voiceHoldEmojiBadge",
      spot: "hold_emoji",
    },
    {
      id: "off",
      glyph: "off",
      titleKey: "voiceHoldOff",
      badgeKey: "voiceHoldOffBadge",
      spot: "none",
    },
  ];

  const physCards: Array<{
    id: VoicePhysicalShortcutId;
    titleKey: Parameters<typeof t>[0];
    badgeKey: Parameters<typeof t>[0];
    spot: VoiceStudioSpotlight;
  }> = [
    { id: "both", titleKey: "voicePhysBoth", badgeKey: "voicePhysBothBadge", spot: "phys_both" },
    { id: "l1_r1", titleKey: "voicePhysChord", badgeKey: "voicePhysChordBadge", spot: "phys_l1_r1" },
    { id: "r3", titleKey: "voicePhysR3", badgeKey: "voicePhysR3Badge", spot: "phys_r3" },
    { id: "off", titleKey: "voicePhysOff", badgeKey: "voicePhysOffBadge", spot: "none" },
  ];

  const auditionPhases: Array<{
    mode: "listening" | "transcribing" | "sweep";
    titleKey: Parameters<typeof t>[0];
  }> = [
    { mode: "listening", titleKey: "voiceWavePhaseListen" },
    { mode: "transcribing", titleKey: "voiceWavePhaseOrbit" },
    { mode: "sweep", titleKey: "voiceWavePhaseSweep" },
  ];

  const offlineStages: Array<{
    num: string;
    titleKey: Parameters<typeof t>[0];
    descKey: Parameters<typeof t>[0];
  }> = [
    { num: "01", titleKey: "voiceStage1Title", descKey: "voiceStage1Desc" },
    { num: "02", titleKey: "voiceStage2Title", descKey: "voiceStage2Desc" },
    { num: "03", titleKey: "voiceStage3Title", descKey: "voiceStage3Desc" },
    { num: "04", titleKey: "voiceStage4Title", descKey: "voiceStage4Desc" },
    { num: "05", titleKey: "voiceStage5Title", descKey: "voiceStage5Desc" },
  ];

  const endpointRoutePreview = useMemo(() => {
    const clean = (baseUrl.trim() || (provider === "elevenlabs" ? "https://api.elevenlabs.io/v1" : "https://api.openai.com/v1")).replace(/\/+$/, "");
    return provider === "elevenlabs"
      ? `POST ${clean}/speech-to-text`
      : `POST ${clean}/audio/transcriptions`;
  }, [baseUrl, provider]);

  return (
    <Focusable className="kb-wysiwyg-studio" flow-children="column">
      {/* Compact Keyboard-Fitted Live Stage — Adapts height to actual keyboard size without positioning hotspots */}
      <SimulatedOskPreview
        cfg={draftAppearance}
        trailEnabled={state?.swipe?.trailEnabled ?? true}
        onLivePatch={patchAppearanceLive}
        voiceStudio={{
          enabled: voiceEnabled,
          ready: voiceReady,
          waveformEnabled,
          waveformOpacityPct: liveOpacityPct,
          waveformScalePct: liveScalePct,
          waveformColor: liveWaveColor,
          holdKey,
          physicalShortcut,
          spaceCursorEnabled,
          spotlight,
          demoMode: stageDemo.mode,
          demoNonce: stageDemo.nonce,
        }}
      />

      {/* Middle Iconic Studio Dock Switcher + Quick Toggle Chips */}
      <FocusGrid className="kb-studio-dockbar">
        <div className="kb-dock-tabs">
          {docks.map((d) => {
            const isAct = dock === d.id;
            return (
              <Focusable
                key={d.id}
                noFocusRing
                className={`kb-dock-tab${isAct ? " active" : ""}`}
                onActivate={() => switchDock(d.id)}
                onOKButton={() => switchDock(d.id)}
                onClick={() => switchDock(d.id)}
                onOKActionDescription={t(d.labelKey)}
                role="tab"
                aria-selected={isAct}
              >
                {d.icon}
                <span>{t(d.labelKey)}</span>
              </Focusable>
            );
          })}
        </div>

        <div className="kb-quick-chips">
          {quickChips.map((chip) =>
            chip.disabled ? (
              <div
                key={chip.id}
                className={`kb-icon-chip${chip.active ? " on" : ""} disabled`}
                role="switch"
                aria-checked={chip.active}
                aria-disabled="true"
              >
                {chip.icon}
                <span>{t(chip.labelKey)}</span>
              </div>
            ) : (
              <Focusable
                key={chip.id}
                noFocusRing
                className={`kb-icon-chip${chip.active ? " on" : ""}`}
                onGamepadFocus={chip.onFocusPreview}
                onFocus={chip.onFocusPreview}
                onMouseEnter={chip.onFocusPreview}
                onActivate={chip.onToggle}
                onOKButton={chip.onToggle}
                onClick={chip.onToggle}
                onOKActionDescription={t(chip.labelKey)}
                role="switch"
                aria-checked={chip.active}
              >
                {chip.icon}
                <span>{t(chip.labelKey)}</span>
              </Focusable>
            ),
          )}
        </div>
      </FocusGrid>

      {/* Lower Active Control Dock */}
      <div className="kb-studio-dock-pane">
        {dock === "trigger" && (
          <LockedSection
            locked={!voiceEnabled}
            reason={voiceReady ? t("lockNeedVoiceOn") : t("lockNeedVoiceEngine")}
          >
            <div className="kb-u-col kb-u-gap-6">
              <div className="kb-voice-subhead">
                <span>{t("voiceHoldKeyLabel")}</span>
              </div>
              <FocusGrid className="kb-studio-grid-3" focusable={Boolean(state && voiceEnabled)}>
                {holdCards.map((item) => {
                  const isAct = holdKey === item.id;
                  const previewThis = () => {
                    triggerStageDemo("idle", item.spot, 200);
                  };
                  const selectThis = () => {
                    triggerStageDemo("idle", item.spot);
                    void runAction(() => setVoiceConfig({ holdKey: item.id }));
                  };
                  return (
                    <LockableFocusable
                      key={item.id}
                      noFocusRing
                      className={`kb-iconic-card${isAct ? " active" : ""}`}
                      onGamepadFocus={previewThis}
                      onFocus={previewThis}
                      onMouseEnter={previewThis}
                      onActivate={selectThis}
                      onOKButton={selectThis}
                      onClick={selectThis}
                      onOKActionDescription={t(item.titleKey)}
                    >
                      <VoiceHoldKeyGlyph kind={item.glyph} />
                      <div className="kb-u-minw0" style={{ flex: 1 }}>
                        <div className="kb-list-title" style={{ fontSize: "11px" }}>
                          {t(item.titleKey)}
                        </div>
                        <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>
                          {t(item.badgeKey)}
                        </span>
                      </div>
                    </LockableFocusable>
                  );
                })}
              </FocusGrid>

              <div className="kb-voice-subhead">
                <span>{t("voicePhysicalLabel")}</span>
              </div>
              <FocusGrid className="kb-studio-grid-4" focusable={Boolean(state && voiceEnabled)}>
                {physCards.map((item) => {
                  const isAct = physicalShortcut === item.id;
                  const previewThis = () => {
                    triggerStageDemo("idle", item.spot, 200);
                  };
                  const selectThis = () => {
                    triggerStageDemo("idle", item.spot);
                    void runAction(() => setVoiceConfig({ physicalShortcut: item.id }));
                  };
                  return (
                    <LockableFocusable
                      key={item.id}
                      noFocusRing
                      className={`kb-iconic-card${isAct ? " active" : ""}`}
                      onGamepadFocus={previewThis}
                      onFocus={previewThis}
                      onMouseEnter={previewThis}
                      onActivate={selectThis}
                      onOKButton={selectThis}
                      onClick={selectThis}
                      onOKActionDescription={t(item.titleKey)}
                    >
                      <GamepadPttGlyph kind={item.id} />
                      <div className="kb-u-minw0" style={{ flex: 1 }}>
                        <div className="kb-list-title" style={{ fontSize: "10.5px" }}>
                          {t(item.titleKey)}
                        </div>
                        <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>
                          {t(item.badgeKey)}
                        </span>
                      </div>
                    </LockableFocusable>
                  );
                })}
              </FocusGrid>
            </div>
          </LockedSection>
        )}

        {dock === "wave" && (
          <LockedSection
            locked={!voiceEnabled}
            reason={voiceReady ? t("lockNeedVoiceOn") : t("lockNeedVoiceEngine")}
          >
            <div className="kb-u-col kb-u-gap-6">
              <FocusGrid focusable={Boolean(state && voiceEnabled)}>
                <ToggleRow
                  icon={<VoiceDockIcon kind="waveform" />}
                  title={t("voiceWaveform")}
                  description={t("voiceWaveShortDesc")}
                  checked={waveformEnabled}
                  disabled={!state}
                  onPreviewFocus={() => {
                    if (waveformEnabled) triggerStageDemo("listening", "wave_listening", 400);
                  }}
                  onChange={(next) => {
                    if (next) triggerStageDemo("cycle", "wave_listening", 0, true);
                    else triggerStageDemo("idle", "none");
                    void runAction(() => setVoiceConfig({ waveformEnabled: next }));
                  }}
                />
              </FocusGrid>

              <LockedSection locked={!waveformEnabled} reason={t("lockNeedWaveformOn")}>
                <div className="kb-u-col kb-u-gap-6">
                  <FocusGrid className="kb-studio-grid-2" focusable={Boolean(state && voiceEnabled && waveformEnabled)}>
                    <KbSliderTile
                      icon={<WaveScaleGlyph scalePct={liveScalePct} accent={effectiveWaveAccentHex} />}
                      label={t("voiceWaveformScale")}
                      hint={t("voiceWaveformScaleHint")}
                      value={liveScalePct}
                      min={40}
                      max={200}
                      step={10}
                      unit="%"
                      defaultValue={DEFAULT_VOICE_WAVEFORM_SCALE_PCT}
                      disabled={!state}
                      onPreviewFocus={() => {
                        triggerStageDemo("listening", "wave_listening", 360);
                      }}
                      onChange={handleScaleScrub}
                    />
                    <KbSliderTile
                      icon={<OpacityGlyph alpha={liveOpacityPct / 100} accent={effectiveWaveAccentHex} />}
                      label={t("voiceWaveformOpacity")}
                      hint={t("voiceWaveformOpacityHint")}
                      value={liveOpacityPct}
                      min={10}
                      max={100}
                      step={5}
                      unit="%"
                      defaultValue={DEFAULT_VOICE_WAVEFORM_OPACITY_PCT}
                      disabled={!state}
                      onPreviewFocus={() => {
                        triggerStageDemo("listening", "wave_listening", 360);
                      }}
                      onChange={handleOpacityScrub}
                    />
                  </FocusGrid>

                  <div className="kb-wave-audition-bar" style={{ flexWrap: "wrap" }}>
                    <span className="kb-wave-audition-label">
                      <i className="kb-swatch-dot" style={{ background: effectiveWaveAccentHex }} />
                      <span>{t("voiceWaveformColorLabel")}</span>
                    </span>
                    <FocusGrid
                      style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}
                      focusable={Boolean(state && voiceEnabled && waveformEnabled)}
                    >
                      {VOICE_WAVE_COLOR_SWATCHES.map((sw) => {
                        const isAct = liveWaveColor === sw.id;
                        const dotBg =
                          sw.id === "theme"
                            ? `linear-gradient(135deg, ${resolvedThemeWaveHex} 0%, #52e5a8 100%)`
                            : sw.hex!;
                        return (
                          <LockableFocusable
                            key={sw.id}
                            noFocusRing
                            className={`kb-color-chip${isAct ? " active" : ""}`}
                            onGamepadFocus={() => {
                              if (waveformEnabled) triggerStageDemo("listening", "wave_listening", 320);
                            }}
                            onFocus={() => {
                              if (waveformEnabled) triggerStageDemo("listening", "wave_listening", 320);
                            }}
                            onActivate={() => handleSelectWaveColor(sw.id)}
                            onOKButton={() => handleSelectWaveColor(sw.id)}
                            onClick={() => handleSelectWaveColor(sw.id)}
                            onOKActionDescription={t(sw.labelKey)}
                          >
                            <i className="kb-swatch-dot" style={{ background: dotBg }} />
                            {t(sw.labelKey)}
                          </LockableFocusable>
                        );
                      })}
                    </FocusGrid>
                  </div>

                  <div className="kb-wave-audition-bar">
                    <span className="kb-wave-audition-label">
                      <FaPlay aria-hidden="true" style={{ fontSize: "8.5px", color: "var(--kb-cyan)" }} />
                      <span>{t("voiceWaveAuditionLabel")}</span>
                    </span>

                    <FocusGrid className="kb-wave-audition-steps" focusable={Boolean(state && voiceEnabled && waveformEnabled)}>
                      {auditionPhases.map((step, idx) => {
                        const isPlayingNow = playingAudition === step.mode;
                        const audition = (throttle = 0) => {
                          triggerStageDemo(step.mode, "wave_listening", throttle, true);
                        };
                        return (
                          <div key={step.mode} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            {idx > 0 && <span className="kb-wave-step-arrow" aria-hidden="true">→</span>}
                            <LockableFocusable
                              noFocusRing
                              className={`kb-wave-play-pill${isPlayingNow ? " is-playing" : ""}`}
                              onGamepadFocus={() => {
                                if (waveformEnabled) triggerStageDemo(step.mode, "wave_listening", 260, true);
                              }}
                              onFocus={() => {
                                if (waveformEnabled) triggerStageDemo(step.mode, "wave_listening", 260, true);
                              }}
                              onActivate={() => audition(0)}
                              onOKButton={() => audition(0)}
                              onClick={() => audition(0)}
                              onOKActionDescription={t(step.titleKey)}
                              role="button"
                            >
                              <FaPlay aria-hidden="true" style={{ fontSize: "7.5px" }} />
                              <span>{t(step.titleKey)}</span>
                            </LockableFocusable>
                          </div>
                        );
                      })}

                      <span className="kb-wave-step-sep" aria-hidden="true" />

                      <LockableFocusable
                        noFocusRing
                        className={`kb-wave-play-pill${playingAudition === "cycle" ? " is-playing" : ""}`}
                        onActivate={() => triggerStageDemo("cycle", "wave_listening", 0, true)}
                        onOKButton={() => triggerStageDemo("cycle", "wave_listening", 0, true)}
                        onClick={() => triggerStageDemo("cycle", "wave_listening", 0, true)}
                        onOKActionDescription={t("voiceWaveReplayFull")}
                        role="button"
                      >
                        <FaPlay aria-hidden="true" style={{ fontSize: "7.5px", color: "var(--kb-mint)" }} />
                        <span>{t("voiceWaveReplayFull")}</span>
                      </LockableFocusable>
                    </FocusGrid>
                  </div>
                </div>
              </LockedSection>
            </div>
          </LockedSection>
        )}

        {dock === "cursor" && (
          <FocusGrid focusable={Boolean(state)}>
            <ToggleRow
              icon={<SpaceScrubGlyph active={spaceCursorEnabled} />}
              title={t("spaceCursorEnable")}
              description={t("spaceCursorDesc")}
              checked={spaceCursorEnabled}
              disabled={!state}
              onPreviewFocus={() => triggerStageDemo("idle", "space_cursor")}
              onChange={(next) => {
                triggerStageDemo("idle", next ? "space_cursor" : "none");
                void runAction(() => setCursorConfig({ spaceCursorEnabled: next }));
              }}
            />
          </FocusGrid>
        )}

        {dock === "service" && (
          <div className="kb-voice-service-shell">
            {/* Top Dual-Scheme Folder Tabs (Local Offline Workflow vs Online Service) + Dynamic Status Badge */}
            <div className="kb-voice-proto-header">
              <FocusGrid className="kb-voice-proto-tabs" focusable={Boolean(state)}>
                <Focusable
                  noFocusRing
                  className={`kb-voice-proto-tab${voiceMode === "local" ? " active" : ""}`}
                  onActivate={() => selectVoiceMode("local")}
                  onOKButton={() => selectVoiceMode("local")}
                  onClick={() => selectVoiceMode("local")}
                  onOKActionDescription={t("voiceModeLocalTab")}
                  role="tab"
                  aria-selected={voiceMode === "local"}
                >
                  <AsrProtocolGlyph kind="local_workflow" />
                  <span>{t("voiceModeLocalTab")}</span>
                </Focusable>

                <Focusable
                  noFocusRing
                  className={`kb-voice-proto-tab${voiceMode === "online" ? " active" : ""}`}
                  onActivate={() => selectVoiceMode("online")}
                  onOKButton={() => selectVoiceMode("online")}
                  onClick={() => selectVoiceMode("online")}
                  onOKActionDescription={t("voiceModeOnlineTab")}
                  role="tab"
                  aria-selected={voiceMode === "online"}
                >
                  <AsrProtocolGlyph kind="online_cloud" />
                  <span>{t("voiceModeOnlineTab")}</span>
                </Focusable>
              </FocusGrid>

              {voiceMode === "local" ? (
                offlineInstalled ? (
                  <span className="kb-key-status-badge is-ok">
                    <FaCheckCircle aria-hidden="true" />
                    <span>{t("voiceLocalReadyBadge")}</span>
                  </span>
                ) : (
                  <span className="kb-key-status-badge is-warn">
                    <FaExclamationTriangle aria-hidden="true" />
                    <span>{t("voiceLocalMissingBadge")}</span>
                  </span>
                )
              ) : voice?.hasApiKey ? (
                <span className="kb-key-status-badge is-ok">
                  <FaCheckCircle aria-hidden="true" />
                  <span>{t("voiceKeySaved", { preview: voice.apiKeyPreview })}</span>
                </span>
              ) : (
                <span className="kb-key-status-badge is-warn">
                  <FaExclamationTriangle aria-hidden="true" />
                  <span>{t("voiceKeyUnset")}</span>
                </span>
              )}
            </div>

            {voiceMode === "local" ? (
              <div className="kb-voice-proto-body">
                <div className="kb-voice-subhead" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span>{t("voiceLocalPipelineLabel")}</span>
                  {offlinePipeline && offlinePipeline.activeStage > 0 ? (
                    <span className="kb-offline-live-pill is-running">
                      {t("voiceLocalSummaryRunning", { stage: offlinePipeline.activeStage })}
                    </span>
                  ) : offlinePipeline?.released ? (
                    <span className="kb-offline-live-pill is-released">
                      {t("voiceLocalSummaryReleased", {
                        ms: Math.round(offlinePipeline.totalDurationMs),
                        mb: Math.round(offlinePipeline.peakMemMb),
                      })}
                    </span>
                  ) : null}
                </div>

                <div className="kb-offline-pipeline">
                  {offlineStages.map((stg, idx) => {
                    const stageNum = idx + 1;
                    const metric = offlinePipeline?.stages?.find((s) => s.stage === stageNum);
                    const isStageRunning =
                      offlinePipeline?.activeStage === stageNum || metric?.status === "running";
                    const isStageDone = metric?.status === "done";
                    const isStageSkipped = metric?.status === "skipped";
                    const isStageReleased = Boolean(
                      offlinePipeline?.released && (isStageDone || isStageSkipped),
                    );
                    const fmtMs = (ms: number) =>
                      ms >= 100 ? `${Math.round(ms)} ms` : `${ms.toFixed(1)} ms`;
                    const fmtMb = (mb: number) =>
                      mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
                    const fmtCpu = (pct: number) =>
                      `CPU ${pct >= 10 ? Math.round(pct) : pct.toFixed(1)}%`;

                    return (
                      <div
                        key={stg.num}
                        className={`kb-offline-node${offlineInstalled ? " is-ready" : ""}${
                          isStageRunning ? " is-active-stage" : ""
                        }${isStageDone && !isStageRunning ? " is-stage-done" : ""}${
                          isStageReleased ? " is-stage-released" : ""
                        }`}
                      >
                        <div className="kb-offline-step-head">
                          <span className="kb-offline-step-num" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <OfflineStageGlyph stage={stg.num} />
                            <span>{stg.num}</span>
                          </span>
                          {isStageRunning ? (
                            <span className="kb-offline-stage-tag is-running">
                              {t("voiceLocalStageRunning")}
                            </span>
                          ) : isStageReleased ? (
                            <span className="kb-offline-stage-tag is-released">
                              {t("voiceLocalStageReleased")}
                            </span>
                          ) : null}
                        </div>
                        <span className="kb-offline-step-title">{t(stg.titleKey)}</span>
                        <span className="kb-offline-step-desc">{t(stg.descKey)}</span>
                        {(isStageRunning || isStageDone || isStageSkipped) && metric && (
                          <div className="kb-offline-stage-metrics">
                            {isStageRunning ? (
                              <span className="kb-offline-metric-running">
                                {t("voiceLocalStageRunning")}…
                              </span>
                            ) : isStageDone ? (
                              <>
                                <span className="kb-offline-metric-time">
                                  {fmtMs(metric.durationMs)}
                                </span>
                                <span className="kb-offline-metric-res">
                                  {fmtMb(metric.memMb)} · {fmtCpu(metric.cpuPct)}
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="kb-offline-metric-time">
                                  {t("voiceLocalStageSkipped")}
                                </span>
                                <span className="kb-offline-metric-res">0 MB · CPU 0%</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className={`kb-offline-status-card${offlineInstalled ? " is-ready" : ""}`}>
                  <div className="kb-u-minw0" style={{ flex: "1 1 240px", display: "flex", alignItems: "center", gap: 10 }}>
                    <span
                      className={`kb-tile-icon ${
                        (offlineInstalled && voiceEnabled && (offlineBundle?.enabled ?? true)) || taskRunning
                          ? "is-on"
                          : "is-off"
                      }`}
                    >
                      <OfflineVoiceEngineIcon
                        active={Boolean(
                          (offlineInstalled && voiceEnabled && (offlineBundle?.enabled ?? true)) || taskRunning,
                        )}
                      />
                    </span>
                    <div className="kb-u-minw0" style={{ flex: 1 }}>
                      <div className="kb-list-title" style={{ fontSize: "11px" }}>
                        {offlineInstalled
                          ? t("voiceLocalReadyTitle")
                          : t("voiceLocalUninstalledTitle")}
                      </div>
                      <div
                        style={{
                          fontSize: "10px",
                          color: "var(--kb-muted)",
                          marginTop: 3,
                          lineHeight: 1.38,
                        }}
                      >
                        {offlineInstalled
                          ? t("voiceLocalReadyDesc")
                          : t("voiceLocalUninstalledDesc")}
                      </div>
                      {isOfflineTaskActive && (
                        <div style={{ marginTop: 5 }}>
                          <div style={{ fontSize: "9.8px", color: state?.task?.status === "paused" ? "#f6c177" : "var(--kb-cyan)" }}>
                            {(state?.task?.status === "running" || state?.task?.status === "paused") && state?.task?.message
                              ? state.task.message
                              : t("voiceLocalDownloading")}
                          </div>
                          <div className="kb-offline-prog-track">
                            <div
                              className="kb-offline-prog-fill"
                              style={{ width: `${Math.max(5, state?.task?.progress ?? 8)}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <FocusGrid
                    className="kb-voice-chip-row"
                    style={{ justifyContent: "flex-end" }}
                    focusable={Boolean(state)}
                  >
                    {offlineInstalled ? (
                      <>
                        <ToggleRow
                          title={voiceEnabled ? t("commonEnabled") : t("commonDisabled")}
                          checked={Boolean(voiceEnabled && (offlineBundle?.enabled ?? true))}
                          disabled={taskRunning}
                          onChange={(next) => void runAction(() => setBundleEnabled("voice-zh-offline", next))}
                        />
                        <ActionButton
                          variant="danger"
                          disabled={taskRunning}
                          onClick={handleRemoveOfflineWorkflow}
                        >
                          <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
                        </ActionButton>
                      </>
                    ) : (
                      <DownloadTaskControls
                        targetId="voice-zh-offline"
                        task={state?.task}
                        optimisticBusy={installingOffline}
                        defaultResumable={true}
                        fallbackMatch={taskRunning}
                        onResume={handleInstallOfflineWorkflow}
                        idleNode={
                          <ActionButton
                            variant="primary"
                            disabled={taskRunning}
                            onClick={handleInstallOfflineWorkflow}
                          >
                            <FaDownload aria-hidden="true" /> {t("voiceLocalDownloadBtn")}
                          </ActionButton>
                        }
                      />
                    )}
                  </FocusGrid>
                </div>

                {offlineInstalled && (
                  <div
                    className={`kb-offline-selftest-row${
                      testing || (offlinePipeline?.activeStage ?? 0) > 0 ? " is-running" : ""
                    }`}
                  >
                    <div className="kb-u-minw0" style={{ flex: "1 1 240px", display: "flex", alignItems: "center", gap: 10 }}>
                      <span
                        className={`kb-tile-icon ${
                          testing || (offlinePipeline?.activeStage ?? 0) > 0 ? "is-on" : "is-off"
                        }`}
                      >
                        <OfflineSelfTestIcon
                          active={Boolean(testing || (offlinePipeline?.activeStage ?? 0) > 0)}
                        />
                      </span>
                      <div className="kb-u-minw0" style={{ flex: 1 }}>
                        <div className="kb-list-title" style={{ fontSize: "11px" }}>
                          {t("voiceLocalSelfTestRowTitle")}
                        </div>
                        <div
                          style={{
                            fontSize: "9.6px",
                            color: "var(--kb-muted)",
                            marginTop: 2,
                            lineHeight: 1.35,
                          }}
                        >
                          {t("voiceLocalSelfTestRowDesc")}
                        </div>
                      </div>
                    </div>
                    <FocusGrid
                      className="kb-voice-chip-row"
                      style={{ justifyContent: "flex-end", flexShrink: 0 }}
                      focusable={Boolean(state)}
                    >
                      <ActionButton
                        variant="ghost"
                        disabled={testing || taskRunning}
                        onClick={() => void handleOfflineSelfTest()}
                      >
                        <FaPlay aria-hidden="true" />{" "}
                        {testing ? t("voiceTesting") : t("voiceLocalSelfTestBtn")}
                      </ActionButton>
                    </FocusGrid>
                  </div>
                )}

                {testResult && (
                  <div
                    className={`kb-voice-test-banner ${testResult.ok ? "is-ok" : "is-err"}`}
                    style={{ marginTop: 2 }}
                  >
                    {testResult.message}
                  </div>
                )}
              </div>
            ) : (
              <div className="kb-voice-proto-body">
                {/* Online Sub-Protocol Selector + Route Preview */}
                <div className="kb-voice-subproto-bar">
                  <FocusGrid className="kb-voice-subproto-pills" focusable={Boolean(state)}>
                    <Focusable
                      noFocusRing
                      className={`kb-voice-subproto-pill${provider === "openai_compat" ? " active" : ""}`}
                      onActivate={() => selectProtocol("openai_compat")}
                      onOKButton={() => selectProtocol("openai_compat")}
                      onClick={() => selectProtocol("openai_compat")}
                      onOKActionDescription={t("voiceProviderOpenai")}
                      role="tab"
                      aria-selected={provider === "openai_compat"}
                    >
                      <AsrProtocolGlyph kind="openai_compat" />
                      <span>{t("voiceProviderOpenai")}</span>
                    </Focusable>

                    <Focusable
                      noFocusRing
                      className={`kb-voice-subproto-pill${provider === "elevenlabs" ? " active" : ""}`}
                      onActivate={() => selectProtocol("elevenlabs")}
                      onOKButton={() => selectProtocol("elevenlabs")}
                      onClick={() => selectProtocol("elevenlabs")}
                      onOKActionDescription={t("voiceProviderEleven")}
                      role="tab"
                      aria-selected={provider === "elevenlabs"}
                    >
                      <AsrProtocolGlyph kind="elevenlabs" />
                      <span>{t("voiceProviderEleven")}</span>
                    </Focusable>
                  </FocusGrid>

                  <div className="kb-voice-proto-route">
                    <code>{endpointRoutePreview}</code>
                  </div>
                </div>

                <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "start" }} focusable={Boolean(state)}>
                  <TextInputField
                    label={t("voiceBaseUrl")}
                    prefix="URL"
                    mono
                    value={baseUrl}
                    placeholder={
                      provider === "elevenlabs"
                        ? "https://api.elevenlabs.io/v1"
                        : "https://api.openai.com/v1"
                    }
                    onChange={setBaseUrl}
                  />

                  <TextInputField
                    label={t("voiceApiKey")}
                    prefix="KEY"
                    mono
                    value={apiKeyInput}
                    placeholder={
                      voice?.hasApiKey
                        ? t("voiceApiKeyPlaceholder", { preview: voice.apiKeyPreview })
                        : t("voiceApiKeyEmptyPlaceholder")
                    }
                    onChange={setApiKeyInput}
                  />

                  {/* Speech Model Field: Dropdown First (from /models audio filter), Manual Input Fallback Second */}
                  {manualModelMode ? (
                    <TextInputField
                      label={t("voiceModel")}
                      hint={
                        remoteModels.length > 0
                          ? t("voiceModelsDiscovered", { count: remoteModels.length })
                          : undefined
                      }
                      prefix="MDL"
                      mono
                      value={model}
                      placeholder={provider === "elevenlabs" ? "scribe_v2" : "gpt-4o-mini-transcribe"}
                      onChange={setModel}
                      trailing={
                        <Focusable
                          noFocusRing
                          className="kb-field-mini-btn"
                          onActivate={(ev) => openModelDropdownMenu(ev?.currentTarget)}
                          onOKButton={(ev) => openModelDropdownMenu(ev?.currentTarget)}
                          onClick={(ev) => openModelDropdownMenu(ev.currentTarget)}
                          onOKActionDescription={t("voiceModelBackToList")}
                          role="button"
                        >
                          <span>{t("voiceModelBackToList")} ▾</span>
                        </Focusable>
                      }
                    />
                  ) : (
                    <div className="kb-field-tile">
                      <div className="kb-field-top">
                        <span className="kb-field-label">{t("voiceModel")}</span>
                        {remoteModels.length > 0 && (
                          <span className="kb-field-hint" style={{ color: "var(--kb-mint)" }}>
                            {t("voiceModelsDiscovered", { count: remoteModels.length })}
                          </span>
                        )}
                      </div>
                      <Focusable
                        className="kb-field-row"
                        flow-children="row"
                        navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
                      >
                        <div className="kb-field-box is-select-box">
                          <span className="kb-field-prefix">MDL</span>
                          <Focusable
                            ref={selectTriggerRef}
                            noFocusRing
                            className="kb-select-trigger"
                            onActivate={(ev) => openModelDropdownMenu(ev?.currentTarget)}
                            onOKButton={(ev) => openModelDropdownMenu(ev?.currentTarget)}
                            onClick={(ev) => openModelDropdownMenu(ev.currentTarget)}
                            onOKActionDescription={t("voiceModel")}
                            role="button"
                            aria-haspopup="listbox"
                          >
                            <span className="kb-select-val">{selectedModelMeta?.label || model || "—"}</span>
                            {selectedModelMeta?.audioTagged && (
                              <span className="kb-select-audio-tag">{t("voiceModelAudioTag")}</span>
                            )}
                            <span aria-hidden="true" style={{ fontSize: "10px", opacity: 0.72 }}>▾</span>
                          </Focusable>
                        </div>
                        <Focusable
                          noFocusRing
                          className="kb-field-mini-btn"
                          onActivate={() => void fetchSpeechModels(provider, baseUrl, false)}
                          onOKButton={() => void fetchSpeechModels(provider, baseUrl, false)}
                          onClick={() => void fetchSpeechModels(provider, baseUrl, false)}
                          onOKActionDescription={t("voiceFetchModelsBtn")}
                          role="button"
                        >
                          <FaSyncAlt aria-hidden="true" style={{ fontSize: "9px" }} />
                          <span>{fetchingModels ? t("voiceFetchingModels") : t("voiceFetchModelsBtn")}</span>
                        </Focusable>
                      </Focusable>
                    </div>
                  )}

                  <TextInputField
                    label={t("voiceLanguage")}
                    prefix="LNG"
                    mono
                    value={language}
                    placeholder="zh / en"
                    onChange={setLanguage}
                  />
                </FocusGrid>

                <div className="kb-u-between kb-u-wrap kb-u-gap-8" style={{ marginTop: 2 }}>
                  <div className="kb-u-minw0" style={{ flex: 1 }}>
                    {testResult && (
                      <div
                        className={`kb-voice-test-banner ${testResult.ok ? "is-ok" : "is-err"}`}
                        style={{ marginTop: 0 }}
                      >
                        {testResult.message}
                      </div>
                    )}
                  </div>

                  <FocusGrid className="kb-voice-chip-row" style={{ justifyContent: "flex-end" }} focusable={Boolean(state)}>
                    {voice?.hasApiKey && (
                      <ActionButton
                        variant="danger"
                        onClick={() => {
                          setApiKeyInput("");
                          setTestResult(null);
                          void runAction(() => setVoiceConfig({ apiKey: "" }));
                        }}
                      >
                        {t("voiceClearKey")}
                      </ActionButton>
                    )}
                    <ActionButton variant="ghost" disabled={testing} onClick={() => void handleTest()}>
                      <FaKey aria-hidden="true" /> {testing ? t("voiceTesting") : t("voiceTestBtn")}
                    </ActionButton>
                    <ActionButton variant="primary" onClick={saveEndpointAndKey}>
                      {t("voiceSaveEndpoint")}
                    </ActionButton>
                  </FocusGrid>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Focusable>
  );
}
