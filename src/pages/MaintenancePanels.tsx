import { Focusable, GamepadButton } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FaChevronDown, FaChevronUp, FaExternalLinkAlt, FaTrashAlt } from "react-icons/fa";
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
  removeKeyboardWallpaper,
  removeRimeCoreAssets,
  removeRuntimeBundle,
  restartPluginLoader,
  startDiagnosticShare,
  stopDiagnosticShare,
  uninstallRepo,
  uploadDiagnostics,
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
  FloatingOskIcon,
  MoegirlAddonIcon,
  NeuralEncoderIcon,
  OfflineVoiceEngineIcon,
  RimeRuntimeChipIcon,
  RimeSchemaIcon,
  WanxiangGramIcon,
} from "../FeatureIcons";
import { getLocale, t, useLocale } from "../i18n";
import type { MessageKey } from "../locales/en";
import { kbApp } from "../effect/live";
import { canNavigateExternalWeb, openExternalWeb } from "../navigation";
import {
  computeAssetUninstallPlan,
  computePrimaryRepoUninstallCascadeKeys,
  type UninstallableAssetId,
  WANXIANG_GRAM_BUNDLE_ID,
} from "../oskState";
import { encodeQrMatrix, qrToSvgPath } from "../qr/qrCode";
import type {
  DiagnosticExportPayload,
  DiagnosticShareState,
  DiagnosticUploadPayload,
  PluginState,
  StorageCategoryId,
  StorageUsagePayload,
  UpdateStatusPayload,
} from "../types";

export { recordFrontendError };

const DEFAULT_RELEASE_URL = "https://github.com/ZacharyQin/keyboard-buddy/releases/latest";
const DEFAULT_ISSUE_URL = "https://github.com/ZacharyQin/keyboard-buddy/issues";


function renderInlineCodeSpans(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`\n]+)`/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <code key={`${keyPrefix}-c${idx++}`} className="kb-upd-notes-code">
        {m[1]}
      </code>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function renderInlineReleaseMarkdown(text: string, keyPrefix = "md"): ReactNode[] {
  const out: ReactNode[] = [];
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\))/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      out.push(text.slice(last, m.index));
    }
    const tok = m[0];
    const k = `${keyPrefix}-${idx++}`;
    if (tok.startsWith("`") && tok.endsWith("`")) {
      out.push(
        <code key={k} className="kb-upd-notes-code">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**") && tok.endsWith("**")) {
      out.push(
        <strong key={k} className="kb-upd-notes-strong">
          {renderInlineCodeSpans(tok.slice(2, -2), k)}
        </strong>,
      );
    } else if (tok.startsWith("[")) {
      const closeBracket = tok.indexOf("](");
      const label = closeBracket > 1 ? tok.slice(1, closeBracket) : tok;
      out.push(
        <span key={k} className="kb-upd-notes-link">
          {renderInlineCodeSpans(label, k)}
        </span>,
      );
    } else {
      out.push(tok);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) {
    out.push(text.slice(last));
  }
  return out;
}

