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

export const WANXIANG_GRAM_BUNDLE_ID = "rime-wanxiang-gram";

/** True iff the plugin-managed Wanxiang LTS Chinese grammar bundle is installed. */
export function isWanxiangGramInstalled(state: PluginState | null | undefined): boolean {
  return Boolean(state?.bundles?.find((b) => b.id === WANXIANG_GRAM_BUNDLE_ID)?.installed);
}

/** True iff Wanxiang 3-gram contextual sentence enhancement is effectively active on the live Rime engine. */
export function isWanxiangGramEffectivelyActive(state: PluginState | null | undefined): boolean {
  if (!isCoreLexiconActive(state)) return false;
  const gramBundle = state?.bundles?.find((b) => b.id === WANXIANG_GRAM_BUNDLE_ID);
  if (gramBundle?.installed) {
    return Boolean(gramBundle.enabled);
  }
  return Boolean(state?.unmanagedWanxiangGram === true && state?.activeRepoId === "rime-wanxiang");
}

/**
 * True iff a background task message specifically targets the Wanxiang LTS grammar model
 * (must NEVER match primary schema repository tasks like "万象拼音（Rime Wanxiang）").
 */
export function isWanxiangGramTaskMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("rime-wanxiang-gram") ||
    lower.includes("wanxiang-lts") ||
    lower.includes(".gram") ||
    lower.includes("grammar model") ||
    message.includes("语法模型")
  );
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
  return offlineInstalled || !isOnlineVoiceConfigured(state) ? "local" : "online";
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
  | "rime-wanxiang-gram"
  | "swipe-ctc-encoder"
  | "swipe-en-lexicon"
  | "rime-core"
  | "rime-runtime-only";

export type AssetCascadeMessageKey =
  | "storageAssetVoiceCascadePause"
  | "storageAssetVoiceCascadeOnlineReady"
  | "storageAssetVoiceCascadeKeepOnline"
  | "storageAssetGramCascadeRebuild"
  | "storageAssetGramCascadeIdle"
  | "storageAssetCtcCascadeFallback"
  | "storageAssetEnSwipeCascadeDisableAll"
  | "storageAssetEnSwipeCascadeKeepZh"
  | "storageAssetRimeCoreCascadeBase"
  | "storageAssetRimeCoreCascadeGramOff"
  | "storageAssetRimeCoreCascadeCtcOff"
  | "storageAssetRimeCoreCascadeSwipeOff"
  | "storageAssetRimeCoreCascadeKeepEnSwipe"
  | "storageAssetRimeCoreCascadeEnSwipeReady"
  | "storageAssetRimeCoreRemoveIbusFullFallback"
  | "storageAssetRimeCoreRemoveIbusKeepEn"
  | "storageAssetRimeRuntimeOnlyCascadeBase"
  | "storageRepoPrimaryCascadeBase";

export interface AssetUninstallPlan {
  readonly assetId: UninstallableAssetId;
  readonly installed: boolean;
  readonly hasResidue: boolean;
  readonly effectivelyActive: boolean;
  readonly displayBytes: number;
  readonly cascadeKeys: readonly AssetCascadeMessageKey[];
}

const UNPACKED_FALLBACK_BYTES: Record<string, number> = {
  "voice-zh-offline": 488626535,
  "rime-wanxiang-gram": 384020000,
  "swipe-ctc-encoder": 4210688,
  "swipe-en-lexicon": 244736,
};

function resolveBundleDisplayBytes(
  bundle: { diskBytes?: number; unpackedSize?: number } | undefined,
  installed: boolean,
  hasResidue: boolean,
  fallbackId: string,
): number {
  if (typeof bundle?.diskBytes === "number" && bundle.diskBytes > 0) {
    return bundle.diskBytes;
  }
  // Empty incomplete residue directory (0 bytes on disk) MUST report 0, never full unpacked bundle size!
  if (hasResidue && !installed) {
    return 0;
  }
  if (installed) {
    if (typeof bundle?.unpackedSize === "number" && bundle.unpackedSize > 0) {
      return bundle.unpackedSize;
    }
    return UNPACKED_FALLBACK_BYTES[fallbackId] || 0;
  }
  return 0;
}

