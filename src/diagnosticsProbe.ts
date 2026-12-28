import type {
  AppearanceDiagnosticSnapshot,
} from "./appearance/OskAppearanceController.ts";
import type {
  DiagnosticShareState,
  FrontendDiagnosticProbe,
  FrontendErrorEntry,
  NativeInstallHandoff,
  UpdateStatusPayload,
} from "./types.ts";

export type DeckyInstallCaller = (
  method: string,
  url: string,
  name: string,
  version: string,
  hash: string,
  installType: number,
) => Promise<unknown>;

export function getDeckyBackendInstaller(hostGlobal: unknown = globalThis): DeckyInstallCaller | null {
  const backend = (hostGlobal as { DeckyBackend?: { call?: DeckyInstallCaller } } | null | undefined)?.DeckyBackend;
  return typeof backend?.call === "function" ? backend.call.bind(backend) : null;
}

export function detectDeckyVersion(hostGlobal: unknown = globalThis): string {
  const g = hostGlobal as Record<string, unknown> | null | undefined;
  if (!g) return "unknown";
  const loader = g.DeckyPluginLoader as Record<string, unknown> | undefined;
  const winLoader = (g.window as Record<string, unknown> | undefined)?.DeckyPluginLoader as
    | Record<string, unknown>
    | undefined;
  const raw =
    g.DECKY_VERSION ??
    g.__DECKY_VERSION__ ??
    loader?.version ??
    winLoader?.version ??
    "";
  if (typeof raw !== "string" && typeof raw !== "number") return "unknown";
  const cleaned = String(raw)
    .trim()
    .replace(/[^A-Za-z0-9._+-]/g, "")
    .slice(0, 32);
  return cleaned || "unknown";
}

export function sliceCodepoints(text: string, maxChars: number): string {
  if (!text) return "";
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, maxChars).join("");
}

const KB_TRUSTED_PLUGIN_PATH_RE =
  /(?:^|\/)plugins\/(?:keyboard-buddy|keyboard%20buddy|keyboard buddy)(?:\/|$)/i;

const ANY_PLUGIN_PATH_RE = /(?:^|\/)plugins\/[^/\s]+(?:\/|$)/i;

const THIRD_PARTY_OR_STORE_DENY = [
  "store.steampowered.com",
  "steamcommunity.com",
  "checkout.steampowered.com",
];

function extractStackFrameLines(rawStack: string): string[] {
  if (!rawStack) return [];
  const frames: string[] = [];
  for (const line of rawStack.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Match V8/CEF `at ...` frames or SpiderMonkey/WebKit `fn@url:line:col` frames;
    // strictly exclude `Error: <message>` header lines so message text never affects attribution!
    if (/^at\s+\S+/i.test(trimmed) || /^[^\s@]*@\S+:\d+:\d+$/.test(trimmed)) {
      frames.push(trimmed);
    }
  }
  return frames;
}

function frameHasExplicitOriginOrPluginPath(frame: string): boolean {
  return (
    ANY_PLUGIN_PATH_RE.test(frame) ||
    /https?:\/\//i.test(frame) ||
    /webpack:\/\//i.test(frame)
  );
}

export function isPluginScopedErrorEvent(info: {
  filename?: string;
  stack?: string;
  message?: string;
}): boolean {
  const filename = String(info.filename || "").trim();
  const frames = extractStackFrameLines(String(info.stack || ""));
  if (!filename && frames.length === 0) {
    return false;
  }

  const fileLow = filename.toLowerCase();
  for (const denied of THIRD_PARTY_OR_STORE_DENY) {
    if (fileLow.includes(denied) || frames.some((f) => f.toLowerCase().includes(denied))) {
      return false;
    }
  }

  if (filename && ANY_PLUGIN_PATH_RE.test(filename) && !KB_TRUSTED_PLUGIN_PATH_RE.test(filename)) {
    return false;
  }

  // Locate the topmost concrete (non-<anonymous>/native) stack frame where the fault originated
  const topConcreteFrame =
    frames.find((f) => !/\(<anonymous>\)|native code/i.test(f)) ?? frames[0] ?? "";

  if (topConcreteFrame) {
    if (frameHasExplicitOriginOrPluginPath(topConcreteFrame)) {
      return KB_TRUSTED_PLUGIN_PATH_RE.test(topConcreteFrame);
    }
    // Relative filename in top frame (e.g. `at OskAppearanceController.reconcileAll (index.js:420:11)`):
    // trust ONLY when `info.filename` positively points to Keyboard Buddy's bundle!
    return Boolean(filename && KB_TRUSTED_PLUGIN_PATH_RE.test(filename));
  }

  return Boolean(filename && KB_TRUSTED_PLUGIN_PATH_RE.test(filename));
}

