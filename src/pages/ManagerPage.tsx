import { DialogBody, Focusable } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import {
  FaAngleDoubleLeft,
  FaAngleDoubleRight,
  FaBook,
  FaChevronLeft,
  FaCommentAlt,
  FaFileAlt,
  FaHandPointer,
  FaMicrophone,
  FaPalette,
  FaSyncAlt,
} from "react-icons/fa";
import { ActionButton, ErrorBanner, StatusPill } from "../components";
import { t, useLocale } from "../i18n";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { closeManager } from "../navigation";
import { KeyboardBuddyStyles } from "../styles";
import type { ManagerPageId } from "../types";
import { useManagerState } from "../useManagerState";
import { getView, updateView, useView } from "../viewState";
import { AppearancePage } from "./AppearancePage";
import { LicensesPage } from "./LicensesPage";
import { PhrasesPage } from "./PhrasesPage";
import { RepositoriesPage } from "./RepositoriesPage";
import { SwipePage } from "./SwipePage";
import { VoicePage } from "./VoicePage";

export const MANAGER_ROUTE = "/keyboard-buddy";

const destinations: Array<{ id: ManagerPageId; label: Parameters<typeof t>[0]; icon: typeof FaBook }> = [
  { id: "repos", label: "navRepos", icon: FaBook },
  { id: "swipe", label: "navSwipe", icon: FaHandPointer },
  { id: "voice", label: "navVoice", icon: FaMicrophone },
  { id: "appearance", label: "navAppearance", icon: FaPalette },
  { id: "phrases", label: "navPhrases", icon: FaCommentAlt },
  { id: "licenses", label: "navLicenses", icon: FaFileAlt },
];

const pageTitle: Record<ManagerPageId, Parameters<typeof t>[0]> = {
  repos: "pageReposTitle",
  swipe: "pageSwipeTitle",
  voice: "pageVoiceTitle",
  appearance: "pageAppearanceTitle",
  phrases: "pagePhrasesTitle",
  licenses: "pageLicensesTitle",
};

function normalizePageId(raw: string | undefined): ManagerPageId {
  if (raw && destinations.some((d) => d.id === raw)) {
    return raw as ManagerPageId;
  }
  return "repos";
}

function pageContent(
  page: ManagerPageId,
  state: ReturnType<typeof useManagerState>["state"],
  loading: boolean,
  refresh: ReturnType<typeof useManagerState>["refresh"],
  runAction: ReturnType<typeof useManagerState>["runAction"],
) {
  if (page === "repos") return <RepositoriesPage state={state} loading={loading} refresh={refresh} runAction={runAction} />;
  if (page === "swipe") return <SwipePage state={state} runAction={runAction} />;
  if (page === "voice") return <VoicePage state={state} runAction={runAction} />;
  if (page === "appearance") return <AppearancePage state={state} runAction={runAction} />;
  if (page === "phrases") return <PhrasesPage runAction={runAction} />;
  return <LicensesPage state={state} runAction={runAction} />;
}

export function ManagerPage() {
  useLocale();
  const view = useView();
  const { state, error, loading, refresh, runAction } = useManagerState();
  const page = normalizePageId(view.page || getView().page);
  const activeRepo = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const coreInitialized = Boolean(state?.runtime.installed && state?.activeRepoId && state?.deployed);
  const ready = Boolean(state?.enabled && coreInitialized);

  const railStatusLabel = !state
    ? loading
      ? t("statusConnecting")
      : t("statusDisconnected")
    : !coreInitialized
      ? t("statusNeedSetup")
      : state.enabled
        ? t("commonEnabled")
        : t("commonDisabled");

  const railSubLabel = !state
    ? loading
      ? t("commonLoading")
      : t("statusReconnect")
    : !coreInitialized
      ? t("qamNeedSetup")
      : `${activeRepo?.name || t("commonNone")}${state.runtime.librimeVersion ? ` · ${state.runtime.librimeVersion}` : ""}`;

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
      style={{ height: "100%", boxSizing: "border-box", padding: "40px 0", overflow: "hidden" }}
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
                  <span className={`kb-rail-rec${ready ? "" : " warn"}`}>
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
                ) : (
                  <>
                    <StatusPill ok={Boolean(state.runtime.installed)}>
                      {state.runtime.librimeVersion ? `librime ${state.runtime.librimeVersion}` : t("statusNeedSetup")}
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
            <ErrorBanner error={error} />
            {pageContent(page, state, loading, refresh, runAction)}
          </main>
        </Focusable>
      </Focusable>
    </DialogBody>
  );
}