function buildRimeSharedTailKeys(state: PluginState | null | undefined): {
  gramPrefOn: boolean;
  ctcPrefOn: boolean;
  swipeTailKey: AssetCascadeMessageKey;
  ibusLineKey: AssetCascadeMessageKey;
  tailKeys: readonly AssetCascadeMessageKey[];
} {
  const gramBundle = (state?.bundles || []).find((b) => b.id === WANXIANG_GRAM_BUNDLE_ID);
  const gramPrefOn = Boolean(gramBundle?.installed && gramBundle?.enabled);
  const ctcBundle = (state?.bundles || []).find((b) => b.id === "swipe-ctc-encoder");
  const ctcPrefOn = Boolean(
    (ctcBundle?.installed ?? state?.swipe?.ctcEncoderInstalled) &&
      (ctcBundle?.enabled ?? state?.swipe?.ctcEncoderEnabled),
  );
  const enLexActive = isEnglishSwipeLexiconActive(state);
  const swipePrefOn = Boolean(state?.swipe?.enabled);
  const enSwipeRunning = enLexActive && swipePrefOn;

  const swipeTailKey: AssetCascadeMessageKey = !enLexActive
    ? "storageAssetRimeCoreCascadeSwipeOff"
    : enSwipeRunning
      ? "storageAssetRimeCoreCascadeKeepEnSwipe"
      : "storageAssetRimeCoreCascadeEnSwipeReady";

  const ibusLineKey: AssetCascadeMessageKey = enSwipeRunning
    ? "storageAssetRimeCoreRemoveIbusKeepEn"
    : "storageAssetRimeCoreRemoveIbusFullFallback";

  const tailKeys: readonly AssetCascadeMessageKey[] = [
    ...(gramPrefOn ? (["storageAssetRimeCoreCascadeGramOff"] as const) : []),
    ...(ctcPrefOn ? (["storageAssetRimeCoreCascadeCtcOff"] as const) : []),
    swipeTailKey,
    ibusLineKey,
  ];

  return { gramPrefOn, ctcPrefOn, swipeTailKey, ibusLineKey, tailKeys };
}

/** Dedicated cascade plan when uninstalling the currently selected primary Rime schema repository. */
export function computePrimaryRepoUninstallCascadeKeys(
  state: PluginState | null | undefined,
): readonly AssetCascadeMessageKey[] {
  const { tailKeys } = buildRimeSharedTailKeys(state);
  return [
    "storageRepoPrimaryCascadeBase",
    ...tailKeys,
  ];
}

