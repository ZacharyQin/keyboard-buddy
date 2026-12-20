import type { CaptureFeedback, FeedbackKey } from "./feedback.ts";
import type { InputTrace, KeyGeometry, SwipeGeometry, TracePoint } from "./decoder.ts";

export interface Subscription { unregister(): void }
export interface Notification { Register(callback: () => void): Subscription }
export interface KeyboardManager { HandleVirtualKeyDown(text: string, shifted?: boolean): void; m_currentVirtualKeyboardRef?: object | null }
export interface InputContext { get_engine?(): Promise<{ get_name?(): Promise<string> }>; process_key_event?(keyval: number, keycode: number, modifiers: number): Promise<boolean> }
export interface TrackpadInput {
  RegisterForAnalog(callback: (pad: number, controller: number, x: number, y: number) => void): Subscription;
  RegisterForGamepadButtonDown(callback: (event: PadButtonEvent) => void): Subscription;
  RegisterForGamepadButtonUp(callback: (event: PadButtonEvent) => void): Subscription;
}
export interface PadButtonEvent { button: number; controllerIndex?: number; bRepeat?: boolean; repeat?: boolean }
export interface NativeKeyboard {
  m_keyboardDiv: HTMLElement;
  m_trackpadInput?: TrackpadInput;
  m_leftTrackpad?: { x: number; y: number; active: boolean };
  m_rightTrackpad?: { x: number; y: number; active: boolean };
  context?: InputContext | null;
  props?: { VirtualKeyboardManager?: KeyboardManager };
  state?: { bLeftTrackpadDown?: boolean; bRightTrackpadDown?: boolean; standardLayout?: unknown; layoutState?: number };
  TypeKeyInternal?: (key: { strKey: string }) => void;
  OnLeftTrackpadAnalog?: unknown;
  OnRightTrackpadAnalog?: unknown;
}
export interface KeyboardBinding { id: number; root: HTMLElement; keyboard: NativeKeyboard; manager: KeyboardManager; padButtons: { left?: number; right?: number } }
export interface SwipeGeometryResult { geometry: SwipeGeometry; feedbackKeys: FeedbackKey[] }

function asRecord(value: unknown): Record<string, any> | undefined { return value !== null && (typeof value === "object" || typeof value === "function") ? value as Record<string, any> : undefined }
interface Fiber { stateNode?: unknown; memoizedProps?: Record<string, any>; return?: Fiber | null; child?: Fiber | null; sibling?: Fiber | null }
function elementFiber(element: Element): Fiber | undefined { const name = Object.getOwnPropertyNames(element).find(key => key.startsWith("__reactFiber$")); return name ? asRecord(Object.getOwnPropertyDescriptor(element, name)?.value) as Fiber | undefined : undefined }
function* descendants(root: Fiber): Generator<Fiber> { const stack = [root], seen = new Set<Fiber>(); while (stack.length) { const node = stack.pop()!; if (seen.has(node)) continue; seen.add(node); yield node; if (node.child) stack.push(node.child); if (node.sibling) stack.push(node.sibling); } }
function findKeyboard(root: HTMLElement): NativeKeyboard | undefined {
  const fiber = elementFiber(root); if (!fiber) return undefined;
  for (const node of descendants(fiber)) {
    const candidate = asRecord(node.stateNode);
    const div = asRecord(candidate?.m_keyboardDiv);
    const input = asRecord(candidate?.m_trackpadInput);
    const manager = asRecord(asRecord(candidate?.props)?.VirtualKeyboardManager);
    if (div?.nodeType === 1 && (div === root || root.contains(div as HTMLElement)) && typeof manager?.HandleVirtualKeyDown === "function" && (typeof input?.RegisterForAnalog === "function" || !candidate?.m_trackpadInput)) return candidate as NativeKeyboard;
  }
  return undefined;
}
function findPadButtons(root: HTMLElement, keyboard: NativeKeyboard): { left?: number; right?: number } {
  const result: { left?: number; right?: number } = {};
  const fiber = elementFiber(root);
  if (!fiber) return result;
  for (const node of descendants(fiber)) {
    const props = node.memoizedProps;
    if (typeof props?.trackpad !== "number") continue;
    if (props.fnCallback === keyboard.OnLeftTrackpadAnalog) result.left = props.trackpad;
    if (props.fnCallback === keyboard.OnRightTrackpadAnalog) result.right = props.trackpad;
  }
  return result;
}
function keyboardRoots(): HTMLElement[] {
  const documents = new Set<Document>();
  if (typeof document !== "undefined") documents.add(document);
  if (typeof window !== "undefined") {
    const host = asRecord(window)?.SteamUIStore;
    const store = asRecord(host)?.WindowStore;
    const collection = asRecord(store)?.SteamUIWindows;
    const values = typeof collection?.values === "function" ? collection.values() as Iterable<unknown> : [];
    for (const value of values) {
      const candidate = asRecord(asRecord(value)?.BrowserWindow)?.document;
      if (candidate && (candidate as Document).nodeType === 9) documents.add(candidate as Document);
    }
  }
  return [...documents].flatMap(owner => Array.from(owner.querySelectorAll<HTMLElement>('[id="virtual keyboard"]')));
}
export function extractSwipeGeometry(root: HTMLElement): SwipeGeometryResult | undefined {
  const feedbackKeys: FeedbackKey[] = [];
  const keys: KeyGeometry[] = [];
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-key]"))) {
    const key = element.getAttribute("data-key")?.toLowerCase() || "";
    if (!/^[a-z]$/.test(key)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    const geometry = { key, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    keys.push(geometry); feedbackKeys.push({ element, rect: geometry });
  }
  const unique = new Set(keys.map(key => key.key));
  return unique.size === 26 ? { geometry: { keys }, feedbackKeys } : undefined;
}

