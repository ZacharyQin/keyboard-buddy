import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FaExternalLinkAlt, FaTrashAlt } from "react-icons/fa";
import {
  checkForUpdates,
  clearStorageCategory,
  exportDiagnostics,
  getDiagnosticShareStatus,
  getStorageUsage,
  getUpdateStatus,
  installUpdate,
  prepareNativeInstall,
  removeBundle,
  removeRimeCoreAssets,
  restartPluginLoader,
  startDiagnosticShare,
  stopDiagnosticShare,
} from "../backend";
import { ActionButton, Card, confirmDestructive, ErrorBanner, FocusGrid, StatusPill } from "../components";
import {
  collectFrontendDiagnosticProbe,
  executeHonestOtaInstallFlow,
  getDeckyBackendInstaller,
  getRecentFrontendErrors,
  recordFrontendError,
  resolveActiveShareUrl,
} from "../diagnosticsProbe";
import {
  EnglishLexiconIcon,
  NeuralEncoderIcon,
  OfflineVoiceEngineIcon,
  RimeRuntimeChipIcon,
} from "../FeatureIcons";
import { getLocale, t, useLocale } from "../i18n";
import type { MessageKey } from "../locales/en";
import { canNavigateExternalWeb, openExternalWeb } from "../navigation";
import {
  computeAssetUninstallPlan,
  isCoreLexiconActive,
  isEnglishSwipeLexiconActive,
  isSwipeCtcEffectivelyActive,
  isVoiceEffectivelyActive,
  type UninstallableAssetId,
} from "../oskState";
import { encodeQrMatrix, qrToSvgPath } from "../qr/qrCode";
import type {
  DiagnosticExportPayload,
  DiagnosticShareState,
  PluginState,
  StorageCategoryId,
  StorageUsagePayload,
  UpdateStatusPayload,
} from "../types";

export { recordFrontendError };

const DEFAULT_RELEASE_URL = "https://github.com/ZacharyQin/keyboard-buddy/releases/latest";
const DEFAULT_ISSUE_URL = "https://github.com/ZacharyQin/keyboard-buddy/issues";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

const CATEGORY_COLORS: Record<StorageCategoryId, string> = {
  offlineVoice: "#38bdf8",
  rimeData: "#34d399",
  swipeAssets: "#a78bfa",
  runtime: "#60a5fa",
  ibus: "#2dd4bf",
  wallpapers: "#f472b6",
  downloadCache: "#fbbf24",
  devTraces: "#fb7185",
};

const CATEGORY_LABEL_KEYS: Record<StorageCategoryId, MessageKey> = {
  offlineVoice: "storageCatOfflineVoice",
  rimeData: "storageCatRimeData",
  swipeAssets: "storageCatSwipeAssets",
  runtime: "storageCatRuntime",
  ibus: "storageCatIbus",
  wallpapers: "storageCatWallpapers",
  downloadCache: "storageCatDownloadCache",
  devTraces: "storageCatDevTraces",
};

