// @ts-expect-error Node test runner resolves explicit TypeScript modules.
import { installSafeCallbackInterceptor, type SafeInterceptorHandle } from "./safety-contract.ts";
import type { CaptureFeedback, FeedbackKey, Hand, TracePoint } from "./feedback.ts";

export interface KeyGeometry {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SwipeGeometry {
  keys: KeyGeometry[];
  medianWidth: number;
  touchScale: number;
  rectToViewportScale: number;
}

export interface InputTrace {
  bindingId: number;
  mode: "touch" | "pads";
  startedAt: number;
  endedAt?: number;
  status: "recording" | "completed" | "canceled";
  reason?: string;
  points: Record<Hand, TracePoint[]>;
}

export interface Subscription {
  unregister?(): void;
  Unregister?(): void;
}

function unregisterSubscription(handle: Subscription | undefined): void {
  try {
    if (typeof handle?.Unregister === "function") {
      handle.Unregister();
    } else if (typeof handle?.unregister === "function") {
      handle.unregister();
    }
  } catch {
    /* resilient across SteamUI builds */
  }
}

export interface KeyboardManager {
  HandleVirtualKeyDown(text: string, shifted?: boolean): void;
  m_currentVirtualKeyboardRef?: object | null;
}

export interface InputContext {
  get_engine?(): Promise<{ get_name?(): Promise<string> }>;
  process_key_event?(keyval: number, keycode: number, modifiers: number): Promise<boolean>;
}

export interface PadButtonEvent {
  button: number;
  controllerIndex?: number;
  bRepeat?: boolean;
  repeat?: boolean;
}

export type PadButtonCallbackArg = number | PadButtonEvent;

export interface NormalizedPadButtonEvent {
  button: number;
  sourceType?: number;
  controllerIndex?: number;
  bRepeat: boolean;
}

/**
 * Normalizes SteamUI's positional `m_ButtonDownCallbacks.Dispatch(button, sourceType, controllerIndex, bRepeat)`
 * (where arg 0 is a primitive `number` such as `19=LPAD_TOUCH`, `20=LPAD_CLICK`, `21=RPAD_TOUCH`, `22=RPAD_CLICK`)
 * as well as structured `{ button, controllerIndex, bRepeat }` event objects.
 */
export function normalizePadButtonArgs(
  buttonOrEvent: PadButtonCallbackArg | undefined,
  sourceType?: number,
  controllerIndex?: number,
  bRepeat?: boolean,
): NormalizedPadButtonEvent | undefined {
  if (typeof buttonOrEvent === "number" && Number.isFinite(buttonOrEvent)) {
    return {
      button: buttonOrEvent,
      sourceType: typeof sourceType === "number" ? sourceType : undefined,
      controllerIndex: typeof controllerIndex === "number" ? controllerIndex : undefined,
      bRepeat: Boolean(bRepeat),
    };
  }
  if (buttonOrEvent && typeof buttonOrEvent === "object") {
    const btn = Number(buttonOrEvent.button);
    if (Number.isFinite(btn)) {
      return {
        button: btn,
        controllerIndex:
          typeof buttonOrEvent.controllerIndex === "number" ? buttonOrEvent.controllerIndex : undefined,
        bRepeat: Boolean(buttonOrEvent.bRepeat ?? buttonOrEvent.repeat),
      };
    }
  }
  return undefined;
}

export interface TrackpadInput {
  RegisterForAnalog(callback: (pad: number, controller: number, x: number, y: number) => void): Subscription;
  RegisterForGamepadButtonDown(
    callback: (
      buttonOrEvent: PadButtonCallbackArg,
      sourceType?: number,
      controllerIndex?: number,
      bRepeat?: boolean,
    ) => void,
  ): Subscription;
  RegisterForGamepadButtonUp(
    callback: (
      buttonOrEvent: PadButtonCallbackArg,
      sourceType?: number,
      controllerIndex?: number,
    ) => void,
  ): Subscription;
}

export interface NativeKeyboard {
  m_keyboardDiv: HTMLElement;
  m_trackpadInput?: TrackpadInput;
  m_leftTrackpad?: { x: number; y: number; active: boolean; lastElement?: HTMLElement };
  m_rightTrackpad?: { x: number; y: number; active: boolean; lastElement?: HTMLElement };
  m_rgLongPress?: Array<{
    holdTarget?: HTMLElement | null;
    longPressRow?: number | null;
    longPressCol?: number | null;
    bSentKey?: boolean;
    nTimer?: unknown;
  }>;
  m_mapTouched?: { clear?(): void; delete?(item: unknown): void };
  context?: InputContext | null;
  props?: { VirtualKeyboardManager?: KeyboardManager };
  state?: {
    bLeftTrackpadDown?: boolean;
    bRightTrackpadDown?: boolean;
    standardLayout?: unknown;
    layoutState?: number;
    longPressRow?: number | null;
    longPressCol?: number | null;
    rgLongPress?: Array<{
      holdTarget?: HTMLElement | null;
      longPressRow?: number | null;
      longPressCol?: number | null;
      bSentKey?: boolean;
    }>;
  };
  LongPressSlot?: (source?: number) => {
    holdTarget?: HTMLElement | null;
    longPressRow?: number | null;
    longPressCol?: number | null;
    bSentKey?: boolean;
    nTimer?: ReturnType<typeof setTimeout> | number | null;
  };
  CommitLongPressState?: (cb?: () => void) => void;
  TypeKey?: (element: HTMLElement) => void;
  StartLongPressTimer?: (element: HTMLElement, source: number, isRepeat?: boolean) => void;
  LongPressTimerExpired?: (source: number) => void;
  CancelLongPressTimer?: (source?: number) => void;
  DismissLongPress?: (source?: number) => void;
  ClearHoldTarget?: (source?: number) => void;
  UpdateTouchState?: (doc: Document, touches: ArrayLike<unknown>) => void;
  OnLeftTrackpadAnalog?: unknown;
  OnRightTrackpadAnalog?: unknown;
}

export interface KeyboardBinding {
  id: number;
  root: HTMLElement;
  keyboard: NativeKeyboard;
  manager: KeyboardManager;
  padButtons: { left: number; right: number };
}

export interface SwipeGeometryResult {
  geometry: SwipeGeometry;
  feedbackKeys: FeedbackKey[];
}

// SteamUI v.pR gamepad enum (chunk~fac4c69429.js):
// TRIGGER_LEFT=7, TRIGGER_RIGHT=8, LSTICK_TOUCH=17, RSTICK_TOUCH=18,
// LPAD_TOUCH=19, LPAD_CLICK=20, RPAD_TOUCH=21, RPAD_CLICK=22
const BUTTON_TRIGGER_LEFT = 7;
const BUTTON_TRIGGER_RIGHT = 8;
const DEFAULT_LPAD_TOUCH = 19;
const BUTTON_LPAD_CLICK = 20;
const DEFAULT_RPAD_TOUCH = 21;
const BUTTON_RPAD_CLICK = 22;

// SteamUI v.Vz navigation source enum: TOUCH/GAMEPAD/MOUSE -> slot 0, LPAD=5 -> slot 1, RPAD=6 -> slot 2
const VZ_TOUCH = 0;
const VZ_LPAD = 5;
const VZ_RPAD = 6;

const TRACKPAD_HALF_SPAN_RATIO = 0.55;
export const EXTENDED_LONG_PRESS_MS = 900;
export const ENGLISH_EXTENDED_LONG_PRESS_MS = EXTENDED_LONG_PRESS_MS;
export const TRACKPAD_POPUP_BREAKOUT_RAW_Y = 0.42;
const BIMANUAL_HANDOFF_MS = 210;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function asRecord(value: unknown): Record<string, any> | undefined {
  return value !== null && (typeof value === "object" || typeof value === "function")
    ? (value as Record<string, any>)
    : undefined;
}

interface Fiber {
  stateNode?: unknown;
  memoizedProps?: Record<string, any>;
  child?: Fiber | null;
  sibling?: Fiber | null;
}

function elementFiber(element: Element): Fiber | undefined {
  const name = Object.getOwnPropertyNames(element).find(key => key.startsWith("__reactFiber$"));
  return name ? (asRecord(Object.getOwnPropertyDescriptor(element, name)?.value) as Fiber | undefined) : undefined;
}

function* descendants(root: Fiber): Generator<Fiber> {
  const stack = [root];
  const seen = new Set<Fiber>();
  while (stack.length) {
    const node = stack.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    yield node;
    if (node.child) stack.push(node.child);
    if (node.sibling) stack.push(node.sibling);
  }
}

function findKeyboard(root: HTMLElement): NativeKeyboard | undefined {
  const fiber = elementFiber(root);
  if (!fiber) return undefined;
  for (const node of descendants(fiber)) {
    const candidate = asRecord(node.stateNode);
    const div = asRecord(candidate?.m_keyboardDiv);
    const input = asRecord(candidate?.m_trackpadInput);
    const manager = asRecord(asRecord(candidate?.props)?.VirtualKeyboardManager);
    if (
      div?.nodeType === 1 &&
      (div === root || root.contains(div as HTMLElement)) &&
      typeof manager?.HandleVirtualKeyDown === "function" &&
      (typeof input?.RegisterForAnalog === "function" || !candidate?.m_trackpadInput)
    ) {
      return candidate as NativeKeyboard;
    }
  }
  return undefined;
}

function findPadButtons(root: HTMLElement, keyboard: NativeKeyboard): { left: number; right: number } {
  let left: number | undefined;
  let right: number | undefined;
  const fiber = elementFiber(root);
  if (fiber) {
    for (const node of descendants(fiber)) {
      const props = node.memoizedProps;
      if (typeof props?.trackpad !== "number") continue;
      if (props.fnCallback === keyboard.OnLeftTrackpadAnalog) left = props.trackpad;
      if (props.fnCallback === keyboard.OnRightTrackpadAnalog) right = props.trackpad;
    }
  }
  return { left: left ?? DEFAULT_LPAD_TOUCH, right: right ?? DEFAULT_RPAD_TOUCH };
}

function discoverDocuments(): Document[] {
  const documents = new Set<Document>();
  if (typeof document !== "undefined" && document?.nodeType === 9) documents.add(document);
  if (typeof window !== "undefined") {
    const collection = asRecord(asRecord(asRecord(window)?.SteamUIStore)?.WindowStore)?.SteamUIWindows;
    const values =
      typeof collection?.values === "function"
        ? (collection.values() as Iterable<unknown>)
        : Array.isArray(collection)
          ? collection
          : [];
    for (const value of values) {
      const candidate = asRecord(asRecord(value)?.BrowserWindow)?.document;
      if (candidate && (candidate as Document).nodeType === 9) documents.add(candidate as Document);
    }
  }
  return [...documents];
}

function isSensitiveElement(el: unknown): boolean {
  const rec = asRecord(el);
  if (!rec) return false;
  try {
    const getAttr = typeof rec.getAttribute === "function" ? (name: string) => rec.getAttribute(name) : undefined;
    const rawType = String(rec.type ?? getAttr?.("type") ?? "").trim().toLowerCase();
    if (rawType === "password") return true;
    const rawAuto = String(rec.autocomplete ?? getAttr?.("autocomplete") ?? "").trim().toLowerCase();
    if (rawAuto.includes("password") || rawAuto.includes("one-time-code")) return true;
    if (String(getAttr?.("data-password") ?? "").trim().toLowerCase() === "true") return true;
    const styleSec = String(asRecord(rec.style)?.webkitTextSecurity ?? "").trim().toLowerCase();
    if (styleSec && styleSec !== "none") return true;
    const view = asRecord(rec.ownerDocument)?.defaultView;
    if (view && typeof view.getComputedStyle === "function" && rec.nodeType === 1) {
      const cssSec = String(view.getComputedStyle(rec)?.getPropertyValue?.("-webkit-text-security") ?? "")
        .trim()
        .toLowerCase();
      if (cssSec && cssSec !== "none") return true;
    }
  } catch {
    /* ignore cross-frame DOM access errors */
  }
  return false;
}

function isSensitivePropsRecord(target: unknown): boolean {
  const rec = asRecord(target);
  if (!rec) return false;
  if (rec.bIsPassword === true || rec.isPassword === true) return true;
  for (const key of ["type", "inputType", "strInputType"]) {
    if (String(rec[key] ?? "").trim().toLowerCase() === "password") return true;
  }
  const auto = String(rec.autocomplete ?? "").trim().toLowerCase();
  if (auto.includes("password") || auto.includes("one-time-code")) return true;
  if (rec.m_elInput && isSensitiveElement(rec.m_elInput)) return true;
  return false;
}

export function isSensitiveInputContext(binding: KeyboardBinding): boolean {
  try {
    const mgr = asRecord(binding.manager);
    if (mgr) {
      if (isSensitivePropsRecord(mgr.m_ActiveElementProps)) return true;
      if (isSensitivePropsRecord(mgr.m_currentVirtualKeyboardRef)) return true;
    }
    const docs = new Set<Document>(discoverDocuments());
    const owner = binding.root?.ownerDocument;
    if (owner && owner.nodeType === 9) docs.add(owner);
    for (const doc of docs) {
      if (doc?.activeElement && isSensitiveElement(doc.activeElement)) return true;
    }
  } catch {
    /* default false only when no sensitive signal is present */
  }
  return false;
}

export function computeCoordinateScales(root: HTMLElement): { touchScale: number; rectToViewportScale: number } {
  const view = root.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return { touchScale: 1, rectToViewportScale: 1 };
  let cssZoom = 1;
  for (let current: HTMLElement | null = root; current; current = current.parentElement) {
    const rawZoom = parseFloat(view.getComputedStyle(current).getPropertyValue("zoom") || "1");
    if (Number.isFinite(rawZoom) && rawZoom > 0) cssZoom *= rawZoom;
  }
  if (Math.abs(cssZoom - 1) < 0.02) return { touchScale: 1, rectToViewportScale: 1 };
  const rectWidth = root.getBoundingClientRect().width;
  const offsetWidth = root.offsetWidth;
  if (offsetWidth > 0 && Math.abs(rectWidth / offsetWidth - 1) < 0.08) {
    return { touchScale: cssZoom, rectToViewportScale: cssZoom };
  }
  return { touchScale: 1, rectToViewportScale: 1 };
}

export function extractSwipeGeometry(root: HTMLElement): SwipeGeometryResult | undefined {
  const feedbackKeys: FeedbackKey[] = [];
  const keys: KeyGeometry[] = [];
  const seen = new Set<string>();
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-key]"))) {
    const key = element.getAttribute("data-key")?.toLowerCase() || "";
    if (!/^[a-z]$/.test(key) || seen.has(key)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    seen.add(key);
    const geometry = { key, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    keys.push(geometry);
    feedbackKeys.push({ element, rect: geometry });
  }
  if (seen.size !== 26) return undefined;
  const widths = keys.map(item => item.width).sort((a, b) => a - b);
  const medianWidth = widths[Math.floor(widths.length / 2)] || 60;
  const scales = computeCoordinateScales(root);
  return {
    geometry: {
      keys,
      medianWidth,
      touchScale: scales.touchScale,
      rectToViewportScale: scales.rectToViewportScale,
    },
    feedbackKeys,
  };
}

/**
 * O(1)-fast-path live geometry check: detects SteamOS top/bottom floating jumps (e.g. y: 545 -> 345)
 * that do not change width/height and therefore do not fire ResizeObserver.
 */
export function refreshSwipeGeometryIfMoved(
  root: HTMLElement,
  current: SwipeGeometry,
  feedbackKeys?: FeedbackKey[],
): SwipeGeometryResult | undefined {
  if (feedbackKeys && feedbackKeys.length === 26) {
    const anchor = feedbackKeys[0];
    if (anchor?.element && typeof anchor.element.getBoundingClientRect === "function") {
      const r0 = anchor.element.getBoundingClientRect();
      if (r0.width <= 0 || r0.height <= 0) return undefined;
      if (
        Math.abs(r0.x - anchor.rect.x) < 0.5 &&
        Math.abs(r0.y - anchor.rect.y) < 0.5 &&
        Math.abs(r0.width - anchor.rect.width) < 0.5 &&
        Math.abs(r0.height - anchor.rect.height) < 0.5
      ) {
        return { geometry: current, feedbackKeys };
      }
      const nextKeys: KeyGeometry[] = [];
      const nextFeedback: FeedbackKey[] = [];
      for (let idx = 0; idx < feedbackKeys.length; idx++) {
        const item = feedbackKeys[idx];
        const r = item.element.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return undefined;
        const keyName =
          current.keys[idx]?.key ||
          (typeof item.element.getAttribute === "function" ? item.element.getAttribute("data-key")?.toLowerCase() : "") ||
          "";
        if (!/^[a-z]$/.test(keyName)) return undefined;
        const g: KeyGeometry = { key: keyName, x: r.x, y: r.y, width: r.width, height: r.height };
        nextKeys.push(g);
        nextFeedback.push({ element: item.element, rect: g });
      }
      const widths = nextKeys.map(k => k.width).sort((a, b) => a - b);
      const medianWidth = widths[Math.floor(widths.length / 2)] || current.medianWidth || 60;
      const scales = computeCoordinateScales(root);
      return {
        geometry: {
          keys: nextKeys,
          medianWidth,
          touchScale: scales.touchScale,
          rectToViewportScale: scales.rectToViewportScale,
        },
        feedbackKeys: nextFeedback,
      };
    }
  }
  if (typeof root?.querySelectorAll === "function") {
    return extractSwipeGeometry(root);
  }
  return { geometry: current, feedbackKeys: feedbackKeys ?? [] };
}

/**
 * Width-adaptive single-trackpad coverage ratio (`0.55 .. 1.0`):
 * - Full-width keyboard (`widthRatio = 1.00`): `0.55` per pad (`10%` center overlap, exact stock SteamOS).
 * - Intermediate floating (`widthRatio = 0.76`): `~0.7632` per pad (`~52.6%` overlap, preserving constant physical thumb reach).
 * - Narrow/phone-compact (`widthRatio <= 0.60`, e.g. `54%`): `1.00` per pad (`100%` full-keyboard overlap),
 *   so either single trackpad alone covers `0%..100%` (`q` -> `p` / `Backspace`) for one-pad swiping identical to finger touch.
 */

/** Steam Deck physical capacitive trackpad dimensions: 32.5 mm × 32.5 mm square (`raw ∈ [-1, 1]` => `16.25 mm` half-span). */
export const STEAM_DECK_PAD_SIZE_MM = 32.5;
export const STEAM_DECK_PAD_HALF_MM = 16.25;

export interface TrackpadDirectConfig {
  enabled: boolean;
  scaleX: number;       // default 1.65 (1.00 .. 2.40): central ~19.7 mm covers 100% keyboard width
  scaleY: number;       // default 1.55 (1.00 .. 2.20): balanced vertical row reach (~21.0 mm) matching horizontal feel
  thumbBias: number;    // default 0.06 (-0.18 .. +0.18): outward anatomical thumb-grip neutral center shift
  spanRatio?: number;   // 0.55 .. 1.00: scales outward bias smoothly for single-pad full-coverage mode
  smoothing?: boolean;  // default true: CHI 2012 1-Euro adaptive jitter filter (burst-resilient)
}

export interface TrackpadVerticalAnchor {
  panelTop: number;
  panelHeight: number;
  keysZoneTop: number;
}

export interface TrackpadDirectStepResult {
  outRawX: number;
  outRawY: number;
  normX: number;
  normY: number;
}

/**
 * Anchors trackpad vertical coordinate space `[−1, +1]` strictly to the stationary 5-row key body
 * `[keysZoneTop .. panelTop + panelHeight]` so mounting or unmounting `.Row_IME` (`imeOffset = keysZoneTop - panelTop`)
 * shifts the cursor on `Row_0 .. Row_4` by **0.000 px**, while pushing the thumb into the upper trackpad headroom
 * (`unclampedKeyNormY > +1.0`) smoothly glides upward across `.Row_IME` (`[panelTop .. keysZoneTop]`).
 */
export function computeImeInvariantTrackpadY(params: {
  unclampedKeyNormY: number;
  effectiveScaleY: number;
  panelTop: number;
  panelHeight: number;
  keysZoneTop: number;
  downstreamScale?: number;
}): { screenY: number; outRawY: number; panelNormY: number } {
  const { unclampedKeyNormY, effectiveScaleY, panelTop, panelHeight, keysZoneTop } = params;
  const effDown =
    Number.isFinite(params.downstreamScale) && (params.downstreamScale as number) > 0.2
      ? (params.downstreamScale as number)
      : 1.25;
  const safePanelH = Math.max(1, panelHeight);
  const imeOffset = clamp(keysZoneTop - panelTop, 0, Math.max(0, safePanelH - 40));
  const keysZoneH = Math.max(40, safePanelH - imeOffset);

  if (imeOffset <= 0.5) {
    const clampedNorm = clamp(unclampedKeyNormY, -1, 1);
    const screenY = panelTop + 0.5 * (1 - clampedNorm) * safePanelH;
    return {
      screenY,
      panelNormY: clampedNorm,
      outRawY: clamp(clampedNorm / effDown, -1, 1),
    };
  }

  let screenY: number;
  if (unclampedKeyNormY <= 1.0) {
    const clampedKeyNorm = clamp(unclampedKeyNormY, -1, 1);
    screenY = keysZoneTop + 0.5 * (1 - clampedKeyNorm) * keysZoneH;
  } else {
    const upperHeadroom = clamp(Math.max(1.0, effectiveScaleY) * 0.94 - 1.0, 0.16, 0.44);
    const overFrac = clamp((unclampedKeyNormY - 1.0) / upperHeadroom, 0, 1);
    screenY = keysZoneTop - overFrac * imeOffset;
  }

  const tyPanel = clamp((screenY - panelTop) / safePanelH, 0, 1);
  const panelNormY = 1 - 2 * tyPanel;
  const outRawY = clamp(panelNormY / effDown, -1, 1);
  return { screenY, outRawY, panelNormY };
}

function lowPassAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1.0 / (2.0 * Math.PI * Math.max(0.1, cutoffHz));
  return 1.0 / (1.0 + tau / Math.max(0.0005, dtSec));
}

