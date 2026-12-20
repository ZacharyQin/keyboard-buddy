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
  unregister(): void;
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

export interface TrackpadInput {
  RegisterForAnalog(callback: (pad: number, controller: number, x: number, y: number) => void): Subscription;
  RegisterForGamepadButtonDown(callback: (event: PadButtonEvent) => void): Subscription;
  RegisterForGamepadButtonUp(callback: (event: PadButtonEvent) => void): Subscription;
}

export interface NativeKeyboard {
  m_keyboardDiv: HTMLElement;
  m_trackpadInput?: TrackpadInput;
  m_leftTrackpad?: { x: number; y: number; active: boolean };
  m_rightTrackpad?: { x: number; y: number; active: boolean };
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
  };
  CancelLongPressTimer?: () => void;
  DismissLongPress?: () => void;
  ClearHoldTarget?: () => void;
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

// SteamUI v.pR gamepad enum (chunk~fac4c69429.js): LSTICK_TOUCH=17, RSTICK_TOUCH=18, LPAD_TOUCH=19, LPAD_CLICK=20, RPAD_TOUCH=21, RPAD_CLICK=22
const DEFAULT_LPAD_TOUCH = 19;
const DEFAULT_RPAD_TOUCH = 21;
const TRACKPAD_HALF_SPAN_RATIO = 0.55;
const LONG_PRESS_LOCK_MS = 430;
const BIMANUAL_HANDOFF_MS = 185;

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
 * Mirrors Valve's `Pe` TouchpadPointerContainer 55%/55% keyboard projection:
 * - LeftTrackpad:  left = kb.x,               width = 0.55 * kb.width (0% ~ 55%)
 * - RightTrackpad: left = kb.x + 0.45 * kb.w, width = 0.55 * kb.width (45% ~ 100%)
 * Used to recover Frame-1 coordinates when Valve's `Pe` is still unmounted (`!a?.active`).
 */
