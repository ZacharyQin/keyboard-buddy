import { Effect } from "effect";
import { VoiceBorderWaveformRenderer } from "../appearance/voice-waveform.ts";
import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import type {
  PluginState,
  VoiceHoldKeyId,
  VoiceInputContext,
  VoicePhysicalShortcutId,
  VoiceStateEvent,
} from "../types.ts";
import {
  asRecord,
  discoverDocuments,
  isSensitiveInputContext,
  normalizePadButtonArgs,
  unregisterSubscription,
  type KeyboardBinding,
  type PadButtonCallbackArg,
  type Subscription,
} from "./fiber-probe.ts";
import { purgeLongPressSlots, purgeNativeTouchState } from "./long-press-popup.ts";
import { watchKeyboards, type NativeWatcher } from "./native-osk.ts";

export const SPACE_CURSOR_HOLD_MS = 230;
export const SPACE_CURSOR_EARLY_DRAG_PX = 12;
export const VOICE_KEY_HOLD_MS = 280;

export const PAD_BTN_BUMPER_LEFT = 5;
export const PAD_BTN_BUMPER_RIGHT = 6;
export const PAD_BTN_TRIGGER_LEFT = 7;
export const PAD_BTN_TRIGGER_RIGHT = 8;
export const PAD_BTN_RSTICK_CLICK = 16;
export const PAD_BTN_LPAD_TOUCH = 19;
export const PAD_BTN_LPAD_CLICK = 20;
export const PAD_BTN_RPAD_TOUCH = 21;
export const PAD_BTN_RPAD_CLICK = 22;

/**
 * Pure iOS-style Spacebar Trackpad Cursor Scrubbing state machine:
 * - Short tap (< 230ms and < 12px horizontal travel) preserves native Spacebar tap (types " " or commits IME #1).
 * - Holding >= 230ms OR horizontal slide >= 12px (when no IME candidate ribbon is open) latches full-surface cursor mode.
 * - Velocity-adaptive quantization maps slow glides to 14px/char precision and fast sweeps down to 6.5px/char,
 *   with direction-reversal hysteresis to prevent 1-char bounce on thumb lift.
 */
export class SpacebarCursorScrubber {
  private active = false;
  private latched = false;
  private startX = 0;
  private startY = 0;
  private lastX = 0;
  private lastAt = 0;
  private accumPx = 0;
  private lastDir: -1 | 0 | 1 = 0;
  private allowEarlyDrag = true;

  begin(x: number, y: number, nowMs: number, hasActiveImeCandidates = false): void {
    this.active = true;
    this.latched = false;
    this.startX = x;
    this.startY = y;
    this.lastX = x;
    this.lastAt = nowMs;
    this.accumPx = 0;
    this.lastDir = 0;
    this.allowEarlyDrag = !hasActiveImeCandidates;
  }

  isActive(): boolean {
    return this.active;
  }

  isLatched(): boolean {
    return this.latched;
  }

  latchByTimer(nowMs: number): boolean {
    if (!this.active || this.latched) return false;
    this.latched = true;
    this.lastAt = nowMs;
    this.accumPx = 0;
    return true;
  }

  /**
   * Processes pointer/thumb movement anywhere across the entire keyboard or viewport.
   * Returns `{ newlyLatched, steps }` where negative `steps` = ArrowLeft count, positive `steps` = ArrowRight count.
   */
  move(x: number, y: number, nowMs: number): { newlyLatched: boolean; steps: number } {
    if (!this.active) return { newlyLatched: false, steps: 0 };

    let newlyLatched = false;
    if (!this.latched) {
      const totalDx = x - this.startX;
      const totalDy = y - this.startY;
      if (
        this.allowEarlyDrag &&
        Math.abs(totalDx) >= SPACE_CURSOR_EARLY_DRAG_PX &&
        Math.abs(totalDx) >= Math.abs(totalDy) * 1.15
      ) {
        this.latched = true;
        newlyLatched = true;
        this.lastX = x;
        this.lastAt = nowMs;
        // Emit the initial step right away so horizontal drag feels instantaneous
        this.lastDir = totalDx > 0 ? 1 : -1;
        this.accumPx = 0;
        return { newlyLatched: true, steps: this.lastDir };
      }
      if (nowMs - this.lastAt >= SPACE_CURSOR_HOLD_MS && Math.hypot(totalDx, totalDy) < SPACE_CURSOR_EARLY_DRAG_PX) {
        this.latched = true;
        newlyLatched = true;
        this.lastX = x;
        this.lastAt = nowMs;
        return { newlyLatched: true, steps: 0 };
      }
      return { newlyLatched: false, steps: 0 };
    }

    const dx = x - this.lastX;
    const dt = Math.max(1, nowMs - this.lastAt);
    this.lastX = x;
    this.lastAt = nowMs;

    if (Math.abs(dx) < 0.05) return { newlyLatched, steps: 0 };

    const dir: -1 | 1 = dx > 0 ? 1 : -1;
    if (this.lastDir !== 0 && dir !== this.lastDir) {
      // Hysteresis deadband when reversing thumb direction
      if (Math.abs(this.accumPx + dx) < 3.5) {
        this.accumPx = 0;
        return { newlyLatched, steps: 0 };
      }
      this.accumPx = 0;
    }
    this.lastDir = dir;
    this.accumPx += dx;

    const speedPxPerSec = (Math.abs(dx) / dt) * 1000;
    const stepPx =
      speedPxPerSec >= 480
        ? 6.5
        : speedPxPerSec <= 120
          ? 14.0
          : 14.0 - ((speedPxPerSec - 120) / 360) * 7.5;

    const steps = Math.trunc(this.accumPx / stepPx);
    if (steps !== 0) {
      this.accumPx -= steps * stepPx;
    }
    return { newlyLatched, steps };
  }

  /**
   * Ends the Spacebar press. Returns `{ shouldTypeNativeSpace: boolean }`.
   */
  end(): { shouldTypeNativeSpace: boolean } {
    if (!this.active) return { shouldTypeNativeSpace: false };
    const shouldTypeNativeSpace = !this.latched;
    this.reset();
    return { shouldTypeNativeSpace };
  }

  reset(): void {
    this.active = false;
    this.latched = false;
    this.accumPx = 0;
    this.lastDir = 0;
  }
}

/**
 * Pure physical gamepad shortcut tracker for Push-to-Talk Voice Dictation (`L1+R1` chord & `R3` hold).
 */
export class PhysicalVoiceChordTracker {
  private l1Down = false;
  private r1Down = false;
  private r3Down = false;
  private pttSource: "none" | "l1_r1" | "r3" = "none";