class OneEuroAxis {
  private initialized = false;
  private xHat = 0;
  private dxHat = 0;

  reset(): void {
    this.initialized = false;
    this.xHat = 0;
    this.dxHat = 0;
  }

  filter(x: number, dtSec: number, minCutoffHz = 5.2, beta = 11.0, dCutoffHz = 2.4): number {
    if (!this.initialized) {
      this.initialized = true;
      this.xHat = x;
      this.dxHat = 0;
      return x;
    }
    const dx = (x - this.xHat) / dtSec;
    const aD = lowPassAlpha(dCutoffHz, dtSec);
    this.dxHat = aD * dx + (1 - aD) * this.dxHat;
    const cutoff = minCutoffHz + beta * Math.abs(this.dxHat);
    const aX = lowPassAlpha(cutoff, dtSec);
    this.xHat = aX * x + (1 - aX) * this.xHat;
    return this.xHat;
  }
}

interface DirectHandState {
  active: boolean;
  lastWallMs: number;
  synthTimeMs: number;
  filterX: OneEuroAxis;
  filterY: OneEuroAxis;
  history: Array<{ atMs: number; outRawX: number; outRawY: number; normX: number; normY: number }>;
}

/**
 * 100% Drift-Free Absolute Sweet-Spot Mapper + IPC-Burst-Safe 1-Euro Filter ("指哪打哪 / 直来直打"):
 * - Strict positional bijection: every physical spot `(rawX, rawY)` on the 32.5 mm pad ALWAYS maps to the exact same key
 *   with ZERO velocity-integrated origin drift across long multi-syllable swipes and ZERO sudden velocity-knee lurches.
 * - Reconstructs monotonic sub-frame sample intervals (`3 ms`) when Steam's C++ IPC delivers 5-6 hardware samples in a
 *   single `0 ms` burst every `15 ms`.
 * - Provides a `35 ms` pre-click anti-slip lookback anchor so physical trackpad click pressure never rolls the cursor
 *   onto an adjacent narrow keycap.
 */