export function projectTrackpadAnalog(
  hand: "left" | "right",
  rawX: number,
  rawY: number,
  kbRect: { x: number; y: number; width: number; height: number },
  inputScale = 1.25,
): { x: number; y: number } | undefined {
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || kbRect.width <= 0 || kbRect.height <= 0) return undefined;
  const spanWidth = kbRect.width * TRACKPAD_HALF_SPAN_RATIO;
  const left = hand === "left" ? kbRect.x : kbRect.x + kbRect.width * (1 - TRACKPAD_HALF_SPAN_RATIO);
  const tx = 0.5 * (1 + clamp(rawX * inputScale, -1, 1));
  const ty = 0.5 * (1 - clamp(rawY * inputScale, -1, 1));
  return {
    x: left + spanWidth * tx,
    y: kbRect.y + kbRect.height * ty,
  };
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
  const bindings = new Map<HTMLElement, { binding: KeyboardBinding; cleanup: () => void }>();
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
      const observer = new MutationObserver(mutations => {
        for (const m of mutations) {
          if (m.addedNodes.length > 0 || m.removedNodes.length > 0) {
            queueScan();
            return;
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
      if (old && old.binding.keyboard.m_keyboardDiv.isConnected) continue;
      if (old) {
        old.cleanup();
        bindings.delete(root);
        detached(old.binding);
      }
      const keyboard = findKeyboard(root);
      const manager = keyboard?.props?.VirtualKeyboardManager;
      if (!keyboard || !manager) continue;

      let rect = root.getBoundingClientRect();
      const binding: KeyboardBinding = {
        id: nextId++,
        root,
        keyboard,
        manager,
        padButtons: findPadButtons(root, keyboard),
      };
      const geometryChanged = () => {
        const next = root.getBoundingClientRect();
        if (next.x === rect.x && next.y === rect.y && next.width === rect.width && next.height === rect.height) return;
        rect = next;
        invalidated(binding, "geometry");
      };
      const view = root.ownerDocument.defaultView;
      const resize = view && typeof view.ResizeObserver === "function" ? new view.ResizeObserver(geometryChanged) : undefined;
      resize?.observe(root);
      view?.addEventListener("resize", geometryChanged);
      const cleanup = () => {
        resize?.disconnect();
        view?.removeEventListener("resize", geometryChanged);
      };
      bindings.set(root, { binding, cleanup });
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

  scan();
  if (typeof window !== "undefined") timer = window.setInterval(scan, 1500);

  return {
    scan,
    stop() {
      if (stopped) return;
      stopped = true;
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

export function purgeNativeTouchState(binding: KeyboardBinding): void {
  const kb = binding.keyboard;
  try {
    kb.CancelLongPressTimer?.();
    kb.DismissLongPress?.();
    kb.ClearHoldTarget?.();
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
  onComplete(trace: InputTrace): void;
}

export class NativeTouchCapture {
  private disposed = false;
  private sequence?: {
    id: number;
    startKey: KeyGeometry;
    startedAt: number;
    claimed: boolean;
    visitedKeys: Set<string>;
    pathLength: number;
    trace: InputTrace;
    feedback?: CaptureFeedback;
  };
  private readonly binding: KeyboardBinding;
  private readonly geometry: SwipeGeometry;
  private readonly options: TouchCaptureOptions;

  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: TouchCaptureOptions) {
    this.binding = binding;
    this.geometry = geometry;
    this.options = options;
    const doc = binding.root.ownerDocument;
    doc.addEventListener("touchstart", this.onTouchStart, { capture: true, passive: false });
    doc.addEventListener("touchmove", this.onTouchMove, { capture: true, passive: false });
    doc.addEventListener("touchend", this.onTouchEnd, { capture: true, passive: false });
    doc.addEventListener("touchcancel", this.onTouchCancel, { capture: true, passive: false });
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

  private finish(status: "completed" | "canceled", reason?: string): void {
    const seq = this.sequence;
    if (!seq) return;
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
        this.sequence = undefined;
      }
      return;
    }
    if (event.touches.length !== 1 || event.changedTouches.length !== 1) return;
    if (this.binding.keyboard.state?.longPressRow != null) return;

    const touch = event.changedTouches[0];
    const now = performance.now();
    const pt = this.mapTouch(touch, now);
    const target = touch.target as HTMLElement | null;
    const domKey =
      target && typeof target.closest === "function" && this.binding.root.contains(target)
        ? target.closest<HTMLElement>("[data-key]")?.getAttribute("data-key")?.toLowerCase() || ""
        : "";
    const startKey =
      (/^[a-z]$/.test(domKey) ? this.geometry.keys.find(item => item.key === domKey) : undefined) ||
      hitKeyAt(this.geometry, pt.x, pt.y);
    if (!startKey) return;

    this.sequence = {
      id: touch.identifier,
      startKey,
      startedAt: now,
      claimed: false,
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
  };

  private onTouchMove = (event: TouchEvent): void => {
    const seq = this.sequence;
    if (!seq) return;
    if (!seq.claimed) {
      const now = performance.now();
      if (
        event.touches.length > 1 ||
        now - seq.startedAt >= LONG_PRESS_LOCK_MS ||
        this.binding.keyboard.state?.longPressRow != null
      ) {
        this.sequence = undefined;
        return;
      }
    }
    const touch = Array.from(event.changedTouches).find(item => item.identifier === seq.id);
    if (!touch) return;
    const pt = this.mapTouch(touch);
    const pts = seq.trace.points.touch;
    const prev = pts[pts.length - 1];
    seq.pathLength += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    pts.push(pt);
    const hit = hitKeyAt(this.geometry, pt.x, pt.y);
    if (hit) seq.visitedKeys.add(hit.key);

    if (!seq.claimed) {
      const disp = Math.hypot(pt.x - pts[0].x, pt.y - pts[0].y);
      const exitedStart =
        (hit !== undefined && hit.key !== seq.startKey.key) ||
        outsideRectWithMargin(seq.startKey, pt.x, pt.y, seq.startKey.width * 0.1);
      if (exitedStart && disp >= seq.startKey.width * 0.52) {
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
    this.finish("canceled", "capture disposed");
    const doc = this.binding.root.ownerDocument;
    doc.removeEventListener("touchstart", this.onTouchStart, true);
    doc.removeEventListener("touchmove", this.onTouchMove, true);
    doc.removeEventListener("touchend", this.onTouchEnd, true);
    doc.removeEventListener("touchcancel", this.onTouchCancel, true);
  }
}

export interface PadCaptureOptions {
  feedback?: CaptureFeedback | (() => CaptureFeedback | undefined);
  handoffGraceMs?: number;
  onComplete(trace: InputTrace): void;
}

/**
 * Cooperative bimanual dual-trackpad capture for spelling ONE single word/phrase across
 * Left (0%~55%) and Right (45%~100%) keyboard halves:
 * - Zero L2/R2 trigger required; any click/button press aborts swipe into native single-key tap.
 * - Tracks per-pad lift-and-reland sub-stroke IDs (`seg`) so multi-touch ping-pong across both
 *   pads (e.g. R:'k' -> L:'e' -> R:'y' -> L:'b' -> R:'o' -> L:'a-r-d') synthesizes ONE word
 *   without interpolating fake mid-air lines.
 * - Recovers Frame-1 coordinates directly from `(rawX, rawY)` when Valve's `Pe` is unmounted.
 */
export class DualPadSwipeCapture {
  private disposed = false;
  private activeContacts = new Set<string>();
  private suppressedByClick = false;
  private trace?: InputTrace;
  private visitedKeys = new Set<string>();
  private streamLengths: { left: number; right: number } = { left: 0, right: 0 };
  private segIds: { left: number; right: number } = { left: -1, right: -1 };
  private handTouching: { left: boolean; right: boolean } = { left: false, right: false };
  private inputScale = 1.25;
  private feedbackView?: CaptureFeedback;
  private trailStarted = false;
  private handoffTimer: ReturnType<typeof setTimeout> | undefined;
  private handles: Subscription[] = [];

  private readonly binding: KeyboardBinding;
  private readonly geometry: SwipeGeometry;
  private readonly options: PadCaptureOptions;

  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: PadCaptureOptions) {
    this.binding = binding;
    this.geometry = geometry;
    this.options = options;
    const input = binding.keyboard.m_trackpadInput;
    if (!input) return;
    this.handles.push(
      input.RegisterForAnalog((pad, controller, x, y) => this.onAnalog(pad, controller, x, y)),
      input.RegisterForGamepadButtonDown(event => this.onButton(event, true)),
      input.RegisterForGamepadButtonUp(event => this.onButton(event, false)),
    );
  }

  private padHand(button: number): "left" | "right" | undefined {
    if (button === this.binding.padButtons.left) return "left";
    if (button === this.binding.padButtons.right) return "right";
    return undefined;
  }

  private isCapacitiveStickTouch(button: number): boolean {
    const lpad = this.binding.padButtons.left;
    return button === lpad - 2 || button === lpad - 1 || button === 17 || button === 18 || button === 42 || button === 43;
  }

  private clearHandoffTimer(): void {
    if (this.handoffTimer !== undefined) {
      clearTimeout(this.handoffTimer);
      this.handoffTimer = undefined;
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
    this.handTouching = { left: false, right: false };
    this.trailStarted = false;
  }

  private abortByClick(): void {
    this.suppressedByClick = true;
    this.clearHandoffTimer();
    this.finish("canceled", "button click");
  }

  private onButton(event: PadButtonEvent, down: boolean): void {
    if (this.disposed || event.bRepeat || event.repeat) return;
    const hand = this.padHand(event.button);
    if (!hand) {
      if (down && !this.isCapacitiveStickTouch(event.button)) {
        this.abortByClick();
      }
      return;
    }

    const contactKey = `${hand}:${event.controllerIndex ?? 0}`;
    if (down) {
      this.clearHandoffTimer();
      this.activeContacts.add(contactKey);
      if (this.binding.keyboard.state?.bLeftTrackpadDown || this.binding.keyboard.state?.bRightTrackpadDown) {
        this.abortByClick();
        return;
      }
      if (!this.suppressedByClick) {
        this.ensureSession();
        if (!this.handTouching[hand]) {
          this.handTouching[hand] = true;
          this.segIds[hand] += 1;
        }
      }
    } else {
      this.activeContacts.delete(contactKey);
      const anySameHandLeft = [...this.activeContacts].some(k => k.startsWith(`${hand}:`));
      if (!anySameHandLeft) {
        this.handTouching[hand] = false;
      }
      try {
        this.feedbackView?.release(hand);
      } catch {
        /* visual cleanup */
      }
      if (this.activeContacts.size === 0) {
        if (this.suppressedByClick) {
          this.suppressedByClick = false;
          this.finish("canceled", "click session ended");
          return;
        }
        if (this.trace) {
          const grace = this.options.handoffGraceMs ?? BIMANUAL_HANDOFF_MS;
          if (grace <= 0) {
            this.completeIfValid();
          } else {
            this.clearHandoffTimer();
            this.handoffTimer = setTimeout(() => {
              this.handoffTimer = undefined;
              if (!this.disposed && this.activeContacts.size === 0 && !this.suppressedByClick) {
                this.completeIfValid();
              }
            }, grace);
          }
        }
      }
    }
  }

  private resolveScreenCoordinates(
    hand: "left" | "right",
    rawX: number,
    rawY: number,
  ): { x: number; y: number } | undefined {
    const position = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad;
    const kbRect =
      typeof this.binding.root.getBoundingClientRect === "function"
        ? this.binding.root.getBoundingClientRect()
        : undefined;

    if (position?.active && Number.isFinite(position.x) && Number.isFinite(position.y)) {
      if (kbRect && kbRect.width > 0 && Math.abs(rawX) > 0.15) {
        const spanW = kbRect.width * TRACKPAD_HALF_SPAN_RATIO;
        const left = hand === "left" ? kbRect.x : kbRect.x + kbRect.width * (1 - TRACKPAD_HALF_SPAN_RATIO);
        const tx = (position.x - left) / spanW;
        const unclamped = 2 * tx - 1;
        if (Math.abs(unclamped) < 0.96) {
          const est = unclamped / rawX;
          if (Number.isFinite(est) && est >= 0.5 && est <= 2.5) {
            this.inputScale = est;
          }
        }
      }
      return { x: position.x, y: position.y };
    }

    // Frame-1 fallback when Valve's Pe component has not mounted TouchpadPointerContainer yet
    if (kbRect && (rawX !== 0 || rawY !== 0)) {
      return projectTrackpadAnalog(hand, rawX, rawY, kbRect, this.inputScale);
    }
    return undefined;
  }

  private onAnalog(pad: number, controller: number, rawX: number, rawY: number): void {
    if (this.disposed || this.suppressedByClick) return;
    const hand = this.padHand(pad);
    if (!hand) return;
    if (this.binding.keyboard.state?.bLeftTrackpadDown || this.binding.keyboard.state?.bRightTrackpadDown) {
      this.abortByClick();
      return;
    }

    const coords = this.resolveScreenCoordinates(hand, rawX, rawY);
    if (!coords) return;

    const contactKey = `${hand}:${controller ?? 0}`;
    if (!this.activeContacts.has(contactKey)) {
      this.clearHandoffTimer();
      this.activeContacts.add(contactKey);
    }
    this.ensureSession();
    if (!this.handTouching[hand]) {
      this.handTouching[hand] = true;
      this.segIds[hand] += 1;
    }

    const trace = this.trace!;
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
    const stream = trace.points[hand];
    const prev = stream[stream.length - 1];
    if (prev && prev.seg === seg) {
      const dist = Math.hypot(point.x - prev.x, point.y - prev.y);
      if (dist < 0.75 && point.time - prev.time < 12) return;
      this.streamLengths[hand] += dist;
    }
    stream.push(point);
    const hit = hitKeyAt(this.geometry, point.x, point.y);
    if (hit) this.visitedKeys.add(hit.key);

    const maxStream = Math.max(this.streamLengths.left, this.streamLengths.right);
    const multiTouchActive = trace.points.left.length > 0 && trace.points.right.length > 0;
    if (!this.trailStarted && (maxStream >= this.geometry.medianWidth * 0.5 || (multiTouchActive && this.visitedKeys.size >= 2))) {
      this.trailStarted = true;
      this.feedbackView = this.createFeedback();
      try {
        for (const p of trace.points.left) this.feedbackView?.point("left", p);
        for (const p of trace.points.right) this.feedbackView?.point("right", p);
      } catch {
        /* visual cleanup */
      }
      return;
    }

    if (this.trailStarted) {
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
      this.visitedKeys.size >= 2 && (maxStream >= this.geometry.medianWidth * 0.9 || bothHandsParticipated);
    if (validBimanualWord) {
      this.finish("completed");
    } else {
      this.finish("canceled", "insufficient glide");
    }
  }

  private finish(status: "completed" | "canceled", reason?: string): void {
    this.clearHandoffTimer();
    const trace = this.trace;
    this.trace = undefined;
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
    this.finish("canceled", "capture disposed");
    for (const handle of this.handles.splice(0)) handle.unregister();
    this.activeContacts.clear();
  }
}
