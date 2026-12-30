import { DialogBody, Focusable } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import {
  FaAngleDoubleLeft,
  FaAngleDoubleRight,
  FaMicrochip,
  FaChevronLeft,
  FaCog,
  FaHandPointer,
  FaKeyboard,
  FaMicrophone,
  FaPalette,
  FaSyncAlt,
} from "react-icons/fa";
import { ActionButton, ErrorBanner, StatusPill } from "../components";
import { t, useLocale } from "../i18n";
import { isCoreLexiconActive, isShuangpinEffectivelyActive, isSwipeEffectivelyActive, isVoiceEffectivelyActive, resolveShuangpinScheme } from "../oskState";
import { getShuangpinSchemeSpec } from "../shuangpin";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { closeManager } from "../navigation";
import { KeyboardBuddyStyles } from "../styles";
import type { ManagerPageId, PluginState } from "../types";
import { useManagerState } from "../useManagerState";
import { getView, updateView, useView } from "../viewState";
import { AppearancePage } from "./AppearancePage";
import { LicensesPage } from "./LicensesPage";
import { RepositoriesPage } from "./RepositoriesPage";
import { ShuangpinPage } from "./ShuangpinPage";
import { SwipePage } from "./SwipePage";
import { VoicePage } from "./VoicePage";

export const MANAGER_ROUTE = "/keyboard-buddy";

const destinations: Array<{ id: ManagerPageId; label: Parameters<typeof t>[0]; icon: typeof FaMicrochip }> = [
  { id: "repos", label: "navRepos", icon: FaMicrochip },
  { id: "swipe", label: "navSwipe", icon: FaHandPointer },
  { id: "voice", label: "navVoice", icon: FaMicrophone },
  { id: "shuangpin", label: "navShuangpin", icon: FaKeyboard },
  { id: "appearance", label: "navAppearance", icon: FaPalette },
  { id: "licenses", label: "navLicenses", icon: FaCog },
];

const pageTitle: Record<ManagerPageId, Parameters<typeof t>[0]> = {
  repos: "pageReposTitle",
  swipe: "pageSwipeTitle",
  voice: "pageVoiceTitle",
  shuangpin: "pageShuangpinTitle",
  appearance: "pageAppearanceTitle",
  licenses: "pageLicensesTitle",
};

export function normalizePageId(raw: string | undefined): ManagerPageId {
  if (raw && destinations.some((d) => d.id === raw)) {
    return raw as ManagerPageId;
  }
  return "repos";
}

function summarizeActiveModules(state: PluginState): string {
  const tags: string[] = [];
  if (isCoreLexiconActive(state)) {
    const activeRepo = state.repositories.find((repo) => repo.id === state.activeRepoId);
    tags.push(activeRepo?.name || t("navRepos"));
    if (isShuangpinEffectivelyActive(state)) {
      const spSpec = getShuangpinSchemeSpec(resolveShuangpinScheme(state));
      tags.push(`${t(spSpec.shortNameKey)}${t("railTagShuangpin")}`);
    }
  }
  if (isSwipeEffectivelyActive(state)) {
    tags.push(t("railTagSwipe"));
  }
  if (isVoiceEffectivelyActive(state)) {
    tags.push(t("railTagVoice"));
  }
  if (state.appearance?.enabled !== false && state.appearance?.floating) {
    tags.push(t("railTagFloat"));
  }
  if (tags.length > 0) return tags.join(" · ");
  if (state.cursor?.spaceCursorEnabled ?? true) return t("railTagCursor");
  return t("railModeStock");
}

function pageContent(
  page: ManagerPageId,
  state: ReturnType<typeof useManagerState>["state"],
  loading: boolean,
  busy: boolean,
  refresh: ReturnType<typeof useManagerState>["refresh"],
  runAction: ReturnType<typeof useManagerState>["runAction"],
) {
  if (page === "repos") return <RepositoriesPage state={state} loading={loading} refresh={refresh} runAction={runAction} />;
  if (page === "swipe") return <SwipePage state={state} runAction={runAction} />;
  if (page === "voice") return <VoicePage state={state} runAction={runAction} />;
  if (page === "shuangpin") return <ShuangpinPage state={state} runAction={runAction} />;
  if (page === "appearance") return <AppearancePage state={state} runAction={runAction} />;
  return <LicensesPage state={state} actionBusy={busy} runAction={runAction} />;
}

