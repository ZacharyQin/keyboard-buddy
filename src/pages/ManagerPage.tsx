import { DialogBody } from "@decky/ui";
import { FaBook, FaCommentAlt, FaFileAlt, FaMicrochip, FaVial, FaChevronLeft } from "react-icons/fa";
import { KeyboardBuddyStyles } from "../styles";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { t, useLocale } from "../i18n";
import { closeManager } from "../navigation";
import { getView, updateView, useView } from "../viewState";
import { ErrorBanner, ActionButton } from "../components";
import { useManagerState } from "../useManagerState";
import type { ManagerPageId } from "../types";
import { RepositoriesPage } from "./RepositoriesPage";
import { RuntimePage } from "./RuntimePage";
import { PhrasesPage } from "./PhrasesPage";
import { PreviewPage } from "./PreviewPage";
import { LicensesPage } from "./LicensesPage";

export const MANAGER_ROUTE = "/keyboard-buddy";
const destinations: Array<{ id: ManagerPageId; label: Parameters<typeof t>[0]; icon: typeof FaBook }> = [
  { id: "repos", label: "navRepos", icon: FaBook }, { id: "runtime", label: "navRuntime", icon: FaMicrochip }, { id: "phrases", label: "navPhrases", icon: FaCommentAlt }, { id: "preview", label: "navPreview", icon: FaVial }, { id: "licenses", label: "navLicenses", icon: FaFileAlt },
];
const pageTitle: Record<ManagerPageId, Parameters<typeof t>[0]> = { repos: "pageReposTitle", runtime: "pageRuntimeTitle", phrases: "pagePhrasesTitle", preview: "pagePreviewTitle", licenses: "pageLicensesTitle" };

function pageContent(page: ManagerPageId, state: ReturnType<typeof useManagerState>["state"], runAction: ReturnType<typeof useManagerState>["runAction"]) {
  if (page === "repos") return <RepositoriesPage state={state} runAction={runAction} />;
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
  return <DialogBody className="kb-fullpage" style={{ height: "100%", boxSizing: "border-box", padding: "40px 0", overflow: "hidden" }} onCancel={closeManager}>
    <KeyboardBuddyStyles />
    <div className="kb-header"><div><div className="kb-title">{t(pageTitle[page])}</div><div className="kb-subtitle">{t("qamSubtitle")}</div></div><div style={{ display: "flex", alignItems: "center", gap: 8 }}><LocaleSwitcher /><ActionButton onClick={closeManager} ariaLabel={t("navClose")} description={t("commonBack")}><FaChevronLeft aria-hidden="true" /> {t("commonBack")}</ActionButton></div></div>
    <div className="kb-shell">
      <nav className="kb-rail" aria-label={t("appName")}>
        {destinations.map(({ id, label, icon: Icon }) => <ActionButton key={id} className={`kb-rail-item${page === id ? " active" : ""}`} onClick={() => updateView({ page: id, focus: "content" })} ariaLabel={t(label)} description={t(label)}><span className="kb-rail-label"><Icon aria-hidden="true" />{t(label)}</span>{id === "repos" && state?.activeRepoId ? <span className="kb-status-pill ok" style={{ marginTop: 5 }}>{t("repoActive")}</span> : null}</ActionButton>)}
      </nav>
      <main className="kb-content" tabIndex={-1}><ErrorBanner error={error} />{pageContent(page, state, runAction)}</main>
    </div>
  </DialogBody>;
}