const ALLOWED_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "DOMException",
  "AbortError",
  "TimeoutError",
  "NetworkError",
  "SecurityError",
]);

function classifyMachineErrorCode(err: unknown): string {
  const errObj = err && typeof err === "object" ? (err as Record<string, unknown>) : null;
  const rawCode = typeof errObj?.code === "string" ? errObj.code.trim().toUpperCase() : "";
  if (/^E[A-Z0-9_]{2,18}$/.test(rawCode)) {
    return rawCode;
  }
  const probeText =
    err instanceof Error
      ? err.message
      : typeof errObj?.message === "string"
        ? errObj.message
        : typeof err === "string"
          ? err
          : "";

  const errnoMatch = probeText.match(
    /\b(EACCES|EPERM|ENOSPC|ENOENT|EEXIST|ECONNREFUSED|ETIMEDOUT|EPIPE|EADDRINUSE|EINVAL|EROFS|EBUSY|ELOOP|EXDEV)\b/i,
  );
  if (errnoMatch) return errnoMatch[1].toUpperCase();

  const httpMatch = probeText.match(/\b(?:HTTP|status)[_/\s:=#-]*([45]\d{2})\b/i);
  if (httpMatch) return `HTTP_${httpMatch[1]}`;

  const low = probeText.toLowerCase();
  if (low.includes("timed out") || low.includes("timeout")) return "TIMEOUT";
  if (low.includes("sha-256") || low.includes("sha256") || low.includes("ed25519") || low.includes("signature")) {
    return "VERIFY_FAILED";
  }
  if (low.includes("manifest")) return "MANIFEST_ERROR";
  if (low.includes("disk space") || low.includes("no space")) return "DISK_FULL";
  if (low.includes("permission") || low.includes("denied")) return "PERMISSION_DENIED";
  if (low.includes("unreachable") || low.includes("daemon") || low.includes("ipc") || low.includes("socket")) {
    return "IPC_ERROR";
  }
  if (low.includes("ibus") || low.includes("systemctl")) return "IBUS_SERVICE_ERROR";
  if (low.includes("network") || low.includes("fetch") || low.includes("cdn")) return "NETWORK_ERROR";
  if (low.includes("unsupported")) return "UNSUPPORTED";
  return "RUNTIME_FAULT";
}

function extractSafeTopFrameTag(stack: string): string {
  const frames = extractStackFrameLines(stack);
  const top = frames.find((f) => KB_TRUSTED_PLUGIN_PATH_RE.test(f)) ?? frames[0] ?? "";
  if (!top) return "";
  const locMatch = top.match(/:(\d+):(\d+)\)?\s*$/);
  const lineCol = locMatch ? `${locMatch[1]}:${locMatch[2]}` : "";
  const fnMatch = top.match(/^at\s+([A-Za-z0-9_.$]{1,36})\s+\(/);
  const fnName = fnMatch ? fnMatch[1] : "bundle";
  return lineCol ? `${fnName}@${lineCol}` : fnName !== "bundle" ? fnName : "";
}

export function summarizePluginError(
  source: string,
  err: unknown,
  stackOverride?: string,
): { source: string; message: string } {
  const cleanSource =
    String(source || "plugin")
      .trim()
      .replace(/[^A-Za-z0-9._:-]/g, "_")
      .slice(0, 40) || "plugin";
  const errObj = err && typeof err === "object" ? (err as { name?: unknown; stack?: unknown }) : null;
  const rawName = typeof errObj?.name === "string" ? errObj.name.trim() : "";
  const errCategory = ALLOWED_ERROR_NAMES.has(rawName) ? rawName : "PluginError";
  const code = classifyMachineErrorCode(err);
  const stack =
    typeof stackOverride === "string" && stackOverride
      ? stackOverride
      : typeof errObj?.stack === "string"
        ? errObj.stack
        : "";
  const frameTag = extractSafeTopFrameTag(stack);
  const summary = frameTag
    ? `[KB_ERR] ${errCategory}:${code} (${frameTag})`
    : `[KB_ERR] ${errCategory}:${code}`;
  return {
    source: sliceCodepoints(cleanSource, 40),
    message: sliceCodepoints(summary, 180),
  };
}

const recentFrontendErrors: FrontendErrorEntry[] = [];

export function recordFrontendError(source: string, err: unknown, stackOverride?: string): void {
  const safe = summarizePluginError(source, err, stackOverride);
  recentFrontendErrors.push({
    at: Math.floor(Date.now() / 1000),
    source: safe.source,
    message: safe.message,
  });
  if (recentFrontendErrors.length > 20) {
    recentFrontendErrors.splice(0, recentFrontendErrors.length - 20);
  }
}

export function getRecentFrontendErrors(): FrontendErrorEntry[] {
  return recentFrontendErrors.slice();
}

export function clearRecentFrontendErrorsForTests(): void {
  recentFrontendErrors.length = 0;
}

export interface ErrorEventTargetLike {
  addEventListener(type: string, listener: (ev: unknown) => void): void;
  removeEventListener(type: string, listener: (ev: unknown) => void): void;
}

export function installPluginScopedErrorCollector(
  target: ErrorEventTargetLike | null | undefined = typeof window !== "undefined" ? window : null,
): () => void {
  if (!target || typeof target.addEventListener !== "function") {
    return () => {};
  }
  const onError = (rawEv: unknown) => {
    const ev = rawEv as {
      filename?: string;
      message?: string;
      error?: { message?: string; stack?: string; name?: string };
    } | null;
    if (!ev) return;
    const stack = typeof ev.error?.stack === "string" ? ev.error.stack : "";
    const filename = typeof ev.filename === "string" ? ev.filename : "";
    if (!isPluginScopedErrorEvent({ filename, stack })) {
      return;
    }
    recordFrontendError(
      "window.error",
      ev.error ?? { name: "Error", message: typeof ev.message === "string" ? ev.message : "" },
      stack,
    );
  };

  const onUnhandledRejection = (rawEv: unknown) => {
    const ev = rawEv as {
      reason?: { message?: string; stack?: string; name?: string } | string;
    } | null;
    if (!ev || ev.reason === undefined || ev.reason === null) return;
    const reasonObj = typeof ev.reason === "object" ? ev.reason : null;
    const stack = typeof reasonObj?.stack === "string" ? reasonObj.stack : "";
    if (!isPluginScopedErrorEvent({ stack })) {
      return;
    }
    recordFrontendError("window.unhandledrejection", ev.reason, stack);
  };

  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onUnhandledRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onUnhandledRejection);
  };
}

