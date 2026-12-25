import { Focusable } from "@decky/ui";
import { useState } from "react";
import { FaBook, FaCommentAlt, FaExpand, FaFileAlt, FaHandPointer, FaMicrochip, FaMicrophone, FaPalette, FaVial } from "react-icons/fa";
import { kbApp } from "../effect/live.ts";
import { buildLayoutPresetPatch } from "../appearance/themes";
import { clearSwipeTraces, setEnabled, setSwipeConfig, setSwipeTraceRecording, setVoiceConfig } from "../backend";
import { ActionButton, Card, confirmDestructive, ErrorBanner, FocusGrid, MetricGrid, StatusPill, ToggleRow } from "../components";
import { t, useLocale } from "../i18n";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { openManager } from "../navigation";
import { KeyboardBuddyStyles } from "../styles";
import type { ManagerPageId } from "../types";
import { useManagerState } from "../useManagerState";
import { QamDetailSheet } from "./QamDetailSheet";

const tabs: Array<{ id: ManagerPageId; key: Parameters<typeof t>[0]; icon: typeof FaBook; hint: Parameters<typeof t>[0] }> = [
  { id: "repos", key: "navRepos", icon: FaBook, hint: "qamReposHint" },
  { id: "swipe", key: "navSwipe", icon: FaHandPointer, hint: "qamSwipeHint" },
  { id: "voice", key: "navVoice", icon: FaMicrophone, hint: "qamVoiceHint" },
  { id: "appearance", key: "navAppearance", icon: FaPalette, hint: "qamAppearanceHint" },
  { id: "runtime", key: "navRuntime", icon: FaMicrochip, hint: "qamRuntimeHint" },
  { id: "phrases", key: "navPhrases", icon: FaCommentAlt, hint: "qamPhrasesHint" },
  { id: "preview", key: "navPreview", icon: FaVial, hint: "qamPreviewHint" },
  { id: "licenses", key: "navLicenses", icon: FaFileAlt, hint: "qamLicensesHint" },
];

