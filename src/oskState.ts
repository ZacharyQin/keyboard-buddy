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
