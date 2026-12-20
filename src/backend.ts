import { callable } from "@decky/api";
import type { LicenseInfo, PhraseItem, PluginState, PreviewResult } from "./types";

export const getState = callable<[], PluginState>("get_state");
export const setEnabled = callable<[enabled: boolean], PluginState>("set_enabled");
export const setCdnBaseUrl = callable<[cdn_base_url: string], PluginState>("set_cdn_base_url");
export const installRuntime = callable<[custom_url?: string, custom_sha256?: string], PluginState>("install_runtime");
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
