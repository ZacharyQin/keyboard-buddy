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

/** Apple Magic Trackpad reference dimensions (`160.0 mm × 114.9 mm`, `123.4 Hz` report rate, `IOHIDPointerAccelerator`). */
export const APPLE_MAGIC_TRACKPAD_WIDTH_MM = 160.0;
export const APPLE_MAGIC_TRACKPAD_HEIGHT_MM = 114.9;

export interface TrackpadAccelConfig {
  enabled: boolean;
  minGain: number;
  maxGain: number;
  kneeVelocityMmPerSec: number;
  exponent?: number;
  landingScale?: number;
  yExcessRatio?: number;
}

export interface TrackpadAccelStepResult {
  outRawX: number;
  outRawY: number;
  normX: number;
  normY: number;
  velocityMmPerSec: number;
  gain: number;
}

/**
 * Evaluates the macOS Magic Trackpad-inspired S-curve ballistic gain `G(v)` mapped onto Steam Deck's 32.5 mm pad:
 * - Precision creep (`v << v0`): approaches `minGain` (`0.85x`, finer than stock `1.25x` linear scaling)
 * - Convex mid-band (`(v / v0)^p` with `p = 1.65`, inflection midpoint at `v = v0`, default `55 mm/s`)
 * - High-speed ballistic flick (`v >> v0`): asymptotes smoothly to `maxGain` (`2.45x`, crossing 100% keyboard in ~14 mm)
 */
export function evaluateMagicTrackpadGain(velocityMmPerSec: number, config: TrackpadAccelConfig): number {
  const minG = clamp(Number.isFinite(config.minGain) ? config.minGain : 0.85, 0.4, 2.0);
  const maxG = Math.max(minG, clamp(Number.isFinite(config.maxGain) ? config.maxGain : 2.45, 1.0, 4.0));
  if (!config.enabled || !Number.isFinite(velocityMmPerSec) || velocityMmPerSec <= 0) {
    return config.enabled ? minG : 1.25;
  }
  const knee = clamp(Number.isFinite(config.kneeVelocityMmPerSec) ? config.kneeVelocityMmPerSec : 55, 15, 200);
  const p = Number.isFinite(config.exponent) && config.exponent! > 0.5 ? config.exponent! : 1.65;
  const ratioP = Math.pow(velocityMmPerSec / knee, p);
  const sCurve = ratioP / (1 + ratioP);
  return minG + (maxG - minG) * sCurve;
}

interface HandAccelState {
  active: boolean;
  lastRawX: number;
  lastRawY: number;
  lastAtMs: number;
  emaVelMmPerSec: number;
  normX: number;
  normY: number;
}

/**
 * Stateful per-hand (`left` / `right`) anchored ballistic trackpad accelerator for Virtual Keyboard cursor & swipe.
 * - Preserves touch-down spatial intuition (`norm0 = clamp(raw0 * 1.20, -1, 1)`) with zero landing jump (macOS stroke-start rule).
 * - Applies velocity-dependent Magic Trackpad S-curve gain on incremental deltas with anisotropic Y damping (`0.62`)
 *   to prevent row overshoot during fast horizontal sweeps, plus smooth outer-rim catch-up (`|raw| > 0.78`) so slow creeps
 *   never run out of physical pad before reaching outer keys (`q`, `p`, `Backspace`).
 */
export class TrackpadBallisticAccelerator {
  private readonly hands: Record<"left" | "right", HandAccelState> = {
    left: { active: false, lastRawX: 0, lastRawY: 0, lastAtMs: 0, emaVelMmPerSec: 0, normX: 0, normY: 0 },
    right: { active: false, lastRawX: 0, lastRawY: 0, lastAtMs: 0, emaVelMmPerSec: 0, normX: 0, normY: 0 },
  };

  reset(hand?: "left" | "right"): void {
    const targets: Array<"left" | "right"> = hand ? [hand] : ["left", "right"];
    for (const h of targets) {
      this.hands[h].active = false;
      this.hands[h].emaVelMmPerSec = 0;
      this.hands[h].lastAtMs = 0;
    }
  }

