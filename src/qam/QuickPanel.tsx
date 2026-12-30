import { getShuangpinSchemeSpec } from "../shuangpin";
import { Focusable } from "@decky/ui";
import { useEffect, useMemo, useState } from "react";
import { FaCog, FaDownload, FaSyncAlt } from "react-icons/fa";
import { buildLayoutPresetPatch } from "../appearance/themes";
import {
  bootstrapCoreEngine,
  lanInputStart,
  lanInputStatus,
  lanInputStop,
  setCursorConfig,
  setEnabled,
  setShuangpinConfig,
  setSwipeConfig,
  setVoiceConfig,
} from "../backend";
import { ActionButton, Card, ErrorBanner, ToggleRow } from "../components";
import { DownloadTaskControls } from "../DownloadTaskControls";
import { kbApp } from "../effect/live.ts";
import {
  FloatingOskIcon,
  RimeRuntimeChipIcon,
  ShuangpinKeymapIcon,
  QrCompanionIcon,
  SpaceCursorIcon,
  SwipeTrailIcon,
  VoiceWaveIcon,
} from "../FeatureIcons";
import { getLocale, t, useLocale } from "../i18n";
import { LocaleSwitcher } from "../LocaleSwitcher";
import { openManager } from "../navigation";
import {
  canEnableSwipeInput,
  isCoreEngineReady,
  isCoreLexiconActive,
  isShuangpinEffectivelyActive,
  resolveShuangpinScheme,
  isEnglishSwipeLexiconActive,
  isSwipeEffectivelyActive,
  isVoiceEffectivelyActive,
  isVoiceEngineReady,
  resolveVoiceMode,
} from "../oskState";
import { normalizePageId } from "../pages/ManagerPage";
import { encodeQrMatrix, qrToSvgPath } from "../qr/qrCode";
import { KeyboardBuddyStyles } from "../styles";
import type { LanInputSessionState } from "../types";
import { useManagerState } from "../useManagerState";
import { getView } from "../viewState";

