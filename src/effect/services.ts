import { Context, Effect, Exit, Scope } from "effect";
import type {
  AppearanceConfig,
  LicenseDocumentPage, LicenseInfo,
  PhraseItem,
  PluginState,
  PreviewResult,
  ShuangpinConfigPatch,
  SwipeDecodeResult,
  SwipeInjectResult,
  CursorConfigPatch,
  DownloadRegionMode,
  LanInputActionEvent,
  LanInputSessionState,
  VoiceConfigPatch,
  VoiceInputContext,
  VoiceStateEvent,
  VoiceTestResult,
  WallpaperDataPayload,
} from "../types.ts";
import {
  installSafeCallbackInterceptor,
  type OskSafetyFuse,
  probePassiveFocusContract,
  type SafeDispatchHandler,
  type SafeInterceptorHandle,
} from "../osk-core/safety-contract.ts";
import { KbRpcError } from "./errors.ts";

export type SoftTriggerSide = "left" | "right";
export type SoftTriggerListener = (side: SoftTriggerSide, isDown: boolean) => void;
export type VoiceStateListener = (event: VoiceStateEvent) => void;
export type LanInputStateListener = (state: LanInputSessionState) => void;
export type LanInputActionListener = (event: LanInputActionEvent) => void;
export type LanConfigListener = (state: PluginState) => void;

export interface TriggerWatchStatus {
  readonly ok: boolean;
  readonly active: boolean;
  readonly thresholdPct: number;
  readonly device: string | null;
}

