export interface RuntimeStatus {
  installed: boolean;
  hasResidue?: boolean;
  diskBytes?: number;
  arch: string;
  version: string;
  librimeVersion: string;
  mergedPlugins: string[];
  installedSha256: string;
  expectedVersion: string;
  expectedSha256: string;
  expectedSize: number;
  unpackedSize?: number;
  filename: string;
  cdnBaseUrl: string;
  needsUpdate: boolean;
}

export interface RepoItem {
  id: string;
  name: string;
  repository: string;
  url: string;
  kind: "schema-pack" | "dict-addon";
  recommended: boolean;
  defaultSchema?: string;
  license: string;
  description: string;
  estimatedSize?: number;
  installed: boolean;
  hasResidue?: boolean;
  diskBytes?: number;
  active: boolean;
  installedAt: number | null;
  installedAtNs?: number | null;
  installSeq?: number | null;
  contentSha256?: string | null;
  versionRef: string | null;
}

export interface TaskStatus {
  status: "idle" | "running" | "paused" | "error";
  phase: string;
  message: string;
  progress: number;
  targetId?: string;
  actionKind?: string;
  resumable?: boolean;
  cancellable?: boolean;
}

export interface IBusStatus {
  dropinInstalled: boolean;
  serviceActive: boolean;
  launcherReady: boolean;
}

export interface BundleStatus {
  id: string;
  kind: string;
  name: string;
  description: string;
  license: string;
  source: string;
  installed: boolean;
  hasResidue?: boolean;
  diskBytes?: number;
  unpackedSize?: number;
  enabled: boolean;
  version: string;
  installedSha256: string;
  expectedVersion: string;
  expectedSha256: string;
  expectedSize: number;
  filename: string;
  wordCount: number;
  needsUpdate: boolean;
}

export interface SwipeSettingsState {
  enabled: boolean;
  touchEnabled: boolean;
  padsEnabled: boolean;
  trailEnabled: boolean;
  enLexiconInstalled: boolean;
  enLexiconEnabled: boolean;
  ctcEncoderInstalled?: boolean;
  ctcEncoderEnabled?: boolean;
  pinyinLexiconReady: boolean;
  pinyinSpellingsCount: number;
  ipcSocketReady: boolean;
  traceRecordingEnabled?: boolean;
  traceCount?: number;
  traceMaxCount?: number;
  traceCapReached?: boolean;
  traceBytes?: number;
  traceFilePath?: string;
}

export interface SwipeInjectResult {
  ok: boolean;
  via: "ipc" | "none";
  preedit: string;
  candidates: string[];
  error?: string;
}

export interface SwipeDecodeResult {
  ok: boolean;
  via: "ipc" | "local" | "none";
  language: string;
  committed: boolean;
  staged?: boolean;
  applied?: boolean;
  stale?: boolean;
  requiresPriorCommit?: boolean;
  engineId?: number;
  compositionSeq?: number;
  hadPriorComposition?: boolean;
  swipeToken?: number;
  rolledBack?: boolean;
  fenced?: boolean;
  word?: string;
  pinyin?: string;
  paths?: string[];
  candidates: string[];
  error?: string;
}


export type OskAnchorPreset =
  | "center-bottom"
  | "center-top"
  | "lower-left"
  | "lower-right"
  | "upper-left"
  | "upper-right"
  | "custom";

export type OskLayoutPresetId = "native-docked" | "phone-compact" | "balanced-float" | "custom";
export type AppearanceThemeId = "native-compat" | "kb-slate-glass" | "custom";
export type WallpaperFitMode = "cover" | "contain";

export interface WallpaperItem {
  id: string;
  name: string;
  mime: string;
  sizeBytes: number;
  addedAt: number;
}

export interface AppearanceConfig {
  enabled: boolean;
  floating: boolean;
  layoutPreset: OskLayoutPresetId;
  compactLayout: boolean;
  passiveTouchFocus: boolean;
  widthPct: number;
  keyHeightPx: number;
  scale: number;
  anchor: OskAnchorPreset;
  customX: number;
  customY: number;
  dragBarEnabled: boolean;
  themeId: AppearanceThemeId;
  customAccentColor: string;
  customBackplateColor: string;
  customKeyColor: string;
  bgOpacity: number;
  keyOpacity: number;
  pointerOpacity: number;
  backdropBlurPx: number;
  keyRadiusPx: number;
  keyGapPx: number;
  wallpaperId: string;
  wallpaperScrim: number;
  wallpaperBlurPx: number;
  wallpaperFit: WallpaperFitMode;
  wallpaperPosY: number;
  trackpadDirectEnabled: boolean;
  trackpadScaleX: number;
  trackpadScaleY: number;
  trackpadThumbBias: number;
  trackpadTriggerSoftPullPct?: number;
}