  onButton(
    button: number,
    isDown: boolean,
    mode: VoicePhysicalShortcutId,
  ): "start" | "stop" | "ignore" {
    if (mode === "off") {
      return this.forceReleaseIfActive();
    }
    const allowChord = mode === "both" || mode === "l1_r1";
    const allowR3 = mode === "both" || mode === "r3";

    if (button === PAD_BTN_BUMPER_LEFT) this.l1Down = isDown;
    else if (button === PAD_BTN_BUMPER_RIGHT) this.r1Down = isDown;
    else if (button === PAD_BTN_RSTICK_CLICK) this.r3Down = isDown;
    else return "ignore";

    if (this.pttSource === "none") {
      if (allowR3 && button === PAD_BTN_RSTICK_CLICK && isDown) {
        this.pttSource = "r3";
        return "start";
      }
      if (allowChord && this.l1Down && this.r1Down) {
        this.pttSource = "l1_r1";
        return "start";
      }
      return "ignore";
    }

    if (this.pttSource === "r3" && !this.r3Down) {
      this.pttSource = "none";
      return "stop";
    }
    if (this.pttSource === "l1_r1" && (!this.l1Down || !this.r1Down)) {
      this.pttSource = "none";
      return "stop";
    }
    return "ignore";
  }

  isActive(): boolean {
    return this.pttSource !== "none";
  }

  forceReleaseIfActive(): "stop" | "ignore" {
    this.l1Down = false;
    this.r1Down = false;
    this.r3Down = false;
    if (this.pttSource !== "none") {
      this.pttSource = "none";
      return "stop";
    }
    return "ignore";
  }
}

export function resolveVoiceHoldKeyElement(
  panel: ParentNode,
  preferred: VoiceHoldKeyId,
): HTMLElement | undefined {
  if (preferred === "off" || typeof panel.querySelector !== "function") return undefined;
  if (preferred === "SwitchKeys_Layout") {
    const globe = panel.querySelector<HTMLElement>('[data-key="SwitchKeys_Layout"]');
    if (globe) return globe;
    // Automatic fallback on single-layout SteamOS setups where SwitchKeys_Layout is hidden
    return panel.querySelector<HTMLElement>('[data-key="SwitchKeys_Steam"]') ?? undefined;
  }
  return panel.querySelector<HTMLElement>(`[data-key="${preferred}"]`) ?? undefined;
}


const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function isEditableTextTarget(el: unknown): boolean {
  const rec = asRecord(el);
  if (!rec) return false;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA") return !rec.disabled;
  if (tag === "INPUT") {
    if (rec.disabled) return false;
    const rawType = String(rec.type ?? rec.getAttribute?.("type") ?? "text")
      .trim()
      .toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(rawType);
  }
  if (rec.isContentEditable === true) return true;
  if (typeof rec.hasAttribute === "function" && rec.hasAttribute("contenteditable")) {
    const attr = String(rec.getAttribute?.("contenteditable") ?? "").trim().toLowerCase();
    return attr !== "false";
  }
  return false;
}

/**
 * Moves the caret or selection strictly within `[0, value.length]` of a focused DOM `<input>`,
 * `<textarea>`, or `[contenteditable]` element WITHOUT emitting synthetic OS `ArrowLeft`/`ArrowRight`
 * key events that SteamUI's `CKeyboardNavigationSource.TranslateKey` would convert into `DIR_LEFT` /
 * `DIR_RIGHT` spatial focus navigation at text boundaries (which blurs the input and closes the OSK).
 */
export function applyClampedDomCursorStep(
  el: unknown,
  steps: number,
  shifted = false,
): "handled" | "unhandled" {
  if (!isEditableTextTarget(el)) return "unhandled";
  const rec = asRecord(el)!;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();

  if (tag === "INPUT" || tag === "TEXTAREA") {
    try {
      if (typeof rec.selectionStart === "number" && typeof rec.setSelectionRange === "function") {
        const val = typeof rec.value === "string" ? rec.value : "";
        const len = val.length;
        const start = Math.max(0, Math.min(len, rec.selectionStart));
        const end = Math.max(
          start,
          Math.min(len, typeof rec.selectionEnd === "number" ? rec.selectionEnd : start),
        );
        if (steps === 0) return "handled";

        if (!shifted) {
          const target =
            steps < 0
              ? start !== end
                ? Math.max(0, start + steps + 1)
                : Math.max(0, start + steps)
              : start !== end
                ? Math.min(len, end + steps - 1)
                : Math.min(len, end + steps);
          if (target !== start || target !== end) {
            rec.setSelectionRange(target, target, "none");
          }
          // Even when already at boundary (0 or len), return "handled" so excess steps NEVER escape!
          return "handled";
        }

        const dir = rec.selectionDirection === "backward" ? "backward" : "forward";
        const anchor = start === end ? start : dir === "backward" ? end : start;
        const active = start === end ? end : dir === "backward" ? start : end;
        const nextActive = Math.max(0, Math.min(len, active + steps));
        const nextStart = Math.min(anchor, nextActive);
        const nextEnd = Math.max(anchor, nextActive);
        const nextDir = nextActive < anchor ? "backward" : nextActive > anchor ? "forward" : "none";
        if (nextStart !== start || nextEnd !== end || nextDir !== rec.selectionDirection) {
          rec.setSelectionRange(nextStart, nextEnd, nextDir);
        }
        return "handled";
      }
    } catch {
      /* e.g. <input type="email"> throws or returns null on selectionStart in Blink; fall through to Selection.modify */
    }
  }

  // Fallback for [contenteditable] or non-selectionStart inputs (<input type="email">)
  try {
    const sel = asRecord(asRecord(rec.ownerDocument)?.defaultView)?.getSelection?.();
    if (sel && typeof sel.modify === "function") {
      const count = Math.min(16, Math.abs(steps));
      const alter = shifted ? "extend" : "move";
      const direction = steps < 0 ? "backward" : "forward";
      for (let i = 0; i < count; i++) {
        sel.modify(alter, direction, "character");
      }
      return "handled";
    }
  } catch {
    /* fall through */
  }

  return "unhandled";
}

function unwrapDeepActiveElement(doc: Document | undefined | null): Element | undefined {
  let cur: Element | null | undefined = doc?.activeElement;
  let depth = 0;
  while (cur && depth < 6) {
    const sr = (cur as HTMLElement).shadowRoot;
    if (sr?.activeElement && sr.activeElement !== cur) {
      cur = sr.activeElement;
      depth += 1;
    } else {
      break;
    }
  }
  return cur ?? undefined;
}

