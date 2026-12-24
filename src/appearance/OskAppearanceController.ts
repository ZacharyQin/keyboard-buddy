import { getKeyboardWallpaperData, getState, setAppearanceConfig } from "../backend";
import {
  computeTrackpadSpanRatio,
  normalizePadButtonArgs,
  projectTrackpadAnalog,
  SoftTriggerArbitrator,
  TrackpadDirectMapper,
  triggerKeyboardGeometryScan,
  type PadButtonCallbackArg,
} from "../swipe/native-osk";
import {
  installSafeCallbackInterceptor,
  isSteamVkmShowing,
  OskSafetyFuse,
  probePassiveFocusContract,
  probeTrackpadPipelineContract,
  type SafeInterceptorHandle,
} from "../swipe/safety-contract";
import {
  setSoftTriggerLease,
  subscribeSoftTrigger,
  syncSoftTriggerThreshold,
  teardownSoftTriggerBridge,
} from "./softTriggerBridge";
import type { AppearanceConfig, OskAnchorPreset, PluginState } from "../types";
import {
  computeFloatingPlacement,
  DEFAULT_APPEARANCE_CONFIG,
  isPureNativeStockConfig,
  resolveOskTheme,
  rgbaString,
} from "./themes";

const ALL_SIX_LOCATIONS: OskAnchorPreset[] = [
  "center-bottom",
  "lower-left",
  "upper-left",
  "center-top",
  "upper-right",
  "lower-right",
];

const KB_ROOT_VAR_NAMES = [
  "--kb-key-height",
  "--kb-key-gap",
  "--kb-backdrop-blur",
  "--kb-key-radius",
  "--kb-key-pad",
  "--kb-key-border",
  "--kb-key-shadow",
  "--kb-key-font-size",
  "--kb-key-num-font-size",
  "--kb-key-sub-font-size",
  "--kb-key-mod-font-size",
  "--kb-key-icon-size",
  "--kb-ime-font-size",
  "--kb-ime-preedit-size",
  "--kb-ime-row-height",
  "--kb-ime-preedit-band",
  "--kb-ime-bottom-gap",
  "--kb-ime-right-guard",
  "--kb-ime-pill-bg",
  "--kb-ime-primary-border",
  "--kb-panel-pad",
  "--kb-wallpaper-url",
  "--kb-wallpaper-fit",
  "--kb-wallpaper-posy",
  "--kb-wallpaper-blur",
  "--kb-wallpaper-overscan",
  "--kb-scrim-fill",
  "--kb-key-bg",
  "--kb-meta-key-bg",
  "--kb-key-fg",
  "--kb-native-key-opacity",
  "--kb-accent-color",
  "--kb-trail-touch",
  "--kb-trail-left",
  "--kb-trail-right",
  "--kb-voice-wave-color",
  "--kb-pad-span-pct",
] as const;

const PAD_BTN_SECONDARY = 3; // X button -> Backspace + hold-to-repeat
const PAD_BTN_OPTIONS = 4; // Y button -> Space
const PAD_BTN_BUMPER_LEFT = 5; // L1 -> IME_LUT_Up (prev candidate page)
const PAD_BTN_BUMPER_RIGHT = 6; // R1 -> IME_LUT_Down (next candidate page)
const PAD_BTN_TRIGGER_LEFT = 7; // L2 -> Left pad click (when pad active) or Shift hold
const PAD_BTN_TRIGGER_RIGHT = 8; // R2 -> Right pad click (when pad active) or Enter
const PAD_BTN_LPAD_TOUCH = 19;
const PAD_BTN_LPAD_CLICK = 20;
const PAD_BTN_RPAD_TOUCH = 21;
const PAD_BTN_RPAD_CLICK = 22;

function unregisterTrackpadSub(sub: any): void {
  try {
    if (typeof sub?.Unregister === "function") sub.Unregister();
    else if (typeof sub?.unregister === "function") sub.unregister();
  } catch {
    /* ignore */
  }
}

interface PatchedVkmRecord {
  origShow: (...args: any[]) => any;
  origRotate?: (...args: any[]) => any;
  origLocations: string[];
  unsubShowing?: () => void;
}

interface PatchedNavTreeRecord {
  origActivate?: (...args: any[]) => any;
  origTakeFocus?: (...args: any[]) => any;
}

interface PatchedKbNodeRecord {
  origHover?: (...args: any[]) => any;
  origAnalog?: (...args: any[]) => any;
  analogInterceptor?: SafeInterceptorHandle;
  softTriggerArb?: SoftTriggerArbitrator;
  unsubSoftTrigger?: () => void;
  unsubTpTouchReset?: any;
  invalidateAndReprojectPads?: () => void;
}

interface CachedQamHostInfo {
  host?: HTMLElement;
  qamBrowser?: Record<string, any>;
  qamWin?: Window;
  embedded?: boolean;
}

const COMPACT_HIDDEN_KEYS = new Set([
  "·",
  "`",
  "~",
  "-",
  "_",
  "—",
  "=",
  "+",
  "Tab",
  "[",
  "{",
  "【",
  "]",
  "}",
  "】",
  "\\",
  "|",
  "、",
  "CapsLock",
  ";",
  ":",
  "；",
  "：",
  "'",
  "\"",
  "‘",
  "’",
  "“",
  "”",
  "/",
  "?",
  "？",
  "VKPaste",
]);

const META_EXACT_KEYS = new Set([
  "Shift",
  "Backspace",
  "Enter",
  "Tab",
  "CapsLock",
  "ArrowLeft",
  "ArrowRight",
]);

const MOD_LABEL_EXACT_KEYS = new Set([
  "Backspace",
  "Enter",
  "Shift",
  "Tab",
  "CapsLock",
]);

const REPEATABLE_PAD_KEYS = new Set(["Backspace", "ArrowLeft", "ArrowRight"]);

const KB_STAMP_ATTRS = [
  "data-kb-std-layout",
  "data-kb-pad-active",
  "data-kb-pad-layer",
  "data-kb-pad-hover",
  "data-kb-subpanel",
  "data-kb-row",
  "data-kb-key",
  "data-kb-row0-key",
  "data-kb-compact-hide",
  "data-kb-compact-bs",
  "data-kb-compact-enter",
  "data-kb-compact-lshift",
  "data-kb-keycap",
  "data-kb-meta-keycap",
  "data-kb-key-svg",
  "data-kb-key-img",
  "data-kb-key-label",
  "data-kb-key-sub",
  "data-kb-close-sub",
  "data-kb-mod-label",
  "data-kb-num-main",
  "data-kb-arrow-span",
  "data-kb-arrow-empty",
  "data-kb-has-ime",
  "data-kb-ime-has-aux",
  "data-kb-ime-expanded",
  "data-kb-ime-row",
  "data-kb-ime-slot",
  "data-kb-ime-aux",
  "data-kb-ime-aux-text",
  "data-kb-ime-cell",
  "data-kb-ime-pager",
  "data-kb-ime-empty",
  "data-kb-ime-pill",
  "data-kb-ime-primary",
  "data-kb-ime-text",
] as const;

