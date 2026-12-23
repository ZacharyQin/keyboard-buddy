import { DialogBody, Focusable } from "@decky/ui";
import { FaBook, FaChevronLeft, FaCommentAlt, FaFileAlt, FaHandPointer, FaMicrochip, FaPalette, FaVial } from "react-icons/fa";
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

export const MANAGER_ROUTE = "/keyboard-buddy";

const destinations: Array<{ id: ManagerPageId; label: Parameters<typeof t>[0]; icon: typeof FaBook }> = [
  { id: "repos", label: "navRepos", icon: FaBook },
  { id: "swipe", label: "navSwipe", icon: FaHandPointer },
  { id: "appearance", label: "navAppearance", icon: FaPalette },
  { id: "runtime", label: "navRuntime", icon: FaMicrochip },
  { id: "phrases", label: "navPhrases", icon: FaCommentAlt },
  { id: "preview", label: "navPreview", icon: FaVial },
  { id: "licenses", label: "navLicenses", icon: FaFileAlt },
];

const pageTitle: Record<ManagerPageId, Parameters<typeof t>[0]> = {
  repos: "pageReposTitle",
  swipe: "pageSwipeTitle",
  appearance: "pageAppearanceTitle",
  runtime: "pageRuntimeTitle",
  phrases: "pagePhrasesTitle",
  preview: "pagePreviewTitle",
  licenses: "pageLicensesTitle",
};

function pageContent(
  page: ManagerPageId,
  state: ReturnType<typeof useManagerState>["state"],
  runAction: ReturnType<typeof useManagerState>["runAction"]
) {
  if (page === "repos") return <RepositoriesPage state={state} runAction={runAction} />;
  if (page === "swipe") return <SwipePage state={state} runAction={runAction} />;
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
        <Focusable className="kb-page-nav" flow-children="column" aria-label={t("appName")}>
          <div className="kb-rail-brand">
            <h1 className="kb-rail-title">{t("appName")}</h1>
            <span className={`kb-rail-rec${ready ? "" : " warn"}`}>
              <i />
              {state?.enabled ? t("commonEnabled") : t("commonDisabled")}
            </span>
            <span className="kb-rail-sub">
              {activeRepo?.name || t("commonNone")}
              {state?.runtime.librimeVersion ? ` · ${state.runtime.librimeVersion}` : ""}
            </span>
          </div>

          {destinations.map(({ id, label, icon: Icon }) => (
            <ActionButton
              key={id}
              className={`kb-rail-btn${page === id ? " kb-rail-current" : ""}`}
              onClick={() => updateView({ page: id, focus: "content" })}
              ariaLabel={t(label)}
              description={t(label)}
            >
              <Icon aria-hidden="true" style={{ flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t(label)}</span>
            </ActionButton>
          ))}

          <div className="kb-rail-footer">
            <LocaleSwitcher />
            <ActionButton
              className="kb-rail-btn"
              onClick={closeManager}
              ariaLabel={t("navClose")}
              description={t("commonBack")}
            >
              <FaChevronLeft aria-hidden="true" /> {t("commonBack")}
            </ActionButton>
          </div>
        </Focusable>

        <div className="kb-page-main">
          <div className="kb-main-header">
            <div>
              <div className="kb-title">{t(pageTitle[page])}</div>
              <div className="kb-subtitle">{t("qamSubtitle")}</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <StatusPill ok={Boolean(state?.runtime.installed)}>
                {state?.runtime.librimeVersion ? `librime ${state.runtime.librimeVersion}` : t("runtimeNotInstalled")}
              </StatusPill>
              <StatusPill ok={Boolean(state?.ibus.serviceActive)}>
                IBus {state?.ibus.serviceActive ? t("qamReady") : t("qamNotReady")}
              </StatusPill>
            </div>
          </div>

          <main className="kb-content" tabIndex={-1}>
            <ErrorBanner error={error} />
            {pageContent(page, state, runAction)}
          </main>
        </div>
      </Focusable>
    </DialogBody>
  );
}