export function resolveFocusedEditableElement(
  binding: KeyboardBinding,
  panel?: HTMLElement,
): Element | undefined {
  const mgr = asRecord(binding.manager);
  const directInput = asRecord(mgr?.m_ActiveElementProps)?.m_elInput;
  if (isEditableTextTarget(directInput)) return directInput as Element;

  // Prefer the VirtualKeyboardManager's own window document first, then focused SteamUI windows,
  // before falling back to unfocused background documents (which may retain stale activeElements).
  const primaryDocs = new Set<Document>();
  const ownerDoc = asRecord(mgr?.m_ownerWindow)?.document as Document | undefined;
  if (ownerDoc?.nodeType === 9) primaryDocs.add(ownerDoc);
  if (panel?.ownerDocument?.nodeType === 9) primaryDocs.add(panel.ownerDocument);
  if (binding.root?.ownerDocument?.nodeType === 9) primaryDocs.add(binding.root.ownerDocument);

  const secondaryFocusedDocs = new Set<Document>();
  const fallbackUnfocusedDocs = new Set<Document>();
  for (const d of discoverDocuments()) {
    if (primaryDocs.has(d)) continue;
    let focused = false;
    try {
      focused = typeof d.hasFocus === "function" && d.hasFocus();
    } catch {
      focused = false;
    }
    if (focused) secondaryFocusedDocs.add(d);
    else fallbackUnfocusedDocs.add(d);
  }

  for (const group of [primaryDocs, secondaryFocusedDocs, fallbackUnfocusedDocs]) {
    for (const d of group) {
      const active = unwrapDeepActiveElement(d);
      if (isEditableTextTarget(active)) return active;
    }
  }
  return undefined;
}

const SEARCH_HINT_RE =
  /(?:^|[^a-z0-9])(search|filter|query|find|lookup)(?:$|[^a-z0-9])|搜索|查找|筛选|过滤|检索|#searchenterkeylabel|#searchplaceholder/i;
const PROSE_EXCLUSION_RE =
  /(?:^|[^a-z0-9])(chat|message|comment|reply|note|review|post|say|whisper|bio|summary)(?:$|[^a-z0-9])|聊天|消息|发送|评论|回复|留言|笔记|评测|简介|签名|发言/i;
const LITERAL_HINT_RE =
  /(?:^|[^a-z0-9])(url|uri|ip|ipv4|ipv6|host|hostname|port|endpoint|domain|email|apikey|token)(?:$|[^a-z0-9])|https?:\/\/|网址|地址栏|域名|端口/i;
