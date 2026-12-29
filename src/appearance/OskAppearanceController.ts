import type { KeyboardBuddyApp } from "../effect/runtime.ts";
import { closeScopeSync, makeCloseableScope, registerScopeFinalizer } from "../effect/services.ts";
import {
  computeCornerResizeStep,
  computeTrackpadSpanRatio,
  type OskResizeCorner,
  normalizePadButtonArgs,
  projectTrackpadAnalog,
  SoftTriggerArbitrator,
  TrackpadDirectMapper,
  isVirtualKeyboardRelevantMutation,
  triggerKeyboardGeometryScan,
  type PadButtonCallbackArg,
} from "../osk-core/index.ts";
import {
  installSafeCallbackInterceptor,
  isSteamVkmShowing,
  OskSafetyFuse,
  probePassiveFocusContract,
  probeTrackpadPipelineContract,
  type SafeInterceptorHandle,
} from "../osk-core/safety-contract.ts";
import {
  isShuangpinEffectivelyActive,
  isShuangpinKeycapHintsEffectivelyActive,
  resolveShuangpinScheme,
} from "../oskState.ts";
import { shouldUseCompactShuangpinHints } from "../shuangpin.ts";
import type { AppearanceConfig, OskAnchorPreset, PluginState, ShuangpinSchemeId } from "../types.ts";
import {
  ALL_SIX_LOCATIONS,
  asRec,
  isEditableDomElement,
  KB_IME_EXPANDED_CHANGE_EVENT,
  KB_ROOT_VAR_NAMES,
  nowMs,
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_LPAD_CLICK,
  PAD_BTN_LPAD_TOUCH,
  PAD_BTN_OPTIONS,
  PAD_BTN_RPAD_CLICK,
  PAD_BTN_RPAD_TOUCH,
  PAD_BTN_SECONDARY,
  PAD_BTN_TRIGGER_LEFT,
  PAD_BTN_TRIGGER_RIGHT,
  removeStylePropIfPresent,
  REPEATABLE_PAD_KEYS,
  setOskImeExpanded,
  setStylePropIfChanged,
  type ShuangpinStampOptions,
  shouldUseCompactModifierIcons,
  stampKeyButton,
  inspectOskDomRows,
  stampKeyboardStructure,
  toggleAttr,
  unregisterTrackpadSub,
  unstampKeyboardStructure,
} from "./dom-stamper.ts";
import { mountCompactSymbolPanel, type CompactSymbolPanelInstance } from "./compact-symbol-panel.ts";
import { collapseOskImeExpanded, measureOskImeExtraHeight, mountOskImeChrome } from "./ime-chrome.ts";

export const KEY_KB_LUT_SELECT_BASE = 0x0100f800;
export const KEY_KB_IME_EXPAND_OFF = 0x0100f900;
export const KEY_KB_IME_EXPAND_ON = 0x0100f901;
import { buildOskStyleSheetText } from "./osk-stylesheet.ts";
import { computeQamFloatingOverlayPlan, type ApertureBox } from "./qam-aperture.ts";
import {
  bindAppearanceRuntimeApp,
  getAppearanceRuntimeApp,
  setSoftTriggerLease,
  subscribeSoftTrigger,
  syncSoftTriggerThreshold,
  teardownSoftTriggerBridge,
  unbindAppearanceRuntimeApp,
} from "./softTriggerBridge.ts";
import {
  computeFloatingPlacement,
  DRAGBAR_TAP_DEADZONE_PX,
  isGamescopeCursorParkWarp,
  DEFAULT_APPEARANCE_CONFIG,
  isPureNativeStockConfig,
  resolveOskTheme,
  rgbaString,
  STEAM_TOP_STATUS_BAR_PX,
} from "./themes.ts";
import { OskWallpaperCache } from "./wallpaper-cache.ts";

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
  origTypeKeyInternal?: (...args: any[]) => any;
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

interface CachedQamApertureState {
  clipPathCss: string;
  passthroughSig: string;
  passthroughCount: number;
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
export interface AppearanceDiagnosticSnapshot {
  steamUiWindowCount: number;
  vkmReachable: boolean;
  vkmShowing: boolean;
  oskDomPresent: boolean;
  oskStandardRowsFound: boolean;
  oskRowCount: number;
  passiveFocusContract: { tested: boolean; ok: boolean; missing: string[] };
  trackpadPipelineContract: { tested: boolean; ok: boolean; missing: string[] };
  safetyFuse: { tripped: boolean; reason: string };
}

export function getAppearanceDiagnosticSnapshot(): AppearanceDiagnosticSnapshot {
  if (activeAppearanceController) {
    return activeAppearanceController.getDiagnosticSnapshot();
  }
  return {
    steamUiWindowCount: 0,
    vkmReachable: false,
    vkmShowing: false,
    oskDomPresent: false,
    oskStandardRowsFound: false,
    oskRowCount: 0,
    passiveFocusContract: { tested: false, ok: false, missing: [] },
    trackpadPipelineContract: { tested: false, ok: false, missing: [] },
    safetyFuse: { tripped: false, reason: "" },
  };
}

export function notifyAppearancePatchLive(patch: Partial<AppearanceConfig>): void {
  activeAppearanceController?.applyLivePatch(patch);
}

export class OskAppearanceController {
  private cfg: AppearanceConfig = { ...DEFAULT_APPEARANCE_CONFIG };
  private stateReady = false;
  private shuangpinSemiActive = false;
  private shuangpinHintsActive = false;
  private shuangpinScheme: ShuangpinSchemeId = "flypy";
  private disposed = false;
  private scanTimer: ReturnType<typeof setInterval> | undefined;
  private patchedVkms = new WeakMap<object, PatchedVkmRecord>();
  private patchedNavTrees = new WeakMap<object, PatchedNavTreeRecord>();
  private patchedKbNodes = new WeakMap<object, PatchedKbNodeRecord>();
  private qamHostCache = new WeakMap<Document, CachedQamHostInfo>();
  private qamApertureCache = new WeakMap<Document, CachedQamApertureState>();
  private qamBoundsCache = new WeakMap<object, string>();
  private wasFloatingModeByDoc = new WeakMap<Document, boolean>();
  private taggedQamHosts = new Set<HTMLElement>();
  private menuStoreCleanups = new Map<object, () => void>();
  private observedDocs = new Map<Document, MutationObserver>();
  private panelObservers = new Map<HTMLElement, MutationObserver>();
  private panelResizers = new Map<HTMLElement, ResizeObserver>();
  private dragCleanups = new Map<HTMLElement, () => void>();
  private imeCleanups = new Map<HTMLElement, () => void>();
  private imeExpandBridgeCleanups = new Map<HTMLElement, () => void>();
  private symPanels = new Map<HTMLElement, CompactSymbolPanelInstance>();
  private focusGuardCleanups = new Map<HTMLElement, () => void>();
  private focusGuardTrackpadInputs = new WeakMap<HTMLElement, object>();
  private readonly app?: KeyboardBuddyApp;
  private readonly wallpaperCache: OskWallpaperCache;
  private readonly scope = makeCloseableScope();
  private liveCustomPos: { x: number; y: number } | undefined;
  private livePatchHoldUntil = 0;
  private qamOpenedAt = 0;
  private lastVkmShownAt = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly safetyFuse = new OskSafetyFuse();

  constructor(app?: KeyboardBuddyApp) {
    this.app = app;
    if (app) {
      bindAppearanceRuntimeApp(app, this);
    }
    this.wallpaperCache = new OskWallpaperCache(app);
    this.safetyFuse.onTrip(() => {
      if (!this.disposed) {
        this.reconcileAll();
      }
    });
    if (typeof window !== "undefined") {
      // Pure local DOM reconciliation only (0 background Decky RPC calls; state arrives via subscribeEffectiveState).
      this.scanTimer = window.setInterval(() => {
        if (!this.disposed) {
          this.reconcileAll();
        }
      }, 1800);
    }
  }

  applyLivePatch(patch: Partial<AppearanceConfig>): void {
    if (this.disposed) return;
    this.stateReady = true;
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
      syncSoftTriggerThreshold(patch.trackpadTriggerSoftPullPct, this);
    }
    if (this.cfg.wallpaperId && (this.cfg.wallpaperId !== prevWp || !this.wallpaperCache.has(this.cfg.wallpaperId))) {
      void this.wallpaperCache.ensureLoaded(this.cfg.wallpaperId, () => this.cfg.wallpaperId, () => this.reconcileAll());
    }
    this.reconcileAll();
  }

  setState(state?: PluginState): void {
    if (this.disposed) return;
    const nextScheme = resolveShuangpinScheme(state);
    const nextHints = Boolean(state && isShuangpinKeycapHintsEffectivelyActive(state));
    const nextSemi = Boolean(
      state &&
        isShuangpinEffectivelyActive(state) &&
        (nextScheme === "ms" || nextScheme === "sogou"),
    );
    const spChanged =
      nextSemi !== this.shuangpinSemiActive ||
      nextHints !== this.shuangpinHintsActive ||
      nextScheme !== this.shuangpinScheme;
    this.shuangpinSemiActive = nextSemi;
    this.shuangpinHintsActive = nextHints;
    this.shuangpinScheme = nextScheme;
    const next = state?.appearance;
    if (!next) {
      if (this.stateReady || spChanged) {
        this.stateReady = false;
        this.reconcileAll();
      }
      return;
    }
    this.stateReady = true;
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
    if (next.wallpaperId && (next.wallpaperId !== prevWp || !this.wallpaperCache.has(next.wallpaperId))) {
      void this.wallpaperCache.ensureLoaded(next.wallpaperId, () => this.cfg.wallpaperId, () => this.reconcileAll());
    }
    this.reconcileAll();
  }

  private resolveWindowWallpaperUrl(doc: Document, wallpaperId: string): string {
    return this.wallpaperCache.resolveWindowUrl(doc, wallpaperId, this.cfg.enabled, () => this.reconcileAll());
  }

