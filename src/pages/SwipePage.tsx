import { FaArrowsAltH, FaBolt, FaDotCircle, FaGamepad, FaHandPointer, FaMagic, FaMicrophone, FaWaveSquare } from "react-icons/fa";
import { openFilePicker, type FileSelectionType } from "@decky/api";
import { Focusable } from "@decky/ui";
import { useEffect, useState } from "react";
import { clearSwipeTraces, importLocalBundle, installBundle, removeBundle, setSwipeConfig, setSwipeTraceRecording, setVoiceConfig, testVoiceConnection } from "../backend";
import { ActionButton, Card, confirmDestructive, FocusGrid, StatusPill, TextInputField, ToggleRow } from "../components";
import { t } from "../i18n";
import { isValidSha256 } from "../oskState";
import type { PluginState, VoiceHoldKeyId, VoicePhysicalShortcutId, VoiceProviderId, VoiceTestResult } from "../types";

const BUNDLE_ID = "swipe-en-lexicon";
const FILE_SELECTION_FILE = 0 as FileSelectionType;


function VoiceSettingsSection({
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
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<VoiceTestResult | null>(null);

  useEffect(() => {
    if (voice?.baseUrl) setBaseUrl(voice.baseUrl);
    if (voice?.model) setModel(voice.model);
  }, [voice?.provider, voice?.baseUrl, voice?.model]);

  const selectProvider = (next: VoiceProviderId) => {
    setTestResult(null);
    const preset =
      next === "gateway_compat"
        ? { provider: next, baseUrl: "http://100.64.0.42:18080/v1", model: "acme-speech/transcribe-clean" }
        : next === "elevenlabs"
          ? { provider: next, baseUrl: "https://api.elevenlabs.io/v1", model: "scribe_v2" }
          : { provider: next, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" };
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

  return (
    <>
      <VoiceSettingsSection state={state} runAction={runAction} />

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

      <Card
        title={t("voiceTitle")}
        right={
          <div className="kb-u-row kb-u-wrap kb-u-gap-6">
            <StatusPill ok={Boolean(voice?.enabled ?? true)}>
              {(voice?.enabled ?? true) ? t("commonEnabled") : t("commonDisabled")}
            </StatusPill>
            <StatusPill ok={Boolean(voice?.hasApiKey || provider === "openai_compat")}>
              {voice?.hasApiKey
                ? t("voiceKeySaved", { preview: voice.apiKeyPreview })
                : t("voiceKeyUnset")}
            </StatusPill>
          </div>
        }
      >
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

        <div className="kb-bento-tile kb-u-mt-8">
          <div className="kb-field-label">{t("voiceProviderLabel")}</div>
          <FocusGrid className="kb-voice-chip-row kb-u-mt-5" focusable={Boolean(state)}>
            <ActionButton
              variant={provider === "gateway_compat" ? "primary" : "ghost"}
              onClick={() => selectProvider("gateway_compat")}
            >
              {t("voiceProviderOpenAI-Compat")}
            </ActionButton>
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
          </FocusGrid>

          {provider === "gateway_compat" && (
            <FocusGrid className="kb-voice-chip-row kb-u-mt-5" focusable={Boolean(state)}>
              <ActionButton
                variant={model.includes("clean") ? "primary" : "ghost"}
                onClick={() => {
                  const m = "acme-speech/transcribe-clean";
                  setModel(m);
                  void runAction(() => setVoiceConfig({ model: m }));
                }}
              >
                {t("voiceModelClean")}
              </ActionButton>
              <ActionButton
                variant={model.includes("raw") ? "primary" : "ghost"}
                onClick={() => {
                  const m = "acme-speech/transcribe-raw";
                  setModel(m);
                  void runAction(() => setVoiceConfig({ model: m }));
                }}
              >
                {t("voiceModelRaw")}
              </ActionButton>
            </FocusGrid>
          )}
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

        <FocusGrid className="kb-studio-grid-2 kb-u-mt-8" style={{ alignItems: "start" }} focusable={Boolean(state)}>
          <div className="kb-bento-tile">
            <TextInputField
              label={t("voiceBaseUrl")}
              prefix="API"
              mono
              value={baseUrl}
              placeholder="http://100.64.0.42:18080/v1"
              onChange={setBaseUrl}
            />
            <TextInputField
              label={t("voiceModel")}
              prefix="MDL"
              mono
              value={model}
              placeholder="acme-speech/transcribe-clean"
              onChange={setModel}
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
            <FocusGrid className="kb-voice-chip-row kb-u-mt-5" style={{ justifyContent: "flex-end" }} focusable={Boolean(state)}>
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
                {testing ? t("voiceTesting") : t("voiceTestBtn")}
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
    </>
  );
}

export function SwipePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const swipe = state?.swipe;
  const bundle = state?.bundles?.find((item) => item.id === BUNDLE_ID);
  const [direct, setDirect] = useState("");
  const [sha, setSha] = useState("");
  const [local, setLocal] = useState("/home/deck/Downloads/swipe-en-lexicon-v1.tar.gz");

  useEffect(() => {
    setDirect("");
    setSha("");
  }, [bundle?.installedSha256]);

  const update = (
    enabled: boolean,
    touch = swipe?.touchEnabled ?? true,
    pads = swipe?.padsEnabled ?? false,
    trail = swipe?.trailEnabled ?? true,
    en = swipe?.enLexiconEnabled ?? true,
  ) => void runAction(() => setSwipeConfig(enabled, touch, pads, trail, en));

  const shaOkay = !sha.trim() || isValidSha256(sha);

  const pickArchive = async () => {
    const res = await openFilePicker(
      FILE_SELECTION_FILE,
      "/home/deck/Downloads",
      true,
      true,
      undefined,
      ["gz", "tgz", "tar", "xz", "zip"],
    );
    const chosen = res?.realpath || res?.path;
    if (chosen) setLocal(chosen);
  };

  const remove = () =>
    confirmDestructive({
      title: t("swipeRemoveTitle"),
      description: t("swipeRemoveDesc"),
      okText: t("swipeRemove"),
      cancelText: t("commonCancel"),
      onConfirm: () => void runAction(() => removeBundle(BUNDLE_ID)),
    });

  const clearTraces = () =>
    confirmDestructive({
      title: t("swipeTraceClearTitle"),
      description: t("swipeTraceClearDesc"),
      okText: t("swipeTraceClear"),
      cancelText: t("commonCancel"),
      onConfirm: () => void runAction(() => clearSwipeTraces()),
    });

  const traceCount = swipe?.traceCount ?? 0;
  const traceMax = swipe?.traceMaxCount ?? 5000;
  const tracePct = Math.max(0, Math.min(100, (traceCount / Math.max(1, traceMax)) * 100));

  return (
    <>
      <Card
        title={t("swipeMaster")}
        right={
          <div className="kb-u-row kb-u-wrap kb-u-gap-6">
            <StatusPill ok={Boolean(swipe?.pinyinLexiconReady)}>
              {t("swipePinyinIndex")} · {swipe?.pinyinSpellingsCount || 0}
            </StatusPill>
            <StatusPill ok={Boolean(swipe?.ipcSocketReady)}>
              {t("swipeIpc")} · {swipe?.ipcSocketReady ? t("qamReady") : t("qamNotReady")}
            </StatusPill>
          </div>
        }
      >
        <FocusGrid className="kb-studio-grid-2" focusable={Boolean(state)}>
          <ToggleRow
            icon={<FaBolt />}
            title={t("swipeMaster")}
            description={t("swipeMasterDesc")}
            checked={Boolean(swipe?.enabled)}
            disabled={!state}
            onChange={(next) => update(next)}
          />
          <ToggleRow
            icon={<FaHandPointer />}
            title={t("swipeTouch")}
            description={t("swipeTouchDesc")}
            checked={Boolean(swipe?.touchEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), next)}
          />
          <ToggleRow
            icon={<FaGamepad />}
            title={t("swipePads")}
            description={t("swipePadsDesc")}
            checked={Boolean(swipe?.padsEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), undefined, next)}
          />
          <ToggleRow
            icon={<FaMagic />}
            title={t("swipeTrail")}
            description={t("swipeTrailDesc")}
            checked={Boolean(swipe?.trailEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), undefined, undefined, next)}
          />
        </FocusGrid>
      </Card>

      <Card
        title={t("swipeTraceTitle")}
        right={
          <StatusPill ok={!swipe?.traceCapReached}>
            {t("swipeTraceCount", { count: traceCount, max: traceMax })}
          </StatusPill>
        }
      >
        <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }} focusable={Boolean(state)}>
          <ToggleRow
            icon={<FaDotCircle />}
            title={t("swipeTraceEnable")}
            description={t("swipeTraceDesc")}
            checked={Boolean(swipe?.traceRecordingEnabled)}
            disabled={!state}
            onChange={(next) => void runAction(() => setSwipeTraceRecording(next))}
          />

          <div className="kb-bento-tile">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="kb-field-label">{t("swipeTraceShort")}</span>
              <ActionButton variant="danger" disabled={!traceCount} onClick={clearTraces}>
                {t("swipeTraceClear")}
              </ActionButton>
            </div>
            <div className="kb-progress" style={{ marginTop: 2 }}>
              <span style={{ width: `${tracePct}%` }} />
            </div>
            {swipe?.traceCapReached && (
              <div className="kb-list-desc" style={{ color: "var(--kb-coral)" }}>
                {t("swipeTraceCapHint")}
              </div>
            )}
            {swipe?.traceFilePath && (
              <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                {swipe.traceFilePath}
              </div>
            )}
          </div>
        </FocusGrid>
      </Card>

      <Card
        title={t("swipeEnglishTitle")}
        right={
          <FocusGrid style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }} focusable={Boolean(state?.cdnBaseUrl?.trim())}>
            <StatusPill ok={Boolean(bundle?.installed)}>
              {bundle?.installed ? t("swipeBundleInstalled") : t("swipeBundleMissing")}
            </StatusPill>
            <ActionButton
              variant="primary"
              disabled={!state?.cdnBaseUrl?.trim()}
              onClick={() => void runAction(() => installBundle(BUNDLE_ID))}
            >
              {t("swipeDownload")}
            </ActionButton>
          </FocusGrid>
        }
      >
        <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }} focusable={Boolean(bundle?.installed && swipe?.enabled)}>
          <ToggleRow
            title={t("swipeEnglishEnabled")}
            description={bundle?.installed ? t("swipeEnglishDesc") : t("swipeEnglishDisabled")}
            checked={Boolean(swipe?.enLexiconEnabled)}
            disabled={!bundle?.installed || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), undefined, undefined, undefined, next)}
          />

          <div className="kb-bento-tile">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <span className="kb-list-title">{bundle?.name || BUNDLE_ID}</span>
              <span className="kb-mono-tag">CC-BY-SA-4.0</span>
            </div>
            <div className="kb-muted">
              {!state?.cdnBaseUrl?.trim() ? t("swipeCdnUnavailable") : t("swipeEnglishDesc")}
            </div>
          </div>
        </FocusGrid>

        <FocusGrid className="kb-studio-grid-2" style={{ marginTop: 8, alignItems: "start" }}>
          <div className="kb-bento-tile">
            <TextInputField
              label={t("swipeDirect")}
              prefix="URL"
              mono
              value={direct}
              placeholder="https://.../swipe-en-lexicon-v1.tar.gz"
              onChange={setDirect}
            />
            <TextInputField
              label={t("swipeSha")}
              prefix="SHA"
              mono
              invalid={!shaOkay}
              hint={!shaOkay ? t("runtimeShaInvalid") : undefined}
              value={sha}
              placeholder="64-hex SHA-256"
              onChange={setSha}
            />
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <ActionButton
                variant="primary"
                disabled={!direct.trim() || !shaOkay}
                onClick={() => void runAction(() => installBundle(BUNDLE_ID, direct.trim(), sha.trim()))}
              >
                {t("swipeDirectInstall")}
              </ActionButton>
            </div>
          </div>

          <div className="kb-bento-tile">
            <TextInputField
              label={t("swipeOffline")}
              prefix="TAR"
              mono
              value={local}
              placeholder={t("swipePath")}
              onChange={setLocal}
              trailing={
                <ActionButton variant="ghost" onClick={() => void pickArchive()}>
                  {t("commonBrowse")}
                </ActionButton>
              }
            />
            <FocusGrid style={{ display: "flex", gap: 7, flexWrap: "wrap", justifyContent: "flex-end", marginTop: 4 }} focusable={Boolean(bundle?.installed || local.trim())}>
              {bundle?.installed && (
                <ActionButton variant="danger" onClick={remove}>
                  {t("swipeRemove")}
                </ActionButton>
              )}
              <ActionButton
                variant="primary"
                disabled={!local.trim()}
                onClick={() => void runAction(() => importLocalBundle(BUNDLE_ID, local.trim()))}
              >
                {t("swipeImport")}
              </ActionButton>
            </FocusGrid>
          </div>
        </FocusGrid>
      </Card>
    </>
  );
}
