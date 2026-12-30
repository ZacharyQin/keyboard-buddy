import type {
  AppearanceDiagnosticSnapshot,
} from "./appearance/OskAppearanceController.ts";
import {
  classifyDiagnosticErrorCategory,
  classifyDiagnosticErrorCode,
  validateStructuredSafetyFuseReason,
} from "./osk-core/safety-contract.ts";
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

const KB_BUNDLE_PATHNAME_RE =
  /^\/plugins\/(?:keyboard-buddy|keyboard%20buddy|keyboard buddy)\/(?:(?:dist\/)?index\.m?js|src\/[A-Za-z0-9_./-]+\.[tj]sx?)$/i;

const ANY_PLUGIN_PATH_RE = /(?:^|\/)plugins\/[^/\s?#]+(?:\/|$)/i;

const THIRD_PARTY_OR_STORE_DENY = [
  "store.steampowered.com",
  "steamcommunity.com",
  "checkout.steampowered.com",
];

function isTrustedLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === "127.0.0.1" ||
    h === "localhost" ||
    h === "::1" ||
    h === "[::1]" ||
    h === "steamloopback.host" ||
    h.endsWith(".steamloopback.host")
  );
}

function extractFrameUrlCandidate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // V8 frame: `at Symbol (url:line:col)` or `at url:line:col`
  const parenMatch = trimmed.match(/\(([^()\s]+)\)\s*$/);
  let token = parenMatch ? parenMatch[1] : "";
  if (!token) {
    const atMatch = trimmed.match(/^at\s+(\S+)$/i);
    if (atMatch) {
      token = atMatch[1];
    } else if (trimmed.includes("@")) {
      token = trimmed.slice(trimmed.indexOf("@") + 1);
    } else {
      token = trimmed;
    }
  }
  // Strip trailing `:line:col` (preserving IPv6 brackets / ports before pathname)
  return token.replace(/:\d+:\d+$/, "");
}

/**
 * B-04: Parses full URL and validates BOTH trusted SteamUI/Decky loopback protocol+host
 * AND Keyboard Buddy's exact plugin bundle pathname (ignoring query strings and hashes).
 */
export function isTrustedKeyboardBuddyScriptUrl(rawInput: string): boolean {
  const candidate = extractFrameUrlCandidate(rawInput);
  if (!candidate) return false;
  try {
    let parsed: URL;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
      parsed = new URL(candidate);
      const proto = parsed.protocol.toLowerCase();
      if (proto === "http:" || proto === "https:") {
        if (!isTrustedLoopbackHost(parsed.hostname)) {
          return false;
        }
      } else if (proto !== "webpack:" && proto !== "decky:") {
        return false;
      }
    } else if (candidate.startsWith("/")) {
      parsed = new URL(candidate, "https://steamloopback.host");
    } else {
      return false;
    }
    return KB_BUNDLE_PATHNAME_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

function extractStackFrameLines(rawStack: string): string[] {
  if (!rawStack) return [];
  const frames: string[] = [];
  for (const line of rawStack.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^at\s+\S+/i.test(trimmed) || /^[^\s@]*@\S+:\d+:\d+$/.test(trimmed)) {
      frames.push(trimmed);
    }
  }
  return frames;
}

function frameHasExplicitOriginOrPath(frame: string): boolean {
  const cand = extractFrameUrlCandidate(frame);
  return (
    cand.startsWith("/") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cand) ||
    ANY_PLUGIN_PATH_RE.test(cand)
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

  const fileTrusted = filename ? isTrustedKeyboardBuddyScriptUrl(filename) : false;
  if (filename && frameHasExplicitOriginOrPath(filename) && !fileTrusted) {
    return false;
  }

  const topConcreteFrame =
    frames.find((f) => !/\(<anonymous>\)|native code/i.test(f)) ?? frames[0] ?? "";

  if (topConcreteFrame) {
    if (frameHasExplicitOriginOrPath(topConcreteFrame)) {
      return isTrustedKeyboardBuddyScriptUrl(topConcreteFrame);
    }
    const relCand = extractFrameUrlCandidate(topConcreteFrame);
    const isRelativeBundleFile = /^(?:\.\/)?(?:dist\/)?index\.m?js$/i.test(relCand);
    return Boolean(isRelativeBundleFile && fileTrusted);
  }

  return fileTrusted;
}

const ALLOWED_DIAG_FRAME_SYMBOLS = new Set<string>([
  "bundle",
  "reconcileAll",
  "OskAppearanceController.reconcileAll",
  "OskAppearanceController",
  "InputCoordinator.decode",
  "InputCoordinator.commit",
  "InputCoordinator.run",
  "InputCoordinator",
  "VoiceController",
  "LanInputController",
  "SpaceCursorController",
  "UpdatePanel",
  "DiagnosticsPanel",
  "StorageUsagePanel",
  "LicensesPage",
  "ManagerPage",
]);

const ALLOWED_FE_SOURCE_PREFIXES = [
  "window.error",
  "window.unhandledrejection",
  "updater.",
  "storage.",
  "diag.",
  "voice.",
  "swipe.",
  "lexicon.",
  "appearance.",
  "lan.",
  "cursor.",
  "osk.",
  "plugin",
];