function formatTtl(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function QuickPanel() {
  useLocale();
  const { state, error, loading, refresh, runAction } = useManagerState();
  const [lanSession, setLanSession] = useState<LanInputSessionState | null>(null);
  const [lanBusy, setLanBusy] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);

  useEffect(() => {
    let alive = true;
    lanInputStatus()
      .then((st) => {
        if (alive && st) setLanSession(st);
      })
      .catch(() => {});
    const unsub = kbApp.subscribeLanInputState((st) => {
      if (alive) setLanSession(st);
    });
    const tick = setInterval(() => {
      setLanSession((prev) => {
        if (!prev || !prev.active) return prev;
        if (prev.remainingSeconds <= 1) return { ...prev, active: false, remainingSeconds: 0 };
        return { ...prev, remainingSeconds: prev.remainingSeconds - 1 };
      });
    }, 1000);
    return () => {
      alive = false;
      unsub();
      clearInterval(tick);
    };
  }, []);

  const qrSvg = useMemo(() => {
    if (!lanSession?.active || !lanSession.url) return null;
    try {
      return qrToSvgPath(encodeQrMatrix(lanSession.url), 2);
    } catch {
      return null;
    }
  }, [lanSession?.active, lanSession?.url]);

  const active = state?.repositories.find((repo) => repo.id === state.activeRepoId);
  const coreReady = isCoreEngineReady(state);
  const enActive = isEnglishSwipeLexiconActive(state);
  const coreActive = isCoreLexiconActive(state);
  const swipeUnlockable = canEnableSwipeInput(state);

  const voiceMode = resolveVoiceMode(state);
  const voiceReady = isVoiceEngineReady(state);
  const taskRunning = state?.task?.status === "running";

  const isFloating = Boolean(state?.appearance?.floating);
  const isSpaceCursor = state?.cursor?.spaceCursorEnabled ?? true;
  const isVoiceOn = isVoiceEffectivelyActive(state);
  const isSwipeOn = isSwipeEffectivelyActive(state);
  const isLexiconOn = coreActive;
  const isQrActive = Boolean(lanSession?.active);
  const isQrConnected = Boolean(lanSession?.active && lanSession?.peerConnected);

  const shortSchemaName = active?.name ? active.name.replace(/\s*[（(].*?[)）]/g, "") : "";
  const isShuangpinOn = isShuangpinEffectivelyActive(state);
  const spShortLabel = t(getShuangpinSchemeSpec(resolveShuangpinScheme(state)).shortNameKey);
  const swipeModeTag =
    enActive && coreActive ? t("qamTagBilingual") : enActive ? "EN" : coreActive ? t("qamTagPinyin") : "";

  const toggleQrSession = async (next: boolean) => {
    if (lanBusy) return;
    setLanBusy(true);
    try {
      const res = next ? await lanInputStart(600, getLocale(), false) : await lanInputStop();
      if (res) setLanSession(res);
    } catch {
      /* handled by status fallback */
    } finally {
      setLanBusy(false);
    }
  };

  return (
    <Focusable className="kb-qam" flow-children="column">
      <KeyboardBuddyStyles />
      <div className="kb-header">
        <div className="kb-title">{t("qamTitle")}</div>
        <LocaleSwitcher />
      </div>

      {!state ? (
        <Card
          title={loading ? t("statusConnecting") : t("statusDisconnected")}
          right={
            !loading ? (
              <ActionButton variant="primary" onClick={() => void refresh()}>
                <FaSyncAlt aria-hidden="true" /> {t("statusReconnect")}
              </ActionButton>
            ) : undefined
          }
        >
          <div className="kb-list-desc">
            {loading ? t("commonLoading") : t("statusDisconnectedDesc")}
          </div>
        </Card>
      ) : (
        <Card>
          <ToggleRow
            icon={<QrCompanionIcon active={isQrActive} connected={isQrConnected} />}
            title={t("qamShortQr")}
            badge={
              isQrActive ? (
                <span className="kb-mono-tag">
                  {isQrConnected ? t("qamQrLive") : formatTtl(lanSession?.remainingSeconds ?? 0)}
                </span>
              ) : undefined
            }
            checked={isQrActive}
            disabled={lanBusy}
            onChange={(next) => void toggleQrSession(next)}
          />

          {isQrActive && qrSvg && lanSession && (
            <div className={`kb-qam-qr-box${isQrConnected ? " is-live" : ""}`}>
              <svg
                className="kb-qam-qr-svg"
                viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                role="img"
                aria-label={t("qamShortQr")}
              >
                <path d={qrSvg.d} fill="#0b1018" />
              </svg>
              <div className="kb-qam-qr-meta">
                <span className="kb-qam-qr-pill">
                  {isQrConnected ? t("qamQrLive") : t("qamQrScan")} · {formatTtl(lanSession.remainingSeconds)}
                </span>
                <div className="kb-qam-qr-pin-row">
                  {lanSession.pin && <span className="kb-qam-qr-pin">PIN {lanSession.pin}</span>}
                  <div className="kb-qam-qr-addr">
                    {lanSession.lanIp}:{lanSession.port}
                  </div>
                </div>
              </div>
            </div>
          )}

          {voiceReady ? (
            <ToggleRow
              icon={<VoiceWaveIcon active={isVoiceOn} />}
              title={t("qamShortVoice")}
              badge={
                isVoiceOn ? (
                  <span className="kb-mono-tag">{voiceMode === "local" ? t("qamTagLocal") : t("qamTagOnline")}</span>
                ) : undefined
              }
              checked={isVoiceOn}
              onChange={(next) => void runAction(() => setVoiceConfig({ enabled: next }))}
            />
          ) : (
            <div className="kb-qam-action-row">
              <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                <span className="kb-tile-icon is-off">
                  <VoiceWaveIcon active={false} />
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <span className="kb-list-title">{t("qamShortVoice")}</span>
                  <span className="kb-mono-tag">{t("qamTagUnset")}</span>
                </div>
              </div>
              <ActionButton onClick={() => openManager("voice", true)}>
                {t("qamConfigureBtn")}
              </ActionButton>
            </div>
          )}

          {coreReady ? (
            <ToggleRow
              icon={<RimeRuntimeChipIcon active={isLexiconOn} />}
              title={t("qamShortLexicon")}
              badge={isLexiconOn && shortSchemaName ? <span className="kb-mono-tag">{shortSchemaName}</span> : undefined}
              checked={isLexiconOn}
              disabled={taskRunning}
              onChange={(next) => void runAction(() => setEnabled(next))}
            />
          ) : (
            <div className="kb-qam-action-row">
              <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 9, flex: 1 }}>
                <span className="kb-tile-icon is-off">
                  <RimeRuntimeChipIcon active={false} />
                </span>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                  <span className="kb-list-title">{t("qamShortLexicon")}</span>
                  <span className="kb-mono-tag">17.5 MB</span>
                </div>
              </div>
              <Focusable flow-children="row" style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                <DownloadTaskControls
                  targetId="bootstrap"
                  task={state.task}
                  optimisticBusy={bootstrapping}
                  defaultResumable={true}
                  onResume={() => {
                    setBootstrapping(true);
                    void runAction(() => bootstrapCoreEngine("rime-ice")).finally(() => setBootstrapping(false));
                  }}
                  idleNode={
                    <ActionButton
                      variant="primary"
                      disabled={taskRunning}
                      onClick={() => {
                        setBootstrapping(true);
                        void runAction(() => bootstrapCoreEngine("rime-ice")).finally(() => setBootstrapping(false));
                      }}
                    >
                      <FaDownload aria-hidden="true" /> {t("qamLexiconSetupBtn")}
                    </ActionButton>
                  }
                />
              </Focusable>
            </div>
          )}

          <ToggleRow
            icon={<ShuangpinKeymapIcon active={isShuangpinOn} />}
            title={t("qamShortShuangpin")}
            badge={
              !isLexiconOn ? (
                <span className="kb-mono-tag">{t("qamTagNeedLexicon")}</span>
              ) : isShuangpinOn ? (
                <span className="kb-mono-tag">{spShortLabel}</span>
              ) : undefined
            }
            checked={isShuangpinOn}
            disabled={!isLexiconOn || taskRunning}
            onChange={(next) => {
              if (!isLexiconOn) return;
              void runAction(() => setShuangpinConfig({ enabled: next }));
            }}
          />

          <ToggleRow
            icon={<SwipeTrailIcon active={isSwipeOn} />}
            title={t("qamShortSwipe")}
            badge={
              !swipeUnlockable ? (
                <span className="kb-mono-tag">{t("qamTagNeedLexicon")}</span>
              ) : isSwipeOn && swipeModeTag ? (
                <span className="kb-mono-tag">{swipeModeTag}</span>
              ) : undefined
            }
            checked={isSwipeOn}
            disabled={!swipeUnlockable || taskRunning}
            onChange={(next) => {
              if (!swipeUnlockable) return;
              void runAction(() =>
                setSwipeConfig(
                  next,
                  state.swipe?.touchEnabled ?? true,
                  state.swipe?.padsEnabled ?? false,
                  state.swipe?.trailEnabled ?? true,
                  enActive,
                ),
              );
            }}
          />

          <ToggleRow
            icon={<FloatingOskIcon active={isFloating} />}
            title={t("qamShortFloat")}
            badge={isFloating ? <span className="kb-mono-tag">{state.appearance?.widthPct ?? 54}%</span> : undefined}
            checked={isFloating}
            onChange={(next) => {
              const patch =
                next && (!state.appearance?.layoutPreset || state.appearance.layoutPreset === "native-docked")
                  ? buildLayoutPresetPatch("phone-compact")
                  : next
                    ? { enabled: true, floating: true, passiveTouchFocus: true }
                    : buildLayoutPresetPatch("native-docked");
              kbApp.patchAppearanceLive(patch, true);
            }}
          />

          <ToggleRow
            icon={<SpaceCursorIcon active={isSpaceCursor} />}
            title={t("qamShortCursor")}
            checked={isSpaceCursor}
            onChange={(next) => void runAction(() => setCursorConfig({ spaceCursorEnabled: next }))}
          />

          {(taskRunning || state.task.status === "paused" || bootstrapping) && (
            <div style={{ marginTop: 8 }}>
              <div className="kb-progress">
                <span style={{ width: `${(taskRunning || state.task.status === "paused") ? Math.max(4, Math.min(100, state.task.progress || 8)) : 6}%` }} />
              </div>
              <div className="kb-muted kb-u-mt-5" style={{ color: state.task.status === "paused" ? "#f6c177" : undefined }}>
                {((taskRunning || state.task.status === "paused") && state.task.message) ? state.task.message : t("assetDownloading")} ({(taskRunning || state.task.status === "paused") ? Math.max(4, Math.min(100, state.task.progress || 8)) : 6}%)
              </div>
            </div>
          )}
        </Card>
      )}

      <ErrorBanner error={error || (state?.task?.status === "error" ? state.task.message : "")} />

      <div style={{ padding: "2px 12px 2px" }}>
        <ActionButton
          className="kb-qam-cta-btn"
          onClick={() => openManager(normalizePageId((getView().page || "repos") as string), true)}
          ariaLabel={t("qamSettingsBtn")}
          description={t("navOpenFull")}
        >
          <FaCog aria-hidden="true" /> {t("qamSettingsBtn")}
        </ActionButton>
      </div>
    </Focusable>
  );
}
