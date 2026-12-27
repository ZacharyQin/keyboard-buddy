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

function sliceCodepoints(text: string, maxChars: number): string {
  if (!text) return "";
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, maxChars).join("");
}

const PLUGIN_SCOPE_MARKERS = [
  "keyboard-buddy",
  "keyboard%20buddy",
  "keyboard buddy",
  "oskappearancecontroller",
  "inputcoordinator",
  "voicecontroller",
  "laninputcontroller",
  "spacecursorcontroller",
];

const THIRD_PARTY_OR_STORE_DENY = [
  "store.steampowered.com",
  "steamcommunity.com",
  "checkout.steampowered.com",
];

export function isPluginScopedErrorEvent(info: {
  filename?: string;
  stack?: string;
  message?: string;
}): boolean {
  const fileLow = String(info.filename || "").toLowerCase();
  const stackLow = String(info.stack || "").toLowerCase();
  const combined = `${fileLow}\n${stackLow}`;
  if (!combined.trim()) {
    return false;
  }
  for (const denied of THIRD_PARTY_OR_STORE_DENY) {
    if (combined.includes(denied)) {
      return false;
    }
  }
  if (
    combined.includes("/plugins/") &&
    !combined.includes("keyboard-buddy") &&
    !combined.includes("keyboard%20buddy") &&
    !combined.includes("keyboard buddy")
  ) {
    return false;
  }
  return PLUGIN_SCOPE_MARKERS.some((marker) => combined.includes(marker));
}

const recentFrontendErrors: FrontendErrorEntry[] = [];

export function recordFrontendError(source: string, err: unknown): void {
  const rawMsg =
    err instanceof Error
      ? err.message || err.name
      : typeof err === "string"
        ? err
        : String(err || "Unknown error");
  recentFrontendErrors.push({
    at: Math.floor(Date.now() / 1000),
    source: sliceCodepoints(String(source || "plugin"), 40),
    message: sliceCodepoints(rawMsg, 180),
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
    const message =
      typeof ev.error?.message === "string" && ev.error.message
        ? ev.error.message
        : typeof ev.message === "string"
          ? ev.message
          : "";
    if (!isPluginScopedErrorEvent({ filename, stack, message })) {
      return;
    }
    recordFrontendError("window.error", message || ev.error?.name || "Plugin runtime error");
  };

  const onUnhandledRejection = (rawEv: unknown) => {
    const ev = rawEv as {
      reason?: { message?: string; stack?: string; name?: string } | string;
    } | null;
    if (!ev || ev.reason === undefined || ev.reason === null) return;
    const reasonObj = typeof ev.reason === "object" ? ev.reason : null;
    const stack = typeof reasonObj?.stack === "string" ? reasonObj.stack : "";
    const message =
      typeof reasonObj?.message === "string"
        ? reasonObj.message
        : typeof ev.reason === "string"
          ? ev.reason
          : "";
    if (!isPluginScopedErrorEvent({ stack, message })) {
      return;
    }
    recordFrontendError("window.unhandledrejection", message || reasonObj?.name || "Unhandled plugin rejection");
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
  | { kind: "error"; error: string };

export async function executeHonestOtaInstallFlow(opts: {
  canDirectInstall: boolean;
  fallbackReleaseUrl?: string;
  installer: DeckyInstallCaller | null;
  prepareNative: () => Promise<NativeInstallHandoff>;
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
    const handoff = await prepareNative();
    if (!handoff.ok && !handoff.localZipDisplayPath) {
      return {
        kind: "error",
        error: handoff.error || "Failed to stage verified update package",
      };
    }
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
          if (handoff.localZipDisplayPath) {
            return {
              kind: "manual_zip_staged",
              version: handoff.version,
              localZipDisplayPath: handoff.localZipDisplayPath,
              releaseUrl: handoff.releaseUrl || fallbackReleaseUrl,
            };
          }
          return {
            kind: "error",
            error: deckyErr instanceof Error ? deckyErr.message : String(deckyErr),
          };
        }
      }
    } else if (!canDirectInstall) {
      if (handoff.localZipDisplayPath) {
        return {
          kind: "manual_zip_staged",
          version: handoff.version,
          localZipDisplayPath: handoff.localZipDisplayPath,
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
    const staged = await prepareNative();
    if (staged.localZipDisplayPath || staged.ok) {
      return {
        kind: "manual_zip_staged",
        version: staged.version,
        localZipDisplayPath: staged.localZipDisplayPath || "",
        releaseUrl: staged.releaseUrl || fallbackReleaseUrl,
      };
    }
    return {
      kind: "error",
      error: staged.error || "Failed to stage verified update ZIP",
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
  if (!share?.active) return "";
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