export class TrackpadDirectMapper {
  private readonly hands: Record<"left" | "right", DirectHandState> = {
    left: {
      active: false,
      lastWallMs: 0,
      synthTimeMs: 0,
      filterX: new OneEuroAxis(),
      filterY: new OneEuroAxis(),
      history: [],
    },
    right: {
      active: false,
      lastWallMs: 0,
      synthTimeMs: 0,
      filterX: new OneEuroAxis(),
      filterY: new OneEuroAxis(),
      history: [],
    },
  };

  reset(hand?: "left" | "right"): void {
    const targets: Array<"left" | "right"> = hand ? [hand] : ["left", "right"];
    for (const h of targets) {
      const st = this.hands[h];
      st.active = false;
      st.lastWallMs = 0;
      st.synthTimeMs = 0;
      st.filterX.reset();
      st.filterY.reset();
      st.history.length = 0;
    }
  }

  transform(
    hand: "left" | "right",
    rawX: number,
    rawY: number,
    nowMs: number,
    config: TrackpadDirectConfig,
    downstreamScale = 1.25,
    verticalAnchor?: TrackpadVerticalAnchor,
  ): TrackpadDirectStepResult {
    const effDown = Number.isFinite(downstreamScale) && downstreamScale > 0.2 ? downstreamScale : 1.25;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      return { outRawX: 0, outRawY: 0, normX: 0, normY: 0 };
    }
    const hasImeAnchor = Boolean(
      verticalAnchor &&
        verticalAnchor.panelHeight > 40 &&
        verticalAnchor.keysZoneTop - verticalAnchor.panelTop > 0.5,
    );

    if (!config.enabled) {
      this.reset(hand);
      const nx = clamp(rawX * effDown, -1, 1);
      const unclampedKeyNormY = rawY * effDown;
      if (hasImeAnchor && verticalAnchor) {
        const ya = computeImeInvariantTrackpadY({
          unclampedKeyNormY,
          effectiveScaleY: effDown,
          panelTop: verticalAnchor.panelTop,
          panelHeight: verticalAnchor.panelHeight,
          keysZoneTop: verticalAnchor.keysZoneTop,
          downstreamScale: effDown,
        });
        return { outRawX: rawX, outRawY: ya.outRawY, normX: nx, normY: ya.panelNormY };
      }
      const ny = clamp(unclampedKeyNormY, -1, 1);
      return { outRawX: rawX, outRawY: rawY, normX: nx, normY: ny };
    }

    const sx = clamp(Number.isFinite(config.scaleX) ? config.scaleX : 1.65, 1.0, 2.5);
    const sy = clamp(Number.isFinite(config.scaleY) ? config.scaleY : 1.55, 1.0, 2.4);
    const rawBias = clamp(Number.isFinite(config.thumbBias) ? config.thumbBias : 0.06, -0.22, 0.22);
    const span = clamp(Number.isFinite(config.spanRatio) ? config.spanRatio! : 1.0, 0.55, 1.0);
    // Outward grip center bias applies at full strength in single-pad narrow mode (`span >= 0.82`),
    // tapering smoothly to 0 in stock full-width split-half mode (`span == 0.55`).
    const biasWeight = clamp((span - 0.55) / 0.27, 0, 1);
    const centerShiftX = (hand === "right" ? 1 : -1) * rawBias * biasWeight;

    const targetNormX = clamp((rawX - centerShiftX) * sx, -1, 1);
    // Allow smooth upper headroom (> +1.0) when .Row_IME is active, clamping cleanly to [-1, 1] otherwise
    const maxNormY = hasImeAnchor ? 1.55 : 1.0;
    const targetNormY = clamp(rawY * sy, -1, maxNormY);

    const resolveAnchoredY = (unclampedNy: number): { outRawY: number; normY: number } => {
      if (hasImeAnchor && verticalAnchor) {
        const ya = computeImeInvariantTrackpadY({
          unclampedKeyNormY: unclampedNy,
          effectiveScaleY: sy,
          panelTop: verticalAnchor.panelTop,
          panelHeight: verticalAnchor.panelHeight,
          keysZoneTop: verticalAnchor.keysZoneTop,
          downstreamScale: effDown,
        });
        return { outRawY: ya.outRawY, normY: ya.panelNormY };
      }
      const cNy = clamp(unclampedNy, -1, 1);
      return { outRawY: clamp(cNy / effDown, -1, 1), normY: cNy };
    };

    const st = this.hands[hand];
    const wallGap = nowMs - st.lastWallMs;
    if (!st.active || !Number.isFinite(wallGap) || wallGap < 0 || wallGap > 95) {
      st.active = true;
      st.lastWallMs = nowMs;
      st.synthTimeMs = nowMs;
      st.filterX.reset();
      st.filterY.reset();
      st.history.length = 0;
      const fx = st.filterX.filter(targetNormX, 0.008);
      const fy = st.filterY.filter(targetNormY, 0.008);
      const ay = resolveAnchoredY(fy);
      const res: TrackpadDirectStepResult = {
        outRawX: clamp(fx / effDown, -1, 1),
        outRawY: ay.outRawY,
        normX: fx,
        normY: ay.normY,
      };
      st.history.push({ atMs: nowMs, ...res });
      return res;
    }

    // Reconstruct uniform ~3ms hardware cadence across batched 0ms IPC bursts!
    let effDtMs: number;
    if (wallGap < 2.5) {
      effDtMs = 3.0;
      st.synthTimeMs += 3.0;
    } else {
      effDtMs = Math.min(28.0, Math.max(3.0, nowMs - st.synthTimeMs));
      st.synthTimeMs = nowMs;
    }
    st.lastWallMs = nowMs;

    const useFilter = config.smoothing !== false;
    const dtSec = effDtMs * 0.001;
    const normX = useFilter ? clamp(st.filterX.filter(targetNormX, dtSec), -1, 1) : targetNormX;
    const filteredY = useFilter ? clamp(st.filterY.filter(targetNormY, dtSec), -1, maxNormY) : targetNormY;
    const ay = resolveAnchoredY(filteredY);

    const res: TrackpadDirectStepResult = {
      outRawX: clamp(normX / effDown, -1, 1),
      outRawY: ay.outRawY,
      normX,
      normY: ay.normY,
    };

    st.history.push({ atMs: st.synthTimeMs, ...res });
    if (st.history.length > 10) {
      st.history.splice(0, st.history.length - 10);
    }
    return res;
  }

  /**
   * Returns a click-stabilized coordinate (`~25-35ms` pre-press lookback) when the thumb was aiming steadily
   * right before physical pad click pressure rolled the contact point.
   */
  getStablePressSample(hand: "left" | "right"): TrackpadDirectStepResult | undefined {
    const hist = this.hands[hand].history;
    if (!hist.length) return undefined;
    const latest = hist[hist.length - 1];
    let candidate = latest;
    for (let i = hist.length - 2; i >= 0; i--) {
      const item = hist[i];
      const age = latest.atMs - item.atMs;
      if (age >= 18 && age <= 45) {
        candidate = item;
        break;
      }
    }
    // Only snap back if the thumb was genuinely aiming (slip < 0.14 norm units ~ 0.7 key width), never during a fast swipe!
    const slip = Math.hypot(latest.normX - candidate.normX, latest.normY - candidate.normY);
    return slip > 0.004 && slip <= 0.14 ? candidate : latest;
  }
}

export type SoftTriggerSide = "left" | "right";

export interface SoftTriggerArbitratorOptions {
  isEnabled: () => boolean;
  isPadTouched?: (side: SoftTriggerSide) => boolean;
  onBeforePhysicalButtonDown?: (btn: number, src?: number, ctrl?: number, rep?: boolean) => void;
  onSyntheticTriggerEdge?: (btnCode: number, isDown: boolean, side: SoftTriggerSide) => void;
  preTouchWindowMs?: number;
}

/**
 * Single-layer idempotent L2/R2 half-pull & physical-click arbitrator (uses `installSafeCallbackInterceptor`
 * so `m_ButtonDownCallbacks` and `m_ButtonUpCallbacks` never exceed wrapper depth 1 and never clobber 3P plugins).
 */
export class SoftTriggerArbitrator {
  private readonly opts: SoftTriggerArbitratorOptions;
  private readonly btnDownList?: Record<string, any>;
  private readonly btnUpList?: Record<string, any>;
  private downInterceptor?: SafeInterceptorHandle;
  private upInterceptor?: SafeInterceptorHandle;
  private origDownRef?: (...args: any[]) => any;
  private origUpRef?: (...args: any[]) => any;
  private analogSub?: Subscription;
  private readonly touching: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private readonly touchTimers: { left?: ReturnType<typeof setTimeout>; right?: ReturnType<typeof setTimeout> } = {};
  private readonly softDown: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private readonly softDownAt: Record<SoftTriggerSide, number> = { left: 0, right: 0 };
  private readonly nativeDown: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private readonly logicalDown: Record<SoftTriggerSide, boolean> = { left: false, right: false };
  private lastCtrlIdx = 0;
  private inSyntheticDispatch = false;
  private detached = false;

  constructor(tpInput: Record<string, any>, opts: SoftTriggerArbitratorOptions) {
    this.opts = opts;
    const downList = asRecord(tpInput?.m_ButtonDownCallbacks);
    const upList = asRecord(tpInput?.m_ButtonUpCallbacks);
    this.btnDownList = downList;
    this.btnUpList = upList;

    if (downList && typeof downList.Dispatch === "function") {
      this.downInterceptor = installSafeCallbackInterceptor(downList, (origDown, args) => {
        this.origDownRef = origDown;
        const [btn, src, ctrl, rep] = args as [number, number | undefined, number | undefined, boolean | undefined];
        if (typeof ctrl === "number" && ctrl >= 0) this.lastCtrlIdx = ctrl;
        if (btn === DEFAULT_LPAD_TOUCH) this.touching.left = true;
        else if (btn === DEFAULT_RPAD_TOUCH) this.touching.right = true;

        if (!this.inSyntheticDispatch) {
          this.opts.onBeforePhysicalButtonDown?.(btn, src, ctrl, rep);
          if (btn === BUTTON_TRIGGER_LEFT || btn === BUTTON_TRIGGER_RIGHT) {
            const side: SoftTriggerSide = btn === BUTTON_TRIGGER_LEFT ? "left" : "right";
            if (!rep) {
              this.nativeDown[side] = true;
              if (this.logicalDown[side]) {
                return;
              }
              this.logicalDown[side] = true;
            }
          }
        }
        return origDown.apply(downList, args);
      });
    }

    if (upList && typeof upList.Dispatch === "function") {
      this.upInterceptor = installSafeCallbackInterceptor(upList, (origUp, args) => {
        this.origUpRef = origUp;
        const [btn, , ctrl] = args as [number, number | undefined, number | undefined];
        if (typeof ctrl === "number" && ctrl >= 0) this.lastCtrlIdx = ctrl;
        if (btn === DEFAULT_LPAD_TOUCH) {
          this.touching.left = false;
          this.clearTouchTimer("left");
        } else if (btn === DEFAULT_RPAD_TOUCH) {
          this.touching.right = false;
          this.clearTouchTimer("right");
        }

        if (!this.inSyntheticDispatch && (btn === BUTTON_TRIGGER_LEFT || btn === BUTTON_TRIGGER_RIGHT)) {
          const side: SoftTriggerSide = btn === BUTTON_TRIGGER_LEFT ? "left" : "right";
          this.nativeDown[side] = false;
          if (this.softDown[side] && this.logicalDown[side] && this.opts.isEnabled()) {
            return;
          }
          if (!this.logicalDown[side]) {
            return;
          }
          this.logicalDown[side] = false;
        }
        return origUp.apply(upList, args);
      });
    }

    if (typeof tpInput?.RegisterForAnalog === "function") {
      this.analogSub = tpInput.RegisterForAnalog((pad: number, ctrl: number) => {
        if (this.detached) return;
        const side: SoftTriggerSide | undefined =
          pad === DEFAULT_LPAD_TOUCH ? "left" : pad === DEFAULT_RPAD_TOUCH ? "right" : undefined;
        if (!side) return;
        if (typeof ctrl === "number" && ctrl >= 0) this.lastCtrlIdx = ctrl;
        this.touching[side] = true;
        this.armTouchTimer(side);

        if (
          this.softDown[side] &&
          !this.logicalDown[side] &&
          this.opts.isEnabled() &&
          Date.now() - this.softDownAt[side] <= (this.opts.preTouchWindowMs ?? 280)
        ) {
          this.engageSoftDown(side);
        }
      });
    }
  }

