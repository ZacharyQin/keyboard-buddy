import { getKeyboardWallpaperData, getState, setAppearanceConfig } from "../backend";
import { triggerKeyboardGeometryScan } from "../swipe/native-osk";
import type { AppearanceConfig, OskAnchorPreset, PluginState } from "../types";
import {
  computeFloatingPlacement,
  DEFAULT_APPEARANCE_CONFIG,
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

interface PatchedVkmRecord {
  origShow: (...args: any[]) => any;
  origRotate?: (...args: any[]) => any;
  origLocations: string[];
  unsubShowing?: () => void;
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

let activeAppearanceController: OskAppearanceController | undefined;

export function registerAppearanceController(ctrl: OskAppearanceController | undefined): void {
  activeAppearanceController = ctrl;
}

export function notifyAppearanceStateChanged(state?: PluginState): void {
  activeAppearanceController?.setState(state);
}

/**
 * Native JS + CSS Hybrid OSK Appearance & Floating Controller:
 * 1. Switches Steam's `VirtualKeyboardManager` into native `bIsModal` mode when floating is enabled,
 *    eliminating the 239px docked flex container and `<O2 darkblur>` wall while unlocking all 6 anchors.
 * 2. Enforces Underlay stacking (`SetWindowStackingOrder(2)`) on Steam Store & Workshop (`m_StoreBrowser`)
 *    with `app-region: pass-through` and `z-index: 7500` so C++ BrowserViews never occlude the floating OSK.
 * 3. Mounts a zero-invasion `isolation: isolate` + `z-index: -1` 4-layer underlay stack (Wallpaper -> Scrim ->
 *    Reserved Voice Dictation Inter-Key Waveform Canvas -> Keycaps) plus an optional touch/mouse drag handle.
 */
export class OskAppearanceController {
  private cfg: AppearanceConfig = { ...DEFAULT_APPEARANCE_CONFIG };
  private disposed = false;
  private scanTimer: ReturnType<typeof setInterval> | undefined;
  private patchedVkms = new WeakMap<object, PatchedVkmRecord>();
  private observedDocs = new Map<Document, MutationObserver>();
  private panelResizers = new Map<HTMLElement, ResizeObserver>();
  private dragCleanups = new Map<HTMLElement, () => void>();
  private wallpaperBytesCache = new Map<string, { mime: string; bytes: Uint8Array }>();
  private wallpaperInflight = new Map<string, Promise<void>>();
  private windowObjectUrls = new Map<Document, WindowWallpaperSlot>();
  private liveCustomPos: { x: number; y: number } | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private tickCount = 0;
  private syncInFlight = false;

  constructor() {
    if (typeof window !== "undefined") {
      this.scanTimer = window.setInterval(() => {
        this.tickCount++;
        if (this.tickCount % 2 === 0 && !this.syncInFlight && this.saveTimer === undefined && !this.liveCustomPos) {
          this.syncInFlight = true;
          void getState()
            .then(st => {
              if (!this.disposed) this.setState(st);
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

  setState(state?: PluginState): void {
    if (this.disposed) return;
    const next = state?.appearance;
    if (!next) return;
    const prevWp = this.cfg.wallpaperId;
    this.cfg = {
      enabled: next.enabled,
      floating: next.floating,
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
        // Cap in-memory raw byte cache to 3 entries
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
    const obs = new MutationObserver(mutations => {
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
      const isShowing =
        Boolean(vkm?.m_bIsVirtualKeyboardShowing?.Value) ||
        Boolean(vkm?.IsShowingVirtualKeyboard?.());
      if (!isShowing) return;
      const storeBrowser = inst.m_StoreBrowser?.GetBrowser?.();
      if (storeBrowser && typeof storeBrowser.SetWindowStackingOrder === "function") {
        // 2 = Gamescope Underlay below SP window so floating keyboard at z-index 7500 stays 100% visible
        storeBrowser.SetWindowStackingOrder(2);
      }
    } catch {
      /* resilient across SteamUI builds */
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
    let record = this.patchedVkms.get(vkm);

    if (wantFloating) {
      if (!record) {
        const origShow = vkm.ShowVirtualKeyboard;
        const origRotate = typeof vkm.RotateKeyboardLocation === "function" ? vkm.RotateKeyboardLocation : undefined;
        const origLocations = Array.isArray(vkm.k_rgKeyboardLocations)
          ? [...vkm.k_rgKeyboardLocations]
          : ["center-bottom", "center-top"];

        vkm.ShowVirtualKeyboard = (ref: unknown, props: unknown, bIsModal?: boolean) => {
          const forceModal = Boolean(!this.disposed && this.cfg.enabled && this.cfg.floating) ? true : Boolean(bIsModal);
          const ret = origShow.call(vkm, ref, props, forceModal);
          this.enforceStoreUnderlayIfShowing(inst, forceModal);
          queueMicrotask(() => this.reconcileAll());
          return ret;
        };

        if (origRotate) {
          vkm.RotateKeyboardLocation = (bStandalone: boolean, browserWin: unknown, idx = -1) => {
            const ret = origRotate.call(vkm, bStandalone, browserWin, idx);
            if (!this.disposed && this.cfg.enabled && this.cfg.floating) {
              const loc = String(vkm.KeyboardLocation || "");
              if ((ALL_SIX_LOCATIONS as string[]).includes(loc)) {
                this.cfg.anchor = loc as OskAnchorPreset;
                this.liveCustomPos = undefined;
                this.reconcileAll();
                this.schedulePersist({ anchor: loc as OskAnchorPreset });
              }
            }
            return ret;
          };
        }

        let unsubShowing: (() => void) | undefined;
        const subObj = vkm.m_bIsVirtualKeyboardShowing;
        if (subObj && typeof subObj.Subscribe === "function") {
          const sub = subObj.Subscribe((showing: boolean) => {
            if (showing && !this.disposed && this.cfg.enabled && this.cfg.floating) {
              if (vkm.m_bIsVirtualKeyboardModal?.Value === false) {
                vkm.m_bIsVirtualKeyboardModal?.Set?.(true);
              }
              this.enforceStoreUnderlayIfShowing(inst, true);
              queueMicrotask(() => this.reconcileAll());
            }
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

      vkm.k_rgKeyboardLocations = [...ALL_SIX_LOCATIONS];
      const anchorIdx = (ALL_SIX_LOCATIONS as string[]).indexOf(this.cfg.anchor);
      if (anchorIdx >= 0 && typeof vkm.m_iKeyboardLocation === "number") {
        vkm.m_iKeyboardLocation = anchorIdx;
      }
      if (vkm.m_bIsVirtualKeyboardModal?.Value === false) {
        vkm.m_bIsVirtualKeyboardModal?.Set?.(true);
      }
      this.enforceStoreUnderlayIfShowing(inst, true);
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
[id="virtual keyboard"][data-kb-floating="1"] {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  z-index: 7500 !important;
  pointer-events: none !important;
  background: transparent !important;
  app-region: pass-through;
  -webkit-app-region: no-drag;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] {
  isolation: isolate;
  background: transparent !important;
  background-color: transparent !important;
  backdrop-filter: blur(var(--kb-backdrop-blur, 0px));
  -webkit-backdrop-filter: blur(var(--kb-backdrop-blur, 0px));
}
[id="virtual keyboard"][data-kb-floating="1"] [data-kb-osk-panel="1"] {
  position: fixed !important;
  right: auto !important;
  bottom: auto !important;
  margin: 0 !important;
  pointer-events: auto !important;
  app-region: none;
  border-radius: 16px !important;
  box-shadow: 0 16px 42px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.10) !important;
  transform-origin: 0 0 !important;
  overflow: visible !important;
}
[id="virtual keyboard"][data-kb-styled="1"] .kb-osk-underlay-stack {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
}
[id="virtual keyboard"][data-kb-styled="1"] .kb-osk-layer-wallpaper {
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
[id="virtual keyboard"][data-kb-styled="1"] .kb-osk-layer-scrim {
  position: absolute;
  inset: 0;
  background: var(--kb-scrim-fill, rgba(24, 29, 38, 0.92));
}
[id="virtual keyboard"][data-kb-styled="1"] .kb-osk-layer-voice {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  transition: opacity 160ms ease;
}
[id="virtual keyboard"][data-kb-styled="1"][data-kb-voice-active="1"] .kb-osk-layer-voice {
  opacity: 1;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] > .Panel {
  background: transparent !important;
  background-color: transparent !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key] {
  padding: var(--kb-key-pad, 1.5px) !important;
  box-sizing: border-box !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key][class*="Touched"],
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key]:active {
  z-index: 999 !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key] > div {
  border-radius: var(--kb-key-radius, 8px) !important;
  transition: border-radius 120ms ease, background-color 90ms ease;
}
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key] > div {
  background-color: var(--kb-key-bg) !important;
  color: var(--kb-key-fg) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 1px 2px rgba(0, 0, 0, 0.26);
}
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key="Shift"] > div,
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key="Backspace"] > div,
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key="Enter"] > div,
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key="Tab"] > div,
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key="CapsLock"] > div,
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key^="VK"] > div,
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key^="SwitchKeys"] > div {
  background-color: var(--kb-meta-key-bg) !important;
}
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="0"] [role="button"][data-key] > div {
  opacity: var(--kb-native-key-opacity, 1);
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar {
  position: absolute;
  top: -18px;
  left: 50%;
  transform: translateX(-50%);
  width: 108px;
  height: 16px;
  border-radius: 999px;
  background: rgba(20, 25, 34, 0.86);
  border: 1px solid rgba(255, 255, 255, 0.18);
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
  user-select: none;
  pointer-events: auto;
  z-index: 20;
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar::after {
  content: "";
  width: 38px;
  height: 4px;
  border-radius: 999px;
  background: var(--kb-accent-color, #62d9f5);
  opacity: 0.85;
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar:active {
  cursor: grabbing;
}
`;
  }

  private ensureDocStyle(doc: Document, active: boolean): void {
    const existing = doc.querySelector<HTMLStyleElement>('style[data-kb-osk-appearance="1"]');
    if (!active) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const style = doc.createElement("style");
    style.setAttribute("data-kb-osk-appearance", "1");
    style.textContent = this.buildStyleSheetText();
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

      // Layer 3: Pre-reserved zero-reflow Inter-Key Gap Waveform Canvas slot for Voice Dictation Mode
      const voiceCanvas = doc.createElement("canvas");
      voiceCanvas.className = "kb-osk-layer-voice";
      voiceCanvas.setAttribute("data-kb-voice-slot", "1");

      stack.append(wpLayer, scrimLayer, voiceCanvas);
      panel.appendChild(stack);
    }
  }

  private ensureDragBar(doc: Document, panel: HTMLElement, wantDragBar: boolean): void {
    const existing = panel.querySelector<HTMLElement>(':scope > .kb-osk-dragbar[data-kb-injected="dragbar"]');
    if (!wantDragBar) {
      this.dragCleanups.get(panel)?.();
      this.dragCleanups.delete(panel);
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
        }
      | undefined;

    const beginDrag = (clientX: number, clientY: number, ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
      const curLeft = parseFloat(panel.style.left || "0") || panel.getBoundingClientRect().left;
      const curTop = parseFloat(panel.style.top || "0") || panel.getBoundingClientRect().top;
      dragState = { startClientX: clientX, startClientY: clientY, startLeft: curLeft, startTop: curTop };
    };

    const moveDrag = (clientX: number, clientY: number, ev: Event) => {
      if (!dragState) return;
      ev.preventDefault();
      ev.stopPropagation();
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      const pw = panel.offsetWidth || 854;
      const ph = panel.offsetHeight || 239;
      const s = this.cfg.scale || 0.85;
      const sw = pw * s;
      const sh = ph * s;
      const minX = Math.min(8, Math.max(0, (vw - sw) * 0.5));
      const maxX = Math.max(minX, vw - sw - 8);
      const minY = Math.min(8, Math.max(0, (vh - sh) * 0.5));
      const maxY = Math.max(minY, vh - sh - 8);

      const nextLeft = Math.round(Math.max(minX, Math.min(maxX, dragState.startLeft + (clientX - dragState.startClientX))));
      const nextTop = Math.round(Math.max(minY, Math.min(maxY, dragState.startTop + (clientY - dragState.startClientY))));
      panel.style.setProperty("left", `${nextLeft}px`, "important");
      panel.style.setProperty("top", `${nextTop}px`, "important");

      const normX = Number((Math.max(0, Math.min(1, (nextLeft - minX) / Math.max(1, maxX - minX)))).toFixed(4));
      const normY = Number((Math.max(0, Math.min(1, (nextTop - minY) / Math.max(1, maxY - minY)))).toFixed(4));
      this.cfg.anchor = "custom";
      this.cfg.customX = normX;
      this.cfg.customY = normY;
      this.liveCustomPos = { x: normX, y: normY };
      triggerKeyboardGeometryScan();
    };

    const endDrag = () => {
      if (!dragState) return;
      dragState = undefined;
      const saved = this.liveCustomPos;
      this.liveCustomPos = undefined;
      triggerKeyboardGeometryScan();
      if (saved) {
        this.schedulePersist({ anchor: "custom", customX: saved.x, customY: saved.y });
      }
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
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      if (!this.disposed) {
        void setAppearanceConfig(patch).catch(() => undefined);
      }
    }, 240);
  }

  private applyPanelFloatingGeometry(win: Window, panel: HTMLElement, floatingActive: boolean): void {
    if (!floatingActive) {
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("transform");
      return;
    }
    const pw = panel.offsetWidth || 854;
    const ph = panel.offsetHeight || 239;
    const placed = computeFloatingPlacement({
      viewportWidth: win.innerWidth || 854,
      viewportHeight: win.innerHeight || 534,
      panelWidth: pw,
      panelHeight: ph,
      scale: this.cfg.scale,
      anchor: this.cfg.anchor,
      customX: this.cfg.customX,
      customY: this.cfg.customY,
    });
    panel.style.setProperty("left", `${placed.left}px`, "important");
    panel.style.setProperty("top", `${placed.top}px`, "important");
    panel.style.setProperty("transform", `scale(${placed.scale})`, "important");
  }

  private cleanupKeyboardDom(kbRoot: HTMLElement): void {
    kbRoot.removeAttribute("data-kb-styled");
    kbRoot.removeAttribute("data-kb-floating");
    kbRoot.removeAttribute("data-kb-custom-colors");
    const panel = kbRoot.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') || this.findPanel(kbRoot);
    if (panel) {
      this.dragCleanups.get(panel)?.();
      this.dragCleanups.delete(panel);
      this.panelResizers.get(panel)?.disconnect();
      this.panelResizers.delete(panel);
      panel.removeAttribute("data-kb-osk-panel");
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("transform");
    }
    for (const node of Array.from(kbRoot.querySelectorAll("[data-kb-injected]"))) {
      node.remove();
    }
  }

  reconcileAll(): void {
    if (this.disposed) return;
    const windows = this.discoverSteamWindows();
    const theme = resolveOskTheme(this.cfg);

    for (const { instance, doc } of windows) {
      this.observeDoc(doc);
      this.reconcileVkmHook(instance);

      const isStandalone = Boolean(instance?.IsStandaloneKeyboardWindow?.());
      const isDesktopOverlay = Boolean(instance?.IsDesktopOverlayWindow?.());
      const floatingHere = Boolean(this.cfg.enabled && this.cfg.floating && !isStandalone && !isDesktopOverlay);

      this.ensureDocStyle(doc, this.cfg.enabled);
      const wpCssUrl = this.resolveWindowWallpaperUrl(doc, this.cfg.wallpaperId);
      const hasWallpaper = wpCssUrl !== "none";

      const roots = Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'));
      for (const kbRoot of roots) {
        if (!this.cfg.enabled) {
          this.cleanupKeyboardDom(kbRoot);
          continue;
        }
        const panel = this.findPanel(kbRoot);
        if (!panel) continue;

        kbRoot.setAttribute("data-kb-styled", "1");
        if (floatingHere) kbRoot.setAttribute("data-kb-floating", "1");
        else kbRoot.removeAttribute("data-kb-floating");
        kbRoot.setAttribute("data-kb-custom-colors", theme.respectNativeColors ? "0" : "1");
        panel.setAttribute("data-kb-osk-panel", "1");

        // CSS Custom Properties for 4-Layer Stack, Key Geometry & Swipe Trail Synchronization
        const scrimAlpha = hasWallpaper
          ? this.cfg.wallpaperScrim
          : this.cfg.bgOpacity;
        const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;

        kbRoot.style.setProperty("--kb-backdrop-blur", `${this.cfg.backdropBlurPx}px`);
        kbRoot.style.setProperty("--kb-key-radius", `${this.cfg.keyRadiusPx}px`);
        kbRoot.style.setProperty("--kb-key-pad", `${Number((this.cfg.keyGapPx * 0.5).toFixed(2))}px`);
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
        panel.style.setProperty("--key-pointer-background-color", rgbaString(theme.accentRgb, this.cfg.pointerOpacity));

        this.ensureUnderlayStack(doc, panel);
        this.ensureDragBar(doc, panel, floatingHere && this.cfg.dragBarEnabled);

        const win = doc.defaultView;
        if (win) {
          this.applyPanelFloatingGeometry(win, panel, floatingHere);
          if (!this.panelResizers.has(panel) && typeof win.ResizeObserver === "function") {
            const ro = new win.ResizeObserver(() => {
              if (this.disposed || !panel.isConnected) return;
              const liveFloating = kbRoot.getAttribute("data-kb-floating") === "1";
              this.applyPanelFloatingGeometry(win, panel, liveFloating);
              triggerKeyboardGeometryScan();
            });
            ro.observe(panel);
            this.panelResizers.set(panel, ro);
          }
        }
      }
    }
    triggerKeyboardGeometryScan();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.scanTimer !== undefined) clearInterval(this.scanTimer);
    if (this.saveTimer !== undefined) clearTimeout(this.saveTimer);

    for (const obs of this.observedDocs.values()) obs.disconnect();
    this.observedDocs.clear();

    for (const ro of this.panelResizers.values()) ro.disconnect();
    this.panelResizers.clear();

    for (const fn of this.dragCleanups.values()) fn();
    this.dragCleanups.clear();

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
      const vkm = asRec(instance?.VirtualKeyboardManager);
      if (vkm) {
        const rec = this.patchedVkms.get(vkm);
        if (rec) this.restoreVkm(vkm, rec);
      }
      this.ensureDocStyle(doc, false);
      for (const kbRoot of Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'))) {
        this.cleanupKeyboardDom(kbRoot);
      }
    }
  }
}
