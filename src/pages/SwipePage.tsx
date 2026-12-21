import { Focusable } from "@decky/ui";
import { useEffect, useState } from "react";
import { clearSwipeTraces, importLocalBundle, installBundle, removeBundle, setSwipeConfig, setSwipeTraceRecording } from "../backend";
import { ActionButton, Card, confirmDestructive, StatusPill, TextInputField, ToggleRow } from "../components";
import { t } from "../i18n";
import type { PluginState } from "../types";
import { isValidSha256 } from "../oskState";

const BUNDLE_ID = "swipe-en-lexicon";

export function SwipePage({ state, runAction }: { state: PluginState | null; runAction: (action: () => Promise<PluginState | void>) => Promise<void> }) {
  const swipe = state?.swipe;
  const bundle = state?.bundles?.find(item => item.id === BUNDLE_ID);
  const [direct, setDirect] = useState("");
  const [sha, setSha] = useState("");
  const [local, setLocal] = useState("/home/deck/Downloads/swipe-en-lexicon-v1.tar.gz");
  useEffect(() => { setDirect(""); setSha(""); }, [bundle?.installedSha256]);
  const update = (enabled: boolean, touch = swipe?.touchEnabled ?? true, pads = swipe?.padsEnabled ?? false, trail = swipe?.trailEnabled ?? true, en = swipe?.enLexiconEnabled ?? true) =>
    void runAction(() => setSwipeConfig(enabled, touch, pads, trail, en));
  const shaOkay = !sha.trim() || isValidSha256(sha);
  const remove = () => confirmDestructive({ title: t("swipeRemoveTitle"), description: t("swipeRemoveDesc"), okText: t("swipeRemove"), cancelText: t("commonCancel"), onConfirm: () => void runAction(() => removeBundle(BUNDLE_ID)) });
  const clearTraces = () => confirmDestructive({ title: t("swipeTraceClearTitle"), description: t("swipeTraceClearDesc"), okText: t("swipeTraceClear"), cancelText: t("commonCancel"), onConfirm: () => void runAction(() => clearSwipeTraces()) });
  return (
    <>
      <Card title={t("swipeMaster")}>
        <ToggleRow title={t("swipeMaster")} description={t("swipeMasterDesc")} checked={Boolean(swipe?.enabled)} disabled={!state} onChange={next => update(next)} />
        <ToggleRow title={t("swipeTouch")} description={t("swipeTouchDesc")} checked={Boolean(swipe?.touchEnabled)} disabled={!state || !swipe?.enabled} onChange={next => update(Boolean(swipe?.enabled), next)} />
        <ToggleRow title={t("swipePads")} description={t("swipePadsDesc")} checked={Boolean(swipe?.padsEnabled)} disabled={!state || !swipe?.enabled} onChange={next => update(Boolean(swipe?.enabled), undefined, next)} />
        <ToggleRow title={t("swipeTrail")} description={t("swipeTrailDesc")} checked={Boolean(swipe?.trailEnabled)} disabled={!state || !swipe?.enabled} onChange={next => update(Boolean(swipe?.enabled), undefined, undefined, next)} />
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }} flow-children="row">
          <StatusPill ok={Boolean(swipe?.pinyinLexiconReady)}>{t("swipePinyinIndex")} · {swipe?.pinyinSpellingsCount || 0}</StatusPill>
          <StatusPill ok={Boolean(swipe?.ipcSocketReady)}>{t("swipeIpc")} · {swipe?.ipcSocketReady ? t("qamReady") : t("qamNotReady")}</StatusPill>
        </Focusable>
      </Card>

      <Card title={t("swipeTraceTitle")}>
        <ToggleRow
          title={t("swipeTraceEnable")}
          description={t("swipeTraceDesc")}
          checked={Boolean(swipe?.traceRecordingEnabled)}
          disabled={!state}
          onChange={next => void runAction(() => setSwipeTraceRecording(next))}
        />
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10, alignItems: "center" }} flow-children="row">
          <StatusPill ok={!swipe?.traceCapReached}>{t("swipeTraceCount", { count: swipe?.traceCount ?? 0, max: swipe?.traceMaxCount ?? 5000 })}</StatusPill>
          <ActionButton disabled={!swipe?.traceCount} onClick={clearTraces}>{t("swipeTraceClear")}</ActionButton>
        </Focusable>
        {swipe?.traceCapReached && <div className="kb-list-desc" style={{ marginTop: 6, color: "var(--kb-coral)" }}>{t("swipeTraceCapHint")}</div>}
        {swipe?.traceFilePath && <div className="kb-list-desc" style={{ marginTop: 6, wordBreak: "break-all" }}>{t("swipeTracePath", { path: swipe.traceFilePath })}</div>}
      </Card>

      <Card title={t("swipeEnglishTitle")}>
        <div className="kb-list-desc">{t("swipeEnglishDesc")}</div>
        <div className="kb-row" style={{ marginTop: 8 }}>
          <div className="kb-list-title">{bundle?.name || BUNDLE_ID}</div>
          <StatusPill ok={Boolean(bundle?.installed)}>{bundle?.installed ? t("swipeBundleInstalled") : t("swipeBundleMissing")}</StatusPill>
        </div>
        <ToggleRow title={t("swipeEnglishEnabled")} description={bundle?.installed ? t("swipeEnglishDesc") : t("swipeEnglishDisabled")} checked={Boolean(swipe?.enLexiconEnabled)} disabled={!bundle?.installed || !swipe?.enabled} onChange={next => update(Boolean(swipe?.enabled), undefined, undefined, undefined, next)} />
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }} flow-children="row">
          <ActionButton disabled={!state?.cdnBaseUrl?.trim()} onClick={() => void runAction(() => installBundle(BUNDLE_ID))}>{t("swipeDownload")}</ActionButton>
        </Focusable>
        {!state?.cdnBaseUrl?.trim() && <div className="kb-list-desc" style={{ marginTop: 5 }}>{t("swipeCdnUnavailable")}</div>}
        <TextInputField label={t("swipeDirect")} value={direct} onChange={setDirect} />
        <TextInputField label={t("swipeSha")} value={sha} onChange={setSha} />
        {!shaOkay && <div className="kb-list-desc" style={{ color: "var(--kb-coral)" }}>{t("runtimeShaInvalid")}</div>}
        <div style={{ marginTop: 10 }}><ActionButton disabled={!direct.trim() || !shaOkay} onClick={() => void runAction(() => installBundle(BUNDLE_ID, direct.trim(), sha.trim()))}>{t("swipeDirectInstall")}</ActionButton></div>
      </Card>

      <Card title={t("swipeOffline")}>
        <TextInputField label={t("swipePath")} value={local} onChange={setLocal} />
        <Focusable style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 10 }} flow-children="row">
          <ActionButton disabled={!local.trim()} onClick={() => void runAction(() => importLocalBundle(BUNDLE_ID, local.trim()))}>{t("swipeImport")}</ActionButton>
          {bundle?.installed && <ActionButton onClick={remove}>{t("swipeRemove")}</ActionButton>}
        </Focusable>
      </Card>
    </>
  );
}
