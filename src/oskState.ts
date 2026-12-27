import type { AppearanceConfig, PluginState, ShuangpinSchemeId, VoiceModeId } from "./types";

export interface CandidateWindow {
  entries: string[];
  cursorPos: number;
}

/** Mirrors Steam OSK module 34665 paging math used by the Python IBus bridge. */
export function computeCandidateWindow(candidates: readonly string[], pageNo: number, isLastPage: boolean, highlightedIndex: number, pageSize?: number): CandidateWindow {
  const size = Math.max(1, Math.floor(pageSize || 5));
  if (candidates.length === 0) return { entries: [], cursorPos: 0 };
  const safePage = Math.max(0, Math.floor(pageNo));
  const offset = safePage * size;
  const pageTexts = candidates.slice(0, size);
  const entries = Array.from({ length: offset }, () => "").concat(pageTexts);
  if (!isLastPage && pageTexts.length < size) entries.push(...Array.from({ length: size - pageTexts.length }, () => ""));
  const hi = Math.max(0, Math.min(Math.floor(highlightedIndex), pageTexts.length - 1));
  return { entries, cursorPos: offset + hi };
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "未知";
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatCompactSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)} MB`;
}

export function isValidSha256(value: string): boolean {
  return /^[a-f0-9]{64}$/i.test(value.trim());
}

export function runtimeNeedsUpdate(installed: boolean, installedSha256: string, expectedSha256: string): boolean;
export function runtimeNeedsUpdate(runtime: { installed: boolean; needsUpdate?: boolean; installedSha256?: string; expectedSha256?: string; version?: string; expectedVersion?: string }): boolean;
export function runtimeNeedsUpdate(installedOrRuntime: boolean | { installed: boolean; needsUpdate?: boolean; installedSha256?: string; expectedSha256?: string; version?: string; expectedVersion?: string }, installedSha256 = "", expectedSha256 = ""): boolean {
  if (typeof installedOrRuntime !== "boolean") {
    const runtime = installedOrRuntime;
    if (!runtime.installed || runtime.needsUpdate) return true;
    if (runtime.expectedSha256 && runtime.installedSha256 && runtime.expectedSha256.toLowerCase() !== runtime.installedSha256.toLowerCase()) return true;
    return Boolean(runtime.expectedVersion && runtime.version && runtime.expectedVersion !== runtime.version);
  }
  return !installedOrRuntime || Boolean(expectedSha256 && installedSha256.toLowerCase() !== expectedSha256.toLowerCase());
}

/** True iff librime runtime + primary schema are installed and deployed. */
export function isCoreEngineReady(state?: PluginState | null): boolean {
  return Boolean(
    state?.runtime?.installed &&
      state?.activeRepoId &&
      state?.deployed,
  );
}

/**
 * True iff primary Pinyin schemas, dictionary add-ons, and custom phrases can be configured.
 * Remains true after initialization even when the master Lexicon toggle (`state.enabled`) is temporarily OFF,
 * allowing offline schema switching that takes effect on the next re-enable.
 */
export function canConfigureLexiconAssets(state?: PluginState | null): boolean {
  return isCoreEngineReady(state);
}

/** True iff the Rime Chinese/bilingual IBus engine (`pinyin`) is installed, deployed, and enabled. */
export function isCoreLexiconActive(state?: PluginState | null): boolean {
  return Boolean(state?.enabled && isCoreEngineReady(state));
}

/** Resolves normalized Shuangpin scheme ID (`flypy` default). */
export function resolveShuangpinScheme(state?: PluginState | null): ShuangpinSchemeId {
  const raw = state?.shuangpin?.scheme;
  if (raw === "flypy" || raw === "zrm" || raw === "ms" || raw === "sogou") {
    return raw;
  }
  return "flypy";
}

/** True iff Shuangpin master toggle & scheme can be configured (requires initialized Rime core engine). */
export function canConfigureShuangpin(state?: PluginState | null): boolean {
  return isCoreEngineReady(state);
}

/** True iff Shuangpin input is currently active on the live Rime engine. */
export function isShuangpinEffectivelyActive(state?: PluginState | null): boolean {
  return Boolean(isCoreLexiconActive(state) && state?.shuangpin?.enabled);
}

/** True iff Shuangpin is enabled and keycap mnemonic hints are enabled (auto-off whenever Shuangpin is off). */
export function isShuangpinKeycapHintsEnabled(state?: PluginState | null): boolean {
  return Boolean(state?.shuangpin?.enabled && state?.shuangpin?.keycapHints !== false);
}

/** True iff real-OSK & preview keycaps should display active Shuangpin initial/final mnemonics. */
export function isShuangpinKeycapHintsEffectivelyActive(state?: PluginState | null): boolean {
  return Boolean(isShuangpinEffectivelyActive(state) && isShuangpinKeycapHintsEnabled(state));
}

/** True iff the standalone English 10k swipe lexicon (`xkb:us::eng`) is installed and enabled. */
export function isEnglishSwipeLexiconActive(state?: PluginState | null): boolean {
  if (!state) return false;
  const bundle = state.bundles?.find((b) => b.id === "swipe-en-lexicon");
  const installed = Boolean(bundle?.installed ?? state.swipe?.enLexiconInstalled);
  const enabled = Boolean(bundle?.enabled ?? state.swipe?.enLexiconEnabled);
  return installed && enabled;
}

/**
 * True iff at least one swipe-capable IBus lexicon engine (`pinyin` or `xkb:us::eng`) is currently active.
 * Without an active lexicon engine, SteamOS OSK cannot mount `.Row_IME` candidates for swipe decoding.
 */
export function canEnableSwipeInput(state?: PluginState | null): boolean {
  return isCoreLexiconActive(state) || isEnglishSwipeLexiconActive(state);
}

/** True iff swipe decoding + `.Row_IME` candidate bar is effectively active right now. */
export function isSwipeEffectivelyActive(state?: PluginState | null): boolean {
  return Boolean(state?.swipe?.enabled && canEnableSwipeInput(state));
}

/** True iff the Chinese-only TCN-CTC neural trajectory encoder can be installed or toggled. */
export function canConfigureSwipeCtc(state?: PluginState | null): boolean {
  return isCoreLexiconActive(state) && isSwipeEffectivelyActive(state);
}

/** True iff the TCN-CTC neural trajectory encoder is currently active for Pinyin swiping. */
export function isSwipeCtcEffectivelyActive(state?: PluginState | null): boolean {
  if (!state || !canConfigureSwipeCtc(state)) return false;
  const bundle = state.bundles?.find((b) => b.id === "swipe-ctc-encoder");
  const installed = Boolean(bundle?.installed ?? state.swipe?.ctcEncoderInstalled);
  const enabled = Boolean(bundle?.enabled ?? state.swipe?.ctcEncoderEnabled ?? false);
  return installed && enabled;
}

/** Resolves effective Voice ASR mode (`local` vs `online`) across partial/fresh states. */
export function resolveVoiceMode(state?: PluginState | null): VoiceModeId {
  const voice = state?.voice;
  const offlineBundle = state?.bundles?.find((b) => b.id === "voice-zh-offline");
  const offlineInstalled = Boolean(voice?.offlineInstalled ?? offlineBundle?.installed);
  if (voice?.mode === "online") return "online";
  if (voice?.mode === "local") return "local";
  return offlineInstalled || !voice?.hasApiKey ? "local" : "online";
}

/** True iff online ASR has either an API key or a non-default custom/self-hosted endpoint URL. */
export function isOnlineVoiceConfigured(state?: PluginState | null): boolean {
  const voice = state?.voice;
  if (!voice) return false;
  const base = (voice.baseUrl || "").trim().toLowerCase();
  return Boolean(
    voice.hasApiKey ||
      (base && !base.includes("api.openai.com") && !base.includes("api.elevenlabs.io")),
  );
}

/** True iff the active Voice ASR backend (local 5-stage bundle or online endpoint) is ready to transcribe. */
export function isVoiceEngineReady(state?: PluginState | null): boolean {
  if (!state?.voice) return false;
  const offlineBundle = state.bundles?.find((b) => b.id === "voice-zh-offline");
  const offlineInstalled = Boolean(state.voice.offlineInstalled ?? offlineBundle?.installed);
  return resolveVoiceMode(state) === "local" ? offlineInstalled : isOnlineVoiceConfigured(state);
}

/** True iff Voice ASR is both engine-ready and enabled (prevents phantom-ON hooks on unconfigured installs). */
export function isVoiceEffectivelyActive(state?: PluginState | null): boolean {
  return Boolean(isVoiceEngineReady(state) && (state?.voice?.enabled ?? true));
}

export interface AppearanceBlockLocks {
  masterLocked: boolean;
  floatingGroupLocked: boolean;
  directTrackpadGroupLocked: boolean;
  wallpaperGroupLocked: boolean;
}

/** Computes whole-block lock flags for Appearance & Trackpad Studio sub-trees. */
export function resolveAppearanceLocks(cfg?: Partial<AppearanceConfig> | null): AppearanceBlockLocks {
  const enabled = cfg?.enabled !== false;
  const floating = Boolean(cfg?.floating);
  const directPad = cfg?.trackpadDirectEnabled ?? true;
  const hasWallpaper = Boolean(cfg?.wallpaperId);
  return {
    masterLocked: !enabled,
    floatingGroupLocked: !enabled || !floating,
    directTrackpadGroupLocked: !enabled || !directPad,
    wallpaperGroupLocked: !enabled || !hasWallpaper,
  };
}

export type UninstallableAssetId =
  | "voice-zh-offline"
  | "swipe-ctc-encoder"
  | "swipe-en-lexicon"
  | "rime-core"
  | "rime-runtime-only";

export interface AssetUninstallPlan {
  readonly assetId: UninstallableAssetId;
  readonly installed: boolean;
  readonly cascadeKeys: readonly (
    | "storageAssetVoiceCascadePause"
    | "storageAssetVoiceCascadeOnlineReady"
    | "storageAssetVoiceCascadeKeepOnline"
    | "storageAssetCtcCascadeFallback"
    | "storageAssetEnSwipeCascadeDisableAll"
    | "storageAssetEnSwipeCascadeKeepZh"
    | "storageAssetRimeCoreCascadeBase"
    | "storageAssetRimeCoreCascadeCtcOff"
    | "storageAssetRimeCoreCascadeSwipeOff"
    | "storageAssetRimeCoreCascadeKeepEnSwipe"
    | "storageAssetRimeRuntimeOnlyCascadeBase"
  )[];
}

/** Computes whether an uninstallable heavy asset is installed and the exact localized cascade keys shown in confirmDestructive. */
export function computeAssetUninstallPlan(
  state: PluginState | null | undefined,
  assetId: UninstallableAssetId,
): AssetUninstallPlan {
  const bundles = state?.bundles || [];
  const voiceBundle = bundles.find((b) => b.id === "voice-zh-offline");
  const ctcBundle = bundles.find((b) => b.id === "swipe-ctc-encoder");
  const enBundle = bundles.find((b) => b.id === "swipe-en-lexicon");

  if (assetId === "voice-zh-offline") {
    const installed = Boolean(state?.voice?.offlineInstalled ?? voiceBundle?.installed);
    const mode = resolveVoiceMode(state);
    const onlineReady = isOnlineVoiceConfigured(state);
    const key =
      mode === "local"
        ? onlineReady
          ? "storageAssetVoiceCascadeOnlineReady"
          : "storageAssetVoiceCascadePause"
        : "storageAssetVoiceCascadeKeepOnline";
    return { assetId, installed, cascadeKeys: [key] };
  }

  if (assetId === "swipe-ctc-encoder") {
    const installed = Boolean(ctcBundle?.installed ?? state?.swipe?.ctcEncoderInstalled);
    return {
      assetId,
      installed,
      cascadeKeys: ["storageAssetCtcCascadeFallback"],
    };
  }

  if (assetId === "swipe-en-lexicon") {
    const installed = Boolean(enBundle?.installed ?? state?.swipe?.enLexiconInstalled);
    const rimeActive = isCoreLexiconActive(state);
    return {
      assetId,
      installed,
      cascadeKeys: [
        rimeActive ? "storageAssetEnSwipeCascadeKeepZh" : "storageAssetEnSwipeCascadeDisableAll",
      ],
    };
  }

  const ctcPrefOn = Boolean(
    (ctcBundle?.installed ?? state?.swipe?.ctcEncoderInstalled) &&
      (ctcBundle?.enabled ?? state?.swipe?.ctcEncoderEnabled),
  );

  if (assetId === "rime-runtime-only") {
    const installed = Boolean(state?.runtime?.installed);
    const enActive = isEnglishSwipeLexiconActive(state);
    return {
      assetId,
      installed,
      cascadeKeys: [
        "storageAssetRimeRuntimeOnlyCascadeBase",
        ...(ctcPrefOn ? (["storageAssetRimeCoreCascadeCtcOff"] as const) : []),
        enActive ? "storageAssetRimeCoreCascadeKeepEnSwipe" : "storageAssetRimeCoreCascadeSwipeOff",
      ],
    };
  }

  const anyRepoInstalled = Boolean(state?.repositories?.some((r) => r.installed));
  const installed = Boolean(state?.runtime?.installed || anyRepoInstalled || state?.deployed);
  const enActive = isEnglishSwipeLexiconActive(state);
  return {
    assetId: "rime-core",
    installed,
    cascadeKeys: [
      "storageAssetRimeCoreCascadeBase",
      ...(ctcPrefOn ? (["storageAssetRimeCoreCascadeCtcOff"] as const) : []),
      enActive ? "storageAssetRimeCoreCascadeKeepEnSwipe" : "storageAssetRimeCoreCascadeSwipeOff",
    ],
  };
}