  private clearTouchTimer(side: SoftTriggerSide): void {
    const t = this.touchTimers[side];
    if (t !== undefined) {
      clearTimeout(t);
      delete this.touchTimers[side];
    }
  }

  private armTouchTimer(side: SoftTriggerSide): void {
    this.clearTouchTimer(side);
    this.touchTimers[side] = setTimeout(() => {
      delete this.touchTimers[side];
      if (!this.opts.isPadTouched?.(side)) {
        this.touching[side] = false;
      }
    }, 130);
  }

  private isPadActiveNow(side: SoftTriggerSide): boolean {
    return Boolean(this.touching[side] || this.opts.isPadTouched?.(side));
  }

  private engageSoftDown(side: SoftTriggerSide): void {
    if (this.detached || this.logicalDown[side]) return;
    this.logicalDown[side] = true;
    const btnCode = side === "left" ? BUTTON_TRIGGER_LEFT : BUTTON_TRIGGER_RIGHT;
    if (this.btnDownList && typeof this.btnDownList.Dispatch === "function") {
      this.inSyntheticDispatch = true;
      try {
        const fn = this.origDownRef ?? this.btnDownList.Dispatch;
        fn.call(this.btnDownList, btnCode, 1, this.lastCtrlIdx, false);
      } finally {
        this.inSyntheticDispatch = false;
      }
    }
    this.opts.onSyntheticTriggerEdge?.(btnCode, true, side);
  }

  private releaseSoftUp(side: SoftTriggerSide): void {
    if (this.detached || !this.logicalDown[side]) return;
    this.logicalDown[side] = false;
    const btnCode = side === "left" ? BUTTON_TRIGGER_LEFT : BUTTON_TRIGGER_RIGHT;
    if (this.btnUpList && typeof this.btnUpList.Dispatch === "function") {
      this.inSyntheticDispatch = true;
      try {
        const fn = this.origUpRef ?? this.btnUpList.Dispatch;
        fn.call(this.btnUpList, btnCode, 1, this.lastCtrlIdx);
      } finally {
        this.inSyntheticDispatch = false;
      }
    }
    this.opts.onSyntheticTriggerEdge?.(btnCode, false, side);
  }

  handleSoftTrigger(side: SoftTriggerSide, isDown: boolean, nowMs = Date.now()): void {
    if (this.detached) return;
    if (isDown) {
      this.softDown[side] = true;
      this.softDownAt[side] = nowMs;
      if (!this.logicalDown[side] && this.opts.isEnabled() && this.isPadActiveNow(side)) {
        this.engageSoftDown(side);
      }
    } else {
      this.softDown[side] = false;
      this.nativeDown[side] = false;
      if (this.logicalDown[side]) {
        this.releaseSoftUp(side);
      }
    }
  }

  releaseAllHeld(): void {
    for (const side of ["left", "right"] as const) {
      this.softDown[side] = false;
      this.nativeDown[side] = false;
      if (this.logicalDown[side]) {
        this.releaseSoftUp(side);
      }
    }
  }

  detach(): void {
    if (this.detached) return;
    this.releaseAllHeld();
    this.detached = true;
    this.clearTouchTimer("left");
    this.clearTouchTimer("right");
    try {
      this.analogSub?.Unregister?.();
      this.analogSub?.unregister?.();
    } catch {
      /* ignore */
    }
    this.analogSub = undefined;
    this.downInterceptor?.uninstall();
    this.upInterceptor?.uninstall();
    this.downInterceptor = undefined;
    this.upInterceptor = undefined;
  }
}

export function computeTrackpadSpanRatio(kbWidth: number, viewportWidth = 854): number {
  if (!Number.isFinite(kbWidth) || kbWidth <= 0 || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return TRACKPAD_HALF_SPAN_RATIO;
  }
  const widthRatio = clamp(kbWidth / viewportWidth, 0.25, 1);
  const screenReachRatio = TRACKPAD_HALF_SPAN_RATIO + 0.05 * clamp((1 - widthRatio) / 0.4, 0, 1);
  return Number(clamp(screenReachRatio / widthRatio, TRACKPAD_HALF_SPAN_RATIO, 1).toFixed(4));
}

function resolveKeyboardPanelElement(binding: KeyboardBinding): HTMLElement {
  const kbDiv = binding.keyboard?.m_keyboardDiv;
  if (kbDiv && kbDiv !== binding.root && typeof kbDiv.getBoundingClientRect === "function" && kbDiv.isConnected !== false) {
    return kbDiv;
  }
  if (typeof binding.root?.querySelector === "function") {
    const panel = binding.root.querySelector<HTMLElement>('[data-kb-osk-panel="1"]');
    if (panel && typeof panel.getBoundingClientRect === "function") {
      return panel;
    }
  }
  return binding.root;
}

function measureKeyboardPanelAndSpan(binding: KeyboardBinding): {
  kbRect?: { x: number; y: number; width: number; height: number };
  spanRatio: number;
} {
  const panelEl = resolveKeyboardPanelElement(binding);
  const kbRect = typeof panelEl?.getBoundingClientRect === "function" ? panelEl.getBoundingClientRect() : undefined;
  const rawCssPct =
    binding.root?.style?.getPropertyValue?.("--kb-pad-span-pct") ||
    panelEl?.style?.getPropertyValue?.("--kb-pad-span-pct") ||
    "";
  const parsedPct = parseFloat(rawCssPct);
  if (Number.isFinite(parsedPct) && parsedPct >= 50 && parsedPct <= 100) {
    return { kbRect, spanRatio: clamp(parsedPct / 100, TRACKPAD_HALF_SPAN_RATIO, 1) };
  }
  const rootRect =
    panelEl !== binding.root && typeof binding.root?.getBoundingClientRect === "function"
      ? binding.root.getBoundingClientRect()
      : undefined;
  const viewWidth =
    binding.root?.ownerDocument?.defaultView?.innerWidth ||
    (rootRect && rootRect.width > 0 ? rootRect.width : 0) ||
    (kbRect && kbRect.width > 0 ? kbRect.width : 854);
  const spanRatio =
    kbRect && kbRect.width > 0 ? computeTrackpadSpanRatio(kbRect.width, viewWidth) : TRACKPAD_HALF_SPAN_RATIO;
  return { kbRect, spanRatio };
}

/**
 * Mirrors Valve's TouchpadPointerContainer keyboard projection with dynamic `spanRatio` (`0.55 .. 1.0`):
 * - LeftTrackpad:  left = kb.x,                        width = spanRatio * kb.width (`0% ~ spanRatio`)
 * - RightTrackpad: left = kb.x + (1 - spanRatio)*kb.w, width = spanRatio * kb.width (`1-spanRatio ~ 100%`)
 * Used to recover Frame-1 coordinates when Valve's container is still unmounted (`!a?.active`).
 */
export function projectTrackpadAnalog(
  hand: "left" | "right",
  rawX: number,
  rawY: number,
  kbRect: { x: number; y: number; width: number; height: number },
  inputScale = 1.25,
  spanRatio = TRACKPAD_HALF_SPAN_RATIO,
): { x: number; y: number } | undefined {
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || kbRect.width <= 0 || kbRect.height <= 0) return undefined;
  const effSpan = clamp(Number.isFinite(spanRatio) ? spanRatio : TRACKPAD_HALF_SPAN_RATIO, TRACKPAD_HALF_SPAN_RATIO, 1);
  const spanWidth = kbRect.width * effSpan;
  const left = hand === "left" ? kbRect.x : kbRect.x + kbRect.width * (1 - effSpan);
  const tx = 0.5 * (1 + clamp(rawX * inputScale, -1, 1));
  const ty = 0.5 * (1 - clamp(rawY * inputScale, -1, 1));
  return {
    x: left + spanWidth * tx,
    y: kbRect.y + kbRect.height * ty,
  };
}

const activeWatcherScans = new Set<() => void>();

export function triggerKeyboardGeometryScan(): void {
  for (const fn of activeWatcherScans) {
    try {
      fn();
    } catch {
      /* isolate watcher scan */
    }
  }
}

export interface NativeWatcher {
  stop(): void;
  scan(): void;
}

export function watchKeyboards(
  attached: (binding: KeyboardBinding) => void,
  detached: (binding: KeyboardBinding) => void,
  invalidated: (binding: KeyboardBinding, reason: "target" | "geometry") => void,
): NativeWatcher {
  const bindings = new Map<HTMLElement, { binding: KeyboardBinding; cleanup: () => void; checkGeometry: () => void }>();
  const observedDocs = new Map<Document, MutationObserver>();
  let nextId = 1;
  let stopped = false;
  let scanQueued = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const queueScan = () => {
    if (stopped || scanQueued) return;
    scanQueued = true;
    queueMicrotask(() => {
      scanQueued = false;
      scan();
    });
  };

  const observeDocuments = (docs: readonly Document[]) => {
    for (const doc of docs) {
      if (observedDocs.has(doc) || typeof MutationObserver === "undefined") continue;
      const target = doc.body || doc.documentElement;
      if (!target) continue;
      const isIgnorableTransientNode = (node: Node): boolean => {
        if (node.nodeType !== 1) return true;
        const el = node as HTMLElement;
        if (
          el.hasAttribute("data-kb-injected") ||
          el.hasAttribute("data-kb-swipe-trail") ||
          el.hasAttribute("data-kb-pad-layer")
        ) {
          return true;
        }
        if (el.tagName === "DIV" && el.childElementCount === 1 && el.firstElementChild?.tagName?.toLowerCase() === "svg") {
          return true;
        }
        return false;
      };
      const observer = new MutationObserver(mutations => {
        for (const m of mutations) {
          for (let i = 0; i < m.addedNodes.length; i++) {
            if (!isIgnorableTransientNode(m.addedNodes[i])) {
              queueScan();
              return;
            }
          }
          for (let i = 0; i < m.removedNodes.length; i++) {
            if (!isIgnorableTransientNode(m.removedNodes[i])) {
              queueScan();
              return;
            }
          }
        }
      });
      observer.observe(target, { childList: true, subtree: true });
      observedDocs.set(doc, observer);
    }
    for (const [doc, observer] of observedDocs) {
      if (!docs.includes(doc)) {
        observer.disconnect();
        observedDocs.delete(doc);
      }
    }
  };

  const scan = () => {
    if (stopped) return;
    const docs = discoverDocuments();
    observeDocuments(docs);
    const roots = new Set(docs.flatMap(owner => Array.from(owner.querySelectorAll<HTMLElement>('[id="virtual keyboard"]'))));

    for (const root of roots) {
      const old = bindings.get(root);
      if (old && old.binding.keyboard.m_keyboardDiv.isConnected) {
        old.checkGeometry();
        continue;
      }
      if (old) {
        old.cleanup();
        bindings.delete(root);
        detached(old.binding);
      }
      const keyboard = findKeyboard(root);
      const manager = keyboard?.props?.VirtualKeyboardManager;
      if (!keyboard || !manager) continue;

      const hasAlphaKeysNow = () => Boolean(root.querySelector?.('[data-key="a"]') && root.querySelector?.('[data-key="d"]'));
      const measureEffectiveRect = () => {
        const panelEl = keyboard.m_keyboardDiv && keyboard.m_keyboardDiv !== root ? keyboard.m_keyboardDiv : root;
        return typeof panelEl.getBoundingClientRect === "function"
          ? panelEl.getBoundingClientRect()
          : root.getBoundingClientRect();
      };
      let rect = measureEffectiveRect();
      let hasAlpha = rect.width > 0 && rect.height > 0 && hasAlphaKeysNow();
      const binding: KeyboardBinding = {
        id: nextId++,
        root,
        keyboard,
        manager,
        padButtons: findPadButtons(root, keyboard),
      };
      const geometryChanged = () => {
        const next = measureEffectiveRect();
        const nextAlpha = next.width > 0 && next.height > 0 && hasAlphaKeysNow();
        if (
          Math.abs(next.x - rect.x) < 0.25 &&
          Math.abs(next.y - rect.y) < 0.25 &&
          Math.abs(next.width - rect.width) < 0.25 &&
          Math.abs(next.height - rect.height) < 0.25 &&
          nextAlpha === hasAlpha
        ) {
          return;
        }
        rect = next;
        hasAlpha = nextAlpha;
        invalidated(binding, "geometry");
      };
      const view = root.ownerDocument.defaultView;
      const resize = view && typeof view.ResizeObserver === "function" ? new view.ResizeObserver(geometryChanged) : undefined;
      resize?.observe(root);
      if (keyboard.m_keyboardDiv && keyboard.m_keyboardDiv !== root) resize?.observe(keyboard.m_keyboardDiv);
      view?.addEventListener("resize", geometryChanged);
      root.addEventListener?.("transitionend", geometryChanged);
      root.addEventListener?.("animationend", geometryChanged);
      const cleanup = () => {
        resize?.disconnect();
        view?.removeEventListener("resize", geometryChanged);
        root.removeEventListener?.("transitionend", geometryChanged);
        root.removeEventListener?.("animationend", geometryChanged);
      };
      bindings.set(root, { binding, cleanup, checkGeometry: geometryChanged });
      attached(binding);
    }

    for (const [root, entry] of bindings) {
      if (!roots.has(root) || !root.isConnected) {
        entry.cleanup();
        bindings.delete(root);
        detached(entry.binding);
      }
    }
  };

  activeWatcherScans.add(scan);
  scan();
  if (typeof window !== "undefined") timer = window.setInterval(scan, 1500);

  return {
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
      activeWatcherScans.delete(scan);
      if (timer !== undefined) clearInterval(timer);
      for (const observer of observedDocs.values()) observer.disconnect();
      observedDocs.clear();
      for (const entry of bindings.values()) {
        entry.cleanup();
        detached(entry.binding);
      }
      bindings.clear();
    },
  };
}