export interface FrontendProbeProviders {
  getAppearanceSnapshot?: () => AppearanceDiagnosticSnapshot;
  getSwipeSnapshot?: () => {
    watcherActive: boolean;
    knownOskBindings: number;
    activeSwipeBindings: number;
  };
  getSoftTriggerStats?: () => {
    readonly listenerCount: number;
    readonly activeLeaseCount: number;
  };
  hostGlobal?: unknown;
}

let activeProbeProviders: FrontendProbeProviders = {};

export function registerFrontendProbeProviders(providers: FrontendProbeProviders): void {
  activeProbeProviders = providers;
}

export function collectFrontendDiagnosticProbe(
  overrideProviders?: FrontendProbeProviders,
): FrontendDiagnosticProbe {
  const p = overrideProviders ?? activeProbeProviders;
  const hostGlobal = p.hostGlobal ?? globalThis;
  const appSnap: AppearanceDiagnosticSnapshot = p.getAppearanceSnapshot
    ? p.getAppearanceSnapshot()
    : {
        steamUiWindowCount: 0,
        vkmReachable: false,
        vkmShowing: false,
        oskDomPresent: false,
        oskStandardRowsFound: false,
        oskRowCount: 0,
        passiveFocusContract: { tested: false, ok: false, missing: [] },
        trackpadPipelineContract: { tested: false, ok: false, missing: [] },
        safetyFuse: { tripped: false, reason: "" },
      };
  const swipeSnap = p.getSwipeSnapshot
    ? p.getSwipeSnapshot()
    : { watcherActive: false, knownOskBindings: 0, activeSwipeBindings: 0 };
  const trigSnap = p.getSoftTriggerStats
    ? p.getSoftTriggerStats()
    : { listenerCount: 0, activeLeaseCount: 0 };

  return {
    deckyVersion: detectDeckyVersion(hostGlobal),
    steamUiWindowCount: appSnap.steamUiWindowCount,
    vkmReachable: appSnap.vkmReachable,
    vkmShowing: appSnap.vkmShowing,
    oskDomPresent: appSnap.oskDomPresent,
    oskStandardRowsFound: appSnap.oskStandardRowsFound,
    oskRowCount: appSnap.oskRowCount,
    passiveFocusContract: appSnap.passiveFocusContract,
    trackpadPipelineContract: appSnap.trackpadPipelineContract,
    safetyFuse: {
      tripped: Boolean(appSnap.safetyFuse.tripped),
      reason: sliceCodepoints(String(appSnap.safetyFuse.reason || ""), 120),
    },
    softTriggerListeners: trigSnap.listenerCount,
    softTriggerActiveLeases: trigSnap.activeLeaseCount,
    activeSwipeBindings: swipeSnap.activeSwipeBindings,
    knownOskBindings: swipeSnap.knownOskBindings,
    nativeInstallerAvailable: getDeckyBackendInstaller(hostGlobal) !== null,
  };
}