export interface NativeWatcher { stop(): void; scan(): void }
export function watchKeyboards(attached: (binding: KeyboardBinding) => void, detached: (binding: KeyboardBinding) => void, invalidated: (binding: KeyboardBinding, reason: "target" | "geometry") => void): NativeWatcher {
  const bindings = new Map<HTMLElement, { binding: KeyboardBinding; cleanup: () => void }>();
  let nextId = 1, stopped = false, timer: ReturnType<typeof setInterval> | undefined;
  const scan = () => {
    if (stopped) return;
    const roots = new Set(keyboardRoots());
    for (const root of roots) {
      const old = bindings.get(root); if (old && old.binding.keyboard.m_keyboardDiv.isConnected) continue;
      if (old) { old.cleanup(); bindings.delete(root); detached(old.binding); }
      const keyboard = findKeyboard(root); const manager = keyboard?.props?.VirtualKeyboardManager;
      if (!keyboard || !manager) continue;
      let rect = root.getBoundingClientRect();
      const geometryChanged = () => { const next = root.getBoundingClientRect(); if (next.x === rect.x && next.y === rect.y && next.width === rect.width && next.height === rect.height) return; rect = next; invalidated(binding, "geometry"); };
      const binding = { id: nextId++, root, keyboard, manager, padButtons: findPadButtons(root, keyboard) };
      const view = root.ownerDocument.defaultView;
      const resize = view ? new view.ResizeObserver(geometryChanged) : undefined; resize?.observe(root);
      view?.addEventListener("resize", geometryChanged);
      const cleanup = () => { resize?.disconnect(); view?.removeEventListener("resize", geometryChanged); };
      bindings.set(root, { binding, cleanup }); attached(binding);
    }
    for (const [root, entry] of bindings) if (!roots.has(root) || !root.isConnected) { entry.cleanup(); bindings.delete(root); detached(entry.binding); }
  };
  scan();
  if (typeof window !== "undefined") timer = window.setInterval(scan, 1000);
  return { scan, stop() { if (stopped) return; stopped = true; if (timer !== undefined) clearInterval(timer); for (const entry of bindings.values()) { entry.cleanup(); detached(entry.binding); } bindings.clear(); } };
}