export type TrackpadCurvePresetId = "direct-sweetspot" | "direct-compact" | "stock-linear";

export interface AppearanceState extends AppearanceConfig {
  wallpapers: WallpaperItem[];
}

export interface WallpaperDataPayload {
  ok: boolean;
  id?: string;
  mime?: string;
  base64?: string;
  error?: string;
}


export type VoiceModeId = "local" | "online";
export type VoiceProviderId = "openai_compat" | "elevenlabs";
export type VoiceHoldKeyId = "SwitchKeys_Layout" | "SwitchKeys_Steam" | "off";
export type VoicePhysicalShortcutId = "both" | "l1_r1" | "r3" | "off";
export type VoiceLivePhase = "idle" | "listening" | "transcribing" | "committed" | "error";

export interface VoiceSettingsState {
  enabled: boolean;
  mode?: VoiceModeId;
  offlineInstalled?: boolean;
  provider: VoiceProviderId;
  baseUrl: string;
  model: string;
  language: string;
  holdKey: VoiceHoldKeyId;
  physicalShortcut: VoicePhysicalShortcutId;
  waveformEnabled: boolean;
  waveformOpacityPct?: number;
  waveformScalePct?: number;
  waveformColor?: string;
  hasApiKey: boolean;
  apiKeyPreview: string;
  devRecordingEnabled?: boolean;
  devRecordingCount?: number;
  devRecordingBytes?: number;
  devRecordingDir?: string;
}

export interface VoiceConfigPatch {
  enabled?: boolean;
  mode?: VoiceModeId;
  provider?: VoiceProviderId;
  baseUrl?: string;
  model?: string;
  language?: string;
  apiKey?: string;
  holdKey?: VoiceHoldKeyId;
  physicalShortcut?: VoicePhysicalShortcutId;
  waveformEnabled?: boolean;
  waveformOpacityPct?: number;
  waveformScalePct?: number;
  waveformColor?: string;
  devRecordingEnabled?: boolean;
}

export interface VoiceRemoteModelItem {
  id: string;
  label: string;
  audioTagged?: boolean;
}

export type OfflineStageStatus = "idle" | "running" | "done" | "skipped";

export interface OfflineStageMetric {
  stage: number;
  status: OfflineStageStatus;
  durationMs: number;
  memMb: number;
  cpuPct: number;
}

export interface OfflinePipelineTelemetry {
  runKind: "self_test" | "dictation";
  activeStage: number;
  released: boolean;
  totalDurationMs: number;
  peakMemMb: number;
  stages: OfflineStageMetric[];
}

export interface VoiceTestResult {
  ok: boolean;
  status: number;
  latencyMs: number;
  message: string;
  models?: VoiceRemoteModelItem[];
  totalRemoteModels?: number;
  sampleOut?: string;
  offlinePipeline?: OfflinePipelineTelemetry;
}

export type VoiceInputContext = "prose" | "search" | "literal" | "browser";

export interface VoiceStateEvent {
  event?: "voice_state";
  phase: VoiceLivePhase;
  sessionId: number;
  stageOnly?: boolean;
  telemetryOnly?: boolean;
  level?: number;
  bands?: number[];
  durationMs?: number;
  text?: string;
  committedViaIbus?: boolean;
  latencyMs?: number;
  error?: string;
  offlinePipeline?: OfflinePipelineTelemetry;
}

export type ShuangpinSchemeId = "flypy" | "zrm" | "ms" | "sogou";

export interface ShuangpinSettingsState {
  enabled: boolean;
  scheme: ShuangpinSchemeId;
  keycapHints?: boolean;
}

export interface ShuangpinConfigPatch {
  enabled?: boolean;
  scheme?: ShuangpinSchemeId;
  keycapHints?: boolean;
}

export interface CursorSettingsState {
  spaceCursorEnabled: boolean;
}