export type OtaInstallOutcome =
  | { kind: "native_handed_off"; version: string; status: UpdateStatusPayload | null }
  | { kind: "direct_installed"; status: UpdateStatusPayload }
  | {
      kind: "manual_zip_staged";
      version: string;
      localZipDisplayPath: string;
      releaseUrl: string;
    }
  | {
      kind: "manual_zip_save_failed";
      version: string;
      error: string;
      releaseUrl: string;
    }
  | { kind: "error"; error: string };

function inspectNativeInstallerRejection(result: unknown): string | null {
  if (result === false) {
    return "Decky native installer returned false";
  }
  if (result && typeof result === "object") {
    const rec = result as Record<string, unknown>;
    if (rec.ok === false || rec.success === false) {
      return typeof rec.error === "string" && rec.error.trim()
        ? rec.error.trim()
        : "Decky native installer rejected package";
    }
    if (typeof rec.error === "string" && rec.error.trim() && rec.ok !== true && rec.success !== true) {
      return rec.error.trim();
    }
  }
  return null;
}

function hasVerifiedSavedZip(payload: NativeInstallHandoff): payload is NativeInstallHandoff & {
  localZipDisplayPath: string;
} {
  if (payload.zipVerified === false || payload.zipSaved === false) {
    return false;
  }
  return typeof payload.localZipDisplayPath === "string" && payload.localZipDisplayPath.trim().length > 0;
}

