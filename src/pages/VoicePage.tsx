import { FaArrowsAltH, FaEye, FaKey, FaMicrophone, FaWaveSquare } from "react-icons/fa";
import { useEffect, useState } from "react";
import { setVoiceConfig, testVoiceConnection } from "../backend";
import { ActionButton, Card, FocusGrid, KbSliderTile, StatusPill, TextInputField, ToggleRow } from "../components";
import { t } from "../i18n";
import type { PluginState, VoiceHoldKeyId, VoicePhysicalShortcutId, VoiceProviderId, VoiceTestResult } from "../types";

const MODEL_PRESETS: Record<VoiceProviderId, Array<{ id: string; label: string }>> = {
  openai_compat: [
    { id: "gpt-4o-mini-transcribe", label: "gpt-4o-mini-transcribe" },
    { id: "gpt-4o-transcribe", label: "gpt-4o-transcribe" },
    { id: "whisper-1", label: "whisper-1" },
  ],
  elevenlabs: [
    { id: "scribe_v2", label: "scribe_v2" },
    { id: "scribe_v1", label: "scribe_v1" },
  ],
  gateway_compat: [
    { id: "acme-speech/transcribe-clean", label: "aic-transcribe-clean" },
    { id: "acme-speech/transcribe-raw", label: "aic-transcribe-raw" },
  ],
};

