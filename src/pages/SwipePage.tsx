import { FaBolt, FaDotCircle, FaGamepad, FaHandPointer, FaMagic } from "react-icons/fa";
import { openFilePicker, type FileSelectionType } from "@decky/api";
import { Focusable } from "@decky/ui";
import { useEffect, useState } from "react";
import { clearSwipeTraces, importLocalBundle, installBundle, removeBundle, setSwipeConfig, setSwipeTraceRecording } from "../backend";
import { ActionButton, Card, confirmDestructive, FocusGrid, StatusPill, TextInputField, ToggleRow } from "../components";
import { t } from "../i18n";
import { isValidSha256 } from "../oskState";
import type { PluginState } from "../types";

const BUNDLE_ID = "swipe-en-lexicon";
const FILE_SELECTION_FILE = 0 as FileSelectionType;

export function SwipePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const swipe = state?.swipe;
  const bundle = state?.bundles?.find((item) => item.id === BUNDLE_ID);
  const [direct, setDirect] = useState("");
  const [sha, setSha] = useState("");
  const [local, setLocal] = useState("/home/deck/Downloads/swipe-en-lexicon-v1.tar.gz");

  useEffect(() => {
    setDirect("");
    setSha("");
  }, [bundle?.installedSha256]);

  const update = (
    enabled: boolean,
    touch = swipe?.touchEnabled ?? true,
    pads = swipe?.padsEnabled ?? false,
    trail = swipe?.trailEnabled ?? true,
    en = swipe?.enLexiconEnabled ?? true,
  ) => void runAction(() => setSwipeConfig(enabled, touch, pads, trail, en));

  const shaOkay = !sha.trim() || isValidSha256(sha);

  const pickArchive = async () => {
    const res = await openFilePicker(
      FILE_SELECTION_FILE,
      "/home/deck/Downloads",
      true,
      true,
      undefined,
      ["gz", "tgz", "tar", "xz", "zip"],
    );
    const chosen = res?.realpath || res?.path;
    if (chosen) setLocal(chosen);
  };

  const remove = () =>
    confirmDestructive({
      title: t("swipeRemoveTitle"),
      description: t("swipeRemoveDesc"),
      okText: t("swipeRemove"),
      cancelText: t("commonCancel"),
      onConfirm: () => void runAction(() => removeBundle(BUNDLE_ID)),
    });

  const clearTraces = () =>
    confirmDestructive({
      title: t("swipeTraceClearTitle"),
      description: t("swipeTraceClearDesc"),
      okText: t("swipeTraceClear"),
      cancelText: t("commonCancel"),
      onConfirm: () => void runAction(() => clearSwipeTraces()),
    });

  const traceCount = swipe?.traceCount ?? 0;
  const traceMax = swipe?.traceMaxCount ?? 5000;
  const tracePct = Math.max(0, Math.min(100, (traceCount / Math.max(1, traceMax)) * 100));

  return (
    <>
      <Card
        title={t("swipeMaster")}
        right={
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <StatusPill ok={Boolean(swipe?.pinyinLexiconReady)}>
              {t("swipePinyinIndex")} · {swipe?.pinyinSpellingsCount || 0}
            </StatusPill>
            <StatusPill ok={Boolean(swipe?.ipcSocketReady)}>
              {t("swipeIpc")} · {swipe?.ipcSocketReady ? t("qamReady") : t("qamNotReady")}
            </StatusPill>
          </div>
        }
      >
        <FocusGrid className="kb-studio-grid-2" focusable={Boolean(state)}>
          <ToggleRow
            icon={<FaBolt />}
            title={t("swipeMaster")}
            description={t("swipeMasterDesc")}
            checked={Boolean(swipe?.enabled)}
            disabled={!state}
            onChange={(next) => update(next)}
          />
          <ToggleRow
            icon={<FaHandPointer />}
            title={t("swipeTouch")}
            description={t("swipeTouchDesc")}
            checked={Boolean(swipe?.touchEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), next)}
          />
          <ToggleRow
            icon={<FaGamepad />}
            title={t("swipePads")}
            description={t("swipePadsDesc")}
            checked={Boolean(swipe?.padsEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), undefined, next)}
          />
          <ToggleRow
            icon={<FaMagic />}
            title={t("swipeTrail")}
            description={t("swipeTrailDesc")}
            checked={Boolean(swipe?.trailEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), undefined, undefined, next)}
          />
        </FocusGrid>
      </Card>

      <Card
        title={t("swipeTraceTitle")}
        right={
          <StatusPill ok={!swipe?.traceCapReached}>
            {t("swipeTraceCount", { count: traceCount, max: traceMax })}
          </StatusPill>
        }
      >
        <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }} focusable={Boolean(state)}>
          <ToggleRow
            icon={<FaDotCircle />}
            title={t("swipeTraceEnable")}
            description={t("swipeTraceDesc")}
            checked={Boolean(swipe?.traceRecordingEnabled)}
            disabled={!state}
            onChange={(next) => void runAction(() => setSwipeTraceRecording(next))}
          />

          <div className="kb-bento-tile">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <span className="kb-field-label">{t("swipeTraceShort")}</span>
              <ActionButton variant="danger" disabled={!traceCount} onClick={clearTraces}>
                {t("swipeTraceClear")}
              </ActionButton>
            </div>
            <div className="kb-progress" style={{ marginTop: 2 }}>
              <span style={{ width: `${tracePct}%` }} />
            </div>
            {swipe?.traceCapReached && (
              <div className="kb-list-desc" style={{ color: "var(--kb-coral)" }}>
                {t("swipeTraceCapHint")}
              </div>
            )}
            {swipe?.traceFilePath && (
              <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", fontSize: "8.8px" }}>
                {swipe.traceFilePath}
              </div>
            )}
          </div>
        </FocusGrid>
      </Card>

      <Card
        title={t("swipeEnglishTitle")}
        right={
          <FocusGrid style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }} focusable={Boolean(state?.cdnBaseUrl?.trim())}>
            <StatusPill ok={Boolean(bundle?.installed)}>
              {bundle?.installed ? t("swipeBundleInstalled") : t("swipeBundleMissing")}
            </StatusPill>
            <ActionButton
              variant="primary"
              disabled={!state?.cdnBaseUrl?.trim()}
              onClick={() => void runAction(() => installBundle(BUNDLE_ID))}
            >
              {t("swipeDownload")}
            </ActionButton>
          </FocusGrid>
        }
      >
        <FocusGrid className="kb-studio-grid-2" style={{ alignItems: "stretch" }} focusable={Boolean(bundle?.installed && swipe?.enabled)}>
          <ToggleRow
            title={t("swipeEnglishEnabled")}
            description={bundle?.installed ? t("swipeEnglishDesc") : t("swipeEnglishDisabled")}
            checked={Boolean(swipe?.enLexiconEnabled)}
            disabled={!bundle?.installed || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), undefined, undefined, undefined, next)}
          />

          <div className="kb-bento-tile">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
              <span className="kb-list-title">{bundle?.name || BUNDLE_ID}</span>
              <span className="kb-mono-tag">CC-BY-SA-4.0</span>
            </div>
            <div className="kb-muted">
              {!state?.cdnBaseUrl?.trim() ? t("swipeCdnUnavailable") : t("swipeEnglishDesc")}
            </div>
          </div>
        </FocusGrid>

        <FocusGrid className="kb-studio-grid-2" style={{ marginTop: 8, alignItems: "start" }}>
          <div className="kb-bento-tile">
            <TextInputField
              label={t("swipeDirect")}
              prefix="URL"
              mono
              value={direct}
              placeholder="https://.../swipe-en-lexicon-v1.tar.gz"
              onChange={setDirect}
            />
            <TextInputField
              label={t("swipeSha")}
              prefix="SHA"
              mono
              invalid={!shaOkay}
              hint={!shaOkay ? t("runtimeShaInvalid") : undefined}
              value={sha}
              placeholder="64-hex SHA-256"
              onChange={setSha}
            />
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <ActionButton
                variant="primary"
                disabled={!direct.trim() || !shaOkay}
                onClick={() => void runAction(() => installBundle(BUNDLE_ID, direct.trim(), sha.trim()))}
              >
                {t("swipeDirectInstall")}
              </ActionButton>
            </div>
          </div>

          <div className="kb-bento-tile">
            <TextInputField
              label={t("swipeOffline")}
              prefix="TAR"
              mono
              value={local}
              placeholder={t("swipePath")}
              onChange={setLocal}
              trailing={
                <ActionButton variant="ghost" onClick={() => void pickArchive()}>
                  {t("commonBrowse")}
                </ActionButton>
              }
            />
            <FocusGrid style={{ display: "flex", gap: 7, flexWrap: "wrap", justifyContent: "flex-end", marginTop: 4 }} focusable={Boolean(bundle?.installed || local.trim())}>
              {bundle?.installed && (
                <ActionButton variant="danger" onClick={remove}>
                  {t("swipeRemove")}
                </ActionButton>
              )}
              <ActionButton
                variant="primary"
                disabled={!local.trim()}
                onClick={() => void runAction(() => importLocalBundle(BUNDLE_ID, local.trim()))}
              >
                {t("swipeImport")}
              </ActionButton>
            </FocusGrid>
          </div>
        </FocusGrid>
      </Card>
    </>
  );
}
