import { callable } from "@decky/api";
import type {
  AppearanceConfig,
  CursorConfigPatch,
  LanInputSessionState,
  DiagnosticCategoryId,
  DiagnosticExportPayload,
  DiagnosticShareState,
  DiagnosticUploadPayload,
  DownloadRegionMode,
  FrontendDiagnosticProbe,
  FrontendErrorEntry,
  LicenseDocumentPage,
  LicenseInfo,
  NativeInstallHandoff,
  StorageUsagePayload,
  UpdateStatusPayload,
  PhraseItem,
  PluginState,
  PreviewResult,
  ShuangpinConfigPatch,
  SwipeDecodeResult,
  SwipeInjectResult,
  VoiceConfigPatch,
  VoiceInputContext,
  VoiceTestResult,
  WallpaperDataPayload,
} from "./types";

export const getState = callable<[], PluginState>("get_state");
export const setEnabled = callable<[enabled: boolean], PluginState>("set_enabled");
export const setCdnBaseUrl = callable<[cdn_base_url: string], PluginState>("set_cdn_base_url");
export const setMirrorPrefix = callable<[mirror_prefix?: string], PluginState>("set_mirror_prefix");
export const setDownloadRegion = callable<[region?: DownloadRegionMode], PluginState>("set_download_region");
export const setBundleEnabled = callable<[bundle_id: string, enabled?: boolean], PluginState>("set_bundle_enabled");
export const bootstrapCoreEngine = callable<[repo_id?: string], PluginState>("bootstrap_core_engine");
export const installRuntime = callable<[custom_url?: string, custom_sha256?: string], PluginState>("install_runtime");
export const importLocalRuntime = callable<[archive_path: string], PluginState>("import_local_runtime");
export const removeRuntimeBundle = callable<[], PluginState>("remove_runtime_bundle");
export const removeRimeCoreAssets = callable<[], PluginState>("remove_rime_core_assets");
export const installAndActivateRepo = callable<[repo_id: string], PluginState>("install_and_activate_repo");
export const activateRepo = callable<[repo_id: string, enabled?: boolean], PluginState>("activate_repo");
export const updateRepo = callable<[repo_id: string], PluginState>("update_repo");
export const uninstallRepo = callable<[repo_id: string], PluginState>("uninstall_repo");
export const redeployRime = callable<[], PluginState>("redeploy_rime");
export const setShuangpinConfig = callable<[patch: ShuangpinConfigPatch], PluginState>("set_shuangpin_config");
export const getCustomPhrases = callable<[], PhraseItem[]>("get_custom_phrases");
export const saveCustomPhrase = callable<[word: string, code: string, weight?: number], PhraseItem[]>("save_custom_phrase");
export const removeCustomPhrase = callable<[word: string, code: string], PhraseItem[]>("remove_custom_phrase");
export const previewCandidates = callable<[pinyin: string, traditional?: boolean, schema_id?: string], PreviewResult>("preview_candidates");
export const getLicenses = callable<[], LicenseInfo>("get_licenses");
export const getLicenseDocument = callable<[doc_id: string, offset?: number, limit?: number], LicenseDocumentPage>("get_license_document");
export const setSwipeConfig = callable<
  [
    enabled: boolean,
    touch_enabled?: boolean,
    pads_enabled?: boolean,
    trail_enabled?: boolean,
    en_lexicon_enabled?: boolean,
    trace_recording_enabled?: boolean | null,
  ],
  PluginState
>("set_swipe_config");
export const setSwipeTraceRecording = callable<[enabled: boolean], PluginState>("set_swipe_trace_recording");
export const clearSwipeTraces = callable<[], PluginState>("clear_swipe_traces");
export const installBundle = callable<[bundle_id: string, custom_url?: string, custom_sha256?: string], PluginState>("install_bundle");
export const importLocalBundle = callable<[bundle_id: string, archive_path: string], PluginState>("import_local_bundle");
export const removeBundle = callable<[bundle_id: string], PluginState>("remove_bundle");
export const swipeDecodeTrace = callable<
  [
    language: "en" | "pinyin" | "auto",
    trace: Record<string, unknown>,
    keys: Array<{ key: string; x: number; y: number; width: number; height: number }>,
  ],
  SwipeDecodeResult
>("swipe_decode_trace");
export const previewSwipeDecode = callable<
  [
    language: "en" | "pinyin",
    trace: Record<string, unknown>,
    keys: Array<{ key: string; x: number; y: number; width: number; height: number }>,
    schema_id?: string,
  ],
  SwipeDecodeResult