function renderBulletContent(rawItem: string, keyPrefix: string): ReactNode {
  if (!rawItem.includes("**")) {
    const colonMatch = rawItem.match(/^([^：:\n]{2,64}(?:：|:\s))([\s\S]+)$/);
    if (
      colonMatch &&
      !colonMatch[1].includes("http:") &&
      !colonMatch[1].includes("https:") &&
      (colonMatch[1].match(/`/g) || []).length % 2 === 0
    ) {
      return (
        <>
          <strong className="kb-upd-notes-strong">
            {renderInlineReleaseMarkdown(colonMatch[1], `${keyPrefix}-lead`)}
          </strong>
          {renderInlineReleaseMarkdown(colonMatch[2], `${keyPrefix}-rest`)}
        </>
      );
    }
  }
  return renderInlineReleaseMarkdown(rawItem, keyPrefix);
}

export function renderReleaseNotesMarkdown(notes: string): ReactNode[] {
  const blocks: ReactNode[] = [];
  const lines = notes.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || /^---+$/.test(trimmed)) continue;

    const headingMatch = trimmed.match(/^#{1,6}\s+(.+)$/);
    const bracketCatMatch = !headingMatch ? trimmed.match(/^(?:【(.+)】|\[([^\]]+)\])$/) : null;
    if (headingMatch || bracketCatMatch) {
      const catText = (headingMatch ? headingMatch[1] : bracketCatMatch![1] || bracketCatMatch![2] || "").trim();
      if (catText) {
        blocks.push(
          <div key={`cat-${i}`} className="kb-upd-notes-cat">
            {renderInlineReleaseMarkdown(catText, `cat-${i}`)}
          </div>,
        );
        continue;
      }
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*•]\s+(.+)$/);
    if (bulletMatch) {
      const isSub = bulletMatch[1].length >= 2;
      const bodyText = bulletMatch[2].trim();
      blocks.push(
        <div key={`li-${i}`} className={isSub ? "kb-upd-notes-item is-sub" : "kb-upd-notes-item"}>
          <span className="kb-upd-notes-dot" aria-hidden="true" />
          <div className="kb-upd-notes-body">{renderBulletContent(bodyText, `li-${i}`)}</div>
        </div>,
      );
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s*(.+)$/);
    const paraText = quoteMatch ? quoteMatch[1].trim() : trimmed;
    blocks.push(
      <div key={`p-${i}`} className="kb-upd-notes-p">
        {renderInlineReleaseMarkdown(paraText, `p-${i}`)}
      </div>,
    );
  }
  return blocks;
}

export function ReleaseNotesBox({ notes }: { notes: string }) {
  const rendered = useMemo(() => renderReleaseNotesMarkdown(notes), [notes]);
  return (
    <Focusable
      className="kb-updater-notes"
      onActivate={() => {}}
      onGamepadDirection={(evt: CustomEvent) => {
        const el = (evt as unknown as { currentTarget?: HTMLElement | null })?.currentTarget;
        if (!el || typeof el.scrollHeight !== "number" || typeof el.clientHeight !== "number") {
          return false;
        }
        const dir = (evt as unknown as { detail?: { button?: number } })?.detail?.button;
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll <= 2) return false;
        if (dir === GamepadButton.DIR_DOWN && el.scrollTop < maxScroll - 2) {
          el.scrollTop = Math.min(maxScroll, el.scrollTop + 68);
          return true;
        }
        if (dir === GamepadButton.DIR_UP && el.scrollTop > 2) {
          el.scrollTop = Math.max(0, el.scrollTop - 68);
          return true;
        }
        return false;
      }}
    >
      {rendered}
    </Focusable>
  );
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
  rimeGrammar: "#f59e0b",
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
  rimeGrammar: "storageCatRimeGrammar",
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

  const curVer = status?.currentVersion || "0.0.2";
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
      {status?.updateAvailable && notes && <ReleaseNotesBox notes={notes} />}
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

type StorageUninstallTarget =
  | { kind: "asset"; assetId: UninstallableAssetId }
  | { kind: "repo"; repoId: string }
  | { kind: "wallpaper"; wallpaperId: string };

function targetKey(target: StorageUninstallTarget): string {
  if (target.kind === "asset") return `asset:${target.assetId}`;
  if (target.kind === "repo") return `repo:${target.repoId}`;
  return `wallpaper:${target.wallpaperId}`;
}

export function dispatchStorageUninstall(target: StorageUninstallTarget): Promise<PluginState> {
  if (target.kind === "repo") {
    return uninstallRepo(target.repoId);
  }
  if (target.kind === "wallpaper") {
    return removeKeyboardWallpaper(target.wallpaperId);
  }
  switch (target.assetId) {
    case "rime-core":
      return removeRimeCoreAssets();
    case "rime-runtime-only":
      return removeRuntimeBundle();
    case "voice-zh-offline":
    case "rime-wanxiang-gram":
    case "swipe-ctc-encoder":
    case "swipe-en-lexicon":
      return removeBundle(target.assetId);
  }
}

export function StorageUsagePanel({
  state,
  actionBusy = false,
  runAction,
}: {
  state?: PluginState | null;
  actionBusy?: boolean;
  runAction?: (action: () => Promise<PluginState | void>) => Promise<void>;
} = {}) {
  const [usage, setUsage] = useState<StorageUsagePayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [uninstallingKey, setUninstallingKey] = useState<string | null>(null);
  const [showIndividualRepos, setShowIndividualRepos] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const refreshSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshSeqRef.current += 1;
    };
  }, []);

  const refresh = async () => {
    const seq = ++refreshSeqRef.current;
    try {
      const res = await getStorageUsage();
      if (!mountedRef.current || seq !== refreshSeqRef.current) return;
      if (res.ok) setUsage(res);
    } catch (err) {
      if (!mountedRef.current || seq !== refreshSeqRef.current) return;
      recordFrontendError("storage.usage", err);
    }
  };

  const gramBundle = state?.bundles?.find((b) => b.id === WANXIANG_GRAM_BUNDLE_ID);

  useEffect(() => {
    void refresh();
  }, [
    state?.enabled,
    state?.deployed,
    state?.activeRepoId,
    state?.runtime?.installed,
    state?.runtime?.hasResidue,
    state?.voice?.offlineInstalled,
    gramBundle?.installed,
    gramBundle?.hasResidue,
    gramBundle?.enabled,
    state?.unmanagedWanxiangGram,
    state?.swipe?.enabled,
    state?.swipe?.enLexiconInstalled,
    state?.swipe?.ctcEncoderInstalled,
    state?.appearance?.wallpapers?.length,
    state?.task?.status,
  ]);

  const anyBusy =
    busy ||
    actionBusy ||
    uninstallingKey !== null ||
    state?.task?.status === "running";

  const isLiveBusyNow = () =>
    anyBusy ||
    kbApp.isActionInFlight() ||
    kbApp.getStore().serverState?.task?.status === "running";

  const handleClear = async (category: string) => {
    if (isLiveBusyNow()) {
      setError(t("storageBusyActionError"));
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    const clearSeq = ++refreshSeqRef.current;
    try {
      const res = await clearStorageCategory(category);
      if (!mountedRef.current) return;
      if (res.ok) {
        if (clearSeq === refreshSeqRef.current) {
          setUsage(res);
        }
        setMessage(t("storageFreedFmt", { size: formatBytes(res.freedBytes || 0) }));
        void kbApp.refreshNow().catch(() => undefined);
      } else if (res.error) {
        setError(res.error);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      recordFrontendError("storage.clear", err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  const executeUninstall = async (target: StorageUninstallTarget) => {
    if (isLiveBusyNow()) {
      setError(t("storageBusyActionError"));
      return;
    }
    const key = targetKey(target);
    setUninstallingKey(key);
    setError(null);
    setMessage(null);
    try {
      const action = () => dispatchStorageUninstall(target);
      if (runAction) {
        await runAction(action);
      } else {
        await action();
      }
      await refresh();
    } catch (err) {
      recordFrontendError(`storage.uninstall.${key}`, err);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setUninstallingKey(null);
    }
  };

  const total = usage?.totalBytes || 0;
  const reclaimable = usage?.reclaimableBytes || 0;
  const availableBytes = typeof usage?.availableBytes === "number" ? usage.availableBytes : null;
  const dlBytes = usage?.categories.find((c) => c.id === "downloadCache")?.bytes || 0;
  const traceBytes = usage?.categories.find((c) => c.id === "devTraces")?.bytes || 0;
  const voiceUsageBytes = usage?.categories.find((c) => c.id === "offlineVoice")?.bytes || 0;
  const gramUsageBytes = usage?.categories.find((c) => c.id === "rimeGrammar")?.bytes || 0;
  const rtUsageBytes = usage?.categories.find((c) => c.id === "runtime")?.bytes || 0;
  const rimeDataUsageBytes = usage?.categories.find((c) => c.id === "rimeData")?.bytes || 0;

  const voicePlan = computeAssetUninstallPlan(state, "voice-zh-offline");
  const gramPlan = computeAssetUninstallPlan(state, WANXIANG_GRAM_BUNDLE_ID);
  const ctcPlan = computeAssetUninstallPlan(state, "swipe-ctc-encoder");
  const enPlan = computeAssetUninstallPlan(state, "swipe-en-lexicon");
  const rimeCorePlan = computeAssetUninstallPlan(state, "rime-core");
  const rimeRtOnlyPlan = computeAssetUninstallPlan(state, "rime-runtime-only");

  const removableRepos = (state?.repositories || []).filter((r) => r.installed || r.hasResidue);
  const wallpapers = state?.appearance?.wallpapers || [];
  const activeWallpaperId = state?.appearance?.wallpaperId || "";

  interface UninstallRowSpec {
    key: string;
    target: StorageUninstallTarget;
    title: string;
    desc: string;
    sizeText: string;
    active: boolean;
    isResidue: boolean;
    icon: ReactNode;
    confirmTitle: string;
    confirmDesc: string;
    cascadeLines: string[];
  }

  const installedItems: UninstallRowSpec[] = [];

  if (voicePlan.installed || voicePlan.hasResidue) {
    const bytes = voiceUsageBytes > 0 ? voiceUsageBytes : voicePlan.displayBytes;
    installedItems.push({
      key: "asset:voice-zh-offline",
      target: { kind: "asset", assetId: "voice-zh-offline" },
      title: t("storageAssetVoiceTitle"),
      desc: t("storageAssetVoiceDesc"),
      sizeText: bytes > 0 ? formatBytes(bytes) : voicePlan.hasResidue ? formatBytes(0) : "",
      active: voicePlan.effectivelyActive,
      isResidue: voicePlan.hasResidue,
      icon: <OfflineVoiceEngineIcon active={voicePlan.effectivelyActive} />,
      confirmTitle: t("storageAssetVoiceRemoveTitle"),
      confirmDesc: t("storageAssetVoiceRemoveDesc"),
      cascadeLines: voicePlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (gramPlan.installed || gramPlan.hasResidue) {
    const bytes = gramUsageBytes > 0 ? gramUsageBytes : gramPlan.displayBytes;
    installedItems.push({
      key: "asset:rime-wanxiang-gram",
      target: { kind: "asset", assetId: "rime-wanxiang-gram" },
      title: t("storageAssetGramTitle"),
      desc: t("storageAssetGramDesc"),
      sizeText: bytes > 0 ? formatBytes(bytes) : gramPlan.hasResidue ? formatBytes(0) : "",
      active: gramPlan.effectivelyActive,
      isResidue: gramPlan.hasResidue,
      icon: <WanxiangGramIcon active={gramPlan.effectivelyActive} />,
      confirmTitle: t("storageAssetGramRemoveTitle"),
      confirmDesc: t("storageAssetGramRemoveDesc"),
      cascadeLines: gramPlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (ctcPlan.installed || ctcPlan.hasResidue) {
    installedItems.push({
      key: "asset:swipe-ctc-encoder",
      target: { kind: "asset", assetId: "swipe-ctc-encoder" },
      title: t("storageAssetCtcTitle"),
      desc: t("storageAssetCtcDesc"),
      sizeText: ctcPlan.displayBytes > 0 ? formatBytes(ctcPlan.displayBytes) : ctcPlan.hasResidue ? formatBytes(0) : "",
      active: ctcPlan.effectivelyActive,
      isResidue: ctcPlan.hasResidue,
      icon: <NeuralEncoderIcon active={ctcPlan.effectivelyActive} />,
      confirmTitle: t("storageAssetCtcRemoveTitle"),
      confirmDesc: t("storageAssetCtcRemoveDesc"),
      cascadeLines: ctcPlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (enPlan.installed || enPlan.hasResidue) {
    installedItems.push({
      key: "asset:swipe-en-lexicon",
      target: { kind: "asset", assetId: "swipe-en-lexicon" },
      title: t("storageAssetEnSwipeTitle"),
      desc: t("storageAssetEnSwipeDesc"),
      sizeText: enPlan.displayBytes > 0 ? formatBytes(enPlan.displayBytes) : enPlan.hasResidue ? formatBytes(0) : "",
      active: enPlan.effectivelyActive,
      isResidue: enPlan.hasResidue,
      icon: <EnglishLexiconIcon active={enPlan.effectivelyActive} />,
      confirmTitle: t("storageAssetEnSwipeRemoveTitle"),
      confirmDesc: t("storageAssetEnSwipeRemoveDesc"),
      cascadeLines: enPlan.cascadeKeys.map((k) => t(k)),
    });
  }

  if (rimeCorePlan.installed || rimeCorePlan.hasResidue) {
    const hasRepos = removableRepos.length > 0 || Boolean(state?.deployed);
    if (hasRepos) {
      const combinedBytes =
        rimeCorePlan.displayBytes > 0
          ? rimeCorePlan.displayBytes
          : rtUsageBytes + rimeDataUsageBytes;
      installedItems.push({
        key: "asset:rime-core",
        target: { kind: "asset", assetId: "rime-core" },
        title: t("storageAssetRimeCoreTitle"),
        desc: t("storageAssetRimeCoreDesc"),
        sizeText: combinedBytes > 0 ? formatBytes(combinedBytes) : rimeCorePlan.hasResidue ? formatBytes(0) : "",
        active: rimeCorePlan.effectivelyActive,
        isResidue: rimeCorePlan.hasResidue,
        icon: <RimeRuntimeChipIcon active={rimeCorePlan.effectivelyActive} />,
        confirmTitle: t("storageAssetRimeCoreRemoveTitle"),
        confirmDesc: t("storageAssetRimeCoreRemoveDesc"),
        cascadeLines: rimeCorePlan.cascadeKeys.map((k) => t(k)),
      });
    }
    if (rimeRtOnlyPlan.installed || rimeRtOnlyPlan.hasResidue) {
      const rtBytes = rtUsageBytes > 0 ? rtUsageBytes : rimeRtOnlyPlan.displayBytes;
      installedItems.push({
        key: "asset:rime-runtime-only",
        target: { kind: "asset", assetId: "rime-runtime-only" },
        title: t("storageAssetRimeRuntimeOnlyTitle"),
        desc: t("storageAssetRimeRuntimeOnlyDesc"),
        sizeText: rtBytes > 0 ? formatBytes(rtBytes) : rimeRtOnlyPlan.hasResidue ? formatBytes(0) : "",
        active: rimeRtOnlyPlan.effectivelyActive,
        isResidue: rimeRtOnlyPlan.hasResidue,
        icon: <RimeRuntimeChipIcon active={rimeRtOnlyPlan.effectivelyActive} />,
        confirmTitle: t("storageAssetRimeRuntimeOnlyRemoveTitle"),
        confirmDesc: t("storageAssetRimeRuntimeOnlyRemoveDesc"),
        cascadeLines: rimeRtOnlyPlan.cascadeKeys.map((k) => t(k)),
      });
    }
  }

  for (const wp of wallpapers) {
    const isActiveWp = Boolean(state?.appearance?.enabled !== false && wp.id === activeWallpaperId);
    installedItems.push({
      key: `wallpaper:${wp.id}`,
      target: { kind: "wallpaper", wallpaperId: wp.id },
      title: t("storageWallpaperItemTitleFmt", { name: wp.name }),
      desc: t("storageWallpaperItemDesc"),
      sizeText: wp.sizeBytes > 0 ? formatBytes(wp.sizeBytes) : "",
      active: isActiveWp,
      isResidue: false,
      icon: <FloatingOskIcon active={isActiveWp} />,
      confirmTitle: t("storageWallpaperRemoveTitle"),
      confirmDesc: t("storageWallpaperRemoveDescFmt", { name: wp.name }),
      cascadeLines: [
        t(
          wp.id === activeWallpaperId
            ? "storageWallpaperCascadeActive"
            : "storageWallpaperCascadeInactive",
        ),
      ],
    });
  }

  const repoRows: UninstallRowSpec[] = removableRepos.map((repo) => {
    const isPrimary = repo.kind === "schema-pack";
    const isSelectedPrimary = isPrimary && (repo.id === state?.activeRepoId || repo.active);
    const isActiveNow = isPrimary ? Boolean(isSelectedPrimary && state?.enabled) : Boolean(repo.active);
    const isRepoResidue = Boolean(repo.hasResidue && !repo.installed);
    const rBytes =
      repo.diskBytes && repo.diskBytes > 0
        ? repo.diskBytes
        : isRepoResidue
          ? 0
          : repo.estimatedSize || 0;
    const addonCascadeKey = state?.runtime?.installed
      ? "repoAddonUninstallCascadeFmt"
      : "repoAddonUninstallOfflineCascadeFmt";
    const cascades = isSelectedPrimary
      ? computePrimaryRepoUninstallCascadeKeys(state).map((k) => t(k))
      : !isPrimary && (repo.active || (state?.enabledAddons || []).includes(repo.id))
        ? [t(addonCascadeKey, { name: repo.name })]
        : [];
    return {
      key: `repo:${repo.id}`,
      target: { kind: "repo", repoId: repo.id },
      title: repo.name,
      desc: repo.description,
      sizeText: rBytes > 0 ? formatBytes(rBytes) : isRepoResidue ? formatBytes(0) : "",
      active: isActiveNow,
      isResidue: Boolean(repo.hasResidue && !repo.installed),
      icon: isPrimary ? (
        <RimeSchemaIcon repoId={repo.id} active={isActiveNow} />
      ) : (
        <MoegirlAddonIcon repoId={repo.id} active={isActiveNow} />
      ),
      confirmTitle: isPrimary
        ? t("storageRepoPrimaryRemoveTitleFmt", { name: repo.name })
        : t("storageRepoAddonRemoveTitleFmt", { name: repo.name }),
      confirmDesc: isPrimary
        ? t(
            isSelectedPrimary
              ? "storageRepoPrimaryRemoveDescFmt"
              : "storageRepoPrimaryInactiveRemoveDescFmt",
            { id: repo.id },
          )
        : t("storageRepoAddonRemoveDescFmt", { id: repo.id }),
      cascadeLines: cascades,
    };
  });

  const renderUninstallRow = (item: UninstallRowSpec) => {
    const btnLabel = item.isResidue ? t("storageCleanResidueBtn") : t("storageUninstallBtn");
    return (
      <div
        className={`kb-bento-tile${item.active ? " highlight" : ""}`}
        key={item.key}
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
              {item.isResidue && <StatusPill ok={false}>{t("storageResidueBadge")}</StatusPill>}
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
          ariaLabel={`${btnLabel} ${item.title}`}
          onClick={() =>
            confirmDestructive({
              title: item.confirmTitle,
              description: item.confirmDesc,
              cascadeItems: item.cascadeLines,
              okText: btnLabel,
              cancelText: t("commonCancel"),
              onConfirm: () => void executeUninstall(item.target),
            })
          }
        >
          <FaTrashAlt aria-hidden="true" />{" "}
          {uninstallingKey === item.key ? t("storageUninstallingBtn") : btnLabel}
        </ActionButton>
      </div>
    );
  };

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

      {(installedItems.length > 0 || repoRows.length > 0) && (
        <div style={{ marginTop: 10, marginBottom: 10 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginBottom: 6,
              flexWrap: "wrap",
            }}
          >
            <div className="kb-list-title">{t("storageInstalledAssetsTitle")}</div>
            {repoRows.length > 0 && (
              <ActionButton
                variant="ghost"
                disabled={anyBusy}
                onClick={() => setShowIndividualRepos((prev) => !prev)}
              >
                {showIndividualRepos
                  ? t("storageSubReposToggleHide")
                  : t("storageSubReposToggleShow", { count: repoRows.length })}{" "}
                {showIndividualRepos ? <FaChevronUp aria-hidden="true" /> : <FaChevronDown aria-hidden="true" />}
              </ActionButton>
            )}
          </div>
          <FocusGrid style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            {installedItems.map(renderUninstallRow)}
            {showIndividualRepos && repoRows.map(renderUninstallRow)}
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
        {!state?.swipe?.enabled && (usage?.compiledSwipeCacheBytes || 0) > 0 && (
          <ActionButton
            disabled={anyBusy}
            onClick={() => void handleClear("swipeCache")}
          >
            {t("storageCleanSwipeBtn")}
          </ActionButton>
        )}
        <ActionButton
          disabled={anyBusy || dlBytes <= 0}
          onClick={
            dlBytes > 0
              ? () =>
                  confirmDestructive({
                    title: t("storageConfirmCacheTitle"),
                    description: t("storageConfirmCacheDescFmt", { size: formatBytes(dlBytes) }),
                    okText: t("storageCleanCacheBtn"),
                    cancelText: t("commonCancel"),
                    onConfirm: () => void handleClear("downloadCache"),
                  })
              : undefined
          }
        >
          {dlBytes > 0 ? t("storageCleanCacheBtn") : t("storageCleanCacheEmptyBtn")}
        </ActionButton>
        <ActionButton
          disabled={anyBusy || traceBytes <= 0}
          onClick={
            traceBytes > 0
              ? () =>
                  confirmDestructive({
                    title: t("storageConfirmTracesTitle"),
                    description: t("storageConfirmTracesDescFmt", { size: formatBytes(traceBytes) }),
                    okText: t("storageCleanTracesBtn"),
                    cancelText: t("commonCancel"),
                    onConfirm: () => void handleClear("devTraces"),
                  })
              : undefined
          }
        >
          {traceBytes > 0 ? t("storageCleanTracesBtn") : t("storageCleanTracesEmptyBtn")}
        </ActionButton>
        {reclaimable > 0 && (
          <ActionButton
            variant="primary"
            disabled={anyBusy}
            onClick={() => {
              const allItems: string[] = [
                t("storageConfirmAllSafeItemCacheFmt", { size: formatBytes(dlBytes) }),
                t("storageConfirmAllSafeItemTracesFmt", { size: formatBytes(traceBytes) }),
              ];
              confirmDestructive({
                title: t("storageConfirmAllSafeTitle"),
                description: t("storageConfirmAllSafeDescFmt", { size: formatBytes(reclaimable) }),
                cascadeItems: allItems,
                okText: t("commonConfirm"),
                cancelText: t("commonCancel"),
                onConfirm: () => void handleClear("allSafe"),
              });
            }}
          >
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
  const [uploaded, setUploaded] = useState<DiagnosticUploadPayload | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [share, setShare] = useState<DiagnosticShareState | null>(null);
  const [selectedIp, setSelectedIp] = useState<string | null>(null);
  const [busy, setBusy] = useState<"upload" | "export" | "qr-start" | "qr-stop" | null>(null);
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

  const handleUpload = async () => {
    if (busy) return;
    setBusy("upload");
    setError(null);
    setCodeCopied(false);
    try {
      const res = await uploadDiagnostics(
        "general",
        getRecentFrontendErrors(),
        collectFrontendDiagnosticProbe(),
      );
      if (!mountedRef.current) return;
      if (res.ok && res.code) {
        setUploaded(res);
      } else {
        setError(res.error || "Diagnostic upload failed");
      }
    } catch (err) {
      recordFrontendError("diag.upload", err);
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setBusy(null);
      }
    }
  };

  const handleCopyUploadedCode = () => {
    const code = uploaded?.code;
    if (!code) return;
    const markCopied = () => {
      if (!mountedRef.current) return;
      setCodeCopied(true);
      window.setTimeout(() => {
        if (mountedRef.current) setCodeCopied(false);
      }, 2000);
    };
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code).then(markCopied).catch(() => undefined);
        return;
      }
    } catch {
      // fall through to execCommand fallback
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = code;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      if (ok) markCopied();
    } catch {
      // ignore clipboard restriction in embedded CEF
    }
  };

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

  const issueUrl = uploaded?.issueUrl || share?.issueUrl || exported?.issueUrl || DEFAULT_ISSUE_URL;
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
      {uploaded?.ok && uploaded.code && (
        <div
          className="kb-bento-tile"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginBottom: 8,
            flexWrap: "wrap",
          }}
        >
          <div style={{ flex: 1, minWidth: 180 }}>
            <div className="kb-list-desc">{t("diagUploadSuccessTitle")}</div>
            <div
              className="kb-list-title"
              style={{
                fontFamily: "var(--kb-mono)",
                fontSize: 16,
                letterSpacing: "0.06em",
                color: "#7dd3fc",
                marginTop: 2,
              }}
            >
              {uploaded.code}
            </div>
            <div className="kb-list-desc" style={{ marginTop: 4 }}>
              {t("diagUploadHintFmt", {
                code: uploaded.code,
                email: uploaded.feedbackEmail || "eliasjohnston2732@gmail.com",
                days: uploaded.retentionDays || 90,
              })}
            </div>
          </div>
          <ActionButton onClick={handleCopyUploadedCode}>
            {codeCopied ? t("diagUploadCopiedBtn") : t("diagUploadCopyBtn")}
          </ActionButton>
        </div>
      )}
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
          variant={isActive || isStopping ? "active" : "default"}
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
        <ActionButton
          variant="primary"
          onClick={() => void handleUpload()}
          disabled={busy !== null}
        >
          {busy === "upload" ? t("diagUploadingBtn") : t("diagUploadBtn")}
        </ActionButton>
      </FocusGrid>
    </Card>
  );
}