export function isPinyinKeyboardLayout(
  binding: KeyboardBinding,
  fallbackLanguage?: "en" | "pinyin",
): boolean {
  const std = asRecord(binding.keyboard.state?.standardLayout);
  if (std) {
    const layoutId = std.layout;
    // SteamUI LY map: layout 2 = Simplified Chinese Pinyin, layout 3 = Traditional Chinese Pinyin
    if (layoutId === 2 || layoutId === 3) return true;
    const token = String(std.locToken ?? std.name ?? "");
    if (/pinyin|chinese_simplified|chinese_traditional/i.test(token)) return true;
    if (typeof layoutId === "number" && layoutId !== 2 && layoutId !== 3) return false;
  }
  return fallbackLanguage === "pinyin";
}

function findExtendedPopupElement(target: unknown): HTMLElement | undefined {
  const rec = asRecord(target);
  if (!rec) return undefined;
  if (typeof rec.hasAttribute === "function" && rec.hasAttribute("parent-row")) {
    return target as HTMLElement;
  }
  if (typeof rec.closest === "function") {
    const hit = rec.closest("[parent-row]");
    if (hit) return hit as HTMLElement;
  }
  return undefined;
}

function resolvePopupElementAt(
  binding: KeyboardBinding,
  clientX: number,
  clientY: number,
  hand?: "left" | "right",
): HTMLElement | undefined {
  if (hand) {
    const padState = hand === "left" ? binding.keyboard.m_leftTrackpad : binding.keyboard.m_rightTrackpad;
    const lastEl = findExtendedPopupElement(padState?.lastElement);
    if (lastEl) return lastEl;
  }
  const doc = binding.root?.ownerDocument;
  if (doc && typeof doc.elementFromPoint === "function") {
    try {
      return findExtendedPopupElement(doc.elementFromPoint(clientX, clientY));
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function resolveKeyElement(root: HTMLElement, lowerKey: string): HTMLElement | undefined {
  if (typeof root.querySelector !== "function") return undefined;
  const upper = lowerKey.toUpperCase();
  return (root.querySelector(`[data-key="${lowerKey}"], [data-key="${upper}"]`) as HTMLElement | null) ?? undefined;
}

function isPadClampedToExtendedPopup(binding: KeyboardBinding, hand: "left" | "right"): boolean {
  const slotIdx = hand === "left" ? 1 : 2;
  const stateSlot = binding.keyboard.state?.rgLongPress?.[slotIdx];
  if (stateSlot && (stateSlot.longPressRow != null || stateSlot.longPressCol != null)) return true;
  const liveSlot = binding.keyboard.m_rgLongPress?.[slotIdx];
  if (liveSlot && (liveSlot.longPressRow != null || liveSlot.longPressCol != null)) return true;
  const padState = hand === "left" ? binding.keyboard.m_leftTrackpad : binding.keyboard.m_rightTrackpad;
  if (findExtendedPopupElement(padState?.lastElement)) return true;
  return false;
}

export function purgeLongPressSlots(
  binding: KeyboardBinding,
  sources: readonly number[] = [VZ_TOUCH, VZ_LPAD, VZ_RPAD],
): void {
  const kb = binding.keyboard;
  for (const src of sources) {
    try {
      kb.CancelLongPressTimer?.(src);
      kb.DismissLongPress?.(src);
      kb.ClearHoldTarget?.(src);
    } catch {
      /* resilient across SteamUI builds */
    }
  }
}

const patchedKeyboards = new WeakMap<
  NativeKeyboard,
  { orig: NonNullable<NativeKeyboard["StartLongPressTimer"]>; refs: number; getDelayMs: () => number }
>();

export function acquireLongPressDelayHook(
  keyboard: NativeKeyboard,
  getDelayMs: () => number = () => EXTENDED_LONG_PRESS_MS,
): () => void {
  const origFn = keyboard.StartLongPressTimer;
  if (typeof origFn !== "function") return () => {};

  const existing = patchedKeyboards.get(keyboard);
  if (existing) {
    existing.refs += 1;
    existing.getDelayMs = getDelayMs;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      existing.refs -= 1;
      if (existing.refs <= 0) {
        keyboard.StartLongPressTimer = existing.orig;
        patchedKeyboards.delete(keyboard);
      }
    };
  }

  const state = { orig: origFn, refs: 1, getDelayMs };
  patchedKeyboards.set(keyboard, state);

  keyboard.StartLongPressTimer = function (el: HTMLElement, source: number, isRepeat = false): void {
    const keyAttr = el?.getAttribute?.("data-key") || "";
    if (
      !isRepeat &&
      /^[a-z]$/i.test(keyAttr) &&
      typeof keyboard.LongPressSlot === "function" &&
      typeof keyboard.LongPressTimerExpired === "function" &&
      typeof keyboard.CommitLongPressState === "function"
    ) {
      const slot = keyboard.LongPressSlot(source);
      if (slot) {
        if (slot.nTimer) clearTimeout(slot.nTimer as ReturnType<typeof setTimeout>);
        const delay = Math.max(50, state.getDelayMs());
        slot.nTimer = setTimeout(() => {
          keyboard.LongPressTimerExpired!(source);
        }, delay);
        slot.holdTarget = el;
        keyboard.CommitLongPressState();
        return;
      }
    }
    return state.orig.call(this, el, source, isRepeat);
  };

  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.refs -= 1;
    if (state.refs <= 0) {
      keyboard.StartLongPressTimer = state.orig;
      patchedKeyboards.delete(keyboard);
    }
  };
}

function openNativeExtendedMenuNow(binding: KeyboardBinding, keyEl: HTMLElement, source: number): void {
  const kb = binding.keyboard;
  const entry = patchedKeyboards.get(kb);
  try {
    if (entry) {
      entry.orig.call(kb, keyEl, source, false);
    } else {
      kb.StartLongPressTimer?.(keyEl, source, false);
    }
    if (typeof kb.LongPressTimerExpired === "function") {
      kb.CancelLongPressTimer?.(source);
      kb.LongPressTimerExpired(source);
    }
  } catch {
    /* resilient across SteamUI builds */
  }
}

export function purgeNativeTouchState(binding: KeyboardBinding): void {
  const kb = binding.keyboard;
  purgeLongPressSlots(binding, [VZ_TOUCH, VZ_LPAD, VZ_RPAD]);
  try {
    kb.m_mapTouched?.clear?.();
    if (binding.root.ownerDocument) kb.UpdateTouchState?.(binding.root.ownerDocument, []);
  } catch {
    /* keep swipe capture resilient across SteamUI builds */
  }
}

function hitKeyAt(geometry: SwipeGeometry, x: number, y: number): KeyGeometry | undefined {
  for (const k of geometry.keys) {
    if (x >= k.x && x <= k.x + k.width && y >= k.y && y <= k.y + k.height) return k;
  }
  return undefined;
}

function outsideRectWithMargin(rect: KeyGeometry, x: number, y: number, margin: number): boolean {
  return x < rect.x - margin || x > rect.x + rect.width + margin || y < rect.y - margin || y > rect.y + rect.height + margin;
}

export interface TouchCaptureOptions {
  feedback?: CaptureFeedback | (() => CaptureFeedback | undefined);
  longPressDelayMs?: number;
  isPinyinMode?: () => boolean;
  syncGeometry?: () => SwipeGeometry | undefined;
  onComplete(trace: InputTrace): void;
}

/**
 * Route 2 Touchscreen Capture:
 * - Instance-level `StartLongPressTimer` hook uniformly delays all 26 `[a-z]` top-bar popups to 900ms
 *   while preserving 0ms native single-key taps (`m_mapTouched` -> `HandleTouchEnd`).
 * - 0~899ms: zero popup occlusion; dragging in ANY direction (including upward `d->e`, `n->i`) claims swipe immediately.
 * - >=900ms: native top bar (`[# | D | d]`, `[ñ | N | n]`, etc.) opens normally; sliding onto `[parent-row]`
 *   and lifting types that symbol, whereas sliding off `[parent-row]` across other alphabet keys closes the popup
 *   and seamlessly enters swipe mode.
 */
export class NativeTouchCapture {
  private disposed = false;
  private releaseHook: () => void;
  private sequence?: {
    id: number;
    startKey: KeyGeometry;
    startKeyEl?: HTMLElement;
    startedAt: number;
    claimed: boolean;
    extendedMenuOpened: boolean;
    holdTimer?: ReturnType<typeof setTimeout>;
    visitedKeys: Set<string>;
    pathLength: number;
    trace: InputTrace;
    feedback?: CaptureFeedback;
  };
  private readonly binding: KeyboardBinding;
  private geometry: SwipeGeometry;
  private readonly options: TouchCaptureOptions;

  setGeometry(geometry: SwipeGeometry): void {
    this.geometry = geometry;
  }

  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: TouchCaptureOptions) {
    this.binding = binding;
    this.geometry = geometry;
    this.options = options;
    this.releaseHook = acquireLongPressDelayHook(
      binding.keyboard,
      () => this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS,
    );
    const doc = binding.root.ownerDocument;
    doc.addEventListener("touchstart", this.onTouchStart, { capture: true, passive: false });
    doc.addEventListener("touchmove", this.onTouchMove, { capture: true, passive: false });
    doc.addEventListener("touchend", this.onTouchEnd, { capture: true, passive: false });
    doc.addEventListener("touchcancel", this.onTouchCancel, { capture: true, passive: false });
    doc.addEventListener("mousedown", this.onMouseDownGuard, { capture: true, passive: false });
  }

  private mapTouch(touch: Touch, now = performance.now()): TracePoint {
    const scale = this.geometry.touchScale || 1;
    return {
      time: now,
      x: touch.clientX / scale,
      y: touch.clientY / scale,
      seg: 0,
      mapped: true,
      contact: touch.identifier,
    };
  }

  private createFeedback(): CaptureFeedback | undefined {
    const f = this.options.feedback;
    return typeof f === "function" ? f() : f;
  }

  private clearSeqTimer(seq = this.sequence): void {
    if (seq?.holdTimer !== undefined) {
      clearTimeout(seq.holdTimer);
      seq.holdTimer = undefined;
    }
  }

  private finish(status: "completed" | "canceled", reason?: string): void {
    const seq = this.sequence;
    if (!seq) return;
    this.clearSeqTimer(seq);
    this.sequence = undefined;
    seq.trace.status = status;
    seq.trace.reason = reason;
    seq.trace.endedAt = performance.now();
    try {
      seq.feedback?.finish(status);
    } catch {
      /* visual cleanup */
    }
    if (
      status === "completed" &&
      seq.claimed &&
      (seq.visitedKeys.size >= 2 || seq.pathLength >= this.geometry.medianWidth * 0.9)
    ) {
      this.options.onComplete(seq.trace);
    }
  }

  private onTouchStart = (event: TouchEvent): void => {
    if (this.disposed) return;
    if (this.sequence) {
      if (!this.sequence.claimed && event.touches.length > 1) {
        this.clearSeqTimer();
        this.sequence = undefined;
      }
      return;
    }
    if (event.touches.length !== 1 || event.changedTouches.length !== 1) return;

    const touch = event.changedTouches[0];
    const target = touch.target as HTMLElement | null;
    if (findExtendedPopupElement(target)) return;

    const synced = this.options.syncGeometry?.() ?? refreshSwipeGeometryIfMoved(this.binding.root, this.geometry)?.geometry;
    if (synced) this.geometry = synced;

    const now = performance.now();
    const pt = this.mapTouch(touch, now);
    const keyEl =
      target && typeof target.closest === "function" && this.binding.root.contains(target)
        ? target.closest<HTMLElement>("[data-key]") ?? undefined
        : undefined;
    const domKey = keyEl?.getAttribute("data-key")?.toLowerCase() || "";
    const startKey =
      (/^[a-z]$/.test(domKey) ? this.geometry.keys.find(item => item.key === domKey) : undefined) ||
      hitKeyAt(this.geometry, pt.x, pt.y);
    if (!startKey) return;

    const seq: NonNullable<NativeTouchCapture["sequence"]> = {
      id: touch.identifier,
      startKey,
      startKeyEl: keyEl,
      startedAt: now,
      claimed: false,
      extendedMenuOpened: false,
      visitedKeys: new Set([startKey.key]),
      pathLength: 0,
      trace: {
        bindingId: this.binding.id,
        mode: "touch",
        startedAt: now,
        status: "recording",
        points: { touch: [pt], left: [], right: [] },
      },
    };
    this.sequence = seq;

    // Fallback 900ms timer for environments where keyboard.LongPressSlot isn't present (e.g. unit test mocks)
    const kbHasSlot = typeof this.binding.keyboard.LongPressSlot === "function";
    const hasExtended = Boolean(keyEl && typeof keyEl.hasAttribute === "function" && keyEl.hasAttribute("data-extended-chars"));
    const delay = this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS;
    if (hasExtended && keyEl) {
      seq.holdTimer = setTimeout(() => {
        seq.holdTimer = undefined;
        if (this.disposed || this.sequence !== seq || seq.claimed) return;
        seq.extendedMenuOpened = true;
        if (!kbHasSlot) {
          openNativeExtendedMenuNow(this.binding, keyEl, VZ_TOUCH);
        }
      }, delay);
    }
  };

  private onTouchMove = (event: TouchEvent): void => {
    const seq = this.sequence;
    if (!seq) return;
    if (!seq.claimed && event.touches.length > 1) {
      this.clearSeqTimer(seq);
      this.sequence = undefined;
      return;
    }
    const touch = Array.from(event.changedTouches).find(item => item.identifier === seq.id);
    if (!touch) return;

    // Non-sticky check: while the finger is CURRENTLY inside an open [parent-row] top bar, let Valve highlight/pick it;
    // the moment the finger glides off [parent-row] onto other alphabet keys, close the popup and claim swipe!
    if (!seq.claimed && seq.extendedMenuOpened) {
      const popupEl = resolvePopupElementAt(this.binding, touch.clientX, touch.clientY);
      if (popupEl) {
        return;
      }
    }

    const pt = this.mapTouch(touch);
    const pts = seq.trace.points.touch;
    const prev = pts[pts.length - 1];
    const stepDist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
    const minStep = Math.min(0.75, Math.max(0.28, (this.geometry.medianWidth || 60) * 0.012));
    if (stepDist < minStep && pt.time - prev.time < 12) {
      if (seq.claimed) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    seq.pathLength += stepDist;
    pts.push(pt);
    const hit = hitKeyAt(this.geometry, pt.x, pt.y);
    if (hit) seq.visitedKeys.add(hit.key);

    if (!seq.claimed) {
      const disp = Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y);
      const exitedStart =
        (hit !== undefined && hit.key !== seq.startKey.key) ||
        outsideRectWithMargin(seq.startKey, pt.x, pt.y, seq.startKey.width * 0.1);
      if (exitedStart && disp >= seq.startKey.width * 0.52) {
        this.clearSeqTimer(seq);
        seq.extendedMenuOpened = false;
        seq.claimed = true;
        event.preventDefault();
        event.stopImmediatePropagation();
        purgeNativeTouchState(this.binding);
        seq.feedback = this.createFeedback();
        try {
          for (const buffered of pts) seq.feedback?.point("touch", buffered);
        } catch {
          /* visual cleanup */
        }
        return;
      }
    }

    if (seq.claimed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        seq.feedback?.point("touch", pt);
      } catch {
        /* visual cleanup */
      }
    }
  };

  private onMouseDownGuard = (event: MouseEvent): void => {
    if (this.disposed || !this.sequence) return;
    const target = event.target as HTMLElement | null;
    if (!target || !this.binding.root.contains(target) || findExtendedPopupElement(target)) return;
    // Prevent touch-synthesized mousedown during active touch from double-arming mouse slot
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  private onTouchEnd = (event: TouchEvent): void => {
    this.endTouch(event, "completed");
  };

  private onTouchCancel = (event: TouchEvent): void => {
    this.endTouch(event, "canceled");
  };

  private endTouch(event: TouchEvent, status: "completed" | "canceled"): void {
    const seq = this.sequence;
    if (!seq) return;
    const touch = Array.from(event.changedTouches).find(item => item.identifier === seq.id);
    if (!touch) return;
    this.clearSeqTimer(seq);
    if (seq.claimed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const pt = this.mapTouch(touch);
      const prev = seq.trace.points.touch[seq.trace.points.touch.length - 1];
      seq.pathLength += Math.hypot(pt.x - prev.x, pt.y - prev.y);
      seq.trace.points.touch.push(pt);
      const hit = hitKeyAt(this.geometry, pt.x, pt.y);
      if (hit) seq.visitedKeys.add(hit.key);
    }
    this.finish(status);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseHook();
    this.finish("canceled", "capture disposed");
    const doc = this.binding.root.ownerDocument;
    doc.removeEventListener("touchstart", this.onTouchStart, true);
    doc.removeEventListener("touchmove", this.onTouchMove, true);
    doc.removeEventListener("touchend", this.onTouchEnd, true);
    doc.removeEventListener("touchcancel", this.onTouchCancel, true);
    doc.removeEventListener("mousedown", this.onMouseDownGuard, true);
  }
}