>("preview_swipe_decode");
export const swipeInjectPinyin = callable<[pinyin: string], SwipeInjectResult>("swipe_inject_pinyin");
export type IbusDeliveryStatus = "committed" | "not_executed" | "unknown_after_send";
export const ibusCommitText = callable<[text: string], { ok: boolean; delivery?: IbusDeliveryStatus; error?: string }>("ibus_commit_text");
export interface IbusClearCompositionOptions {
  snapshotOnly?: boolean;
  expectedToken?: string;
  expectedEngineId?: number;
  expectedCompositionSeq?: number;
}
export interface IbusClearCompositionReply {
  ok: boolean;
  delivery?: IbusDeliveryStatus;
  skippedSuperseded?: boolean;
  snapshotOnly?: boolean;
  hasComposition?: boolean;
  engineId?: number;
  compositionSeq?: number;
  clearedEngineId?: number;
  error?: string;
}
export const ibusClearComposition = callable<[expected_token?: string | IbusClearCompositionOptions], IbusClearCompositionReply>("ibus_clear_composition");

export const setAppearanceConfig = callable<[patch: Partial<AppearanceConfig>], PluginState>("set_appearance_config");
export const importKeyboardWallpaper = callable<[source_path: string], PluginState>("import_keyboard_wallpaper");
export const removeKeyboardWallpaper = callable<[wallpaper_id: string], PluginState>("remove_keyboard_wallpaper");
export const getKeyboardWallpaperData = callable<[wallpaper_id: string], WallpaperDataPayload>("get_keyboard_wallpaper_data");

export const setTriggerWatch = callable<
  [active: boolean, threshold_pct?: number],
  { ok: boolean; active: boolean; thresholdPct: number; device: string | null }
>("set_trigger_watch");

export const setVoiceConfig = callable<[patch: VoiceConfigPatch], PluginState>("set_voice_config");
export const testVoiceConnection = callable<[override?: VoiceConfigPatch], VoiceTestResult>("test_voice_connection");
export const listVoiceModels = callable<[override?: VoiceConfigPatch], VoiceTestResult>("list_voice_models");
export const voiceStart = callable<
  [source?: string, sensitive?: boolean, input_context?: VoiceInputContext],
  { ok: boolean; sessionId?: number; phase?: string; inputContext?: VoiceInputContext; error?: string }
>("voice_start");
export const voiceStop = callable<[], { ok: boolean; sessionId?: number; stopping?: boolean; error?: string }>("voice_stop");
export const voiceCancel = callable<[], { ok: boolean; sessionId?: number; canceled?: boolean }>("voice_cancel");
export const clearVoiceRecordings = callable<[], PluginState>("clear_voice_recordings");

export const setCursorConfig = callable<[patch: CursorConfigPatch], PluginState>("set_cursor_config");

export const lanInputStart = callable<
  [ttl_seconds?: number, locale?: string, bind_local_only?: boolean],
  LanInputSessionState
>("lan_input_start");
export const lanInputStop = callable<[], LanInputSessionState>("lan_input_stop");
export const lanInputStatus = callable<[], LanInputSessionState>("lan_input_status");

export const getUpdateStatus = callable<[], UpdateStatusPayload>("get_update_status");
export const checkForUpdates = callable<[force?: boolean], UpdateStatusPayload>("check_for_updates");
export const prepareNativeInstall = callable<[start_handoff?: boolean], NativeInstallHandoff>("prepare_native_install");
export const installUpdate = callable<[], UpdateStatusPayload>("install_update");
export const restartPluginLoader = callable<[], { ok: boolean; restarting?: boolean; error?: string }>("restart_plugin_loader");

export const exportDiagnostics = callable<
  [frontend_errors?: FrontendErrorEntry[], frontend_probe?: FrontendDiagnosticProbe],
  DiagnosticExportPayload
>("export_diagnostics");
export const uploadDiagnostics = callable<
  [
    category?: DiagnosticCategoryId | string,
    frontend_errors?: FrontendErrorEntry[],
    frontend_probe?: FrontendDiagnosticProbe,
  ],
  DiagnosticUploadPayload
>("upload_diagnostics");
export const startDiagnosticShare = callable<
  [
    frontend_errors?: FrontendErrorEntry[],
    locale?: string,
    ttl_seconds?: number,
    bind_local_only?: boolean,
    frontend_probe?: FrontendDiagnosticProbe,
    preserve_expires_at_ms?: number | null,
    client_token?: string,
  ],
  DiagnosticShareState
>("start_diagnostic_share");
export const stopDiagnosticShare = callable<
  [session_id?: number | null, client_token?: string],
  DiagnosticShareState
>("stop_diagnostic_share");
export const getDiagnosticShareStatus = callable<[], DiagnosticShareState>("get_diagnostic_share_status");

export const getStorageUsage = callable<[], StorageUsagePayload>("get_storage_usage");
export const clearStorageCategory = callable<[category?: string], StorageUsagePayload>("clear_storage_category");
export const pauseDownloadTask = callable<[], PluginState>("pause_download_task");
export const cancelDownloadTask = callable<[], PluginState>("cancel_download_task");
