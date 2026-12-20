import { useState } from "react";
import { FaBook, FaCommentAlt, FaFileAlt, FaExpand, FaMicrochip, FaVial } from "react-icons/fa";
import { KeyboardBuddyStyles } from "../styles";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { t, useLocale } from "../i18n";
import { openManager } from "../navigation";
import type { ManagerPageId } from "../types";
import { useManagerState } from "../useManagerState";
import { ActionButton, Card, ErrorBanner, MetricGrid, StatusPill } from "../components";
import { QamDetailSheet } from "./QamDetailSheet";
import { setEnabled } from "../backend";

const tabs: Array<{ id: ManagerPageId; key: Parameters<typeof t>[0]; icon: typeof FaBook; hint: Parameters<typeof t>[0] }> = [
  { id: "repos", key: "navRepos", icon: FaBook, hint: "qamReposHint" }, { id: "runtime", key: "navRuntime", icon: FaMicrochip, hint: "qamRuntimeHint" }, { id: "phrases", key: "navPhrases", icon: FaCommentAlt, hint: "qamPhrasesHint" }, { id: "preview", key: "navPreview", icon: FaVial, hint: "qamPreviewHint" }, { id: "licenses", key: "navLicenses", icon: FaFileAlt, hint: "qamLicensesHint" },
];

export function QuickPanel() {
  useLocale();
  const { state, error, runAction } = useManagerState();
  const [selected, setSelected] = useState<ManagerPageId | null>(null);
  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const runtimeReady = Boolean(state?.runtime.installed);
  return <div className="kb-qam"><KeyboardBuddyStyles /><div className="kb-header"><div><div className="kb-title">{t("qamTitle")}</div><div className="kb-subtitle">{t("qamSubtitle")}</div></div><div style={{ display: "flex", gap: 7, alignItems: "center" }}><LocaleSwitcher /><ActionButton ariaLabel={t("navOpenFull")} description={t("navOpenFull")} onClick={() => openManager(selected || "repos", true)}><FaExpand aria-hidden="true" /></ActionButton></div></div>
    <div className="kb-nav-pills">{tabs.map(({ id, key, icon: Icon }) => <ActionButton key={id} className={`kb-nav-pill${selected === id ? " active" : ""}`} onClick={() => setSelected(id)} ariaLabel={t(key)}><Icon aria-hidden="true" /> {t(key)}</ActionButton>)}</div>
    <Card><div className="kb-card-head"><div><div className="kb-card-title">{t("qamEnable")}</div><div className="kb-muted">{!runtimeReady ? t("qamNeedSetup") : state?.enabled ? t("qamActive") : t("qamUsingNative")}</div></div><input type="checkbox" checked={Boolean(state?.enabled)} disabled={!state} onChange={(event) => void runAction(() => setEnabled(event.target.checked))} /></div>{state?.task.status === "running" && <><div className="kb-progress"><span style={{ width: `${Math.max(0, Math.min(100, state.task.progress))}%` }} /></div><div className="kb-muted" style={{ marginTop: 5 }}>{state.task.message || t("qamTask")}</div></>}</Card>
    <Card><MetricGrid items={[{ label: t("qamCurrentSchema"), value: active?.name || t("commonNone") }, { label: t("qamAddons"), value: state?.enabledAddons.length || 0 }, { label: t("qamRuntime"), value: state?.runtime.librimeVersion || t("runtimeNotInstalled") }, { label: t("qamIbus"), value: state?.ibus.serviceActive ? t("qamReady") : t("qamNotReady") }]} /><div style={{ display: "flex", gap: 8, marginTop: 10 }}><StatusPill ok={Boolean(state?.enabled)}>{state?.enabled ? t("commonEnabled") : t("commonDisabled")}</StatusPill><StatusPill ok={runtimeReady}>{runtimeReady ? t("qamReady") : t("qamNotReady")}</StatusPill></div></Card>
    <ErrorBanner error={error} />
    {selected && <QamDetailSheet page={selected} state={state} onClose={() => setSelected(null)} />}
    {!selected && <Card><div className="kb-muted">{t("qamDetails")}</div><div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 8 }}>{tabs.map(({ id, key, hint }) => <ActionButton key={id} onClick={() => setSelected(id)} ariaLabel={t(key)} description={t(hint)}>{t(key)}</ActionButton>)}</div></Card>}
  </div>;
}
