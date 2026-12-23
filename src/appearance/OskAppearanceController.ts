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

interface PatchedNavTreeRecord {
  origActivate?: (...args: any[]) => any;
  origTakeFocus?: (...args: any[]) => any;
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

export class OskAppearanceController {
  private cfg: AppearanceConfig = { ...DEFAULT_APPEARANCE_CONFIG };
  private disposed = false;
  private scanTimer: ReturnType<typeof setInterval> | undefined;
  private patchedVkms = new WeakMap<object, PatchedVkmRecord>();
  private patchedNavTrees = new WeakMap<object, PatchedNavTreeRecord>();
  private observedDocs = new Map<Document, MutationObserver>();
  private panelResizers = new Map<HTMLElement, ResizeObserver>();
  private dragCleanups = new Map<HTMLElement, () => void>();
  private focusGuardCleanups = new Map<HTMLElement, () => void>();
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
      layoutPreset: next.layoutPreset ?? (next.floating ? "phone-compact" : "native-docked"),
      compactLayout: next.compactLayout ?? false,
      passiveTouchFocus: next.passiveTouchFocus ?? true,
      widthPct: next.widthPct ?? Math.round((next.scale ?? 0.85) * 100),
      keyHeightPx: next.keyHeightPx ?? 42,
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
        storeBrowser.SetWindowStackingOrder(2);
      }
    } catch {
      /* resilient across SteamUI builds */
    }
  }

  private resolveQamHostInfo(doc: Document): {
    host?: HTMLElement;
    qamBrowser?: Record<string, any>;
    qamWin?: Window;
  } {
    const host = doc.querySelector<HTMLElement>(".vAH3wKorak0-") || undefined;
    if (!host) return {};
    const fk = Object.getOwnPropertyNames(host).find(k => k.startsWith("__reactFiber$"));
    let cur = fk ? asRec((host as any)[fk]) : undefined;
    let qamBrowser: Record<string, any> | undefined;
    let qamWin: Window | undefined;
    let steps = 0;
    while (cur && steps < 14) {
      steps++;
      const props = asRec(cur.memoizedProps);
      if (!qamBrowser && props?.browser && typeof props.browser.SetBounds === "function") {
        qamBrowser = props.browser;
        const sibProps = asRec(cur.sibling?.memoizedProps);
        if (sibProps?.ownerWindow?.document) {
          qamWin = sibProps.ownerWindow as Window;
        }
      }
      if (!qamWin && props?.ownerWindow?.document) {
        qamWin = props.ownerWindow as Window;
      }
      if (qamBrowser && qamWin) break;
      cur = asRec(cur.return);
    }
    return { host, qamBrowser, qamWin };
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
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1) !important;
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

      const { host, qamBrowser, qamWin } = this.resolveQamHostInfo(doc);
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
      const vkm = asRec(inst?.VirtualKeyboardManager);
      const vkmShowing =
        Boolean(vkm?.m_bIsVirtualKeyboardShowing?.Value) ||
        Boolean(vkm?.IsShowingVirtualKeyboard?.());
      const kbRect = panel?.isConnected ? panel.getBoundingClientRect() : undefined;
      const kbVisible = Boolean(vkmShowing && kbRect && kbRect.width > 40 && kbRect.height > 40);

      if (qamBrowser) {
        if (qamOpen && host) {
          const hr = host.getBoundingClientRect();
          if (hr.width > 40 && hr.height > 40 && typeof qamBrowser.SetBounds === "function") {
            qamBrowser.SetBounds(Math.round(hr.left), Math.round(hr.top), Math.round(hr.width), Math.round(hr.height));
          }
        }
        if (typeof qamBrowser.SetWindowStackingOrder === "function") {
          qamBrowser.SetWindowStackingOrder(qamOpen && kbVisible ? 2 : 1);
        }
      }

      let liftPx = 0;
      if (qamOpen && kbVisible && kbRect) {
        const hr = host?.getBoundingClientRect();
        const isExpanded = Boolean(host?.classList?.contains("Zvt57afU2Ro-")) || Boolean(hr && hr.width > 500 && hr.left < 50);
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

  /**
   * Locate the live VirtualKeyboard class instance & its NavTree via React Fiber.
   * Used to prevent the floating touch keyboard from hijacking NavTree focus or locking Store/Workshop scrolling.
   */
  private findKeyboardStateNode(kbRoot: HTMLElement): Record<string, any> | undefined {
    const fName = Object.getOwnPropertyNames(kbRoot).find(k => k.startsWith("__reactFiber$"));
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

    if (!passiveActive) {
      kbRoot.removeAttribute("data-kb-no-focus");
      this.focusGuardCleanups.get(panel)?.();
      this.focusGuardCleanups.delete(panel);
      if (navTree) {
        const rec = this.patchedNavTrees.get(navTree);
        if (rec) {
          if (rec.origActivate) navTree.Activate = rec.origActivate;
          if (rec.origTakeFocus) navTree.TakeFocus = rec.origTakeFocus;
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

    // 1. Stop 1000ms KeyboardActionset watchdog so controller sticks/D-pad keep scrolling the page
    try {
      kbNode?.ClearControllerInputWatchdogTimer?.();
      const win = doc.defaultView as any;
      win?.SteamClient?.Input?.SetKeyboardActionset?.(false, false);
    } catch {
      /* ignore */
    }

    // 2. Relinquish "virtual keyboard" NavTree focus back to GamepadUI_Full_Root & StoreBrowser
    if (navTree) {
      if (!this.patchedNavTrees.has(navTree)) {
        const origActivate = typeof navTree.Activate === "function" ? navTree.Activate : undefined;
        const origTakeFocus = typeof navTree.TakeFocus === "function" ? navTree.TakeFocus : undefined;
        navTree.Activate = (...args: any[]) => {
          if (!this.disposed && this.cfg.enabled && this.cfg.floating && this.cfg.passiveTouchFocus) {
            return;
          }
          return origActivate?.apply(navTree, args);
        };
        navTree.TakeFocus = (...args: any[]) => {
          if (!this.disposed && this.cfg.enabled && this.cfg.floating && this.cfg.passiveTouchFocus) {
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
          const qamActive = trees.some(t => String(t?.m_ID || "").startsWith("QuickAccess") && t?.m_bIsEnabled && t === ctx?.m_LastActiveNavTree);
          if (!qamActive) {
            const mainRoot = trees.find(t => t?.m_ID === "GamepadUI_Full_Root" && t?.m_bIsEnabled);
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

    // 3. Clear any leftover `.gpfocus` / focused key class & prevent DOM mousedown focus transfer
    for (const el of Array.from(panel.querySelectorAll<HTMLElement>(".gpfocus, .gpfocuswithin"))) {
      el.classList.remove("gpfocus", "gpfocuswithin");
    }
    for (const btn of Array.from(panel.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
      if (btn.getAttribute("tabindex") !== "-1") btn.setAttribute("tabindex", "-1");
    }

    if (!this.focusGuardCleanups.has(panel)) {
      const onMouseDownPreventFocus = (ev: MouseEvent) => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest?.(".kb-osk-dragbar")) return;
        // Prevent browser DOM focus transfer to keycap button while keeping click/touch typing intact
        ev.preventDefault();
      };
      panel.addEventListener("mousedown", onMouseDownPreventFocus, true);
      this.focusGuardCleanups.set(panel, () => {
        panel.removeEventListener("mousedown", onMouseDownPreventFocus, true);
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
            if (this.disposed) return;
            if (showing && this.cfg.enabled && this.cfg.floating) {
              if (vkm.m_bIsVirtualKeyboardModal?.Value === false) {
                vkm.m_bIsVirtualKeyboardModal?.Set?.(true);
              }
              this.enforceStoreUnderlayIfShowing(inst, true);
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
/* Prevent SteamOS from unconditionally chopping QAM BrowserView height by 279-307px when floating OSK opens */
body[data-kb-floating-mode="1"] .vAH3wKorak0-.-eJ3d4HHysw- {
  height: auto !important;
}
body[data-kb-floating-mode="1"] .zubxFHIEp78-:not(.nCn4C6x8X-Y-).-eJ3d4HHysw- {
  height: calc(100% - 80px) !important;
}
body[data-kb-floating-mode="1"] .zubxFHIEp78-.nCn4C6x8X-Y-.-eJ3d4HHysw- {
  height: 100% !important;
}
body[data-kb-floating-mode="1"] .zubxFHIEp78- > * {
  transform: translateY(var(--kb-qam-lift, 0px));
  transition: transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
/* Crucial: -valve-app-region: pass-through lets touch-drag & scroll pass straight through SP into Store/Workshop BrowserView */
[id="virtual keyboard"][data-kb-floating="1"] {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  z-index: 7500 !important;
  pointer-events: none !important;
  background: transparent !important;
  -valve-app-region: pass-through !important;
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
  padding: 5px 5px 6px !important;
  box-sizing: border-box !important;
  pointer-events: auto !important;
  -valve-app-region: no-drag !important;
  border-radius: 16px !important;
  box-shadow: 0 16px 42px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.14) !important;
  transform: none !important;
  overflow: visible !important;
}
/* Suppress white key focus ring in Passive Touch-First mode */
[id="virtual keyboard"][data-kb-no-focus="1"] [data-kb-osk-panel="1"] {
  --key-focused-background-color: var(--key-background-color) !important;
  --key-focused-color: var(--key-color) !important;
  --key-focused-shift-label-color: var(--key-shift-label-color) !important;
}
[id="virtual keyboard"][data-kb-no-focus="1"] [role="button"][data-key] > div img {
  filter: none !important;
}

/* Fluid Row & Symmetric Horizontal/Vertical Key Spacing (inner > div respects top/bottom padding!) */
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] [class*="Row_"] {
  background: transparent !important;
  background-color: transparent !important;
  margin: 0 !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key] {
  padding: var(--kb-key-pad, 2px) !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[id="virtual keyboard"][data-kb-floating="1"] [data-kb-osk-panel="1"] [class*="Row_"]:not(.Row_IME) [role="button"][data-key] {
  height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) + var(--kb-key-gap, 4px)) !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key] > div {
  width: 100% !important;
  height: 100% !important;
  min-height: 0 !important;
  max-height: none !important;
  margin: 0 !important;
  box-sizing: border-box !important;
  border-radius: var(--kb-key-radius, 9px) !important;
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.14)) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14), 0 1px 3px rgba(0, 0, 0, 0.34) !important;
  transition: border-radius 120ms ease, background-color 90ms ease, border-color 90ms ease;
}

/* Row_IME Translucent Candidate Pills & Adaptive Compact Typography */
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME {
  min-height: calc(var(--kb-ime-row-height, 30px) + var(--kb-key-gap, 4px)) !important;
  padding: 0 0 1px !important;
  align-items: stretch !important;
  background: transparent !important;
  background-color: transparent !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div {
  background: transparent !important;
  background-color: transparent !important;
  padding: var(--kb-key-pad, 2px) !important;
  margin: 0 !important;
  box-sizing: border-box !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div:first-child:not([class*="Col_"]) {
  flex: 0 1 auto !important;
  width: auto !important;
  max-width: 21% !important;
  min-width: 34px !important;
  display: flex !important;
  align-items: center !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div:first-child:not([class*="Col_"]) span {
  font-size: var(--kb-ime-preedit-size, 10.5px) !important;
  line-height: 1.15 !important;
  font-weight: 700 !important;
  color: var(--kb-accent-color, #62d9f5) !important;
  margin: 0 !important;
  padding: 0 3px !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  white-space: nowrap !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div[class*="Col_"] {
  flex: 1 1 auto !important;
  width: auto !important;
  min-width: 32px !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div > div {
  width: 100% !important;
  height: 100% !important;
  min-height: var(--kb-ime-row-height, 28px) !important;
  margin: 0 !important;
  padding: 0 5px !important;
  box-sizing: border-box !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
  background: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.72)) !important;
  background-color: var(--kb-ime-pill-bg, rgba(20, 27, 38, 0.72)) !important;
  border-radius: calc(var(--kb-key-radius, 9px) * 0.82) !important;
  border: 1px solid var(--kb-key-border, rgba(255, 255, 255, 0.13)) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.09) !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div.Col_0 > div {
  border-color: var(--kb-ime-primary-border, rgba(123, 220, 197, 0.48)) !important;
}
[id="virtual keyboard"][data-kb-styled="1"] [data-kb-osk-panel="1"] .Row_IME > div[class*="Col_"] span {
  font-size: var(--kb-ime-font-size, 12.2px) !important;
  line-height: 1.2 !important;
  font-weight: 650 !important;
  color: var(--kb-key-fg, #f2f6fc) !important;
  margin: 0 !important;
  letter-spacing: -0.01em !important;
  white-space: nowrap !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
}

/* iPhone Portrait 10-Column Compact Ergonomic Mode */
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] [role="button"][data-key] img {
  display: none !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] [role="button"][data-key] > div {
  align-items: center !important;
  justify-content: center !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] [role="button"][data-key] > div span {
  margin: 0 !important;
  text-align: center !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key="·"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key="\`"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key="-"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key="="],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_1 [role="button"][data-key="Tab"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_1 [role="button"][data-key="["],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_1 [role="button"][data-key="]"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_1 [role="button"][data-key="\\\\"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_2 [role="button"][data-key="CapsLock"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_2 [role="button"][data-key=";"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_2 [role="button"][data-key="'"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_3 [role="button"][data-key="/"],
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_4 [role="button"][data-key="VKPaste"] {
  display: none !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_3 [role="button"][data-key="Shift"]:not([data-key-col="0"]) {
  display: none !important;
}
[id="virtual keyboard"][data-kb-floating="1"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key][data-key-row="0"] {
  height: calc(var(--kb-key-height, 42px) * 0.78 + var(--kb-key-gap, 4px)) !important;
  min-height: calc(var(--kb-key-height, 42px) * 0.78 + var(--kb-key-gap, 4px)) !important;
  max-height: calc(var(--kb-key-height, 42px) * 0.78 + var(--kb-key-gap, 4px)) !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key="Backspace"] {
  flex-grow: 0 !important;
  width: 13.5% !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_2 {
  padding-left: 2.6% !important;
  box-sizing: border-box !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_2 [role="button"][data-key="Enter"] {
  flex-grow: 0 !important;
  width: 11.4% !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_3 [role="button"][data-key="Shift"][data-key-col="0"] {
  flex-grow: 0 !important;
  width: 12.2% !important;
}
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_0 [role="button"][data-key="Backspace"] > div span,
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_2 [role="button"][data-key="Enter"] > div span,
[id="virtual keyboard"][data-kb-compact="1"] [data-kb-osk-panel="1"] .Row_3 [role="button"][data-key="Shift"] > div span {
  font-size: 11px !important;
  letter-spacing: -0.02em !important;
}

/* Underlay Stack: Wallpaper -> Dimming Scrim -> Reserved Voice Waveform Light-Guide */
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
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key][class*="Touched"],
[id="virtual keyboard"][data-kb-styled="1"] [role="button"][data-key]:active {
  z-index: 999 !important;
}
[id="virtual keyboard"][data-kb-styled="1"][data-kb-custom-colors="1"] [role="button"][data-key] > div {
  background-color: var(--kb-key-bg) !important;
  color: var(--kb-key-fg) !important;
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

/* Non-Intrusive Auto-Dimming Top Drag Handle: quiet hairline at rest, solid glowing capsule when triggered */
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar {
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
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar::after {
  content: "";
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: rgba(235, 243, 252, 0.24);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.22);
  transition: width 170ms cubic-bezier(0.22, 1, 0.36, 1), height 170ms ease, background 170ms ease, box-shadow 170ms ease, opacity 170ms ease;
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active) {
  background: rgba(15, 20, 29, 0.36);
  border-color: rgba(255, 255, 255, 0.11);
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar:hover:not(.is-dragging):not(:active)::after {
  width: 40px;
  background: rgba(235, 243, 252, 0.58);
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar.is-dragging,
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar:active {
  cursor: grabbing;
  background: rgba(14, 19, 28, 0.94);
  border-color: rgba(255, 255, 255, 0.24);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.54);
  transform: translateX(-50%) scale(1.04);
}
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar.is-dragging::after,
[id="virtual keyboard"][data-kb-floating="1"] .kb-osk-dragbar:active::after {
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

  private ensureDragBar(inst: Record<string, any> | undefined, doc: Document, panel: HTMLElement, wantDragBar: boolean): void {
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
      bar.classList.add("is-dragging");
      dragState = { startClientX: clientX, startClientY: clientY, startLeft: curLeft, startTop: curTop };
    };

    const moveDrag = (clientX: number, clientY: number, ev: Event) => {
      if (!dragState) return;
      ev.preventDefault();
      ev.stopPropagation();
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      const sw = panel.getBoundingClientRect().width || panel.offsetWidth || 460;
      const sh = panel.getBoundingClientRect().height || panel.offsetHeight || 214;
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
      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
      triggerKeyboardGeometryScan();
    };

    const endDrag = () => {
      bar.classList.remove("is-dragging");
      if (!dragState) return;
      dragState = undefined;
      const saved = this.liveCustomPos;
      this.liveCustomPos = undefined;
      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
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
      panel.style.removeProperty("width");
      panel.style.removeProperty("left");
      panel.style.removeProperty("top");
      panel.style.removeProperty("transform");
      return;
    }
    const vw = win.innerWidth || 854;
    const vh = win.innerHeight || 534;
    // Set target fluid width FIRST so offsetHeight reflects true row layout height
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
    const actualHeight = panel.offsetHeight || 214;
    const placed = computeFloatingPlacement({
      viewportWidth: vw,
      viewportHeight: vh,
      panelHeight: actualHeight,
      widthPct: this.cfg.widthPct,
      scale: this.cfg.scale,
      anchor: this.cfg.anchor,
      customX: this.cfg.customX,
      customY: this.cfg.customY,
    });
    panel.style.setProperty("left", `${placed.left}px`, "important");
    panel.style.setProperty("top", `${placed.top}px`, "important");
    panel.style.removeProperty("transform");
  }

  private cleanupKeyboardDom(inst: Record<string, any> | undefined, doc: Document, kbRoot: HTMLElement): void {
    kbRoot.removeAttribute("data-kb-styled");
    kbRoot.removeAttribute("data-kb-floating");
    kbRoot.removeAttribute("data-kb-compact");
    kbRoot.removeAttribute("data-kb-no-focus");
    kbRoot.removeAttribute("data-kb-custom-colors");
    const panel = kbRoot.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') || this.findPanel(kbRoot);
    if (panel) {
      this.reconcilePassiveTouchFocus(inst, doc, kbRoot, panel, false);
      this.dragCleanups.get(panel)?.();
      this.dragCleanups.delete(panel);
      this.focusGuardCleanups.get(panel)?.();
      this.focusGuardCleanups.delete(panel);
      this.panelResizers.get(panel)?.disconnect();
      this.panelResizers.delete(panel);
      panel.removeAttribute("data-kb-osk-panel");
      panel.style.removeProperty("width");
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
      const compactHere = Boolean(floatingHere && this.cfg.compactLayout);
      const passiveFocusHere = Boolean(floatingHere && this.cfg.passiveTouchFocus);

      this.ensureDocStyle(doc, this.cfg.enabled);
      const wpCssUrl = this.resolveWindowWallpaperUrl(doc, this.cfg.wallpaperId);
      const hasWallpaper = wpCssUrl !== "none";

      let activePanel: HTMLElement | undefined;
      const roots = Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'));
      for (const kbRoot of roots) {
        if (!this.cfg.enabled) {
          this.cleanupKeyboardDom(instance, doc, kbRoot);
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
        const imeFontPx = Number(Math.max(11.4, Math.min(15.2, 8.8 + effWidthPct * 0.064)).toFixed(2));
        const imePreeditPx = Number(Math.max(9.8, Math.min(12.8, imeFontPx - 1.6)).toFixed(2));
        const imeRowHeightPx = Math.max(25, Math.min(34, Math.round(this.cfg.keyHeightPx * 0.68)));
        const imeBaseRgb: [number, number, number] = theme.respectNativeColors ? [22, 29, 39] : theme.keyRgb;
        const imePillAlpha = Number(
          Math.max(0.05, Math.min(0.95, this.cfg.keyOpacity * (0.24 + 0.72 * scrimAlpha))).toFixed(3)
        );
        const keyBorderAlpha = Number(
          Math.max(0.11, Math.min(0.32, 0.1 + this.cfg.keyOpacity * 0.14)).toFixed(3)
        );

        kbRoot.style.setProperty("--kb-key-height", `${this.cfg.keyHeightPx}px`);
        kbRoot.style.setProperty("--kb-key-gap", `${this.cfg.keyGapPx}px`);
        kbRoot.style.setProperty("--kb-backdrop-blur", `${this.cfg.backdropBlurPx}px`);
        kbRoot.style.setProperty("--kb-key-radius", `${this.cfg.keyRadiusPx}px`);
        kbRoot.style.setProperty("--kb-key-pad", `${Number((this.cfg.keyGapPx * 0.5).toFixed(2))}px`);
        kbRoot.style.setProperty("--kb-key-border", `rgba(255, 255, 255, ${keyBorderAlpha})`);
        kbRoot.style.setProperty("--kb-ime-font-size", `${imeFontPx}px`);
        kbRoot.style.setProperty("--kb-ime-preedit-size", `${imePreeditPx}px`);
        kbRoot.style.setProperty("--kb-ime-row-height", `${imeRowHeightPx}px`);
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
        panel.style.setProperty("--key-pointer-background-color", rgbaString(theme.accentRgb, this.cfg.pointerOpacity));

        this.ensureUnderlayStack(doc, panel);
        this.ensureDragBar(instance, doc, panel, floatingHere && this.cfg.dragBarEnabled);
        this.reconcilePassiveTouchFocus(instance, doc, kbRoot, panel, passiveFocusHere);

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
      this.reconcileAdaptiveQamLift(instance, doc, activePanel, floatingHere);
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
