import { useSyncExternalStore } from "react";
import { en, type MessageKey } from "./locales/en";
import { zhCn } from "./locales/zh-cn";

export type Locale = "en" | "zh-cn";
const STORAGE_KEY = "keyboard-buddy.locale";
export const locales = ["zh-cn", "en"] as const satisfies readonly Locale[];
function storedLocale(): Locale | null {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    return saved === "en" || saved === "zh-cn" ? saved : null;
  } catch { return null; }
}
let locale: Locale = storedLocale() ?? detectLocale();
const listeners = new Set<() => void>();

export function detectLocale(): Locale {
  if (typeof window === "undefined") return "en";
  const stored = storedLocale();
  if (stored === "en" || stored === "zh-cn") return stored;
  const localization = (window as Window & { LocalizationManager?: { GetSteamLanguage?: () => string; m_strLanguage?: string } }).LocalizationManager;
  const parameter = new URLSearchParams(window.location.search).get("LANGUAGE") || new URLSearchParams(window.location.search).get("language");
  const documentLanguage = typeof document !== "undefined" ? document.documentElement.lang : "";
  const language = parameter || localization?.GetSteamLanguage?.() || localization?.m_strLanguage || documentLanguage || (typeof navigator !== "undefined" ? navigator.languages?.[0] || navigator.language : "en") || "en";
  return /^(zh|cmn|yue|schinese|tchinese|chinese)/i.test(language) ? "zh-cn" : "en";
}

export function getLocale(): Locale { return locale; }
export function localeOverride(): Locale | null { return storedLocale(); }
export function setLocale(next: Locale): void {
  if (next === locale) return;
  locale = next;
  try { if (typeof localStorage !== "undefined") localStorage.setItem(STORAGE_KEY, next); } catch { /* in-memory override remains active */ }
  listeners.forEach((listener) => listener());
}
export function clearLocaleOverride(): void {
  try { if (typeof localStorage !== "undefined") localStorage.removeItem(STORAGE_KEY); } catch { /* keep the current session locale */ }
  const detected = detectLocale();
  if (detected === locale) return;
  locale = detected;
  listeners.forEach((listener) => listener());
}
export function toggleLocale(): void { setLocale(locale === "zh-cn" ? "en" : "zh-cn"); }

export function t(key: MessageKey, values: Record<string, string | number> = {}): string {
  const source = locale === "zh-cn" ? zhCn[key] : en[key];
  return source.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`));
}

function subscribe(listener: () => void): () => void { listeners.add(listener); return () => listeners.delete(listener); }
export function useLocale(): Locale { return useSyncExternalStore(subscribe, getLocale, getLocale); }