export interface KbRpcService {
  readonly getState: () => Effect.Effect<PluginState, KbRpcError>;
  readonly setEnabled: (enabled: boolean) => Effect.Effect<PluginState, KbRpcError>;
  readonly setCdnBaseUrl: (url: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly setDownloadRegion: (region: DownloadRegionMode) => Effect.Effect<PluginState, KbRpcError>;
  readonly installRuntime: (customUrl?: string, customSha256?: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly importLocalRuntime: (archivePath: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly removeRuntimeBundle: () => Effect.Effect<PluginState, KbRpcError>;
  readonly removeRimeCoreAssets?: () => Effect.Effect<PluginState, KbRpcError>;
  readonly installAndActivateRepo: (repoId: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly activateRepo: (repoId: string, enabled?: boolean) => Effect.Effect<PluginState, KbRpcError>;
  readonly updateRepo?: (repoId: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly uninstallRepo: (repoId: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly redeployRime: () => Effect.Effect<PluginState, KbRpcError>;
  readonly setShuangpinConfig?: (patch: ShuangpinConfigPatch) => Effect.Effect<PluginState, KbRpcError>;
  readonly getCustomPhrases: () => Effect.Effect<PhraseItem[], KbRpcError>;
  readonly saveCustomPhrase: (word: string, code: string, weight?: number) => Effect.Effect<PhraseItem[], KbRpcError>;
  readonly removeCustomPhrase: (word: string, code: string) => Effect.Effect<PhraseItem[], KbRpcError>;
  readonly previewCandidates: (pinyin: string, traditional?: boolean, schemaId?: string) => Effect.Effect<PreviewResult, KbRpcError>;
  readonly getLicenses: () => Effect.Effect<LicenseInfo, KbRpcError>;
  readonly getLicenseDocument?: (docId: string, offset?: number, limit?: number) => Effect.Effect<LicenseDocumentPage, KbRpcError>;
  readonly setSwipeConfig: (
    enabled: boolean,
    touchEnabled?: boolean,
    padsEnabled?: boolean,
    trailEnabled?: boolean,
    enLexiconEnabled?: boolean,
    traceRecordingEnabled?: boolean | null,
  ) => Effect.Effect<PluginState, KbRpcError>;
  readonly setSwipeTraceRecording: (enabled: boolean) => Effect.Effect<PluginState, KbRpcError>;
  readonly clearSwipeTraces: () => Effect.Effect<PluginState, KbRpcError>;
  readonly installBundle: (bundleId: string, customUrl?: string, customSha256?: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly importLocalBundle: (bundleId: string, archivePath: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly removeBundle: (bundleId: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly swipeDecodeTrace: (
    language: "en" | "pinyin" | "auto",
    trace: Record<string, unknown>,
    keys: Array<{ key: string; x: number; y: number; width: number; height: number }>,
  ) => Effect.Effect<SwipeDecodeResult, KbRpcError>;
  readonly previewSwipeDecode: (
    language: "en" | "pinyin",
    trace: Record<string, unknown>,
    keys: Array<{ key: string; x: number; y: number; width: number; height: number }>,
    schemaId?: string,
  ) => Effect.Effect<SwipeDecodeResult, KbRpcError>;
  readonly swipeInjectPinyin: (pinyin: string) => Effect.Effect<SwipeInjectResult, KbRpcError>;
  readonly ibusCommitText: (
    text: string,
  ) => Effect.Effect<{ ok: boolean; delivery?: "committed" | "not_executed" | "unknown_after_send"; error?: string }, KbRpcError>;
  readonly ibusClearComposition: (
    expectedToken?: string | import("../backend.ts").IbusClearCompositionOptions,
  ) => Effect.Effect<import("../backend.ts").IbusClearCompositionReply, KbRpcError>;
  readonly setAppearanceConfig: (patch: Partial<AppearanceConfig>) => Effect.Effect<PluginState, KbRpcError>;
  readonly importKeyboardWallpaper: (sourcePath: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly removeKeyboardWallpaper: (wallpaperId: string) => Effect.Effect<PluginState, KbRpcError>;
  readonly getKeyboardWallpaperData: (wallpaperId: string) => Effect.Effect<WallpaperDataPayload, KbRpcError>;
  readonly setTriggerWatch: (active: boolean, thresholdPct?: number) => Effect.Effect<TriggerWatchStatus, KbRpcError>;
  readonly setVoiceConfig?: (patch: VoiceConfigPatch) => Effect.Effect<PluginState, KbRpcError>;
  readonly testVoiceConnection?: (override?: VoiceConfigPatch) => Effect.Effect<VoiceTestResult, KbRpcError>;
  readonly voiceStart?: (source?: string, sensitive?: boolean, inputContext?: VoiceInputContext) => Effect.Effect<{ ok: boolean; sessionId?: number; phase?: string; inputContext?: VoiceInputContext; error?: string }, KbRpcError>;
  readonly voiceStop?: () => Effect.Effect<{ ok: boolean; sessionId?: number; stopping?: boolean; error?: string }, KbRpcError>;
  readonly voiceCancel?: () => Effect.Effect<{ ok: boolean; sessionId?: number; canceled?: boolean }, KbRpcError>;
  readonly setCursorConfig?: (patch: CursorConfigPatch) => Effect.Effect<PluginState, KbRpcError>;
  readonly lanInputStart?: (ttlSeconds?: number, locale?: string, bindLocalOnly?: boolean) => Effect.Effect<LanInputSessionState, KbRpcError>;
  readonly lanInputStop?: () => Effect.Effect<LanInputSessionState, KbRpcError>;
  readonly lanInputStatus?: () => Effect.Effect<LanInputSessionState, KbRpcError>;
}

export type KbRpcClientShape = KbRpcService;

export class KbRpc extends Context.Service<KbRpc, KbRpcService>()("KbRpc") {}

export interface KbEventsService {
  readonly subscribeSoftTrigger: (
    listener: SoftTriggerListener,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly subscribeVoiceState?: (
    listener: VoiceStateListener,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly subscribeLanInputState?: (
    listener: LanInputStateListener,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly subscribeLanInputAction?: (
    listener: LanInputActionListener,
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly subscribeLanConfig?: (
    listener: LanConfigListener,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

export class KbEvents extends Context.Service<KbEvents, KbEventsService>()("KbEvents") {}

/**
 * Effect Scope-managed deterministic LIFO resource & SteamUI hook guards.
 * Guarantees reverse-order idempotent rollback on Scope.close (dismount, keyboard hide, or safety fuse trip).
 */
export function makeCloseableScope(): Scope.Closeable {
  return Scope.makeUnsafe();
}

export function registerScopeFinalizer(scope: Scope.Closeable, cleanup: () => void): void {
  Effect.runSync(
    Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        try {
          cleanup();
        } catch {
          /* isolate finalizer so remaining LIFO finalizers always run */
        }
      }),
    ),
  );
}

export function closeScopeSync(scope: Scope.Closeable | undefined): void {
  if (!scope) return;
  Effect.runSync(Scope.close(scope, Exit.void));
}

export function acquireScopedCallbackInterceptor(
  target: Record<string, any> | null | undefined,
  hook: SafeDispatchHandler,
): Effect.Effect<SafeInterceptorHandle | undefined, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() => installSafeCallbackInterceptor(target, hook)),
    (handle) =>
      Effect.sync(() => {
        try {
          handle?.uninstall();
        } catch {
          /* isolate uninstall */
        }
      }),
  );
}

export function acquireScopedNavTreePassiveSuspension(
  kbNode: unknown,
  navTree: { SetIsEnabled?: (enabled: boolean) => void } | null | undefined,
  fuse: OskSafetyFuse,
): Effect.Effect<boolean, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() => {
      const probe = probePassiveFocusContract(kbNode, navTree);
      if (!probe.ok || fuse.isTripped()) {
        return false;
      }
      navTree?.SetIsEnabled?.(false);
      return true;
    }),
    (suspended) =>
      Effect.sync(() => {
        if (suspended) {
          try {
            navTree?.SetIsEnabled?.(true);
          } catch {
            /* isolate restore */
          }
        }
      }),
  );
}
