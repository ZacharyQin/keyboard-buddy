import { useState } from "react";
import { FaDownload, FaTrashAlt } from "react-icons/fa";
import { DualPadIcon, EnglishLexiconIcon, NeuralEncoderIcon, SwipeTrailIcon, TouchGlideIcon, TrailGlowIcon } from "../FeatureIcons";
import { installBundle, removeBundle, setBundleEnabled, setSwipeConfig } from "../backend";
import { ActionButton, Card, confirmDestructive, FocusGrid, LockedSection, StatusPill, ToggleRow } from "../components";
import { t } from "../i18n";
import {
  canConfigureSwipeCtc,
  computeAssetUninstallPlan,
  canEnableSwipeInput,
  formatCompactSize,
  isCoreLexiconActive,
  isEnglishSwipeLexiconActive,
  isSwipeCtcEffectivelyActive,
  isSwipeEffectivelyActive,
} from "../oskState";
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
  const enEnabled = isEnglishSwipeLexiconActive(state);

  const ctcInstalled = Boolean(ctcBundle?.installed ?? swipe?.ctcEncoderInstalled);
  const ctcUnlockable = canConfigureSwipeCtc(state);
  const ctcEnabled = isSwipeCtcEffectivelyActive(state);

  const rimeActive = isCoreLexiconActive(state);
  const swipeUnlockable = canEnableSwipeInput(state);
  const effectiveSwipeOn = isSwipeEffectivelyActive(state);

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
      cascadeItems: computeAssetUninstallPlan(state, EN_BUNDLE_ID).cascadeKeys.map((k) => t(k)),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () => runBundle(EN_BUNDLE_ID, () => removeBundle(EN_BUNDLE_ID)),
    });

  const removeCtc = () =>
    confirmDestructive({
      title: t("swipeCtcRemoveTitle"),
      description: t("swipeCtcRemoveDesc"),
      cascadeItems: computeAssetUninstallPlan(state, CTC_BUNDLE_ID).cascadeKeys.map((k) => t(k)),
      okText: t("commonDelete"),
      cancelText: t("commonCancel"),
      onConfirm: () => runBundle(CTC_BUNDLE_ID, () => removeBundle(CTC_BUNDLE_ID)),
    });

  const enSizeLabel = formatCompactSize(
    (enInstalled && enBundle?.diskBytes && enBundle.diskBytes > 0 ? enBundle.diskBytes : enBundle?.expectedSize) || 78401,
  );
  const ctcSizeLabel = formatCompactSize(
    (ctcInstalled && ctcBundle?.diskBytes && ctcBundle.diskBytes > 0 ? ctcBundle.diskBytes : ctcBundle?.expectedSize) || 1735153,
  );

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
            {enEnabled && (
              <StatusPill ok>{t("swipeEnglishReadyPill")}</StatusPill>
            )}
            <StatusPill ok={rimeActive}>
              {rimeActive ? t("swipePinyinLinked") : t("swipePinyinUnlinked")}
            </StatusPill>
          </div>
        }
      >
        <FocusGrid focusable={Boolean(state)}>
          <ToggleRow
            icon={<SwipeTrailIcon active={effectiveSwipeOn} />}
            title={t("swipeMaster")}
            badge={!swipeUnlockable ? <span className="kb-mono-tag">{t("qamTagNeedLexicon")}</span> : undefined}
            description={swipeUnlockable ? t("swipeMasterDesc") : t("swipeMasterLockedDesc")}
            checked={effectiveSwipeOn}
            disabled={!state || !swipeUnlockable || taskRunning}
            onChange={(next) => {
              if (!swipeUnlockable) return;
              update(next);
            }}
          />
        </FocusGrid>

        <LockedSection locked={!effectiveSwipeOn} style={{ marginTop: 8 }}>
          <FocusGrid className="kb-studio-grid-3" focusable={Boolean(state && effectiveSwipeOn)}>
            <ToggleRow
              icon={<TouchGlideIcon active={Boolean(effectiveSwipeOn && (swipe?.touchEnabled ?? true))} />}
              title={t("swipeTouch")}
              description={t("swipeTouchDesc")}
              checked={Boolean(effectiveSwipeOn && (swipe?.touchEnabled ?? true))}
              disabled={!state || taskRunning}
              onChange={(next) => update(effectiveSwipeOn, next)}
            />
            <ToggleRow
              icon={<DualPadIcon active={Boolean(effectiveSwipeOn && swipe?.padsEnabled)} />}
              title={t("swipePads")}
              description={t("swipePadsDesc")}
              checked={Boolean(effectiveSwipeOn && swipe?.padsEnabled)}
              disabled={!state || taskRunning}
              onChange={(next) => update(effectiveSwipeOn, undefined, next)}
            />
            <ToggleRow
              icon={<TrailGlowIcon active={Boolean(effectiveSwipeOn && (swipe?.trailEnabled ?? true))} />}
              title={t("swipeTrail")}
              description={t("swipeTrailDesc")}
              checked={Boolean(effectiveSwipeOn && (swipe?.trailEnabled ?? true))}
              disabled={!state || taskRunning}
              onChange={(next) => update(effectiveSwipeOn, undefined, undefined, next)}
            />
          </FocusGrid>
        </LockedSection>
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
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div className="kb-u-minw0" style={{ flex: 1, display: "flex", alignItems: "center", gap: 10 }}>
                <span className={`kb-tile-icon ${isEnBusy ? "is-on" : "is-off"}`}>
                  <EnglishLexiconIcon active={isEnBusy} />
                </span>
                <div className="kb-u-minw0" style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="kb-list-title">{t("swipeEnglishTitle")}</span>
                    {enSizeLabel && <span className="kb-mono-tag">{enSizeLabel}</span>}
                    <span className="kb-mono-tag">{enBundle?.license || "CC-BY-SA-4.0"}</span>
                  </div>
                  <div className="kb-list-desc" style={{ marginTop: 3 }}>
                    {t("swipeStandaloneDesc")}
                  </div>
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={!state || taskRunning}
                onClick={() => runBundle(EN_BUNDLE_ID, () => installBundle(EN_BUNDLE_ID))}
              >
                <FaDownload aria-hidden="true" /> {isEnBusy ? t("assetDownloading") : t("assetDownloadPlainBtn")}
              </ActionButton>
            </FocusGrid>
            {isEnBusy && renderProgress()}
          </div>
        ) : (
          <div className={`kb-bento-tile${enEnabled ? " highlight" : ""}`}>
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <ToggleRow
                  bare
                  icon={<EnglishLexiconIcon active={enEnabled} />}
                  title={t("swipeEnglishEnabled")}
                  badge={
                    <>
                      {enSizeLabel && <span className="kb-mono-tag">{enSizeLabel}</span>}
                      <span className="kb-mono-tag">{enBundle?.license || "CC-BY-SA-4.0"}</span>
                    </>
                  }
                  description={t("swipeStandaloneDesc")}
                  checked={enEnabled}
                  disabled={!state || taskRunning}
                  onChange={(next) =>
                    runBundle(EN_BUNDLE_ID, async () => {
                      await setBundleEnabled(EN_BUNDLE_ID, next);
                      const nextSwipeEnabled = next
                        ? Boolean(swipe?.enabled ?? true)
                        : rimeActive && Boolean(swipe?.enabled);
                      return setSwipeConfig(
                        nextSwipeEnabled,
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

      <Card
        title={t("swipeCtcTitle")}
        locked={!ctcUnlockable}
        lockedReason={t("lockNeedPinyinAndSwipe")}
        right={
          <StatusPill ok={ctcEnabled}>
            {ctcEnabled ? t("swipeCtcActiveBadge") : t("swipeCtcFallbackBadge")}
          </StatusPill>
        }
      >
        {!ctcInstalled ? (
          <div className="kb-bento-tile">
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div className="kb-u-minw0" style={{ flex: 1, display: "flex", alignItems: "center", gap: 10 }}>
                <span className={`kb-tile-icon ${isCtcBusy ? "is-on" : "is-off"}`}>
                  <NeuralEncoderIcon active={isCtcBusy} />
                </span>
                <div className="kb-u-minw0" style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <span className="kb-list-title">{t("swipeCtcName")}</span>
                    {ctcSizeLabel && <span className="kb-mono-tag">{ctcSizeLabel}</span>}
                    <span className="kb-mono-tag">{ctcBundle?.license || "BSD-3-Clause AND MIT"}</span>
                  </div>
                  <div className="kb-list-desc" style={{ marginTop: 3 }}>
                    {t("swipeCtcDesc")}
                  </div>
                </div>
              </div>
              <ActionButton
                variant="primary"
                disabled={!state || taskRunning}
                onClick={() => runBundle(CTC_BUNDLE_ID, () => installBundle(CTC_BUNDLE_ID))}
              >
                <FaDownload aria-hidden="true" /> {isCtcBusy ? t("assetDownloading") : t("assetDownloadPlainBtn")}
              </ActionButton>
            </FocusGrid>
            {isCtcBusy && renderProgress()}
          </div>
        ) : (
          <div className={`kb-bento-tile${ctcEnabled ? " highlight" : ""}`}>
            <FocusGrid style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <ToggleRow
                  bare
                  icon={<NeuralEncoderIcon active={ctcEnabled} />}
                  title={t("swipeCtcEnabled")}
                  badge={
                    <>
                      {ctcSizeLabel && <span className="kb-mono-tag">{ctcSizeLabel}</span>}
                      <span className="kb-mono-tag">{ctcBundle?.license || "BSD-3-Clause AND MIT"}</span>
                    </>
                  }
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
    </>
  );
}