export interface PadCaptureOptions {
  feedback?: CaptureFeedback | (() => CaptureFeedback | undefined);
  handoffGraceMs?: number;
  longPressDelayMs?: number;
  isPinyinMode?: () => boolean;
  syncGeometry?: () => SwipeGeometry | undefined;
  onComplete(trace: InputTrace): void;
}

interface ActiveHandPress {
  keyGeom: KeyGeometry;
  keyEl?: HTMLElement;
  source: number;
  startedAt: number;
  startPt: { x: number; y: number };
  lastRawX: number;
  lastRawY: number;
  popupRawY?: number;
  dragged: boolean;
  extendedMenuOpened: boolean;
  hoveredExtendedEl?: HTMLElement;
  holdTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Route 2 + Scheme B Cooperative Bimanual Dual-Trackpad Capture:
 * - Capacitive touch (`LPAD_TOUCH=19`, `RPAD_TOUCH=21`) is pure hover pre-aiming.
 * - Pressing (`LPAD_CLICK`/`RPAD_CLICK` or `L2`/`R2`) on `Row_IME` or functional keys passes through natively at 0ms.
 * - Pressing on any `[a-z]` key gives a full 900ms aiming/thinking window with ZERO popup occlusion:
 *     (1) Release < 900ms without dragging -> native single-key tap (`TypeKey`);
 *     (2) Drag in ANY direction < 900ms -> bimanual multi-`seg` swipe;
 *     (3) Hold still >= 900ms -> opens 100% native full-precision locked top bar (`[# | D | d]`, `[ñ | N | n]`, etc.)
 *         in slot `LPAD(5)`/`RPAD(6)` (`10mm` cell width + midline clamp); horizontal slide + release types `#`/`D`;
 *     (4) Reverse Breakout: even after >= 900ms locked top bar opens, pulling thumb vertically (`|ΔrawY| >= 0.42`)
 *         dismisses the lock box, remounts the full half-keyboard trackpad, and seamlessly enters swipe mode!
 */
export class DualPadSwipeCapture {
  private disposed = false;
  private releaseHook: () => void;
  private touching: { left: boolean; right: boolean } = { left: false, right: false };
  private lastHoverCoords: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
  private lastRawAnalog: { left: { x: number; y: number }; right: { x: number; y: number } } = {
    left: { x: 0, y: 0 },
    right: { x: 0, y: 0 },
  };
  private handPressed: { left?: ActiveHandPress; right?: ActiveHandPress } = {};
  private suppressVgpUpUntil: { left: number; right: number } = { left: 0, right: 0 };
  private swipeClaimed = false;
  private trace?: InputTrace;
  private visitedKeys = new Set<string>();
  private streamLengths: { left: number; right: number } = { left: 0, right: 0 };
  private segIds: { left: number; right: number } = { left: -1, right: -1 };
  private inputScale = 1.25;
  private cachedPanelMetrics?: {
    kbRect?: { x: number; y: number; width: number; height: number };
    spanRatio: number;
    at: number;
  };
  private lastSeenPadPos: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
  private lastSeenRawForSubframe: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
  private touchExpiryTimers: { left?: ReturnType<typeof setTimeout>; right?: ReturnType<typeof setTimeout> } = {};
  private feedbackView?: CaptureFeedback;
  private trailStarted = false;
  private handoffTimer: ReturnType<typeof setTimeout> | undefined;
  private handles: Subscription[] = [];

  private readonly binding: KeyboardBinding;
  private geometry: SwipeGeometry;
  private readonly options: PadCaptureOptions;

  setGeometry(geometry: SwipeGeometry): void {
    this.geometry = geometry;
    this.cachedPanelMetrics = undefined;
  }

  private getPanelMetrics(forceRefresh = false): {
    kbRect?: { x: number; y: number; width: number; height: number };
    spanRatio: number;
  } {
    const now = performance.now();
    if (
      !forceRefresh &&
      this.cachedPanelMetrics &&
      (this.handPressed.left !== undefined ||
        this.handPressed.right !== undefined ||
        now - this.cachedPanelMetrics.at < 250)
    ) {
      return this.cachedPanelMetrics;
    }
    const measured = measureKeyboardPanelAndSpan(this.binding);
    const rectSnap = measured.kbRect
      ? {
          x: measured.kbRect.x,
          y: measured.kbRect.y,
          width: measured.kbRect.width,
          height: measured.kbRect.height,
        }
      : undefined;
    this.cachedPanelMetrics = { kbRect: rectSnap, spanRatio: measured.spanRatio, at: now };
    return this.cachedPanelMetrics;
  }

  private clearTouchExpiryTimer(hand: "left" | "right"): void {
    const t = this.touchExpiryTimers[hand];
    if (t !== undefined) {
      clearTimeout(t);
      delete this.touchExpiryTimers[hand];
    }
  }