export interface CursorConfigPatch {
  spaceCursorEnabled?: boolean;
}

export interface LanInputSessionState {
  ok: boolean;
  active: boolean;
  sessionId: number;
  url: string;
  pin?: string;
  pinUrl?: string;
  pinLocked?: boolean;
  lanIp: string;
  port: number;
  locale: string;
  peerConnected: boolean;
  ttlSeconds: number;
  remainingSeconds: number;
  opsCount: number;
  error?: string;
}

export type RemoteControlKeyId =
  | "ArrowLeft"
  | "ArrowRight"
  | "ArrowUp"
  | "ArrowDown"
  | "Backspace"
  | "Delete"
  | "Enter"
  | "Tab"
  | "Home"
  | "End";

export interface LanInputActionEvent {
  event?: "lan_input_action";
  sessionId: number;
  kind: "delta" | "key";
  bs?: number;
  text?: string;
  sensitive?: boolean;
  committedViaIbus?: boolean;
  key?: RemoteControlKeyId | string;
  count?: number;
}

export type DownloadRegionMode = "auto" | "cn" | "global";
export type EffectiveDownloadRegion = "cn" | "global";

export interface PluginState {
  enabled: boolean;
  activeRepoId: string | null;
  activeSchema: string;
  enabledAddons: string[];
  cdnBaseUrl: string;
  mirrorPrefix?: string;
  downloadRegion?: DownloadRegionMode;
  effectiveDownloadRegion?: EffectiveDownloadRegion;
  unmanagedWanxiangGram?: boolean;
  reloadEpoch?: number;
  deployed: boolean;
  runtime: RuntimeStatus;
  ibus: IBusStatus;
  repositories: RepoItem[];
  phraseCount: number;
  task: TaskStatus;
  bundles?: BundleStatus[];
  swipe?: SwipeSettingsState;
  appearance?: AppearanceState;
  voice?: VoiceSettingsState;
  cursor?: CursorSettingsState;
  shuangpin?: ShuangpinSettingsState;
}

export interface PhraseItem {
  word: string;
  code: string;
  weight: number;
}

export interface PreviewResult {
  input: string;
  preedit: string;
  candidates: string[];
}

export interface LicenseSubDocumentItem {
  docId: string;
  title: string;
  totalChars: number;
}

export interface PluginNoticeItem {
  id: string;
  docId: string;
  name: string;
  version: string;
  group?: string;
  host?: boolean;
  license: string;
  source: string;
  attribution?: string;
  excerpt?: string;
  totalChars: number;
  documents?: LicenseSubDocumentItem[];
}

export interface OptionalAssetLicenseItem {
  id: string;
  kind: string;
  name: string;
  version: string;
  license: string;
  source: string;
  installed: boolean;
}

export interface RepositoryLicenseDocItem {
  docId: string;
  name: string;
  excerpt: string;
  totalChars: number;
}

export interface RepositoryLicenseItem {
  id: string;
  name: string;
  kind?: string;
  license: string;
  url: string;
  installed?: boolean;
  documents?: RepositoryLicenseDocItem[];
}

export interface RuntimeLicenseFileItem {
  docId?: string;
  name: string;
  assetId?: string;
  excerpt: string;
  totalChars?: number;
}

export interface SourceArchiveInfo {
  name: string;
  url: string;
}

export interface LicenseInfo {
  pluginNotices?: PluginNoticeItem[];
  optionalAssets?: OptionalAssetLicenseItem[];
  sourceArchive?: SourceArchiveInfo;
  repositories: RepositoryLicenseItem[];
  runtimeFiles: RuntimeLicenseFileItem[];
}

export interface LicenseDocumentPage {
  docId: string;
  title: string;
  content: string;
  offset: number;
  limit: number;
  nextOffset: number;
  totalChars: number;
  hasMore: boolean;
}

export interface UpdateManifestInfo {
  version: string;
  publishedAt: string;
  assetName: string;
  sha256: string;
  size: number;
  notes: {
    en: string;
    "zh-cn": string;
  };
}

export interface UpdateAttemptEntry {
  source: string;
  stage: string;
  ok: boolean;
  version?: string;
  mirrorCount?: number;
  error?: string;
}