function sanitizeFrontendSourceTag(rawSource: string): string {
  const s = String(rawSource || "plugin")
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, 40);
  if (!s) return "plugin";
  const ok = ALLOWED_FE_SOURCE_PREFIXES.some(
    (pref) =>
      s === pref ||
      (pref.endsWith(".") && s.startsWith(pref)) ||
      (pref === "plugin" && s.startsWith("plugin.")),
  );
  return ok ? s : "plugin.external";
}

function extractSafeTopFrameTag(stack: string): string {
  const frames = extractStackFrameLines(stack);
  const top =
    frames.find((f) => isTrustedKeyboardBuddyScriptUrl(f)) ?? frames[0] ?? "";
  if (!top) return "";
  const locMatch = top.match(/:(\d{1,6}):(\d{1,6})\)?\s*$/);
  if (!locMatch) return "";
  const lineCol = `${locMatch[1]}:${locMatch[2]}`;
  const fnMatch = top.match(/^at\s+([A-Za-z0-9_.]{1,40})\s+\(/);
  const rawFn = fnMatch ? fnMatch[1] : "bundle";
  const safeFn = ALLOWED_DIAG_FRAME_SYMBOLS.has(rawFn) ? rawFn : "bundle";
  return `${safeFn}@${lineCol}`;
}

export function summarizePluginError(
  source: string,
  err: unknown,
  stackOverride?: string,
): { source: string; message: string } {
  const cleanSource = sanitizeFrontendSourceTag(source);
  const errCategory = classifyDiagnosticErrorCategory(err);
  const code = classifyDiagnosticErrorCode(err);
  const errObj = err && typeof err === "object" ? (err as { stack?: unknown }) : null;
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

  const fuseTripped = Boolean(appSnap.safetyFuse.tripped);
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
      tripped: fuseTripped,
      reason: validateStructuredSafetyFuseReason(fuseTripped, String(appSnap.safetyFuse.reason || "")),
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
      kind: "host_rejected";
      version: string;
      error: string;
      releaseUrl: string;
    }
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

function combineHandoffErrors(primary?: string, saveErr?: string, fallback = "Failed to stage verified update package"): string {
  const p = typeof primary === "string" ? primary.trim() : "";
  const s = typeof saveErr === "string" ? saveErr.trim() : "";
  if (p && s && !p.includes(s)) return `${p}; ${s}`;
  return p || s || fallback;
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
    const effectiveReleaseUrl = handoff.releaseUrl || fallbackReleaseUrl;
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
          onError?.("updater.hostRejected", new Error(rejectedReason));
          return {
            kind: "host_rejected",
            version: handoff.version || "",
            error: rejectedReason,
            releaseUrl: effectiveReleaseUrl,
          };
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
        onError?.("updater.hostRejected", deckyErr);
        const errMsg = deckyErr instanceof Error ? deckyErr.message : String(deckyErr);
        return {
          kind: "host_rejected",
          version: handoff.version || "",
          error: errMsg || "Decky native installer cancelled or failed",
          releaseUrl: effectiveReleaseUrl,
        };
      }
    }

    if (savedZipOk) {
      return {
        kind: "manual_zip_staged",
        version: handoff.version,
        localZipDisplayPath: handoff.localZipDisplayPath.trim(),
        releaseUrl: effectiveReleaseUrl,
      };
    }
    if (handoff.zipVerified || handoff.localZipSaveError) {
      return {
        kind: "manual_zip_save_failed",
        version: handoff.version || "",
        error: combineHandoffErrors(
          handoff.localZipSaveError,
          handoff.error,
          "Verified ZIP could not be saved or handed off locally",
        ),
        releaseUrl: effectiveReleaseUrl,
      };
    }
    if (!canDirectInstall) {
      return {
        kind: "error",
        error: combineHandoffErrors(handoff.error, handoff.localZipSaveError),
      };
    }
  }

  if (!canDirectInstall) {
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
  focusBottom?: number,
  visibleBottomLimit?: number,
  bottomClearancePx = 18,
): number {
  let next = scrollerScrollTop + (boxTop - scrollerTop) - topMarginPx;
  if (
    typeof focusBottom === "number" &&
    typeof visibleBottomLimit === "number" &&
    Number.isFinite(focusBottom) &&
    Number.isFinite(visibleBottomLimit)
  ) {
    const projectedFocusBottom = focusBottom - (next - scrollerScrollTop);
    const maxAllowedBottom = visibleBottomLimit - bottomClearancePx;
    if (projectedFocusBottom > maxAllowedBottom) {
      next += projectedFocusBottom - maxAllowedBottom;
    }
  }
  return Math.max(0, Math.round(next));
}

export function computeAdaptiveRescueLiftPad(
  targetScrollTop: number,
  naturalScrollHeight: number,
  clientHeight: number,
  isInputFocused = true,
  maxPadPx = 340,
): number {
  if (!isInputFocused) return 0;
  const naturalMaxScroll = Math.max(0, naturalScrollHeight - clientHeight);
  const needed = Math.ceil(targetScrollTop - naturalMaxScroll + 16);
  if (!Number.isFinite(needed) || needed <= 0) return 0;
  return Math.min(maxPadPx, needed);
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