const SEARCH_ENTER_LABEL_RE = /^(search|find|filter|搜索|查找|筛选|#searchenterkeylabel)$/i;
const DEDICATED_SEARCH_URL_RE =
  /\/(search|find)(\/|$|\?|#)|[?&](term|q|query|searchtext|keywords|filter)=|steamcommunity\.com\/market\/search/i;

function readAttrSafe(rec: Record<string, any>, name: string): string {
  try {
    if (typeof rec.getAttribute === "function") {
      const v = rec.getAttribute(name);
      if (typeof v === "string") return v;
    }
  } catch {
    /* ignore cross-frame DOM errors */
  }
  return "";
}

function findMatchingBrowserViewUrl(
  binding: KeyboardBinding,
  candidateWindows: Iterable<Record<string, any>>,
): { matched: boolean; url: string } {
  const mgr = asRecord(binding.manager);
  const activeRef = mgr?.m_currentVirtualKeyboardRef;
  if (!activeRef) return { matched: false, url: "" };

  for (const win of candidateWindows) {
    const list = win?.BrowserAndBackstackInstances;
    if (!Array.isArray(list)) continue;
    for (const rawInst of list) {
      const inst = asRecord(rawInst);
      if (!inst) continue;
      if (inst.m_refKeyboard && inst.m_refKeyboard === activeRef) {
        const url = String(inst.DisplayURL ?? inst.m_URLRequested ?? inst.URL ?? inst.m_URL ?? "").trim();
        return { matched: true, url };
      }
    }
  }
  return { matched: false, url: "" };
}

/**
 * Classifies the active SteamOS virtual keyboard target into one of four voice post-processing profiles:
 * - `"search"`: Native React search/filter bars (`type="search"`, `strEnterKeyLabel="Search"/"搜索"`, `/search` route, dedicated search URLs) -> skip offline FireRedPunc + strip trailing sentence punctuation + space-separate internal pauses.
 * - `"literal"`: URL, IP, port, email, numeric, or endpoint inputs -> skip offline FireRedPunc + normalize fullwidth `.`/`:` between ASCII tokens.
 * - `"browser"`: Out-of-process embedded `BrowserView` pages (Steam Store / Community / Profile webviews) or single-line `GameAPIOSK` prompts -> strip trailing period ONLY on isolated short terms while keeping full punctuation on multi-clause reviews/comments.
 * - `"prose"`: Friends Chat, Group Chat, Notes, `<textarea>`, `[contenteditable]`, and full-sentence dictation -> full punctuation preserved.
 */
export function detectVoiceInputContext(
  binding: KeyboardBinding,
  panel?: HTMLElement,
): VoiceInputContext {
  try {
    const mgr = asRecord(binding.manager);
    const activeProps = asRecord(mgr?.m_ActiveElementProps);

    const candidateWindows = new Set<Record<string, any>>();
    const ownerWin = asRecord(mgr?.m_ownerWindow);
    if (ownerWin) candidateWindows.add(ownerWin);
    const rootWin = asRecord(binding.root?.ownerDocument?.defaultView);
    if (rootWin) candidateWindows.add(rootWin);
    const panelWin = asRecord(panel?.ownerDocument?.defaultView);
    if (panelWin) candidateWindows.add(panelWin);
    if (typeof window !== "undefined") candidateWindows.add(asRecord(window)!);
    for (const d of discoverDocuments()) {
      const w = asRecord(d.defaultView);
      if (w) candidateWindows.add(w);
    }

    // 1. Authoritative VirtualKeyboardRef match against embedded CEF BrowserView instances (Store / Profile / Community)
    const bv = findMatchingBrowserViewUrl(binding, candidateWindows);
    if (bv.matched) {
      if (bv.url && DEDICATED_SEARCH_URL_RE.test(bv.url)) {
        return "search";
      }
      return "browser";
    }

    // 2. Explicit VirtualKeyboardManager active element props (strEnterKeyLabel / inputType)
    const enterLabel = String(
      (typeof mgr?.GetEnterKeyLabel === "function" ? mgr.GetEnterKeyLabel() : undefined) ??
        activeProps?.strEnterKeyLabel ??
        "",
    ).trim();
    if (
      enterLabel &&
      (SEARCH_ENTER_LABEL_RE.test(enterLabel) || enterLabel.toLowerCase().includes("searchenterkeylabel"))
    ) {
      return "search";
    }
    const propType = String(
      activeProps?.type ?? activeProps?.inputType ?? activeProps?.strInputType ?? "",
    )
      .trim()
      .toLowerCase();
    if (propType === "search") return "search";
    if (propType === "url" || propType === "email" || propType === "tel" || propType === "number") {
      return "literal";
    }

    // 3. Focused editable DOM element inspection
    const editable = resolveFocusedEditableElement(binding, panel);
    if (editable) {
      const rec = asRecord(editable)!;
      const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
      const hasCeAttr =
        typeof rec.hasAttribute === "function" ? Boolean(rec.hasAttribute("contenteditable")) : false;
      const ceAttr = readAttrSafe(rec, "contenteditable").trim().toLowerCase();
      const isMultiline =
        tag === "TEXTAREA" ||
        rec.isContentEditable === true ||
        (hasCeAttr && (ceAttr === "" || ceAttr === "true" || ceAttr === "plaintext-only")) ||
        ceAttr === "true" ||
        ceAttr === "plaintext-only" ||
        readAttrSafe(rec, "aria-multiline").trim().toLowerCase() === "true";
      if (isMultiline) {
        return "prose";
      }

      const rawType = String(rec.type ?? readAttrSafe(rec, "type") ?? "").trim().toLowerCase();
      const role = readAttrSafe(rec, "role").trim().toLowerCase();
      const inputMode = String(rec.inputMode ?? readAttrSafe(rec, "inputmode") ?? "").trim().toLowerCase();
      const enterHint = String(rec.enterKeyHint ?? readAttrSafe(rec, "enterkeyhint") ?? "").trim().toLowerCase();

      if (rawType === "search" || role === "searchbox" || enterHint === "search" || inputMode === "search") {
        return "search";
      }
      try {
        if (typeof rec.closest === "function" && rec.closest('[role="search"]')) {
          return "search";
        }
      } catch {
        /* ignore */
      }

      if (
        rawType === "url" ||
        rawType === "email" ||
        rawType === "tel" ||
        rawType === "number" ||
        inputMode === "url" ||
        inputMode === "email" ||
        inputMode === "numeric" ||
        inputMode === "decimal" ||
        inputMode === "tel"
      ) {
        return "literal";
      }

      const hintBlob = [
        rec.placeholder,
        readAttrSafe(rec, "placeholder"),
        readAttrSafe(rec, "aria-label"),
        rec.name,
        readAttrSafe(rec, "name"),
        rec.id,
        readAttrSafe(rec, "id"),
        activeProps?.placeholder,
      ]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .join(" ");

      if (hintBlob) {
        const hasProse = PROSE_EXCLUSION_RE.test(hintBlob);
        if (!hasProse && SEARCH_HINT_RE.test(hintBlob)) return "search";
        if (!hasProse && LITERAL_HINT_RE.test(hintBlob)) return "literal";
        if (hasProse) return "prose";
      }
    }

    // 4. SteamUI active window route (/search vs /gameapiosk single-line dialog)
    const routeWin = ownerWin ?? rootWin;
    const loc = asRecord(routeWin?.location);
    const pathname = String(loc?.pathname ?? "").trim().toLowerCase();
    const hash = String(loc?.hash ?? "").trim().toLowerCase();
    if (
      /^\/(library\/)?search(\/|$)/i.test(pathname) ||
      /^#?\/(library\/)?search(\/|$)/i.test(hash)
    ) {
      return "search";
    }

    const isGameApiOsk = /gameapiosk/i.test(pathname) || /gameapiosk/i.test(hash);
    if (isGameApiOsk && mgr?.m_bDismissOnEnter === true) {
      const ownerBodyText = String(
        asRecord(asRecord(routeWin?.document)?.body)?.textContent ?? "",
      ).slice(0, 320);
      if (PROSE_EXCLUSION_RE.test(ownerBodyText)) return "prose";
      if (SEARCH_HINT_RE.test(ownerBodyText)) return "search";
      return "browser";
    }
  } catch {
    /* default safely to full prose punctuation */
  }
  return "prose";
}

const VOICE_CURSOR_DOC_CSS = `
[data-kb-voice-active="1"], [data-kb-cursor-scrub="1"] {
  position: relative;
}
.kb-osk-voice-border {
  position: absolute;
  inset: -8px;
  width: calc(100% + 16px);
  height: calc(100% + 16px);
  pointer-events: none;
  z-index: 19;
  opacity: 0;
  transition: opacity 150ms ease;
}
[data-kb-voice-active="1"] .kb-osk-voice-border {
  opacity: 1;
}
.kb-osk-voice-gap-fallback {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0;
  transition: opacity 150ms ease;
}
[data-kb-voice-active="1"] .kb-osk-voice-gap-fallback {
  opacity: 1;
}
[data-kb-voice-active="1"]:not([data-kb-styled="1"]) > .Panel {
  position: relative;
  z-index: 1;
  background: transparent !important;
}
.kb-osk-voice-pill {
  position: absolute;
  top: 6px;
  right: 10px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #e9f9ff;
  background: rgba(12, 18, 28, 0.88);
  border: 1px solid rgba(98, 217, 245, 0.26);
  box-shadow: 0 3px 12px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  z-index: 22;
  opacity: 0;
  transform: translateY(-3px);
  transition: opacity 140ms ease, transform 140ms ease;
}
.kb-osk-voice-pill[data-kb-open="1"] {
  opacity: 0.74;
  transform: translateY(0);
}
.kb-osk-voice-pill[data-kb-tone="err"] {
  color: #ffd8d6;
  border-color: rgba(255, 110, 105, 0.72);
}
[data-kb-voice-key="1"] {
  position: relative !important;
}
[data-kb-voice-key="1"]::after {
  content: "";
  position: absolute;
  top: 5px;
  right: 6px;
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--kb-voice-wave-color, #62d9f5);
  opacity: 0.72;
  box-shadow: 0 0 6px var(--kb-voice-wave-color, #62d9f5);
  pointer-events: none;
}
[data-kb-voice-active="1"] [data-kb-voice-key="1"]::after {
  opacity: 1;
  transform: scale(1.35);
}
[data-kb-cursor-scrub="1"] [data-key]:not([data-key=" "]) {
  opacity: 0.34 !important;
  transition: opacity 110ms ease !important;
}
[data-kb-cursor-scrub="1"] [data-key=" "] {
  position: relative !important;
}
[data-kb-cursor-scrub="1"] [data-key=" "]::after {
  content: "◀   ●   ▶";
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--kb-accent-color, #62d9f5);
  pointer-events: none;
}
`;

function ensureVoiceCursorDocStyle(doc: Document): void {
  if (doc.querySelector('style[data-kb-voice-cursor="1"]')) return;
  const st = doc.createElement("style");
  st.setAttribute("data-kb-voice-cursor", "1");
  st.textContent = VOICE_CURSOR_DOC_CSS;
  (doc.head || doc.documentElement)?.appendChild(st);
}

interface AttachedBindingState {
  binding: KeyboardBinding;
  panel: HTMLElement;
  cleanup: () => void;
}

export class VoiceAndCursorController {
  private readonly app: KeyboardBuddyApp;
  private state?: PluginState;
  private watcher?: NativeWatcher;
  private attached = new Map<number, AttachedBindingState>();
  private readonly waveform = new VoiceBorderWaveformRenderer();
  private unsubVoiceEvents?: () => void;
  private activeVoiceBinding?: KeyboardBinding;
  private pttHeld = false;
  private disposed = false;

  constructor(app: KeyboardBuddyApp) {
    this.app = app;
    this.unsubVoiceEvents = this.app.subscribeVoiceState((evt) => this.handleVoiceEvent(evt));
    this.watcher = watchKeyboards(
      (b) => this.attachBinding(b),
      (b) => this.detachBinding(b.id),
      (b) => this.refreshBindingStamps(b),
    );
  }

  setState(state?: PluginState): void {
    if (this.disposed) return;
    this.state = state;
    this.waveform.setOpacityPct(state?.voice?.waveformOpacityPct);
    if (state?.voice && !state.voice.enabled && this.pttHeld) {
      this.cancelVoicePtt();
    }
    if (state?.voice && !state.voice.waveformEnabled) {
      this.waveform.reset();
    }
    for (const entry of this.attached.values()) {
      this.stampVoiceHoldKey(entry.panel);
    }
  }

  private get voiceEnabled(): boolean {
    return this.state?.voice?.enabled ?? true;
  }

  private get waveformEnabled(): boolean {
    return (this.state?.voice?.enabled ?? true) && (this.state?.voice?.waveformEnabled ?? true);
  }

  private get spaceCursorEnabled(): boolean {
    return this.state?.voice?.spaceCursorEnabled ?? true;
  }

  private get holdKeyPref(): VoiceHoldKeyId {
    return this.state?.voice?.holdKey ?? "SwitchKeys_Layout";
  }

  private get physicalShortcutPref(): VoicePhysicalShortcutId {
    return this.state?.voice?.physicalShortcut ?? "both";
  }

  private handleVoiceEvent(evt: VoiceStateEvent): void {
    if (this.disposed) return;
    this.waveform.onVoiceEvent(evt, this.waveformEnabled);
    if (evt.phase === "committed" && evt.text && !evt.committedViaIbus) {
      const targetBinding = this.activeVoiceBinding ?? Array.from(this.attached.values())[0]?.binding;
      try {
        targetBinding?.manager?.HandleVirtualKeyDown?.(evt.text, false);
      } catch {
        /* resilient across SteamUI builds */
      }
    }
  }

  private startVoicePtt(binding: KeyboardBinding, source: string): void {
    if (!this.voiceEnabled || this.pttHeld) return;
    const sensitive = isSensitiveInputContext(binding);
    if (sensitive) return;
    const panel = this.attached.get(binding.id)?.panel;
    const inputContext = detectVoiceInputContext(binding, panel);
    this.pttHeld = true;
    this.activeVoiceBinding = binding;
    if (this.waveformEnabled) {
      this.waveform.onVoiceEvent({ phase: "listening", sessionId: 0, level: 0.08 }, true);
    }
    void this.app.runRpc((rpc) =>
      rpc.voiceStart
        ? rpc.voiceStart(source, false, inputContext)
        : Effect.succeed({ ok: false, error: "voiceStart unavailable" }),
    ).then((res) => {
      if (res && !res.ok) {
        this.pttHeld = false;
        this.waveform.onVoiceEvent(
          { phase: "error", sessionId: 0, error: res.error || "Voice unavailable" },
          this.waveformEnabled,
        );
      }
    }).catch(() => {
      this.pttHeld = false;
    });
  }

  private stopVoicePtt(): void {
    if (!this.pttHeld) return;
    this.pttHeld = false;
    void this.app.runRpc((rpc) => (rpc.voiceStop ? rpc.voiceStop() : Effect.succeed({ ok: false }))).catch(() => {});
  }

  private cancelVoicePtt(): void {
    this.pttHeld = false;
    this.waveform.reset();
    void this.app.runRpc((rpc) => (rpc.voiceCancel ? rpc.voiceCancel() : Effect.succeed({ ok: false }))).catch(() => {});
  }

  private stampVoiceHoldKey(panel: HTMLElement): void {
    for (const old of Array.from(panel.querySelectorAll<HTMLElement>('[data-kb-voice-key="1"]'))) {
      old.removeAttribute("data-kb-voice-key");
    }
    if (!this.voiceEnabled) return;
    const target = resolveVoiceHoldKeyElement(panel, this.holdKeyPref);
    if (target) {
      target.setAttribute("data-kb-voice-key", "1");
    }
  }

  private refreshBindingStamps(binding: KeyboardBinding): void {
    const entry = this.attached.get(binding.id);
    if (!entry) return;
    this.stampVoiceHoldKey(entry.panel);
  }

  private isBindingVisible(binding: KeyboardBinding, panel: HTMLElement): boolean {
    if (!panel.isConnected) return false;
    const r = panel.getBoundingClientRect();
    return r.width > 40 && r.height > 40;
  }

  private dispatchArrowSteps(binding: KeyboardBinding, panel: HTMLElement, steps: number): void {
    if (steps === 0) return;
    const clampedSteps = steps > 0 ? Math.min(16, steps) : Math.max(-16, steps);
    const shiftState = Number(asRecord(asRecord(binding.keyboard.state)?.toggleStates)?.Shift ?? 0);
    const shifted = shiftState > 0;

    // Layer 1: Direct synchronous clamped DOM selection update (0ms lag, hard-clamped to [0, value.length])
    const editable = resolveFocusedEditableElement(binding, panel);
    if (editable && applyClampedDomCursorStep(editable, clampedSteps, shifted) === "handled") {
      return;
    }

    const key = clampedSteps > 0 ? "ArrowRight" : "ArrowLeft";
    const count = Math.abs(clampedSteps);

    // Layer 2: Direct virtual buffer callback (e.g. VR/custom SteamUI text buffers that clamp in JS)
    const mgr = asRecord(binding.manager);
    const customOnText =
      mgr?.m_fnVROnTextEnteredOverride ?? asRecord(mgr?.m_ActiveElementProps)?.onTextEntered;
    if (typeof customOnText === "function") {
      for (let i = 0; i < count; i++) {
        try {
          customOnText(key);
        } catch {
          /* isolate */
        }
      }
      return;
    }

    // Layer 3: External BrowserView / XWayland StandaloneKeyboard (protected by scrub focus shield)
    for (let i = 0; i < count; i++) {
      try {
        binding.manager.HandleVirtualKeyDown(key, shifted);
      } catch {
        /* isolate */
      }
    }
  }

  private triggerNativeKeyTap(binding: KeyboardBinding, keyEl: HTMLElement, fallbackKey: string): void {
    try {
      if (typeof binding.keyboard.TypeKey === "function") {
        binding.keyboard.TypeKey(keyEl);
        return;
      }
    } catch {
      /* fallback below */
    }
    try {
      binding.manager.HandleVirtualKeyDown(fallbackKey, false);
    } catch {
      /* isolate */
    }
  }

  private attachBinding(binding: KeyboardBinding): void {
    this.detachBinding(binding.id);
    const panel =
      binding.keyboard.m_keyboardDiv && binding.keyboard.m_keyboardDiv !== binding.root
        ? binding.keyboard.m_keyboardDiv
        : binding.root;
    const doc = binding.root.ownerDocument;
    if (!doc) return;
    ensureVoiceCursorDocStyle(doc);

    this.waveform.attachPanel(panel);
    this.stampVoiceHoldKey(panel);

    const touchSpace = new SpacebarCursorScrubber();
    const padSpace = new SpacebarCursorScrubber();
    const chordTracker = new PhysicalVoiceChordTracker();

    let touchSpaceId: number | undefined;
    let touchSpaceEl: HTMLElement | undefined;
    let touchSpaceTimer: ReturnType<typeof setTimeout> | undefined;

    let touchVoiceId: number | undefined;
    let touchVoiceLatched = false;
    let touchVoiceTimer: ReturnType<typeof setTimeout> | undefined;

    let padSpaceHand: "left" | "right" | undefined;
    let padSpaceEl: HTMLElement | undefined;
    let padSpaceTimer: ReturnType<typeof setTimeout> | undefined;

    let padVoiceHand: "left" | "right" | undefined;
    let padVoiceEl: HTMLElement | undefined;
    let padVoiceLatched = false;
    let padVoiceTimer: ReturnType<typeof setTimeout> | undefined;

    const lastPadAnalog: { left: { x: number; y: number }; right: { x: number; y: number } } = {
      left: { x: 0, y: 0 },
      right: { x: 0, y: 0 },
    };

    let scrubShieldReleaseTimer: ReturnType<typeof setTimeout> | undefined;
    const activeShieldSpans = new Set<HTMLElement>();

    const onBoundaryKeyDownCapture = (ev: KeyboardEvent) => {
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
      const target = ev.target;
      if (!isEditableTextTarget(target)) return;
      const rec = asRecord(target);
      if (rec && typeof rec.selectionStart === "number") {
        const len = typeof rec.value === "string" ? rec.value.length : 0;
        const s = rec.selectionStart;
        const e = typeof rec.selectionEnd === "number" ? rec.selectionEnd : s;
        if ((ev.key === "ArrowLeft" && s <= 0 && e <= 0) || (ev.key === "ArrowRight" && s >= len && e >= len)) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      }
    };

    const releaseScrubFocusShield = () => {
      if (scrubShieldReleaseTimer !== undefined) {
        clearTimeout(scrubShieldReleaseTimer);
        scrubShieldReleaseTimer = undefined;
      }
      for (const sp of Array.from(activeShieldSpans)) {
        sp.ownerDocument?.removeEventListener("keydown", onBoundaryKeyDownCapture, true);
        sp.remove();
      }
      activeShieldSpans.clear();
    };

    const engageScrubFocusShield = () => {
      if (scrubShieldReleaseTimer !== undefined) {
        clearTimeout(scrubShieldReleaseTimer);
        scrubShieldReleaseTimer = undefined;
      }
      const docs = new Set<Document>([doc, ...discoverDocuments()]);
      const ownerDoc = asRecord(asRecord(binding.manager)?.m_ownerWindow)?.document as Document | undefined;
      if (ownerDoc?.nodeType === 9) docs.add(ownerDoc);
      for (const d of docs) {
        if (d.querySelector('[data-kb-injected="scrub-guard"]')) continue;
        const guard = d.createElement("span");
        // Satisfies SteamUI BShouldSwallowEventForTextInputWorkaround: .gpfocus + class containing "virtualkeyboard"
        guard.className = "gpfocus virtualkeyboard_kb_scrub_guard";
        guard.setAttribute("data-kb-injected", "scrub-guard");
        guard.setAttribute("aria-hidden", "true");
        guard.style.display = "none";
        const host = d === doc ? panel : (d.body || d.documentElement);
        host?.appendChild(guard);
        d.addEventListener("keydown", onBoundaryKeyDownCapture, true);
        activeShieldSpans.add(guard);
      }
    };

    const setScrubVisual = (on: boolean) => {
      if (on) {
        panel.setAttribute("data-kb-cursor-scrub", "1");
        engageScrubFocusShield();
      } else {
        panel.removeAttribute("data-kb-cursor-scrub");
        if (scrubShieldReleaseTimer !== undefined) clearTimeout(scrubShieldReleaseTimer);
        scrubShieldReleaseTimer = setTimeout(releaseScrubFocusShield, 220);
      }
    };

    const hasImeCandidates = (): boolean =>
      Boolean(panel.querySelector('[data-key^="IME_LUT_Select_"]'));

    const clearTimer = (t: ReturnType<typeof setTimeout> | undefined) => {
      if (t !== undefined) clearTimeout(t);
    };

    // --- 1. Touchscreen Capture: Spacebar Cursor Scrubbing + Voice Key Hold ---
    const onTouchStart = (ev: TouchEvent) => {
      if (this.disposed || ev.changedTouches.length !== 1) return;
      const touch = ev.changedTouches[0];
      const target = touch.target as HTMLElement | null;
      if (!target || !panel.contains(target)) return;
      const keyEl = target.closest<HTMLElement>("[data-key]");
      if (!keyEl) return;
      const dk = keyEl.getAttribute("data-key") || "";

      if (dk === " " && this.spaceCursorEnabled && touchSpaceId === undefined) {
        const now = performance.now();
        touchSpaceId = touch.identifier;
        touchSpaceEl = keyEl;
        touchSpace.begin(touch.clientX, touch.clientY, now, hasImeCandidates());
        clearTimer(touchSpaceTimer);
        touchSpaceTimer = setTimeout(() => {
          if (touchSpace.latchByTimer(performance.now())) {
            purgeNativeTouchState(binding);
            purgeLongPressSlots(binding);
            setScrubVisual(true);
          }
        }, SPACE_CURSOR_HOLD_MS);
        return;
      }

      const voiceEl = this.voiceEnabled ? resolveVoiceHoldKeyElement(panel, this.holdKeyPref) : undefined;
      if (voiceEl && keyEl === voiceEl && touchVoiceId === undefined) {
        touchVoiceId = touch.identifier;
        touchVoiceLatched = false;
        clearTimer(touchVoiceTimer);
        touchVoiceTimer = setTimeout(() => {
          if (touchVoiceId === touch.identifier) {
            touchVoiceLatched = true;
            purgeNativeTouchState(binding);
            purgeLongPressSlots(binding);
            this.startVoicePtt(binding, "osk_touch");
          }
        }, VOICE_KEY_HOLD_MS);
      }
    };

    const onTouchMove = (ev: TouchEvent) => {
      if (touchSpaceId !== undefined) {
        for (let i = 0; i < ev.changedTouches.length; i++) {
          const t = ev.changedTouches[i];
          if (t.identifier !== touchSpaceId) continue;
          const res = touchSpace.move(t.clientX, t.clientY, performance.now());
          if (res.newlyLatched) {
            clearTimer(touchSpaceTimer);
            touchSpaceTimer = undefined;
            purgeNativeTouchState(binding);
            purgeLongPressSlots(binding);
            setScrubVisual(true);
          }
          if (touchSpace.isLatched()) {
            if (res.steps !== 0) this.dispatchArrowSteps(binding, panel, res.steps);
            ev.stopImmediatePropagation();
            ev.preventDefault();
          }
          break;
        }
      }
    };

    const onTouchEndOrCancel = (ev: TouchEvent, isCancel: boolean) => {
      for (let i = 0; i < ev.changedTouches.length; i++) {
        const t = ev.changedTouches[i];
        if (touchSpaceId !== undefined && t.identifier === touchSpaceId) {
          clearTimer(touchSpaceTimer);
          touchSpaceTimer = undefined;
          touchSpaceId = undefined;
          touchSpaceEl = undefined;
          const wasLatched = touchSpace.isLatched();
          touchSpace.end();
          setScrubVisual(false);
          if (wasLatched) {
            purgeNativeTouchState(binding);
            ev.stopImmediatePropagation();
            ev.preventDefault();
          }
        }
        if (touchVoiceId !== undefined && t.identifier === touchVoiceId) {
          clearTimer(touchVoiceTimer);
          touchVoiceTimer = undefined;
          touchVoiceId = undefined;
          if (touchVoiceLatched) {
            touchVoiceLatched = false;
            if (isCancel) this.cancelVoicePtt();
            else this.stopVoicePtt();
            purgeNativeTouchState(binding);
            ev.stopImmediatePropagation();
            ev.preventDefault();
          }
        }
      }
    };

    const onTouchEnd = (ev: TouchEvent) => onTouchEndOrCancel(ev, false);
    const onTouchCancel = (ev: TouchEvent) => onTouchEndOrCancel(ev, true);

    doc.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    doc.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    doc.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
    doc.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: false });

    // --- 2. Trackpad Click Hold on Spacebar / Voice Key + Physical Gamepad PTT (L1+R1 / R3) ---
    // Note: Valve's KeyDown(e) immediately invokes TypeKey(t) on vgp_onbuttondown for non-extended keys.
    // Intercepting vgp_onbuttondown in capture phase defers tap execution until release (< threshold),
    // while >= threshold cleanly latches Spacebar Cursor Scrubbing or Voice PTT without stray side effects!
    const onPanelVgpDownCapture = (ev: Event) => {
      if (this.disposed) return;
      const target = ev.target as HTMLElement | null;
      if (!target || !panel.contains(target)) return;
      const keyEl = target.closest<HTMLElement>("[data-key]");
      if (!keyEl) return;
      const dk = keyEl.getAttribute("data-key") || "";
      const detail = asRecord((ev as CustomEvent).detail);
      const src = Number(detail?.source);
      const hand: "left" | "right" = src === 5 ? "left" : "right";

      if (dk === " " && this.spaceCursorEnabled && !hasImeCandidates() && padSpaceHand === undefined) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        padSpaceHand = hand;
        padSpaceEl = keyEl;
        const raw = lastPadAnalog[hand];
        const panelWidth = Math.max(320, panel.getBoundingClientRect().width || 640);
        padSpace.begin(raw.x * panelWidth * 0.5, raw.y * 120, performance.now(), false);
        clearTimer(padSpaceTimer);
        padSpaceTimer = setTimeout(() => {
          if (padSpace.latchByTimer(performance.now())) {
            setScrubVisual(true);
          }
        }, SPACE_CURSOR_HOLD_MS);
        return;
      }

      const voiceEl = this.voiceEnabled ? resolveVoiceHoldKeyElement(panel, this.holdKeyPref) : undefined;
      if (voiceEl && keyEl === voiceEl && padVoiceHand === undefined) {
        ev.stopImmediatePropagation();
        ev.preventDefault();
        padVoiceHand = hand;
        padVoiceEl = keyEl;
        padVoiceLatched = false;
        clearTimer(padVoiceTimer);
        padVoiceTimer = setTimeout(() => {
          if (padVoiceHand === hand) {
            padVoiceLatched = true;
            this.startVoicePtt(binding, "osk_pad_key");
          }
        }, VOICE_KEY_HOLD_MS);
      }
    };

    const onPanelVgpUpCapture = (ev: Event) => {
      if (padSpaceHand !== undefined || padVoiceHand !== undefined) {
        const target = ev.target as HTMLElement | null;
        if (target && panel.contains(target)) {
          ev.stopImmediatePropagation();
          ev.preventDefault();
        }
      }
    };

    panel.addEventListener("vgp_onbuttondown", onPanelVgpDownCapture, true);
    panel.addEventListener("vgp_onbuttonup", onPanelVgpUpCapture, true);

    // Block R3 / L1+R1 chord from leaking into background Steam windows while OSK is open
    const onDocVgpCapture = (ev: Event) => {
      if (!this.voiceEnabled || !this.isBindingVisible(binding, panel)) return;
      const detail = asRecord((ev as CustomEvent).detail);
      const b = Number(detail?.button);
      const mode = this.physicalShortcutPref;
      if (
        (b === PAD_BTN_RSTICK_CLICK && (mode === "both" || mode === "r3")) ||
        ((b === PAD_BTN_BUMPER_LEFT || b === PAD_BTN_BUMPER_RIGHT) && chordTracker.isActive())
      ) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    doc.addEventListener("vgp_onbuttondown", onDocVgpCapture, true);
    doc.addEventListener("vgp_onbuttonup", onDocVgpCapture, true);

    const subs: Subscription[] = [];
    const tp = binding.keyboard.m_trackpadInput;
    if (tp) {
      if (typeof tp.RegisterForAnalog === "function") {
        subs.push(
          tp.RegisterForAnalog((pad: number, _ctrl: number, rx: number, ry: number) => {
            const hand: "left" | "right" | undefined =
              pad === PAD_BTN_LPAD_TOUCH ? "left" : pad === PAD_BTN_RPAD_TOUCH ? "right" : undefined;
            if (!hand) return;
            lastPadAnalog[hand] = { x: rx, y: ry };
            if (padSpaceHand === hand && padSpace.isActive()) {
              const panelWidth = Math.max(320, panel.getBoundingClientRect().width || 640);
              const res = padSpace.move(rx * panelWidth * 0.5, ry * 120, performance.now());
              if (res.newlyLatched) {
                clearTimer(padSpaceTimer);
                padSpaceTimer = undefined;
                setScrubVisual(true);
              }
              if (padSpace.isLatched() && res.steps !== 0) {
                this.dispatchArrowSteps(binding, panel, res.steps);
              }
            }
          }),
        );
      }

      const onPadBtn = (
        btnOrEv: PadButtonCallbackArg | undefined,
        isDown: boolean,
        sourceType?: number,
        controllerIndex?: number,
        bRepeat?: boolean,
      ) => {
        const norm = normalizePadButtonArgs(btnOrEv, sourceType, controllerIndex, bRepeat);
        if (!norm || (isDown && norm.bRepeat)) return;
        const btn = norm.button;

        // Release handling for trackpad-held Spacebar / Voice Hold Key
        if (!isDown) {
          const releasedLeft = btn === PAD_BTN_LPAD_CLICK || btn === PAD_BTN_TRIGGER_LEFT;
          const releasedRight = btn === PAD_BTN_RPAD_CLICK || btn === PAD_BTN_TRIGGER_RIGHT;
          if (
            (padSpaceHand === "left" && releasedLeft) ||
            (padSpaceHand === "right" && releasedRight)
          ) {
            clearTimer(padSpaceTimer);
            padSpaceTimer = undefined;
            const keyEl = padSpaceEl;
            padSpaceHand = undefined;
            padSpaceEl = undefined;
            const { shouldTypeNativeSpace } = padSpace.end();
            setScrubVisual(false);
            if (shouldTypeNativeSpace && keyEl) {
              this.triggerNativeKeyTap(binding, keyEl, " ");
            }
          }
          if (
            (padVoiceHand === "left" && releasedLeft) ||
            (padVoiceHand === "right" && releasedRight)
          ) {
            clearTimer(padVoiceTimer);
            padVoiceTimer = undefined;
            const keyEl = padVoiceEl;
            const wasLatched = padVoiceLatched;
            padVoiceHand = undefined;
            padVoiceEl = undefined;
            padVoiceLatched = false;
            if (wasLatched) {
              this.stopVoicePtt();
            } else if (keyEl) {
              const dk = keyEl.getAttribute("data-key") || "SwitchKeys_Layout";
              this.triggerNativeKeyTap(binding, keyEl, dk);
            }
          }
        }

        // Physical Gamepad PTT (R3 or L1+R1 chord) while OSK is open
        if (this.voiceEnabled && this.isBindingVisible(binding, panel)) {
          const act = chordTracker.onButton(btn, isDown, this.physicalShortcutPref);
          if (act === "start") {
            this.startVoicePtt(binding, "gamepad_chord");
          } else if (act === "stop") {
            this.stopVoicePtt();
          }
        }
      };

      if (typeof tp.RegisterForGamepadButtonDown === "function") {
        subs.push(
          tp.RegisterForGamepadButtonDown((b, s, c, r) => onPadBtn(b, true, s, c, r)),
        );
      }
      if (typeof tp.RegisterForGamepadButtonUp === "function") {
        subs.push(
          tp.RegisterForGamepadButtonUp((b, s, c) => onPadBtn(b, false, s, c, false)),
        );
      }
    }

    const cleanup = () => {
      clearTimer(touchSpaceTimer);
      clearTimer(touchVoiceTimer);
      clearTimer(padSpaceTimer);
      clearTimer(padVoiceTimer);
      panel.removeAttribute("data-kb-cursor-scrub");
      releaseScrubFocusShield();
      doc.removeEventListener("touchstart", onTouchStart, true);
      doc.removeEventListener("touchmove", onTouchMove, true);
      doc.removeEventListener("touchend", onTouchEnd, true);
      doc.removeEventListener("touchcancel", onTouchCancel, true);
      panel.removeEventListener("vgp_onbuttondown", onPanelVgpDownCapture, true);
      panel.removeEventListener("vgp_onbuttonup", onPanelVgpUpCapture, true);
      doc.removeEventListener("vgp_onbuttondown", onDocVgpCapture, true);
      doc.removeEventListener("vgp_onbuttonup", onDocVgpCapture, true);
      for (const s of subs) unregisterSubscription(s);
      for (const old of Array.from(panel.querySelectorAll<HTMLElement>('[data-kb-voice-key="1"]'))) {
        old.removeAttribute("data-kb-voice-key");
      }
      this.waveform.detachPanel(panel);
    };

    this.attached.set(binding.id, { binding, panel, cleanup });
  }

  private detachBinding(id: number): void {
    const entry = this.attached.get(id);
    if (!entry) return;
    if (this.activeVoiceBinding?.id === id && this.pttHeld) {
      this.cancelVoicePtt();
    }
    entry.cleanup();
    this.attached.delete(id);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.pttHeld) this.cancelVoicePtt();
    this.unsubVoiceEvents?.();
    this.unsubVoiceEvents = undefined;
    this.watcher?.stop();
    this.watcher = undefined;
    for (const entry of this.attached.values()) {
      entry.cleanup();
    }
    this.attached.clear();
    this.waveform.dispose();
  }
}