export interface UpdateStatusPayload {
  ok: boolean;
  currentVersion: string;
  updateAvailable: boolean;
  latestStale?: boolean;
  restartRequired: boolean;
  installedVersion: string | null;
  highestSeenVersion: string;
  lastCheckedAt: number;
  lastSource: string | null;
  lastError: string | null;
  mirrorPrefix: string;
  canDirectInstall?: boolean;
  directInstallReason?: string;
  releaseUrl?: string;
  lastAttempts?: UpdateAttemptEntry[];
  latest: UpdateManifestInfo | null;
  error?: string;
}

export interface NativeInstallHandoff {
  ok: boolean;
  url?: string;
  name?: string;
  version: string;
  sha256: string;
  size: number;
  source: string;
  ttlSeconds?: number;
  zipVerified?: boolean;
  zipSaved?: boolean;
  handoffStarted?: boolean;
  localZipDisplayPath?: string;
  localZipSaveError?: string;
  releaseUrl?: string;
  error?: string;
}

export interface FrontendErrorEntry {
  at: number;
  source: string;
  message: string;
}

export interface ContractProbeDiag {
  tested: boolean;
  ok: boolean;
  missing: string[];
}

export interface FrontendDiagnosticProbe {
  deckyVersion: string;
  steamUiWindowCount: number;
  vkmReachable: boolean;
  vkmShowing: boolean;
  oskDomPresent: boolean;
  oskStandardRowsFound: boolean;
  oskRowCount: number;
  passiveFocusContract: ContractProbeDiag;
  trackpadPipelineContract: ContractProbeDiag;
  safetyFuse: {
    tripped: boolean;
    reason: string;
  };
  softTriggerListeners: number;
  softTriggerActiveLeases: number;
  activeSwipeBindings: number;
  knownOskBindings: number;
  nativeInstallerAvailable: boolean;
}

export interface DiagnosticLanCandidate {
  iface: string;
  ip: string;
  score: number;
  kind: string;
  url: string;
}

export interface DiagnosticExportPayload {
  ok: boolean;
  fileName?: string;
  displayPath?: string;
  sizeBytes?: number;
  summaryText?: string;
  feedbackEmail?: string;
  issueUrl?: string;
  report?: Record<string, unknown>;
  error?: string;
}

export type DiagnosticCategoryId =
  | "general"
  | "ime"
  | "swipe"
  | "voice"
  | "appearance"
  | "lan"
  | "storage";

export interface DiagnosticUploadPayload {
  ok: boolean;
  code?: string;
  category?: DiagnosticCategoryId | string;
  expiresAt?: number | null;
  retentionDays?: number;
  deduped?: boolean;
  sizeBytes?: number;
  summaryText?: string;
  feedbackEmail?: string;
  issueUrl?: string;
  error?: string;
}

export interface DiagnosticShareState {
  ok: boolean;
  active: boolean;
  sessionId?: number;
  clientToken?: string;
  starting?: boolean;
  stopping?: boolean;
  cancelled?: boolean;
  expired?: boolean;
  ignoredStaleStop?: boolean;
  reconciledAfterTimeout?: boolean;
  bindLocalOnly?: boolean;
  inFlightConnections?: number;
  status?: string;
  lanIp?: string;
  locale?: string;
  candidates?: DiagnosticLanCandidate[];
  url: string;
  port: number;
  fileName: string;
  ttlSeconds?: number;
  expiresAtEpochMs?: number;
  remainingMs?: number;
  remainingSeconds: number;
  displayPath?: string;
  summaryText?: string;
  feedbackEmail?: string;
  issueUrl?: string;
  error?: string;
}

export type StorageCategoryId =
  | "offlineVoice"
  | "rimeGrammar"
  | "rimeData"
  | "swipeAssets"
  | "runtime"
  | "ibus"
  | "wallpapers"
  | "downloadCache"
  | "devTraces";

export interface StorageCategoryEntry {
  id: StorageCategoryId;
  bytes: number;
  files: number;
  percent: number;
  cleanable: boolean;
}

export interface StorageUsagePayload {
  ok: boolean;
  totalBytes: number;
  reclaimableBytes: number;
  compiledSwipeCacheBytes: number;
  availableBytes?: number;
  filesystemTotalBytes?: number;
  categories: StorageCategoryEntry[];
  freedBytes?: number;
  clearedCategory?: string;
  error?: string;
}

export type ManagerPageId = "repos" | "shuangpin" | "swipe" | "voice" | "appearance" | "licenses";
