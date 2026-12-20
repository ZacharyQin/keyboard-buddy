import { useEffect, useState } from "react";
import { importLocalRuntime, installRuntime, removeRuntimeBundle, setCdnBaseUrl } from "../backend";
import type { PluginState } from "../types";
import { t } from "../i18n";
import { ActionButton, Card, confirmDestructive, StatusPill } from "../components";
import { formatBytes, isValidSha256, runtimeNeedsUpdate } from "../oskState";

export function RuntimePage({ state, runAction }: { state: PluginState | null; runAction: (action: () => Promise<PluginState | void>) => Promise<void> }) {
  const runtime = state?.runtime;
  const [cdn, setCdn] = useState(state?.cdnBaseUrl || "");
  const [direct, setDirect] = useState("");
  const [sha, setSha] = useState("");
  const [local, setLocal] = useState("/home/deck/Downloads/librime-runtime-linux-x86_64.tar.gz");
  useEffect(() => { if (state?.cdnBaseUrl !== undefined) setCdn(state.cdnBaseUrl); }, [state?.cdnBaseUrl]);
  const remove = () => confirmDestructive({ title: t("runtimeRemoveTitle"), description: t("runtimeRemoveDesc"), okText: t("runtimeRemove"), cancelText: t("commonCancel"), onConfirm: () => void runAction(() => removeRuntimeBundle()) });
  const shaOkay = !sha.trim() || isValidSha256(sha);
  return <>
    <Card title={t("runtimeHealth")}>
      <div className="kb-row"><div><div className="kb-list-title">{runtime?.installed ? t("runtimeInstalled") : t("runtimeNotInstalled")}</div><div className="kb-list-desc">{runtime ? t("runtimeLibrime", { version: runtime.librimeVersion || runtime.version || t("commonUnknown") }) : t("runtimeNotInstalled")}</div></div><StatusPill ok={Boolean(runtime && !runtimeNeedsUpdate(runtime))}>{runtime && !runtimeNeedsUpdate(runtime) ? t("qamReady") : t("qamNotReady")}</StatusPill></div>
      <div className="kb-list-desc" style={{ marginTop: 8 }}>{runtime?.mergedPlugins?.length ? t("runtimePlugins", { plugins: runtime.mergedPlugins.join(", ") }) : t("runtimePlugins", { plugins: t("runtimeCore") })}</div>
      <div className="kb-list-desc" style={{ marginTop: 4 }}>{t("runtimeArtifact")} · {runtime?.filename || t("commonUnknown")} · {formatBytes(runtime?.expectedSize || 0)}</div>
    </Card>
    <Card title={t("runtimeCdn")}>
      <label className="kb-field"><span>{t("runtimeCdnLabel")}</span><input value={cdn} placeholder={t("runtimeCdnHint")} onChange={(e) => setCdn(e.target.value)} /></label>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }}><ActionButton disabled={!cdn.trim()} onClick={() => void runAction(() => setCdnBaseUrl(cdn.trim()))}>{t("runtimeSaveCdn")}</ActionButton><ActionButton disabled={!cdn.trim()} onClick={() => void runAction(async () => { const next = await setCdnBaseUrl(cdn.trim()); await installRuntime("", sha.trim() || undefined); return next; })}>{runtime?.installed ? t("runtimeRedownload") : t("runtimeDownload")}</ActionButton></div>
      <label className="kb-field"><span>{t("runtimeDirect")}</span><input value={direct} onChange={(e) => setDirect(e.target.value)} /></label>
      <label className="kb-field"><span>{t("runtimeSha")}</span><input value={sha} onChange={(e) => setSha(e.target.value)} aria-invalid={!shaOkay} /></label>
      {!shaOkay && <div className="kb-list-desc" style={{ color: "var(--kb-coral)", marginTop: 4 }}>{t("runtimeShaInvalid")}</div>}
      <div style={{ marginTop: 10 }}><ActionButton disabled={!direct.trim() || !shaOkay} onClick={() => void runAction(() => installRuntime(direct.trim(), sha.trim() || undefined))}>{t("runtimeDirectInstall")}</ActionButton></div>
    </Card>
    <Card title={t("runtimeOffline")}>
      <label className="kb-field"><span>{t("runtimePath")}</span><input value={local} onChange={(e) => setLocal(e.target.value)} /></label>
      <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }}><ActionButton disabled={!local.trim()} onClick={() => void runAction(() => importLocalRuntime(local.trim()))}>{t("runtimeImport")}</ActionButton>{runtime?.installed && <ActionButton onClick={remove}>{t("runtimeRemove")}</ActionButton>}</div>
    </Card>
  </>;
}
