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

export type ManagerPageId = "repos" | "runtime" | "phrases" | "preview" | "licenses";