export async function executeHonestOtaInstallFlow(opts: {
  canDirectInstall: boolean;
  fallbackReleaseUrl?: string;
  installer: DeckyInstallCaller | null;
  prepareNative: (startHandoff?: boolean) => Promise<NativeInstallHandoff>;
  installDirect: () => Promise<UpdateStatusPayload>;
  refreshStatus: () => Promise<UpdateStatusPayload>;
  onError?: (source: string, err: unknown) => void;
}): Promise<OtaInstallOutcome> {
  const {
    canDirectInstall,
    fallbackReleaseUrl = "",
    installer,
    prepareNative,
    installDirect,
    refreshStatus,
    onError,
  } = opts;

  if (installer) {
    const handoff = await prepareNative(true);
    const savedZipOk = hasVerifiedSavedZip(handoff);
    if (!handoff.ok && !savedZipOk) {
      return {
        kind: "error",
        error: handoff.error || handoff.localZipSaveError || "Failed to stage verified update package",
      };
    }
    const handoffUrl = typeof handoff.url === "string" ? handoff.url.trim() : "";
    if (handoff.ok && handoffUrl && handoff.handoffStarted !== false) {
      try {
        const hostResult = await installer(
          "utilities/install_plugin",
          handoffUrl,
          handoff.name || "Keyboard Buddy",
          handoff.version,
          handoff.sha256,
          4,
        );
        const rejectedReason = inspectNativeInstallerRejection(hostResult);
        if (rejectedReason) {
          throw new Error(rejectedReason);
        }
        let refreshed: UpdateStatusPayload | null = null;
        try {
          refreshed = await refreshStatus();
        } catch {
          refreshed = null;
        }
        return {
          kind: "native_handed_off",
          version: handoff.version,
          status: refreshed,
        };
      } catch (deckyErr) {
        onError?.("updater.deckyFallback", deckyErr);
        if (!canDirectInstall) {
          if (savedZipOk) {
            return {
              kind: "manual_zip_staged",
              version: handoff.version,
              localZipDisplayPath: handoff.localZipDisplayPath.trim(),
              releaseUrl: handoff.releaseUrl || fallbackReleaseUrl,
            };
          }
          const errMsg =
            handoff.localZipSaveError ||
            (deckyErr instanceof Error ? deckyErr.message : String(deckyErr));
          return {
            kind: "manual_zip_save_failed",
            version: handoff.version || "",
            error: errMsg,
            releaseUrl: handoff.releaseUrl || fallbackReleaseUrl,
          };
        }
      }
    } else if (!canDirectInstall) {
      if (savedZipOk) {
        return {
          kind: "manual_zip_staged",
          version: handoff.version,
          localZipDisplayPath: handoff.localZipDisplayPath.trim(),
          releaseUrl: handoff.releaseUrl || fallbackReleaseUrl,
        };
      }
      if (handoff.zipVerified) {
        return {
          kind: "manual_zip_save_failed",
          version: handoff.version || "",
          error:
            handoff.localZipSaveError ||
            handoff.error ||
            "Verified ZIP could not be saved to local Downloads folder",
          releaseUrl: handoff.releaseUrl || fallbackReleaseUrl,
        };
      }
      return {
        kind: "error",
        error: handoff.error || "Verified package handoff URL unavailable",
      };
    }
  }

  if (!canDirectInstall) {
    // Do NOT start loopback HTTP server when host lacks native installer support
    const staged = await prepareNative(false);
    if (!staged.ok) {
      return {
        kind: "error",
        error: staged.error || "Failed to stage verified update ZIP",
      };
    }
    if (hasVerifiedSavedZip(staged)) {
      return {
        kind: "manual_zip_staged",
        version: staged.version,
        localZipDisplayPath: staged.localZipDisplayPath.trim(),
        releaseUrl: staged.releaseUrl || fallbackReleaseUrl,
      };
    }
    return {
      kind: "manual_zip_save_failed",
      version: staged.version || "",
      error:
        staged.localZipSaveError ||
        staged.error ||
        "Verified ZIP could not be saved to local Downloads folder",
      releaseUrl: staged.releaseUrl || fallbackReleaseUrl,
    };
  }

  const res = await installDirect();
  if (!res.ok) {
    return {
      kind: "error",
      error: res.error || "Direct plugin update failed",
    };
  }
  return {
    kind: "direct_installed",
    status: res,
  };
}

export function resolveActiveShareUrl(
  share: DiagnosticShareState | null | undefined,
  selectedIp: string | null | undefined,
): string {
  if (!share?.active || share?.stopping || share?.status === "stopping") return "";
  if (selectedIp && Array.isArray(share.candidates)) {
    const matched = share.candidates.find((c) => c.ip === selectedIp && Boolean(c.url));
    if (matched) return matched.url;
  }
  return share.url || "";
}

export function computeRescueScrollTop(
  scrollerScrollTop: number,
  boxTop: number,
  scrollerTop: number,
  topMarginPx = 18,
): number {
  const next = scrollerScrollTop + (boxTop - scrollerTop) - topMarginPx;
  return Math.max(0, Math.round(next));
}

export function canNavigateExternalWebHost(nav: unknown): boolean {
  const fn = (nav as { NavigateToExternalWeb?: unknown } | null | undefined)?.NavigateToExternalWeb;
  return typeof fn === "function";
}

export function openExternalWebHost(url: string, nav: unknown): boolean {
  const clean = typeof url === "string" ? url.trim() : "";
  if (!/^https?:\/\//i.test(clean)) return false;
  const target = nav as { NavigateToExternalWeb?: (targetUrl: string) => void } | null | undefined;
  if (typeof target?.NavigateToExternalWeb === "function") {
    try {
      target.NavigateToExternalWeb(clean);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