export function QuickPanel() {
  useLocale();
  const { state, error, runAction } = useManagerState();
  const [selected, setSelected] = useState<ManagerPageId | null>("repos");
  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const runtimeReady = Boolean(state?.runtime.installed);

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
            onClick={() => openManager(selected || "repos", true)}
          >
            <FaExpand aria-hidden="true" />
          </ActionButton>
        </Focusable>
      </div>

      <Card>
        <ToggleRow
          title={t("qamEnable")}
          description={!runtimeReady ? t("qamNeedSetup") : state?.enabled ? t("qamActive") : t("qamUsingNative")}
          checked={Boolean(state?.enabled)}
          disabled={!state}
          onChange={(next) => void runAction(() => setEnabled(next))}
        />
        <ToggleRow
          title={t("qamSwipeEnable")}
          description={t("qamSwipeDesc")}
          checked={Boolean(state?.swipe?.enabled)}
          disabled={!state}
          onChange={(next) => void runAction(() => setSwipeConfig(next, state?.swipe?.touchEnabled ?? true, state?.swipe?.padsEnabled ?? false, state?.swipe?.trailEnabled ?? true, state?.swipe?.enLexiconEnabled ?? true))}
        />
        <ToggleRow
          title={t("voiceEnable")}
          description={t("voiceQamDesc")}
          checked={state?.voice?.enabled ?? true}
          disabled={!state}
          onChange={(next) => void runAction(() => setVoiceConfig({ enabled: next }))}
        />
        <div className="kb-u-mt-5" style={{ display: "flex", justifyContent: "flex-end" }}>
          <ActionButton variant="ghost" onClick={() => openManager("voice", true)}>
            <FaMicrophone aria-hidden="true" /> {t("qamVoiceConfigBtn")}
          </ActionButton>
        </div>
        <ToggleRow
          title={t("spaceCursorEnable")}
          description={t("spaceCursorTitle")}
          checked={state?.voice?.spaceCursorEnabled ?? true}
          disabled={!state}
          onChange={(next) => void runAction(() => setVoiceConfig({ spaceCursorEnabled: next }))}
        />
        <ToggleRow
          title={t("qamFloatingEnable")}
          description={t("qamFloatingDesc", { scale: state?.appearance?.widthPct ?? 54 })}
          checked={Boolean(state?.appearance?.floating)}
          disabled={!state}
          onChange={(next) => {
            const patch =
              next && (!state?.appearance?.layoutPreset || state.appearance.layoutPreset === "native-docked")
                ? buildLayoutPresetPatch("phone-compact")
                : next
                  ? { enabled: true, floating: true, passiveTouchFocus: true }
                  : buildLayoutPresetPatch("native-docked");
            kbApp.patchAppearanceLive(patch, true);
          }}
        />
        <ToggleRow
          title={t("swipeTraceEnable")}
          description={t("swipeTraceQamDesc", { count: state?.swipe?.traceCount ?? 0, max: state?.swipe?.traceMaxCount ?? 5000 })}
          checked={Boolean(state?.swipe?.traceRecordingEnabled)}
          disabled={!state}
          onChange={(next) => void runAction(() => setSwipeTraceRecording(next))}
        />
        {(state?.swipe?.traceCount ?? 0) > 0 && (
          <div className="kb-u-mt-8">
            <ActionButton
              variant="danger"
              onClick={() =>
                confirmDestructive({
                  title: t("swipeTraceClearTitle"),
                  description: t("swipeTraceClearDesc"),
                  okText: t("swipeTraceClear"),
                  cancelText: t("commonCancel"),
                  onConfirm: () => void runAction(() => clearSwipeTraces()),
                })
              }
            >
              {t("swipeTraceClear")} ({state?.swipe?.traceCount ?? 0})
            </ActionButton>
          </div>
        )}
        {state?.task.status === "running" && (
          <>
            <div className="kb-progress">
              <span style={{ width: `${Math.max(0, Math.min(100, state.task.progress))}%` }} />
            </div>
            <div className="kb-muted kb-u-mt-5">
              {state.task.message || t("qamTask")}
            </div>
          </>
        )}
      </Card>

      <Card
        title={t("qamDetails")}
        right={
          <div style={{ display: "flex", gap: 6 }}>
            <StatusPill ok={Boolean(state?.enabled)}>{state?.enabled ? t("commonEnabled") : t("commonDisabled")}</StatusPill>
            <StatusPill ok={runtimeReady}>{runtimeReady ? t("qamReady") : t("qamNotReady")}</StatusPill>
          </div>
        }
      >
        <MetricGrid
          items={[
            { label: t("qamCurrentSchema"), value: active?.name || t("commonNone") },
            { label: t("qamAddons"), value: state?.enabledAddons.length || 0 },
            { label: t("qamRuntime"), value: state?.runtime.librimeVersion || t("runtimeNotInstalled") },
            { label: t("qamIbus"), value: state?.ibus.serviceActive ? t("qamReady") : t("qamNotReady") },
          ]}
        />
      </Card>

      <ErrorBanner error={error} />

      {selected && <QamDetailSheet page={selected} state={state} onClose={() => setSelected(null)} />}

      <FocusGrid className="kb-nav-pills">
        {tabs.map(({ id, key, icon: Icon, hint }) => (
          <ActionButton
            key={id}
            className={`kb-nav-pill${selected === id ? " active" : ""}`}
            onClick={() => (selected === id ? openManager(id, true) : setSelected(id))}
            ariaLabel={t(key)}
            description={selected === id ? t("qamOpenTab", { name: t(key) }) : t(hint)}
          >
            <Icon aria-hidden="true" /> {t(key)}
          </ActionButton>
        ))}
      </FocusGrid>
    </Focusable>
  );
}