export function ManagerPage() {
  useLocale();
  const view = useView();
  const { state, error, busy, loading, refresh, runAction } = useManagerState();
  const page = normalizePageId((view.page || getView().page) as string | undefined);
  const connected = Boolean(state);

  const railStatusLabel = !state
    ? loading
      ? t("statusConnecting")
      : t("statusDisconnected")
    : t("statusRunning");

  const railSubLabel = !state
    ? loading
      ? t("commonLoading")
      : t("statusReconnect")
    : summarizeActiveModules(state);

  const isPinnedStudio = page === "appearance" || page === "voice";
  const [navCollapsed, setNavCollapsed] = useState(isPinnedStudio);
  const manualOverrideRef = useRef(false);

  useEffect(() => {
    if (!manualOverrideRef.current) {
      setNavCollapsed(isPinnedStudio);
    }
  }, [isPinnedStudio]);

  const toggleRail = () => {
    manualOverrideRef.current = true;
    setNavCollapsed((prev) => !prev);
  };

  return (
    <DialogBody
      className="kb-fullpage"
      style={{ height: "100%", boxSizing: "border-box", padding: "0px", overflow: "hidden" }}
    >
      <KeyboardBuddyStyles />
      <Focusable
        className="kb-page-frame"
        flow-children="row"
        onCancel={(event) => {
          event?.stopPropagation?.();
          event?.preventDefault?.();
          closeManager();
        }}
      >
        <Focusable
          className={`kb-page-nav${navCollapsed ? " collapsed" : ""}`}
          flow-children="column"
          aria-label={t("appName")}
        >
          <div className="kb-rail-brand">
            <div style={{ display: "flex", alignItems: "center", justifyContent: navCollapsed ? "center" : "space-between", gap: 4 }}>
              {!navCollapsed && (
                <div className="kb-u-minw0">
                  <h1 className="kb-rail-title">{t("appName")}</h1>
                  <span className={`kb-rail-rec${connected ? "" : " warn"}`}>
                    <i />
                    {railStatusLabel}
                  </span>
                </div>
              )}
              <ActionButton
                variant="ghost"
                className="kb-rail-collapse-btn"
                onClick={toggleRail}
                ariaLabel={navCollapsed ? t("navExpand") : t("navCollapse")}
                description={navCollapsed ? t("navExpand") : t("navCollapse")}
              >
                {navCollapsed ? <FaAngleDoubleRight aria-hidden="true" /> : <FaAngleDoubleLeft aria-hidden="true" />}
              </ActionButton>
            </div>
            {!navCollapsed && <span className="kb-rail-sub">{railSubLabel}</span>}
          </div>

          {destinations.map(({ id, label, icon: Icon }) => (
            <ActionButton
              key={id}
              className={`kb-rail-btn${page === id ? " kb-rail-current" : ""}`}
              onClick={() => updateView({ page: id, focus: "content" })}
              ariaLabel={t(label)}
              description={t(label)}
            >
              <Icon aria-hidden="true" style={{ flexShrink: 0, fontSize: navCollapsed ? "13px" : "11.5px" }} />
              {!navCollapsed && <span className="kb-u-truncate">{t(label)}</span>}
            </ActionButton>
          ))}

          <div className="kb-rail-footer">
            <LocaleSwitcher compact={navCollapsed} />
            <ActionButton
              className="kb-rail-btn"
              onClick={closeManager}
              ariaLabel={t("navClose")}
              description={t("commonBack")}
            >
              <FaChevronLeft aria-hidden="true" className="kb-u-shrink0" />
              {!navCollapsed && <span>{t("commonBack")}</span>}
            </ActionButton>
          </div>
        </Focusable>

        <Focusable className="kb-page-main" flow-children="column">
          {!isPinnedStudio && (
            <div className="kb-main-header">
              <div>
                <div className="kb-title">{t(pageTitle[page])}</div>
                <div className="kb-subtitle">{t("qamSubtitle")}</div>
              </div>
              <div className="kb-u-row kb-u-gap-8">
                {!state ? (
                  <>
                    <StatusPill ok={false}>
                      {loading ? t("statusConnecting") : t("statusDisconnected")}
                    </StatusPill>
                    {!loading && (
                      <ActionButton variant="primary" onClick={() => void refresh()}>
                        <FaSyncAlt aria-hidden="true" /> {t("statusReconnect")}
                      </ActionButton>
                    )}
                  </>
                ) : page === "swipe" ? (
                  <>
                    <StatusPill ok={Boolean(state.swipe?.ctcEncoderEnabled)}>
                      {state.swipe?.ctcEncoderEnabled ? t("swipeCtcActiveBadge") : t("swipeCtcFallbackBadge")}
                    </StatusPill>
                    <StatusPill ok={Boolean(state.swipe?.ipcSocketReady)}>
                      {t("swipeIpc")} {state.swipe?.ipcSocketReady ? t("qamReady") : t("qamNotReady")}
                    </StatusPill>
                  </>
                ) : (
                  <>
                    <StatusPill ok={Boolean(state.runtime.installed)}>
                      {state.runtime.librimeVersion ? `librime ${state.runtime.librimeVersion}` : t("engineBootstrapRequiredTag")}
                    </StatusPill>
                    <StatusPill ok={Boolean(state.ibus.serviceActive)}>
                      IBus {state.ibus.serviceActive ? t("qamReady") : t("qamNotReady")}
                    </StatusPill>
                  </>
                )}
              </div>
            </div>
          )}

          <main
            className={`kb-content${isPinnedStudio ? " kb-content-studio" : ""}`}
            tabIndex={-1}
            style={{ touchAction: "pan-y", overscrollBehaviorY: "contain" }}
          >
            <ErrorBanner error={error || (state?.task?.status === "error" ? state.task.message : "")} />
            {pageContent(page, state, loading, busy, refresh, runAction)}
          </main>
        </Focusable>
      </Focusable>
    </DialogBody>
  );
}
