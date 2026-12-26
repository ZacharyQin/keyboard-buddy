import { Focusable } from "@decky/ui";
import { FaCog, FaDownload, FaSyncAlt } from "react-icons/fa";
import { buildLayoutPresetPatch } from "../appearance/themes";
import { bootstrapCoreEngine, setEnabled, setSwipeConfig, setVoiceConfig } from "../backend";
import { ActionButton, Card, ErrorBanner, ToggleRow } from "../components";
import { kbApp } from "../effect/live.ts";
import {
  FloatingOskIcon,
  LexiconSparkIcon,
  SpaceCursorIcon,
  SwipeTrailIcon,
  VoiceWaveIcon,
} from "../FeatureIcons";
import { t, useLocale } from "../i18n";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { openManager } from "../navigation";
import { normalizePageId } from "../pages/ManagerPage";
import { KeyboardBuddyStyles } from "../styles";
import { useManagerState } from "../useManagerState";
import { getView } from "../viewState";

export function QuickPanel() {
  useLocale();
  const { state, error, loading, refresh, runAction } = useManagerState();
  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const coreReady = Boolean(state?.runtime.installed && state?.activeRepoId && state?.deployed);
  const enReady = Boolean(state?.swipe?.enLexiconInstalled);
  const enActive = Boolean(enReady && state?.swipe?.enLexiconEnabled);
  const coreActive = Boolean(coreReady && state?.enabled);
  const swipeReady = Boolean(enReady || coreReady);

  const voiceMode = state?.voice?.mode || (state?.voice?.offlineInstalled ? "local" : "online");
  const onlineConfigured = Boolean(
    state?.voice?.hasApiKey ||
      (state?.voice?.baseUrl &&
        !state.voice.baseUrl.includes("api.openai.com") &&
        !state.voice.baseUrl.includes("api.elevenlabs.io")),
  );
  const voiceReady = Boolean(state?.voice && (voiceMode === "local" ? state.voice.offlineInstalled : onlineConfigured));
  const taskRunning = state?.task?.status === "running";

  const isFloating = Boolean(state?.appearance?.floating);
  const isSpaceCursor = state?.voice?.spaceCursorEnabled ?? true;
  const isVoiceOn = Boolean(voiceReady && (state?.voice?.enabled ?? true));
  const isSwipeOn = Boolean(swipeReady && state?.swipe?.enabled);
  const isLexiconOn = Boolean(coreReady && state?.enabled);

  const shortSchemaName = active?.name ? active.name.replace(/\s*[（(].*?[)）]/g, "") : "";
  const swipeModeTag =
    enActive && coreActive ? t("qamTagBilingual") : enActive ? "EN" : coreActive ? t("qamTagPinyin") : "";

  return (
    <Focusable className="kb-qam" flow-children="column">
      <KeyboardBuddyStyles />
      <div className="kb-header">
        <div className="kb-title">{t("qamTitle")}</div>
        <LocaleSwitcher />
      </div>

      {!state ? (
        <Card
          title={loading ? t("statusConnecting") : t("statusDisconnected")}
          right={
            !loading ? (
              <ActionButton variant="primary" onClick={() => void refresh()}>
                <FaSyncAlt aria-hidden="true" /> {t("statusReconnect")}
              </ActionButton>
            ) : undefined
          }
        >
          <div className="kb-list-desc">
            {loading ? t("commonLoading") : t("statusDisconnectedDesc")}
          </div>
        </Card>
      ) : (
        <Card>
          <ToggleRow
            icon={<FloatingOskIcon active={isFloating} />}
            title={t("qamShortFloat")}
            badge={isFloating ? <span className="kb-mono-tag">{state.appearance?.widthPct ?? 54}%</span> : undefined}
            checked={isFloating}
            onChange={(next) => {
              const patch =
                next && (!state.appearance?.layoutPreset || state.appearance.layoutPreset === "native-docked")
                  ? buildLayoutPresetPatch("phone-compact")
                  : next
                    ? { enabled: true, floating: true, passiveTouchFocus: true }
                    : buildLayoutPresetPatch("native-docked");
              kbApp.patchAppearanceLive(patch, true);
            }}
          />

          <ToggleRow
            icon={<SpaceCursorIcon active={isSpaceCursor} />}
            title={t("qamShortCursor")}
            checked={isSpaceCursor}
            onChange={(next) => void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }))}
          />

          {voiceReady ? (
            <ToggleRow
              icon={<VoiceWaveIcon active={isVoiceOn} />}
              title={t("qamShortVoice")}
              badge={
                isVoiceOn ? (
                  <span className="kb-mono-tag">{voiceMode === "local" ? t("qamTagLocal") : t("qamTagOnline")}</span>
                ) : undefined
              }
              checked={isVoiceOn}
              onChange={(next) => void runAction(() => setVoiceConfig({ enabled: next }))}
            />
          ) : (
            <div className="kb-qam-action-row">
              <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                <span className="kb-tile-icon is-off">
                  <VoiceWaveIcon active={false} />
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <span className="kb-list-title">{t("qamShortVoice")}</span>
                  <span className="kb-mono-tag">{t("qamTagUnset")}</span>
                </div>
              </div>
              <ActionButton onClick={() => openManager("voice", true)}>
                {t("qamConfigureBtn")}
              </ActionButton>
            </div>
          )}

          {swipeReady ? (
            <ToggleRow
              icon={<SwipeTrailIcon active={isSwipeOn} />}
              title={t("qamShortSwipe")}
              badge={isSwipeOn && swipeModeTag ? <span className="kb-mono-tag">{swipeModeTag}</span> : undefined}
              checked={isSwipeOn}
              onChange={(next) =>
                void runAction(() =>
                  setSwipeConfig(
                    next,
                    state.swipe?.touchEnabled ?? true,
                    state.swipe?.padsEnabled ?? false,
                    state.swipe?.trailEnabled ?? true,
                    state.swipe?.enLexiconEnabled ?? enReady,
                  ),
                )
              }
            />
          ) : (
            <div className="kb-qam-action-row">
              <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                <span className="kb-tile-icon is-off">
                  <SwipeTrailIcon active={false} />
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <span className="kb-list-title">{t("qamShortSwipe")}</span>
                  <span className="kb-mono-tag">{t("qamTagNoDict")}</span>
                </div>
              </div>
              <ActionButton onClick={() => openManager("swipe", true)}>
                {t("qamConfigureBtn")}
              </ActionButton>
            </div>
          )}

          {coreReady ? (
            <ToggleRow
              icon={<LexiconSparkIcon active={isLexiconOn} />}
              title={t("qamShortLexicon")}
              badge={isLexiconOn && shortSchemaName ? <span className="kb-mono-tag">{shortSchemaName}</span> : undefined}
              checked={isLexiconOn}
              disabled={taskRunning}
              onChange={(next) => void runAction(() => setEnabled(next))}
            />
          ) : (
            <div className="kb-qam-action-row">
              <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                <span className="kb-tile-icon is-off">
                  <LexiconSparkIcon active={false} />
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <span className="kb-list-title">{t("qamShortLexicon")}</span>
                  <span className="kb-mono-tag">17.5 MB</span>
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={taskRunning}
                onClick={() => void runAction(() => bootstrapCoreEngine("rime-ice"))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {taskRunning ? t("assetDownloading") : t("qamLexiconSetupBtn")}
              </ActionButton>
            </div>
          )}

          {taskRunning && (
            <div style={{ marginTop: 8 }}>
              <div className="kb-progress">
                <span style={{ width: `${Math.max(4, Math.min(100, state.task.progress || 8))}%` }} />
              </div>
              <div className="kb-muted kb-u-mt-5">
                {state.task.message || t("qamTask")} ({Math.max(4, Math.min(100, state.task.progress || 8))}%)
              </div>
            </div>
          )}
        </Card>
      )}

      <ErrorBanner error={error} />

      <div style={{ padding: "2px 12px 2px" }}>
        <ActionButton
          className="kb-qam-cta-btn"
          onClick={() => openManager(normalizePageId((getView().page || "repos") as string), true)}
          ariaLabel={t("qamSettingsBtn")}
          description={t("navOpenFull")}
        >
          <FaCog aria-hidden="true" /> {t("qamSettingsBtn")}
        </ActionButton>
      </div>
    </Focusable>
  );
}