  transform(
    hand: "left" | "right",
    rawX: number,
    rawY: number,
    nowMs: number,
    config: TrackpadAccelConfig,
    downstreamScale = 1.25,
  ): TrackpadAccelStepResult {
    const effDownScale = Number.isFinite(downstreamScale) && downstreamScale > 0.2 ? downstreamScale : 1.25;
    if (!config.enabled || !Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      this.hands[hand].active = false;
      const nx = clamp(rawX * effDownScale, -1, 1);
      const ny = clamp(rawY * effDownScale, -1, 1);
      return {
        outRawX: rawX,
        outRawY: rawY,
        normX: nx,
        normY: ny,
        velocityMmPerSec: 0,
        gain: effDownScale,
      };
    }

    const st = this.hands[hand];
    const dtMs = nowMs - st.lastAtMs;
    if (!st.active || !Number.isFinite(dtMs) || dtMs < 0 || dtMs > 95) {
      const landS = config.landingScale ?? 1.2;
      const nx = clamp(rawX * landS, -1, 1);
      const ny = clamp(rawY * landS, -1, 1);
      st.active = true;
      st.lastRawX = rawX;
      st.lastRawY = rawY;
      st.lastAtMs = nowMs;
      st.emaVelMmPerSec = 0;
      st.normX = nx;
      st.normY = ny;
      return {
        outRawX: clamp(nx / effDownScale, -1, 1),
        outRawY: clamp(ny / effDownScale, -1, 1),
        normX: nx,
        normY: ny,
        velocityMmPerSec: 0,
        gain: clamp(config.minGain, 0.4, 2.0),
      };
    }

    const dxRaw = rawX - st.lastRawX;
    const dyRaw = rawY - st.lastRawY;
    st.lastRawX = rawX;
    st.lastRawY = rawY;
    st.lastAtMs = nowMs;

    // Guard against batched IPC packets (<2.5ms) artificially inflating convex velocity gain
    const effDtSec = Math.max(0.0025, dtMs * 0.001);
    const stepMm = STEAM_DECK_PAD_HALF_MM * Math.hypot(dxRaw, dyRaw);
    const instVel = stepMm / effDtSec;
    st.emaVelMmPerSec = st.emaVelMmPerSec <= 0 ? instVel * 0.55 : st.emaVelMmPerSec * 0.58 + instVel * 0.42;

    let gainX = evaluateMagicTrackpadGain(st.emaVelMmPerSec, config);
    const yRatio = config.yExcessRatio ?? 0.62;
    let gainY = gainX > 1.0 ? 1.0 + (gainX - 1.0) * yRatio : gainX;

    // Smooth outer-rim catch-up (`|raw| > 0.78` moving outward) so slow creeps never run out of physical pad
    if (Math.abs(rawX) > 0.78 && rawX * dxRaw > 0) {
      const targetEdge = rawX > 0 ? 1 : -1;
      const remNorm = Math.abs(targetEdge - st.normX);
      const remRaw = Math.max(0.05, 0.96 - Math.abs(rawX));
      gainX = Math.max(gainX, Math.min(3.4, remNorm / remRaw));
    }
    if (Math.abs(rawY) > 0.78 && rawY * dyRaw > 0) {
      const targetEdge = rawY > 0 ? 1 : -1;
      const remNorm = Math.abs(targetEdge - st.normY);
      const remRaw = Math.max(0.05, 0.96 - Math.abs(rawY));
      gainY = Math.max(gainY, Math.min(3.0, remNorm / remRaw));
    }

    st.normX = clamp(st.normX + dxRaw * gainX, -1, 1);
    st.normY = clamp(st.normY + dyRaw * gainY, -1, 1);

    return {
      outRawX: clamp(st.normX / effDownScale, -1, 1),
      outRawY: clamp(st.normY / effDownScale, -1, 1),
      normX: st.normX,
      normY: st.normY,
      velocityMmPerSec: Number(st.emaVelMmPerSec.toFixed(2)),
      gain: Number(gainX.toFixed(3)),
    };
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
      const prevPos = this.lastSeenPadPos[hand];
      const prevRaw = this.lastSeenRawForSubframe[hand];
      const posChanged = !prevPos || Math.abs(position.x - prevPos.x) > 0.05 || Math.abs(position.y - prevPos.y) > 0.05;
      const rawChanged =
        Boolean(prevRaw) && (Math.abs(rawX - prevRaw!.x) > 0.002 || Math.abs(rawY - prevRaw!.y) > 0.002);
      this.lastSeenPadPos[hand] = { x: position.x, y: position.y };
      this.lastSeenRawForSubframe[hand] = { x: rawX, y: rawY };

      // Between 60Hz rAF cursor updates, Valve's `position.x/y` stands still while 250Hz `(rawX, rawY)` advances:
      // project directly via cached `kbRect` (0 DOM reflows!) for sub-frame smooth trajectories.
      if (!posChanged && rawChanged && !clampedToPopup && kbRect && kbRect.width > 0 && (rawX !== 0 || rawY !== 0)) {
        return projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale, spanRatio);
      }

      if (posChanged && !clampedToPopup && kbRect && kbRect.width > 0 && Math.abs(rawX) > 0.2) {
        const spanW = kbRect.width * spanRatio;
        const left = hand === "left" ? kbRect.x : kbRect.x + kbRect.width * (1 - spanRatio);
        const tx = (position.x - left) / spanW;
        const unclamped = 2 * tx - 1;
        if (Math.abs(unclamped) < 0.96) {
          const est = unclamped / rawX;
          if (Number.isFinite(est) && est >= 1.0 && est <= 1.6) {
            this.inputScale = est;
          }
        }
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