export interface TouchCaptureOptions { thresholdRatio?: number; feedback?: CaptureFeedback | (() => CaptureFeedback); onComplete(trace: InputTrace): void; onError?(error: unknown): void }
export class NativeTouchCapture {
  private disposed = false;
  private sequence?: { id: number; threshold: number; trace: InputTrace; claimed: boolean; target: EventTarget | null; feedback?: CaptureFeedback };
  private readonly binding: KeyboardBinding;
  private readonly geometry: SwipeGeometry;
  private readonly options: TouchCaptureOptions;
  constructor(binding: KeyboardBinding, geometry: SwipeGeometry, options: TouchCaptureOptions) {
    this.binding = binding; this.geometry = geometry; this.options = options;
    const document = binding.root.ownerDocument;
    document.addEventListener("touchstart", this.onTouchStart, { capture: true, passive: false });
    document.addEventListener("touchmove", this.onTouchMove, { capture: true, passive: false });
    document.addEventListener("touchend", this.onTouchEnd, { capture: true, passive: false });
    document.addEventListener("touchcancel", this.onTouchCancel, { capture: true, passive: false });
  }
  private point(touch: Touch): TracePoint { return { time: performance.now(), x: touch.clientX, y: touch.clientY, mapped: true, contact: touch.identifier }; }
  private feedback(): CaptureFeedback | undefined { const value = this.options.feedback; return typeof value === "function" ? value() : value; }
  private finish(status: "completed" | "canceled", reason?: string): void {
    const sequence = this.sequence; if (!sequence) return; this.sequence = undefined; sequence.trace.status = status; sequence.trace.reason = reason; sequence.trace.endedAt = performance.now();
    sequence.trace.events.push({ hand: "touch", kind: status === "completed" ? "contact-up" : "cancel", time: sequence.trace.endedAt, contact: sequence.id });
   
    try { sequence.feedback?.finish(status); } catch { /* visual cleanup */ }
    if (status === "completed" && sequence.claimed) this.options.onComplete(sequence.trace);
  }
  private onTouchStart = (event: TouchEvent): void => {
    if (this.disposed || this.sequence || event.touches.length !== 1 || event.changedTouches.length !== 1) return;
    const touch = event.changedTouches[0]; const target = touch.target as HTMLElement | null; if (!target || typeof target.closest !== "function" || !this.binding.root.contains(target)) return;
    const key = target.closest<HTMLElement>("[data-key]")?.getAttribute("data-key")?.toLowerCase() || "";
    if (!/^[a-z]$/.test(key)) return;
    const width = this.geometry.keys.find(item => item.key.toLowerCase() === key)?.width || 0; if (!width) return;
    this.sequence = { id: touch.identifier, threshold: width * Math.max(.15, Math.min(1, this.options.thresholdRatio ?? .35)), target, claimed: false, trace: { bindingId: this.binding.id, mode: "touch", startedAt: performance.now(), status: "recording", points: { touch: [this.point(touch)], left: [], right: [] }, contacts: [{ hand: "touch", down: true, time: performance.now() }], events: [{ hand: "touch", kind: "contact-down", time: performance.now(), contact: touch.identifier }] } };
  };
  private onTouchMove = (event: TouchEvent): void => { const sequence = this.sequence; if (!sequence) return; const touch = Array.from(event.changedTouches).find(item => item.identifier === sequence.id); if (!touch) return; const point = this.point(touch); sequence.trace.points.touch.push(point); if (!sequence.claimed && Math.hypot(point.x - sequence.trace.points.touch[0].x, point.y - sequence.trace.points.touch[0].y) >= sequence.threshold) { sequence.claimed = true; sequence.feedback = this.feedback(); event.preventDefault(); event.stopImmediatePropagation(); try { sequence.feedback?.point("touch", sequence.trace.points.touch[0]); } catch { /* visual cleanup */ } } if (sequence.claimed) { event.preventDefault(); event.stopImmediatePropagation(); try { sequence.feedback?.point("touch", point); } catch { /* visual cleanup */ } } };
  private onTouchEnd = (event: TouchEvent): void => { this.endTouch(event, "completed"); };
  private onTouchCancel = (event: TouchEvent): void => { this.endTouch(event, "canceled"); };
  private endTouch(event: TouchEvent, status: "completed" | "canceled"): void { const sequence = this.sequence; if (!sequence || !Array.from(event.changedTouches).some(touch => touch.identifier === sequence.id)) return; if (sequence.claimed) { event.preventDefault(); event.stopImmediatePropagation(); } const touch = Array.from(event.changedTouches).find(item => item.identifier === sequence.id); if (touch) sequence.trace.points.touch.push(this.point(touch)); this.finish(status); }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.finish("canceled", "capture disposed"); const document = this.binding.root.ownerDocument; document.removeEventListener("touchstart", this.onTouchStart, true); document.removeEventListener("touchmove", this.onTouchMove, true); document.removeEventListener("touchend", this.onTouchEnd, true); document.removeEventListener("touchcancel", this.onTouchCancel, true); }
}

