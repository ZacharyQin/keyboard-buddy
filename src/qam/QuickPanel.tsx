import { Focusable } from "@decky/ui";
import { FaCog, FaDownload, FaSyncAlt } from "react-icons/fa";
import { buildLayoutPresetPatch } from "../appearance/themes";
import { bootstrapCoreEngine, setEnabled, setSwipeConfig, setVoiceConfig } from "../backend";
import { ActionButton, Card, ErrorBanner, MetricGrid, StatusPill, ToggleRow } from "../components";
import { kbApp } from "../effect/live.ts";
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

  return (
    <Focusable className="kb-qam" flow-children="column">
      <KeyboardBuddyStyles />
      <div className="kb-header">
        <div className="kb-u-minw0">
          <div className="kb-title">{t("qamTitle")}</div>
          <div className="kb-subtitle">{t("qamSubtitle")}</div>
        </div>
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
            title={t("qamFloatingEnable")}
            description={t("qamFloatingDesc", { scale: state.appearance?.widthPct ?? 54 })}
            checked={Boolean(state.appearance?.floating)}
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
            title={t("spaceCursorEnable")}
            description={t("spaceCursorTitle")}
            checked={state.voice?.spaceCursorEnabled ?? true}
            onChange={(next) => void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }))}
          />

          {voiceReady ? (
            <ToggleRow
              title={t("voiceEnable")}
              description={t("voiceQamDesc")}
              checked={state.voice?.enabled ?? true}
              onChange={(next) => void runAction(() => setVoiceConfig({ enabled: next }))}
            />
          ) : (
            <div className="kb-qam-action-row">
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div className="kb-list-title">{t("voiceEnable")}</div>
                <div className="kb-list-desc">{t("qamVoiceNeedConfig")}</div>
              </div>
              <ActionButton onClick={() => openManager("voice", true)}>
                {t("qamConfigureBtn")}
              </ActionButton>
            </div>
          )}

          {swipeReady ? (
            <ToggleRow
              title={t("qamSwipeEnable")}
              description={t("qamSwipeDesc")}
              checked={Boolean(state.swipe?.enabled)}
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
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div className="kb-list-title">{t("qamSwipeEnable")}</div>
                <div className="kb-list-desc">{t("qamSwipeNeedLexicon")}</div>
              </div>
              <ActionButton onClick={() => openManager("swipe", true)}>
                {t("qamConfigureBtn")}
              </ActionButton>
            </div>
          )}

          {coreReady ? (
            <ToggleRow
              title={t("qamEnable")}
              description={state.enabled ? t("qamActive") : t("qamUsingNative")}
              checked={Boolean(state.enabled)}
              disabled={taskRunning}
              onChange={(next) => void runAction(() => setEnabled(next))}
            />
          ) : (
            <div className="kb-qam-action-row">
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div className="kb-list-title">{t("qamEnable")}</div>
                <div className="kb-list-desc">{t("qamLexiconSetupDesc")}</div>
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

      {state && coreReady && (
        <Card
          title={t("qamDetails")}
          right={
            <div style={{ display: "flex", gap: 6 }}>
              <StatusPill ok={Boolean(state.enabled)}>
                {state.enabled ? t("commonEnabled") : t("commonDisabled")}
              </StatusPill>
              <StatusPill ok={Boolean(state.ibus.serviceActive)}>
                {state.ibus.serviceActive ? t("qamReady") : t("qamNotReady")}
              </StatusPill>
            </div>
          }
        >
          <MetricGrid
            items={[
              { label: t("qamCurrentSchema"), value: active?.name || t("commonNone") },
              { label: t("qamAddons"), value: state.enabledAddons.length || 0 },
              { label: t("qamRuntime"), value: state.runtime.librimeVersion || t("statusNeedSetup") },
              { label: t("qamIbus"), value: state.ibus.serviceActive ? t("qamReady") : t("qamNotReady") },
            ]}
          />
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
