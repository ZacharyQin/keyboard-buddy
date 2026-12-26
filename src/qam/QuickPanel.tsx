import { Focusable } from "@decky/ui";
import {
  FaBook,
  FaCommentAlt,
  FaDownload,
  FaExpand,
  FaFileAlt,
  FaHandPointer,
  FaMicrophone,
  FaPalette,
  FaSyncAlt,
} from "react-icons/fa";
import { buildLayoutPresetPatch } from "../appearance/themes";
import { bootstrapCoreEngine, setEnabled, setSwipeConfig, setVoiceConfig } from "../backend";
import { ActionButton, Card, ErrorBanner, FocusGrid, MetricGrid, StatusPill, ToggleRow } from "../components";
import { kbApp } from "../effect/live.ts";
import { t, useLocale } from "../i18n";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { openManager } from "../navigation";
import { KeyboardBuddyStyles } from "../styles";
import type { ManagerPageId } from "../types";
import { useManagerState } from "../useManagerState";

const tabs: Array<{ id: ManagerPageId; key: Parameters<typeof t>[0]; icon: typeof FaBook; hint: Parameters<typeof t>[0] }> = [
  { id: "repos", key: "navRepos", icon: FaBook, hint: "qamReposHint" },
  { id: "swipe", key: "navSwipe", icon: FaHandPointer, hint: "qamSwipeHint" },
  { id: "voice", key: "navVoice", icon: FaMicrophone, hint: "qamVoiceHint" },
  { id: "appearance", key: "navAppearance", icon: FaPalette, hint: "qamAppearanceHint" },
  { id: "phrases", key: "navPhrases", icon: FaCommentAlt, hint: "qamPhrasesHint" },
  { id: "licenses", key: "navLicenses", icon: FaFileAlt, hint: "qamLicensesHint" },
];

export function QuickPanel() {
  useLocale();
  const { state, error, loading, refresh, runAction } = useManagerState();
  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const coreReady = Boolean(state?.runtime.installed && state?.activeRepoId);
  const taskRunning = state?.task?.status === "running";

  return (
    <Focusable className="kb-qam" flow-children="column">
      <KeyboardBuddyStyles />
      <div className="kb-header">
        <div className="kb-u-minw0">
          <div className="kb-title">{t("qamTitle")}</div>
          <div className="kb-subtitle">{t("qamSubtitle")}</div>
        </div>
        <Focusable className="kb-u-row kb-u-gap-6" flow-children="row">
          <LocaleSwitcher />
          <ActionButton
            ariaLabel={t("navOpenFull")}
            description={t("navOpenFull")}
            onClick={() => openManager("repos", true)}
          >
            <FaExpand aria-hidden="true" />
          </ActionButton>
        </Focusable>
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
      ) : !coreReady ? (
        <Card
          title={t("engineBootstrapTitle")}
          right={<StatusPill ok={false}>{t("statusNeedSetup")}</StatusPill>}
        >
          <div className="kb-list-desc" style={{ marginBottom: 8 }}>
            {t("engineBootstrapItems")}
          </div>
          <ActionButton
            variant="primary"
            className="kb-qam-cta-btn"
            disabled={taskRunning}
            onClick={() => void runAction(() => bootstrapCoreEngine("rime-ice"))}
          >
            <FaDownload aria-hidden="true" />{" "}
            {taskRunning ? t("assetDownloading") : t("engineBootstrapBtn")}
          </ActionButton>
          {taskRunning && (
            <>
              <div className="kb-progress" style={{ marginTop: 8 }}>
                <span style={{ width: `${Math.max(4, Math.min(100, state.task.progress || 8))}%` }} />
              </div>
              <div className="kb-muted kb-u-mt-5">
                {state.task.message || t("qamTask")} ({Math.max(4, Math.min(100, state.task.progress || 8))}%)
              </div>
            </>
          )}
        </Card>
      ) : (
        <Card>
          <ToggleRow
            title={t("qamEnable")}
            description={state.enabled ? t("qamActive") : t("qamUsingNative")}
            checked={Boolean(state.enabled)}
            onChange={(next) => void runAction(() => setEnabled(next))}
          />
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
                  state.swipe?.enLexiconEnabled ?? true,
                ),
              )
            }
          />
          <ToggleRow
            title={t("voiceEnable")}
            description={t("voiceQamDesc")}
            checked={state.voice?.enabled ?? true}
            onChange={(next) => void runAction(() => setVoiceConfig({ enabled: next }))}
          />
          <ToggleRow
            title={t("spaceCursorEnable")}
            description={t("spaceCursorTitle")}
            checked={state.voice?.spaceCursorEnabled ?? true}
            onChange={(next) => void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }))}
          />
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
          {taskRunning && (
            <>
              <div className="kb-progress">
                <span style={{ width: `${Math.max(4, Math.min(100, state.task.progress || 8))}%` }} />
              </div>
              <div className="kb-muted kb-u-mt-5">
                {state.task.message || t("qamTask")} ({Math.max(4, Math.min(100, state.task.progress || 8))}%)
              </div>
            </>
          )}
        </Card>
      )}

      {state && (
        <Card
          title={t("qamDetails")}
          right={
            <div style={{ display: "flex", gap: 6 }}>
              <StatusPill ok={Boolean(state.enabled)}>
                {!coreReady ? t("statusNeedSetup") : state.enabled ? t("commonEnabled") : t("commonDisabled")}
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

      <FocusGrid className="kb-nav-pills">
        {tabs.map(({ id, key, icon: Icon, hint }) => (
          <ActionButton
            key={id}
            className="kb-nav-pill"
            onClick={() => openManager(id, true)}
            ariaLabel={t(key)}
            description={t(hint)}
          >
            <Icon aria-hidden="true" /> {t(key)}
          </ActionButton>
        ))}
      </FocusGrid>
    </Focusable>
  );
}
