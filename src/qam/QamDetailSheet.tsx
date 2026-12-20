import type { ManagerPageId, PluginState } from "../types";
import { t } from "../i18n";
import { ActionButton, Card, MetricGrid, StatusPill } from "../components";
import { openManager } from "../navigation";

export function QamDetailSheet({ page, state, onClose }: { page: ManagerPageId; state: PluginState | null; onClose: () => void }) {
  if (!page) return null;
  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const titleKey = page === "repos" ? "pageReposTitle" : page === "runtime" ? "pageRuntimeTitle" : page === "phrases" ? "pagePhrasesTitle" : page === "preview" ? "pagePreviewTitle" : "pageLicensesTitle";
  const metrics = page === "repos" ? [{ label: t("qamCurrentSchema"), value: active?.name || t("commonNone") }, { label: t("qamAddons"), value: state?.enabledAddons.length || 0 }] : page === "runtime" ? [{ label: t("qamRuntime"), value: state?.runtime.librimeVersion || t("runtimeNotInstalled") }, { label: t("statusTask"), value: state?.task.status || t("commonUnknown") }] : page === "phrases" ? [{ label: t("navPhrases"), value: state?.phraseCount || 0 }, { label: t("statusIbus"), value: state?.ibus.serviceActive ? t("qamReady") : t("qamNotReady") }] : page === "preview" ? [{ label: t("previewInput"), value: t("previewEngine") }, { label: t("qamReady"), value: state?.deployed ? t("commonEnabled") : t("qamNotReady") }] : [{ label: t("licensesRepos"), value: state?.repositories.length || 0 }, { label: t("licensesRuntime"), value: state?.runtime.installed ? t("qamReady") : t("qamNotReady") }];
  return <Card title={t(titleKey)} className="kb-detail-sheet"><MetricGrid items={metrics} /><div style={{ display: "flex", gap: 7, marginTop: 10 }}><ActionButton onClick={() => openManager(page, true)}>{t("qamOpenTab", { name: t(titleKey) })}</ActionButton><ActionButton onClick={onClose}>{t("commonBack")}</ActionButton></div><div style={{ marginTop: 9 }}><StatusPill ok={Boolean(state?.enabled)}>{state?.enabled ? t("commonEnabled") : t("commonDisabled")}</StatusPill></div></Card>;
}