  private armTouchExpiryTimer(hand: "left" | "right"): void {
    this.clearTouchExpiryTimer(hand);
    this.touchExpiryTimers[hand] = setTimeout(() => {
      delete this.touchExpiryTimers[hand];
      if (this.disposed || this.handPressed[hand]) return;
      const padObj = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
      if (!padObj?.active) {
        this.touching[hand] = false;
        if (
          this.swipeClaimed &&
          this.handoffTimer !== undefined &&
          !this.handPressed.left &&
          !this.handPressed.right &&
          !this.touching.left &&
          !this.touching.right &&
          this.options.handoffGraceMs === undefined &&
          this.getPanelMetrics(false).spanRatio >= 0.99
        ) {
          this.clearHandoffTimer();
          this.completeIfValid();
        }
      }
    }, 115);
  }

  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: PadCaptureOptions) {
    this.binding = binding;
    this.geometry = geometry;
    this.options = options;
    this.releaseHook = acquireLongPressDelayHook(
      binding.keyboard,
      () => this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS,
    );

    try {
      binding.root.setAttribute?.("data-kb-pad-swipe-active", "1");
      binding.keyboard.m_keyboardDiv?.setAttribute?.("data-kb-pad-swipe-active", "1");
    } catch {
      /* mock DOM without setAttribute */
    }

    if (typeof binding.root.addEventListener === "function") {
      binding.root.addEventListener("vgp_onbuttondown", this.onVgpButtonDown as EventListener, { capture: true });
      binding.root.addEventListener("vgp_onbuttonup", this.onVgpButtonUp as EventListener, { capture: true });
    }

    const input = binding.keyboard.m_trackpadInput;
    if (!input) return;
    this.handles.push(
      input.RegisterForAnalog((pad, controller, x, y) => this.onAnalog(pad, controller, x, y)),
      input.RegisterForGamepadButtonDown((btnOrEv, src, ctrl, rep) => this.onButton(btnOrEv, true, src, ctrl, rep)),
      input.RegisterForGamepadButtonUp((btnOrEv, src, ctrl) => this.onButton(btnOrEv, false, src, ctrl, false)),
    );
  }

  private touchHand(button: number): "left" | "right" | undefined {
    if (button === this.binding.padButtons.left) return "left";
    if (button === this.binding.padButtons.right) return "right";
    return undefined;
  }

  private pressHand(button: number): "left" | "right" | undefined {
    if (button === BUTTON_LPAD_CLICK) return "left";
    if (button === BUTTON_RPAD_CLICK) return "right";
    if (button === BUTTON_TRIGGER_LEFT && (this.touching.left || this.binding.keyboard.m_leftTrackpad?.active)) {
      return "left";
    }
    if (button === BUTTON_TRIGGER_RIGHT && (this.touching.right || this.binding.keyboard.m_rightTrackpad?.active)) {
      return "right";
    }
    return undefined;
  }

  private clearHandoffTimer(): void {
    if (this.handoffTimer !== undefined) {
      clearTimeout(this.handoffTimer);
      this.handoffTimer = undefined;
    }
  }

  private clearHoldTimer(hand: "left" | "right"): void {
    const press = this.handPressed[hand];
    if (press?.holdTimer !== undefined) {
      clearTimeout(press.holdTimer);
      press.holdTimer = undefined;
    }
  }

  private createFeedback(): CaptureFeedback | undefined {
    const f = this.options.feedback;
    return typeof f === "function" ? f() : f;
  }

  private ensureSession(): void {
    if (this.trace) return;
    this.trace = {
      bindingId: this.binding.id,
      mode: "pads",
      startedAt: performance.now(),
      status: "recording",
      points: { touch: [], left: [], right: [] },
    };
    this.visitedKeys.clear();
    this.streamLengths = { left: 0, right: 0 };
    this.segIds = { left: -1, right: -1 };
    this.swipeClaimed = false;
    this.trailStarted = false;
  }

  private claimSwipe(): void {
    if (!this.swipeClaimed) {
      this.swipeClaimed = true;
      this.clearHoldTimer("left");
      this.clearHoldTimer("right");
      if (this.handPressed.left) {
        this.handPressed.left.extendedMenuOpened = false;
        this.handPressed.left.hoveredExtendedEl = undefined;
      }
      if (this.handPressed.right) {
        this.handPressed.right.extendedMenuOpened = false;
        this.handPressed.right.hoveredExtendedEl = undefined;
      }
      for (const pad of [this.binding.keyboard.m_leftTrackpad, this.binding.keyboard.m_rightTrackpad]) {
        if (pad && findExtendedPopupElement(pad.lastElement)) {
          pad.lastElement = undefined;
        }
      }
      purgeLongPressSlots(this.binding, [VZ_TOUCH, VZ_LPAD, VZ_RPAD]);
    }
    if (!this.trailStarted && this.trace) {
      this.trailStarted = true;
      this.feedbackView = this.createFeedback();
      try {
        for (const p of this.trace.points.left) this.feedbackView?.point("left", p);
        for (const p of this.trace.points.right) this.feedbackView?.point("right", p);
      } catch {
        /* visual cleanup */
      }
    }
  }

  private currentHoverCoords(hand: "left" | "right"): { x: number; y: number } | undefined {
    if (this.lastSeenPadPos[hand] && this.lastHoverCoords[hand]) {
      return this.lastHoverCoords[hand];
    }
    const pos = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
    if (pos?.active && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      return { x: pos.x, y: pos.y };
    }
    return this.lastHoverCoords[hand];
  }

  private beginHandPress(
    hand: "left" | "right",
    keyGeom: KeyGeometry,
    keyEl: HTMLElement | undefined,
    source: number,
  ): void {
    if (this.handPressed[hand]) return;
    this.getPanelMetrics(true);
    this.clearHandoffTimer();
    this.ensureSession();
    purgeLongPressSlots(this.binding, [source]);

    const now = performance.now();
    const hover = this.currentHoverCoords(hand) || {
      x: keyGeom.x + 0.5 * keyGeom.width,
      y: keyGeom.y + 0.5 * keyGeom.height,
    };
    this.lastHoverCoords[hand] = hover;
    const rawSnap = this.lastRawAnalog[hand];

    this.segIds[hand] += 1;
    const seg = Math.max(0, this.segIds[hand]);
    const resolvedKeyEl = keyEl ?? resolveKeyElement(this.binding.root, keyGeom.key);
    const press: ActiveHandPress = {
      keyGeom,
      keyEl: resolvedKeyEl,
      source,
      startedAt: now,
      startPt: hover,
      lastRawX: rawSnap.x,
      lastRawY: rawSnap.y,
      dragged: false,
      extendedMenuOpened: false,
    };
    this.handPressed[hand] = press;

    const pt: TracePoint = {
      time: now,
      x: hover.x,
      y: hover.y,
      seg,
      mapped: true,
    };
    this.trace!.points[hand].push(pt);
    this.visitedKeys.add(keyGeom.key);

    const otherHand = hand === "left" ? "right" : "left";
    if (this.swipeClaimed || this.handPressed[otherHand] !== undefined) {
      this.claimSwipe();
      try {
        this.feedbackView?.point(hand, pt);
      } catch {
        /* visual cleanup */
      }
      return;
    }

    // Route 2: ALL 26 [a-z] keys keep their native locked top bar ([ # | D | d ], [ ñ | N | n ], etc.), delayed uniformly to 900ms!
    this.armExtendedHoldTimer(hand, press);
  }

  private armExtendedHoldTimer(hand: "left" | "right", press: ActiveHandPress): void {
    if (press.holdTimer !== undefined || this.swipeClaimed || press.dragged) return;
    const el = press.keyEl;
    const hasExtended = Boolean(el && typeof el.hasAttribute === "function" && el.hasAttribute("data-extended-chars"));
    if (!hasExtended || !el) return;
    const delay = this.options.longPressDelayMs ?? EXTENDED_LONG_PRESS_MS;
    press.holdTimer = setTimeout(() => {
      press.holdTimer = undefined;
      if (this.disposed || this.handPressed[hand] !== press || this.swipeClaimed || press.dragged) return;
      press.extendedMenuOpened = true;
      press.popupRawY = press.lastRawY;
      openNativeExtendedMenuNow(this.binding, el, press.source);
    }, delay);
  }

  private emitSingleKeyTap(press: ActiveHandPress, targetEl?: HTMLElement): void {
    const el = targetEl ?? press.keyEl;
    try {
      if (el && typeof this.binding.keyboard.TypeKey === "function") {
        this.binding.keyboard.TypeKey(el);
        return;
      }
    } catch {
      /* fallback to manager virtual key */
    }
    const rawKey = el?.getAttribute?.("data-key") || press.keyGeom.key;
    this.binding.manager.HandleVirtualKeyDown(rawKey, false);
  }

  private releaseHandPress(hand: "left" | "right", releaseTargetEl?: HTMLElement): void {
    const press = this.handPressed[hand];
    if (!press) return;
    this.clearHoldTimer(hand);
    delete this.handPressed[hand];
    this.suppressVgpUpUntil[hand] = performance.now() + 120;

    try {
      this.feedbackView?.release(hand);
    } catch {
      /* visual cleanup */
    }

    if (!this.swipeClaimed) {
      let chosenExtended: HTMLElement | undefined =
        findExtendedPopupElement(releaseTargetEl) ?? press.hoveredExtendedEl;
      if (press.extendedMenuOpened && !chosenExtended) {
        const hover = this.currentHoverCoords(hand);
        const scale = this.geometry.rectToViewportScale || 1;
        if (hover) {
          chosenExtended = resolvePopupElementAt(this.binding, hover.x * scale, hover.y * scale, hand);
        }
      }
      const wasExtended = press.extendedMenuOpened;
      this.finish("canceled", wasExtended ? "trackpad extended long-press" : "single-key press tap");
      this.emitSingleKeyTap(press, chosenExtended);
      if (wasExtended) {
        purgeLongPressSlots(this.binding, [VZ_TOUCH, press.source]);
      }
      return;
    }

    purgeLongPressSlots(this.binding, [VZ_TOUCH, press.source]);

    if (!this.handPressed.left && !this.handPressed.right && this.trace) {
      const otherHand = hand === "left" ? "right" : "left";
      const { spanRatio } = this.getPanelMetrics(false);
      const singlePadFullCoverage =
        this.options.handoffGraceMs === undefined && spanRatio >= 0.99 && !this.touching[otherHand];
      const grace = singlePadFullCoverage ? 0 : (this.options.handoffGraceMs ?? BIMANUAL_HANDOFF_MS);
      if (grace <= 0) {
        this.completeIfValid();
      } else {
        this.clearHandoffTimer();
        this.handoffTimer = setTimeout(() => {
          this.handoffTimer = undefined;
          if (!this.disposed && !this.handPressed.left && !this.handPressed.right) {
            this.completeIfValid();
          }
        }, grace);
      }
    }
  }

