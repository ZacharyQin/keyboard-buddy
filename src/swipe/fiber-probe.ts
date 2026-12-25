import type { Hand, TracePoint } from "./feedback.ts";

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

export function unregisterSubscription(handle: Subscription | undefined): void {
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

// SteamUI v.pR gamepad enum (chunk~fac4c69429.js):
// TRIGGER_LEFT=7, TRIGGER_RIGHT=8, LSTICK_TOUCH=17, RSTICK_TOUCH=18,
// LPAD_TOUCH=19, LPAD_CLICK=20, RPAD_TOUCH=21, RPAD_CLICK=22
export const BUTTON_TRIGGER_LEFT = 7;
export const BUTTON_TRIGGER_RIGHT = 8;
export const DEFAULT_LPAD_TOUCH = 19;
export const BUTTON_LPAD_CLICK = 20;
export const DEFAULT_RPAD_TOUCH = 21;
export const BUTTON_RPAD_CLICK = 22;

// SteamUI v.Vz navigation source enum: TOUCH/GAMEPAD/MOUSE -> slot 0, LPAD=5 -> slot 1, RPAD=6 -> slot 2
export const VZ_TOUCH = 0;
export const VZ_LPAD = 5;
export const VZ_RPAD = 6;

export const TRACKPAD_HALF_SPAN_RATIO = 0.55;
export const EXTENDED_LONG_PRESS_MS = 900;
export const ENGLISH_EXTENDED_LONG_PRESS_MS = EXTENDED_LONG_PRESS_MS;
export const TRACKPAD_POPUP_BREAKOUT_RAW_Y = 0.42;
export const BIMANUAL_HANDOFF_MS = 210;

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function asRecord(value: unknown): Record<string, any> | undefined {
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

export function elementFiber(element: Element): Fiber | undefined {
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

export function findKeyboard(root: HTMLElement): NativeKeyboard | undefined {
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

export function findPadButtons(root: HTMLElement, keyboard: NativeKeyboard): { left: number; right: number } {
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

export function discoverDocuments(): Document[] {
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

