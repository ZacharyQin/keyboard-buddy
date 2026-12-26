import { FaBolt, FaDownload, FaGamepad, FaHandPointer, FaMagic, FaTrashAlt } from "react-icons/fa";
import { installBundle, removeBundle, setBundleEnabled, setSwipeConfig } from "../backend";
import { ActionButton, Card, confirmDestructive, FocusGrid, StatusPill, ToggleRow } from "../components";
import { t } from "../i18n";
import { formatBytes } from "../oskState";
import type { PluginState } from "../types";

const BUNDLE_ID = "swipe-en-lexicon";

export function SwipePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const swipe = state?.swipe;
  const bundle = state?.bundles?.find((item) => item.id === BUNDLE_ID);
  const taskRunning = state?.task?.status === "running";
  const enInstalled = Boolean(bundle?.installed ?? swipe?.enLexiconInstalled);
  const enEnabled = Boolean(bundle?.enabled && (swipe?.enLexiconEnabled ?? true));

  const update = (
    enabled: boolean,
    touch = swipe?.touchEnabled ?? true,
    pads = swipe?.padsEnabled ?? false,
    trail = swipe?.trailEnabled ?? true,
    en = swipe?.enLexiconEnabled ?? true,
  ) => void runAction(() => setSwipeConfig(enabled, touch, pads, trail, en));

  const remove = () =>
    confirmDestructive({
      title: t("swipeRemoveTitle"),
      description: t("swipeRemoveDesc"),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () => void runAction(() => removeBundle(BUNDLE_ID)),
    });

  const sizeLabel = formatBytes(bundle?.expectedSize || 93857);

  return (
    <>
      <Card
        title={t("swipeMaster")}
        right={
          <div className="kb-u-row kb-u-wrap kb-u-gap-6">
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
        title={t("swipeEnglishTitle")}
        right={
          <StatusPill ok={enInstalled}>
            {enInstalled ? (enEnabled ? t("commonEnabled") : t("commonDisabled")) : t("swipeBundleMissing")}
          </StatusPill>
        }
      >
        {!enInstalled ? (
          <div className="kb-bento-tile">
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className="kb-list-title">{bundle?.name || t("swipeEnglishTitle")}</span>
                  <span className="kb-mono-tag">CC-BY-SA-4.0</span>
                </div>
                <div className="kb-list-desc" style={{ marginTop: 3 }}>
                  {t("swipeEnglishDesc")}
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={!state || taskRunning}
                onClick={() => void runAction(() => installBundle(BUNDLE_ID))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {taskRunning ? t("assetDownloading") : t("assetDownloadBtn", { size: sizeLabel })}
              </ActionButton>
            </FocusGrid>
            {taskRunning && (
              <div style={{ marginTop: 8 }}>
                <div className="kb-progress">
                  <span style={{ width: `${Math.max(4, Math.min(100, state?.task.progress || 10))}%` }} />
                </div>
                <div className="kb-muted" style={{ marginTop: 4, display: "flex", justifyContent: "space-between" }}>
                  <span>{state?.task.message || t("assetDownloading")}</span>
                  <span>{Math.max(4, Math.min(100, state?.task.progress || 10))}%</span>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className={`kb-bento-tile${enEnabled ? " highlight" : ""}`}>
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <ToggleRow
                  title={t("swipeEnglishEnabled")}
                  description={t("swipeEnglishDesc")}
                  checked={enEnabled}
                  disabled={!state || taskRunning}
                  onChange={(next) =>
                    void runAction(async () => {
                      await setBundleEnabled(BUNDLE_ID, next);
                      return setSwipeConfig(
                        Boolean(swipe?.enabled ?? true),
                        swipe?.touchEnabled ?? true,
                        swipe?.padsEnabled ?? false,
                        swipe?.trailEnabled ?? true,
                        next,
                      );
                    })
                  }
                />
              </div>
              <ActionButton variant="danger" disabled={taskRunning} onClick={remove}>
                <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
              </ActionButton>
            </FocusGrid>
          </div>
        )}
      </Card>
    </>
  );
}
