import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FaTrashAlt } from "react-icons/fa";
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
  EnglishLexiconIcon,
  NeuralEncoderIcon,
  OfflineVoiceEngineIcon,
  RimeRuntimeChipIcon,
} from "../FeatureIcons";
import { getLocale, t, useLocale } from "../i18n";
import type { MessageKey } from "../locales/en";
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
  FrontendErrorEntry,
  PluginState,
  StorageCategoryId,
  StorageUsagePayload,
  UpdateStatusPayload,
} from "../types";

type DeckyInstallCaller = (
  method: string,
  url: string,
  name: string,
  version: string,
  hash: string,
  installType: number,
) => Promise<unknown>;

function getDeckyBackendInstaller(): DeckyInstallCaller | null {
  const backend = (globalThis as { DeckyBackend?: { call?: DeckyInstallCaller } }).DeckyBackend;
  return typeof backend?.call === "function" ? backend.call.bind(backend) : null;
}

const recentFrontendErrors: FrontendErrorEntry[] = [];

export function recordFrontendError(source: string, err: unknown): void {
  const msg = err instanceof Error ? err.message || err.name : String(err || "Unknown error");
  recentFrontendErrors.push({
    at: Math.floor(Date.now() / 1000),
    source: source.slice(0, 40),
    message: msg.slice(0, 180),
  });
  if (recentFrontendErrors.length > 20) {
    recentFrontendErrors.splice(0, recentFrontendErrors.length - 20);
  }
}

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
  downloadCache: "#fbbf24",
  devTraces: "#fb7185",
};

const CATEGORY_LABEL_KEYS: Record<StorageCategoryId, MessageKey> = {
  offlineVoice: "storageCatOfflineVoice",
  rimeData: "storageCatRimeData",
  swipeAssets: "storageCatSwipeAssets",
  runtime: "storageCatRuntime",
  downloadCache: "storageCatDownloadCache",
  devTraces: "storageCatDevTraces",
};

export function UpdatePanel() {
  const locale = useLocale();
  const [status, setStatus] = useState<UpdateStatusPayload | null>(null);
  const [busy, setBusy] = useState<"check" | "install" | "restart" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nativeVersion, setNativeVersion] = useState<string | null>(null);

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
    try {
      const installer = getDeckyBackendInstaller();
      if (installer) {
        const handoff = await prepareNativeInstall();
        if (handoff.ok && handoff.url) {
          try {
            await installer(
              "utilities/install_plugin",
              handoff.url,
              handoff.name,
              handoff.version,
              handoff.sha256,
              4,
            );
            setNativeVersion(handoff.version);
            const refreshed = await getUpdateStatus();
            setStatus(refreshed);
            return;
          } catch (deckyErr) {
            recordFrontendError("updater.deckyFallback", deckyErr);
          }
        }
      }
      const res = await installUpdate();
      setStatus(res);
      if (!res.ok && res.error) setError(res.error);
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
      {nativeVersion && (
        <div className="kb-muted" style={{ marginBottom: 8 }}>
          {t("updaterNativePromptFmt", { version: nativeVersion })}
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
        {status?.updateAvailable && latest && (
          <ActionButton variant="primary" onClick={() => void handleInstall()} disabled={busy !== null}>
            {busy === "install"
              ? t("updaterInstallingBtn")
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
      right={<span className="kb-mono-tag">{t("storageTotalFmt", { size: formatBytes(total) })}</span>}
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
          {usage.categories.map((cat) => (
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
                  {t(CATEGORY_LABEL_KEYS[cat.id])}
                </span>
                <span className="kb-mono-tag">{formatBytes(cat.bytes)}</span>
              </div>
              <div className="kb-list-desc">{t("storageFilesFmt", { count: cat.files })}</div>
            </div>
          ))}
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

export function DiagnosticsPanel() {
  useLocale();
  const [exported, setExported] = useState<DiagnosticExportPayload | null>(null);
  const [share, setShare] = useState<DiagnosticShareState | null>(null);
  const [busy, setBusy] = useState<"export" | "qr" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void getDiagnosticShareStatus()
      .then((st) => {
        if (st.ok) setShare(st);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!share?.active) return;
    const id = window.setInterval(() => {
      void getDiagnosticShareStatus()
        .then((st) => {
          if (st.ok) setShare(st);
        })
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(id);
  }, [share?.active]);

  const qrSvg = useMemo(() => {
    if (!share?.active || !share.url) return null;
    try {
      const matrix = encodeQrMatrix(share.url);
      return qrToSvgPath(matrix, 3);
    } catch {
      return null;
    }
  }, [share?.active, share?.url]);

  const handleExport = async () => {
    if (busy) return;
    setBusy("export");
    setError(null);
    try {
      const res = await exportDiagnostics(recentFrontendErrors);
      setExported(res);
      if (!res.ok && res.error) setError(res.error);
    } catch (err) {
      recordFrontendError("diag.export", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleToggleQr = async () => {
    if (busy) return;
    setBusy("qr");
    setError(null);
    try {
      if (share?.active) {
        const stopped = await stopDiagnosticShare();
        setShare(stopped);
      } else {
        const started = await startDiagnosticShare(recentFrontendErrors, getLocale(), 600, false);
        setShare(started);
        if (!started.ok && started.error) setError(started.error);
      }
    } catch (err) {
      recordFrontendError("diag.qr", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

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
      {share?.active && qrSvg && (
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
              {share.url}
            </div>
            <div className="kb-list-desc" style={{ marginTop: 4 }}>
              {t("diagQrHintFmt", {
                sec: share.remainingSeconds || 0,
                email: share.feedbackEmail || "eliasjohnston2732@gmail.com",
              })}
            </div>
          </div>
        </div>
      )}
      {error && <ErrorBanner error={error} />}
      <FocusGrid style={{ display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" }}>
        <ActionButton onClick={() => void handleExport()} disabled={busy !== null}>
          {busy === "export" ? t("diagExportingBtn") : t("diagExportBtn")}
        </ActionButton>
        <ActionButton
          variant={share?.active ? "default" : "primary"}
          onClick={() => void handleToggleQr()}
          disabled={busy !== null}
        >
          {share?.active ? t("diagQrStopBtn") : t("diagQrStartBtn")}
        </ActionButton>
      </FocusGrid>
    </Card>
  );
}
