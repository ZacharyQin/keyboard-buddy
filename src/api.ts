import { callable } from "@decky/api";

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

export interface LicenseInfo {
  repositories: Array<{
    id: string;
    name: string;
    license: string;
    url: string;
  }>;
  runtimeFiles: Array<{
    name: string;
    excerpt: string;
  }>;
}

export const getState = callable<[], PluginState>("get_state");
export const setEnabled = callable<[enabled: boolean], PluginState>("set_enabled");
export const setCdnBaseUrl = callable<[cdn_base_url: string], PluginState>("set_cdn_base_url");
export const installRuntime = callable<[custom_url?: string], PluginState>("install_runtime");
export const importLocalRuntime = callable<[archive_path: string], PluginState>("import_local_runtime");
export const removeRuntimeBundle = callable<[], PluginState>("remove_runtime_bundle");
export const installAndActivateRepo = callable<[repo_id: string], PluginState>("install_and_activate_repo");
export const activateRepo = callable<[repo_id: string, enabled?: boolean], PluginState>("activate_repo");
export const uninstallRepo = callable<[repo_id: string], PluginState>("uninstall_repo");
export const redeployRime = callable<[], PluginState>("redeploy_rime");
export const getCustomPhrases = callable<[], PhraseItem[]>("get_custom_phrases");
export const saveCustomPhrase = callable<[word: string, code: string, weight?: number], PhraseItem[]>("save_custom_phrase");
export const removeCustomPhrase = callable<[word: string, code: string], PhraseItem[]>("remove_custom_phrase");
export const previewCandidates = callable<[pinyin: string, traditional?: boolean], PreviewResult>("preview_candidates");
export const getLicenses = callable<[], LicenseInfo>("get_licenses");