export interface PadCaptureOptions { feedback?: CaptureFeedback | (() => CaptureFeedback); onComplete(trace: InputTrace): void; onError?(error: unknown): void }
export class DualPadSwipeCapture {
  private disposed = false; private points = 0; private active = new Set<string>(); private trace?: InputTrace; private feedbackView?: CaptureFeedback; private handles: Subscription[] = [];
  private readonly binding: KeyboardBinding;
  private readonly options: PadCaptureOptions;
  constructor(binding: KeyboardBinding, options: PadCaptureOptions) {
    this.binding = binding; this.options = options;
    const input = binding.keyboard.m_trackpadInput; if (!input) return;
    this.handles.push(input.RegisterForAnalog((pad, controller, x, y) => this.onAnalog(pad, controller, x, y)), input.RegisterForGamepadButtonDown(event => this.onButton(event, true)), input.RegisterForGamepadButtonUp(event => this.onButton(event, false)));
  }
  private hand(pad: number): "left" | "right" | undefined { return pad === this.binding.padButtons.left ? "left" : pad === this.binding.padButtons.right ? "right" : undefined; }
  private feedback(): CaptureFeedback | undefined { const value = this.options.feedback; return typeof value === "function" ? value() : value; }
  private start(): void { if (this.trace) return; this.trace = { bindingId: this.binding.id, mode: "pads", startedAt: performance.now(), status: "recording", points: { touch: [], left: [], right: [] }, contacts: [], events: [] }; this.feedbackView = this.feedback(); this.points = 0; }
  private onButton(event: PadButtonEvent, down: boolean): void { const hand = this.hand(event.button); if (!hand || event.bRepeat || event.repeat) return; this.start(); const key = `${hand}:${event.controllerIndex ?? "unknown"}`; const time = performance.now(); if (down) this.active.add(key); else this.active.delete(key); this.trace!.contacts.push({ hand, down, time, controller: event.controllerIndex }); this.trace!.events.push({ hand, kind: down ? "contact-down" : "contact-up", time, controller: event.controllerIndex }); if (!down && !this.active.size && this.points >= 6) this.finish("completed"); }
  private onAnalog(pad: number, controller: number, rawX: number, rawY: number): void { const hand = this.hand(pad); if (!hand || !this.trace) return; const position = hand === "left" ? this.binding.keyboard.m_leftTrackpad : this.binding.keyboard.m_rightTrackpad; if (!position?.active || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return; const point = { time: performance.now(), x: position.x, y: position.y, rawX, rawY, controller, mapped: true }; this.trace.points[hand].push(point); this.points++; try { this.feedbackView?.point(hand, point); } catch { /* visual cleanup */ } }
  private finish(status: "completed" | "canceled"): void { const trace = this.trace; this.trace = undefined; if (!trace) return; trace.status = status; trace.endedAt = performance.now(); try { this.feedbackView?.finish(status); } catch { /* visual cleanup */ } this.feedbackView = undefined; if (status === "completed") this.options.onComplete(trace); }
  dispose(): void { if (this.disposed) return; this.disposed = true; this.finish("canceled"); for (const handle of this.handles.splice(0)) handle.unregister(); this.active.clear(); }
}
