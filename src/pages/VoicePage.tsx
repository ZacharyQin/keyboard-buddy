import { Focusable } from "@decky/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { FaKey } from "react-icons/fa";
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
  WaveStageGlyph,
} from "../appearance/StudioIcons";
import { DEFAULT_APPEARANCE_CONFIG } from "../appearance/themes";
import { DEFAULT_VOICE_WAVEFORM_OPACITY_PCT } from "../appearance/voice-waveform";
import { setVoiceConfig, testVoiceConnection } from "../backend";
import {
  ActionButton,
  FocusGrid,
  KbSliderTile,
  StatusPill,
  TextInputField,
} from "../components";
import { kbApp } from "../effect/live.ts";
import { t } from "../i18n";
import type {
  AppearanceConfig,
  AppearanceState,
  PluginState,
  VoiceHoldKeyId,
  VoicePhysicalShortcutId,
  VoiceProviderId,
  VoiceTestResult,
} from "../types";

type VoiceStudioDockId = "trigger" | "wave" | "cursor" | "service";

const STANDARD_MODEL_CHIPS: Record<VoiceProviderId, string[]> = {
  openai_compat: ["gpt-4o-mini-transcribe", "gpt-4o-transcribe", "whisper-1"],
  elevenlabs: ["scribe_v2", "scribe_v1"],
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
  const voiceEnabled = voice?.enabled ?? true;
  const waveformEnabled = voice?.waveformEnabled ?? true;
  const holdKey: VoiceHoldKeyId = voice?.holdKey ?? "SwitchKeys_Layout";
  const physicalShortcut: VoicePhysicalShortcutId = voice?.physicalShortcut ?? "both";
  const spaceCursorEnabled = voice?.spaceCursorEnabled ?? true;
  const provider: VoiceProviderId = voice?.provider === "elevenlabs" ? "elevenlabs" : "openai_compat";

  const [dock, setDock] = useState<VoiceStudioDockId>("trigger");
  const [spotlight, setSpotlight] = useState<VoiceStudioSpotlight>(() =>
    defaultSpotlightForHoldKey(holdKey),
  );
  const [activeWaveCard, setActiveWaveCard] = useState<VoiceStudioDemoMode>("listening");
  const [stageDemo, setStageDemo] = useState<{ mode: VoiceStudioDemoMode; nonce: number }>({
    mode: "idle",
    nonce: 0,
  });

  const [liveOpacityPct, setLiveOpacityPct] = useState(
    voice?.waveformOpacityPct ?? DEFAULT_VOICE_WAVEFORM_OPACITY_PCT,
  );
  const opacityCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastWavePreviewAtRef = useRef(0);

  const [baseUrl, setBaseUrl] = useState(voice?.baseUrl ?? "https://api.openai.com/v1");
  const [model, setModel] = useState(voice?.model ?? "gpt-4o-mini-transcribe");
  const [language, setLanguage] = useState(voice?.language ?? "");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<VoiceTestResult | null>(null);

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
      void kbApp.flushAppearanceNow();
    };
  }, []);

  useEffect(() => {
    if (voice?.waveformOpacityPct !== undefined) {
      setLiveOpacityPct(voice.waveformOpacityPct);
    }
  }, [voice?.waveformOpacityPct]);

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
  };

  const switchDock = (nextDock: VoiceStudioDockId) => {
    setDock(nextDock);
    if (nextDock === "trigger") {
      triggerStageDemo("listening", defaultSpotlightForHoldKey(holdKey));
    } else if (nextDock === "wave") {
      setActiveWaveCard("cycle");
      triggerStageDemo("cycle", "wave_listening");
    } else if (nextDock === "cursor") {
      triggerStageDemo("idle", "space_cursor");
    } else {
      triggerStageDemo("idle", "none");
    }
  };

  const handleOpacityScrub = (nextPct: number) => {
    setLiveOpacityPct(nextPct);
    const previewMode: VoiceStudioDemoMode =
      activeWaveCard === "transcribing" ? "transcribing" : "listening";
    triggerStageDemo(previewMode, "wave_listening", 420);
    if (opacityCommitTimerRef.current !== null) {
      clearTimeout(opacityCommitTimerRef.current);
    }
    opacityCommitTimerRef.current = setTimeout(() => {
      opacityCommitTimerRef.current = null;
      void runAction(() => setVoiceConfig({ waveformOpacityPct: nextPct }));
    }, 170);
  };

  const selectProtocol = (next: VoiceProviderId) => {
    setTestResult(null);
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
    if (provider === "openai_compat" && cleanUrl) {
      savedOpenaiEndpointRef.current = { baseUrl: cleanUrl, model: cleanModel };
    }
    const patch: Record<string, unknown> = {
      provider,
      baseUrl: cleanUrl,
      model: cleanModel,
      language: language.trim(),
    };
    if (apiKeyInput.trim()) {
      patch.apiKey = apiKeyInput.trim();
    }
    setApiKeyInput("");
    void runAction(() => setVoiceConfig(patch));
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const ov: Record<string, unknown> = {
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        language: language.trim(),
      };
      if (apiKeyInput.trim()) {
        ov.apiKey = apiKeyInput.trim();
      }
      const res = await testVoiceConnection(ov);
      setTestResult(res);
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

  const docks: Array<{ id: VoiceStudioDockId; labelKey: Parameters<typeof t>[0]; icon: ReactNode }> = [
    { id: "trigger", labelKey: "voiceDockTrigger", icon: <VoiceDockIcon kind="trigger" /> },
    { id: "wave", labelKey: "voiceDockWave", icon: <VoiceDockIcon kind="wave" /> },
    { id: "cursor", labelKey: "voiceDockCursor", icon: <VoiceDockIcon kind="cursor" /> },
    { id: "service", labelKey: "voiceDockService", icon: <VoiceDockIcon kind="service" /> },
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
      disabled: !state,
      icon: <VoiceDockIcon kind="mic" />,
      onFocusPreview: () => triggerStageDemo("listening", defaultSpotlightForHoldKey(holdKey), 500),
      onToggle: () => {
        const next = !voiceEnabled;
        if (next) triggerStageDemo("listening", defaultSpotlightForHoldKey(holdKey));
        else triggerStageDemo("idle", "none");
        void runAction(() => setVoiceConfig({ enabled: next }));
      },
    },
    {
      id: "wave",
      labelKey: "voiceChipWave",
      active: waveformEnabled,
      disabled: !state || !voiceEnabled,
      icon: <VoiceDockIcon kind="waveform" />,
      onFocusPreview: () => {
        if (waveformEnabled) triggerStageDemo("listening", "wave_listening", 500);
      },
      onToggle: () => {
        const next = !waveformEnabled;
        if (next) triggerStageDemo("cycle", "wave_listening");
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
        void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }));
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

  const waveCards: Array<{
    mode: "listening" | "transcribing" | "sweep" | "cycle";
    glyph: "listening" | "transcribing" | "sweep";
    titleKey: Parameters<typeof t>[0];
    badgeKey: Parameters<typeof t>[0];
    spot: VoiceStudioSpotlight;
  }> = [
    {
      mode: "listening",
      glyph: "listening",
      titleKey: "voiceWavePhaseListen",
      badgeKey: "voiceWavePhaseListenBadge",
      spot: "wave_listening",
    },
    {
      mode: "transcribing",
      glyph: "transcribing",
      titleKey: "voiceWavePhaseOrbit",
      badgeKey: "voiceWavePhaseOrbitBadge",
      spot: "wave_transcribing",
    },
    {
      mode: "sweep",
      glyph: "sweep",
      titleKey: "voiceWavePhaseSweep",
      badgeKey: "voiceWavePhaseSweepBadge",
      spot: "wave_sweep",
    },
    {
      mode: "cycle",
      glyph: "sweep",
      titleKey: "voiceWaveReplayFull",
      badgeKey: "voiceWaveReplayFullBadge",
      spot: "wave_listening",
    },
  ];

  return (
    <Focusable className="kb-wysiwyg-studio" flow-children="column">
      {/* Upper Pinned 1:1 Live Stage — Spotlights hold-to-speak keys, live border/inter-key acoustic waves, and Spacebar cursor scrubbing */}
      <SimulatedOskPreview
        cfg={draftAppearance}
        trailEnabled={state?.swipe?.trailEnabled ?? true}
        onLivePatch={patchAppearanceLive}
        voiceStudio={{
          enabled: voiceEnabled,
          waveformEnabled,
          waveformOpacityPct: liveOpacityPct,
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
          <div className="kb-u-col kb-u-gap-6">
            <div className="kb-voice-subhead">
              <span>{t("voiceHoldKeyLabel")}</span>
            </div>
            <FocusGrid className="kb-studio-grid-3" focusable={Boolean(state && voiceEnabled)}>
              {holdCards.map((item) => {
                const isAct = holdKey === item.id;
                const previewThis = () => {
                  triggerStageDemo(item.id === "off" ? "idle" : "listening", item.spot, 380);
                };
                const selectThis = () => {
                  triggerStageDemo(item.id === "off" ? "idle" : "listening", item.spot);
                  void runAction(() => setVoiceConfig({ holdKey: item.id }));
                };
                return (
                  <Focusable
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
                  </Focusable>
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
                  triggerStageDemo(item.id === "off" ? "idle" : "listening", item.spot, 380);
                };
                const selectThis = () => {
                  triggerStageDemo(item.id === "off" ? "idle" : "listening", item.spot);
                  void runAction(() => setVoiceConfig({ physicalShortcut: item.id }));
                };
                return (
                  <Focusable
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
                  </Focusable>
                );
              })}
            </FocusGrid>
          </div>
        )}

        {dock === "wave" && (
          <div className="kb-u-col kb-u-gap-6">
            <FocusGrid className="kb-studio-grid-4" focusable={Boolean(state)}>
              {waveCards.map((w) => {
                const isAct = activeWaveCard === w.mode;
                const playThis = (throttle = 0) => {
                  setActiveWaveCard(w.mode);
                  if (!waveformEnabled) {
                    void runAction(() => setVoiceConfig({ waveformEnabled: true }));
                  }
                  triggerStageDemo(w.mode, w.spot, throttle);
                };
                return (
                  <Focusable
                    key={w.mode}
                    noFocusRing
                    className={`kb-iconic-card${isAct ? " active" : ""}`}
                    onGamepadFocus={() => {
                      setActiveWaveCard(w.mode);
                      if (waveformEnabled) triggerStageDemo(w.mode, w.spot, 240);
                    }}
                    onFocus={() => {
                      setActiveWaveCard(w.mode);
                      if (waveformEnabled) triggerStageDemo(w.mode, w.spot, 240);
                    }}
                    onMouseEnter={() => {
                      setActiveWaveCard(w.mode);
                      if (waveformEnabled) triggerStageDemo(w.mode, w.spot, 240);
                    }}
                    onActivate={() => playThis(0)}
                    onOKButton={() => playThis(0)}
                    onClick={() => playThis(0)}
                    onOKActionDescription={t(w.titleKey)}
                  >
                    <WaveStageGlyph kind={w.glyph} />
                    <div className="kb-u-minw0" style={{ flex: 1 }}>
                      <div className="kb-list-title" style={{ fontSize: "10.5px" }}>
                        {t(w.titleKey)}
                      </div>
                      <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>
                        {t(w.badgeKey)}
                      </span>
                    </div>
                  </Focusable>
                );
              })}
            </FocusGrid>

            <KbSliderTile
              icon={<OpacityGlyph alpha={liveOpacityPct / 100} />}
              label={t("voiceWaveformOpacity")}
              hint={t("voiceWaveformOpacityHint")}
              value={liveOpacityPct}
              min={10}
              max={100}
              step={5}
              unit="%"
              defaultValue={DEFAULT_VOICE_WAVEFORM_OPACITY_PCT}
              disabled={!state || !voiceEnabled || !waveformEnabled}
              onPreviewFocus={() => {
                const mode = activeWaveCard === "transcribing" ? "transcribing" : "listening";
                triggerStageDemo(mode, "wave_listening", 360);
              }}
              onChange={handleOpacityScrub}
            />
          </div>
        )}

        {dock === "cursor" && (
          <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }} focusable={Boolean(state)}>
            <Focusable
              noFocusRing
              className={`kb-iconic-card${spaceCursorEnabled ? " active" : ""}`}
              onGamepadFocus={() => triggerStageDemo("idle", "space_cursor")}
              onFocus={() => triggerStageDemo("idle", "space_cursor")}
              onMouseEnter={() => triggerStageDemo("idle", "space_cursor")}
              onActivate={() => {
                const next = !spaceCursorEnabled;
                triggerStageDemo("idle", next ? "space_cursor" : "none");
                void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }));
              }}
              onOKButton={() => {
                const next = !spaceCursorEnabled;
                triggerStageDemo("idle", next ? "space_cursor" : "none");
                void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }));
              }}
              onClick={() => {
                const next = !spaceCursorEnabled;
                triggerStageDemo("idle", next ? "space_cursor" : "none");
                void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }));
              }}
              onOKActionDescription={t("spaceCursorEnable")}
            >
              <SpaceScrubGlyph active={spaceCursorEnabled} />
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div className="kb-list-title" style={{ fontSize: "11px" }}>
                  {t("spaceCursorEnable")}
                </div>
                <span className="kb-preset-badge" style={{ marginTop: 3, display: "inline-block" }}>
                  {t("voiceCursorSpeedBadge")}
                </span>
              </div>
              <StatusPill ok={spaceCursorEnabled}>
                {spaceCursorEnabled ? t("commonEnabled") : t("commonDisabled")}
              </StatusPill>
            </Focusable>

            <div className="kb-bento-tile" style={{ justifyContent: "center" }}>
              <div className="kb-list-title" style={{ fontSize: "10.5px" }}>
                {t("spaceCursorTitle")}
              </div>
              <div className="kb-muted" style={{ fontSize: "9.8px", lineHeight: 1.42 }}>
                {t("voiceCursorBoundaryHint")}
              </div>
            </div>
          </FocusGrid>
        )}

        {dock === "service" && (
          <div className="kb-u-col kb-u-gap-6">
            <div className="kb-voice-subhead">
              <span>{t("voiceProviderLabel")}</span>
              <StatusPill ok={Boolean(voice?.hasApiKey || provider === "openai_compat")}>
                {voice?.hasApiKey
                  ? t("voiceKeySaved", { preview: voice.apiKeyPreview })
                  : t("voiceKeyUnset")}
              </StatusPill>
            </div>

            <FocusGrid className="kb-studio-grid-2" focusable={Boolean(state)}>
              <Focusable
                noFocusRing
                className={`kb-iconic-card${provider === "openai_compat" ? " active" : ""}`}
                onActivate={() => selectProtocol("openai_compat")}
                onOKButton={() => selectProtocol("openai_compat")}
                onClick={() => selectProtocol("openai_compat")}
                onOKActionDescription={t("voiceProviderOpenai")}
              >
                <AsrProtocolGlyph kind="openai_compat" />
                <div className="kb-u-minw0" style={{ flex: 1 }}>
                  <div className="kb-list-title" style={{ fontSize: "11px" }}>
                    {t("voiceProviderOpenai")}
                  </div>
                  <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>
                    {t("voiceProtoOpenaiBadge")}
                  </span>
                </div>
              </Focusable>

              <Focusable
                noFocusRing
                className={`kb-iconic-card${provider === "elevenlabs" ? " active" : ""}`}
                onActivate={() => selectProtocol("elevenlabs")}
                onOKButton={() => selectProtocol("elevenlabs")}
                onClick={() => selectProtocol("elevenlabs")}
                onOKActionDescription={t("voiceProviderEleven")}
              >
                <AsrProtocolGlyph kind="elevenlabs" />
                <div className="kb-u-minw0" style={{ flex: 1 }}>
                  <div className="kb-list-title" style={{ fontSize: "11px" }}>
                    {t("voiceProviderEleven")}
                  </div>
                  <span className="kb-preset-badge" style={{ marginTop: 2, display: "inline-block" }}>
                    {t("voiceProtoElevenBadge")}
                  </span>
                </div>
              </Focusable>
            </FocusGrid>

            <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "start" }} focusable={Boolean(state)}>
              <div className="kb-bento-tile">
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
                  label={t("voiceModel")}
                  prefix="MDL"
                  mono
                  value={model}
                  placeholder={provider === "elevenlabs" ? "scribe_v2" : "gpt-4o-mini-transcribe"}
                  onChange={setModel}
                />
                <FocusGrid className="kb-voice-model-strip" focusable={Boolean(state)}>
                  {STANDARD_MODEL_CHIPS[provider].map((presetModel) => {
                    const isCurrentModel = model.trim() === presetModel;
                    const pickModel = () => {
                      setModel(presetModel);
                      void runAction(() => setVoiceConfig({ provider, model: presetModel }));
                    };
                    return (
                      <Focusable
                        key={presetModel}
                        noFocusRing
                        className={`kb-voice-model-pill${isCurrentModel ? " active" : ""}`}
                        onActivate={pickModel}
                        onOKButton={pickModel}
                        onClick={pickModel}
                        onOKActionDescription={presetModel}
                      >
                        {presetModel}
                      </Focusable>
                    );
                  })}
                </FocusGrid>
              </div>

              <div className="kb-bento-tile">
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
                <TextInputField
                  label={t("voiceLanguage")}
                  prefix="LNG"
                  mono
                  value={language}
                  placeholder="zh / en"
                  onChange={setLanguage}
                />
                <FocusGrid
                  className="kb-voice-chip-row kb-u-mt-5"
                  style={{ justifyContent: "flex-end" }}
                  focusable={Boolean(state)}
                >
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
                {testResult && (
                  <div className={`kb-voice-test-banner ${testResult.ok ? "is-ok" : "is-err"}`}>
                    {testResult.message}
                  </div>
                )}
              </div>
            </FocusGrid>
          </div>
        )}
      </div>
    </Focusable>
  );
}