export function VoicePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const voice = state?.voice;
  const provider: VoiceProviderId = voice?.provider ?? "gateway_compat";
  const [baseUrl, setBaseUrl] = useState(voice?.baseUrl ?? "http://100.64.0.42:18080/v1");
  const [model, setModel] = useState(voice?.model ?? "acme-speech/transcribe-clean");
  const [language, setLanguage] = useState(voice?.language ?? "");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<VoiceTestResult | null>(null);

  useEffect(() => {
    if (voice?.baseUrl !== undefined) setBaseUrl(voice.baseUrl);
    if (voice?.model !== undefined) setModel(voice.model);
    if (voice?.language !== undefined) setLanguage(voice.language);
  }, [voice?.provider, voice?.baseUrl, voice?.model, voice?.language]);

  const selectProvider = (next: VoiceProviderId) => {
    setTestResult(null);
    const preset =
      next === "openai_compat"
        ? { provider: next, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" }
        : next === "elevenlabs"
          ? { provider: next, baseUrl: "https://api.elevenlabs.io/v1", model: "scribe_v2" }
          : { provider: next, baseUrl: "http://100.64.0.42:18080/v1", model: "acme-speech/transcribe-clean" };
    setBaseUrl(preset.baseUrl);
    setModel(preset.model);
    void runAction(() => setVoiceConfig(preset));
  };

  const saveEndpointAndKey = () => {
    setTestResult(null);
    const patch: Record<string, unknown> = {
      provider,
      baseUrl: baseUrl.trim(),
      model: model.trim(),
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

  const holdOptions: Array<{ id: VoiceHoldKeyId; label: Parameters<typeof t>[0] }> = [
    { id: "SwitchKeys_Layout", label: "voiceHoldGlobe" },
    { id: "SwitchKeys_Steam", label: "voiceHoldEmoji" },
    { id: "off", label: "voiceHoldOff" },
  ];

  const physOptions: Array<{ id: VoicePhysicalShortcutId; label: Parameters<typeof t>[0] }> = [
    { id: "both", label: "voicePhysBoth" },
    { id: "l1_r1", label: "voicePhysChord" },
    { id: "r3", label: "voicePhysR3" },
    { id: "off", label: "voicePhysOff" },
  ];

  const providerShortLabel =
    provider === "openai_compat"
      ? "OpenAI"
      : provider === "elevenlabs"
        ? "ElevenLabs"
        : "OpenAI-Compat";

  return (
    <>
      <Card
        title={t("voiceEndpointCardTitle")}
        right={
          <div className="kb-u-row kb-u-wrap kb-u-gap-6">
            <StatusPill ok={Boolean(voice?.enabled ?? true)}>
              {providerShortLabel}
            </StatusPill>
            <StatusPill ok={Boolean(voice?.hasApiKey || provider === "openai_compat")}>
              {voice?.hasApiKey
                ? t("voiceKeySaved", { preview: voice.apiKeyPreview })
                : t("voiceKeyUnset")}
            </StatusPill>
          </div>
        }
      >
        <div className="kb-bento-tile">
          <div className="kb-field-label">{t("voiceProviderLabel")}</div>
          <FocusGrid className="kb-voice-chip-row kb-u-mt-5" focusable={Boolean(state)}>
            <ActionButton
              variant={provider === "openai_compat" ? "primary" : "ghost"}
              onClick={() => selectProvider("openai_compat")}
            >
              {t("voiceProviderOpenai")}
            </ActionButton>
            <ActionButton
              variant={provider === "elevenlabs" ? "primary" : "ghost"}
              onClick={() => selectProvider("elevenlabs")}
            >
              {t("voiceProviderEleven")}
            </ActionButton>
            <ActionButton
              variant={provider === "gateway_compat" ? "primary" : "ghost"}
              onClick={() => selectProvider("gateway_compat")}
            >
              {t("voiceProviderOpenAI-Compat")}
            </ActionButton>
          </FocusGrid>

          <FocusGrid className="kb-voice-chip-row kb-u-mt-5" focusable={Boolean(state)}>
            {(MODEL_PRESETS[provider] || []).map((preset) => (
              <ActionButton
                key={preset.id}
                variant={model.trim() === preset.id ? "primary" : "ghost"}
                onClick={() => {
                  setModel(preset.id);
                  void runAction(() => setVoiceConfig({ provider, model: preset.id }));
                }}
              >
                {preset.label}
              </ActionButton>
            ))}
          </FocusGrid>
        </div>

        <FocusGrid className="kb-studio-grid-2 kb-u-mt-8" style={{ alignItems: "start" }} focusable={Boolean(state)}>
          <div className="kb-bento-tile">
            <TextInputField
              label={t("voiceBaseUrl")}
              prefix="URL"
              mono
              value={baseUrl}
              placeholder={
                provider === "elevenlabs"
                  ? "https://api.elevenlabs.io/v1"
                  : provider === "openai_compat"
                    ? "https://api.openai.com/v1"
                    : "http://100.64.0.42:18080/v1"
              }
              onChange={setBaseUrl}
            />
            <TextInputField
              label={t("voiceModel")}
              prefix="MDL"
              mono
              value={model}
              placeholder={
                provider === "elevenlabs"
                  ? "scribe_v2"
                  : provider === "openai_compat"
                    ? "gpt-4o-mini-transcribe"
                    : "acme-speech/transcribe-clean"
              }
              onChange={setModel}
            />
            <TextInputField
              label={t("voiceLanguage")}
              prefix="LNG"
              mono
              value={language}
              placeholder="zh / en"
              onChange={setLanguage}
            />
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
            <FocusGrid className="kb-voice-chip-row kb-u-mt-8" style={{ justifyContent: "flex-end" }} focusable={Boolean(state)}>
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
      </Card>

      <Card title={t("voiceTitle")}>
        <FocusGrid className="kb-studio-grid-2" focusable={Boolean(state)}>
          <ToggleRow
            icon={<FaMicrophone />}
            title={t("voiceEnable")}
            description={t("voiceEnableDesc")}
            checked={voice?.enabled ?? true}
            disabled={!state}
            onChange={(next) => void runAction(() => setVoiceConfig({ enabled: next }))}
          />
          <ToggleRow
            icon={<FaWaveSquare />}
            title={t("voiceWaveform")}
            description={t("voiceWaveformDesc")}
            checked={voice?.waveformEnabled ?? true}
            disabled={!state || !(voice?.enabled ?? true)}
            onChange={(next) => void runAction(() => setVoiceConfig({ waveformEnabled: next }))}
          />
        </FocusGrid>

        <div className="kb-u-mt-8">
          <KbSliderTile
            icon={<FaEye />}
            label={t("voiceWaveformOpacity")}
            hint={t("voiceWaveformOpacityHint")}
            value={voice?.waveformOpacityPct ?? 38}
            min={10}
            max={100}
            step={5}
            unit="%"
            defaultValue={38}
            disabled={!state || !(voice?.enabled ?? true) || !(voice?.waveformEnabled ?? true)}
            onChange={(next) => void runAction(() => setVoiceConfig({ waveformOpacityPct: next }))}
          />
        </div>

        <FocusGrid className="kb-studio-grid-2 kb-u-mt-8" style={{ alignItems: "start" }} focusable={Boolean(state)}>
          <div className="kb-bento-tile">
            <div className="kb-field-label">{t("voiceHoldKeyLabel")}</div>
            <FocusGrid className="kb-voice-chip-row kb-u-mt-5" focusable={Boolean(state)}>
              {holdOptions.map((opt) => (
                <ActionButton
                  key={opt.id}
                  variant={(voice?.holdKey ?? "SwitchKeys_Layout") === opt.id ? "primary" : "ghost"}
                  onClick={() => void runAction(() => setVoiceConfig({ holdKey: opt.id }))}
                >
                  {t(opt.label)}
                </ActionButton>
              ))}
            </FocusGrid>
          </div>

          <div className="kb-bento-tile">
            <div className="kb-field-label">{t("voicePhysicalLabel")}</div>
            <FocusGrid className="kb-voice-chip-row kb-u-mt-5" focusable={Boolean(state)}>
              {physOptions.map((opt) => (
                <ActionButton
                  key={opt.id}
                  variant={(voice?.physicalShortcut ?? "both") === opt.id ? "primary" : "ghost"}
                  onClick={() => void runAction(() => setVoiceConfig({ physicalShortcut: opt.id }))}
                >
                  {t(opt.label)}
                </ActionButton>
              ))}
            </FocusGrid>
          </div>
        </FocusGrid>
      </Card>

      <Card title={t("spaceCursorTitle")}>
        <ToggleRow
          icon={<FaArrowsAltH />}
          title={t("spaceCursorEnable")}
          description={t("spaceCursorDesc")}
          checked={voice?.spaceCursorEnabled ?? true}
          disabled={!state}
          onChange={(next) => void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }))}
        />
      </Card>
    </>
  );
}
