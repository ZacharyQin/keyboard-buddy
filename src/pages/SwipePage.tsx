import { useState } from "react";
import { FaDownload, FaMagic, FaTrashAlt } from "react-icons/fa";
import { DualPadIcon, EnglishLexiconIcon, NeuralEncoderIcon, SwipeTrailIcon, TouchGlideIcon } from "../FeatureIcons";
import { installBundle, removeBundle, setBundleEnabled, setSwipeConfig } from "../backend";
import { ActionButton, Card, confirmDestructive, FocusGrid, StatusPill, ToggleRow } from "../components";
import { t } from "../i18n";
import { formatBytes } from "../oskState";
import type { PluginState } from "../types";

const EN_BUNDLE_ID = "swipe-en-lexicon";
const CTC_BUNDLE_ID = "swipe-ctc-encoder";

export function SwipePage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<PluginState | void>) => Promise<void>;
}) {
  const [pendingBundle, setPendingBundle] = useState<string>("");
  const swipe = state?.swipe;
  const enBundle = state?.bundles?.find((item) => item.id === EN_BUNDLE_ID);
  const ctcBundle = state?.bundles?.find((item) => item.id === CTC_BUNDLE_ID);
  const taskRunning = state?.task?.status === "running";

  const enInstalled = Boolean(enBundle?.installed ?? swipe?.enLexiconInstalled);
  const enEnabled = Boolean(enInstalled && (enBundle?.enabled ?? swipe?.enLexiconEnabled ?? false));

  const ctcInstalled = Boolean(ctcBundle?.installed ?? swipe?.ctcEncoderInstalled);
  const ctcEnabled = Boolean(ctcInstalled && (ctcBundle?.enabled ?? swipe?.ctcEncoderEnabled ?? false));

  const rimeActive = Boolean(state?.enabled && state?.runtime.installed && state?.activeRepoId && state?.deployed);

  const runBundle = (targetId: string, fn: () => Promise<PluginState | void>) => {
    setPendingBundle(targetId);
    void runAction(fn).finally(() => setPendingBundle(""));
  };

  const update = (
    enabled: boolean,
    touch = swipe?.touchEnabled ?? true,
    pads = swipe?.padsEnabled ?? false,
    trail = swipe?.trailEnabled ?? true,
    en = swipe?.enLexiconEnabled ?? enEnabled,
  ) => void runAction(() => setSwipeConfig(enabled, touch, pads, trail, en));

  const removeEn = () =>
    confirmDestructive({
      title: t("swipeRemoveTitle"),
      description: t("swipeRemoveDesc"),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () => runBundle(EN_BUNDLE_ID, () => removeBundle(EN_BUNDLE_ID)),
    });

  const removeCtc = () =>
    confirmDestructive({
      title: t("swipeCtcRemoveTitle"),
      description: t("swipeCtcRemoveDesc"),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () => runBundle(CTC_BUNDLE_ID, () => removeBundle(CTC_BUNDLE_ID)),
    });

  const enSizeLabel = formatBytes(enBundle?.expectedSize || 78401);
  const ctcSizeLabel = formatBytes(ctcBundle?.expectedSize || 1735153);

  const renderProgress = () => {
    if (!taskRunning) return null;
    const pct = Math.max(4, Math.min(100, state?.task.progress || 10));
    return (
      <div style={{ marginTop: 8 }}>
        <div className="kb-progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="kb-muted" style={{ marginTop: 4, display: "flex", justifyContent: "space-between", gap: 8 }}>
          <span>{state?.task.message || t("assetDownloading")}</span>
          <span>{pct}%</span>
        </div>
      </div>
    );
  };

  const isEnBusy = taskRunning && (pendingBundle === EN_BUNDLE_ID || Boolean(state?.task.message.includes("英文")));
  const isCtcBusy = taskRunning && (pendingBundle === CTC_BUNDLE_ID || Boolean(state?.task.message.includes("编码器")));

  return (
    <>
      <Card
        title={t("swipeMaster")}
        right={
          <div className="kb-u-row kb-u-wrap kb-u-gap-6">
            <StatusPill ok={enEnabled}>
              {enEnabled ? t("swipeEnglishReadyPill") : t("swipeEnglishOffPill")}
            </StatusPill>
            <StatusPill ok={rimeActive}>
              {rimeActive ? t("swipePinyinLinked") : t("swipePinyinUnlinked")}
            </StatusPill>
          </div>
        }
      >
        <FocusGrid className="kb-studio-grid-2" focusable={Boolean(state)}>
          <ToggleRow
            icon={<SwipeTrailIcon active={Boolean(swipe?.enabled)} />}
            title={t("swipeMaster")}
            description={t("swipeMasterDesc")}
            checked={Boolean(swipe?.enabled)}
            disabled={!state}
            onChange={(next) => update(next)}
          />
          <ToggleRow
            icon={<TouchGlideIcon active={Boolean(swipe?.enabled && swipe?.touchEnabled)} />}
            title={t("swipeTouch")}
            description={t("swipeTouchDesc")}
            checked={Boolean(swipe?.touchEnabled)}
            disabled={!state || !swipe?.enabled}
            onChange={(next) => update(Boolean(swipe?.enabled), next)}
          />
          <ToggleRow
            icon={<DualPadIcon active={Boolean(swipe?.enabled && swipe?.padsEnabled)} />}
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
        title={t("swipeCtcTitle")}
        right={
          <StatusPill ok={ctcEnabled}>
            {ctcEnabled ? t("swipeCtcActiveBadge") : t("swipeCtcFallbackBadge")}
          </StatusPill>
        }
      >
        {!ctcInstalled ? (
          <div className="kb-bento-tile">
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className="kb-list-title">{t("swipeCtcName")}</span>
                  <span className="kb-mono-tag">{ctcBundle?.license || "BSD-3-Clause AND MIT"}</span>
                </div>
                <div className="kb-list-desc" style={{ marginTop: 3 }}>
                  {t("swipeCtcDesc")}
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={!state || taskRunning}
                onClick={() => runBundle(CTC_BUNDLE_ID, () => installBundle(CTC_BUNDLE_ID))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {isCtcBusy ? t("assetDownloading") : t("assetDownloadBtn", { size: ctcSizeLabel })}
              </ActionButton>
            </FocusGrid>
            {isCtcBusy && renderProgress()}
          </div>
        ) : (
          <div className={`kb-bento-tile${ctcEnabled ? " highlight" : ""}`}>
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <ToggleRow
                  icon={<NeuralEncoderIcon active={ctcEnabled} />}
                  title={t("swipeCtcEnabled")}
                  description={t("swipeCtcDesc")}
                  checked={ctcEnabled}
                  disabled={!state || taskRunning}
                  onChange={(next) => runBundle(CTC_BUNDLE_ID, () => setBundleEnabled(CTC_BUNDLE_ID, next))}
                />
              </div>
              <ActionButton variant="danger" disabled={taskRunning} onClick={removeCtc}>
                <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
              </ActionButton>
            </FocusGrid>
          </div>
        )}
      </Card>

      <Card
        title={t("swipeEnglishTitle")}
        right={
          <StatusPill ok={enEnabled}>
            {enInstalled ? (enEnabled ? t("commonEnabled") : t("commonDisabled")) : t("swipeBundleMissing")}
          </StatusPill>
        }
      >
        {!enInstalled ? (
          <div className="kb-bento-tile">
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div className="kb-u-minw0" style={{ flex: 1 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <span className="kb-list-title">{enBundle?.name || t("swipeEnglishTitle")}</span>
                  <span className="kb-mono-tag">CC-BY-SA-4.0</span>
                </div>
                <div className="kb-list-desc" style={{ marginTop: 3 }}>
                  {t("swipeStandaloneDesc")}
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={!state || taskRunning}
                onClick={() => runBundle(EN_BUNDLE_ID, () => installBundle(EN_BUNDLE_ID))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {isEnBusy ? t("assetDownloading") : t("assetDownloadBtn", { size: enSizeLabel })}
              </ActionButton>
            </FocusGrid>
            {isEnBusy && renderProgress()}
          </div>
        ) : (
          <div className={`kb-bento-tile${enEnabled ? " highlight" : ""}`}>
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <ToggleRow
                  icon={<EnglishLexiconIcon active={enEnabled} />}
                  title={t("swipeEnglishEnabled")}
                  description={t("swipeStandaloneDesc")}
                  checked={enEnabled}
                  disabled={!state || taskRunning}
                  onChange={(next) =>
                    runBundle(EN_BUNDLE_ID, async () => {
                      await setBundleEnabled(EN_BUNDLE_ID, next);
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
              <ActionButton variant="danger" disabled={taskRunning} onClick={removeEn}>
                <FaTrashAlt aria-hidden="true" /> {t("assetDeleteBtn")}
              </ActionButton>
            </FocusGrid>
          </div>
        )}
      </Card>
    </>
  );
}
