export interface RuntimeStatus {
  installed: boolean;
  arch: string;
  version: string;
  librimeVersion: string;
  mergedPlugins: string[];
  installedSha256: string;
  expectedVersion: string;
  expectedSha256: string;
  expectedSize: number;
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
  installed: boolean;
  active: boolean;
  installedAt: number | null;
  versionRef: string | null;
}

export interface TaskStatus {
  status: "idle" | "running" | "error";
  phase: string;
  message: string;
  progress: number;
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

export interface SwipeLexiconPayload {
  language: "en" | "pinyin";
  ready: boolean;
  version: string;
  entries: Array<[string, number]>;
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

export interface PluginState {
  enabled: boolean;
  activeRepoId: string | null;
  activeSchema: string;
  enabledAddons: string[];
  cdnBaseUrl: string;
  deployed: boolean;
  runtime: RuntimeStatus;
  ibus: IBusStatus;
  repositories: RepoItem[];
  phraseCount: number;
  task: TaskStatus;
  bundles?: BundleStatus[];
  swipe?: SwipeSettingsState;
  appearance?: AppearanceState;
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

export interface PluginNoticeItem {
  id: string;
  name: string;
  version: string;
  license: string;
  source: string;
  text: string;
}

export interface LicenseInfo {
  pluginNotices?: PluginNoticeItem[];
  repositories: Array<{ id: string; name: string; license: string; url: string }>;
  runtimeFiles: Array<{ name: string; excerpt: string }>;
}

export type ManagerPageId = "repos" | "swipe" | "appearance" | "runtime" | "phrases" | "preview" | "licenses";