export function UpdatePanel() {
  const locale = useLocale();
  const [status, setStatus] = useState<UpdateStatusPayload | null>(null);
  const [busy, setBusy] = useState<"check" | "install" | "restart" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nativeVersion, setNativeVersion] = useState<string | null>(null);
  const [manualZip, setManualZip] = useState<{
    version: string;
    localZipDisplayPath: string;
    releaseUrl: string;
    saveFailed?: boolean;
  } | null>(null);
  const [showPlainReleaseUrl, setShowPlainReleaseUrl] = useState(false);

  useEffect(() => {
    void getUpdateStatus()
      .then((res) => setStatus(res))
      .catch((err) => recordFrontendError("updater.status", err));
  }, []);

  const handleCheck = async () => {
    if (busy) return;
    setBusy("check");
    setError(null);
    try {
      const res = await checkForUpdates(true);
      setStatus(res);
      if (!res.ok && res.error) setError(res.error);
    } catch (err) {
      recordFrontendError("updater.check", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleInstall = async () => {
    if (busy) return;
    setBusy("install");
    setError(null);
    setNativeVersion(null);
    setManualZip(null);
    try {
      const outcome = await executeHonestOtaInstallFlow({
        canDirectInstall: status?.canDirectInstall === true,
        fallbackReleaseUrl: status?.releaseUrl || DEFAULT_RELEASE_URL,
        installer: getDeckyBackendInstaller(),
        prepareNative: (startHandoff = true) => prepareNativeInstall(startHandoff),
        installDirect: () => installUpdate(),
        refreshStatus: () => getUpdateStatus(),
        onError: (src, err) => recordFrontendError(src, err),
      });
      if (outcome.kind === "native_handed_off") {
        setNativeVersion(outcome.version);
        if (outcome.status) setStatus(outcome.status);
      } else if (outcome.kind === "direct_installed") {
        setStatus(outcome.status);
      } else if (outcome.kind === "manual_zip_staged") {
        setManualZip({
          version: outcome.version,
          localZipDisplayPath: outcome.localZipDisplayPath,
          releaseUrl: outcome.releaseUrl || status?.releaseUrl || DEFAULT_RELEASE_URL,
          saveFailed: false,
        });
      } else if (outcome.kind === "host_rejected") {
        // H-05: Host or user explicitly declined/rejected native installation — show rejection error
        // without calling `installUpdate()` and without faking a successful installation.
        setError(outcome.error);
      } else if (outcome.kind === "manual_zip_save_failed") {
        setError(outcome.error);
        setManualZip({
          version: outcome.version || status?.latest?.version || "",
          localZipDisplayPath: "",
          releaseUrl: outcome.releaseUrl || status?.releaseUrl || DEFAULT_RELEASE_URL,
          saveFailed: true,
        });
      } else {
        setError(outcome.error);
      }
    } catch (err) {
      recordFrontendError("updater.install", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleRestart = async () => {
    if (busy) return;
    setBusy("restart");
    setError(null);
    try {
      const res = await restartPluginLoader();
      if (!res.ok && res.error) setError(res.error);
    } catch (err) {
      recordFrontendError("updater.restart", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const curVer = status?.currentVersion || "0.1.0";
  const latest = status?.latest || null;
  const notes = latest
    ? locale === "zh-cn"
      ? latest.notes["zh-cn"] || latest.notes.en
      : latest.notes.en || latest.notes["zh-cn"]
    : "";
  const hasNativeInstaller = getDeckyBackendInstaller() !== null;
  const requiresManualZipGuide = !hasNativeInstaller && status?.canDirectInstall === false;
  const releaseUrl = manualZip?.releaseUrl || status?.releaseUrl || DEFAULT_RELEASE_URL;

  const handleOpenRelease = () => {
    if (!openExternalWeb(releaseUrl)) {
      setShowPlainReleaseUrl((prev) => !prev);
    }
  };

  return (
    <Card
      title={t("updaterCardTitle")}
      right={
        <StatusPill ok={!status?.updateAvailable}>
          {status?.updateAvailable && latest
            ? t("updaterAvailableFmt", { version: latest.version })
            : t("updaterCurrentFmt", { version: curVer })}
        </StatusPill>
      }
    >
      <div className="kb-list-desc" style={{ marginBottom: 8 }}>
        {status?.lastSource
          ? t("updaterSourceFmt", { source: status.lastSource })
          : t("updaterNeverChecked")}
      </div>
      {status?.latestStale && (
        <div className="kb-muted" style={{ marginBottom: 8 }}>
          {t("updaterLatestStaleHint")}
        </div>
      )}
      {nativeVersion && (
        <div className="kb-muted" style={{ marginBottom: 8 }}>
          {t("updaterNativePromptFmt", { version: nativeVersion })}
        </div>
      )}
      {manualZip && (
        <div className="kb-bento-tile" style={{ marginBottom: 8 }}>
          {!manualZip.saveFailed && manualZip.localZipDisplayPath ? (
            <>
              <div className="kb-list-title" style={{ fontFamily: "var(--kb-mono)", wordBreak: "break-all" }}>
                {t("updaterManualZipReadyFmt", {
                  version: manualZip.version,
                  path: manualZip.localZipDisplayPath,
                })}
              </div>
              <div className="kb-list-desc">{t("updaterManualZipHint")}</div>
            </>
          ) : (
            <div className="kb-list-desc">
              {t("updaterManualZipSaveFailedHint", { version: manualZip.version || curVer })}
            </div>
          )}
          {(manualZip.saveFailed || !canNavigateExternalWeb() || showPlainReleaseUrl) && (
            <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", wordBreak: "break-all" }}>
              {releaseUrl}
            </div>
          )}
        </div>
      )}
      {status?.restartRequired && status.installedVersion && (
        <div className="kb-muted" style={{ marginBottom: 8 }}>
          {t("updaterRestartNeeded", { version: status.installedVersion })}
        </div>
      )}
      {status?.updateAvailable && notes && (
        <div className="kb-code-reader" style={{ maxHeight: 110, marginBottom: 8 }}>
          {notes}
        </div>
      )}
      {error && <ErrorBanner error={error} />}
      <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <ActionButton onClick={() => void handleCheck()} disabled={busy !== null}>
          {busy === "check" ? t("updaterCheckingBtn") : t("updaterCheckBtn")}
        </ActionButton>
        {manualZip && canNavigateExternalWeb() && (
          <ActionButton onClick={handleOpenRelease} disabled={busy !== null}>
            <FaExternalLinkAlt aria-hidden="true" /> {t("updaterOpenReleaseBtn")}
          </ActionButton>
        )}
        {status?.updateAvailable && latest && (
          <ActionButton variant="primary" onClick={() => void handleInstall()} disabled={busy !== null}>
            {busy === "install"
              ? t("updaterInstallingBtn")
              : requiresManualZipGuide
                ? t("updaterManualZipBtn", { version: latest.version })
                : t("updaterInstallBtn", { version: latest.version })}
          </ActionButton>
        )}
        {status?.restartRequired && (
          <ActionButton variant="primary" onClick={() => void handleRestart()} disabled={busy !== null}>
            {t("updaterRestartBtn")}
          </ActionButton>
        )}
      </FocusGrid>
    </Card>
  );
}

export function StorageUsagePanel({
  state,
  runAction,
}: {
  state?: PluginState | null;
  runAction?: (action: () => Promise<PluginState | void>) => Promise<void>;
} = {}) {
  const [usage, setUsage] = useState<StorageUsagePayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [uninstallingId, setUninstallingId] = useState<UninstallableAssetId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    try {
      const res = await getStorageUsage();
      if (res.ok) setUsage(res);
    } catch (err) {
      recordFrontendError("storage.usage", err);
    }
  };

  useEffect(() => {
    void refresh();
  }, [
    state?.enabled,
    state?.deployed,
    state?.activeRepoId,
    state?.runtime?.installed,
    state?.voice?.offlineInstalled,
    state?.swipe?.enLexiconInstalled,
    state?.swipe?.ctcEncoderInstalled,
    state?.appearance?.wallpapers?.length,
  ]);

  const handleClear = async (category: string) => {
    if (busy || uninstallingId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await clearStorageCategory(category);
      if (res.ok) {
        setUsage(res);
        setMessage(t("storageFreedFmt", { size: formatBytes(res.freedBytes || 0) }));
      } else if (res.error) {
        setError(res.error);
      }
    } catch (err) {
      recordFrontendError("storage.clear", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const executeUninstall = async (assetId: UninstallableAssetId) => {
    if (busy || uninstallingId) return;
    setUninstallingId(assetId);
    setError(null);
    setMessage(null);
    try {
      const action =
        assetId === "rime-core"
          ? () => removeRimeCoreAssets()
          : () => removeBundle(assetId);
      if (runAction) {
        await runAction(action);
      } else {
        await action();
      }
      await refresh();
    } catch (err) {
      recordFrontendError(`storage.uninstall.${assetId}`, err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUninstallingId(null);
    }
  };

  const total = usage?.totalBytes || 0;
  const reclaimable = usage?.reclaimableBytes || 0;
  const availableBytes = typeof usage?.availableBytes === "number" ? usage.availableBytes : null;
  const dlBytes = usage?.categories.find((c) => c.id === "downloadCache")?.bytes || 0;
  const traceBytes = usage?.categories.find((c) => c.id === "devTraces")?.bytes || 0;
  const voiceBytes = usage?.categories.find((c) => c.id === "offlineVoice")?.bytes || 0;
  const rimeBytes =
    (usage?.categories.find((c) => c.id === "runtime")?.bytes || 0) +
    (usage?.categories.find((c) => c.id === "rimeData")?.bytes || 0);

  const voicePlan = computeAssetUninstallPlan(state, "voice-zh-offline");
  const ctcPlan = computeAssetUninstallPlan(state, "swipe-ctc-encoder");
  const enPlan = computeAssetUninstallPlan(state, "swipe-en-lexicon");
  const rimePlan = computeAssetUninstallPlan(state, "rime-core");

  const ctcBundleSize = state?.bundles?.find((b) => b.id === "swipe-ctc-encoder")?.expectedSize || 1735153;
  const enBundleSize = state?.bundles?.find((b) => b.id === "swipe-en-lexicon")?.expectedSize || 78401;

  const installedItems: Array<{
    id: UninstallableAssetId;
    title: string;
    desc: string;
    sizeText: string;
    active: boolean;
    icon: ReactNode;
    confirmTitle: string;
    confirmDesc: string;
    cascadeLines: string[];
  }> = [];

  if (voicePlan.installed) {
    installedItems.push({
      id: "voice-zh-offline",
      title: t("storageAssetVoiceTitle"),
      desc: t("storageAssetVoiceDesc"),
      sizeText: formatBytes(voiceBytes || 488626535),
      active: isVoiceEffectivelyActive(state),
      icon: <OfflineVoiceEngineIcon active={isVoiceEffectivelyActive(state)} />,
      confirmTitle: t("storageAssetVoiceRemoveTitle"),
      confirmDesc: t("storageAssetVoiceRemoveDesc"),
      cascadeLines: voicePlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (ctcPlan.installed) {
    installedItems.push({
      id: "swipe-ctc-encoder",
      title: t("storageAssetCtcTitle"),
      desc: t("storageAssetCtcDesc"),
      sizeText: formatBytes(ctcBundleSize),
      active: isSwipeCtcEffectivelyActive(state),
      icon: <NeuralEncoderIcon active={isSwipeCtcEffectivelyActive(state)} />,
      confirmTitle: t("storageAssetCtcRemoveTitle"),
      confirmDesc: t("storageAssetCtcRemoveDesc"),
      cascadeLines: ctcPlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (enPlan.installed) {
    installedItems.push({
      id: "swipe-en-lexicon",
      title: t("storageAssetEnSwipeTitle"),
      desc: t("storageAssetEnSwipeDesc"),
      sizeText: formatBytes(enBundleSize),
      active: isEnglishSwipeLexiconActive(state),
      icon: <EnglishLexiconIcon active={isEnglishSwipeLexiconActive(state)} />,
      confirmTitle: t("storageAssetEnSwipeRemoveTitle"),
      confirmDesc: t("storageAssetEnSwipeRemoveDesc"),
      cascadeLines: enPlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (rimePlan.installed) {
    installedItems.push({
      id: "rime-core",
      title: t("storageAssetRimeCoreTitle"),
      desc: t("storageAssetRimeCoreDesc"),
      sizeText: rimeBytes > 0 ? formatBytes(rimeBytes) : "",
      active: isCoreLexiconActive(state),
      icon: <RimeRuntimeChipIcon active={isCoreLexiconActive(state)} />,
      confirmTitle: t("storageAssetRimeCoreRemoveTitle"),
      confirmDesc: t("storageAssetRimeCoreRemoveDesc"),
      cascadeLines: rimePlan.cascadeKeys.map((k) => t(k)),
    });
  }

  const anyBusy = busy || uninstallingId !== null || state?.task?.status === "running";

  return (
    <Card
      title={t("storageCardTitle")}
      right={
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          {availableBytes !== null && availableBytes > 0 && (
            <span className="kb-mono-tag">{t("storageFreeDiskFmt", { size: formatBytes(availableBytes) })}</span>
          )}
          <span className="kb-mono-tag">{t("storageTotalFmt", { size: formatBytes(total) })}</span>
        </div>
      }
    >
      {total > 0 && usage?.categories && (
        <div
          style={{
            display: "flex",
            height: 7,
            borderRadius: 999,
            overflow: "hidden",
            background: "rgba(255,255,255,0.06)",
            marginBottom: 10,
            gap: 1,
          }}
        >
          {usage.categories
            .filter((c) => c.bytes > 0)
            .map((c) => (
              <div
                key={c.id}
                style={{
                  width: `${Math.max(1.5, c.percent)}%`,
                  background: CATEGORY_COLORS[c.id] || "#60a5fa",
                }}
              />
            ))}
        </div>
      )}
      {usage?.categories && (
        <div className="kb-studio-grid-2" style={{ marginBottom: 8 }}>
          {usage.categories.map((cat) => {
            const labelKey = CATEGORY_LABEL_KEYS[cat.id];
            return (
              <div className="kb-bento-tile" key={cat.id}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span className="kb-list-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        background: CATEGORY_COLORS[cat.id] || "#60a5fa",
                        flexShrink: 0,
                      }}
                    />
                    {labelKey ? t(labelKey) : cat.id}
                  </span>
                  <span className="kb-mono-tag">{formatBytes(cat.bytes)}</span>
                </div>
                <div className="kb-list-desc">{t("storageFilesFmt", { count: cat.files })}</div>
              </div>
            );
          })}
        </div>
      )}

      {installedItems.length > 0 && (
        <div style={{ marginTop: 10, marginBottom: 10 }}>
          <div className="kb-list-title" style={{ marginBottom: 6 }}>
            {t("storageInstalledAssetsTitle")}
          </div>
          <FocusGrid style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {installedItems.map((item) => (
              <div
                className={`kb-bento-tile${item.active ? " highlight" : ""}`}
                key={item.id}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                }}
              >
                <div className="kb-u-minw0" style={{ display: "flex", alignItems: "center", gap: 10, flex: 1 }}>
                  <span className={`kb-tile-icon ${item.active ? "is-on" : "is-off"}`}>
                    {item.icon}
                  </span>
                  <div className="kb-u-minw0" style={{ flex: 1 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className="kb-list-title">{item.title}</span>
                      {item.sizeText && <span className="kb-mono-tag">{item.sizeText}</span>}
                    </div>
                    <div className="kb-list-desc" style={{ marginTop: 2 }}>
                      {item.desc}
                    </div>
                  </div>
                </div>
                <ActionButton
                  variant="danger"
                  disabled={anyBusy}
                  ariaLabel={`${t("storageUninstallBtn")} ${item.title}`}
                  onClick={() =>
                    confirmDestructive({
                      title: item.confirmTitle,
                      description: item.confirmDesc,
                      cascadeItems: item.cascadeLines,
                      okText: t("storageUninstallBtn"),
                      cancelText: t("commonCancel"),
                      onConfirm: () => void executeUninstall(item.id),
                    })
                  }
                >
                  <FaTrashAlt aria-hidden="true" />{" "}
                  {uninstallingId === item.id ? t("storageUninstallingBtn") : t("storageUninstallBtn")}
                </ActionButton>
              </div>
            ))}
          </FocusGrid>
        </div>
      )}

      {message && (
        <div className="kb-muted" style={{ marginBottom: 6 }}>
          {message}
        </div>
      )}
      {error && <ErrorBanner error={error} />}
      <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        {dlBytes > 0 && (
          <ActionButton onClick={() => void handleClear("downloadCache")} disabled={anyBusy}>
            {t("storageCleanCacheBtn")}
          </ActionButton>
        )}
        {traceBytes > 0 && (
          <ActionButton onClick={() => void handleClear("devTraces")} disabled={anyBusy}>
            {t("storageCleanTracesBtn")}
          </ActionButton>
        )}
        {reclaimable > 0 && (
          <ActionButton variant="primary" onClick={() => void handleClear("allSafe")} disabled={anyBusy}>
            {t("storageCleanAllBtn", { size: formatBytes(reclaimable) })}
          </ActionButton>
        )}
      </FocusGrid>
    </Card>
  );
}

let nextDiagPanelInstanceSeq = 0;

export function DiagnosticsPanel() {
  const locale = useLocale();
  const [exported, setExported] = useState<DiagnosticExportPayload | null>(null);
  const [share, setShare] = useState<DiagnosticShareState | null>(null);
  const [selectedIp, setSelectedIp] = useState<string | null>(null);
  const [busy, setBusy] = useState<"export" | "qr-start" | "qr-stop" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showPlainIssueUrl, setShowPlainIssueUrl] = useState(false);
  const [localeSyncTick, setLocaleSyncTick] = useState(0);

  const mountedRef = useRef(true);
  const mountInstanceIdRef = useRef<string>(`ui-m${++nextDiagPanelInstanceSeq}`);
  const tokenSeqRef = useRef(0);
  // H-03: Unified operation generation counter shared across initial query, polling, start, stop, and locale refresh!
  const opGenRef = useRef(0);
  const highestSessionIdRef = useRef(0);
  const ownedSessionRef = useRef<{ sessionId: number | null; clientToken: string }>({
    sessionId: null,
    clientToken: "",
  });
  const shareLifecycleRef = useRef<"stopped" | "starting" | "active" | "stopping">("stopped");
  const appliedLocaleRef = useRef<string>(locale);
  const desiredLocaleRef = useRef<string>(locale);
  const failedRefreshLocaleRef = useRef<string | null>(null);
  const prevLocalePropRef = useRef<string>(locale);
  const localeRefreshInFlightRef = useRef(false);
  const sessionParamsRef = useRef<{
    bindLocalOnly: boolean;
    ttlSeconds: number;
    expiresAtEpochMs: number;
  }>({
    bindLocalOnly: false,
    ttlSeconds: 600,
    expiresAtEpochMs: 0,
  });

  if (prevLocalePropRef.current !== locale) {
    prevLocalePropRef.current = locale;
    // Allow a fresh attempt when the user intentionally changes locale to a different target
    if (failedRefreshLocaleRef.current && failedRefreshLocaleRef.current !== locale) {
      failedRefreshLocaleRef.current = null;
    }
  }
  desiredLocaleRef.current = locale;

  const allocClientToken = () => `${mountInstanceIdRef.current}-t${++tokenSeqRef.current}`;

  const adoptShareState = (st: DiagnosticShareState, fallbackToken = "") => {
    if (typeof st.sessionId === "number" && st.sessionId > 0) {
      if (st.sessionId < highestSessionIdRef.current) {
        return false;
      }
      highestSessionIdRef.current = st.sessionId;
    }
    if (st.active || st.starting) {
      ownedSessionRef.current = {
        sessionId: typeof st.sessionId === "number" && st.sessionId > 0 ? st.sessionId : ownedSessionRef.current.sessionId,
        clientToken: st.clientToken || fallbackToken || ownedSessionRef.current.clientToken,
      };
      const computedExpiry =
        typeof st.expiresAtEpochMs === "number" && st.expiresAtEpochMs > 0
          ? st.expiresAtEpochMs
          : typeof st.remainingMs === "number" && st.remainingMs >= 0
            ? Date.now() + st.remainingMs
            : typeof st.remainingSeconds === "number" && st.remainingSeconds >= 0
              ? Date.now() + st.remainingSeconds * 1000
              : sessionParamsRef.current.expiresAtEpochMs;
      sessionParamsRef.current = {
        bindLocalOnly: Boolean(st.bindLocalOnly ?? sessionParamsRef.current.bindLocalOnly),
        ttlSeconds: Number(st.ttlSeconds || sessionParamsRef.current.ttlSeconds || 600),
        expiresAtEpochMs: computedExpiry,
      };
    } else if (!st.stopping && st.status !== "stopping") {
      ownedSessionRef.current = { sessionId: null, clientToken: "" };
      sessionParamsRef.current.expiresAtEpochMs = 0;
    }
    setShare(st);
    return true;
  };

  const isStopping = Boolean(share?.stopping || share?.status === "stopping");
  const isStarting = busy === "qr-start" || Boolean(share?.starting || share?.status === "starting");
  const isActive = Boolean(share?.active) && !isStopping;

  if (isStarting) {
    shareLifecycleRef.current = "starting";
  } else if (isStopping) {
    shareLifecycleRef.current = "stopping";
  } else if (isActive) {
    shareLifecycleRef.current = "active";
  } else {
    shareLifecycleRef.current = "stopped";
  }

  useEffect(() => {
    mountedRef.current = true;
    const initGen = opGenRef.current;
    void getDiagnosticShareStatus()
      .then((st) => {
        if (!mountedRef.current || initGen !== opGenRef.current) return;
        if (st.ok) {
          if (adoptShareState(st) && st.active && st.locale) {
            appliedLocaleRef.current = st.locale;
          }
        }
      })
      .catch(() => undefined);
    return () => {
      mountedRef.current = false;
      opGenRef.current += 1;
      const snapSessionId = ownedSessionRef.current.sessionId;
      const snapClientToken = ownedSessionRef.current.clientToken;
      if (
        shareLifecycleRef.current !== "stopped" &&
        (snapSessionId !== null || Boolean(snapClientToken))
      ) {
        shareLifecycleRef.current = "stopped";
        void stopDiagnosticShare(snapSessionId, snapClientToken).catch(() => undefined);
      }
    };
  }, []);

  useEffect(() => {
    if (!isActive && !isStopping) return;
    const pollMs = isStopping ? 800 : 3000;
    const id = window.setInterval(() => {
      const pollGen = opGenRef.current;
      void getDiagnosticShareStatus()
        .then((st) => {
          if (!mountedRef.current || pollGen !== opGenRef.current) return;
          if (st.ok) {
            if (adoptShareState(st) && !st.active && !st.stopping && st.status !== "stopping") {
              setSelectedIp(null);
            }
          } else if (isStopping) {
            setError(t("diagStopFailedFmt", { error: st.error || st.status || "unreachable" }));
          }
        })
        .catch(() => undefined);
    }, pollMs);
    return () => window.clearInterval(id);
  }, [isActive, isStopping]);

  useEffect(() => {
    if (!isActive || busy !== null || localeRefreshInFlightRef.current) return;
    const targetLocale = desiredLocaleRef.current;
    if (appliedLocaleRef.current === targetLocale) return;
    // H-03 #3: Never auto-retry a locale refresh that already failed for `targetLocale`!
    if (failedRefreshLocaleRef.current === targetLocale) return;

    const preserveExpMs =
      typeof share?.expiresAtEpochMs === "number" && share.expiresAtEpochMs > 0
        ? share.expiresAtEpochMs
        : sessionParamsRef.current.expiresAtEpochMs;
    // H-03 #4: Never extend or revive a share whose absolute expiration has already passed!
    if (preserveExpMs > 0 && preserveExpMs <= Date.now()) {
      opGenRef.current += 1;
      ownedSessionRef.current = { sessionId: null, clientToken: "" };
      setShare((prev) =>
        prev
          ? { ...prev, active: false, starting: false, stopping: false, status: "stopped", remainingSeconds: 0 }
          : prev,
      );
      setSelectedIp(null);
      return;
    }

    localeRefreshInFlightRef.current = true;
    shareLifecycleRef.current = "starting";
    const reqGen = ++opGenRef.current;
    const refreshToken = allocClientToken();
    ownedSessionRef.current = { sessionId: null, clientToken: refreshToken };
    const keepTtl = Math.max(30, Math.round(share?.ttlSeconds || sessionParamsRef.current.ttlSeconds || 600));
    const keepBindLocal = Boolean(share?.bindLocalOnly ?? sessionParamsRef.current.bindLocalOnly);

    void startDiagnosticShare(
      getRecentFrontendErrors(),
      targetLocale,
      keepTtl,
      keepBindLocal,
      collectFrontendDiagnosticProbe(),
      preserveExpMs > 0 ? preserveExpMs : null,
      refreshToken,
    )
      .then((refreshed) => {
        localeRefreshInFlightRef.current = false;
        if (!mountedRef.current) {
          if (refreshed.ok && (refreshed.active || refreshed.starting)) {
            void stopDiagnosticShare(
              refreshed.sessionId ?? null,
              refreshed.clientToken || refreshToken,
            ).catch(() => undefined);
          }
          return;
        }
        if (reqGen !== opGenRef.current || refreshed.cancelled) {
          return;
        }
        if (refreshed.ok) {
          failedRefreshLocaleRef.current = null;
          if (refreshed.expired || !refreshed.active) {
            adoptShareState(refreshed, refreshToken);
            setSelectedIp(null);
          } else {
            appliedLocaleRef.current = refreshed.locale || targetLocale;
            adoptShareState(refreshed, refreshToken);
          }
          if (desiredLocaleRef.current !== (refreshed.locale || targetLocale)) {
            setLocaleSyncTick((n) => n + 1);
          }
        } else {
          // H-03 #3: Record failure for `targetLocale` to halt automatic retry loops and display error!
          failedRefreshLocaleRef.current = targetLocale;
          setError(refreshed.error || "Failed to refresh diagnostic share locale");
          if (refreshed.reconciledAfterTimeout || refreshed.status === "timeout" || refreshed.active === false) {
            ownedSessionRef.current = { sessionId: null, clientToken: "" };
            setShare((prev) =>
              prev ? { ...prev, active: false, starting: false, status: "stopped", remainingSeconds: 0 } : prev,
            );
            setSelectedIp(null);
          }
        }
      })
      .catch((err) => {
        localeRefreshInFlightRef.current = false;
        if (!mountedRef.current) return;
        recordFrontendError("diag.localeRefresh", err);
        if (reqGen === opGenRef.current) {
          failedRefreshLocaleRef.current = targetLocale;
          setError(err instanceof Error ? err.message : String(err));
        }
      });
  }, [locale, isActive, busy, localeSyncTick, share?.expiresAtEpochMs, share?.ttlSeconds, share?.bindLocalOnly]);

  const activeUrl = useMemo(() => resolveActiveShareUrl(share, selectedIp), [share, selectedIp]);

  const qrSvg = useMemo(() => {
    if (!isActive || !activeUrl) return null;
    try {
      const matrix = encodeQrMatrix(activeUrl);
      return qrToSvgPath(matrix, 3);
    } catch {
      return null;
    }
  }, [isActive, activeUrl]);

  const handleExport = async () => {
    if (busy) return;
    setBusy("export");
    setError(null);
    try {
      const res = await exportDiagnostics(getRecentFrontendErrors(), collectFrontendDiagnosticProbe());
      if (!mountedRef.current) return;
      setExported(res);
      if (!res.ok && res.error) setError(res.error);
    } catch (err) {
      recordFrontendError("diag.export", err);
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setBusy(null);
      }
    }
  };

  const handleToggleQr = async () => {
    if (busy || isStopping) return;
    setError(null);
    if (isActive) {
      setBusy("qr-stop");
      const stopGen = ++opGenRef.current;
      const targetSid = share?.sessionId ?? ownedSessionRef.current.sessionId;
      const targetTok = share?.clientToken || ownedSessionRef.current.clientToken;
      try {
        const stopped = await stopDiagnosticShare(targetSid, targetTok);
        if (!mountedRef.current || stopGen !== opGenRef.current) return;
        if (!stopped.ok) {
          setError(t("diagStopFailedFmt", { error: stopped.error || stopped.status || "unreachable" }));
        } else {
          adoptShareState(stopped);
          if (!stopped.stopping && stopped.status !== "stopping") {
            shareLifecycleRef.current = "stopped";
            setSelectedIp(null);
          } else {
            shareLifecycleRef.current = "stopping";
          }
        }
      } catch (err) {
        recordFrontendError("diag.qrStop", err);
        if (mountedRef.current && stopGen === opGenRef.current) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (mountedRef.current) {
          setBusy(null);
        }
      }
      return;
    }

    setBusy("qr-start");
    failedRefreshLocaleRef.current = null;
    shareLifecycleRef.current = "starting";
    const reqGen = ++opGenRef.current;
    const startToken = allocClientToken();
    ownedSessionRef.current = { sessionId: null, clientToken: startToken };
    const reqLocale = getLocale();
    try {
      const started = await startDiagnosticShare(
        getRecentFrontendErrors(),
        reqLocale,
        600,
        false,
        collectFrontendDiagnosticProbe(),
        null,
        startToken,
      );
      if (!mountedRef.current) {
        if (started.ok && (started.active || started.starting)) {
          void stopDiagnosticShare(
            started.sessionId ?? null,
            started.clientToken || startToken,
          ).catch(() => undefined);
        }
        return;
      }
      if (reqGen !== opGenRef.current || started.cancelled) {
        return;
      }
      if (started.ok) {
        appliedLocaleRef.current = started.locale || reqLocale;
        adoptShareState(started, startToken);
        setSelectedIp(started.lanIp || null);
      } else {
        ownedSessionRef.current = { sessionId: null, clientToken: "" };
        shareLifecycleRef.current = "stopped";
        setShare((prev) =>
          prev ? { ...prev, active: false, starting: false, status: "stopped", remainingSeconds: 0 } : prev,
        );
        if (started.error) setError(started.error);
      }
    } catch (err) {
      recordFrontendError("diag.qr", err);
      if (mountedRef.current && reqGen === opGenRef.current) {
        ownedSessionRef.current = { sessionId: null, clientToken: "" };
        shareLifecycleRef.current = "stopped";
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setBusy(null);
      }
    }
  };

  const issueUrl = share?.issueUrl || exported?.issueUrl || DEFAULT_ISSUE_URL;
  const handleOpenIssue = () => {
    if (!openExternalWeb(issueUrl)) {
      setShowPlainIssueUrl((prev) => !prev);
    }
  };

  const candidates = share?.candidates || [];

  return (
    <Card title={t("diagCardTitle")}>
      <div className="kb-list-desc" style={{ marginBottom: 8 }}>
        {t("diagPrivacyHint")}
      </div>
      {(exported?.displayPath || share?.displayPath) && (
        <div className="kb-muted" style={{ fontFamily: "var(--kb-mono)", marginBottom: 8 }}>
          {t("diagSavedFmt", { path: share?.displayPath || exported?.displayPath || "" })}
        </div>
      )}
      {isActive && qrSvg && (
        <div
          className="kb-bento-tile"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            marginBottom: 8,
          }}
        >
          <div
            style={{
              background: "#ffffff",
              padding: 6,
              borderRadius: 8,
              width: 108,
              height: 108,
              flexShrink: 0,
            }}
          >
            <svg
              viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
              width="100%"
              height="100%"
              shapeRendering="crispEdges"
            >
              <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#ffffff" />
              <path d={qrSvg.d} fill="#0b111b" />
            </svg>
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="kb-list-title" style={{ fontFamily: "var(--kb-mono)", wordBreak: "break-all" }}>
              {activeUrl}
            </div>
            <div className="kb-list-desc" style={{ marginTop: 4 }}>
              {t("diagQrHintFmt", {
                sec: share?.remainingSeconds || 0,
                email: share?.feedbackEmail || "eliasjohnston2732@gmail.com",
              })}
            </div>
            {candidates.length > 1 && (
              <FocusGrid className="kb-diag-nic-strip">
                <span className="kb-list-desc" style={{ marginRight: 2 }}>
                  {t("diagSwitchNicLabel")}:
                </span>
                {candidates.map((cand) => {
                  const isCurrent = activeUrl === cand.url;
                  return (
                    <ActionButton
                      key={`${cand.iface}-${cand.ip}`}
                      variant={isCurrent ? "active" : "default"}
                      onClick={() => setSelectedIp(cand.ip)}
                      ariaLabel={`${cand.iface} ${cand.ip}`}
                    >
                      {cand.iface} · {cand.ip}
                    </ActionButton>
                  );
                })}
              </FocusGrid>
            )}
          </div>
        </div>
      )}
      {(!canNavigateExternalWeb() || showPlainIssueUrl) && (
        <div className="kb-list-desc" style={{ fontFamily: "var(--kb-mono)", marginBottom: 8, wordBreak: "break-all" }}>
          {issueUrl}
        </div>
      )}
      {error && <ErrorBanner error={error} />}
      <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        {canNavigateExternalWeb() && (
          <ActionButton onClick={handleOpenIssue} disabled={busy !== null}>
            <FaExternalLinkAlt aria-hidden="true" /> {t("diagOpenIssueBtn")}
          </ActionButton>
        )}
        <ActionButton onClick={() => void handleExport()} disabled={busy !== null}>
          {busy === "export" ? t("diagExportingBtn") : t("diagExportBtn")}
        </ActionButton>
        <ActionButton
          variant={isActive || isStopping ? "default" : "primary"}
          onClick={() => void handleToggleQr()}
          disabled={busy !== null || isStopping}
        >
          {isStopping
            ? t("diagQrStoppingBtn")
            : isStarting
              ? t("diagQrStartingBtn")
              : isActive
                ? t("diagQrStopBtn")
                : t("diagQrStartBtn")}
        </ActionButton>
      </FocusGrid>
    </Card>
  );
}
