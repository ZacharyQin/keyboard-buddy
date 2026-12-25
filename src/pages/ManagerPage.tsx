import { DialogBody, Focusable } from "@decky/ui";
import { useEffect, useRef, useState } from "react";
import { FaAngleDoubleLeft, FaAngleDoubleRight, FaBook, FaChevronLeft, FaCommentAlt, FaFileAlt, FaHandPointer, FaMicrochip, FaMicrophone, FaPalette, FaVial } from "react-icons/fa";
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
import { PreviewPage } from "./PreviewPage";
import { RepositoriesPage } from "./RepositoriesPage";
import { RuntimePage } from "./RuntimePage";
import { SwipePage } from "./SwipePage";
import { VoicePage } from "./VoicePage";

export const MANAGER_ROUTE = "/keyboard-buddy";

const destinations: Array<{ id: ManagerPageId; label: Parameters<typeof t>[0]; icon: typeof FaBook }> = [
  { id: "repos", label: "navRepos", icon: FaBook },
  { id: "swipe", label: "navSwipe", icon: FaHandPointer },
  { id: "voice", label: "navVoice", icon: FaMicrophone },
  { id: "appearance", label: "navAppearance", icon: FaPalette },
  { id: "runtime", label: "navRuntime", icon: FaMicrochip },
  { id: "phrases", label: "navPhrases", icon: FaCommentAlt },
  { id: "preview", label: "navPreview", icon: FaVial },
  { id: "licenses", label: "navLicenses", icon: FaFileAlt },
];

const pageTitle: Record<ManagerPageId, Parameters<typeof t>[0]> = {
  repos: "pageReposTitle",
  swipe: "pageSwipeTitle",
  voice: "pageVoiceTitle",
  appearance: "pageAppearanceTitle",
  runtime: "pageRuntimeTitle",
  phrases: "pagePhrasesTitle",
  preview: "pagePreviewTitle",
  licenses: "pageLicensesTitle",
};

function pageContent(
  page: ManagerPageId,
  state: ReturnType<typeof useManagerState>["state"],
  runAction: ReturnType<typeof useManagerState>["runAction"],
) {
  if (page === "repos") return <RepositoriesPage state={state} runAction={runAction} />;
  if (page === "swipe") return <SwipePage state={state} runAction={runAction} />;
  if (page === "voice") return <VoicePage state={state} runAction={runAction} />;
  if (page === "appearance") return <AppearancePage state={state} runAction={runAction} />;
  if (page === "runtime") return <RuntimePage state={state} runAction={runAction} />;
  if (page === "phrases") return <PhrasesPage runAction={runAction} />;
  if (page === "preview") return <PreviewPage state={state} />;
  return <LicensesPage />;
}

export function ManagerPage() {
  useLocale();
  const view = useView();
  const { state, error, runAction } = useManagerState();
  const page = view.page || getView().page;
  const activeRepo = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const ready = Boolean(state?.enabled && state?.runtime.installed && state?.deployed);

  const isPinnedStudio = page === "appearance" || page === "voice";

  // Auto-collapse rail when entering Appearance or Voice Studio for ~94% 1:1 physical screen preview width, while honoring manual toggle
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
                    {state?.enabled ? t("commonEnabled") : t("commonDisabled")}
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
            {!navCollapsed && (
              <span className="kb-rail-sub">
                {activeRepo?.name || t("commonNone")}
                {state?.runtime.librimeVersion ? ` · ${state.runtime.librimeVersion}` : ""}
              </span>
            )}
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
              {!navCollapsed && (
                <span className="kb-u-truncate">{t(label)}</span>
              )}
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
                <StatusPill ok={Boolean(state?.runtime.installed)}>
                  {state?.runtime.librimeVersion ? `librime ${state.runtime.librimeVersion}` : t("runtimeNotInstalled")}
                </StatusPill>
                <StatusPill ok={Boolean(state?.ibus.serviceActive)}>
                  IBus {state?.ibus.serviceActive ? t("qamReady") : t("qamNotReady")}
                </StatusPill>
              </div>
            </div>
          )}

          <main className={`kb-content${isPinnedStudio ? " kb-content-studio" : ""}`} tabIndex={-1}>
            <ErrorBanner error={error} />
            {pageContent(page, state, runAction)}
          </main>
        </Focusable>
      </Focusable>
    </DialogBody>
  );
}