/** Computes install/residue state, accurate local disk size, active highlight, and localized cascade keys for confirmDestructive. */
export function computeAssetUninstallPlan(
  state: PluginState | null | undefined,
  assetId: UninstallableAssetId,
): AssetUninstallPlan {
  const bundles = state?.bundles || [];
  const voiceBundle = bundles.find((b) => b.id === "voice-zh-offline");
  const gramBundle = bundles.find((b) => b.id === WANXIANG_GRAM_BUNDLE_ID);
  const ctcBundle = bundles.find((b) => b.id === "swipe-ctc-encoder");
  const enBundle = bundles.find((b) => b.id === "swipe-en-lexicon");

  if (assetId === "voice-zh-offline") {
    const installed = Boolean(state?.voice?.offlineInstalled ?? voiceBundle?.installed);
    const hasResidue = Boolean(!installed && voiceBundle?.hasResidue);
    const mode = resolveVoiceMode(state);
    const onlineReady = isOnlineVoiceConfigured(state);
    const effectivelyActive = Boolean(mode === "local" && isVoiceEffectivelyActive(state));
    const displayBytes = resolveBundleDisplayBytes(voiceBundle, installed, hasResidue, "voice-zh-offline");
    const key: AssetCascadeMessageKey =
      mode === "local"
        ? onlineReady
          ? "storageAssetVoiceCascadeOnlineReady"
          : "storageAssetVoiceCascadePause"
        : "storageAssetVoiceCascadeKeepOnline";
    return { assetId, installed, hasResidue, effectivelyActive, displayBytes, cascadeKeys: [key] };
  }

  if (assetId === WANXIANG_GRAM_BUNDLE_ID) {
    const installed = Boolean(gramBundle?.installed);
    const hasResidue = Boolean(!installed && gramBundle?.hasResidue);
    const effectivelyActive = Boolean(installed && gramBundle?.enabled && isCoreLexiconActive(state));
    const displayBytes = resolveBundleDisplayBytes(gramBundle, installed, hasResidue, WANXIANG_GRAM_BUNDLE_ID);
    const cascadeKeys: readonly AssetCascadeMessageKey[] = [
      installed && gramBundle?.enabled && (state?.activeRepoId || state?.deployed)
        ? "storageAssetGramCascadeRebuild"
        : "storageAssetGramCascadeIdle",
    ];
    return {
      assetId,
      installed,
      hasResidue,
      effectivelyActive,
      displayBytes,
      cascadeKeys,
    };
  }

  if (assetId === "swipe-ctc-encoder") {
    const installed = Boolean(ctcBundle?.installed ?? state?.swipe?.ctcEncoderInstalled);
    const hasResidue = Boolean(!installed && ctcBundle?.hasResidue);
    const effectivelyActive = isSwipeCtcEffectivelyActive(state);
    const displayBytes = resolveBundleDisplayBytes(ctcBundle, installed, hasResidue, "swipe-ctc-encoder");
    return {
      assetId,
      installed,
      hasResidue,
      effectivelyActive,
      displayBytes,
      cascadeKeys: ["storageAssetCtcCascadeFallback"],
    };
  }

  if (assetId === "swipe-en-lexicon") {
    const installed = Boolean(enBundle?.installed ?? state?.swipe?.enLexiconInstalled);
    const hasResidue = Boolean(!installed && enBundle?.hasResidue);
    const effectivelyActive = isEnglishSwipeLexiconActive(state);
    const rimeActive = isCoreLexiconActive(state);
    const displayBytes = resolveBundleDisplayBytes(enBundle, installed, hasResidue, "swipe-en-lexicon");
    return {
      assetId,
      installed,
      hasResidue,
      effectivelyActive,
      displayBytes,
      cascadeKeys: [
        rimeActive ? "storageAssetEnSwipeCascadeKeepZh" : "storageAssetEnSwipeCascadeDisableAll",
      ],
    };
  }

  const { tailKeys } = buildRimeSharedTailKeys(state);

  if (assetId === "rime-runtime-only") {
    const installed = Boolean(state?.runtime?.installed);
    const hasResidue = Boolean(!installed && state?.runtime?.hasResidue);
    const displayBytes = state?.runtime?.diskBytes || 0;
    return {
      assetId,
      installed,
      hasResidue,
      effectivelyActive: isCoreLexiconActive(state),
      displayBytes,
      cascadeKeys: [
        "storageAssetRimeRuntimeOnlyCascadeBase",
        ...tailKeys,
      ],
    };
  }

  const repos = state?.repositories || [];
  const anyRepoInstalled = repos.some((r) => r.installed);
  const anyRepoResidue = repos.some((r) => r.hasResidue);
  const installed = Boolean(state?.runtime?.installed || anyRepoInstalled || state?.deployed);
  const hasResidue = Boolean(!installed && (state?.runtime?.hasResidue || anyRepoResidue));
  const repoBytes = repos.reduce((acc, r) => acc + (r.diskBytes || 0), 0);
  const displayBytes = (state?.runtime?.diskBytes || 0) + repoBytes;

  return {
    assetId: "rime-core",
    installed,
    hasResidue,
    effectivelyActive: isCoreLexiconActive(state),
    displayBytes,
    cascadeKeys: [
      "storageAssetRimeCoreCascadeBase",
      ...tailKeys,
    ],
  };
}