  getDiagnosticSnapshot(): AppearanceDiagnosticSnapshot {
    let windows: Array<{ instance?: Record<string, any>; doc: Document }> = [];
    try {
      windows = this.discoverSteamWindows();
    } catch {
      windows = [];
    }
    let vkmReachable = false;
    let vkmShowing = false;
    let oskDomPresent = false;
    let oskStandardRowsFound = false;
    let oskRowCount = 0;
    let passiveFocusContract: { tested: boolean; ok: boolean; missing: string[] } = {
      tested: false,
      ok: false,
      missing: [],
    };
    let trackpadPipelineContract: { tested: boolean; ok: boolean; missing: string[] } = {
      tested: false,
      ok: false,
      missing: [],
    };

    for (const entry of windows) {
      const vkm = asRec(entry.instance?.VirtualKeyboardManager);
      if (vkm) {
        vkmReachable = true;
        if (isSteamVkmShowing(vkm)) {
          vkmShowing = true;
        }
      }
      try {
        const kbRoot = entry.doc.querySelector<HTMLElement>('[id="virtual keyboard"]');
        if (kbRoot) {
          oskDomPresent = true;
          const panel =
            kbRoot.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') ||
            this.findPanel(kbRoot) ||
            kbRoot;
          const rowInfo = inspectOskDomRows(panel);
          if (rowInfo.rowCount > oskRowCount) {
            oskRowCount = rowInfo.rowCount;
          }
          if (rowInfo.standardRowsFound) {
            oskStandardRowsFound = true;
          }
          if (!passiveFocusContract.tested) {
            const kbNode = this.findKeyboardStateNode(kbRoot);
            if (kbNode) {
              const navTree = asRec(kbNode?.m_keyboardNavRef?.current?.NavTree?.());
              const pf = probePassiveFocusContract(kbNode, navTree);
              const tp = probeTrackpadPipelineContract(kbNode);
              passiveFocusContract = { tested: true, ok: pf.ok, missing: pf.missing.slice(0, 12) };
              trackpadPipelineContract = { tested: true, ok: tp.ok, missing: tp.missing.slice(0, 12) };
            }
          }
        }
      } catch {
        /* read-only DOM/Fiber inspection never throws outward */
      }
    }

    return {
      steamUiWindowCount: windows.length,
      vkmReachable,
      vkmShowing,
      oskDomPresent,
      oskStandardRowsFound,
      oskRowCount,
      passiveFocusContract,
      trackpadPipelineContract,
      safetyFuse: {
        tripped: this.safetyFuse.isTripped(),
        reason: this.safetyFuse.diagnosticReason(),
      },
    };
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
      const allowQamHost = Boolean(this.stateReady && this.cfg.enabled && this.cfg.floating);
      for (const m of mutations) {
        if (isVirtualKeyboardRelevantMutation(m, allowQamHost)) {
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
        if (qamDoc) this.clearQamApertureDom(qamDoc);
        setStylePropIfChanged(doc.documentElement, "--kb-qam-lift", "0px");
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

  private syncQamPassthroughNodes(qamDoc: Document, boxes: ApertureBox[]): void {
    const body = qamDoc.body;
    const existing = Array.from(qamDoc.querySelectorAll<HTMLElement>('[data-kb-qam-passthrough="1"]'));
    while (existing.length > boxes.length) {
      existing.pop()?.remove();
    }
    if (!body || boxes.length === 0) return;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      let node = existing[i];
      if (!node) {
        node = qamDoc.createElement("div");
        node.setAttribute("data-kb-injected", "qam-passthrough");
        node.setAttribute("data-kb-qam-passthrough", "1");
        node.setAttribute("aria-hidden", "true");
        body.appendChild(node);
      }
      const w = Math.max(0, b.right - b.left);
      const h = Math.max(0, b.bottom - b.top);
      const key = `${b.left},${b.top},${w},${h}`;
      if (node.getAttribute("data-kb-pt-key") !== key) {
        node.style.cssText = `position:fixed;left:${b.left}px;top:${b.top}px;width:${w}px;height:${h}px;z-index:2147483647;background:transparent;pointer-events:none;app-region:pass-through;-valve-app-region:pass-through;`;
        node.setAttribute("data-kb-pt-key", key);
      }
    }
  }

  private clearQamApertureDom(qamDoc: Document): void {
    this.qamApertureCache.delete(qamDoc);
    removeStylePropIfPresent(qamDoc.documentElement, "--kb-qam-lift");
    removeStylePropIfPresent(qamDoc.documentElement, "--kb-qam-aperture-clip");
    this.syncQamPassthroughNodes(qamDoc, []);
  }

  private resolveQamClipCandidate(qamDoc: Document | undefined): HTMLElement | undefined {
    if (!qamDoc) return undefined;
    const basicUi = qamDoc.querySelector<HTMLElement>(".BasicUI");
    const basicParent = basicUi?.parentElement ?? undefined;
    const candidate =
      (basicParent && basicParent !== qamDoc.body && basicParent.id !== "browserview_target"
        ? basicParent
        : basicUi) ??
      (qamDoc.getElementById("browserview_target")?.firstElementChild as HTMLElement | null) ??
      undefined;
    return candidate && candidate !== qamDoc.documentElement ? candidate : undefined;
  }

  private ensureQamDocLiftStyle(qamDoc: Document, active: boolean): boolean {
    const existing = qamDoc.querySelector<HTMLStyleElement>('style[data-kb-qam-lift-style="1"]');
    if (!active) {
      this.qamApertureCache.delete(qamDoc);
      existing?.remove();
      removeStylePropIfPresent(qamDoc.documentElement, "--kb-qam-lift");
      removeStylePropIfPresent(qamDoc.documentElement, "--kb-qam-aperture-clip");
      for (const el of Array.from(qamDoc.querySelectorAll<HTMLElement>('[data-kb-qam-clip-root="1"]'))) {
        el.removeAttribute("data-kb-qam-clip-root");
      }
      this.syncQamPassthroughNodes(qamDoc, []);
      return false;
    }

    const clipCandidate = this.resolveQamClipCandidate(qamDoc);
    if (!clipCandidate || !qamDoc.body) {
      return false;
    }
    if (clipCandidate !== qamDoc.documentElement) {
      for (const el of Array.from(qamDoc.querySelectorAll<HTMLElement>('[data-kb-qam-clip-root="1"]'))) {
        if (el !== clipCandidate) el.removeAttribute("data-kb-qam-clip-root");
      }
      if (clipCandidate.getAttribute("data-kb-qam-clip-root") !== "1") {
        clipCandidate.setAttribute("data-kb-qam-clip-root", "1");
      }
    }

    // FloatingNeverLiftsPage invariant: never apply translateY lift to .BasicUI in floating mode;
    // only carve the transparent pass-through aperture so the narrow keyboard floats purely over QAM.
    const css = `
[data-kb-qam-clip-root="1"] {
  clip-path: var(--kb-qam-aperture-clip, none) !important;
}
`;
    if (existing) {
      if (existing.textContent !== css) existing.textContent = css;
      return true;
    }
    const style = qamDoc.createElement("style");
    style.setAttribute("data-kb-qam-lift-style", "1");
    style.textContent = css;
    (qamDoc.head || qamDoc.documentElement)?.appendChild(style);
    return true;
  }

  private isPanelActuallyVisible(doc: Document, panel: HTMLElement | undefined): boolean {
    if (!panel || !panel.isConnected) return false;
    if (doc.visibilityState === "hidden") return false;
    if (panel.style?.display === "none" || panel.style?.visibility === "hidden") return false;
    const kbRoot = panel.closest<HTMLElement>('[id="virtual keyboard"]');
    if (kbRoot && (kbRoot.style?.display === "none" || kbRoot.style?.visibility === "hidden")) {
      return false;
    }
    const win = doc.defaultView;
    if (win && typeof win.getComputedStyle === "function") {
      const pcs = win.getComputedStyle(panel);
      if (pcs.display === "none" || pcs.visibility === "hidden" || parseFloat(pcs.opacity || "1") <= 0.05) {
        return false;
      }
      if (kbRoot) {
        const rcs = win.getComputedStyle(kbRoot);
        if (rcs.display === "none" || rcs.visibility === "hidden" || parseFloat(rcs.opacity || "1") <= 0.05) {
          return false;
        }
      }
    }
    if (typeof panel.getBoundingClientRect === "function") {
      const pr = panel.getBoundingClientRect();
      if (pr.width <= 0 || pr.height <= 0) return false;
    }
    return true;
  }

  private isKeyboardLiveVisible(
    inst: Record<string, any> | undefined,
    doc: Document | undefined,
    kbRoot: HTMLElement,
    panel: HTMLElement | undefined,
  ): boolean {
    if (this.disposed || !panel || !panel.isConnected || !kbRoot.isConnected) return false;
    const liveKb = this.findKeyboardStateNode(kbRoot);
    const liveVkm = asRec(inst?.VirtualKeyboardManager) ?? asRec(liveKb?.props?.VirtualKeyboardManager);
    if (liveVkm && !isSteamVkmShowing(liveVkm)) return false;
    const ownerDoc = doc ?? panel.ownerDocument;
    if (ownerDoc && !this.isPanelActuallyVisible(ownerDoc, panel)) return false;
    return true;
  }

  private reconcileAdaptiveQamLift(
    inst: Record<string, any> | undefined,
    doc: Document,
    panel: HTMLElement | undefined,
    floatingHere: boolean,
    precheckedPanelVisible?: boolean,
  ): void {
    try {
      // Resolve before untagging so transitioning floating -> docked can sync Valve's shrunk docked QAM bounds!
      const wasFloating = Boolean(this.wasFloatingModeByDoc.get(doc));
      const info = this.resolveQamHostInfo(doc, false);
      const { host, qamBrowser, qamWin } = info;
      const qamDoc = qamWin?.document;
      const openSideMenu = inst?.MenuStore?.GetOpenSideMenu?.();
      const qamOpen = openSideMenu === 2;

      // Forward-compatibility capability pre-check: only stretch separate QAM BrowserView to full 454px
      // when its same-origin document & clip container are verified accessible for aperture carving.
      const apertureCapable =
        !host ||
        Boolean(info.embedded) ||
        Boolean(qamDoc && qamDoc !== doc && qamDoc.body && this.resolveQamClipCandidate(qamDoc));
      const effectiveFloatingQam = Boolean(floatingHere && apertureCapable);
      this.wasFloatingModeByDoc.set(doc, effectiveFloatingQam);

      if (doc.body) {
        toggleAttr(doc.body, "data-kb-floating-mode", effectiveFloatingQam);
      }

      if (!effectiveFloatingQam) {
        if (qamBrowser) this.qamBoundsCache.delete(qamBrowser);
        // Regime 1 (DockedFullWidth): restore native SteamOS shrunk/lifted QAM bounds (255px / 227px with IME)
        // immediately when hot-switching out of floating mode while QAM is open (Valve's qL lacks a ResizeObserver).
        if (wasFloating && qamOpen && host && qamBrowser && typeof qamBrowser.SetBounds === "function") {
          const shrunkRect = host.getBoundingClientRect();
          if (shrunkRect.width > 40 && shrunkRect.height > 40) {
            qamBrowser.SetBounds(
              Math.round(shrunkRect.left),
              Math.round(shrunkRect.top),
              Math.round(shrunkRect.width),
              Math.round(shrunkRect.height),
            );
          }
        }
        if (doc.body) toggleAttr(doc.body, "data-kb-floating-osk-open", false);
        this.syncQamHostTags(doc, info, false);
        if (qamDoc && qamDoc !== doc) this.ensureQamDocLiftStyle(qamDoc, false);
        removeStylePropIfPresent(doc.documentElement, "--kb-qam-lift");
        if (qamOpen && qamBrowser && typeof qamBrowser.SetWindowStackingOrder === "function") {
          qamBrowser.SetWindowStackingOrder(1);
        }
        return;
      }

      // Regime 2 (FloatingOverlay): keep QAM & Friends Chat stationary at full 454px height (0px lift),
      // keep qamBrowser on Top (order 1), and carve transparent pass-through aperture for the floating keyboard.
      this.syncQamHostTags(doc, info, true);
      if (qamDoc && qamDoc !== doc) this.ensureQamDocLiftStyle(qamDoc, true);

      if (qamOpen && this.qamOpenedAt === 0) {
        this.qamOpenedAt = nowMs();
      } else if (!qamOpen && qamBrowser) {
        this.qamBoundsCache.delete(qamBrowser);
      }
      const vkm = asRec(inst?.VirtualKeyboardManager);
      const vkmShowing = isSteamVkmShowing(vkm);
      const panelVis =
        precheckedPanelVisible !== undefined ? precheckedPanelVisible : this.isPanelActuallyVisible(doc, panel);
      const domVisible = vkmShowing && panelVis;
      const kbRect = domVisible && panel ? panel.getBoundingClientRect() : undefined;
      const kbVisible = Boolean(kbRect && kbRect.width > 40 && kbRect.height > 40);
      const kbOwnedByQam = Boolean(qamOpen && kbVisible && this.isKeyboardOwnedByQam(vkm, doc, qamDoc, false));
      const kbRoot = panel?.closest<HTMLElement>('[id="virtual keyboard"]');
      const dragging = kbRoot?.getAttribute("data-kb-dragging") === "1";

      if (doc.body) {
        toggleAttr(doc.body, "data-kb-floating-osk-open", kbVisible);
      }

      const hr = qamOpen && host ? host.getBoundingClientRect() : undefined;
      if (qamOpen && qamBrowser && !dragging) {
        if (hr && hr.width > 40 && hr.height > 40 && typeof qamBrowser.SetBounds === "function") {
          const bx = Math.round(hr.left);
          const by = Math.round(hr.top);
          const bw = Math.round(hr.width);
          const bh = Math.round(hr.height);
          const bKey = `${bx},${by},${bw},${bh}`;
          if (this.qamBoundsCache.get(qamBrowser) !== bKey) {
            this.qamBoundsCache.set(qamBrowser, bKey);
            qamBrowser.SetBounds(bx, by, bw, bh);
          }
        }
        if (typeof qamBrowser.SetWindowStackingOrder === "function") {
          qamBrowser.SetWindowStackingOrder(1);
        }
      }

      if (qamDoc) removeStylePropIfPresent(qamDoc.documentElement, "--kb-qam-lift");
      setStylePropIfChanged(doc.documentElement, "--kb-qam-lift", "0px");

      if (kbOwnedByQam && kbRect && panel) {
        const qamBounds =
          hr && hr.width > 40 && hr.height > 40
            ? { left: hr.left, top: hr.top, width: hr.width, height: hr.height }
            : { left: 0, top: 40, width: 854, height: 454 };
        const qamVw = qamWin?.innerWidth || Math.round(qamBounds.width) || 854;
        const qamVh = qamWin?.innerHeight || Math.round(qamBounds.height) || 454;

        const apertureBoxesInSp: ApertureBox[] = [
          {
            left: kbRect.left,
            top: kbRect.top,
            right: kbRect.right,
            bottom: kbRect.bottom,
            radiusPx: 15,
          },
        ];
        const dragBar = panel.querySelector<HTMLElement>(':scope > .kb-osk-dragbar[data-kb-injected="dragbar"]');
        if (dragBar?.isConnected) {
          const dr = dragBar.getBoundingClientRect();
          if (dr.width > 12 && dr.height > 8) {
            apertureBoxesInSp.push({
              left: dr.left,
              top: dr.top,
              right: dr.right,
              bottom: dr.bottom,
              radiusPx: 11,
            });
          }
        }
        if (kbRoot?.getAttribute("data-kb-resize-mode") === "1") {
          for (const rh of Array.from(panel.querySelectorAll<HTMLElement>(".kb-osk-resize-handle"))) {
            const rr = rh.getBoundingClientRect();
            if (rr.width > 8 && rr.height > 8) {
              apertureBoxesInSp.push({
                left: rr.left,
                top: rr.top,
                right: rr.right,
                bottom: rr.bottom,
                radiusPx: 9,
              });
            }
          }
        }
        for (const extRow of Array.from(panel.querySelectorAll<HTMLElement>('[data-kb-ext-row="1"]'))) {
          const er = extRow.getBoundingClientRect();
          if (er.width > 12 && er.height > 12) {
            apertureBoxesInSp.push({
              left: er.left,
              top: er.top,
              right: er.right,
              bottom: er.bottom,
              radiusPx: 10,
            });
          }
        }

        const plan = computeQamFloatingOverlayPlan({
          qamBounds,
          qamViewportWidth: qamVw,
          qamViewportHeight: qamVh,
          apertureBoxesInSp,
          dragging,
        });

        if (qamDoc && qamDoc !== doc) {
          const ptSig = plan.passthroughBoxesInQam
            .map((b) => `${b.left},${b.top},${Math.max(0, b.right - b.left)},${Math.max(0, b.bottom - b.top)}`)
            .join("|");
          const prevAp = this.qamApertureCache.get(qamDoc);
          const ptDomIntact =
            prevAp !== undefined &&
            prevAp.clipPathCss === plan.clipPathCss &&
            prevAp.passthroughSig === ptSig &&
            qamDoc.querySelectorAll('[data-kb-qam-passthrough="1"]').length === plan.passthroughBoxesInQam.length;
          if (!ptDomIntact) {
            if (plan.clipPathCss !== "none") {
              setStylePropIfChanged(qamDoc.documentElement, "--kb-qam-aperture-clip", plan.clipPathCss);
            } else {
              removeStylePropIfPresent(qamDoc.documentElement, "--kb-qam-aperture-clip");
            }
            this.syncQamPassthroughNodes(qamDoc, plan.passthroughBoxesInQam);
            this.qamApertureCache.set(qamDoc, {
              clipPathCss: plan.clipPathCss,
              passthroughSig: ptSig,
              passthroughCount: plan.passthroughBoxesInQam.length,
            });
          }
        }
      } else if (qamDoc && qamDoc !== doc) {
        const prevAp = this.qamApertureCache.get(qamDoc);
        if (prevAp !== undefined || qamDoc.documentElement?.style?.getPropertyValue("--kb-qam-aperture-clip")) {
          this.clearQamApertureDom(qamDoc);
        }
      }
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
    precheckedPanelVisible?: boolean,
  ): void {
    const kbNode = this.findKeyboardStateNode(kbRoot);
    const navTree = asRec(kbNode?.m_keyboardNavRef?.current?.NavTree?.());
    const vkm = asRec(inst?.VirtualKeyboardManager);
    const vkmShowing = isSteamVkmShowing(vkm);
    const panelVis =
      precheckedPanelVisible !== undefined ? precheckedPanelVisible : this.isPanelActuallyVisible(doc, panel);
    const kbVisible = vkmShowing && panelVis;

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
      toggleAttr(kbRoot, "data-kb-no-focus", false);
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

    toggleAttr(kbRoot, "data-kb-no-focus", true);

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
        const isUp = ev.type === "vgp_onbuttonup";
        const showingNow = isKeyboardCurrentlyShowing();
        const symCtrl = this.symPanels.get(panel);
        if (symCtrl && (showingNow || isUp) && symCtrl.handleDocVgpEvent(ev)) {
          return;
        }
        if (!showingNow) return;
        const target = ev.target as Node | null;
        if (target && panel.contains(target)) return;
        const detail = asRec((ev as CustomEvent).detail);
        const rawSrc = typeof detail?.source === "number" ? detail.source : undefined;
        if (rawSrc === 5 || rawSrc === 6) return;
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
            const symCtrl = this.symPanels.get(panel);
            if (
              symCtrl &&
              (isKeyboardCurrentlyShowing() || !isDown) &&
              symCtrl.handleGamepadButton(btn, isDown, isRepeat, norm.sourceType, norm.controllerIndex)
            ) {
              return;
            }
            if (norm.sourceType !== 5 && norm.sourceType !== 6) {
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

  private getSpStampOptions(kbRoot: HTMLElement): ShuangpinStampOptions {
    return {
      active: kbRoot.getAttribute("data-kb-sp-hints") === "1",
      scheme: this.shuangpinScheme,
      compact: kbRoot.getAttribute("data-kb-sp-compact") === "1",
    };
  }

  private reconcileKeyboardStructureAndHooks(
    kbRoot: HTMLElement,
    panel: HTMLElement,
    inst?: Record<string, any>,
    doc?: Document,
    stampDom = true,
    installInputHooks = true,
  ): void {
    if (!stampDom) {
      collapseOskImeExpanded(panel);
      this.imeExpandBridgeCleanups.get(panel)?.();
      this.imeExpandBridgeCleanups.delete(panel);
      this.panelObservers.get(panel)?.disconnect();
      this.panelObservers.delete(panel);
      unstampKeyboardStructure(panel);
      panel.removeAttribute("data-kb-osk-panel");
      panel.removeAttribute("data-kb-sym-open");
      panel.removeAttribute("data-kb-sym-page");
    } else {
      stampKeyboardStructure(panel, this.getSpStampOptions(kbRoot));
      if (panel.getAttribute("data-kb-ime-expanded") === "1" && panel.getAttribute("data-kb-has-ime") !== "1") {
        collapseOskImeExpanded(panel);
      }
    }

    if (stampDom && !this.panelObservers.has(panel) && typeof MutationObserver !== "undefined") {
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
      let lastExpandedCandSig = "";
      const computeImeCandSig = (row: HTMLElement | null): string => {
        if (!row) return "";
        const cells =
          typeof row.querySelectorAll === "function"
            ? row.querySelectorAll('[data-kb-ime-cell="1"]')
            : [];
        if (!cells || cells.length === 0) return "";
        let sig = `${cells.length}:`;
        for (let i = 0; i < cells.length; i++) {
          sig += `${cells[i].textContent || ""}\x1f`;
        }
        return sig;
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
              stampKeyButton(target, -1, this.getSpStampOptions(kbRoot));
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
          stampKeyboardStructure(panel, this.getSpStampOptions(kbRoot));
          const liveInstForSym = inst ?? asRec(this.findKeyboardStateNode(kbRoot)?.props?.VirtualKeyboardManager)?.m_Instance;
          const liveVisibleNow = this.isKeyboardLiveVisible(liveInstForSym, doc ?? panel.ownerDocument, kbRoot, panel);
          this.symPanels.get(panel)?.syncHostState(liveVisibleNow, panel.getAttribute("data-kb-std-layout") === "1");
          if (panel.getAttribute("data-kb-ime-expanded") === "1" && panel.getAttribute("data-kb-has-ime") !== "1") {
            collapseOskImeExpanded(panel);
            lastExpandedCandSig = "";
          } else {
            const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
            if (imeRow) {
              if (panel.getAttribute("data-kb-ime-expanded") === "1") {
                const nextSig = computeImeCandSig(imeRow);
                if (lastExpandedCandSig && nextSig !== lastExpandedCandSig) {
                  imeRow.scrollTop = 0;
                }
                lastExpandedCandSig = nextSig;
              } else {
                lastExpandedCandSig = "";
                imeRow.scrollLeft = 0;
              }
            } else {
              lastExpandedCandSig = "";
            }
          }
          const liveKb = this.findKeyboardStateNode(kbRoot);
          if (liveKb) {
            this.patchedKbNodes.get(liveKb)?.invalidateAndReprojectPads?.();
          }
          const ownerDoc = doc ?? panel.ownerDocument;
          if (ownerDoc && kbRoot.getAttribute("data-kb-floating") === "1") {
            const liveInst = inst ?? asRec(liveKb?.props?.VirtualKeyboardManager)?.m_Instance;
            this.reconcileAdaptiveQamLift(liveInst, ownerDoc, panel, true);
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

    if (stampDom) {
      const anyPadActive = Boolean(
        kbNode.m_leftTrackpad?.active ||
        kbNode.m_rightTrackpad?.active ||
        kbNode.state?.bLeftTrackpadActive ||
        kbNode.state?.bRightTrackpadActive,
      );
      toggleAttr(panel, "data-kb-pad-active", anyPadActive);
    }

    if ((!installInputHooks || this.safetyFuse.isTripped()) && this.patchedKbNodes.has(kbNode)) {
      const rec = this.patchedKbNodes.get(kbNode)!;
      rec.unsubSoftTrigger?.();
      rec.softTriggerArb?.detach();
      rec.analogInterceptor?.uninstall();
      if (rec.origHover && kbNode.OnTrackpadHover) kbNode.OnTrackpadHover = rec.origHover;
      if (rec.origAnalog && kbNode.OnTrackpadAnalogInternal) kbNode.OnTrackpadAnalogInternal = rec.origAnalog;
      if (rec.origTypeKeyInternal && kbNode.TypeKeyInternal) kbNode.TypeKeyInternal = rec.origTypeKeyInternal;
      unregisterTrackpadSub(rec.unsubTpTouchReset);
      this.patchedKbNodes.delete(kbNode);
      return;
    }
    if (!installInputHooks) return;

    if (!this.patchedKbNodes.has(kbNode)) {
      const origHover = typeof kbNode.OnTrackpadHover === "function" ? kbNode.OnTrackpadHover : undefined;
      const origAnalog =
        typeof kbNode.OnTrackpadAnalogInternal === "function" ? kbNode.OnTrackpadAnalogInternal : undefined;
      const origTypeKeyInternal =
        typeof kbNode.TypeKeyInternal === "function" ? kbNode.TypeKeyInternal : undefined;

      if (origTypeKeyInternal) {
        kbNode.TypeKeyInternal = (...args: any[]) => {
          if (!this.disposed && !this.safetyFuse.isTripped() && this.cfg.enabled) {
            const keyArg = args[0];
            const strKey =
              typeof keyArg === "string"
                ? keyArg
                : typeof keyArg?.strKey === "string"
                  ? keyArg.strKey
                  : "";
            const livePanel = (kbNode.m_keyboardDiv as HTMLElement | undefined) ?? panel;
            if (strKey === "IME_LUT_Up" || strKey === "IME_LUT_Down") {
              if (livePanel?.getAttribute?.("data-kb-ime-expanded") === "1") {
                const imeRow = livePanel.querySelector?.<HTMLElement>(".Row_IME");
                if (imeRow) imeRow.scrollTop = 0;
              }
            } else if (strKey.startsWith("IME_LUT_Select_")) {
              const slot = Number.parseInt(strKey.slice(15), 10);
              if (Number.isInteger(slot) && slot >= 0 && slot <= 255) {
                const imeCtx = kbNode.context ?? kbNode.m_imeContext;
                if (slot >= 5 && typeof imeCtx?.process_key_event === "function") {
                  imeCtx.process_key_event(KEY_KB_LUT_SELECT_BASE + slot, 0, 0);
                  if (livePanel?.getAttribute?.("data-kb-ime-expanded") === "1") {
                    setOskImeExpanded(livePanel, false, { notify: false });
                  }
                  return;
                }
                const ret = origTypeKeyInternal.apply(kbNode, args);
                if (livePanel?.getAttribute?.("data-kb-ime-expanded") === "1") {
                  setOskImeExpanded(livePanel, false, { notify: false });
                }
                return ret;
              }
            }
          }
          return origTypeKeyInternal.apply(kbNode, args);
        };
      }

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
        unsubSoftTrigger = subscribeSoftTrigger(
          (side, down) => {
            softTriggerArb?.handleSoftTrigger(side, down);
          },
          this,
        );
      }

      this.patchedKbNodes.set(kbNode, {
        origHover,
        origAnalog,
        origTypeKeyInternal,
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

    const wantFloating = Boolean(this.stateReady && this.cfg.enabled && this.cfg.floating);
    const wantVkmHook = Boolean(
      this.stateReady && this.cfg.enabled && (this.cfg.floating || (this.cfg.trackpadTriggerSoftPullPct ?? 35) < 92),
    );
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
        // DockedFullWidthAlwaysLiftsActiveSurface invariant: reset modal flag when leaving floating mode
        // so #MainNavMenu-Rest and QAM immediately resume stock SteamOS full-width viewport lift!
        if (vkm.m_bIsVirtualKeyboardModal?.Value === true) {
          vkm.m_bIsVirtualKeyboardModal?.Set?.(false);
        }
        try {
          const storeBrowser = inst.m_StoreBrowser?.GetBrowser?.();
          if (storeBrowser && typeof storeBrowser.SetWindowStackingOrder === "function") {
            storeBrowser.SetWindowStackingOrder(1);
          }
        } catch {
          /* ignore */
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

  private ensureDocStyle(doc: Document, active: boolean): void {
    const existing = doc.querySelector<HTMLStyleElement>('style[data-kb-osk-appearance="1"]');
    if (!active) {
      existing?.remove();
      return;
    }
    const css = buildOskStyleSheetText();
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


  private ensureCompactSymbolPanel(
    inst: Record<string, any> | undefined,
    doc: Document,
    kbRoot: HTMLElement,
    panel: HTMLElement,
    wantCompactSym: boolean,
    keyboardVisible: boolean,
  ): void {
    const existing = this.symPanels.get(panel);
    if (!wantCompactSym) {
      if (existing) {
        existing.dispose();
        this.symPanels.delete(panel);
      }
      kbRoot.removeAttribute("data-kb-sym-open");
      panel.removeAttribute("data-kb-sym-open");
      panel.removeAttribute("data-kb-sym-page");
      return;
    }
    let sym = existing;
    if (!sym) {
      sym = mountCompactSymbolPanel({
        doc,
        kbRoot,
        panel,
        getCommitContext: () => {
          const liveKb = this.findKeyboardStateNode(kbRoot);
          const liveVkm = asRec(inst?.VirtualKeyboardManager) ?? asRec(liveKb?.props?.VirtualKeyboardManager);
          const win = doc.defaultView as Record<string, any> | null;
          return {
            panel,
            doc,
            vkm: liveVkm,
            kbNode: liveKb,
            clearComposition: async (expectedToken?: string | import("../backend.ts").IbusClearCompositionOptions) => {
              const liveApp = this.app ?? getAppearanceRuntimeApp(this);
              if (!liveApp) return { ok: false, delivery: "not_executed" as const };
              try {
                return await liveApp.runRpc((rpc) => rpc.ibusClearComposition(expectedToken));
              } catch (err) {
                return {
                  ok: false,
                  delivery: "unknown_after_send" as const,
                  error: err instanceof Error ? err.message : String(err),
                };
              }
            },
            commitViaIbus: async (text: string) => {
              const liveApp = this.app ?? getAppearanceRuntimeApp(this);
              if (!liveApp) return { ok: false, delivery: "not_executed" as const };
              try {
                return await liveApp.runRpc((rpc) => rpc.ibusCommitText(text));
              } catch (err) {
                return {
                  ok: false,
                  delivery: "unknown_after_send" as const,
                  error: err instanceof Error ? err.message : String(err),
                };
              }
            },
            getSteamInput: () =>
              win?.SteamClient?.Input ??
              (typeof window !== "undefined" ? (window as any).SteamClient?.Input : undefined),
          };
        },
        isHostLiveVisible: () => this.isKeyboardLiveVisible(inst, doc, kbRoot, panel),
        onLayoutChanged: () => {
          const liveKb = this.findKeyboardStateNode(kbRoot);
          if (liveKb) {
            this.patchedKbNodes.get(liveKb)?.invalidateAndReprojectPads?.();
          }
        },
      });
      this.symPanels.set(panel, sym);
    }
    sym.syncHostState(keyboardVisible, panel.getAttribute("data-kb-std-layout") === "1");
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
      kbRoot.removeAttribute("data-kb-resize-mode");
      this.dragCleanups.get(panel)?.();
      this.dragCleanups.delete(panel);
      existing?.remove();
      for (const rn of Array.from(panel.querySelectorAll('[data-kb-injected="resize"]'))) rn.remove();
      return;
    }
    if (existing) return;

    const bar = doc.createElement("div");
    bar.className = "kb-osk-dragbar";
    bar.setAttribute("data-kb-injected", "dragbar");
    bar.setAttribute("role", "separator");
    bar.setAttribute("aria-label", "Drag Floating Keyboard");

    const resizeBtn = doc.createElement("div");
    resizeBtn.className = "kb-osk-resize-btn";
    resizeBtn.setAttribute("role", "button");
    resizeBtn.setAttribute("aria-label", "Resize Floating Keyboard");
    resizeBtn.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10.5 3.5H12.5V5.5M5.5 12.5H3.5V10.5M12.2 3.8L9.2 6.8M3.8 12.2L6.8 9.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    bar.appendChild(resizeBtn);
    panel.appendChild(bar);

    const makeCornerHandle = (corner: OskResizeCorner): HTMLElement => {
      const h = doc.createElement("div");
      h.className = `kb-osk-resize-handle is-${corner}`;
      h.setAttribute("data-kb-injected", "resize");
      h.setAttribute("data-kb-corner", corner);
      h.setAttribute("role", "button");
      h.setAttribute("aria-label", corner === "bl" ? "Resize Bottom Left" : "Resize Bottom Right");
      h.innerHTML =
        corner === "bl"
          ? '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 6.5V12.5H9.5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>'
          : '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M12.5 6.5V12.5H6.5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      panel.appendChild(h);
      return h;
    };
    const handleBl = makeCornerHandle("bl");
    const handleBr = makeCornerHandle("br");

    const resizeHud = doc.createElement("div");
    resizeHud.className = "kb-osk-resize-hud";
    resizeHud.setAttribute("data-kb-injected", "resize");
    resizeHud.setAttribute("aria-hidden", "true");
    panel.appendChild(resizeHud);

    const win = doc.defaultView;
    if (!win) return;

    let resizeIdleTimer = 0;
    let activeCornerResize:
      | {
          corner: OskResizeCorner;
          modality: "touch" | "mouse";
          pointerId: number | null;
          touchIdentifier: number | null;
          startClientX: number;
          startClientY: number;
          latestClientX: number;
          latestClientY: number;
          vw: number;
          vh: number;
          startLeft: number;
          startTop: number;
          startBodyTop: number;
          startWidth: number;
          startWidthPct: number;
          startKeyHeightPx: number;
          imeExtraH: number;
          rafId: number;
        }
      | undefined;
    const clearResizeIdleTimer = () => {
      if (resizeIdleTimer) {
        win.clearTimeout(resizeIdleTimer);
        resizeIdleTimer = 0;
      }
    };
    const updateResizeHudText = (wPct = this.cfg.widthPct, kH = this.cfg.keyHeightPx) => {
      resizeHud.textContent = `${wPct}% · ${kH}px`;
    };
    const setResizeMode = (next: boolean) => {
      clearResizeIdleTimer();
      if (!next) {
        kbRoot.removeAttribute("data-kb-resize-mode");
        this.reconcileAdaptiveQamLift(inst, doc, panel, false);
        return;
      }
      updateResizeHudText();
      kbRoot.setAttribute("data-kb-resize-mode", "1");
      this.reconcileAdaptiveQamLift(inst, doc, panel, false);
      resizeIdleTimer = win.setTimeout(() => {
        if (!activeCornerResize) setResizeMode(false);
      }, 2200);
    };

    let lastTouchEventAt = 0;
    let dragState:
      | {
          modality: "touch" | "mouse";
          touchPointerId: number | null;
          touchIdentifier: number | null;
          moved: boolean;
          vw: number;
          vh: number;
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

    const beginDrag = (
      clientX: number,
      clientY: number,
      modality: "touch" | "mouse",
      touchPointerId: number | null,
      touchIdentifier: number | null,
      ev: Event,
    ) => {
      ev.preventDefault();
      ev.stopPropagation();
      const rect = panel.getBoundingClientRect();
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      const sw = rect.width || panel.offsetWidth || 460;
      const sh = rect.height || panel.offsetHeight || 214;
      const imeExtraH = measureOskImeExtraHeight(panel, this.cfg);
      const keysBodyH = Math.max(120, sh - imeExtraH);

      const topSafeBodyY = vh >= 480 ? STEAM_TOP_STATUS_BAR_PX + 4 : 8;
      const minPanelFloor = vh >= 480
        ? Math.max(4, topSafeBodyY - imeExtraH)
        : (this.cfg.dragBarEnabled ? 22 : 4);
      const minX = Math.min(8, Math.max(0, (vw - sw) * 0.5));
      const maxX = Math.max(minX, vw - sw - 8);
      const minY = Math.min(minPanelFloor, Math.max(4, vh - sh - 8));
      const maxY = Math.max(minY, vh - sh - 8);
      const bodyMinY = Math.min(topSafeBodyY, Math.max(0, vh - keysBodyH - 8));
      const bodyMaxY = Math.max(bodyMinY, vh - keysBodyH - 8);

      const curLeft = Math.round(rect.left);
      const curTop = Math.round(rect.top);
      panel.style.setProperty("left", `${curLeft}px`, "important");
      panel.style.setProperty("top", `${curTop}px`, "important");
      panel.style.setProperty("transform", "translate3d(0px, 0px, 0px)", "important");
      kbRoot.setAttribute("data-kb-dragging", "1");
      kbRoot.setAttribute("data-kb-pos-dragging", "1");
      bar.classList.add("is-dragging");

      dragState = {
        modality,
        touchPointerId,
        touchIdentifier,
        moved: false,
        vw,
        vh,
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
      };
      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
    };

    const flushDragFrame = () => {
      if (!dragState || !dragState.moved) return;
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

      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
    };

    const moveDrag = (clientX: number, clientY: number, ev: Event) => {
      if (!dragState) return;
      if (
        dragState.modality === "mouse" &&
        isGamescopeCursorParkWarp(
          clientX,
          clientY,
          dragState.latestClientX,
          dragState.latestClientY,
          dragState.vw,
          dragState.vh,
        )
      ) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      if (!dragState.moved) {
        if (Math.hypot(clientX - dragState.startClientX, clientY - dragState.startClientY) < DRAGBAR_TAP_DEADZONE_PX) {
          return;
        }
        dragState.moved = true;
      }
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
        kbRoot.removeAttribute("data-kb-pos-dragging");
        return;
      }
      if (dragState.rafId) {
        win.cancelAnimationFrame(dragState.rafId);
        dragState.rafId = 0;
      }
      const st = dragState;
      dragState = undefined;
      kbRoot.removeAttribute("data-kb-dragging");
      kbRoot.removeAttribute("data-kb-pos-dragging");

      if (!st.moved) {
        panel.style.removeProperty("transform");
        this.reconcileAdaptiveQamLift(inst, doc, panel, true);
        return;
      }

      const { nextLeft, nextTop, normX, normY } = computeClampedFromPointer(st, st.latestClientX, st.latestClientY);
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

    const onPointerDown = (e: PointerEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(".kb-osk-resize-btn")) return;
      if (e.pointerType !== "mouse") {
        lastTouchEventAt = nowMs();
        try {
          bar.setPointerCapture?.(e.pointerId);
        } catch {
          /* ignore synthetic touch pointerId */
        }
        if (dragState) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        beginDrag(e.clientX, e.clientY, "touch", e.pointerId, null, e);
        return;
      }
      if (e.button !== 0 || nowMs() - lastTouchEventAt < 650) return;
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      if (e.clientX >= vw - 3 && e.clientY >= vh - 3) return;
      if (dragState) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      beginDrag(e.clientX, e.clientY, "mouse", null, null, e);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!dragState) return;
      if (dragState.modality === "touch") {
        if (e.pointerType === "mouse") return;
        if (dragState.touchPointerId !== null && e.pointerId !== dragState.touchPointerId) return;
        lastTouchEventAt = nowMs();
        moveDrag(e.clientX, e.clientY, e);
        return;
      }
      if (e.pointerType !== "mouse") return;
      moveDrag(e.clientX, e.clientY, e);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!dragState) return;
      if (dragState.modality === "touch") {
        if (e.pointerType === "mouse") return;
        if (dragState.touchPointerId !== null && e.pointerId !== dragState.touchPointerId) return;
        lastTouchEventAt = nowMs();
        endDrag();
        return;
      }
      if (e.pointerType !== "mouse") return;
      endDrag();
    };

    const onTouchStart = (e: TouchEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(".kb-osk-resize-btn")) return;
      lastTouchEventAt = nowMs();
      if (dragState) {
        if (dragState.modality === "touch" && dragState.touchIdentifier === null && e.touches.length >= 1) {
          dragState.touchIdentifier = e.touches[0].identifier;
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.touches.length === 1) {
        const t = e.touches[0];
        beginDrag(t.clientX, t.clientY, "touch", null, t.identifier, e);
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      lastTouchEventAt = nowMs();
      if (!dragState || dragState.modality !== "touch") return;
      const t =
        dragState.touchIdentifier !== null
          ? Array.from(e.touches).find((item) => item.identifier === dragState?.touchIdentifier)
          : e.touches[0];
      if (t) moveDrag(t.clientX, t.clientY, e);
    };
    const onTouchEnd = (e: TouchEvent) => {
      lastTouchEventAt = nowMs();
      if (!dragState || dragState.modality !== "touch") return;
      if (
        dragState.touchIdentifier !== null
          ? !Array.from(e.touches).some((item) => item.identifier === dragState?.touchIdentifier)
          : e.touches.length === 0
      ) {
        endDrag();
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.(".kb-osk-resize-btn")) return;
      if (nowMs() - lastTouchEventAt < 650) return;
      if (dragState) {
        if (dragState.modality === "mouse") {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.button !== 0) return;
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      if (e.clientX >= vw - 3 && e.clientY >= vh - 3) return;
      beginDrag(e.clientX, e.clientY, "mouse", null, null, e);
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!dragState || dragState.modality !== "mouse") return;
      if (nowMs() - lastTouchEventAt < 650) return;
      moveDrag(e.clientX, e.clientY, e);
    };
    const onMouseUp = () => {
      if (!dragState || dragState.modality !== "mouse") return;
      if (nowMs() - lastTouchEventAt < 650) return;
      endDrag();
    };

    let lastResizeBtnToggleAt = 0;
    const onResizeBtnTap = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const t = nowMs();
      if (t - lastResizeBtnToggleAt < 180) return;
      lastResizeBtnToggleAt = t;
      setResizeMode(kbRoot.getAttribute("data-kb-resize-mode") !== "1");
    };
    resizeBtn.addEventListener("pointerdown", onResizeBtnTap, { capture: true });
    resizeBtn.addEventListener("touchstart", onResizeBtnTap, { capture: true, passive: false });
    resizeBtn.addEventListener("mousedown", onResizeBtnTap, { capture: true });

    const computeCurrentCornerStep = (st: NonNullable<typeof activeCornerResize>) =>
      computeCornerResizeStep({
        corner: st.corner,
        viewportWidth: st.vw,
        viewportHeight: st.vh,
        startLeft: st.startLeft,
        startBodyTop: st.startBodyTop,
        startWidth: st.startWidth,
        startWidthPct: st.startWidthPct,
        startKeyHeightPx: st.startKeyHeightPx,
        dx: st.latestClientX - st.startClientX,
        dy: st.latestClientY - st.startClientY,
        keyGapPx: this.cfg.keyGapPx,
        compactLayout: this.cfg.compactLayout,
        topSafeBodyY: st.vh >= 480 ? STEAM_TOP_STATUS_BAR_PX + 4 : 8,
      });

    const applyLiveCornerStepToDom = (st: NonNullable<typeof activeCornerResize>) => {
      const step = computeCurrentCornerStep(st);
      const margin = 8;
      let effKeyH = step.keyHeightPx;
      const calcResizeStdBodyH = (kh: number) =>
        `${Number(((this.cfg.compactLayout ? kh * 0.96 : kh) + 4 * kh + 5 * this.cfg.keyGapPx + 11).toFixed(2))}px`;
      setStylePropIfChanged(kbRoot, "--kb-key-height", `${effKeyH}px`);
      setStylePropIfChanged(kbRoot, "--kb-std-body-height", calcResizeStdBodyH(effKeyH));
      setStylePropIfChanged(panel, "width", `${step.targetWidth}px`, "important");
      setStylePropIfChanged(panel, "transform", "none", "important");
      const spanRatio = computeTrackpadSpanRatio(step.targetWidth, st.vw);
      setStylePropIfChanged(kbRoot, "--kb-pad-span-pct", `${Number((spanRatio * 100).toFixed(2))}%`);

      let actualHeight = panel.offsetHeight || step.keysBodyHeight + st.imeExtraH;
      let liveImeExtraH = measureOskImeExtraHeight(panel, this.cfg);
      while (effKeyH > 30 && st.startBodyTop + Math.max(120, actualHeight - liveImeExtraH) > st.vh - margin) {
        effKeyH -= 1;
        setStylePropIfChanged(kbRoot, "--kb-key-height", `${effKeyH}px`);
        setStylePropIfChanged(kbRoot, "--kb-std-body-height", calcResizeStdBodyH(effKeyH));
        actualHeight = panel.offsetHeight || step.keysBodyHeight + st.imeExtraH;
        liveImeExtraH = measureOskImeExtraHeight(panel, this.cfg);
      }

      const liveKeysBodyH = Math.max(120, actualHeight - liveImeExtraH);
      const ph = Math.max(120, Math.min(st.vh - margin * 2, liveKeysBodyH));
      const minX = Math.min(margin, Math.max(0, (st.vw - step.targetWidth) * 0.5));
      const maxX = Math.max(minX, st.vw - step.targetWidth - margin);
      const topSafeY = st.vh >= 480 ? Math.max(margin, STEAM_TOP_STATUS_BAR_PX + 4) : Math.max(margin, 8);
      const bodyMinY = Math.min(topSafeY, Math.max(0, st.vh - ph - margin));
      const bodyMaxY = Math.max(bodyMinY, st.vh - ph - margin);
      const clampedBodyTop = Math.round(Math.max(bodyMinY, Math.min(bodyMaxY, st.startBodyTop)));
      const topFloor = this.cfg.dragBarEnabled ? 22 : 4;
      const stableTop = Math.max(
        topFloor,
        Math.min(Math.max(topFloor, st.vh - actualHeight - 4), clampedBodyTop - liveImeExtraH),
      );
      const liveCustomX =
        maxX <= minX ? 0.5 : Number(Math.max(0, Math.min(1, (step.left - minX) / Math.max(1, maxX - minX))).toFixed(4));
      const liveCustomY =
        bodyMaxY <= bodyMinY
          ? 0.96
          : Number(Math.max(0, Math.min(1, (clampedBodyTop - bodyMinY) / Math.max(1, bodyMaxY - bodyMinY))).toFixed(4));

      panel.style.setProperty("left", `${step.left}px`, "important");
      panel.style.setProperty("top", `${stableTop}px`, "important");
      updateResizeHudText(step.widthPct, effKeyH);

      return {
        ...step,
        keyHeightPx: effKeyH,
        customX: liveCustomX,
        customY: liveCustomY,
        stableTop,
      };
    };

    const flushCornerResizeFrame = () => {
      if (!activeCornerResize) return;
      activeCornerResize.rafId = 0;
      const applied = applyLiveCornerStepToDom(activeCornerResize);
      this.cfg.widthPct = applied.widthPct;
      this.cfg.scale = applied.scale;
      this.cfg.keyHeightPx = applied.keyHeightPx;
      this.cfg.anchor = "custom";
      this.cfg.layoutPreset = "custom";
      this.cfg.customX = applied.customX;
      this.cfg.customY = applied.customY;
      this.liveCustomPos = { x: applied.customX, y: applied.customY };
      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
    };

    const beginCornerResize = (
      corner: OskResizeCorner,
      clientX: number,
      clientY: number,
      modality: "touch" | "mouse",
      pointerId: number | null,
      touchIdentifier: number | null,
      ev: Event,
    ) => {
      if (kbRoot.getAttribute("data-kb-resize-mode") !== "1") return;
      ev.preventDefault();
      ev.stopPropagation();
      clearResizeIdleTimer();
      const rect = panel.getBoundingClientRect();
      const vw = win.innerWidth || 854;
      const vh = win.innerHeight || 534;
      const sw = Math.round(rect.width || panel.offsetWidth || 460);
      const imeExtraH = measureOskImeExtraHeight(panel, this.cfg);
      const startLeft = Math.round(rect.left);
      const startTop = Math.round(rect.top);
      const startBodyTop = startTop + imeExtraH;
      kbRoot.removeAttribute("data-kb-pos-dragging");
      kbRoot.setAttribute("data-kb-dragging", "1");
      panel.style.setProperty("left", `${startLeft}px`, "important");
      panel.style.setProperty("top", `${startTop}px`, "important");
      panel.style.setProperty("transform", "none", "important");
      activeCornerResize = {
        corner,
        modality,
        pointerId,
        touchIdentifier,
        startClientX: clientX,
        startClientY: clientY,
        latestClientX: clientX,
        latestClientY: clientY,
        vw,
        vh,
        startLeft,
        startTop,
        startBodyTop,
        startWidth: sw,
        startWidthPct: this.cfg.widthPct,
        startKeyHeightPx: this.cfg.keyHeightPx,
        imeExtraH,
        rafId: 0,
      };
      this.reconcileAdaptiveQamLift(inst, doc, panel, true);
    };

    const moveCornerResize = (clientX: number, clientY: number, ev: Event) => {
      if (!activeCornerResize) return;
      if (
        activeCornerResize.modality === "mouse" &&
        isGamescopeCursorParkWarp(
          clientX,
          clientY,
          activeCornerResize.latestClientX,
          activeCornerResize.latestClientY,
          activeCornerResize.vw,
          activeCornerResize.vh,
        )
      ) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      activeCornerResize.latestClientX = clientX;
      activeCornerResize.latestClientY = clientY;
      if (!activeCornerResize.rafId) {
        activeCornerResize.rafId = win.requestAnimationFrame(flushCornerResizeFrame);
      }
    };

    const endCornerResize = () => {
      if (!activeCornerResize) return;
      if (activeCornerResize.rafId) {
        win.cancelAnimationFrame(activeCornerResize.rafId);
        activeCornerResize.rafId = 0;
      }
      const st = activeCornerResize;
      activeCornerResize = undefined;
      const applied = applyLiveCornerStepToDom(st);
      kbRoot.removeAttribute("data-kb-dragging");
      panel.style.removeProperty("transform");
      this.cfg.widthPct = applied.widthPct;
      this.cfg.scale = applied.scale;
      this.cfg.keyHeightPx = applied.keyHeightPx;
      this.cfg.anchor = "custom";
      this.cfg.layoutPreset = "custom";
      this.cfg.customX = applied.customX;
      this.cfg.customY = applied.customY;
      this.liveCustomPos = undefined;

      this.reconcileAll();
      triggerKeyboardGeometryScan();
      this.schedulePersist({
        widthPct: applied.widthPct,
        scale: applied.scale,
        keyHeightPx: applied.keyHeightPx,
        anchor: "custom",
        layoutPreset: "custom",
        customX: applied.customX,
        customY: applied.customY,
      });
      setResizeMode(true);
    };

    const bindCornerEvents = (handleEl: HTMLElement, corner: OskResizeCorner) => {
      const onHPointerDown = (e: PointerEvent) => {
        if (e.pointerType !== "mouse") {
          lastTouchEventAt = nowMs();
          try {
            handleEl.setPointerCapture?.(e.pointerId);
          } catch {
            /* ignore synthetic pointerId */
          }
          if (activeCornerResize) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          beginCornerResize(corner, e.clientX, e.clientY, "touch", e.pointerId, null, e);
          return;
        }
        if (e.button !== 0 || nowMs() - lastTouchEventAt < 650) return;
        const vw = win.innerWidth || 854;
        const vh = win.innerHeight || 534;
        if (e.clientX >= vw - 3 && e.clientY >= vh - 3) return;
        if (activeCornerResize) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        try {
          handleEl.setPointerCapture?.(e.pointerId);
        } catch {
          /* ignore synthetic pointerId */
        }
        beginCornerResize(corner, e.clientX, e.clientY, "mouse", e.pointerId, null, e);
      };
      const onHTouchStart = (e: TouchEvent) => {
        lastTouchEventAt = nowMs();
        if (activeCornerResize) {
          if (activeCornerResize.modality === "touch" && activeCornerResize.touchIdentifier === null && e.touches.length >= 1) {
            activeCornerResize.touchIdentifier = e.touches[0].identifier;
          }
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (e.touches.length === 1) {
          beginCornerResize(corner, e.touches[0].clientX, e.touches[0].clientY, "touch", null, e.touches[0].identifier, e);
        }
      };
      const onHMouseDown = (e: MouseEvent) => {
        if (nowMs() - lastTouchEventAt < 650 || e.button !== 0) return;
        if (activeCornerResize) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const vw = win.innerWidth || 854;
        const vh = win.innerHeight || 534;
        if (e.clientX >= vw - 3 && e.clientY >= vh - 3) return;
        beginCornerResize(corner, e.clientX, e.clientY, "mouse", null, null, e);
      };
      handleEl.addEventListener("pointerdown", onHPointerDown, { capture: true });
      handleEl.addEventListener("touchstart", onHTouchStart, { capture: true, passive: false });
      handleEl.addEventListener("mousedown", onHMouseDown, { capture: true });
      return () => {
        handleEl.removeEventListener("pointerdown", onHPointerDown, true);
        handleEl.removeEventListener("touchstart", onHTouchStart, true);
        handleEl.removeEventListener("mousedown", onHMouseDown, true);
      };
    };
    const unbindBl = bindCornerEvents(handleBl, "bl");
    const unbindBr = bindCornerEvents(handleBr, "br");

    const onWinResizePointerMove = (e: PointerEvent) => {
      if (!activeCornerResize) return;
      if (activeCornerResize.modality === "touch") {
        if (e.pointerType === "mouse") return;
        if (activeCornerResize.pointerId !== null && e.pointerId !== activeCornerResize.pointerId) return;
        lastTouchEventAt = nowMs();
        moveCornerResize(e.clientX, e.clientY, e);
        return;
      }
      if (e.pointerType !== "mouse") return;
      if (activeCornerResize.pointerId !== null && e.pointerId !== activeCornerResize.pointerId) return;
      moveCornerResize(e.clientX, e.clientY, e);
    };
    const onWinResizePointerUp = (e: PointerEvent) => {
      if (!activeCornerResize) return;
      if (activeCornerResize.modality === "touch") {
        if (e.pointerType === "mouse") return;
        if (activeCornerResize.pointerId !== null && e.pointerId !== activeCornerResize.pointerId) return;
        lastTouchEventAt = nowMs();
        endCornerResize();
        return;
      }
      if (e.pointerType !== "mouse") return;
      if (activeCornerResize.pointerId !== null && e.pointerId !== activeCornerResize.pointerId) return;
      endCornerResize();
    };
    const onWinResizeTouchMove = (e: TouchEvent) => {
      lastTouchEventAt = nowMs();
      if (!activeCornerResize || activeCornerResize.modality !== "touch") return;
      const t =
        activeCornerResize.touchIdentifier !== null
          ? Array.from(e.touches).find((item) => item.identifier === activeCornerResize?.touchIdentifier)
          : e.touches[0];
      if (t) moveCornerResize(t.clientX, t.clientY, e);
    };
    const onWinResizeTouchEnd = (e: TouchEvent) => {
      lastTouchEventAt = nowMs();
      if (!activeCornerResize || activeCornerResize.modality !== "touch") return;
      if (
        activeCornerResize.touchIdentifier !== null
          ? !Array.from(e.touches).some((item) => item.identifier === activeCornerResize?.touchIdentifier)
          : e.touches.length === 0
      ) {
        endCornerResize();
      }
    };
    const onWinResizeMouseMove = (e: MouseEvent) => {
      if (!activeCornerResize || activeCornerResize.modality !== "mouse") return;
      if (nowMs() - lastTouchEventAt < 650) return;
      moveCornerResize(e.clientX, e.clientY, e);
    };
    const onWinResizeMouseUp = () => {
      if (!activeCornerResize || activeCornerResize.modality !== "mouse") return;
      if (nowMs() - lastTouchEventAt < 650) return;
      endCornerResize();
    };

    // While unlocked in resize mode, tap on keycaps or outside panel cleanly locks back to typing without misfiring keys/swipes
    const onPanelShieldCapture = (e: Event) => {
      if (kbRoot.getAttribute("data-kb-resize-mode") !== "1" || activeCornerResize) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.(".kb-osk-dragbar, .kb-osk-resize-handle")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "pointerdown" || e.type === "touchstart" || e.type === "mousedown") {
        setResizeMode(false);
      }
    };
    const onDocOutsideCapture = (e: Event) => {
      if (kbRoot.getAttribute("data-kb-resize-mode") !== "1" || activeCornerResize) return;
      const target = e.target as Node | null;
      if (target && panel.contains(target)) return;
      setResizeMode(false);
    };

    panel.addEventListener("pointerdown", onPanelShieldCapture, true);
    panel.addEventListener("touchstart", onPanelShieldCapture, { capture: true, passive: false });
    panel.addEventListener("mousedown", onPanelShieldCapture, true);
    panel.addEventListener("click", onPanelShieldCapture, true);
    doc.addEventListener("pointerdown", onDocOutsideCapture, true);
    doc.addEventListener("touchstart", onDocOutsideCapture, true);

    win.addEventListener("pointermove", onWinResizePointerMove, { capture: true });
    win.addEventListener("pointerup", onWinResizePointerUp, true);
    win.addEventListener("pointercancel", onWinResizePointerUp, true);
    win.addEventListener("touchmove", onWinResizeTouchMove, { capture: true, passive: false });
    win.addEventListener("touchend", onWinResizeTouchEnd, true);
    win.addEventListener("touchcancel", onWinResizeTouchEnd, true);
    win.addEventListener("mousemove", onWinResizeMouseMove, true);
    win.addEventListener("mouseup", onWinResizeMouseUp, true);

    bar.addEventListener("pointerdown", onPointerDown, { capture: true });
    win.addEventListener("pointermove", onPointerMove, { capture: true });
    win.addEventListener("pointerup", onPointerUp, true);
    win.addEventListener("pointercancel", onPointerUp, true);
    bar.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
    win.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    win.addEventListener("touchend", onTouchEnd, true);
    win.addEventListener("touchcancel", onTouchEnd, true);
    bar.addEventListener("mousedown", onMouseDown, { capture: true });
    win.addEventListener("mousemove", onMouseMove, true);
    win.addEventListener("mouseup", onMouseUp, true);
    const onWinBlurAll = () => {
      endDrag();
      endCornerResize();
    };
    win.addEventListener("blur", onWinBlurAll);

    this.dragCleanups.set(panel, () => {
      clearResizeIdleTimer();
      if (dragState?.rafId) win.cancelAnimationFrame(dragState.rafId);
      if (activeCornerResize?.rafId) win.cancelAnimationFrame(activeCornerResize.rafId);
      dragState = undefined;
      activeCornerResize = undefined;
      kbRoot.removeAttribute("data-kb-dragging");
      kbRoot.removeAttribute("data-kb-pos-dragging");
      kbRoot.removeAttribute("data-kb-resize-mode");
      unbindBl();
      unbindBr();
      resizeBtn.removeEventListener("pointerdown", onResizeBtnTap, true);
      resizeBtn.removeEventListener("touchstart", onResizeBtnTap, true);
      resizeBtn.removeEventListener("mousedown", onResizeBtnTap, true);
      panel.removeEventListener("pointerdown", onPanelShieldCapture, true);
      panel.removeEventListener("touchstart", onPanelShieldCapture, true);
      panel.removeEventListener("mousedown", onPanelShieldCapture, true);
      panel.removeEventListener("click", onPanelShieldCapture, true);
      doc.removeEventListener("pointerdown", onDocOutsideCapture, true);
      doc.removeEventListener("touchstart", onDocOutsideCapture, true);
      win.removeEventListener("pointermove", onWinResizePointerMove, true);
      win.removeEventListener("pointerup", onWinResizePointerUp, true);
      win.removeEventListener("pointercancel", onWinResizePointerUp, true);
      win.removeEventListener("touchmove", onWinResizeTouchMove, true);
      win.removeEventListener("touchend", onWinResizeTouchEnd, true);
      win.removeEventListener("touchcancel", onWinResizeTouchEnd, true);
      win.removeEventListener("mousemove", onWinResizeMouseMove, true);
      win.removeEventListener("mouseup", onWinResizeMouseUp, true);
      bar.removeEventListener("pointerdown", onPointerDown, true);
      win.removeEventListener("pointermove", onPointerMove, true);
      win.removeEventListener("pointerup", onPointerUp, true);
      win.removeEventListener("pointercancel", onPointerUp, true);
      bar.removeEventListener("touchstart", onTouchStart, true);
      win.removeEventListener("touchmove", onTouchMove, true);
      win.removeEventListener("touchend", onTouchEnd, true);
      win.removeEventListener("touchcancel", onTouchEnd, true);
      bar.removeEventListener("mousedown", onMouseDown, true);
      win.removeEventListener("mousemove", onMouseMove, true);
      win.removeEventListener("mouseup", onMouseUp, true);
      win.removeEventListener("blur", onWinBlurAll);
    });
  }

  private schedulePersist(patch: Partial<AppearanceConfig>): void {
    this.livePatchHoldUntil = nowMs() + 1800;
    if (!this.disposed) {
      (this.app ?? getAppearanceRuntimeApp())?.patchAppearanceLive(patch);
    }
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
      removeStylePropIfPresent(panel, "width");
      removeStylePropIfPresent(panel, "left");
      removeStylePropIfPresent(panel, "top");
      removeStylePropIfPresent(panel, "transform");
      setStylePropIfChanged(kbRoot, "--kb-pad-span-pct", "55%");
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
    setStylePropIfChanged(panel, "width", `${prelim.targetWidth}px`, "important");
    const spanRatio = computeTrackpadSpanRatio(prelim.targetWidth, vw);
    setStylePropIfChanged(kbRoot, "--kb-pad-span-pct", `${Number((spanRatio * 100).toFixed(2))}%`);
    const actualHeight = panel.offsetHeight || 214;
    const imeExtraH = measureOskImeExtraHeight(panel, this.cfg);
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

    const topFloor = this.cfg.dragBarEnabled ? 22 : 4;
    const stableTop = Math.max(topFloor, Math.min(Math.max(topFloor, vh - actualHeight - 4), placedBody.top - imeExtraH));
    setStylePropIfChanged(panel, "left", `${placedBody.left}px`, "important");
    setStylePropIfChanged(panel, "top", `${stableTop}px`, "important");
    removeStylePropIfPresent(panel, "transform");
  }

  private ensureImeExpandedBridge(kbRoot: HTMLElement, panel: HTMLElement): void {
    if (this.imeExpandBridgeCleanups.has(panel)) return;
    const onExpandedChange = (ev: Event) => {
      const expanded = Boolean((ev as CustomEvent<{ expanded?: boolean }>)?.detail?.expanded);
      if (expanded && (this.disposed || this.safetyFuse.isTripped() || !this.cfg.enabled)) {
        return;
      }
      const liveKbNode = this.findKeyboardStateNode(kbRoot);
      const imeCtx = liveKbNode?.context ?? liveKbNode?.m_imeContext;
      if (typeof imeCtx?.process_key_event === "function") {
        imeCtx.process_key_event(expanded ? KEY_KB_IME_EXPAND_ON : KEY_KB_IME_EXPAND_OFF, 0, 0);
      }
    };
    panel.addEventListener(KB_IME_EXPANDED_CHANGE_EVENT, onExpandedChange as EventListener);
    this.imeExpandBridgeCleanups.set(panel, () => {
      panel.removeEventListener(KB_IME_EXPANDED_CHANGE_EVENT, onExpandedChange as EventListener);
    });
  }

  private cleanupKeyboardDom(inst: Record<string, any> | undefined, doc: Document, kbRoot: HTMLElement): void {
    kbRoot.removeAttribute("data-kb-styled");
    kbRoot.removeAttribute("data-kb-floating");
    kbRoot.removeAttribute("data-kb-compact");
    kbRoot.removeAttribute("data-kb-sym-open");
    kbRoot.removeAttribute("data-kb-sp-semi");
    kbRoot.removeAttribute("data-kb-sp-hints");
    kbRoot.removeAttribute("data-kb-sp-compact");
    kbRoot.removeAttribute("data-kb-mod-icons");
    kbRoot.removeAttribute("data-kb-no-focus");
    kbRoot.removeAttribute("data-kb-custom-colors");
    kbRoot.removeAttribute("data-kb-dragging");
    kbRoot.removeAttribute("data-kb-pos-dragging");
    kbRoot.removeAttribute("data-kb-resize-mode");
    for (const prop of KB_ROOT_VAR_NAMES) {
      kbRoot.style.removeProperty(prop);
    }
    const panel = kbRoot.querySelector<HTMLElement>('[data-kb-osk-panel="1"]') || this.findPanel(kbRoot);
    if (panel) {
      collapseOskImeExpanded(panel);
      this.reconcilePassiveTouchFocus(inst, doc, kbRoot, panel, false);
      this.symPanels.get(panel)?.dispose();
      this.symPanels.delete(panel);
      this.imeExpandBridgeCleanups.get(panel)?.();
      this.imeExpandBridgeCleanups.delete(panel);
      this.imeCleanups.get(panel)?.();
      this.imeCleanups.delete(panel);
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
          if (rec.origTypeKeyInternal) kbNode.TypeKeyInternal = rec.origTypeKeyInternal;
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
        this.safetyFuse.trip(`reconcileAll: ${msg}`, { scope: "reconcileAll", err });
      } else {
        this.emergencyRestoreStock();
      }
    }
  }

  private emergencyRestoreStock(): void {
    try {
      setSoftTriggerLease("real-osk", false, undefined, this);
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
      const styleActive = Boolean(this.stateReady && this.cfg.enabled && !pureStock);
      const floatingHere = Boolean(styleActive && this.cfg.floating && !isStandalone && !isDesktopOverlay);
      const compactHere = Boolean(floatingHere && this.cfg.compactLayout);
      const passiveFocusHere = Boolean(floatingHere && this.cfg.passiveTouchFocus);

      this.ensureDocStyle(doc, styleActive || this.shuangpinHintsActive);
      const wpCssUrl = styleActive ? this.resolveWindowWallpaperUrl(doc, this.cfg.wallpaperId) : this.resolveWindowWallpaperUrl(doc, "");
      const hasWallpaper = wpCssUrl !== "none";

      let activePanel: HTMLElement | undefined;
      let activePanelVisible: boolean | undefined;
      const panelVisCache = new Map<HTMLElement, boolean>();
      const getPanelVisibleCached = (p: HTMLElement | undefined): boolean => {
        if (!p) return false;
        let v = panelVisCache.get(p);
        if (v === undefined) {
          v = this.isPanelActuallyVisible(doc, p);
          panelVisCache.set(p, v);
        }
        return v;
      };

      const roots = Array.from(doc.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'));
      const wantInputHooksOnly = Boolean(
        this.stateReady &&
          !styleActive &&
          this.cfg.enabled &&
          ((this.cfg.trackpadDirectEnabled ?? true) || (this.cfg.trackpadTriggerSoftPullPct ?? 35) < 92),
      );
      for (const kbRoot of roots) {
        const panelForCheck = this.findPanel(kbRoot);
        if (!anyRealOskShowing && panelForCheck && getPanelVisibleCached(panelForCheck)) {
          const r = panelForCheck.getBoundingClientRect();
          if (r.width > 40 && r.height > 40) anyRealOskShowing = true;
        }
        if (!styleActive) {
          if (!this.shuangpinHintsActive) {
            toggleAttr(kbRoot, "data-kb-sp-hints", false);
            toggleAttr(kbRoot, "data-kb-sp-compact", false);
            if (wantInputHooksOnly && !kbRoot.hasAttribute("data-kb-styled") && panelForCheck) {
              this.reconcileKeyboardStructureAndHooks(kbRoot, panelForCheck, instance, doc, false);
            } else {
              this.cleanupKeyboardDom(instance, doc, kbRoot);
              if (wantInputHooksOnly && panelForCheck) {
                this.reconcileKeyboardStructureAndHooks(kbRoot, panelForCheck, instance, doc, false);
              }
            }
            continue;
          }
          if (kbRoot.hasAttribute("data-kb-styled")) {
            this.cleanupKeyboardDom(instance, doc, kbRoot);
          }
          if (panelForCheck) {
            toggleAttr(kbRoot, "data-kb-sp-hints", true);
            toggleAttr(kbRoot, "data-kb-sp-compact", false);
            toggleAttr(panelForCheck, "data-kb-osk-panel", true);
            this.reconcileKeyboardStructureAndHooks(kbRoot, panelForCheck, instance, doc, true, wantInputHooksOnly);
          }
          continue;
        }
        const panel = panelForCheck;
        if (!panel) continue;
        activePanel = panel;
        if (!isSteamVkmShowing(winVkm)) {
          toggleAttr(kbRoot, "data-kb-dragging", false);
          toggleAttr(kbRoot, "data-kb-resize-mode", false);
          collapseOskImeExpanded(panel);
        }

        toggleAttr(kbRoot, "data-kb-styled", true);
        toggleAttr(kbRoot, "data-kb-floating", floatingHere);
        toggleAttr(kbRoot, "data-kb-compact", compactHere);
        toggleAttr(kbRoot, "data-kb-sp-semi", compactHere && this.shuangpinSemiActive);
        toggleAttr(kbRoot, "data-kb-custom-colors", true, theme.respectNativeColors ? "0" : "1");
        toggleAttr(panel, "data-kb-osk-panel", true);

        const scrimAlpha = hasWallpaper ? this.cfg.wallpaperScrim : this.cfg.bgOpacity;
        const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;

        const effWidthPct = floatingHere ? this.cfg.widthPct : 100;
        const effKeyH = floatingHere ? this.cfg.keyHeightPx : 44;
        const modIconsHere = shouldUseCompactModifierIcons(floatingHere, effWidthPct, effKeyH, compactHere);
        toggleAttr(kbRoot, "data-kb-mod-icons", modIconsHere);
        const spCompactHere = shouldUseCompactShuangpinHints(
          effWidthPct,
          compactHere,
          compactHere && this.shuangpinSemiActive,
        );
        toggleAttr(kbRoot, "data-kb-sp-hints", this.shuangpinHintsActive);
        toggleAttr(kbRoot, "data-kb-sp-compact", this.shuangpinHintsActive && spCompactHere);

        // Proportional keycap & IME typography scaled smoothly by widthPct & keyHeightPx
        const mainKeyFontPx = Number(
          Math.max(11.6, Math.min(16.2, 8.8 + effWidthPct * 0.052 + (effKeyH - 40) * 0.13)).toFixed(2),
        );
        const numKeyFontPx = Number(Math.max(11.0, mainKeyFontPx - 0.8).toFixed(2));
        const subKeyFontPx = Number(Math.max(7.6, Math.min(10.2, mainKeyFontPx * 0.65)).toFixed(2));
        const spSubFontPx = Number(
          Math.max(7.4, Math.min(9.6, 6.2 + effWidthPct * 0.024 + Math.max(0, effKeyH - 30) * 0.07)).toFixed(2),
        );
        const spInitFontPx = Number(Math.max(7.0, Math.min(8.8, spSubFontPx - 0.4)).toFixed(2));
        const modKeyFontPx = Number(Math.max(9.8, Math.min(13.0, mainKeyFontPx * 0.84)).toFixed(2));
        const keyIconPx = Number(Math.max(13.0, Math.min(19.0, mainKeyFontPx * 1.15)).toFixed(1));

        const imeFontPx = Number(Math.max(11.2, Math.min(15.0, 8.6 + effWidthPct * 0.062)).toFixed(2));
        const imePreeditPx = Number(Math.max(9.6, Math.min(12.6, imeFontPx - 1.6)).toFixed(2));
        const imeRowHeightPx = Math.max(25, Math.min(33, Math.round(effKeyH * 0.66)));
        const imeBottomGap = floatingHere ? "5px" : "3px";
        const imeRightGuard = "28px";
        const panelPadNum = floatingHere ? 5 : 2;
        const panelPadBottomNum = floatingHere ? 6 : 2;
        const panelPadCss = `${panelPadNum}px`;
        const panelPadBottomCss = `${panelPadBottomNum}px`;
        // Exact 5-row standard floating body height (`Row_0 + 4 * Row_N + padTop + padBottom`, e.g. 239.32px -> 239px at 42px/4px compact)
        // Locks Emoji/non-standard subpanels (`:not([data-kb-std-layout="1"])`) to 0px height delta!
        const row0KeyH = compactHere ? this.cfg.keyHeightPx * 0.96 : this.cfg.keyHeightPx;
        const stdBodyHeightPx = Number(
          (row0KeyH + 4 * this.cfg.keyHeightPx + 5 * this.cfg.keyGapPx + panelPadNum + panelPadBottomNum).toFixed(2),
        );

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

        setStylePropIfChanged(kbRoot, "--kb-key-height", `${this.cfg.keyHeightPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-gap", `${this.cfg.keyGapPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-backdrop-blur", `${this.cfg.backdropBlurPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-radius", `${this.cfg.keyRadiusPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-pad", `${Number((this.cfg.keyGapPx * 0.5).toFixed(2))}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-border", keyBorderCss);
        setStylePropIfChanged(kbRoot, "--kb-key-shadow", keyShadowCss);
        setStylePropIfChanged(kbRoot, "--kb-key-font-size", `${mainKeyFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-num-font-size", `${numKeyFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-sub-font-size", `${subKeyFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-sp-sub-font-size", `${spSubFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-sp-init-font-size", `${spInitFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-mod-font-size", `${modKeyFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-key-icon-size", `${keyIconPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-ime-font-size", `${imeFontPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-ime-preedit-size", `${imePreeditPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-ime-row-height", `${imeRowHeightPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-ime-preedit-band", "15px");
        setStylePropIfChanged(kbRoot, "--kb-ime-bottom-gap", imeBottomGap);
        setStylePropIfChanged(kbRoot, "--kb-ime-right-guard", imeRightGuard);
        setStylePropIfChanged(kbRoot, "--kb-panel-pad", panelPadCss);
        setStylePropIfChanged(kbRoot, "--kb-panel-pad-bottom", panelPadBottomCss);
        setStylePropIfChanged(kbRoot, "--kb-std-body-height", `${stdBodyHeightPx}px`);
        setStylePropIfChanged(kbRoot, "--kb-ime-pill-bg", rgbaString(imeBaseRgb, imePillAlpha));
        setStylePropIfChanged(
          kbRoot,
          "--kb-ime-primary-border",
          rgbaString(theme.accentRgb, Math.max(0.28, imePillAlpha * 0.75)),
        );
        setStylePropIfChanged(kbRoot, "--kb-wallpaper-url", wpCssUrl);
        setStylePropIfChanged(kbRoot, "--kb-wallpaper-fit", this.cfg.wallpaperFit);
        setStylePropIfChanged(kbRoot, "--kb-wallpaper-posy", `${this.cfg.wallpaperPosY}%`);
        setStylePropIfChanged(kbRoot, "--kb-wallpaper-blur", hasWallpaper ? `${this.cfg.wallpaperBlurPx}px` : "0px");
        setStylePropIfChanged(
          kbRoot,
          "--kb-wallpaper-overscan",
          hasWallpaper && this.cfg.wallpaperBlurPx > 0 ? "1.06" : "1",
        );
        setStylePropIfChanged(kbRoot, "--kb-scrim-fill", rgbaString(scrimRgb, scrimAlpha));
        setStylePropIfChanged(kbRoot, "--kb-key-bg", rgbaString(theme.keyRgb, this.cfg.keyOpacity));
        setStylePropIfChanged(
          kbRoot,
          "--kb-meta-key-bg",
          rgbaString(theme.metaKeyRgb, Math.min(1, this.cfg.keyOpacity + 0.04)),
        );
        setStylePropIfChanged(kbRoot, "--kb-key-fg", theme.keyTextHex);
        setStylePropIfChanged(kbRoot, "--kb-native-key-opacity", String(this.cfg.keyOpacity));
        setStylePropIfChanged(kbRoot, "--kb-accent-color", theme.accentHex);
        setStylePropIfChanged(kbRoot, "--kb-trail-touch", theme.trailTouchHex);
        setStylePropIfChanged(kbRoot, "--kb-trail-left", theme.trailLeftHex);
        setStylePropIfChanged(kbRoot, "--kb-trail-right", theme.trailRightHex);
        setStylePropIfChanged(kbRoot, "--kb-voice-wave-color", theme.waveformHex);
        const win = doc.defaultView;
        if (!win) {
          const initSpanRatio = floatingHere ? computeTrackpadSpanRatio(effWidthPct, 100) : 0.55;
          setStylePropIfChanged(kbRoot, "--kb-pad-span-pct", `${Number((initSpanRatio * 100).toFixed(2))}%`);
        }
        setStylePropIfChanged(
          panel,
          "--key-pointer-background-color",
          rgbaString(theme.accentRgb, this.cfg.pointerOpacity),
        );

        this.ensureImeExpandedBridge(kbRoot, panel);
        mountOskImeChrome(doc, panel, this.imeCleanups);
        this.reconcileKeyboardStructureAndHooks(kbRoot, panel, instance, doc);
        const panelVisibleNow = getPanelVisibleCached(panel);
        activePanelVisible = panelVisibleNow;
        const kbVisibleNow = (!winVkm || isSteamVkmShowing(winVkm)) && panelVisibleNow;
        if (!kbVisibleNow && panel.getAttribute("data-kb-ime-expanded") === "1") {
          collapseOskImeExpanded(panel);
        }
        this.ensureCompactSymbolPanel(instance, doc, kbRoot, panel, compactHere, kbVisibleNow);
        this.ensureUnderlayStack(doc, panel);
        this.ensureDragBar(instance, doc, kbRoot, panel, floatingHere && this.cfg.dragBarEnabled);
        this.reconcilePassiveTouchFocus(instance, doc, kbRoot, panel, passiveFocusHere, panelVisibleNow);

        if (win) {
          this.applyPanelFloatingGeometry(win, kbRoot, panel, floatingHere);
          if (!this.panelResizers.has(panel) && typeof win.ResizeObserver === "function") {
            const ro = new win.ResizeObserver(() => {
              if (this.disposed || !panel.isConnected || kbRoot.getAttribute("data-kb-dragging") === "1") return;
              const liveFloating = kbRoot.getAttribute("data-kb-floating") === "1";
              this.applyPanelFloatingGeometry(win, kbRoot, panel, liveFloating);
              this.reconcileAdaptiveQamLift(instance, doc, panel, liveFloating);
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
      this.reconcileAdaptiveQamLift(instance, doc, activePanel, floatingHere, activePanelVisible);
    }
    const pullPct = this.cfg.trackpadTriggerSoftPullPct ?? 35;
    setSoftTriggerLease(
      "real-osk",
      Boolean(this.stateReady && this.cfg.enabled && !this.safetyFuse.isTripped() && anyRealOskShowing && pullPct < 92),
      pullPct,
      this,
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
    for (const [p, cleanup] of Array.from(this.imeExpandBridgeCleanups.entries())) {
      if (!p.isConnected) {
        cleanup();
        this.imeExpandBridgeCleanups.delete(p);
      }
    }
    for (const [p, cleanup] of Array.from(this.imeCleanups.entries())) {
      if (!p.isConnected) {
        cleanup();
        this.imeCleanups.delete(p);
      }
    }
    for (const [p, sym] of Array.from(this.symPanels.entries())) {
      if (!p.isConnected) {
        sym.dispose();
        this.symPanels.delete(p);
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
    teardownSoftTriggerBridge(false, this);
    unbindAppearanceRuntimeApp(this, this.app);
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

    for (const panel of Array.from(this.imeExpandBridgeCleanups.keys())) {
      collapseOskImeExpanded(panel);
    }
    for (const fn of this.imeExpandBridgeCleanups.values()) fn();
    this.imeExpandBridgeCleanups.clear();

    for (const fn of this.imeCleanups.values()) fn();
    this.imeCleanups.clear();

    for (const sym of this.symPanels.values()) sym.dispose();
    this.symPanels.clear();

    for (const fn of this.focusGuardCleanups.values()) fn();
    this.focusGuardCleanups.clear();

    this.wallpaperCache.dispose();
    closeScopeSync(this.scope);

    try {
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
    } catch {
      /* never fail plugin teardown on broken host window store */
    }
  }
}