function toggleAttr(el: Element, attr: string, on: boolean, val = "1"): void {
  if (on) {
    if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

function stampKeyButton(btn: HTMLElement, rowIdxHint = -1): void {
  if (btn.hasAttribute("parent-row")) return;
  const dk = btn.getAttribute("data-key") || "";
  const col = btn.getAttribute("data-key-col") || "";
  const rowAttr = btn.getAttribute("data-key-row");
  const isRow0 = rowIdxHint === 0 || rowAttr === "0";

  toggleAttr(btn, "data-kb-key", true);
  toggleAttr(btn, "data-kb-row0-key", isRow0);
  toggleAttr(btn, "data-kb-compact-hide", COMPACT_HIDDEN_KEYS.has(dk) || (dk === "Shift" && col !== "0"));
  toggleAttr(btn, "data-kb-compact-bs", dk === "Backspace" && isRow0);
  toggleAttr(btn, "data-kb-compact-enter", dk === "Enter");
  toggleAttr(btn, "data-kb-compact-lshift", dk === "Shift" && col === "0");

  const face = btn.firstElementChild as HTMLElement | null;
  if (!face || face.tagName !== "DIV" || face.hasAttribute("parent-row")) return;

  const isMeta = META_EXACT_KEYS.has(dk) || dk.startsWith("VK") || dk.startsWith("SwitchKeys");
  const isModText = MOD_LABEL_EXACT_KEYS.has(dk) || dk.startsWith("SwitchKeys");
  const isArrow = dk === "ArrowLeft" || dk === "ArrowRight";
  const isClose = dk === "VKClose";

  toggleAttr(face, "data-kb-keycap", true);
  toggleAttr(face, "data-kb-meta-keycap", isMeta);

  for (const svg of Array.from(face.querySelectorAll("svg"))) {
    toggleAttr(svg, "data-kb-key-svg", true);
  }
  for (const img of Array.from(face.querySelectorAll("img"))) {
    toggleAttr(img, "data-kb-key-img", true);
  }

  const spans: HTMLElement[] = [];
  for (const ch of Array.from(face.children)) {
    if (ch.tagName === "SPAN") spans.push(ch as HTMLElement);
  }

  if (isArrow) {
    for (const sp of spans) {
      const empty = !sp.textContent && sp.childElementCount === 0;
      toggleAttr(sp, "data-kb-arrow-empty", empty);
      toggleAttr(sp, "data-kb-arrow-span", !empty);
      toggleAttr(sp, "data-kb-key-label", false);
      toggleAttr(sp, "data-kb-key-sub", false);
    }
    return;
  }

  if (spans.length >= 2) {
    const first = spans[0];
    const last = spans[spans.length - 1];
    toggleAttr(first, "data-kb-close-sub", isClose);
    toggleAttr(first, "data-kb-key-sub", !isClose);
    toggleAttr(first, "data-kb-key-label", false);

    toggleAttr(last, "data-kb-key-label", true);
    toggleAttr(last, "data-kb-mod-label", isModText);
    toggleAttr(last, "data-kb-num-main", isRow0 && !isMeta);
    toggleAttr(last, "data-kb-key-sub", false);
    toggleAttr(last, "data-kb-close-sub", false);
  } else if (spans.length === 1) {
    const only = spans[0];
    const hideCloseLabel = isClose && Boolean(face.querySelector("svg"));
    toggleAttr(only, "data-kb-close-sub", hideCloseLabel);
    toggleAttr(only, "data-kb-key-label", !hideCloseLabel);
    toggleAttr(only, "data-kb-mod-label", !hideCloseLabel && isModText);
    toggleAttr(only, "data-kb-num-main", false);
    toggleAttr(only, "data-kb-key-sub", false);
  }
}

function stampImeRow(imeRow: HTMLElement): { auxText: string; candCount: number } {
  toggleAttr(imeRow, "data-kb-ime-row", true);
  let auxText = "";
  let candCount = 0;
  const kids = Array.from(imeRow.children) as HTMLElement[];
  for (let i = 0; i < kids.length; i++) {
    const slot = kids[i];
    toggleAttr(slot, "data-kb-ime-slot", true);
    const dk = slot.getAttribute("data-key") || "";
    const isPager = dk === "IME_LUT_Up" || dk === "IME_LUT_Down";
    const isCol = !isPager && (dk.startsWith("IME_LUT_") || slot.hasAttribute("data-key-col"));
    if (!isPager && !isCol && i === 0) {
      auxText = (slot.textContent || "").trim();
      toggleAttr(slot, "data-kb-ime-aux", true);
      toggleAttr(slot, "data-kb-ime-cell", false);
      toggleAttr(slot, "data-kb-ime-pager", false);
      toggleAttr(slot, "data-kb-ime-empty", false);
      const sp = slot.querySelector("span");
      if (sp) toggleAttr(sp, "data-kb-ime-aux-text", true);
    } else if (isPager) {
      toggleAttr(slot, "data-kb-ime-pager", true);
      toggleAttr(slot, "data-kb-ime-cell", false);
      toggleAttr(slot, "data-kb-ime-aux", false);
      toggleAttr(slot, "data-kb-ime-empty", false);
      const pill = slot.firstElementChild as HTMLElement | null;
      if (pill && pill.tagName === "DIV") {
        toggleAttr(pill, "data-kb-ime-pill", true);
        toggleAttr(pill, "data-kb-ime-primary", false);
      }
      const sp = slot.querySelector("span");
      if (sp) toggleAttr(sp, "data-kb-ime-text", true);
    } else if (isCol) {
      const txt = (slot.textContent || "").trim();
      const isEmpty = txt.length === 0;
      if (!isEmpty) candCount += 1;
      toggleAttr(slot, "data-kb-ime-cell", true);
      toggleAttr(slot, "data-kb-ime-pager", false);
      toggleAttr(slot, "data-kb-ime-aux", false);
      toggleAttr(slot, "data-kb-ime-empty", isEmpty);
      const pill = slot.firstElementChild as HTMLElement | null;
      if (pill && pill.tagName === "DIV") {
        toggleAttr(pill, "data-kb-ime-pill", true);
        toggleAttr(pill, "data-kb-ime-primary", slot.getAttribute("data-key-col") === "0" || slot.classList.contains("Col_0"));
      }
      const sp = slot.querySelector("span");
      if (sp) toggleAttr(sp, "data-kb-ime-text", true);
    }
  }
  return { auxText, candCount };
}

function syncImeChromeOverlay(panel: HTMLElement, hasIme: boolean, auxText: string, candCount: number): void {
  toggleAttr(panel, "data-kb-has-ime", hasIme);
  toggleAttr(panel, "data-kb-ime-has-aux", hasIme && auxText.length > 0);
  if (!hasIme || candCount === 0) {
    toggleAttr(panel, "data-kb-ime-expanded", false);
  }
  const lip = panel.querySelector<HTMLElement>(':scope > .kb-osk-ime-chrome > .kb-osk-ime-preedit-lip');
  if (lip && lip.textContent !== auxText) {
    lip.textContent = auxText;
  }
  const btn = panel.querySelector<HTMLElement>(':scope > .kb-osk-ime-chrome > .kb-osk-ime-expand-btn');
  if (btn) {
    const showBtn = hasIme && candCount > 0;
    toggleAttr(btn, "data-kb-visible", showBtn);
    toggleAttr(btn, "data-kb-expanded", showBtn && panel.getAttribute("data-kb-ime-expanded") === "1");
  }
}

function stampKeyboardStructure(panel: HTMLElement): void {
  let hasStandardRows = false;
  let foundIme = false;
  let imeAuxText = "";
  let imeCandCount = 0;
  for (const raw of Array.from(panel.children)) {
    if (raw.nodeType !== 1) continue;
    const child = raw as HTMLElement;
    if (child.hasAttribute("data-kb-injected")) continue;

    if (child.classList.contains("Row_IME")) {
      const info = stampImeRow(child);
      foundIme = info.candCount > 0 || info.auxText.length > 0;
      imeAuxText = info.auxText;
      imeCandCount = info.candCount;
      continue;
    }

    let matchedRow = -1;
    for (let r = 0; r <= 4; r++) {
      if (child.classList.contains(`Row_${r}`)) {
        matchedRow = r;
        break;
      }
    }
    if (matchedRow >= 0) {
      if (matchedRow === 1) hasStandardRows = true;
      toggleAttr(child, "data-kb-row", true, String(matchedRow));
      for (const btn of Array.from(child.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
        stampKeyButton(btn, matchedRow);
      }
      continue;
    }

    if (
      child.tagName === "DIV" &&
      child.childElementCount === 1 &&
      child.firstElementChild?.tagName?.toLowerCase() === "svg"
    ) {
      toggleAttr(child, "data-kb-pad-layer", true);
      continue;
    }

    if (child.classList.contains("Panel")) {
      toggleAttr(child, "data-kb-subpanel", true);
      for (const btn of Array.from(child.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
        stampKeyButton(btn, -1);
      }
    }
  }
  toggleAttr(panel, "data-kb-std-layout", hasStandardRows);
  syncImeChromeOverlay(panel, foundIme, imeAuxText, imeCandCount);
}

function unstampKeyboardStructure(panel: HTMLElement): void {
  for (const attr of KB_STAMP_ATTRS) {
    panel.removeAttribute(attr);
  }
  const selector = KB_STAMP_ATTRS.map((a) => `[${a}]`).join(",");
  for (const el of Array.from(panel.querySelectorAll<HTMLElement>(selector))) {
    for (const attr of KB_STAMP_ATTRS) {
      el.removeAttribute(attr);
    }
  }
}

interface WindowWallpaperSlot {
  wallpaperId: string;
  objectUrl: string;
  win: Window & typeof globalThis;
}

function asRec(val: unknown): Record<string, any> | undefined {
  return val !== null && (typeof val === "object" || typeof val === "function")
    ? (val as Record<string, any>)
    : undefined;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isEditableDomElement(el: unknown): boolean {
  const node = asRec(el);
  if (!node || node.nodeType !== 1) return false;
  const tag = String(node.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable === true) return true;
  const ce = typeof node.getAttribute === "function" ? String(node.getAttribute("contenteditable") || "") : "";
  return ce === "true" || ce === "plaintext-only";
}

let activeAppearanceController: OskAppearanceController | undefined;

export function registerAppearanceController(ctrl: OskAppearanceController | undefined): void {
  activeAppearanceController = ctrl;
}

export function notifyAppearanceStateChanged(state?: PluginState): void {
  activeAppearanceController?.setState(state);
}

/**
 * 0ms synchronous in-memory appearance patch broadcast from AppearancePage / QuickPanel.
 * Eliminates 2.4s polling delay when toggling Style Engine ON/OFF or scrubbing sliders.
 */
export function notifyAppearancePatchLive(patch: Partial<AppearanceConfig>): void {
  activeAppearanceController?.applyLivePatch(patch);
}

export class OskAppearanceController {
  private cfg: AppearanceConfig = { ...DEFAULT_APPEARANCE_CONFIG };
  private disposed = false;
  private scanTimer: ReturnType<typeof setInterval> | undefined;
  private patchedVkms = new WeakMap<object, PatchedVkmRecord>();
  private patchedNavTrees = new WeakMap<object, PatchedNavTreeRecord>();
  private patchedKbNodes = new WeakMap<object, PatchedKbNodeRecord>();
  private qamHostCache = new WeakMap<Document, CachedQamHostInfo>();
  private taggedQamHosts = new Set<HTMLElement>();
  private menuStoreCleanups = new Map<object, () => void>();
  private observedDocs = new Map<Document, MutationObserver>();
  private panelObservers = new Map<HTMLElement, MutationObserver>();
  private panelResizers = new Map<HTMLElement, ResizeObserver>();
  private dragCleanups = new Map<HTMLElement, () => void>();
  private imeCleanups = new Map<HTMLElement, () => void>();
  private focusGuardCleanups = new Map<HTMLElement, () => void>();
  private focusGuardTrackpadInputs = new WeakMap<HTMLElement, object>();
  private wallpaperBytesCache = new Map<string, { mime: string; bytes: Uint8Array }>();
  private wallpaperInflight = new Map<string, Promise<void>>();
  private windowObjectUrls = new Map<Document, WindowWallpaperSlot>();
  private liveCustomPos: { x: number; y: number } | undefined;
  private livePatchHoldUntil = 0;
  private qamOpenedAt = 0;
  private lastVkmShownAt = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private tickCount = 0;
  private syncInFlight = false;
  private readonly safetyFuse = new OskSafetyFuse();

  constructor() {
    this.safetyFuse.onTrip(() => {
      if (!this.disposed) {
        this.reconcileAll();
      }
    });
    if (typeof window !== "undefined") {
      this.scanTimer = window.setInterval(() => {
        this.tickCount++;
        const holdActive = nowMs() < this.livePatchHoldUntil;
        if (
          this.tickCount % 2 === 0 &&
          !this.syncInFlight &&
          this.saveTimer === undefined &&
          !this.liveCustomPos &&
          !holdActive
        ) {
          this.syncInFlight = true;
          void getState()
            .then((st) => {
              if (!this.disposed && nowMs() >= this.livePatchHoldUntil) {
                this.setState(st);
              }
            })
            .catch(() => undefined)
            .finally(() => {
              this.syncInFlight = false;
            });
        } else {
          this.reconcileAll();
        }
      }, 1200);
    }
  }

  applyLivePatch(patch: Partial<AppearanceConfig>): void {
    if (this.disposed) return;
    const prevWp = this.cfg.wallpaperId;
    this.livePatchHoldUntil = nowMs() + 1800;
    this.cfg = {
      ...this.cfg,
      ...patch,
    };
    if (patch.enabled === true && this.safetyFuse.isTripped()) {
      this.safetyFuse.reset();
    }
    if (patch.trackpadTriggerSoftPullPct !== undefined) {
      syncSoftTriggerThreshold(patch.trackpadTriggerSoftPullPct);
    }
    if (this.cfg.wallpaperId && (this.cfg.wallpaperId !== prevWp || !this.wallpaperBytesCache.has(this.cfg.wallpaperId))) {
      void this.ensureWallpaperLoaded(this.cfg.wallpaperId);
    }
    this.reconcileAll();
  }

  setState(state?: PluginState): void {
    if (this.disposed) return;
    const next = state?.appearance;
    if (!next) return;
    const prevWp = this.cfg.wallpaperId;
    this.cfg = {
      enabled: next.enabled,
      floating: next.floating,
      layoutPreset: next.layoutPreset ?? (next.floating ? "phone-compact" : "native-docked"),
      compactLayout: next.compactLayout ?? false,
      passiveTouchFocus: next.passiveTouchFocus ?? true,
      widthPct: next.widthPct ?? (next.floating ? Math.round((next.scale ?? 0.85) * 100) : 100),
      keyHeightPx: next.keyHeightPx ?? (next.floating ? 42 : 44),
      scale: next.scale,
      anchor: next.anchor,
      customX: this.liveCustomPos ? this.liveCustomPos.x : next.customX,
      customY: this.liveCustomPos ? this.liveCustomPos.y : next.customY,
      dragBarEnabled: next.dragBarEnabled,
      themeId: next.themeId,
      customAccentColor: next.customAccentColor,
      customBackplateColor: next.customBackplateColor,
      customKeyColor: next.customKeyColor,
      bgOpacity: next.bgOpacity,
      keyOpacity: next.keyOpacity,
      pointerOpacity: next.pointerOpacity,
      backdropBlurPx: next.backdropBlurPx,
      keyRadiusPx: next.keyRadiusPx,
      keyGapPx: next.keyGapPx,
      wallpaperId: next.wallpaperId,
      wallpaperScrim: next.wallpaperScrim,
      wallpaperBlurPx: next.wallpaperBlurPx,
      wallpaperFit: next.wallpaperFit,
      wallpaperPosY: next.wallpaperPosY,
      trackpadDirectEnabled: next.trackpadDirectEnabled ?? true,
      trackpadScaleX: next.trackpadScaleX ?? 1.65,
      trackpadScaleY: next.trackpadScaleY ?? 1.55,
      trackpadThumbBias: next.trackpadThumbBias ?? 0.06,
      trackpadTriggerSoftPullPct: next.trackpadTriggerSoftPullPct ?? 35,
    };
    if (next.wallpaperId && (next.wallpaperId !== prevWp || !this.wallpaperBytesCache.has(next.wallpaperId))) {
      void this.ensureWallpaperLoaded(next.wallpaperId);
    }
    this.reconcileAll();
  }

  private async ensureWallpaperLoaded(wallpaperId: string): Promise<void> {
    if (!wallpaperId || this.wallpaperBytesCache.has(wallpaperId) || this.wallpaperInflight.has(wallpaperId)) {
      return;
    }
    const task = (async () => {
      try {
        const res = await getKeyboardWallpaperData(wallpaperId);
        if (this.disposed || !res?.ok || !res.base64 || !res.mime) return;
        this.wallpaperBytesCache.set(wallpaperId, {
          mime: res.mime,
          bytes: base64ToBytes(res.base64),
        });
        while (this.wallpaperBytesCache.size > 3) {
          const oldest = this.wallpaperBytesCache.keys().next().value;
          if (!oldest || oldest === this.cfg.wallpaperId) break;
          this.wallpaperBytesCache.delete(oldest);
        }
        this.reconcileAll();
      } catch {
        /* ignore transient IPC error */
      } finally {
        this.wallpaperInflight.delete(wallpaperId);
      }
    })();
    this.wallpaperInflight.set(wallpaperId, task);
    await task;
  }

  private resolveWindowWallpaperUrl(doc: Document, wallpaperId: string): string {
    const existing = this.windowObjectUrls.get(doc);
    if (!wallpaperId || !this.cfg.enabled) {
      if (existing) {
        try {
          existing.win.URL.revokeObjectURL(existing.objectUrl);
        } catch {
          /* ignore */
        }
        this.windowObjectUrls.delete(doc);
      }
      return "none";
    }
    if (existing && existing.wallpaperId === wallpaperId) {
      return `url("${existing.objectUrl}")`;
    }
    const cached = this.wallpaperBytesCache.get(wallpaperId);
    const win = doc.defaultView as (Window & typeof globalThis) | null;
    if (!cached || !win || typeof win.Blob !== "function" || typeof win.URL?.createObjectURL !== "function") {
      void this.ensureWallpaperLoaded(wallpaperId);
      return "none";
    }
    if (existing) {
      try {
        existing.win.URL.revokeObjectURL(existing.objectUrl);
      } catch {
        /* ignore */
      }
      this.windowObjectUrls.delete(doc);
    }
    try {
      const blob = new win.Blob([cached.bytes as BlobPart], { type: cached.mime });
      const objectUrl = win.URL.createObjectURL(blob);
      this.windowObjectUrls.set(doc, { wallpaperId, objectUrl, win });
      return `url("${objectUrl}")`;
    } catch {
      return "none";
    }
  }

  private discoverSteamWindows(): Array<{ instance?: Record<string, any>; doc: Document }> {
    const out: Array<{ instance?: Record<string, any>; doc: Document }> = [];
    const seenDocs = new Set<Document>();
    if (typeof window !== "undefined") {
      const col = asRec(asRec(asRec(window)?.SteamUIStore)?.WindowStore)?.SteamUIWindows;
      const list =
        typeof col?.values === "function" ? Array.from(col.values() as Iterable<unknown>) : Array.isArray(col) ? col : [];
      for (const raw of list) {
        const inst = asRec(raw);
        const doc = asRec(inst?.BrowserWindow)?.document as Document | undefined;
        if (doc && doc.nodeType === 9 && !seenDocs.has(doc)) {
          seenDocs.add(doc);
          out.push({ instance: inst, doc });
        }
      }
    }
    if (typeof document !== "undefined" && document?.nodeType === 9 && !seenDocs.has(document)) {
      seenDocs.add(document);
      out.push({ doc: document });
    }
    return out;
  }

  private observeDoc(doc: Document): void {
    if (this.observedDocs.has(doc) || typeof MutationObserver === "undefined") return;
    const root = doc.body || doc.documentElement;
    if (!root) return;
    let queued = false;
    const obs = new MutationObserver((mutations) => {
      if (queued || this.disposed) return;
      for (const m of mutations) {
        const t = m.target as HTMLElement | null;
        if (t?.hasAttribute?.("data-kb-injected") || t?.closest?.("[data-kb-injected]")) continue;
        if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
          queued = true;
          queueMicrotask(() => {
            queued = false;
            if (!this.disposed) this.reconcileAll();
          });
          return;
        }
      }
    });
    obs.observe(root, { childList: true, subtree: true });
    this.observedDocs.set(doc, obs);
  }

  private enforceStoreUnderlayIfShowing(inst: Record<string, any> | undefined, wantFloating: boolean): void {
    if (!inst || !wantFloating) return;
    try {
      const vkm = asRec(inst.VirtualKeyboardManager);
      const isShowing = isSteamVkmShowing(vkm);
      if (!isShowing) return;
      const storeBrowser = inst.m_StoreBrowser?.GetBrowser?.();
      if (storeBrowser && typeof storeBrowser.SetWindowStackingOrder === "function") {
        storeBrowser.SetWindowStackingOrder(2);
      }
    } catch {
      /* resilient across SteamUI builds */
    }
  }

  private syncQamHostTags(doc: Document, info: CachedQamHostInfo, active = true): void {
    const host = info.host;
    if (!host) return;
    if (!active) {
      host.removeAttribute("data-kb-qam-host");
      host.removeAttribute("data-kb-qam-embedded");
      host.removeAttribute("data-kb-qam-ingame");
      host.firstElementChild?.removeAttribute("data-kb-qam-embedded-inner");
      this.taggedQamHosts.delete(host);
      return;
    }
    this.taggedQamHosts.add(host);
    if (info.embedded) {
      toggleAttr(host, "data-kb-qam-embedded", true);
      if (host.firstElementChild) toggleAttr(host.firstElementChild, "data-kb-qam-embedded-inner", true);
      const win = doc.defaultView as any;
      const store =
        win?.SteamUIStore ??
        win?.opener?.SteamUIStore ??
        (typeof window !== "undefined" ? (window as any).SteamUIStore : undefined);
      const inGame = Boolean(store?.GamepadUI?.AppRunning?.());
      toggleAttr(host, "data-kb-qam-ingame", inGame);
    } else {
      toggleAttr(host, "data-kb-qam-host", true);
    }
  }

  private resolveQamHostInfo(doc: Document, active = true): CachedQamHostInfo {
    const cached = this.qamHostCache.get(doc);
    if (cached?.host?.isConnected) {
      this.syncQamHostTags(doc, cached, active);
      return cached;
    }

    const body = doc.body;
    if (!body) return {};

    let embeddedCandidate: HTMLElement | undefined;
    for (const el of Array.from(body.querySelectorAll<HTMLElement>("div"))) {
      const fk = Object.getOwnPropertyNames(el).find((k) => k.startsWith("__reactFiber$"));
      if (!fk) continue;
      let cur = asRec((el as any)[fk]);
      let steps = 0;
      while (cur && steps < 6) {
        steps++;
        const props = asRec(cur.memoizedProps);
        if (props?.browser && typeof props.browser.SetBounds === "function") {
          const sibProps = asRec(cur.sibling?.memoizedProps);
          const ow = (sibProps?.ownerWindow ?? props.ownerWindow) as Window | undefined;
          const title = String(ow?.document?.title || "");
          if (title.startsWith("QuickAccess")) {
            const found: CachedQamHostInfo = {
              host: el,
              qamBrowser: props.browser,
              qamWin: ow,
              embedded: false,
            };
            this.qamHostCache.set(doc, found);
            this.syncQamHostTags(doc, found, active);
            return found;
          }
          break;
        }
        if (!embeddedCandidate && String(props?.navID || "") === "QuickAccessMenuEmbedded") {
          embeddedCandidate = el;
        }
        cur = asRec(cur.return);
      }
    }

    if (embeddedCandidate) {
      const found: CachedQamHostInfo = { host: embeddedCandidate, embedded: true };
      this.qamHostCache.set(doc, found);
      this.syncQamHostTags(doc, found, active);
      return found;
    }
    return {};
  }

  private resolveActiveVkmElement(vkm: Record<string, any> | undefined): HTMLElement | undefined {
    if (!vkm) return undefined;
    const candidates = [
      asRec(vkm.m_currentVirtualKeyboardRef)?.m_element,
      asRec(vkm.m_currentVirtualKeyboardRef)?.current,
      asRec(vkm.m_ActiveElementProps)?.m_elInput,
    ];
    for (const c of candidates) {
      if (c && asRec(c)?.nodeType === 1) {
        return c as HTMLElement;
      }
    }
    return undefined;
  }

  /**
   * True ONLY when the active virtual keyboard session belongs to QAM (focused input inside QAM
   * or chord-invoked after QAM opened) — NEVER when stale focus remained in SP's search bar or StoreBrowser.
   */
  private isKeyboardOwnedByQam(
    vkm: Record<string, any> | undefined,
    spDoc: Document,
    qamDoc: Document | undefined,
    justOpened = false,
  ): boolean {
    const activeEl = this.resolveActiveVkmElement(vkm);
    const elDoc = activeEl?.ownerDocument;
    if (qamDoc && elDoc === qamDoc) return true;
    if (elDoc === spDoc) return false;
    if (qamDoc && isEditableDomElement(qamDoc.activeElement)) return true;
    if (justOpened) return false;
    return this.qamOpenedAt > 0 && this.lastVkmShownAt > this.qamOpenedAt + 60;
  }

  private reconcileMenuStoreHook(inst: Record<string, any> | undefined, doc: Document): void {
    const menuStore = asRec(inst?.MenuStore);
    const subObj = asRec(menuStore?.m_eOpenSideMenu);
    if (!menuStore || !subObj || typeof subObj.Subscribe !== "function") return;
    if (this.menuStoreCleanups.has(menuStore)) return;

    let prevMenu = Number(menuStore.GetOpenSideMenu?.() ?? subObj.Value ?? 0);
    if (prevMenu === 2 && this.qamOpenedAt === 0) {
      this.qamOpenedAt = nowMs();
    }

    const sub = subObj.Subscribe((sideMenu: number) => {
      if (this.disposed) return;
      const wasQam = prevMenu === 2;
      const isQam = sideMenu === 2;
      prevMenu = sideMenu;

      if (isQam && !wasQam) {
        this.qamOpenedAt = nowMs();
        const vkm = asRec(inst?.VirtualKeyboardManager);
        const vkmShowing = isSteamVkmShowing(vkm);
        const qamDoc = this.resolveQamHostInfo(doc).qamWin?.document;
        if (vkmShowing && !this.isKeyboardOwnedByQam(vkm, doc, qamDoc, true)) {
          // Dismiss stale non-QAM keyboard (e.g. SP top search bar / Store search) so QAM opens at 0px lift!
          try {
            vkm?.SetVirtualKeyboardDone?.(); vkm?.SetVirtualKeyboardShownInternal?.(false);
          } catch {
            /* ignore */
          }
        }
      } else if (!isQam && wasQam) {
        this.qamOpenedAt = 0;
        const qamDoc = this.resolveQamHostInfo(doc).qamWin?.document;
        qamDoc?.documentElement?.style?.setProperty("--kb-qam-lift", "0px");
        doc.documentElement?.style?.setProperty("--kb-qam-lift", "0px");
      }

      queueMicrotask(() => {
        if (!this.disposed) this.reconcileAll();
      });
    });

    this.menuStoreCleanups.set(menuStore, () => {
      try {
        sub?.Unsubscribe?.();
        sub?.unsubscribe?.();
      } catch {
        /* ignore */
      }
    });
  }

  private ensureQamDocLiftStyle(qamDoc: Document, active: boolean): void {
    const existing = qamDoc.querySelector<HTMLStyleElement>('style[data-kb-qam-lift-style="1"]');
    if (!active) {
      existing?.remove();
      qamDoc.documentElement?.style?.removeProperty("--kb-qam-lift");
      return;
    }
    const css = `
.BasicUI {
  transform: translateY(var(--kb-qam-lift, 0px)) !important;
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1) !important;
  will-change: transform;
}
`;
    if (existing) {
      if (existing.textContent !== css) existing.textContent = css;
      return;
    }
    const style = qamDoc.createElement("style");
    style.setAttribute("data-kb-qam-lift-style", "1");
    style.textContent = css;
    (qamDoc.head || qamDoc.documentElement)?.appendChild(style);
  }

  private isPanelActuallyVisible(doc: Document, panel: HTMLElement | undefined): boolean {
    if (!panel || !panel.isConnected) return false;
    const kbRoot = panel.closest<HTMLElement>('[id="virtual keyboard"]');
    const win = doc.defaultView;
    if (kbRoot && win && typeof win.getComputedStyle === "function") {
      const cs = win.getComputedStyle(kbRoot);
      if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") <= 0.05) {
        return false;
      }
    }
    return true;
  }

  private reconcileAdaptiveQamLift(
    inst: Record<string, any> | undefined,
    doc: Document,
    panel: HTMLElement | undefined,
    floatingHere: boolean,
  ): void {
    try {
      if (doc.body) {
        if (floatingHere) doc.body.setAttribute("data-kb-floating-mode", "1");
        else doc.body.removeAttribute("data-kb-floating-mode");
      }

      const { host, qamBrowser, qamWin } = this.resolveQamHostInfo(doc, floatingHere);
      const qamDoc = qamWin?.document;
      if (!floatingHere) {
        if (qamDoc) this.ensureQamDocLiftStyle(qamDoc, false);
        doc.documentElement?.style?.removeProperty("--kb-qam-lift");
        if (qamBrowser && typeof qamBrowser.SetWindowStackingOrder === "function") {
          qamBrowser.SetWindowStackingOrder(1);
        }
        return;
      }

      if (qamDoc) this.ensureQamDocLiftStyle(qamDoc, true);

      const openSideMenu = inst?.MenuStore?.GetOpenSideMenu?.();
      const qamOpen = openSideMenu === 2;
      if (qamOpen && this.qamOpenedAt === 0) {
        this.qamOpenedAt = nowMs();
      }
      const vkm = asRec(inst?.VirtualKeyboardManager);
      const vkmShowing = isSteamVkmShowing(vkm);
      const domVisible = vkmShowing && this.isPanelActuallyVisible(doc, panel);
      const kbRect = domVisible && panel ? panel.getBoundingClientRect() : undefined;
      const kbVisible = Boolean(kbRect && kbRect.width > 40 && kbRect.height > 40);
      const kbOwnedByQam = Boolean(qamOpen && kbVisible && this.isKeyboardOwnedByQam(vkm, doc, qamDoc, false));

      if (qamBrowser) {
        if (qamOpen && host) {
          const hr = host.getBoundingClientRect();
          if (hr.width > 40 && hr.height > 40 && typeof qamBrowser.SetBounds === "function") {
            qamBrowser.SetBounds(Math.round(hr.left), Math.round(hr.top), Math.round(hr.width), Math.round(hr.height));
          }
        }
        if (typeof qamBrowser.SetWindowStackingOrder === "function") {
          qamBrowser.SetWindowStackingOrder(kbOwnedByQam ? 2 : 1);
        }
      }

      let liftPx = 0;
      if (kbOwnedByQam && kbRect) {
        const hr = host?.getBoundingClientRect();
        const isExpanded =
          Boolean(hr && hr.width > 500 && hr.left < 120) || Boolean(qamDoc?.querySelector(".QAMFriendExpanded"));
        const qamLeft = isExpanded ? 0 : 506;
        const qamRight = hr && hr.right > qamLeft ? hr.right : 854;
        const qamTop = hr && hr.height > 100 ? hr.top : 40;
        const qamBottom = hr && hr.height > 100 ? hr.bottom : 494;
        const qamHeight = Math.max(200, qamBottom - qamTop);

        const horizOverlap = kbRect.right > qamLeft + 14 && kbRect.left < qamRight - 14;
        const underLowerQam = kbRect.top >= qamTop + qamHeight * 0.34 && kbRect.top < qamBottom - 10;

        if (horizOverlap && underLowerQam) {
          liftPx = Math.round(Math.min(qamHeight * 0.56, Math.max(0, qamBottom - kbRect.top + 8)));
        }
      }

      const liftCss = liftPx > 0 ? `-${liftPx}px` : "0px";
      qamDoc?.documentElement?.style?.setProperty("--kb-qam-lift", liftCss);
      doc.documentElement?.style?.setProperty("--kb-qam-lift", liftCss);
    } catch {
      /* resilient across SteamUI updates */
    }
  }

  private findKeyboardStateNode(kbRoot: HTMLElement): Record<string, any> | undefined {
    const fName = Object.getOwnPropertyNames(kbRoot).find((k) => k.startsWith("__reactFiber$"));
    if (!fName) return undefined;
    const rootFiber = asRec((kbRoot as any)[fName]);
    if (!rootFiber) return undefined;
    const stack = [rootFiber];
    const seen = new Set<object>();
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (seen.has(node)) continue;
      seen.add(node);
      const sn = asRec(node.stateNode);
      if (sn && sn.m_keyboardDiv && sn.m_keyboardDiv.nodeType === 1) {
        return sn;
      }
      if (node.child) stack.push(node.child);
      if (node.sibling) stack.push(node.sibling);
    }
    return undefined;
  }

  private reconcilePassiveTouchFocus(
    inst: Record<string, any> | undefined,
    doc: Document,
    kbRoot: HTMLElement,
    panel: HTMLElement,
    passiveActive: boolean,
  ): void {
    const kbNode = this.findKeyboardStateNode(kbRoot);
    const navTree = asRec(kbNode?.m_keyboardNavRef?.current?.NavTree?.());
    const vkm = asRec(inst?.VirtualKeyboardManager);
    const vkmShowing = isSteamVkmShowing(vkm);
    const kbVisible = vkmShowing && this.isPanelActuallyVisible(doc, panel);

    // Keep Steam Input's OSK Trackpad Actionset & analog stream alive whenever the keyboard is visible!
    if (kbVisible && kbNode) {
      try {
        kbNode.m_trackpadInput?.EnableAnalogInputMessages?.(true);
        if (!kbNode.m_nWatchdogTimer && typeof kbNode.StartControllerInputWatchdogTimer === "function") {
          kbNode.StartControllerInputWatchdogTimer();
        }
      } catch {
        /* ignore */
      }
    }

    const contractCheck = probePassiveFocusContract(kbNode, navTree);
    const effectivePassive = Boolean(passiveActive && !this.safetyFuse.isTripped() && contractCheck.ok);

    if (!effectivePassive) {
      kbRoot.removeAttribute("data-kb-no-focus");
      this.focusGuardCleanups.get(panel)?.();
      this.focusGuardCleanups.delete(panel);
      if (navTree) {
        const rec = this.patchedNavTrees.get(navTree);
        if (rec) {
          if (rec.origActivate && navTree.Activate) navTree.Activate = rec.origActivate;
          if (rec.origTakeFocus && navTree.TakeFocus) navTree.TakeFocus = rec.origTakeFocus;
          this.patchedNavTrees.delete(navTree);
        }
        try {
          navTree.SetIsEnabled?.(true);
        } catch {
          /* ignore */
        }
      }
      return;
    }

    kbRoot.setAttribute("data-kb-no-focus", "1");

    if (navTree) {
      if (!this.patchedNavTrees.has(navTree)) {
        const origActivate = typeof navTree.Activate === "function" ? navTree.Activate : undefined;
        const origTakeFocus = typeof navTree.TakeFocus === "function" ? navTree.TakeFocus : undefined;
        navTree.Activate = (...args: any[]) => {
          if (
            !this.disposed &&
            !this.safetyFuse.isTripped() &&
            this.cfg.enabled &&
            this.cfg.floating &&
            this.cfg.passiveTouchFocus
          ) {
            return;
          }
          return origActivate?.apply(navTree, args);
        };
        navTree.TakeFocus = (...args: any[]) => {
          if (
            !this.disposed &&
            !this.safetyFuse.isTripped() &&
            this.cfg.enabled &&
            this.cfg.floating &&
            this.cfg.passiveTouchFocus
          ) {
            return false;
          }
          return origTakeFocus?.apply(navTree, args);
        };
        this.patchedNavTrees.set(navTree, { origActivate, origTakeFocus });
      }
      try {
        const wasActive = Boolean(navTree.BIsActive?.() || navTree.BIsEnabled?.());
        navTree.SetIsEnabled?.(false);
        navTree.Deactivate?.();
        if (wasActive) {
          const ctx = asRec(navTree.m_context);
          const trees: any[] = Array.isArray(ctx?.m_rgGamepadNavigationTrees) ? ctx.m_rgGamepadNavigationTrees : [];
          const qamActive = trees.some(
            (t) => String(t?.m_ID || "").startsWith("QuickAccess") && t?.m_bIsEnabled && t === ctx?.m_LastActiveNavTree,
          );
          if (!qamActive) {
            const mainRoot = trees.find((t) => t?.m_ID === "GamepadUI_Full_Root" && t?.m_bIsEnabled);
            mainRoot?.Activate?.();
            if (String(inst?.LocationPathName || "") === "/steamweb") {
              inst?.m_StoreBrowser?.TakeFocus?.();
            }
          }
        }
      } catch {
        /* ignore */
      }
    }

    for (const el of Array.from(panel.querySelectorAll<HTMLElement>(".gpfocus, .gpfocuswithin"))) {
      el.classList.remove("gpfocus", "gpfocuswithin");
    }
    for (const btn of Array.from(panel.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
      if (btn.getAttribute("tabindex") !== "-1") btn.setAttribute("tabindex", "-1");
    }

    const currentTrackpadInput = asRec(kbNode?.m_trackpadInput);
    if (
      this.focusGuardCleanups.has(panel) &&
      currentTrackpadInput &&
      this.focusGuardTrackpadInputs.get(panel) !== currentTrackpadInput
    ) {
      this.focusGuardCleanups.get(panel)?.();
      this.focusGuardCleanups.delete(panel);
    }

    if (!this.focusGuardCleanups.has(panel)) {
      const onMouseDownPreventFocus = (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest?.(".kb-osk-dragbar")) return;
        ev.preventDefault();
      };
      panel.addEventListener("mousedown", onMouseDownPreventFocus, true);

      // Bridge raw trackpad clicks (`LPAD_CLICK=20`, `RPAD_CLICK=22`, active-pad `L2=7` / `R2=8`) directly
      // while `navTree` is deactivated in Passive Touch-First mode.
      // Note: SteamUI's `dc.DispatchButtonDown(e, t, n, r)` dispatches positional `(button: number, sourceType, ctrl, bRepeat)`!
      const liveKbNode = kbNode;
      const trackpadInput = currentTrackpadInput;
      let subAnalog: any;
      let subDown: any;
      let subUp: any;
      let xBackspaceHeld = false;
      let ySpaceHeld = false;
      let l2ShiftHeld = false;
      let r2EnterHeld = false;
      const pressedKeyBySlot = new Map<number, { el: HTMLElement; rawKey: string }>();
      const lastRawAnalog: Record<5 | 6, { x: number; y: number }> = {
        5: { x: 0, y: 0 },
        6: { x: 0, y: 0 },
      };

      const isKeyboardCurrentlyShowing = (): boolean => {
        if (this.disposed || !panel.isConnected || kbRoot.getAttribute("data-kb-no-focus") !== "1") return false;
        const liveVkm = asRec(inst?.VirtualKeyboardManager ?? liveKbNode?.props?.VirtualKeyboardManager);
        const showing = isSteamVkmShowing(liveVkm);
        return showing && this.isPanelActuallyVisible(doc, panel);
      };

      const hasActiveImeCandidates = (): boolean =>
        Boolean(panel.querySelector('[data-key^="IME_LUT_Select_"]'));

      // Prevent dedicated OSK shortcut buttons (X=Backspace, Y=Space, L1/R1=IME page when candidates exist)
      // from leaking into the background Steam Search / Library NavTree while the floating keyboard is visible!
      const onDocVgpCapture = (ev: Event) => {
        if (!isKeyboardCurrentlyShowing()) return;
        const target = ev.target as Node | null;
        if (target && panel.contains(target)) return;
        const detail = asRec((ev as CustomEvent).detail);
        const b = Number(detail?.button);
        if (
          b === PAD_BTN_SECONDARY ||
          b === PAD_BTN_OPTIONS ||
          ((b === PAD_BTN_BUMPER_LEFT || b === PAD_BTN_BUMPER_RIGHT) && hasActiveImeCandidates())
        ) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      };
      doc.addEventListener("vgp_onbuttondown", onDocVgpCapture, true);
      doc.addEventListener("vgp_onbuttonup", onDocVgpCapture, true);

      if (
        liveKbNode &&
        typeof liveKbNode.HandleTrackpadClick === "function" &&
        trackpadInput &&
        typeof trackpadInput.RegisterForGamepadButtonDown === "function" &&
        typeof trackpadInput.RegisterForGamepadButtonUp === "function"
      ) {
        this.focusGuardTrackpadInputs.set(panel, trackpadInput);

        if (typeof trackpadInput.RegisterForAnalog === "function") {
          subAnalog = trackpadInput.RegisterForAnalog((pad: number, _ctrl: number, rx: number, ry: number) => {
            if (pad === PAD_BTN_LPAD_TOUCH) lastRawAnalog[5] = { x: rx, y: ry };
            else if (pad === PAD_BTN_RPAD_TOUCH) lastRawAnalog[6] = { x: rx, y: ry };
          });
        }

        const forwardPadClick = (
          btnOrEv: PadButtonCallbackArg | undefined,
          isDown: boolean,
          sourceType?: number,
          controllerIndex?: number,
          bRepeat?: boolean,
        ) =>
          this.safetyFuse.guard("forwardPadClick", () => {
          if (this.disposed || this.safetyFuse.isTripped() || !panel.isConnected) return;
          if (kbRoot.getAttribute("data-kb-no-focus") !== "1") return;
          const curNav = asRec(liveKbNode?.m_keyboardNavRef?.current?.NavTree?.());
          if (curNav?.BIsActive?.()) return;

          const norm = normalizePadButtonArgs(btnOrEv, sourceType, controllerIndex, bRepeat);
          if (!norm) return;
          const btn = norm.button;
          const isRepeat = norm.bRepeat;

          // 1. Dedicated OSK Gamepad Shortcut Buttons while keyboard is visibly open in Passive Touch-First mode:
          //    - X (SECONDARY=3): Backspace + native StartBackspaceTimer() hold-to-repeat!
          //    - Y (OPTIONS=4): Space!
          //    - L1/R1 (5/6): Candidate Page Up / Down when .Row_IME has candidates!
          if (!curNav?.BIsEnabled?.()) {
            if (btn === PAD_BTN_SECONDARY) {
              if (isDown) {
                if (!isRepeat && isKeyboardCurrentlyShowing()) {
                  xBackspaceHeld = true;
                  const bsEl = panel.querySelector<HTMLElement>('[data-key="Backspace"]');
                  if (bsEl && typeof liveKbNode.TypeKey === "function") {
                    liveKbNode.TypeKey(bsEl);
                  } else {
                    liveKbNode.TypeKeyInternal?.({ strKey: "Backspace" });
                  }
                  liveKbNode.StartBackspaceTimer?.();
                }
              } else if (xBackspaceHeld) {
                xBackspaceHeld = false;
                liveKbNode.CancelBackpaceTimer?.();
                liveKbNode.DismissBackpaceTimer?.();
              }
              return;
            }
            if (btn === PAD_BTN_OPTIONS) {
              if (isDown) {
                if (!isRepeat && isKeyboardCurrentlyShowing()) {
                  ySpaceHeld = true;
                  const spEl = panel.querySelector<HTMLElement>('[data-key=" "]');
                  if (spEl && typeof liveKbNode.TypeKey === "function") {
                    liveKbNode.TypeKey(spEl);
                  } else {
                    liveKbNode.TypeKeyInternal?.({ strKey: " " });
                  }
                }
              } else if (ySpaceHeld) {
                ySpaceHeld = false;
              }
              return;
            }
            if ((btn === PAD_BTN_BUMPER_LEFT || btn === PAD_BTN_BUMPER_RIGHT) && isDown && !isRepeat) {
              if (isKeyboardCurrentlyShowing() && hasActiveImeCandidates()) {
                liveKbNode.TypeKeyInternal?.({
                  strKey: btn === PAD_BTN_BUMPER_LEFT ? "IME_LUT_Up" : "IME_LUT_Down",
                });
              }
              return;
            }
          }

          if (isRepeat) {
            if (!isDown) return;
            const padState =
              btn === PAD_BTN_LPAD_CLICK || btn === PAD_BTN_TRIGGER_LEFT
                ? liveKbNode.m_leftTrackpad
                : btn === PAD_BTN_RPAD_CLICK || btn === PAD_BTN_TRIGGER_RIGHT
                  ? liveKbNode.m_rightTrackpad
                  : undefined;
            const hovKey = String(padState?.lastElement?.getAttribute?.("data-key") || "");
            if (!REPEATABLE_PAD_KEYS.has(hovKey)) return;
          }

          let sourceSlot: 0 | 5 | 6 = 0;
          if (btn === PAD_BTN_LPAD_CLICK) {
            sourceSlot = 5;
          } else if (btn === PAD_BTN_RPAD_CLICK) {
            sourceSlot = 6;
          } else if (btn === PAD_BTN_TRIGGER_LEFT) {
            const padActive = isDown
              ? Boolean(liveKbNode.m_leftTrackpad?.active)
              : Boolean(
                  pressedKeyBySlot.has(5) ||
                    liveKbNode.state?.bLeftTrackpadDown ||
                    liveKbNode.m_leftTrackpad?.active,
                );
            if (padActive) {
              sourceSlot = 5;
            } else if (!curNav?.BIsEnabled?.()) {
              if (isDown && !isRepeat && isKeyboardCurrentlyShowing()) {
                l2ShiftHeld = true;
                liveKbNode.setState?.((s: any) => ({ ...s, toggleStates: { ...s?.toggleStates, Shift: 2 } }));
              } else if (!isDown && l2ShiftHeld) {
                l2ShiftHeld = false;
                liveKbNode.setState?.((s: any) => ({ ...s, toggleStates: { ...s?.toggleStates, Shift: 0 } }));
              }
              return;
            }
          } else if (btn === PAD_BTN_TRIGGER_RIGHT) {
            const padActive = isDown
              ? Boolean(liveKbNode.m_rightTrackpad?.active)
              : Boolean(
                  pressedKeyBySlot.has(6) ||
                    liveKbNode.state?.bRightTrackpadDown ||
                    liveKbNode.m_rightTrackpad?.active,
                );
            if (padActive) {
              sourceSlot = 6;
            } else if (!curNav?.BIsEnabled?.()) {
              if (isDown && !isRepeat && isKeyboardCurrentlyShowing()) {
                r2EnterHeld = true;
                const enterEl = panel.querySelector<HTMLElement>('[data-key="Enter"]');
                if (enterEl && typeof liveKbNode.TypeKey === "function") {
                  liveKbNode.TypeKey(enterEl);
                } else {
                  liveKbNode.TypeKeyInternal?.({ strKey: "Enter" });
                }
              } else if (!isDown && r2EnterHeld) {
                r2EnterHeld = false;
              }
              return;
            }
          }
          if (!sourceSlot) return;

          // Seed frame-0 projected coordinates if LeftTrackpad/RightTrackpad cursor component hasn't mounted yet
          const padObj = sourceSlot === 5 ? liveKbNode.m_leftTrackpad : liveKbNode.m_rightTrackpad;
          if (padObj && !padObj.active) {
            const raw = lastRawAnalog[sourceSlot];
            const rect = panel.getBoundingClientRect();
            const vw = doc.defaultView?.innerWidth || 854;
            if (rect.width > 40 && rect.height > 40 && (raw.x !== 0 || raw.y !== 0)) {
              const span = computeTrackpadSpanRatio(rect.width, vw);
              const pt = projectTrackpadAnalog(
                sourceSlot === 5 ? "left" : "right",
                raw.x,
                raw.y,
                { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
                1.25,
                span,
              );
              if (pt) {
                padObj.x = pt.x;
                padObj.y = pt.y;
              }
            }
          }

          // Updates bLeftTrackpadDown/bRightTrackpadDown, OnTrackpadHover, and dispatches DOM vgp_onbuttondown/up
          // directly onto the hovered `[data-key]` element — natively invoking `OnGamepadButtonDown/Up -> KeyDown/KeyUp`
          // for non-`[a-z]` keys (or all keys when `DualPadSwipeCapture` is inactive) and `DualPadSwipeCapture` for `[a-z]`.
          liveKbNode.HandleTrackpadClick(btn, isDown);

          // Wire Valve's native Backspace hold-to-repeat timer on trackpad press/release (`dc` only repeats D-pad 9..12).
          const rawHit = padObj?.lastElement;
          const hitKeyEl = (rawHit?.closest?.("[data-key]") ?? rawHit) as HTMLElement | undefined;
          if (isDown) {
            const rawKey = String(hitKeyEl?.getAttribute?.("data-key") || "");
            if (hitKeyEl && rawKey) {
              pressedKeyBySlot.set(sourceSlot, { el: hitKeyEl, rawKey });
              if (rawKey === "Backspace" && !isRepeat) {
                liveKbNode.StartBackspaceTimer?.();
              }
            }
          } else {
            const pressedRec = pressedKeyBySlot.get(sourceSlot);
            if (pressedRec) {
              pressedKeyBySlot.delete(sourceSlot);
              if (pressedRec.rawKey === "Backspace") {
                liveKbNode.CancelBackpaceTimer?.();
                liveKbNode.DismissBackpaceTimer?.();
              }
            }
          }
        });

        subDown = trackpadInput.RegisterForGamepadButtonDown(
          (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number, rep?: boolean) =>
            forwardPadClick(btnOrEv, true, src, ctrl, rep),
        );
        subUp = trackpadInput.RegisterForGamepadButtonUp(
          (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number) =>
            forwardPadClick(btnOrEv, false, src, ctrl, false),
        );
      }

      this.focusGuardCleanups.set(panel, () => {
        panel.removeEventListener("mousedown", onMouseDownPreventFocus, true);
        doc.removeEventListener("vgp_onbuttondown", onDocVgpCapture, true);
        doc.removeEventListener("vgp_onbuttonup", onDocVgpCapture, true);
        if (
          xBackspaceHeld ||
          pressedKeyBySlot.get(5)?.rawKey === "Backspace" ||
          pressedKeyBySlot.get(6)?.rawKey === "Backspace"
        ) {
          liveKbNode?.CancelBackpaceTimer?.();
          liveKbNode?.DismissBackpaceTimer?.();
        }
        xBackspaceHeld = false;
        ySpaceHeld = false;
        l2ShiftHeld = false;
        r2EnterHeld = false;
        pressedKeyBySlot.clear();
        unregisterTrackpadSub(subAnalog);
        unregisterTrackpadSub(subDown);
        unregisterTrackpadSub(subUp);
      });
    }
  }

  private reconcileKeyboardStructureAndHooks(kbRoot: HTMLElement, panel: HTMLElement): void {
    stampKeyboardStructure(panel);

    if (!this.panelObservers.has(panel) && typeof MutationObserver !== "undefined") {
      const isPadCursorLayerNode = (node: Node): node is HTMLElement => {
        if (node.nodeType !== 1) return false;
        const el = node as HTMLElement;
        if (el.hasAttribute("data-kb-pad-layer")) return true;
        return (
          el.tagName === "DIV" &&
          !el.hasAttribute("data-kb-row") &&
          !el.hasAttribute("data-kb-ime-row") &&
          !el.hasAttribute("data-kb-injected") &&
          el.childElementCount === 1 &&
          el.firstElementChild?.tagName?.toLowerCase() === "svg"
        );
      };
      const isInsideInjected = (node: Node | null): boolean => {
        let cur: Node | null = node;
        while (cur && cur !== panel) {
          if (cur.nodeType === 1 && (cur as HTMLElement).hasAttribute("data-kb-injected")) return true;
          cur = cur.parentNode;
        }
        return false;
      };
      const obs = new MutationObserver((mutations) => {
        if (this.disposed || !panel.isConnected || !panel.hasAttribute("data-kb-osk-panel")) return;
        let needFullPanelPass = false;
        for (const m of mutations) {
          if (isInsideInjected(m.target)) continue;
          if (m.type === "characterData") {
            needFullPanelPass = true;
          } else if (m.type === "attributes") {
            const target = m.target as HTMLElement;
            if (target?.nodeType === 1 && target.hasAttribute("data-key")) {
              stampKeyButton(target);
            }
          } else if (m.type === "childList") {
            for (let i = 0; i < m.addedNodes.length; i++) {
              const n = m.addedNodes[i];
              if (n.nodeType !== 1) {
                needFullPanelPass = true;
                continue;
              }
              if (isPadCursorLayerNode(n)) {
                n.setAttribute("data-kb-pad-layer", "1");
              } else if (!(n as HTMLElement).hasAttribute("data-kb-injected")) {
                needFullPanelPass = true;
              }
            }
            if (!needFullPanelPass) {
              for (let i = 0; i < m.removedNodes.length; i++) {
                const n = m.removedNodes[i];
                if (n.nodeType !== 1) {
                  needFullPanelPass = true;
                  break;
                }
                if (!isPadCursorLayerNode(n) && !(n as HTMLElement).hasAttribute("data-kb-injected")) {
                  needFullPanelPass = true;
                  break;
                }
              }
            }
          }
        }
        if (needFullPanelPass) {
          stampKeyboardStructure(panel);
          const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
          if (imeRow) imeRow.scrollLeft = 0;
          const liveKb = this.findKeyboardStateNode(kbRoot);
          if (liveKb) {
            this.patchedKbNodes.get(liveKb)?.invalidateAndReprojectPads?.();
          }
        }
      });
      obs.observe(panel, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["data-key"],
      });
      this.panelObservers.set(panel, obs);
    }

    const kbNode = this.findKeyboardStateNode(kbRoot);
    if (!kbNode) return;

    const anyPadActive = Boolean(
      kbNode.m_leftTrackpad?.active ||
      kbNode.m_rightTrackpad?.active ||
      kbNode.state?.bLeftTrackpadActive ||
      kbNode.state?.bRightTrackpadActive,
    );
    toggleAttr(panel, "data-kb-pad-active", anyPadActive);

    if (this.safetyFuse.isTripped() && this.patchedKbNodes.has(kbNode)) {
      const rec = this.patchedKbNodes.get(kbNode)!;
      rec.unsubSoftTrigger?.();
      rec.softTriggerArb?.detach();
      rec.analogInterceptor?.uninstall();
      if (rec.origHover && kbNode.OnTrackpadHover) kbNode.OnTrackpadHover = rec.origHover;
      if (rec.origAnalog && kbNode.OnTrackpadAnalogInternal) kbNode.OnTrackpadAnalogInternal = rec.origAnalog;
      unregisterTrackpadSub(rec.unsubTpTouchReset);
      this.patchedKbNodes.delete(kbNode);
      return;
    }

    if (!this.patchedKbNodes.has(kbNode)) {
      const origHover = typeof kbNode.OnTrackpadHover === "function" ? kbNode.OnTrackpadHover : undefined;
      const origAnalog =
        typeof kbNode.OnTrackpadAnalogInternal === "function" ? kbNode.OnTrackpadAnalogInternal : undefined;

      if (origHover) {
        kbNode.OnTrackpadHover = (prevEl: HTMLElement | undefined, nextEl: HTMLElement | undefined) => {
          const res = origHover.call(kbNode, prevEl, nextEl);
          if (prevEl !== nextEl) {
            prevEl?.removeAttribute?.("data-kb-pad-hover");
            if (!this.disposed && nextEl && kbNode.m_keyboardDiv?.hasAttribute?.("data-kb-osk-panel")) {
              nextEl.setAttribute("data-kb-pad-hover", "1");
              if (
                nextEl.hasAttribute("data-kb-ime-cell") ||
                nextEl.hasAttribute("data-kb-ime-pager")
              ) {
                nextEl.scrollIntoView?.({ block: "nearest", inline: "nearest" });
              }
            }
          }
          return res;
        };
      }

      if (origAnalog) {
        kbNode.OnTrackpadAnalogInternal = (
          padState: any,
          padIdx: number,
          active: boolean,
          x: number,
          y: number,
          controller: number,
        ) => {
          const wasPadActive = Boolean(padState?.active);
          const livePanel = kbNode.m_keyboardDiv as HTMLElement | undefined;
          if (!this.disposed && active && !wasPadActive && livePanel?.hasAttribute?.("data-kb-osk-panel")) {
            const children = livePanel.children;
            for (let i = 0; i < children.length; i++) {
              const ch = children[i] as HTMLElement;
              if (
                ch.tagName === "DIV" &&
                !ch.hasAttribute("data-kb-pad-layer") &&
                !ch.hasAttribute("data-kb-row") &&
                !ch.hasAttribute("data-kb-ime-row") &&
                !ch.hasAttribute("data-kb-injected") &&
                ch.childElementCount === 1 &&
                ch.firstElementChild?.tagName?.toLowerCase() === "svg"
              ) {
                ch.setAttribute("data-kb-pad-layer", "1");
              }
            }
          }
          const res = origAnalog.call(kbNode, padState, padIdx, active, x, y, controller);
          if (!this.disposed && livePanel?.hasAttribute?.("data-kb-osk-panel")) {
            const nowActive = Boolean(kbNode.m_leftTrackpad?.active || kbNode.m_rightTrackpad?.active);
            toggleAttr(livePanel, "data-kb-pad-active", nowActive);
            if (!nowActive) {
              for (const h of Array.from(livePanel.querySelectorAll<HTMLElement>("[data-kb-pad-hover]"))) {
                h.removeAttribute("data-kb-pad-hover");
              }
            }
          }
          if (active && livePanel && Math.abs(lastSentOutRawX[padIdx === 0 ? 0 : 1]) > 0.16 && Math.abs(lastSentOutRawX[padIdx === 0 ? 0 : 1]) < 0.44) {
            const pr = livePanel.getBoundingClientRect();
            const rawPct = kbRoot.style?.getPropertyValue?.("--kb-pad-span-pct") || "";
            const span = (parseFloat(rawPct) || 55) / 100;
            const lw = pr.width * span;
            const ll = padIdx === 0 ? pr.left : pr.left + pr.width * (1 - span);
            if (lw > 40) {
              const tx = (x - ll) / lw;
              const unclamped = 2 * tx - 1;
              if (Math.abs(unclamped) < 0.94) {
                const est = unclamped / lastSentOutRawX[padIdx === 0 ? 0 : 1];
                const snapped = Math.round(est * 4) / 4;
                if (snapped >= 1.0 && snapped <= 2.0 && Math.abs(est - snapped) < 0.06) {
                  detectedNativeScale = snapped;
                }
              }
            }
          }
          return res;
        };
      }

      const padMapper = new TrackpadDirectMapper();
      let detectedNativeScale = 1.25;
      const lastSentOutRawX: [number, number] = [0, 0];
      const lastRawInput: Record<"left" | "right", { ctrl: number; rawX: number; rawY: number; active: boolean }> = {
        left: { ctrl: 0, rawX: 0, rawY: 0, active: false },
        right: { ctrl: 0, rawX: 0, rawY: 0, active: false },
      };
      let cachedVertAnchor:
        | { at: number; panelTop: number; panelHeight: number; keysZoneTop: number }
        | undefined;

      const getVerticalAnchor = (force = false) => {
        const t = nowMs();
        if (!force && cachedVertAnchor && t - cachedVertAnchor.at < 32) {
          return cachedVertAnchor;
        }
        const livePanel = kbNode.m_keyboardDiv as HTMLElement | undefined;
        if (!livePanel || !livePanel.isConnected) return undefined;
        const pr = livePanel.getBoundingClientRect();
        if (pr.height <= 40) return undefined;
        const row0 =
          livePanel.querySelector<HTMLElement>('[data-kb-row="0"]') ||
          livePanel.querySelector<HTMLElement>(".Row_0");
        let keysZoneTop = pr.top;
        if (row0) {
          const r0 = row0.getBoundingClientRect();
          const padTop = kbRoot.getAttribute("data-kb-floating") === "1" ? 5 : 2;
          const imeOff = Math.max(0, r0.top - (pr.top + padTop));
          if (imeOff > 1) {
            keysZoneTop = pr.top + imeOff;
          }
        }
        cachedVertAnchor = {
          at: t,
          panelTop: pr.top,
          panelHeight: pr.height,
          keysZoneTop,
        };
        return cachedVertAnchor;
      };

      const tpObj = asRec(kbNode.m_trackpadInput);
      const analogCbList = asRec(tpObj?.m_AnalogCallbacks);
      const pipelineOk = probeTrackpadPipelineContract(kbNode).ok && !this.safetyFuse.isTripped();
      let analogInterceptor: SafeInterceptorHandle | undefined;
      let rawOrigAnalogRef: ((...args: any[]) => any) | undefined;
      let unsubTpTouchReset: any;
      let softTriggerArb: SoftTriggerArbitrator | undefined;
      let unsubSoftTrigger: (() => void) | undefined;

      const computeMappedStep = (hand: "left" | "right", rawX: number, rawY: number, forceAnchor = false) => {
        const rawSpanPct = parseFloat(kbRoot.style?.getPropertyValue?.("--kb-pad-span-pct") || "55") || 55;
        return padMapper.transform(
          hand,
          rawX,
          rawY,
          nowMs(),
          {
            enabled: Boolean(this.cfg.trackpadDirectEnabled ?? true),
            scaleX: this.cfg.trackpadScaleX ?? 1.65,
            scaleY: this.cfg.trackpadScaleY ?? 1.55,
            thumbBias: this.cfg.trackpadThumbBias ?? 0.06,
            spanRatio: rawSpanPct / 100,
          },
          detectedNativeScale,
          getVerticalAnchor(forceAnchor),
        );
      };

      const invalidateAndReprojectPads = () => {
        cachedVertAnchor = undefined;
        if (this.disposed || this.safetyFuse.isTripped() || !this.cfg.enabled || !rawOrigAnalogRef || !analogCbList) {
          return;
        }
        for (const hand of ["left", "right"] as const) {
          const padObj = hand === "left" ? kbNode.m_leftTrackpad : kbNode.m_rightTrackpad;
          const st = lastRawInput[hand];
          if (!padObj?.active || !st.active) continue;
          const padIdx = hand === "left" ? 1 : 2;
          if (kbNode.BTrackpadLongPressing?.(padIdx)) continue;
          const step = computeMappedStep(hand, st.rawX, st.rawY, true);
          lastSentOutRawX[hand === "left" ? 0 : 1] = step.outRawX;
          const padCode = hand === "left" ? PAD_BTN_LPAD_TOUCH : PAD_BTN_RPAD_TOUCH;
          try {
            rawOrigAnalogRef.call(analogCbList, padCode, st.ctrl, step.outRawX, step.outRawY);
          } catch {
            /* isolate stationary reproject */
          }
        }
      };

      if (pipelineOk && tpObj && analogCbList) {
        // Single-layer idempotent interceptor on m_AnalogCallbacks (cross-plugin safe, 0 nested stacking).
        // Runs in BOTH Direct Sweet-Spot AND Stock 1.25x Linear so .Row_IME mount/unmount never shifts cursor Y!
        analogInterceptor = installSafeCallbackInterceptor(analogCbList, (origAnalogDispatch, args) => {
          rawOrigAnalogRef = origAnalogDispatch;
          const [pad, controllerIdx, rawX, rawY, ...rest] = args as [number, number, number, number, ...any[]];
          if (
            !this.disposed &&
            !this.safetyFuse.isTripped() &&
            this.cfg.enabled &&
            (pad === PAD_BTN_LPAD_TOUCH || pad === PAD_BTN_RPAD_TOUCH) &&
            !kbNode.BTrackpadLongPressing?.(pad === PAD_BTN_LPAD_TOUCH ? 1 : 2)
          ) {
            const hand = pad === PAD_BTN_LPAD_TOUCH ? "left" : "right";
            lastRawInput[hand] = { ctrl: controllerIdx ?? 0, rawX, rawY, active: true };
            const step = computeMappedStep(hand, rawX, rawY, false);
            lastSentOutRawX[hand === "left" ? 0 : 1] = step.outRawX;
            return origAnalogDispatch.call(analogCbList, pad, controllerIdx, step.outRawX, step.outRawY, ...rest);
          }
          if (pad === PAD_BTN_LPAD_TOUCH) lastSentOutRawX[0] = rawX;
          else if (pad === PAD_BTN_RPAD_TOUCH) lastSentOutRawX[1] = rawX;
          return origAnalogDispatch.apply(analogCbList, args);
        });

        if (typeof tpObj.RegisterForGamepadButtonUp === "function") {
          unsubTpTouchReset = tpObj.RegisterForGamepadButtonUp(
            (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number) => {
              const norm = normalizePadButtonArgs(btnOrEv, src, ctrl, false);
              if (norm?.button === PAD_BTN_LPAD_TOUCH) {
                lastRawInput.left.active = false;
                padMapper.reset("left");
              } else if (norm?.button === PAD_BTN_RPAD_TOUCH) {
                lastRawInput.right.active = false;
                padMapper.reset("right");
              }
            },
          );
        }

        // Single-layer unified button interceptor combining Pre-Click Anti-Slip + L2/R2 Half-Pull Arbitration!
        softTriggerArb = new SoftTriggerArbitrator(tpObj, {
          isEnabled: () => {
            if (
              this.disposed ||
              this.safetyFuse.isTripped() ||
              !this.cfg.enabled ||
              (this.cfg.trackpadTriggerSoftPullPct ?? 35) >= 92
            ) {
              return false;
            }
            const livePanel = kbNode.m_keyboardDiv as HTMLElement | undefined;
            const doc = livePanel?.ownerDocument;
            if (!livePanel || !doc || !this.isPanelActuallyVisible(doc, livePanel)) return false;
            const liveVkm = asRec(kbNode?.props?.VirtualKeyboardManager);
            if (liveVkm) {
              return isSteamVkmShowing(liveVkm);
            }
            return true;
          },
          isPadTouched: (side) =>
            Boolean(side === "left" ? kbNode.m_leftTrackpad?.active : kbNode.m_rightTrackpad?.active),
          onBeforePhysicalButtonDown: (btn, _src, ctrl, rep) => {
            if (
              !this.disposed &&
              !this.safetyFuse.isTripped() &&
              !rep &&
              this.cfg.enabled &&
              (this.cfg.trackpadDirectEnabled ?? true) &&
              (btn === PAD_BTN_LPAD_CLICK || btn === PAD_BTN_RPAD_CLICK) &&
              !kbNode.BTrackpadLongPressing?.(btn === PAD_BTN_LPAD_CLICK ? 1 : 2)
            ) {
              const hand = btn === PAD_BTN_LPAD_CLICK ? "left" : "right";
              const stable = padMapper.getStablePressSample(hand);
              const livePanel = kbNode.m_keyboardDiv as HTMLElement | undefined;
              if (stable && livePanel?.isConnected && rawOrigAnalogRef) {
                lastSentOutRawX[hand === "left" ? 0 : 1] = stable.outRawX;
                const touchPadCode = hand === "left" ? PAD_BTN_LPAD_TOUCH : PAD_BTN_RPAD_TOUCH;
                rawOrigAnalogRef.call(analogCbList, touchPadCode, ctrl ?? 0, stable.outRawX, stable.outRawY);
                const padObj = hand === "left" ? kbNode.m_leftTrackpad : kbNode.m_rightTrackpad;
                const pr = livePanel.getBoundingClientRect();
                const rawSpanPct = parseFloat(kbRoot.style?.getPropertyValue?.("--kb-pad-span-pct") || "55") || 55;
                if (padObj?.active && pr.width > 40 && pr.height > 40) {
                  const pt = projectTrackpadAnalog(
                    hand,
                    stable.outRawX,
                    stable.outRawY,
                    { x: pr.left, y: pr.top, width: pr.width, height: pr.height },
                    detectedNativeScale,
                    rawSpanPct / 100,
                  );
                  if (pt) {
                    padObj.x = pt.x;
                    padObj.y = pt.y;
                    const hitEl = livePanel.ownerDocument?.elementFromPoint?.(pt.x, pt.y) as HTMLElement | null;
                    if (hitEl && livePanel.contains(hitEl) && hitEl !== padObj.lastElement) {
                      const prevEl = padObj.lastElement;
                      padObj.lastElement = hitEl;
                      kbNode.OnTrackpadHover?.(prevEl, hitEl);
                    }
                  }
                }
              }
            }
          },
          onSyntheticTriggerEdge: (btnCode, isDown) =>
            this.safetyFuse.guard("syntheticTriggerEdge", () => {
              const curNav = asRec(kbNode?.m_keyboardNavRef?.current?.NavTree?.());
              if (curNav?.BIsActive?.() && typeof kbNode.HandleTrackpadClick === "function") {
                kbNode.HandleTrackpadClick(btnCode, isDown);
              }
            }),
        });
        unsubSoftTrigger = subscribeSoftTrigger((side, down) => {
          softTriggerArb?.handleSoftTrigger(side, down);
        });
      }

      this.patchedKbNodes.set(kbNode, {
        origHover,
        origAnalog,
        analogInterceptor,
        softTriggerArb,
        unsubSoftTrigger,
        unsubTpTouchReset,
        invalidateAndReprojectPads,
      });
    }
  }

  private reconcileVkmHook(inst: Record<string, any> | undefined): void {
    if (!inst) return;
    const isStandalone = Boolean(inst.IsStandaloneKeyboardWindow?.());
    const isDesktopOverlay = Boolean(inst.IsDesktopOverlayWindow?.());
    if (isStandalone || isDesktopOverlay) return;

    const vkm = asRec(inst.VirtualKeyboardManager);
    if (!vkm || typeof vkm.ShowVirtualKeyboard !== "function") return;

    const wantFloating = Boolean(this.cfg.enabled && this.cfg.floating);
    const wantVkmHook = Boolean(this.cfg.enabled && (this.cfg.floating || (this.cfg.trackpadTriggerSoftPullPct ?? 35) < 92));
    let record = this.patchedVkms.get(vkm);

    if (wantVkmHook) {
      if (!record) {
        const origShow = vkm.ShowVirtualKeyboard;
        const origRotate = typeof vkm.RotateKeyboardLocation === "function" ? vkm.RotateKeyboardLocation : undefined;
        const origLocations = Array.isArray(vkm.k_rgKeyboardLocations)
          ? [...vkm.k_rgKeyboardLocations]
          : ["center-bottom", "center-top"];

        vkm.ShowVirtualKeyboard = (ref: unknown, props: unknown, bIsModal?: boolean) => {
          this.lastVkmShownAt = nowMs();
          const forceModal = Boolean(!this.disposed && this.cfg.enabled && this.cfg.floating) ? true : Boolean(bIsModal);
          const ret = origShow.call(vkm, ref, props, forceModal);
          this.enforceStoreUnderlayIfShowing(inst, forceModal);
          queueMicrotask(() => this.reconcileAll());
          return ret;
        };

        if (origRotate) {
          vkm.RotateKeyboardLocation = (bStandalone: boolean, browserWin: unknown, idx = -1) => {
            const ret = origRotate.call(vkm, bStandalone, browserWin, idx);
            try {
              if (!this.disposed && !this.safetyFuse.isTripped() && this.cfg.enabled && this.cfg.floating) {
                const loc = String(vkm.KeyboardLocation || "");
                if ((ALL_SIX_LOCATIONS as string[]).includes(loc)) {
                  this.cfg.anchor = loc as OskAnchorPreset;
                  this.liveCustomPos = undefined;
                  queueMicrotask(() => {
                    if (!this.disposed) this.reconcileAll();
                  });
                  this.schedulePersist({ anchor: loc as OskAnchorPreset });
                }
              }
            } catch {
              /* never throw into SteamUI InitKeyboardLocation render stack */
            }
            return ret;
          };
        }

        let unsubShowing: (() => void) | undefined;
        const subObj = vkm.m_bIsVirtualKeyboardShowing;
        if (subObj && typeof subObj.Subscribe === "function") {
          const sub = subObj.Subscribe((showing: boolean) => {
            if (this.disposed) return;
            if (showing) {
              this.lastVkmShownAt = nowMs();
              if (this.cfg.enabled && this.cfg.floating) {
                if (vkm.m_bIsVirtualKeyboardModal?.Value === false) {
                  vkm.m_bIsVirtualKeyboardModal?.Set?.(true);
                }
                this.enforceStoreUnderlayIfShowing(inst, true);
              }
            }
            queueMicrotask(() => {
              if (!this.disposed) this.reconcileAll();
            });
          });
          unsubShowing = () => {
            try {
              sub?.Unsubscribe?.();
              sub?.unsubscribe?.();
            } catch {
              /* ignore */
            }
          };
        }

        record = { origShow, origRotate, origLocations, unsubShowing };
        this.patchedVkms.set(vkm, record);
      }

      if (wantFloating) {
        vkm.k_rgKeyboardLocations = [...ALL_SIX_LOCATIONS];
        const anchorIdx = (ALL_SIX_LOCATIONS as string[]).indexOf(this.cfg.anchor);
        if (anchorIdx >= 0 && typeof vkm.m_iKeyboardLocation === "number") {
          vkm.m_iKeyboardLocation = anchorIdx;
        }
        if (vkm.m_bIsVirtualKeyboardModal?.Value === false) {
          vkm.m_bIsVirtualKeyboardModal?.Set?.(true);
        }
        this.enforceStoreUnderlayIfShowing(inst, true);
      } else {
        vkm.k_rgKeyboardLocations = [...record.origLocations];
        if (typeof vkm.m_iKeyboardLocation === "number" && vkm.m_iKeyboardLocation >= record.origLocations.length) {
          vkm.m_iKeyboardLocation = 0;
        }
      }
    } else if (record) {
      this.restoreVkm(vkm, record);
    }
  }

  private restoreVkm(vkm: Record<string, any>, record: PatchedVkmRecord): void {
    try {
      vkm.ShowVirtualKeyboard = record.origShow;
      if (record.origRotate) vkm.RotateKeyboardLocation = record.origRotate;
      vkm.k_rgKeyboardLocations = [...record.origLocations];
      if (typeof vkm.m_iKeyboardLocation === "number" && vkm.m_iKeyboardLocation >= record.origLocations.length) {
        vkm.m_iKeyboardLocation = 0;
      }
      record.unsubShowing?.();
      if (vkm.m_bIsVirtualKeyboardModal?.Value === true) {
        vkm.m_bIsVirtualKeyboardModal?.Set?.(false);
      }
    } catch {
      /* ignore teardown errors */
    } finally {
      this.patchedVkms.delete(vkm);
    }
  }

  private buildStyleSheetText(): string {
    return `
/* Zero-Hash & O(1) Blink RuleSet-Bucketed Stylesheet */
body[data-kb-floating-mode="1"] [data-kb-qam-host="1"] {
  height: auto !important;
}
body[data-kb-floating-mode="1"] [data-kb-qam-embedded="1"]:not([data-kb-qam-ingame="1"]) {
  height: calc(100% - 80px) !important;
}
body[data-kb-floating-mode="1"] [data-kb-qam-embedded="1"][data-kb-qam-ingame="1"] {
  height: 100% !important;
}
body[data-kb-floating-mode="1"] [data-kb-qam-embedded-inner="1"] {
  transform: translateY(var(--kb-qam-lift, 0px));
  transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
body[data-kb-floating-mode="1"] #MouseHoverBlockerHack {
  pointer-events: none !important;
}

/* Crucial: -valve-app-region: pass-through lets touch-drag & scroll pass straight through SP into Store/Workshop BrowserView */
[data-kb-floating="1"] {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  z-index: 7500 !important;
  pointer-events: none !important;
  background: transparent !important;
  -valve-app-region: pass-through !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"] {
  position: relative;
  background: transparent !important;
  background-color: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
[data-kb-floating="1"] [data-kb-osk-panel="1"] {
  position: fixed !important;
  right: auto !important;
  bottom: auto !important;
  margin: 0 !important;
  padding: 5px 5px 6px !important;
  box-sizing: border-box !important;
  pointer-events: auto !important;
  -valve-app-region: no-drag !important;
  border-radius: 16px !important;
  box-shadow: 0 16px 42px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.14) !important;
  overflow: visible !important;
  contain: layout style;
}
[data-kb-floating="1"]:not([data-kb-dragging="1"]) [data-kb-osk-panel="1"] {
  transform: none !important;
}

/* 60fps GPU-composited drag & active trackpad mode: zero backdrop-blur re-sampling & zero CSS transition lag */
[data-kb-dragging="1"] [data-kb-osk-panel="1"],
[data-kb-dragging="1"] [data-kb-keycap="1"],
[data-kb-osk-panel="1"][data-kb-pad-active="1"] [data-kb-keycap="1"] {
  transition: none !important;
}
[data-kb-dragging="1"] [data-kb-osk-panel="1"] {
  will-change: transform !important;
}
[data-kb-dragging="1"] .kb-osk-underlay-stack {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

/* Width-Adaptive Single-Pad Coverage Span (Frame-0 .Panel fallback + stamped [data-kb-pad-layer="1"]) */
[data-kb-styled="1"] [data-kb-pad-layer="1"],
[data-kb-styled="1"] [data-kb-std-layout="1"] > .Panel:not(.Row_0):not(.Row_1):not(.Row_2):not(.Row_3):not(.Row_4):not(.Row_IME) {
  width: var(--kb-pad-span-pct, 55%) !important;
  z-index: 7 !important;
}

/* Suppress white key focus ring at rest in Passive Touch-First mode, while keeping active trackpad hover crisp */
[data-kb-no-focus="1"] [data-kb-osk-panel="1"]:not([data-kb-pad-active="1"]) {
  --key-focused-background-color: var(--key-background-color) !important;
  --key-focused-color: var(--key-color) !important;
  --key-focused-shift-label-color: var(--key-shift-label-color) !important;
}
[data-kb-no-focus="1"] [data-kb-osk-panel="1"]:not([data-kb-pad-active="1"]) [data-kb-key-img="1"] {
  filter: none !important;
}

/* Fluid Row & Symmetric Horizontal/Vertical Key Spacing */
[data-kb-styled="1"] [data-kb-row] {
  position: relative;
  z-index: 1;
  background: transparent !important;
  background-color: transparent !important;
  margin: 0 !important;
}
[data-kb-styled="1"] [data-kb-subpanel="1"] {
  position: relative;
  z-index: 1;
  background: transparent !important;
  background-color: transparent !important;
}
[data-kb-styled="1"] [data-kb-key="1"] {
  padding: var(--kb-key-pad, 1.5px) !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[data-kb-floating="1"] [data-kb-row] [data-kb-key="1"] {
  height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
}
[data-kb-styled="1"] [data-kb-key="1"]:active {
  z-index: 999 !important;
}
[data-kb-styled="1"] [data-kb-keycap="1"] {
  position: relative !important;
  display: flex !important;
  flex-direction: row !important;
  align-items: center !important;
  justify-content: center !important;
  width: 100% !important;
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  pointer-events: none !important;
  border-radius: var(--kb-key-radius, 0px) !important;
  border: 1px solid var(--kb-key-border, transparent) !important;
  box-shadow: var(--kb-key-shadow, none) !important;
  transition: border-radius 120ms ease, background-color 90ms ease, border-color 90ms ease;
}

/* Proportional Keycap Typography, Top-Right Secondary Symbols & VKClose Cleanup */
[data-kb-styled="1"] [data-kb-key-label="1"] {
  font-size: var(--kb-key-font-size, 14.5px) !important;
  line-height: 1.08 !important;
  margin: 0 !important;
  transform: none !important;
  text-align: center !important;
  pointer-events: none !important;
}
[data-kb-styled="1"] [data-kb-num-main="1"] {
  font-size: var(--kb-key-num-font-size, 13.4px) !important;
  transform: translateY(2px) !important;
}
[data-kb-styled="1"] [data-kb-arrow-span="1"] {
  position: static !important;
  margin: 0 !important;
  transform: none !important;
  opacity: 1 !important;
  display: inline-flex !important;
  align-items: center !important;
  justify-content: center !important;
}
[data-kb-styled="1"] [data-kb-arrow-empty="1"],
[data-kb-styled="1"] [data-kb-close-sub="1"] {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-key-sub="1"] {
  position: absolute !important;
  top: 2px !important;
  right: 3px !important;
  margin: 0 !important;
  transform: none !important;
  font-size: var(--kb-key-sub-font-size, 8.2px) !important;
  line-height: 1 !important;
  opacity: 0.62 !important;
  pointer-events: none !important;
}
[data-kb-styled="1"] [data-kb-key-svg="1"] {
  width: var(--kb-key-icon-size, 17px) !important;
  height: var(--kb-key-icon-size, 17px) !important;
  margin: auto !important;
  flex-shrink: 0 !important;
}
[data-kb-styled="1"] [data-kb-key-img="1"] {
  max-width: var(--kb-key-icon-size, 16px) !important;
  max-height: var(--kb-key-icon-size, 16px) !important;
}
[data-kb-styled="1"] [data-kb-mod-label="1"] {
  font-size: var(--kb-key-mod-font-size, 11px) !important;
  letter-spacing: -0.02em !important;
}

/* Apple iOS 2-Tier Pinyin Syllable Lip + Non-Truncating Scroll Ribbon + Expandable Candidate Sheet */
[data-kb-styled="1"] [data-kb-ime-aux="1"],
[data-kb-styled="1"] [data-kb-ime-empty="1"] {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-ime-row="1"] {
  position: relative;
  z-index: 2;
  display: flex !important;
  flex-wrap: nowrap !important;
  overflow-x: auto !important;
  overflow-y: hidden !important;
  scrollbar-width: none !important;
  min-height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px)) !important;
  margin: 0 var(--kb-ime-right-guard, 28px) var(--kb-ime-bottom-gap, 5px) 0 !important;
  padding: 0 !important;
  box-sizing: border-box !important;
  align-items: stretch !important;
  background: transparent !important;
  background-color: transparent !important;
}
[data-kb-styled="1"] [data-kb-ime-row="1"]::-webkit-scrollbar {
  display: none !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"] [data-kb-ime-row="1"] {
  margin-top: var(--kb-ime-preedit-band, 15px) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-has-ime="1"][data-kb-ime-expanded="1"] {
  padding-top: calc(var(--kb-panel-pad, 5px) + var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px) + var(--kb-ime-bottom-gap, 5px)) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-has-ime="1"][data-kb-ime-has-aux="1"][data-kb-ime-expanded="1"] {
  padding-top: calc(var(--kb-panel-pad, 5px) + var(--kb-ime-preedit-band, 15px) + var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px) + var(--kb-ime-bottom-gap, 5px)) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-expanded="1"] [data-kb-ime-row="1"] {
  position: absolute !important;
  left: var(--kb-panel-pad, 5px) !important;
  right: var(--kb-panel-pad, 5px) !important;
  top: var(--kb-panel-pad, 5px) !important;
  bottom: var(--kb-panel-pad, 5px) !important;
  height: auto !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 4px 30px 6px 4px !important;
  z-index: 4 !important;
  flex-wrap: wrap !important;
  align-content: flex-start !important;
  overflow-x: hidden !important;
  overflow-y: auto !important;
  background: var(--kb-scrim-fill, rgba(16, 22, 31, 0.95)) !important;
  backdrop-filter: blur(14px) !important;
  -webkit-backdrop-filter: blur(14px) !important;
  border-radius: calc(var(--kb-key-radius, 8px) * 0.9) !important;
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.14)) !important;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45) !important;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"][data-kb-ime-expanded="1"] [data-kb-ime-row="1"] {
  top: calc(var(--kb-panel-pad, 5px) + var(--kb-ime-preedit-band, 15px)) !important;
}
[data-kb-styled="1"] [data-kb-ime-slot="1"] {
  background: transparent !important;
  background-color: transparent !important;
  height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px)) !important;
  min-height: 0 !important;
  max-height: none !important;
  padding: var(--kb-key-pad, 1.5px) !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[data-kb-styled="1"] [data-kb-ime-cell="1"] {
  flex: 1 0 auto !important;
  width: auto !important;
  max-width: none !important;
  min-width: 34px !important;
}
[data-kb-styled="1"] [data-kb-ime-pager="1"] {
  flex: 0 0 24px !important;
  width: 24px !important;
  max-width: 24px !important;
  min-width: 24px !important;
}
[data-kb-styled="1"] [data-kb-ime-pill="1"] {
  pointer-events: none !important;
  width: 100% !important;
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  padding: 0 8px !important;
  box-sizing: border-box !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.72)) !important;
  background-color: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.72)) !important;
  border-radius: calc(var(--kb-key-radius, 0px) * 0.82) !important;
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.13)) !important;
  box-shadow: var(--kb-key-shadow, none) !important;
}
[data-kb-styled="1"] [data-kb-ime-pager="1"] [data-kb-ime-pill="1"] {
  padding: 0 2px !important;
}
[data-kb-styled="1"] [data-kb-ime-primary="1"] {
  border-color: var(--kb-ime-primary-border, rgba(123, 220, 197, 0.48)) !important;
}
[data-kb-styled="1"] [data-kb-ime-text="1"] {
  pointer-events: none !important;
  font-size: var(--kb-ime-font-size, 11.8px) !important;
  line-height: 1.2 !important;
  font-weight: 650 !important;
  color: var(--kb-key-fg, #f2f6fc) !important;
  margin: 0 !important;
  letter-spacing: -0.01em !important;
  white-space: nowrap !important;
  overflow: visible !important;
  text-overflow: clip !important;
}
[data-kb-styled="1"] .kb-osk-ime-chrome {
  position: absolute;
  left: var(--kb-panel-pad, 5px);
  right: var(--kb-panel-pad, 5px);
  top: var(--kb-panel-pad, 5px);
  height: 0;
  pointer-events: none;
  z-index: 6;
  display: none;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-has-ime="1"] .kb-osk-ime-chrome {
  display: block;
}
[data-kb-styled="1"] .kb-osk-ime-preedit-lip {
  display: none;
  height: var(--kb-ime-preedit-band, 15px);
  line-height: var(--kb-ime-preedit-band, 15px);
  padding: 0 30px 0 4px;
  font-size: var(--kb-ime-preedit-size, 10.5px);
  font-weight: 750;
  letter-spacing: 0.01em;
  color: var(--kb-accent-color, #62d9f5);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"] .kb-osk-ime-preedit-lip {
  display: block;
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn {
  display: none;
  position: absolute;
  right: 1px;
  top: var(--kb-key-pad, 1.5px);
  width: 24px;
  height: calc(var(--kb-ime-row-height, 28px) + var(--kb-key-gap, 4px) - (var(--kb-key-pad, 1.5px) * 2));
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;
  border-radius: calc(var(--kb-key-radius, 6px) * 0.82);
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.16));
  background: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.82));
  color: var(--kb-key-fg, #f2f6fc);
  transition: background-color 90ms ease, border-color 90ms ease;
}
[data-kb-styled="1"] [data-kb-osk-panel="1"][data-kb-ime-has-aux="1"] .kb-osk-ime-expand-btn {
  top: calc(var(--kb-ime-preedit-band, 15px) + var(--kb-key-pad, 1.5px));
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn[data-kb-visible="1"] {
  display: flex;
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn:hover,
[data-kb-styled="1"] .kb-osk-ime-expand-btn[data-kb-pad-hover="1"] {
  border-color: var(--kb-accent-color, #62d9f5) !important;
  background: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 32%, rgba(20, 27, 38, 0.9)) !important;
}
[data-kb-styled="1"] .kb-osk-ime-chevron {
  width: 13px;
  height: 13px;
  pointer-events: none;
  transition: transform 130ms ease;
}
[data-kb-styled="1"] .kb-osk-ime-expand-btn[data-kb-expanded="1"] .kb-osk-ime-chevron {
  transform: rotate(180deg);
}

/* iPhone Portrait 10-Column Compact Ergonomic Mode (single O(1) rules) */
[data-kb-compact="1"] [data-kb-key-img="1"],
[data-kb-compact="1"] [data-kb-compact-hide="1"] {
  display: none !important;
}
[data-kb-floating="1"][data-kb-compact="1"] [data-kb-row0-key="1"] {
  height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) * 0.96 + var(--kb-key-gap, 4px)) !important;
}
[data-kb-compact="1"] [data-kb-compact-bs="1"] {
  flex-grow: 0 !important;
  width: 14.5% !important;
}
[data-kb-compact="1"] [data-kb-row="1"] {
  padding: 0 1% !important;
  box-sizing: border-box !important;
}
[data-kb-compact="1"] [data-kb-row="2"] {
  padding-left: 1.8% !important;
  box-sizing: border-box !important;
}
[data-kb-compact="1"] [data-kb-compact-enter="1"] {
  flex-grow: 0 !important;
  width: 10% !important;
}
[data-kb-compact="1"] [data-kb-compact-lshift="1"] {
  flex-grow: 0 !important;
  width: 11.8% !important;
}

/* Underlay Stack: Wallpaper -> Dimming Scrim -> Reserved Voice Waveform Light-Guide */
[data-kb-styled="1"] .kb-osk-underlay-stack {
  position: absolute;
  inset: 0;
  z-index: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
  contain: strict;
  transform: translateZ(0);
  backdrop-filter: blur(var(--kb-backdrop-blur, 0px));
  -webkit-backdrop-filter: blur(var(--kb-backdrop-blur, 0px));
}
[data-kb-styled="1"] .kb-osk-layer-wallpaper {
  position: absolute;
  inset: 0;
  background-image: var(--kb-wallpaper-url, none);
  background-repeat: no-repeat;
  background-size: var(--kb-wallpaper-fit, cover);
  background-position: 50% var(--kb-wallpaper-posy, 50%);
  filter: blur(var(--kb-wallpaper-blur, 0px));
  transform: scale(var(--kb-wallpaper-overscan, 1));
  transform-origin: center;
}
[data-kb-styled="1"] .kb-osk-layer-scrim {
  position: absolute;
  inset: 0;
  background: var(--kb-scrim-fill, rgba(35, 38, 46, 1));
}
[data-kb-styled="1"] .kb-osk-layer-voice {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 160ms ease;
}
[data-kb-styled="1"][data-kb-voice-active="1"] .kb-osk-layer-voice {
  opacity: 1;
}

/* Theme Key Colors & O(1) Trackpad Hover Highlight */
[data-kb-custom-colors="1"] [data-kb-keycap="1"] {
  background-color: var(--kb-key-bg) !important;
  color: var(--kb-key-fg) !important;
}
[data-kb-custom-colors="1"] [data-kb-meta-keycap="1"] {
  background-color: var(--kb-meta-key-bg) !important;
}
[data-kb-custom-colors="1"] [data-kb-osk-panel="1"][data-kb-pad-active="1"] [data-kb-pad-hover="1"] > [data-kb-keycap="1"],
[data-kb-custom-colors="1"] [data-kb-osk-panel="1"][data-kb-pad-active="1"] [data-kb-pad-hover="1"] > [data-kb-ime-pill="1"] {
  background-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 36%, var(--kb-key-bg, rgba(46, 55, 70, 0.92))) !important;
  border-color: color-mix(in srgb, var(--kb-accent-color, #62d9f5) 76%, rgba(255, 255, 255, 0.36)) !important;
  color: #ffffff !important;
}
[data-kb-custom-colors="0"] [data-kb-keycap="1"] {
  opacity: var(--kb-native-key-opacity, 1);
}

/* Non-Intrusive Auto-Dimming Top Drag Handle */
[data-kb-floating="1"] .kb-osk-dragbar {
  position: absolute;
  top: -16px;
  left: 50%;
  transform: translateX(-50%);
  width: 104px;
  height: 15px;
  border-radius: 999px;
  background: rgba(15, 20, 29, 0.04);
  border: 1px solid transparent;
  box-shadow: none;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
  user-select: none;
  pointer-events: auto;
  -valve-app-region: no-drag !important;
  z-index: 20;
  transition: background 170ms ease, border-color 170ms ease, box-shadow 170ms ease, transform 170ms cubic-bezier(0.22, 1, 0.36, 1);
}
[data-kb-floating="1"] .kb-osk-dragbar::after {
  content: "";
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: rgba(235, 243, 252, 0.24);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
  transition: width 170ms cubic-bezier(0.22, 1, 0.36, 1), height 170ms ease, background 170ms ease, box-shadow 170ms ease, opacity 170ms ease;
}
[data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active) {
  background: rgba(15, 20, 29, 0.36);
  border-color: rgba(255, 255, 255, 0.11);
}
[data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active)::after {
  width: 40px;
  background: rgba(235, 243, 252, 0.58);
}
[data-kb-floating="1"] .kb-osk-dragbar.is-dragging,
[data-kb-floating="1"] .kb-osk-dragbar:active {
  cursor: grabbing;
  background: rgba(14, 19, 28, 0.94);
  border-color: rgba(255, 255, 255, 0.24);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.54);
  transform: translateX(-50%) scale(1.04);
}
[data-kb-floating="1"] .kb-osk-dragbar.is-dragging::after,
[data-kb-floating="1"] .kb-osk-dragbar:active::after {
  width: 46px;
  height: 4px;
  background: var(--kb-accent-color, #62d9f5);
  box-shadow: 0 0 10px var(--kb-accent-color, #62d9f5);
}
`;
  }

  private ensureDocStyle(doc: Document, active: boolean): void {
    const existing = doc.querySelector<HTMLStyleElement>('style[data-kb-osk-appearance="1"]');
    if (!active) {
      existing?.remove();
      return;
    }
    const css = this.buildStyleSheetText();
    if (existing) {
      if (existing.textContent !== css) existing.textContent = css;
      return;
    }
    const style = doc.createElement("style");
    style.setAttribute("data-kb-osk-appearance", "1");
    style.textContent = css;
    (doc.head || doc.documentElement)?.appendChild(style);
  }

  private findPanel(kbRoot: HTMLElement): HTMLElement | undefined {
    for (const raw of Array.from(kbRoot.children)) {
      if (!raw || raw.nodeType !== 1) continue;
      const child = raw as HTMLElement;
      if (child.hasAttribute("data-kb-injected")) continue;
      if (child.querySelector('[role="button"][data-key]') || child.classList.contains("Panel")) {
        return child;
      }
    }
    return undefined;
  }

  private ensureUnderlayStack(doc: Document, panel: HTMLElement): void {
    let stack = panel.querySelector<HTMLElement>(':scope > .kb-osk-underlay-stack[data-kb-injected="underlay"]');
    if (!stack) {
      stack = doc.createElement("div");
      stack.className = "kb-osk-underlay-stack";
      stack.setAttribute("data-kb-injected", "underlay");
      stack.setAttribute("aria-hidden", "true");

      const wpLayer = doc.createElement("div");
      wpLayer.className = "kb-osk-layer-wallpaper";

      const scrimLayer = doc.createElement("div");
      scrimLayer.className = "kb-osk-layer-scrim";

      const voiceCanvas = doc.createElement("canvas");
      voiceCanvas.className = "kb-osk-layer-voice";
      voiceCanvas.setAttribute("data-kb-voice-slot", "1");

      stack.append(wpLayer, scrimLayer, voiceCanvas);
      panel.appendChild(stack);
    }
  }

  private measureImeExtraHeight(panel: HTMLElement): number {
    const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
    if (!imeRow) return 0;
    if (panel.getAttribute("data-kb-ime-expanded") === "1") {
      const hasAux = panel.getAttribute("data-kb-ime-has-aux") === "1";
      const effKeyH = this.cfg.floating ? this.cfg.keyHeightPx : 44;
      const rowH = Math.max(25, Math.min(33, Math.round(effKeyH * 0.66)));
      const gap = this.cfg.keyGapPx || 4;
      const bottomGap = this.cfg.floating ? 5 : 3;
      return Math.round(rowH + gap + bottomGap + (hasAux ? 15 : 0));
    }
    const h = imeRow.offsetHeight || 0;
    if (h <= 0) return 0;
    const win = panel.ownerDocument?.defaultView;
    const cs = win ? win.getComputedStyle(imeRow) : undefined;
    const mt = cs ? parseFloat(cs.marginTop || "0") || 0 : 0;
    const mb = cs ? parseFloat(cs.marginBottom || "0") || 0 : 5;
    return Math.round(h + mt + mb);
  }

  private ensureImeChrome(doc: Document, panel: HTMLElement): void {
    let chrome = panel.querySelector<HTMLElement>(':scope > .kb-osk-ime-chrome[data-kb-injected="ime-chrome"]');
    if (chrome) return;

    chrome = doc.createElement("div");
    chrome.className = "kb-osk-ime-chrome";
    chrome.setAttribute("data-kb-injected", "ime-chrome");

    const lip = doc.createElement("div");
    lip.className = "kb-osk-ime-preedit-lip";
    lip.setAttribute("aria-hidden", "true");

    const btn = doc.createElement("div");
    btn.className = "kb-osk-ime-expand-btn";
    btn.setAttribute("role", "button");
    btn.setAttribute("aria-label", "Toggle candidate sheet");

    const svgNs = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(svgNs, "svg");
    svg.setAttribute("class", "kb-osk-ime-chevron");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    const pathEl = doc.createElementNS(svgNs, "path");
    pathEl.setAttribute("d", "M4.2 6.2L8 10L11.8 6.2");
    pathEl.setAttribute("stroke", "currentColor");
    pathEl.setAttribute("stroke-width", "1.9");
    pathEl.setAttribute("stroke-linecap", "round");
    pathEl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pathEl);
    btn.appendChild(svg);

    chrome.append(lip, btn);
    panel.appendChild(chrome);

    let lastToggleAt = 0;
    const toggleExpand = (ev: Event) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const tNow = nowMs();
      if (tNow - lastToggleAt < 90) return;
      lastToggleAt = tNow;
      const next = panel.getAttribute("data-kb-ime-expanded") !== "1";
      toggleAttr(panel, "data-kb-ime-expanded", next);
      toggleAttr(btn, "data-kb-expanded", next);
      const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
      if (imeRow) {
        imeRow.scrollLeft = 0;
        imeRow.scrollTop = 0;
      }
    };
    const preventFocus = (ev: Event) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
    };

    btn.addEventListener("mousedown", preventFocus, true);
    btn.addEventListener("touchstart", preventFocus, { capture: true, passive: false });
    btn.addEventListener("click", toggleExpand, true);
    btn.addEventListener("touchend", toggleExpand, { capture: true, passive: false });
    btn.addEventListener("vgp_onbuttonup", toggleExpand as EventListener);

    // Touch horizontal scroll on 1-row .Row_IME + auto-collapse expanded sheet on word candidate tap/click
    let touchScroll: { startX: number; startScroll: number; moved: boolean } | undefined;
    const onPanelTouchStart = (ev: TouchEvent) => {
      if (panel.getAttribute("data-kb-ime-expanded") === "1" || ev.touches.length !== 1) {
        touchScroll = undefined;
        return;
      }
      const target = ev.target as HTMLElement | null;
      const imeRow = target?.closest?.(".Row_IME") as HTMLElement | null;
      if (!imeRow || !panel.contains(imeRow)) {
        touchScroll = undefined;
        return;
      }
      touchScroll = {
        startX: ev.touches[0].clientX,
        startScroll: imeRow.scrollLeft,
        moved: false,
      };
    };
    const onPanelTouchMove = (ev: TouchEvent) => {
      if (!touchScroll || ev.touches.length !== 1) return;
      const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
      if (!imeRow) return;
      const dx = ev.touches[0].clientX - touchScroll.startX;
      if (!touchScroll.moved && Math.abs(dx) >= 6) {
        touchScroll.moved = true;
      }
      if (touchScroll.moved) {
        imeRow.scrollLeft = touchScroll.startScroll - dx;
        ev.stopPropagation();
      }
    };
    const onPanelClickCapture = (ev: Event) => {
      if (touchScroll?.moved) {
        touchScroll = undefined;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        return;
      }
      touchScroll = undefined;
      if (panel.getAttribute("data-kb-ime-expanded") === "1") {
        const target = ev.target as HTMLElement | null;
        const cell = target?.closest?.('[data-kb-ime-cell="1"]');
        if (cell && panel.contains(cell)) {
          queueMicrotask(() => {
            toggleAttr(panel, "data-kb-ime-expanded", false);
            toggleAttr(btn, "data-kb-expanded", false);
          });
        }
      }
    };
    const onPanelVgpUp = (ev: Event) => {
      if (panel.getAttribute("data-kb-ime-expanded") === "1") {
        const target = ev.target as HTMLElement | null;
        const cell = target?.closest?.('[data-kb-ime-cell="1"]');
        if (cell && panel.contains(cell)) {
          queueMicrotask(() => {
            toggleAttr(panel, "data-kb-ime-expanded", false);
            toggleAttr(btn, "data-kb-expanded", false);
          });
        }
      }
    };

    panel.addEventListener("touchstart", onPanelTouchStart, { capture: true, passive: true });
    panel.addEventListener("touchmove", onPanelTouchMove, { capture: true, passive: true });
    panel.addEventListener("click", onPanelClickCapture, true);
    panel.addEventListener("vgp_onbuttonup", onPanelVgpUp, false);

    stampKeyboardStructure(panel);

    this.imeCleanups.set(panel, () => {
      btn.removeEventListener("mousedown", preventFocus, true);
      btn.removeEventListener("touchstart", preventFocus, true);
      btn.removeEventListener("click", toggleExpand, true);
      btn.removeEventListener("touchend", toggleExpand, true);
      btn.removeEventListener("vgp_onbuttonup", toggleExpand as EventListener);
      panel.removeEventListener("touchstart", onPanelTouchStart, true);
      panel.removeEventListener("touchmove", onPanelTouchMove, true);
      panel.removeEventListener("click", onPanelClickCapture, true);
      panel.removeEventListener("vgp_onbuttonup", onPanelVgpUp, false);
    });
  }

  private ensureDragBar(
    inst: Record<string, any> | undefined,
    doc: Document,
    kbRoot: HTMLElement,
    panel: HTMLElement,
    wantDragBar: boolean,
  ): void {
    const existing = panel.querySelector<HTMLElement>(':scope > .kb-osk-dragbar[data-kb-injected="dragbar"]');
    if (!wantDragBar) {
      this.dragCleanups.get(panel)?.();
      this.dragCleanups.delete(panel);
      this.imeCleanups.get(panel)?.();
      this.imeCleanups.delete(panel);
      existing?.remove();
      return;
    }
    if (existing) return;

    const bar = doc.createElement("div");
    bar.className = "kb-osk-dragbar";
    bar.setAttribute("data-kb-injected", "dragbar");
    bar.setAttribute("role", "separator");
    bar.setAttribute("aria-label", "Drag Floating Keyboard");
    panel.appendChild(bar);

    const win = doc.defaultView;
    if (!win) return;

    let dragState:
      | {
          startClientX: number;
          startClientY: number;
          startLeft: number;
          startTop: number;
          latestClientX: number;
          latestClientY: number;
          sw: number;
          sh: number;
          imeExtraH: number;
          minX: number;
          maxX: number;
          minY: number;
          maxY: number;
          bodyMinY: number;
          bodyMaxY: number;
          rafId: number;
          qamActive: boolean;
          qamLeft: number;
          qamRight: number;
          qamTop: number;
          qamBottom: number;
          qamHeight: number;
          qamDoc?: Document;
        }
      | undefined;

    const computeClampedFromPointer = (st: NonNullable<typeof dragState>, cx: number, cy: number) => {
      const nextLeft = Math.round(Math.max(st.minX, Math.min(st.maxX, st.startLeft + (cx - st.startClientX))));
      const nextTop = Math.round(Math.max(st.minY, Math.min(st.maxY, st.startTop + (cy - st.startClientY))));
      const bodyTop = nextTop + st.imeExtraH;
      const normX = Number(Math.max(0, Math.min(1, (nextLeft - st.minX) / Math.max(1, st.maxX - st.minX))).toFixed(4));
      const normY = Number(
        Math.max(0, Math.min(1, (bodyTop - st.bodyMinY) / Math.max(1, st.bodyMaxY - st.bodyMinY))).toFixed(4),
      );
      return { nextLeft, nextTop, normX, normY };
    };

    const beginDrag = (clientX: number, clientY: number, ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
      const rect = panel.getBoundingClientRect();
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      const sw = rect.width || panel.offsetWidth || 460;
      const sh = rect.height || panel.offsetHeight || 214;
      const imeExtraH = this.measureImeExtraHeight(panel);
      const keysBodyH = Math.max(120, sh - imeExtraH);

      const minX = Math.min(8, Math.max(0, (vw - sw) * 0.5));
      const maxX = Math.max(minX, vw - sw - 8);
      const minY = 4;
      const maxY = Math.max(minY, vh - sh - 8);
      const bodyMinY = Math.min(8, Math.max(0, (vh - keysBodyH) * 0.5));
      const bodyMaxY = Math.max(bodyMinY, vh - keysBodyH - 8);

      const curLeft = Math.round(rect.left);
      const curTop = Math.round(rect.top);
      panel.style.setProperty("left", `${curLeft}px`, "important");
      panel.style.setProperty("top", `${curTop}px`, "important");
      panel.style.setProperty("transform", "translate3d(0px, 0px, 0px)", "important");
      kbRoot.setAttribute("data-kb-dragging", "1");
      bar.classList.add("is-dragging");

      // Snapshot QAM collision bounds ONCE at drag start so moveDrag runs with 0 DOM reads
      const openSideMenu = inst?.MenuStore?.GetOpenSideMenu?.();
      const qamOpen = openSideMenu === 2;
      const vkm = asRec(inst?.VirtualKeyboardManager);
      const { host, qamWin } = qamOpen ? this.resolveQamHostInfo(doc) : {};
      const qamDoc = qamWin?.document;
      const qamActive = Boolean(qamOpen && this.isKeyboardOwnedByQam(vkm, doc, qamDoc, false));
      const hr = qamActive ? host?.getBoundingClientRect() : undefined;
      const isExpanded =
        Boolean(hr && hr.width > 500 && hr.left < 120) || Boolean(qamDoc?.querySelector(".QAMFriendExpanded"));
      const qamLeft = isExpanded ? 0 : 506;
      const qamRight = hr && hr.right > qamLeft ? hr.right : 854;
      const qamTop = hr && hr.height > 100 ? hr.top : 40;
      const qamBottom = hr && hr.height > 100 ? hr.bottom : 494;
      const qamHeight = Math.max(200, qamBottom - qamTop);

      dragState = {
        startClientX: clientX,
        startClientY: clientY,
        startLeft: curLeft,
        startTop: curTop,
        latestClientX: clientX,
        latestClientY: clientY,
        sw,
        sh,
        imeExtraH,
        minX,
        maxX,
        minY,
        maxY,
        bodyMinY,
        bodyMaxY,
        rafId: 0,
        qamActive,
        qamLeft,
        qamRight,
        qamTop,
        qamBottom,
        qamHeight,
        qamDoc,
      };
    };

    const flushDragFrame = () => {
      if (!dragState) return;
      dragState.rafId = 0;
      const { nextLeft, nextTop, normX, normY } = computeClampedFromPointer(
        dragState,
        dragState.latestClientX,
        dragState.latestClientY,
      );
      const dx = nextLeft - dragState.startLeft;
      const dy = nextTop - dragState.startTop;
      panel.style.setProperty("transform", `translate3d(${dx}px, ${dy}px, 0px)`, "important");

      this.cfg.anchor = "custom";
      this.cfg.customX = normX;
      this.cfg.customY = normY;
      this.liveCustomPos = { x: normX, y: normY };

      if (dragState.qamActive) {
        const kbRight = nextLeft + dragState.sw;
        const horizOverlap = kbRight > dragState.qamLeft + 14 && nextLeft < dragState.qamRight - 14;
        const underLowerQam =
          nextTop >= dragState.qamTop + dragState.qamHeight * 0.34 && nextTop < dragState.qamBottom - 10;
        const liftPx =
          horizOverlap && underLowerQam
            ? Math.round(Math.min(dragState.qamHeight * 0.56, Math.max(0, dragState.qamBottom - nextTop + 8)))
            : 0;
        const liftCss = liftPx > 0 ? `-${liftPx}px` : "0px";
        dragState.qamDoc?.documentElement?.style?.setProperty("--kb-qam-lift", liftCss);
        doc.documentElement?.style?.setProperty("--kb-qam-lift", liftCss);
      }
    };

    const moveDrag = (clientX: number, clientY: number, ev: Event) => {
      if (!dragState) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragState.latestClientX = clientX;
      dragState.latestClientY = clientY;
      if (!dragState.rafId) {
        dragState.rafId = win.requestAnimationFrame(flushDragFrame);
      }
    };

    const endDrag = () => {
      bar.classList.remove("is-dragging");
      if (!dragState) {
        kbRoot.removeAttribute("data-kb-dragging");
        return;
      }
      if (dragState.rafId) {
        win.cancelAnimationFrame(dragState.rafId);
        dragState.rafId = 0;
      }
      const { nextLeft, nextTop, normX, normY } = computeClampedFromPointer(
        dragState,
        dragState.latestClientX,
        dragState.latestClientY,
      );
      dragState = undefined;

      kbRoot.removeAttribute("data-kb-dragging");
      panel.style.setProperty("left", `${nextLeft}px`, "important");
      panel.style.setProperty("top", `${nextTop}px`, "important");
      panel.style.removeProperty("transform");

      this.cfg.anchor = "custom";
      this.cfg.customX = normX;
      this.cfg.customY = normY;
      this.liveCustomPos = undefined;

      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
      triggerKeyboardGeometryScan();
      this.schedulePersist({ anchor: "custom", customX: normX, customY: normY });
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) beginDrag(e.touches[0].clientX, e.touches[0].clientY, e);
    };
    const onTouchMove = (e: TouchEvent) => {
      if (dragState && e.touches.length >= 1) moveDrag(e.touches[0].clientX, e.touches[0].clientY, e);
    };
    const onTouchEnd = () => endDrag();

    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 0) beginDrag(e.clientX, e.clientY, e);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (dragState) moveDrag(e.clientX, e.clientY, e);
    };
    const onMouseUp = () => endDrag();

    bar.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    win.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    win.addEventListener("touchend", onTouchEnd, true);
    win.addEventListener("touchcancel", onTouchEnd, true);
    bar.addEventListener("mousedown", onMouseDown, { capture: true });
    win.addEventListener("mousemove", onMouseMove, true);
    win.addEventListener("mouseup", onMouseUp, true);

    this.dragCleanups.set(panel, () => {
      if (dragState?.rafId) {
        win.cancelAnimationFrame(dragState.rafId);
      }
      dragState = undefined;
      kbRoot.removeAttribute("data-kb-dragging");
      bar.removeEventListener("touchstart", onTouchStart, true);
      win.removeEventListener("touchmove", onTouchMove, true);
      win.removeEventListener("touchend", onTouchEnd, true);
      win.removeEventListener("touchcancel", onTouchEnd, true);
      bar.removeEventListener("mousedown", onMouseDown, true);
      win.removeEventListener("mousemove", onMouseMove, true);
      win.removeEventListener("mouseup", onMouseUp, true);
    });
  }

  private schedulePersist(patch: Partial<AppearanceConfig>): void {
    this.livePatchHoldUntil = nowMs() + 1800;
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      if (!this.disposed) {
        void setAppearanceConfig(patch).catch(() => undefined);
      }
    }, 220);
  }

  /**
   * Anchors vertical position to the 5-row key body (`keysBodyHeight = actualHeight - imeExtraH`)
   * so `.Row_IME` always grows UPWARD and `Backspace` / `.Row_0` shift by 0px when candidates mount/unmount!
   */
  private applyPanelFloatingGeometry(win: Window, kbRoot: HTMLElement, panel: HTMLElement, floatingActive: boolean): void {
    if (kbRoot.getAttribute("data-kb-dragging") === "1") {
      return;
    }
    if (!floatingActive) {
      panel.style.removeProperty("width");
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("transform");
      kbRoot.style.setProperty("--kb-pad-span-pct", "55%");
      return;
    }
    const vw = win.innerWidth || 854;
    const vh = win.innerHeight || 534;
    const prelim = computeFloatingPlacement({
      viewportWidth: vw,
      viewportHeight: vh,
      panelHeight: panel.offsetHeight || 214,
      widthPct: this.cfg.widthPct,
      scale: this.cfg.scale,
      anchor: this.cfg.anchor,
      customX: this.cfg.customX,
      customY: this.cfg.customY,
    });
    panel.style.setProperty("width", `${prelim.targetWidth}px`, "important");
    const spanRatio = computeTrackpadSpanRatio(prelim.targetWidth, vw);
    kbRoot.style.setProperty("--kb-pad-span-pct", `${Number((spanRatio * 100).toFixed(2))}%`);
    const actualHeight = panel.offsetHeight || 214;
    const imeExtraH = this.measureImeExtraHeight(panel);
    const keysBodyHeight = Math.max(120, actualHeight - imeExtraH);

    const placedBody = computeFloatingPlacement({
      viewportWidth: vw,
      viewportHeight: vh,
      panelHeight: keysBodyHeight,
      widthPct: this.cfg.widthPct,
      scale: this.cfg.scale,
      anchor: this.cfg.anchor,
      customX: this.cfg.customX,
      customY: this.cfg.customY,
    });

    const stableTop = Math.max(4, Math.min(Math.max(4, vh - actualHeight - 4), placedBody.top - imeExtraH));
    panel.style.setProperty("left", `${placedBody.left}px`, "important");
    panel.style.setProperty("top", `${stableTop}px`, "important");
    panel.style.removeProperty("transform");
  }

  private cleanupKeyboardDom(inst: Record<string, any> | undefined, doc: Document, kbRoot: HTMLElement): void {
    kbRoot.removeAttribute("data-kb-styled");
    kbRoot.removeAttribute("data-kb-floating");
    kbRoot.removeAttribute("data-kb-compact");
    kbRoot.removeAttribute("data-kb-no-focus");
    kbRoot.removeAttribute("data-kb-custom-colors");
    kbRoot.removeAttribute("data-kb-dragging");
    for (const prop of KB_ROOT_VAR_NAMES) {
      kbRoot.style.removeProperty(prop);
    }
    const panel = kbRoot.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') || this.findPanel(kbRoot);
    if (panel) {
      this.reconcilePassiveTouchFocus(inst, doc, kbRoot, panel, false);
      this.dragCleanups.get(panel)?.();
      this.dragCleanups.delete(panel);
      this.focusGuardCleanups.get(panel)?.();
      this.focusGuardCleanups.delete(panel);
      this.panelObservers.get(panel)?.disconnect();
      this.panelObservers.delete(panel);
      this.panelResizers.get(panel)?.disconnect();
      this.panelResizers.delete(panel);
      const kbNode = this.findKeyboardStateNode(kbRoot);
      if (kbNode) {
        const rec = this.patchedKbNodes.get(kbNode);
        if (rec) {
          rec.unsubSoftTrigger?.();
          rec.softTriggerArb?.detach();
          rec.analogInterceptor?.uninstall();
          if (rec.origHover) kbNode.OnTrackpadHover = rec.origHover;
          if (rec.origAnalog) kbNode.OnTrackpadAnalogInternal = rec.origAnalog;
          unregisterTrackpadSub(rec.unsubTpTouchReset);
          this.patchedKbNodes.delete(kbNode);
        }
      }
      unstampKeyboardStructure(panel);
      panel.removeAttribute("data-kb-osk-panel");
      panel.style.removeProperty("width");
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("transform");
      panel.style.removeProperty("--key-pointer-background-color");
    }
    for (const node of Array.from(kbRoot.querySelectorAll("[data-kb-injected]"))) {
      node.remove();
    }
  }

  reconcileAll(): void {
    if (this.disposed) return;
    try {
      this.reconcileAllInternal();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!this.safetyFuse.isTripped()) {
        this.safetyFuse.trip(`reconcileAll: ${msg}`);
      } else {
        this.emergencyRestoreStock();
      }
    }
  }

  private emergencyRestoreStock(): void {
    try {
      setSoftTriggerLease("real-osk", false);
      for (const { instance, doc } of this.discoverSteamWindows()) {
        const vkm = asRec(instance?.VirtualKeyboardManager);
        if (vkm) {
          const rec = this.patchedVkms.get(vkm);
          if (rec) this.restoreVkm(vkm, rec);
        }
        this.ensureDocStyle(doc, false);
        for (const kbRoot of Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'))) {
          this.cleanupKeyboardDom(instance, doc, kbRoot);
        }
      }
    } catch {
      /* never throw during emergency restore */
    }
  }

  private reconcileAllInternal(): void {
    if (this.disposed) return;
    const windows = this.discoverSteamWindows();
    const theme = resolveOskTheme(this.cfg);
    const pureStock = isPureNativeStockConfig(this.cfg);
    let anyRealOskShowing = false;

    for (const { instance, doc } of windows) {
      this.observeDoc(doc);
      this.reconcileMenuStoreHook(instance, doc);
      this.reconcileVkmHook(instance);
      const winVkm = asRec(instance?.VirtualKeyboardManager);
      if (isSteamVkmShowing(winVkm)) {
        anyRealOskShowing = true;
      }

      const isStandalone = Boolean(instance?.IsStandaloneKeyboardWindow?.());
      const isDesktopOverlay = Boolean(instance?.IsDesktopOverlayWindow?.());
      const styleActive = Boolean(this.cfg.enabled && !pureStock);
      const floatingHere = Boolean(styleActive && this.cfg.floating && !isStandalone && !isDesktopOverlay);
      const compactHere = Boolean(floatingHere && this.cfg.compactLayout);
      const passiveFocusHere = Boolean(floatingHere && this.cfg.passiveTouchFocus);

      this.ensureDocStyle(doc, styleActive);
      const wpCssUrl = styleActive ? this.resolveWindowWallpaperUrl(doc, this.cfg.wallpaperId) : this.resolveWindowWallpaperUrl(doc, "");
      const hasWallpaper = wpCssUrl !== "none";

      let activePanel: HTMLElement | undefined;
      const roots = Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'));
      const wantInputHooksOnly = Boolean(
        !styleActive &&
          this.cfg.enabled &&
          ((this.cfg.trackpadDirectEnabled ?? true) || (this.cfg.trackpadTriggerSoftPullPct ?? 35) < 92),
      );
      for (const kbRoot of roots) {
        const panelForCheck = this.findPanel(kbRoot);
        if (!anyRealOskShowing && panelForCheck && this.isPanelActuallyVisible(doc, panelForCheck)) {
          const r = panelForCheck.getBoundingClientRect();
          if (r.width > 40 && r.height > 40) anyRealOskShowing = true;
        }
        if (!styleActive) {
          if (wantInputHooksOnly && panelForCheck) {
            this.reconcileKeyboardStructureAndHooks(kbRoot, panelForCheck);
          } else {
            this.cleanupKeyboardDom(instance, doc, kbRoot);
          }
          continue;
        }
        const panel = this.findPanel(kbRoot);
        if (!panel) continue;
        activePanel = panel;

        kbRoot.setAttribute("data-kb-styled", "1");
        if (floatingHere) kbRoot.setAttribute("data-kb-floating", "1");
        else kbRoot.removeAttribute("data-kb-floating");
        if (compactHere) kbRoot.setAttribute("data-kb-compact", "1");
        else kbRoot.removeAttribute("data-kb-compact");
        kbRoot.setAttribute("data-kb-custom-colors", theme.respectNativeColors ? "0" : "1");
        panel.setAttribute("data-kb-osk-panel", "1");

        const scrimAlpha = hasWallpaper ? this.cfg.wallpaperScrim : this.cfg.bgOpacity;
        const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;

        const effWidthPct = floatingHere ? this.cfg.widthPct : 100;
        const effKeyH = floatingHere ? this.cfg.keyHeightPx : 44;

        // Proportional keycap & IME typography scaled smoothly by widthPct & keyHeightPx
        const mainKeyFontPx = Number(
          Math.max(11.6, Math.min(16.2, 8.8 + effWidthPct * 0.052 + (effKeyH - 40) * 0.13)).toFixed(2),
        );
        const numKeyFontPx = Number(Math.max(11.0, mainKeyFontPx - 0.8).toFixed(2));
        const subKeyFontPx = Number(Math.max(7.6, Math.min(10.2, mainKeyFontPx * 0.65)).toFixed(2));
        const modKeyFontPx = Number(Math.max(9.8, Math.min(13.0, mainKeyFontPx * 0.84)).toFixed(2));
        const keyIconPx = Number(Math.max(13.0, Math.min(19.0, mainKeyFontPx * 1.15)).toFixed(1));

        const imeFontPx = Number(Math.max(11.2, Math.min(15.0, 8.6 + effWidthPct * 0.062)).toFixed(2));
        const imePreeditPx = Number(Math.max(9.6, Math.min(12.6, imeFontPx - 1.6)).toFixed(2));
        const imeRowHeightPx = Math.max(25, Math.min(33, Math.round(effKeyH * 0.66)));
        const imeBottomGap = floatingHere ? "5px" : "3px";
        const imeRightGuard = "28px";
        const panelPadCss = floatingHere ? "5px" : "2px";

        const imeBaseRgb: [number, number, number] = theme.respectNativeColors ? [14, 20, 27] : theme.keyRgb;
        const imePillAlpha = Number(
          Math.max(0.05, Math.min(0.96, this.cfg.keyOpacity * (0.24 + 0.74 * scrimAlpha))).toFixed(3),
        );

        // Flat borderless fidelity when using native-compat with 0px radius, tactile border when rounded/glass
        const flatStockKeys =
          theme.respectNativeColors &&
          this.cfg.keyRadiusPx === 0 &&
          !hasWallpaper &&
          this.cfg.keyOpacity >= 0.98;
        const keyBorderAlpha = Number(
          Math.max(0.11, Math.min(0.32, 0.1 + this.cfg.keyOpacity * 0.14)).toFixed(3),
        );
        const keyBorderCss = flatStockKeys ? "transparent" : `rgba(255, 255, 255, ${keyBorderAlpha})`;
        const keyShadowCss = flatStockKeys
          ? "none"
          : "inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 3px rgba(0, 0, 0, 0.34)";

        kbRoot.style.setProperty("--kb-key-height", `${this.cfg.keyHeightPx}px`);
        kbRoot.style.setProperty("--kb-key-gap", `${this.cfg.keyGapPx}px`);
        kbRoot.style.setProperty("--kb-backdrop-blur", `${this.cfg.backdropBlurPx}px`);
        kbRoot.style.setProperty("--kb-key-radius", `${this.cfg.keyRadiusPx}px`);
        kbRoot.style.setProperty("--kb-key-pad", `${Number((this.cfg.keyGapPx * 0.5).toFixed(2))}px`);
        kbRoot.style.setProperty("--kb-key-border", keyBorderCss);
        kbRoot.style.setProperty("--kb-key-shadow", keyShadowCss);
        kbRoot.style.setProperty("--kb-key-font-size", `${mainKeyFontPx}px`);
        kbRoot.style.setProperty("--kb-key-num-font-size", `${numKeyFontPx}px`);
        kbRoot.style.setProperty("--kb-key-sub-font-size", `${subKeyFontPx}px`);
        kbRoot.style.setProperty("--kb-key-mod-font-size", `${modKeyFontPx}px`);
        kbRoot.style.setProperty("--kb-key-icon-size", `${keyIconPx}px`);
        kbRoot.style.setProperty("--kb-ime-font-size", `${imeFontPx}px`);
        kbRoot.style.setProperty("--kb-ime-preedit-size", `${imePreeditPx}px`);
        kbRoot.style.setProperty("--kb-ime-row-height", `${imeRowHeightPx}px`);
        kbRoot.style.setProperty("--kb-ime-preedit-band", "15px");
        kbRoot.style.setProperty("--kb-ime-bottom-gap", imeBottomGap);
        kbRoot.style.setProperty("--kb-ime-right-guard", imeRightGuard);
        kbRoot.style.setProperty("--kb-panel-pad", panelPadCss);
        kbRoot.style.setProperty("--kb-ime-pill-bg", rgbaString(imeBaseRgb, imePillAlpha));
        kbRoot.style.setProperty("--kb-ime-primary-border", rgbaString(theme.accentRgb, Math.max(0.28, imePillAlpha * 0.75)));
        kbRoot.style.setProperty("--kb-wallpaper-url", wpCssUrl);
        kbRoot.style.setProperty("--kb-wallpaper-fit", this.cfg.wallpaperFit);
        kbRoot.style.setProperty("--kb-wallpaper-posy", `${this.cfg.wallpaperPosY}%`);
        kbRoot.style.setProperty("--kb-wallpaper-blur", hasWallpaper ? `${this.cfg.wallpaperBlurPx}px` : "0px");
        kbRoot.style.setProperty("--kb-wallpaper-overscan", hasWallpaper && this.cfg.wallpaperBlurPx > 0 ? "1.06" : "1");
        kbRoot.style.setProperty("--kb-scrim-fill", rgbaString(scrimRgb, scrimAlpha));
        kbRoot.style.setProperty("--kb-key-bg", rgbaString(theme.keyRgb, this.cfg.keyOpacity));
        kbRoot.style.setProperty("--kb-meta-key-bg", rgbaString(theme.metaKeyRgb, Math.min(1, this.cfg.keyOpacity + 0.04)));
        kbRoot.style.setProperty("--kb-key-fg", theme.keyTextHex);
        kbRoot.style.setProperty("--kb-native-key-opacity", String(this.cfg.keyOpacity));
        kbRoot.style.setProperty("--kb-accent-color", theme.accentHex);
        kbRoot.style.setProperty("--kb-trail-touch", theme.trailTouchHex);
        kbRoot.style.setProperty("--kb-trail-left", theme.trailLeftHex);
        kbRoot.style.setProperty("--kb-trail-right", theme.trailRightHex);
        kbRoot.style.setProperty("--kb-voice-wave-color", theme.waveformHex);
        const initSpanRatio = floatingHere ? computeTrackpadSpanRatio(effWidthPct, 100) : 0.55;
        kbRoot.style.setProperty("--kb-pad-span-pct", `${Number((initSpanRatio * 100).toFixed(2))}%`);
        panel.style.setProperty("--key-pointer-background-color", rgbaString(theme.accentRgb, this.cfg.pointerOpacity));

        this.ensureImeChrome(doc, panel);
        this.reconcileKeyboardStructureAndHooks(kbRoot, panel);
        this.ensureUnderlayStack(doc, panel);
        this.ensureDragBar(instance, doc, kbRoot, panel, floatingHere && this.cfg.dragBarEnabled);
        this.reconcilePassiveTouchFocus(instance, doc, kbRoot, panel, passiveFocusHere);

        const win = doc.defaultView;
        if (win) {
          this.applyPanelFloatingGeometry(win, kbRoot, panel, floatingHere);
          if (!this.panelResizers.has(panel) && typeof win.ResizeObserver === "function") {
            const ro = new win.ResizeObserver(() => {
              if (this.disposed || !panel.isConnected || kbRoot.getAttribute("data-kb-dragging") === "1") return;
              const liveFloating = kbRoot.getAttribute("data-kb-floating") === "1";
              this.applyPanelFloatingGeometry(win, kbRoot, panel, liveFloating);
              const liveKb = this.findKeyboardStateNode(kbRoot);
              if (liveKb) {
                this.patchedKbNodes.get(liveKb)?.invalidateAndReprojectPads?.();
              }
              triggerKeyboardGeometryScan();
            });
            ro.observe(panel);
            this.panelResizers.set(panel, ro);
          }
        }
      }
      this.reconcileAdaptiveQamLift(instance, doc, activePanel, floatingHere);
    }
    const pullPct = this.cfg.trackpadTriggerSoftPullPct ?? 35;
    setSoftTriggerLease(
      "real-osk",
      Boolean(this.cfg.enabled && !this.safetyFuse.isTripped() && anyRealOskShowing && pullPct < 92),
      pullPct,
    );
    for (const [p, cleanup] of Array.from(this.focusGuardCleanups.entries())) {
      if (!p.isConnected) {
        cleanup();
        this.focusGuardCleanups.delete(p);
      }
    }
    for (const [p, cleanup] of Array.from(this.dragCleanups.entries())) {
      if (!p.isConnected) {
        cleanup();
        this.dragCleanups.delete(p);
      }
    }
    for (const [p, cleanup] of Array.from(this.imeCleanups.entries())) {
      if (!p.isConnected) {
        cleanup();
        this.imeCleanups.delete(p);
      }
    }
    for (const [p, obs] of Array.from(this.panelObservers.entries())) {
      if (!p.isConnected) {
        obs.disconnect();
        this.panelObservers.delete(p);
      }
    }
    for (const [p, ro] of Array.from(this.panelResizers.entries())) {
      if (!p.isConnected) {
        ro.disconnect();
        this.panelResizers.delete(p);
      }
    }
    triggerKeyboardGeometryScan();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    teardownSoftTriggerBridge();
    if (this.scanTimer !== undefined) clearInterval(this.scanTimer);
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer);

    for (const fn of this.menuStoreCleanups.values()) fn();
    this.menuStoreCleanups.clear();

    for (const obs of this.observedDocs.values()) obs.disconnect();
    this.observedDocs.clear();

    for (const obs of this.panelObservers.values()) obs.disconnect();
    this.panelObservers.clear();

    for (const ro of this.panelResizers.values()) ro.disconnect();
    this.panelResizers.clear();

    for (const host of Array.from(this.taggedQamHosts)) {
      host.removeAttribute("data-kb-qam-host");
      host.removeAttribute("data-kb-qam-embedded");
      host.removeAttribute("data-kb-qam-ingame");
      host.firstElementChild?.removeAttribute("data-kb-qam-embedded-inner");
    }
    this.taggedQamHosts.clear();

    for (const fn of this.dragCleanups.values()) fn();
    this.dragCleanups.clear();

    for (const fn of this.imeCleanups.values()) fn();
    this.imeCleanups.clear();

    for (const fn of this.focusGuardCleanups.values()) fn();
    this.focusGuardCleanups.clear();

    for (const slot of this.windowObjectUrls.values()) {
      try {
        slot.win.URL.revokeObjectURL(slot.objectUrl);
      } catch {
        /* ignore */
      }
    }
    this.windowObjectUrls.clear();
    this.wallpaperBytesCache.clear();

    for (const { instance, doc } of this.discoverSteamWindows()) {
      this.reconcileAdaptiveQamLift(instance, doc, undefined, false);
      const vkm = asRec(instance?.VirtualKeyboardManager);
      if (vkm) {
        const rec = this.patchedVkms.get(vkm);
        if (rec) this.restoreVkm(vkm, rec);
      }
      this.ensureDocStyle(doc, false);
      for (const kbRoot of Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'))) {
        this.cleanupKeyboardDom(instance, doc, kbRoot);
      }
    }
  }
}