  private onVgpButtonDown = (event: Event): void => {
    if (this.disposed) return;
    const detail = asRecord((event as CustomEvent).detail);
    const source = detail?.source;
    const rawTarget = event.target as HTMLElement | null;
    if (
      (this.handPressed.left || this.handPressed.right) &&
      detail?.is_repeat &&
      rawTarget &&
      typeof rawTarget.closest === "function" &&
      /^[a-z]$/i.test(rawTarget.closest("[data-key]")?.getAttribute("data-key") || "")
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const hand = source === VZ_LPAD ? "left" : source === VZ_RPAD ? "right" : undefined;
    if (!hand) return;

    if (findExtendedPopupElement(rawTarget)) {
      return;
    }

    const keyEl =
      rawTarget && typeof rawTarget.closest === "function"
        ? (rawTarget.closest("[data-key]") as HTMLElement | null)
        : null;
    const rawKey = keyEl?.getAttribute("data-key") || "";

    // Non-alphabet targets (`IME_LUT_Select_0..4`, `IME_LUT_Up/Down`, Space, Enter, Backspace, etc.):
    // Flush any waiting completed swipe immediately, then let native press selection run untouched!
    if (!/^[a-z]$/i.test(rawKey)) {
      if (this.swipeClaimed && this.handoffTimer !== undefined) {
        this.clearHandoffTimer();
        this.completeIfValid();
      }
      return;
    }

    if (!this.handPressed.left && !this.handPressed.right) {
      const synced = this.options.syncGeometry?.() ?? refreshSwipeGeometryIfMoved(this.binding.root, this.geometry)?.geometry;
      if (synced) this.geometry = synced;
    }
    const lower = rawKey.toLowerCase();
    const keyGeom =
      this.geometry.keys.find(item => item.key === lower) ||
      (this.currentHoverCoords(hand) ? hitKeyAt(this.geometry, this.currentHoverCoords(hand)!.x, this.currentHoverCoords(hand)!.y) : undefined);
    if (!keyGeom) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const existing = this.handPressed[hand];
    if (existing) {
      if (!existing.keyEl && keyEl) {
        existing.keyEl = keyEl;
        this.armExtendedHoldTimer(hand, existing);
      }
      return;
    }
    this.beginHandPress(hand, keyGeom, keyEl ?? undefined, source);
  };

  private onVgpButtonUp = (event: Event): void => {
    if (this.disposed) return;
    const detail = asRecord((event as CustomEvent).detail);
    const source = detail?.source;
    const hand = source === VZ_LPAD ? "left" : source === VZ_RPAD ? "right" : undefined;
    if (!hand) return;

    const press = this.handPressed[hand];
    if (!press) {
      if (performance.now() < this.suppressVgpUpUntil[hand]) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    this.releaseHandPress(hand, (event.target as HTMLElement | null) ?? undefined);
  };

  private onButton(
    buttonOrEvent: PadButtonCallbackArg,
    down: boolean,
    sourceType?: number,
    controllerIndex?: number,
    bRepeat?: boolean,
  ): void {
    const normalized = normalizePadButtonArgs(buttonOrEvent, sourceType, controllerIndex, bRepeat);
    if (this.disposed || !normalized || normalized.bRepeat) return;

    const tHand = this.touchHand(normalized.button);
    if (tHand) {
      this.touching[tHand] = down;
      if (!down) {
        this.clearTouchExpiryTimer(tHand);
        this.lastHoverCoords[tHand] = undefined;
        this.lastSeenPadPos[tHand] = undefined;
        this.lastSeenRawForSubframe[tHand] = undefined;
        if (
          this.swipeClaimed &&
          this.handoffTimer !== undefined &&
          !this.handPressed.left &&
          !this.handPressed.right &&
          !this.touching.left &&
          !this.touching.right &&
          this.options.handoffGraceMs === undefined &&
          this.getPanelMetrics(false).spanRatio >= 0.99
        ) {
          this.clearHandoffTimer();
          this.completeIfValid();
        }
      }
      return;
    }

    const pHand = this.pressHand(normalized.button);
    if (pHand) {
      if (down) {
        if (!this.handPressed[pHand]) {
          const padState = pHand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
          const lastEl = padState?.lastElement;
          if (lastEl && findExtendedPopupElement(lastEl)) {
            return;
          }
          const lastKeyEl =
            lastEl && typeof lastEl.closest === "function"
              ? (lastEl.closest("[data-key]") as HTMLElement | null)
              : lastEl ?? null;
          const lastRawKey = lastKeyEl?.getAttribute?.("data-key") || "";
          // If Valve's live trackpad hover explicitly targets a non-[a-z] key (number row, Backspace, Space, Row_IME),
          // flush any pending swipe handoff and defer to native/passive non-alpha click dispatch.
          if (lastRawKey && !/^[a-z]$/i.test(lastRawKey)) {
            if (this.swipeClaimed && this.handoffTimer !== undefined) {
              this.clearHandoffTimer();
              this.completeIfValid();
            }
            return;
          }

          if (!this.handPressed.left && !this.handPressed.right) {
            const synced =
              this.options.syncGeometry?.() ??
              refreshSwipeGeometryIfMoved(this.binding.root, this.geometry)?.geometry;
            if (synced) this.geometry = synced;
          }

          let hover = this.currentHoverCoords(pHand);
          if (!hover) {
            const raw = this.lastRawAnalog[pHand];
            const { kbRect, spanRatio } = this.getPanelMetrics(false);
            if (kbRect && (raw.x !== 0 || raw.y !== 0)) {
              const projected = projectTrackpadAnalog(pHand, raw.x, raw.y, kbRect, this.inputScale, spanRatio);
              if (projected) {
                const scale = this.geometry.rectToViewportScale || 1;
                hover = { x: projected.x / scale, y: projected.y / scale };
                this.lastHoverCoords[pHand] = hover;
              }
            }
          }

          const hit =
            (/^[a-z]$/i.test(lastRawKey)
              ? this.geometry.keys.find(item => item.key === lastRawKey.toLowerCase())
              : undefined) ?? (hover ? hitKeyAt(this.geometry, hover.x, hover.y) : undefined);

          if (hit) {
            this.beginHandPress(
              pHand,
              hit,
              /^[a-z]$/i.test(lastRawKey) ? (lastKeyEl ?? undefined) : undefined,
              pHand === "left" ? VZ_LPAD : VZ_RPAD,
            );
          } else if (this.swipeClaimed && this.handoffTimer !== undefined) {
            this.clearHandoffTimer();
            this.completeIfValid();
          }
        }
      } else if (this.handPressed[pHand]) {
        const padState = pHand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
        this.releaseHandPress(pHand, padState?.lastElement);
      }
      return;
    }
  }

  private resolveScreenCoordinates(
    hand: "left" | "right",
    rawX: number,
    rawY: number,
  ): { x: number; y: number } | undefined {
    const position = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
    const { kbRect, spanRatio } = this.getPanelMetrics(false);

    const clampedToPopup =
      Boolean(this.handPressed[hand]?.extendedMenuOpened) || isPadClampedToExtendedPopup(this.binding, hand);

    if (clampedToPopup && this.swipeClaimed && kbRect && (rawX !== 0 || rawY !== 0)) {
      return projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
    }

    if (position?.active && Number.isFinite(position.x) && Number.isFinite(position.y)) {
      const prevRaw = this.lastSeenRawForSubframe[hand];
      const rawChanged =
        Boolean(prevRaw) && (Math.abs(rawX - prevRaw!.x) > 0.0005 || Math.abs(rawY - prevRaw!.y) > 0.0005);
      if (rawChanged) {
        // Real hardware stream where `(rawX, rawY)` updates continuously: stick to ONE consistent projection
        // source for the entire touch stroke so 60Hz delayed `position.x` NEVER snaps coordinates backward!
        this.lastSeenPadPos[hand] = { x: 1, y: 1 };
      }
      this.lastSeenRawForSubframe[hand] = { x: rawX, y: rawY };

      const liveHardwareStream = Boolean(this.lastSeenPadPos[hand]);
      if (liveHardwareStream && !clampedToPopup && kbRect && kbRect.width > 0) {
        const projected = projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
        if (projected) return projected;
      }
      return { x: position.x, y: position.y };
    }

    if (kbRect && (rawX !== 0 || rawY !== 0)) {
      return projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
    }
    return undefined;
  }

  private onAnalog(pad: number, controller: number, rawX: number, rawY: number): void {
    if (this.disposed) return;
    const hand = this.touchHand(pad);
    if (!hand) return;

    this.touching[hand] = true;
    this.armTouchExpiryTimer(hand);
    this.lastRawAnalog[hand] = { x: rawX, y: rawY };
    const press = this.handPressed[hand];
    if (press) {
      press.lastRawX = rawX;
      press.lastRawY = rawY;
    }

    const coords = this.resolveScreenCoordinates(hand, rawX, rawY);
    if (!coords) return;
    this.lastHoverCoords[hand] = coords;

    if (!press || !this.trace) return;

    // Route 2 locked top-bar handling (>=900ms):
    // - Horizontal thumb sliding stays inside Valve's native 10mm-precision RenderExtendedRowTouchpad (`[# | D | d]`).
    // - Pulling thumb vertically (`|ΔrawY| >= 0.42`) OR unmounting popup (`!popupEl` while moving outside start key)
    //   immediately breaks out of the lock box, remounts the full half-keyboard trackpad, and claims swipe!
    if (!this.swipeClaimed && press.extendedMenuOpened) {
      const anchorRawY = press.popupRawY ?? rawY;
      const brokeOutByRawY = Math.abs(rawY - anchorRawY) >= TRACKPAD_POPUP_BREAKOUT_RAW_Y;
      const scale = this.geometry.rectToViewportScale || 1;
      const popupEl = resolvePopupElementAt(this.binding, coords.x * scale, coords.y * scale, hand);

      if (!brokeOutByRawY && popupEl) {
        press.hoveredExtendedEl = popupEl;
        return;
      }

      const { kbRect, spanRatio } = this.getPanelMetrics(false);
      if (brokeOutByRawY && kbRect && (rawX !== 0 || rawY !== 0)) {
        const projected = projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
        if (projected) {
          coords.x = projected.x;
          coords.y = projected.y;
        }
      }
      press.hoveredExtendedEl = undefined;
      if (brokeOutByRawY) {
        press.dragged = true;
        this.claimSwipe();
      }
    }

    const seg = Math.max(0, this.segIds[hand]);
    const point: TracePoint = {
      time: performance.now(),
      x: coords.x,
      y: coords.y,
      seg,
      rawX,
      rawY,
      controller,
      mapped: true,
    };
    const stream = this.trace.points[hand];
    const prev = stream[stream.length - 1];
    if (prev && prev.seg === seg) {
      const dist = Math.hypot(point.x - prev.x, point.y - prev.y);
      if (dist < 0.75 && point.time - prev.time < 12) return;
      this.streamLengths[hand] += dist;
    }
    stream.push(point);

    const hit = hitKeyAt(this.geometry, point.x, point.y);
    if (hit) this.visitedKeys.add(hit.key);

    if (!press.dragged) {
      const disp = Math.hypot(point.x - press.startPt.x, point.y - press.startPt.y);
      const exited =
        (hit !== undefined && hit.key !== press.keyGeom.key) ||
        outsideRectWithMargin(press.keyGeom, point.x, point.y, press.keyGeom.width * 0.1);
      if (exited && disp >= press.keyGeom.width * 0.46) {
        press.dragged = true;
        this.claimSwipe();
        return;
      }
    }

    if (this.swipeClaimed) {
      try {
        this.feedbackView?.point(hand, point);
      } catch {
        /* visual cleanup */
      }
    }
  }

  private completeIfValid(): void {
    const trace = this.trace;
    if (!trace) return;
    const maxStream = Math.max(this.streamLengths.left, this.streamLengths.right);
    const bothHandsParticipated = trace.points.left.length > 0 && trace.points.right.length > 0;
    const validBimanualWord =
      this.swipeClaimed &&
      (this.visitedKeys.size >= 2 || maxStream >= this.geometry.medianWidth * 0.85 || bothHandsParticipated);
    if (validBimanualWord) {
      this.finish("completed");
    } else {
      this.finish("canceled", "insufficient glide");
    }
  }

  private finish(status: "completed" | "canceled", reason?: string): void {
    this.clearHandoffTimer();
    this.clearHoldTimer("left");
    this.clearHoldTimer("right");
    const trace = this.trace;
    this.trace = undefined;
    this.swipeClaimed = false;
    const fb = this.feedbackView;
    this.feedbackView = undefined;
    this.trailStarted = false;
    if (!trace) return;
    trace.status = status;
    trace.reason = reason;
    trace.endedAt = performance.now();
    try {
      fb?.finish(status);
    } catch {
      /* visual cleanup */
    }
    if (status === "completed") {
      this.options.onComplete(trace);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearTouchExpiryTimer("left");
    this.clearTouchExpiryTimer("right");
    try {
      this.binding.root.removeAttribute?.("data-kb-pad-swipe-active");
      this.binding.keyboard.m_keyboardDiv?.removeAttribute?.("data-kb-pad-swipe-active");
    } catch {
      /* mock DOM without removeAttribute */
    }
    this.releaseHook();
    this.finish("canceled", "capture disposed");
    this.handPressed = {};
    this.touching = { left: false, right: false };
    this.lastHoverCoords = {};
    if (typeof this.binding.root.removeEventListener === "function") {
      this.binding.root.removeEventListener("vgp_onbuttondown", this.onVgpButtonDown as EventListener, true);
      this.binding.root.removeEventListener("vgp_onbuttonup", this.onVgpButtonUp as EventListener, true);
    }
    for (const handle of this.handles.splice(0)) unregisterSubscription(handle);
  }
}
