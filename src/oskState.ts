import type { PluginState } from "./types";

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

/** True iff the Rime Chinese/bilingual IBus engine (`pinyin`) is installed, deployed, and enabled. */
export function isCoreLexiconActive(state?: PluginState | null): boolean {
  return Boolean(
    state?.enabled &&
      state?.runtime?.installed &&
      state?.activeRepoId &&
      state?.deployed,
  );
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
