import type { IbusDeliveryStatus } from "../backend.ts";
import { t } from "../i18n.ts";
import {
  applyClampedDomCursorStep,
  applyDomDeltaEdit,
  asRecord,
  COMPACT_SYM_OPEN_ATTR,
  isWritableEditableTextTarget,
  notifyCompactSymbolPanelState,
  triggerKeyboardGeometryScan,
} from "../osk-core/index.ts";
import {
  nowMs,
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_LPAD_CLICK,
  PAD_BTN_OPTIONS,
  PAD_BTN_RPAD_CLICK,
  PAD_BTN_SECONDARY,
  PAD_BTN_TRIGGER_LEFT,
  PAD_BTN_TRIGGER_RIGHT,
  toggleAttr,
} from "./dom-stamper.ts";
import { collapseOskImeExpanded } from "./ime-chrome.ts";
import {
  buildCompactSymbolRows,
  type CompactSymbolActionKind,
  type CompactSymbolPageId,
  type SimIconKind,
  type SimKeyDef,
} from "./sim-layouts.ts";

export const COMPACT_SYM_PAGE_ATTR = "data-kb-sym-page";

export const PAD_BTN_OK = 1;
export const PAD_BTN_CANCEL = 2;
export const PAD_BTN_DIR_UP = 9;
export const PAD_BTN_DIR_DOWN = 10;
export const PAD_BTN_DIR_LEFT = 11;
export const PAD_BTN_DIR_RIGHT = 12;
export const PAD_BTN_SELECT = 13;

const BACKSPACE_INITIAL_DELAY_MS = 420;
const BACKSPACE_REPEAT_INTERVAL_MS = 75;
const CLAIM_RELEASE_DEDUP_MS = 36;

const GAMESCOPE_CTRL_BYTES: Readonly<Record<string, string>> = {
  Enter: "\x01",
  Backspace: "\x02",
  ArrowLeft: "\x03",
  ArrowRight: "\x04",
};

const SVG_NS = "http://www.w3.org/2000/svg";

const ICON_SVG_PATHS: Readonly<Record<string, string>> = {
  backspace:
    "M7.3 4.8 L2.4 10 L7.3 15.2 H16.2 A1.5 1.5 0 0 0 17.7 13.7 V6.3 A1.5 1.5 0 0 0 16.2 4.8 Z M10.1 7.9 L14.1 12.1 M14.1 7.9 L10.1 12.1",
  enter: "M15.8 5.2 V10.2 A1.8 1.8 0 0 1 14 12 H4.4 M7.8 8.7 L4.2 12 L7.8 15.3",
  paste:
    "M7.2 4.8 H5.6 A1.4 1.4 0 0 0 4.2 6.2 V15.6 A1.4 1.4 0 0 0 5.6 17 H14.4 A1.4 1.4 0 0 0 15.8 15.6 V6.2 A1.4 1.4 0 0 0 14.4 4.8 H12.8 M7.6 3.4 H12.4 V5.8 H7.6 Z",
  "arrow-left": "M12.5 5.2L7.5 10L12.5 14.8",
  "arrow-right": "M7.5 5.2L12.5 10L7.5 14.8",
  dismiss: "M3.5 4.2 H16.5 V12.2 H3.5 Z M6.8 15.0 L10 17.6 L13.2 15.0",
};

export interface IbusActionReply {
  ok: boolean;
  delivery?: IbusDeliveryStatus;
  error?: string;
}

export interface CompactSymbolCommitContext {
  panel?: HTMLElement;
  doc?: Document;
  vkm?: Record<string, any>;
  kbNode?: Record<string, any>;
  isSessionAlive?: () => boolean;
  resolveEditable?: () => unknown;
  clearComposition?: () => Promise<IbusActionReply | void> | IbusActionReply | void;
  commitViaIbus?: (text: string) => Promise<IbusActionReply> | IbusActionReply;
  getSteamInput?: () =>
    | {
        ControllerKeyboardSendText?: (text: string) => void;
      }
    | undefined;
}

export interface CompactSymbolCommitResult {
  ok: boolean;
  via: "vkm" | "dom" | "ibus" | "steam-input" | "none";
  preeditCleared: boolean;
  canceled?: boolean;
  ambiguous?: boolean;
}

export function hasActiveImePreedit(
  panel: HTMLElement | undefined,
  kbNode?: Record<string, any>,
): boolean {
  if (panel) {
    if (
      panel.getAttribute?.("data-kb-has-ime") === "1" ||
      panel.getAttribute?.("data-kb-ime-has-aux") === "1"
    ) {
      return true;
    }
    if (typeof panel.querySelector === "function") {
      const lip = panel.querySelector<HTMLElement>(".kb-osk-ime-preedit-lip");
      if (lip && (lip.textContent || "").trim().length > 0) {
        return true;
      }
      const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
      if (imeRow && !String(imeRow.className || "").includes("Unavailable")) {
        if (typeof imeRow.querySelectorAll === "function") {
          const cands = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]'));
          if (cands.some((c) => c.getAttribute?.("data-kb-ime-empty") !== "1" && (c.textContent || "").trim().length > 0)) {
            return true;
          }
        } else if (typeof imeRow.querySelector === "function") {
          const cand = imeRow.querySelector<HTMLElement>('[data-key^="IME_LUT_Select_"]');
          if (cand && cand.getAttribute?.("data-kb-ime-empty") !== "1") {
            return true;
          }
        }
        const rawText = (imeRow.textContent || "").trim();
        if (rawText.length > 0 && !/not[_\s-]*available|\u4e0d\u53ef\u7528/i.test(rawText)) {
          return true;
        }
      }
    }
  }

  const ctx = asRecord(kbNode?.context);
  if (ctx) {
    if (ctx.composing === true || ctx.hasPreedit === true) {
      return true;
    }
    for (const key of ["preedit", "preeditText", "composition", "auxText"]) {
      const val = ctx[key];
      if (typeof val === "string" && val.trim().length > 0) {
        return true;
      }
    }
    if (Array.isArray(ctx.candidates) && ctx.candidates.length > 0) {
      return true;
    }
  }

  return false;
}

export function resolveSymbolEditableTarget(
  vkm?: Record<string, any>,
  doc?: Document,
  panel?: HTMLElement,
): unknown {
  const directInput = asRecord(vkm?.m_ActiveElementProps)?.m_elInput;
  if (isWritableEditableTextTarget(directInput)) {
    return directInput;
  }

  const localDocs = new Set<Document>();
  const ownerDoc = asRecord(vkm?.m_ownerWindow)?.document as Document | undefined;
  if (ownerDoc?.nodeType === 9) localDocs.add(ownerDoc);
  if (doc?.nodeType === 9) localDocs.add(doc);
  if (panel?.ownerDocument?.nodeType === 9) localDocs.add(panel.ownerDocument);

  for (const d of localDocs) {
    let docFocused = false;
    try {
      docFocused = typeof d.hasFocus === "function" && d.hasFocus() === true;
    } catch {
      docFocused = false;
    }
    if (!docFocused) continue;

    let cur: Element | null | undefined = d.activeElement;
    let depth = 0;
    while (cur && depth < 6) {
      const sr: ShadowRoot | null | undefined = (cur as HTMLElement).shadowRoot;
      if (sr?.activeElement && sr.activeElement !== cur) {
        cur = sr.activeElement;
        depth += 1;
      } else {
        break;
      }
    }
    if (!cur || (panel && typeof panel.contains === "function" && panel.contains(cur as Node))) {
      continue;
    }
    if (isWritableEditableTextTarget(cur)) {
      return cur;
    }
  }
  return undefined;
}

export async function guardImePreeditBeforeSymbol(ctx: CompactSymbolCommitContext): Promise<boolean> {
  if (ctx.panel?.getAttribute?.("data-kb-ime-expanded") === "1") {
    collapseOskImeExpanded(ctx.panel);
  }
  const hadPreedit = hasActiveImePreedit(ctx.panel, ctx.kbNode);
  if (!hadPreedit) {
    return false;
  }
  try {
    const resetFn = asRecord(ctx.kbNode?.context)?.reset;
    if (typeof resetFn === "function") {
      resetFn.call(ctx.kbNode!.context);
    }
  } catch {
    /* resilient across SteamUI builds */
  }
  if (typeof ctx.clearComposition === "function") {
    try {
      await ctx.clearComposition();
    } catch {
      /* ignore transient RPC error */
    }
  }
  return true;
}

export function clearTransientKeyboardModifiers(kbNode: Record<string, any> | undefined): void {
  if (!kbNode) return;
  try {
    kbNode.m_mapTouched?.clear?.();
    kbNode.CancelLongPress?.();
    kbNode.CancelBackpaceTimer?.();
    kbNode.DismissBackpaceTimer?.();
  } catch {
    /* resilient across SteamUI builds */
  }
  try {
    const toggles = asRecord(asRecord(kbNode.state)?.toggleStates);
    if (
      toggles &&
      typeof kbNode.setState === "function" &&
      (Number(toggles.Shift || 0) !== 0 ||
        Number(toggles.Control || 0) !== 0 ||
        Number(toggles.Alt || 0) !== 0 ||
        Number(toggles.AltGr || 0) !== 0)
    ) {
      kbNode.setState((prev: any) => ({
        ...prev,
        toggleStates: {
          ...prev?.toggleStates,
          Shift: 0,
          Control: 0,
          Alt: 0,
          AltGr: 0,
        },
      }));
    }
  } catch {
    /* resilient across SteamUI builds */
  }
}

function trySyncFastCommitNoPreedit(
  action: CompactSymbolActionKind,
  value: string | undefined,
  ctx: CompactSymbolCommitContext,
): CompactSymbolCommitResult | "needs_async" {
  if (ctx.panel?.getAttribute?.("data-kb-ime-expanded") === "1") {
    collapseOskImeExpanded(ctx.panel);
  }
  const vkm = ctx.vkm;
  const resolveEditable =
    ctx.resolveEditable ?? (() => resolveSymbolEditableTarget(vkm, ctx.doc, ctx.panel));

  if (action === "literal" || action === "space") {
    const text = action === "space" ? " " : String(value ?? "");
    if (!text) return { ok: false, via: "none", preeditCleared: false };

    if (vkm && typeof vkm.HandleVirtualKeyDown === "function") {
      try {
        vkm.ResetDeadKeyState?.();
        vkm.HandleVirtualKeyDown(text, false);
        return { ok: true, via: "vkm", preeditCleared: false };
      } catch {
        /* fall through */
      }
    }
    const editable = resolveEditable();
    if (editable && applyDomDeltaEdit(editable, 0, text) === "handled") {
      return { ok: true, via: "dom", preeditCleared: false };
    }
    if (typeof ctx.commitViaIbus === "function") {
      return "needs_async";
    }
    const steamInput = ctx.getSteamInput?.();
    if (typeof steamInput?.ControllerKeyboardSendText === "function") {
      try {
        steamInput.ControllerKeyboardSendText(text);
        return { ok: true, via: "steam-input", preeditCleared: false };
      } catch {
        /* ignore */
      }
    }
    return { ok: false, via: "none", preeditCleared: false };
  }

  let vkmKey = "";
  if (action === "backspace") vkmKey = "Backspace";
  else if (action === "enter") vkmKey = "Enter";
  else if (action === "arrow-left") vkmKey = "ArrowLeft";
  else if (action === "arrow-right") vkmKey = "ArrowRight";
  else if (action === "paste") vkmKey = "VKPaste";
  else if (action === "dismiss") {
    const hasDone = Boolean(ctx.panel?.querySelector?.('[data-key="VKDone"]'));
    vkmKey = hasDone ? "VKDone" : "VKClose";
  }
  if (!vkmKey) return { ok: false, via: "none", preeditCleared: false };

  if (vkm && typeof vkm.HandleVirtualKeyDown === "function") {
    try {
      vkm.HandleVirtualKeyDown(vkmKey, false);
      return { ok: true, via: "vkm", preeditCleared: false };
    } catch {
      /* fall through */
    }
  }
  // Defer remaining functional fallbacks cleanly if needed or execute synchronously since no async step exists
  return "needs_async";
}

export async function commitCompactSymbolAction(
  action: CompactSymbolActionKind,
  value: string | undefined,
  ctx: CompactSymbolCommitContext,
): Promise<CompactSymbolCommitResult> {
  const isAlive = () => (ctx.isSessionAlive ? ctx.isSessionAlive() : true);
  if (!isAlive()) {
    return { ok: false, via: "none", preeditCleared: false, canceled: true };
  }

  const preeditCleared = await guardImePreeditBeforeSymbol(ctx);
  if (!isAlive()) {
    return { ok: false, via: "none", preeditCleared, canceled: true };
  }

  const vkm = ctx.vkm;
  const resolveEditable =
    ctx.resolveEditable ?? (() => resolveSymbolEditableTarget(vkm, ctx.doc, ctx.panel));

  if (action === "literal" || action === "space") {
    const text = action === "space" ? " " : String(value ?? "");
    if (!text) return { ok: false, via: "none", preeditCleared };

    if (vkm && typeof vkm.HandleVirtualKeyDown === "function") {
      try {
        vkm.ResetDeadKeyState?.();
        vkm.HandleVirtualKeyDown(text, false);
        return { ok: true, via: "vkm", preeditCleared };
      } catch {
        /* fall through to DOM / IBus / SteamClient.Input */
      }
    }

    const editable = resolveEditable();
    if (editable && applyDomDeltaEdit(editable, 0, text) === "handled") {
      return { ok: true, via: "dom", preeditCleared };
    }

    if (typeof ctx.commitViaIbus === "function") {
      if (!isAlive()) {
        return { ok: false, via: "none", preeditCleared, canceled: true };
      }
      let ibusReply: IbusActionReply | undefined;
      try {
        ibusReply = await ctx.commitViaIbus(text);
      } catch {
        // Transport / RPC timeout after dispatch: outcome is unknown, NEVER auto-retry via SteamClient.Input!
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
      if (!isAlive()) {
        return { ok: false, via: "none", preeditCleared, canceled: true };
      }
      if (ibusReply?.ok) {
        return { ok: true, via: "ibus", preeditCleared: true };
      }
      if (ibusReply?.delivery === "unknown_after_send") {
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
    }

    if (!isAlive()) {
      return { ok: false, via: "none", preeditCleared, canceled: true };
    }
    const steamInput = ctx.getSteamInput?.();
    if (typeof steamInput?.ControllerKeyboardSendText === "function") {
      try {
        steamInput.ControllerKeyboardSendText(text);
        return { ok: true, via: "steam-input", preeditCleared };
      } catch {
        /* ignore */
      }
    }

    return { ok: false, via: "none", preeditCleared };
  }

  let vkmKey = "";
  if (action === "backspace") vkmKey = "Backspace";
  else if (action === "enter") vkmKey = "Enter";
  else if (action === "arrow-left") vkmKey = "ArrowLeft";
  else if (action === "arrow-right") vkmKey = "ArrowRight";
  else if (action === "paste") vkmKey = "VKPaste";
  else if (action === "dismiss") {
    const hasDone = Boolean(ctx.panel?.querySelector?.('[data-key="VKDone"]'));
    vkmKey = hasDone ? "VKDone" : "VKClose";
  }

  if (!vkmKey) return { ok: false, via: "none", preeditCleared };

  if (vkm && typeof vkm.HandleVirtualKeyDown === "function") {
    try {
      vkm.HandleVirtualKeyDown(vkmKey, false);
      return { ok: true, via: "vkm", preeditCleared };
    } catch {
      /* fall through */
    }
  }

  const editable = resolveEditable();
  if (editable) {
    if (action === "backspace" && applyDomDeltaEdit(editable, 1, "") === "handled") {
      return { ok: true, via: "dom", preeditCleared };
    }
    if (
      (action === "arrow-left" || action === "arrow-right") &&
      applyClampedDomCursorStep(editable, action === "arrow-left" ? -1 : 1, false) === "handled"
    ) {
      return { ok: true, via: "dom", preeditCleared };
    }
    if (action === "enter") {
      const rec = asRecord(editable);
      const tag = String(rec?.nodeName ?? rec?.tagName ?? "").toUpperCase();
      if (tag !== "INPUT" && applyDomDeltaEdit(editable, 0, "\n") === "handled") {
        return { ok: true, via: "dom", preeditCleared };
      }
      try {
        const win = asRecord(asRecord(rec?.ownerDocument)?.defaultView);
        const KeyEv = (win?.KeyboardEvent ?? globalThis.KeyboardEvent) as
          | (new (type: string, init?: Record<string, unknown>) => Event)
          | undefined;
        if (KeyEv && typeof rec?.dispatchEvent === "function") {
          const kdEv = new KeyEv("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          });
          const notCanceled = rec.dispatchEvent(kdEv);
          rec.dispatchEvent(
            new KeyEv("keyup", {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            }),
          );
          if (notCanceled === false || kdEv.defaultPrevented) {
            return { ok: true, via: "dom", preeditCleared };
          }
        }
      } catch {
        /* fall through */
      }
    }
  }

  const ctrlWire = GAMESCOPE_CTRL_BYTES[vkmKey];
  const steamInput = ctx.getSteamInput?.();
  if (ctrlWire && typeof steamInput?.ControllerKeyboardSendText === "function") {
    try {
      steamInput.ControllerKeyboardSendText(ctrlWire);
      return { ok: true, via: "steam-input", preeditCleared };
    } catch {
      /* ignore */
    }
  }

  return { ok: false, via: "none", preeditCleared };
}

function createIconSvgNode(doc: Document, kind: SimIconKind): Element | undefined {
  const pathData = ICON_SVG_PATHS[kind];
  if (!pathData) return undefined;
  const svg =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS(SVG_NS, "svg")
      : doc.createElement("svg");
  svg.setAttribute("data-kb-key-svg", "1");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const pathEl =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS(SVG_NS, "path")
      : doc.createElement("path");
  pathEl.setAttribute("d", pathData);
  pathEl.setAttribute("stroke", "currentColor");
  pathEl.setAttribute("stroke-width", "1.75");
  pathEl.setAttribute("stroke-linecap", "round");
  pathEl.setAttribute("stroke-linejoin", "round");
  svg.appendChild(pathEl);
  return svg;
}

function resolveAriaLabelForKey(spec: SimKeyDef): string {
  if (spec.symAction === "open-123" || spec.symAction === "page-123") return t("compactSymPage123Aria");
  if (spec.symAction === "page-sym2") return t("compactSymPageMoreAria");
  if (spec.symAction === "close-abc") return t("compactSymBackAbcAria");
  if (spec.symAction === "paste") return t("compactSymPasteAria");
  if (spec.symAction === "space") return "Space";
  if (spec.symAction === "backspace") return "Backspace";
  if (spec.symAction === "enter") return "Enter";
  if (spec.symAction === "arrow-left") return "ArrowLeft";
  if (spec.symAction === "arrow-right") return "ArrowRight";
  if (spec.symAction === "dismiss") return "Close";
  return spec.label || spec.id;
}

type SymPressOwner =
  | { kind: "mouse" }
  | { kind: "touch"; touchId: number }
  | { kind: "vgp"; button: number; source: number };

interface ActiveSymPress {
  owner: SymPressOwner;
  buttonEl: HTMLElement | null;
  isBackspaceRepeater: boolean;
}

export interface MountCompactSymbolPanelOptions {
  doc: Document;
  kbRoot: HTMLElement;
  panel: HTMLElement;
  getCommitContext: () => CompactSymbolCommitContext;
  onLayoutChanged?: () => void;
}

export interface CompactSymbolPanelInstance {
  isOpen(): boolean;
  isTriggerFocused(): boolean;
  getPage(): CompactSymbolPageId;
  open(page?: CompactSymbolPageId, withDpadFocus?: boolean): void;
  setPage(page: CompactSymbolPageId): void;
  close(): void;
  syncHostState(keyboardVisible: boolean, isStandardLayout: boolean): void;
  handleGamepadButton(button: number, isDown: boolean, isRepeat?: boolean, source?: number): boolean;
  handleDocVgpEvent(ev: Event): boolean;
  flushQueueForTests(): Promise<void>;
  dispose(): void;
}

export function mountCompactSymbolPanel(
  options: MountCompactSymbolPanelOptions,
): CompactSymbolPanelInstance {
  const { doc, kbRoot, panel, getCommitContext, onLayoutChanged } = options;
  const win = doc.defaultView;

  let disposed = false;
  let hostAcceptingInput = true;
  let openState = false;
  let currentPage: CompactSymbolPageId = "123";
  let triggerFocused = false;
  let dpadFocusActive = false;
  let focusRow = 1;
  let focusCol = 0;
  let preferredColRatio = 0;

  let sessionGen = 0;
  let actionQueue: Promise<void> = Promise.resolve();
  let asyncQueueDepth = 0;
  let repeatInFlight = false;

  let activePress: ActiveSymPress | null = null;
  let activeTouchStartPt: { x: number; y: number } | null = null;
  let activeTouchMoved = false;
  let pressedBtnEl: HTMLElement | null = null;
  let lastTouchAt = 0;
  let bsDelayTimer: ReturnType<typeof setTimeout> | undefined;
  let bsRepeatTimer: ReturnType<typeof setInterval> | undefined;

  let lastGamepadEdge: { btn: number; down: boolean; at: number } | undefined;
  const claimedGamepadButtons = new Set<number>();
  const recentClaimReleases = new Map<number, number>();

  for (const stale of Array.from(
    panel.querySelectorAll<HTMLElement>(
      '[data-kb-injected="compact-sym-trigger"], [data-kb-injected="compact-sym-panel"]',
    ),
  )) {
    stale.remove();
  }

  const triggerEl = doc.createElement("div");
  triggerEl.className = "kb-osk-sym-trigger";
  triggerEl.setAttribute("data-kb-injected", "compact-sym-trigger");
  triggerEl.setAttribute("role", "button");
  triggerEl.setAttribute("tabindex", "-1");
  triggerEl.setAttribute("aria-label", t("compactSymOpenAria"));
  triggerEl.setAttribute("data-key", "KB_Sym_Trigger");
  triggerEl.setAttribute("data-kb-sym-key", "CompactSym123");
  triggerEl.setAttribute("data-kb-sym-action", "open-123");
  triggerEl.setAttribute("data-kb-key", "1");

  const triggerFace = doc.createElement("div");
  triggerFace.setAttribute("data-kb-keycap", "1");
  triggerFace.setAttribute("data-kb-meta-keycap", "1");
  triggerFace.setAttribute("data-kb-sym-accent", "1");
  const triggerSpan = doc.createElement("span");
  triggerSpan.setAttribute("data-kb-key-label", "1");
  triggerSpan.setAttribute("data-kb-mod-label", "1");
  triggerSpan.textContent = "?123";
  triggerFace.appendChild(triggerSpan);
  triggerEl.appendChild(triggerFace);

  const symPanelEl = doc.createElement("div");
  symPanelEl.className = "kb-osk-sym-panel";
  symPanelEl.setAttribute("data-kb-injected", "compact-sym-panel");
  symPanelEl.setAttribute("role", "group");
  symPanelEl.setAttribute("aria-label", t("compactSymPanelAria"));

  panel.appendChild(triggerEl);
  panel.appendChild(symPanelEl);

  let rowButtons: HTMLElement[][] = [];

  const clearBackspaceTimers = () => {
    if (bsDelayTimer !== undefined) {
      clearTimeout(bsDelayTimer);
      bsDelayTimer = undefined;
    }
    if (bsRepeatTimer !== undefined) {
      clearInterval(bsRepeatTimer);
      bsRepeatTimer = undefined;
    }
  };

  const setPressedElement = (next: HTMLElement | null) => {
    if (pressedBtnEl === next) return;
    if (pressedBtnEl) {
      toggleAttr(pressedBtnEl, "data-kb-sym-pressed", false);
    }
    pressedBtnEl = next;
    if (pressedBtnEl) {
      toggleAttr(pressedBtnEl, "data-kb-sym-pressed", true);
    }
  };

  const releaseActivePress = () => {
    clearBackspaceTimers();
    activePress = null;
    activeTouchStartPt = null;
    activeTouchMoved = false;
    setPressedElement(null);
  };

  const syncFocusAttributes = () => {
    toggleAttr(triggerEl, "data-kb-sym-focus", !openState && triggerFocused && hostAcceptingInput);
    for (let r = 0; r < rowButtons.length; r++) {
      const row = rowButtons[r];
      for (let c = 0; c < row.length; c++) {
        const focused = openState && dpadFocusActive && r === focusRow && c === focusCol;
        toggleAttr(row[c], "data-kb-sym-focus", focused);
      }
    }
  };

  const renderPageDom = (page: CompactSymbolPageId) => {
    while (symPanelEl.firstChild) {
      symPanelEl.removeChild(symPanelEl.firstChild);
    }
    rowButtons = [];
    const rows = buildCompactSymbolRows(page, t("compactSymPasteAria"));
    for (let r = 0; r < rows.length; r++) {
      const rowSpecs = rows[r];
      const rowEl = doc.createElement("div");
      rowEl.className = "kb-osk-sym-row";
      rowEl.setAttribute("role", "row");
      rowEl.setAttribute("data-kb-sym-row", String(r));

      const btnList: HTMLElement[] = [];
      for (let c = 0; c < rowSpecs.length; c++) {
        const spec = rowSpecs[c];
        const btn = doc.createElement("div");
        btn.className = "kb-osk-sym-key";
        btn.setAttribute("role", "button");
        btn.setAttribute("tabindex", "-1");
        btn.setAttribute("aria-label", resolveAriaLabelForKey(spec));
        btn.setAttribute("data-key", `KB_Sym_r${r}_c${c}`);
        btn.setAttribute("data-kb-sym-key", spec.id);
        btn.setAttribute("data-kb-sym-action", spec.symAction ?? "literal");
        if (spec.symValue !== undefined) {
          btn.setAttribute("data-kb-sym-val", spec.symValue);
        }
        btn.setAttribute("data-kb-key", "1");
        if (r === 0) {
          btn.setAttribute("data-kb-row0-key", "1");
        }
        if (spec.widthPct) {
          btn.style.flex = "0 0 auto";
          btn.style.width = spec.widthPct;
        } else {
          btn.style.flex = `${spec.grow ?? 1} 1 0`;
        }

        const face = doc.createElement("div");
        face.setAttribute("data-kb-keycap", "1");
        if (spec.meta) {
          face.setAttribute("data-kb-meta-keycap", "1");
        }
        if (spec.accent) {
          face.setAttribute("data-kb-sym-accent", "1");
        }

        const iconSvg = spec.icon ? createIconSvgNode(doc, spec.icon) : undefined;
        if (iconSvg) {
          face.appendChild(iconSvg);
        } else {
          const span = doc.createElement("span");
          span.setAttribute("data-kb-key-label", "1");
          if (spec.meta) {
            span.setAttribute("data-kb-mod-label", "1");
          } else if (r === 0) {
            span.setAttribute("data-kb-num-main", "1");
          }
          span.textContent = spec.label;
          face.appendChild(span);
        }

        btn.appendChild(face);
        rowEl.appendChild(btn);
        btnList.push(btn);
      }

      symPanelEl.appendChild(rowEl);
      rowButtons.push(btnList);
    }

    if (focusRow >= rowButtons.length) focusRow = Math.max(0, rowButtons.length - 1);
    const curRowLen = rowButtons[focusRow]?.length || 1;
    if (focusCol >= curRowLen) focusCol = Math.max(0, curRowLen - 1);
    syncFocusAttributes();
  };

  renderPageDom(currentPage);

  const notifyGeometry = () => {
    onLayoutChanged?.();
    triggerKeyboardGeometryScan();
  };

  const snapshotActiveTargetIdentity = (ctx: CompactSymbolCommitContext): unknown => {
    const direct = asRecord(ctx.vkm?.m_ActiveElementProps)?.m_elInput;
    if (direct) return direct;
    return ctx.doc?.activeElement ?? null;
  };

  const enqueueCommitAction = (
    action: CompactSymbolActionKind,
    val: string | undefined,
    allowWhenClosed = false,
    onDone?: () => void,
  ): void => {
    const expectedGen = sessionGen;
    const initialCtx = getCommitContext();
    const expectedTarget = snapshotActiveTargetIdentity(initialCtx);

    const isSessionAlive = (): boolean => {
      if (disposed || sessionGen !== expectedGen) return false;
      if (!allowWhenClosed && (!openState || !hostAcceptingInput)) return false;
      if (expectedTarget !== null) {
        const curTarget = snapshotActiveTargetIdentity(getCommitContext());
        if (curTarget !== null && curTarget !== expectedTarget) {
          return false;
        }
      }
      return true;
    };

    if (!isSessionAlive()) {
      onDone?.();
      return;
    }

    if (asyncQueueDepth === 0 && !hasActiveImePreedit(initialCtx.panel, initialCtx.kbNode)) {
      const fastRes = trySyncFastCommitNoPreedit(action, val, initialCtx);
      if (fastRes !== "needs_async") {
        onDone?.();
        return;
      }
    }

    asyncQueueDepth += 1;
    actionQueue = actionQueue
      .then(async () => {
        if (!isSessionAlive()) return;
        const liveCtx = getCommitContext();
        await commitCompactSymbolAction(action, val, {
          ...liveCtx,
          isSessionAlive,
        });
      })
      .catch(() => {
        /* isolate queue item error */
      })
      .finally(() => {
        asyncQueueDepth = Math.max(0, asyncQueueDepth - 1);
        onDone?.();
      });
  };

  const openPanel = (page: CompactSymbolPageId = "123", withDpadFocus = false) => {
    if (disposed || !hostAcceptingInput) return;
    releaseActivePress();
    sessionGen += 1;
    triggerFocused = false;
    collapseOskImeExpanded(panel);
    clearTransientKeyboardModifiers(getCommitContext().kbNode);
    if (currentPage !== page || rowButtons.length === 0) {
      currentPage = page;
      renderPageDom(page);
    }
    const wasAlreadyOpen = openState;
    openState = true;
    dpadFocusActive = withDpadFocus;
    if (withDpadFocus) {
      focusRow = 1;
      focusCol = 0;
      preferredColRatio = 0;
    }
    toggleAttr(kbRoot, COMPACT_SYM_OPEN_ATTR, true);
    toggleAttr(panel, COMPACT_SYM_OPEN_ATTR, true);
    panel.setAttribute(COMPACT_SYM_PAGE_ATTR, currentPage);
    syncFocusAttributes();
    if (!wasAlreadyOpen) {
      notifyCompactSymbolPanelState(kbRoot, panel, true);
    }
    notifyGeometry();
  };

  const switchPage = (page: CompactSymbolPageId) => {
    if (disposed) return;
    releaseActivePress();
    currentPage = page;
    renderPageDom(page);
    if (openState) {
      panel.setAttribute(COMPACT_SYM_PAGE_ATTR, currentPage);
    }
    syncFocusAttributes();
  };

  const resetInteractiveState = (preserveClaimedUps = false) => {
    releaseActivePress();
    const wasOpen =
      openState ||
      kbRoot.hasAttribute(COMPACT_SYM_OPEN_ATTR) ||
      panel.hasAttribute(COMPACT_SYM_OPEN_ATTR);
    const hadAnyState =
      wasOpen || triggerFocused || dpadFocusActive || panel.hasAttribute(COMPACT_SYM_PAGE_ATTR);

    openState = false;
    dpadFocusActive = false;
    triggerFocused = false;
    if (!preserveClaimedUps) {
      claimedGamepadButtons.clear();
      recentClaimReleases.clear();
    }

    toggleAttr(kbRoot, COMPACT_SYM_OPEN_ATTR, false);
    toggleAttr(panel, COMPACT_SYM_OPEN_ATTR, false);
    panel.removeAttribute(COMPACT_SYM_PAGE_ATTR);
    syncFocusAttributes();

    if (hadAnyState) {
      sessionGen += 1;
    }
    if (wasOpen) {
      clearTransientKeyboardModifiers(getCommitContext().kbNode);
      notifyCompactSymbolPanelState(kbRoot, panel, false);
      notifyGeometry();
    }
  };

  const closePanel = (preserveClaimedUps = false) => {
    resetInteractiveState(preserveClaimedUps);
  };

  const isBackspaceRepeatStillValid = (): boolean => {
    if (disposed || !openState || !hostAcceptingInput || !activePress || !activePress.isBackspaceRepeater) {
      return false;
    }
    const btn = activePress.buttonEl;
    if (btn && (btn.isConnected === false || btn.getAttribute("data-kb-sym-action") !== "backspace")) {
      return false;
    }
    return true;
  };

  const armBackspaceRepeat = () => {
    clearBackspaceTimers();
    bsDelayTimer = setTimeout(() => {
      bsDelayTimer = undefined;
      if (!isBackspaceRepeatStillValid()) {
        clearBackspaceTimers();
        return;
      }
      bsRepeatTimer = setInterval(() => {
        if (!isBackspaceRepeatStillValid()) {
          clearBackspaceTimers();
          return;
        }
        if (repeatInFlight) return;
        repeatInFlight = true;
        enqueueCommitAction("backspace", undefined, false, () => {
          repeatInFlight = false;
        });
      }, BACKSPACE_REPEAT_INTERVAL_MS);
    }, BACKSPACE_INITIAL_DELAY_MS);
  };

  const executeButtonElement = (
    btnEl: HTMLElement | null | undefined,
    preserveClaimedUpsOnClose = false,
  ) => {
    if (disposed || !btnEl) return;
    const action = (btnEl.getAttribute("data-kb-sym-action") || "literal") as CompactSymbolActionKind;
    const val = btnEl.getAttribute("data-kb-sym-val") ?? undefined;
    if (action === "open-123") {
      openPanel("123", false);
      return;
    }
    if (action === "page-123") {
      switchPage("123");
      return;
    }
    if (action === "page-sym2") {
      switchPage("sym2");
      return;
    }
    if (action === "close-abc") {
      closePanel(preserveClaimedUpsOnClose);
      return;
    }
    if (action === "dismiss") {
      closePanel(preserveClaimedUpsOnClose);
      enqueueCommitAction("dismiss", undefined, true);
      return;
    }
    enqueueCommitAction(action, val, false);
  };

  const beginOwnedPress = (
    owner: SymPressOwner,
    btnEl: HTMLElement | null,
    fireImmediateIfBackspace: boolean,
  ) => {
    clearBackspaceTimers();
    const isBs = Boolean(btnEl && btnEl.getAttribute("data-kb-sym-action") === "backspace");
    activePress = {
      owner,
      buttonEl: btnEl,
      isBackspaceRepeater: isBs && fireImmediateIfBackspace,
    };
    setPressedElement(btnEl);
    if (isBs && fireImmediateIfBackspace) {
      enqueueCommitAction("backspace", undefined, false);
      armBackspaceRepeat();
    }
  };

  const findSymButtonFromTarget = (target: EventTarget | null): HTMLElement | null => {
    const el = asRecord(target) as HTMLElement | undefined;
    if (!el) return null;
    if (el === triggerEl) return openState ? null : triggerEl;
    if (typeof el.closest === "function") {
      const hit = el.closest<HTMLElement>("[data-kb-sym-action]");
      if (hit) {
        if (!openState && hit === triggerEl) return triggerEl;
        if (openState && symPanelEl.contains(hit)) return hit;
      }
    }
    let cur: HTMLElement | null = el;
    while (cur && cur !== panel) {
      if (!openState && cur === triggerEl) return triggerEl;
      if (openState && cur.hasAttribute?.("data-kb-sym-action") && symPanelEl.contains(cur)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const isPointInsideRect = (
    clientX: number,
    clientY: number,
    r: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  ): boolean =>
    r.width > 0 &&
    r.height > 0 &&
    clientX >= r.left &&
    clientX <= r.right &&
    clientY >= r.top &&
    clientY <= r.bottom;

  const hitSymButtonAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
    const container = openState ? symPanelEl : triggerEl;
    let containerRect:
      | { left: number; top: number; right: number; bottom: number; width: number; height: number }
      | undefined;
    if (typeof container.getBoundingClientRect === "function") {
      const cr = container.getBoundingClientRect();
      if (cr.width > 0 && cr.height > 0) {
        if (!isPointInsideRect(clientX, clientY, cr)) {
          return null;
        }
        containerRect = cr;
      }
    }
    if (typeof doc.elementFromPoint === "function") {
      const el = doc.elementFromPoint(clientX, clientY);
      return findSymButtonFromTarget(el);
    }
    if (!openState) {
      return containerRect ? triggerEl : null;
    }
    for (const row of rowButtons) {
      for (const btn of row) {
        if (typeof btn.getBoundingClientRect === "function") {
          const r = btn.getBoundingClientRect();
          const isDegenerateFullContainerRect =
            Boolean(containerRect) &&
            r.left === containerRect!.left &&
            r.top === containerRect!.top &&
            r.width === containerRect!.width &&
            r.height === containerRect!.height &&
            row.length > 1;
          if (!isDegenerateFullContainerRect && isPointInsideRect(clientX, clientY, r)) {
            return btn;
          }
        }
      }
    }
    return null;
  };

  const isNativeSwitch123Target = (target: EventTarget | null): boolean => {
    if (openState || !hostAcceptingInput) return false;
    const el = asRecord(target) as HTMLElement | undefined;
    if (!el || typeof el.closest !== "function") return false;
    const keyEl = el.closest<HTMLElement>('[data-key="SwitchKeys_123"]');
    return Boolean(keyEl && panel.contains(keyEl));
  };

  // --- 1. Touch Events (single-finger exclusive, slide-out cancel, Backspace hold-to-repeat) ---
  const onTouchStart = (ev: TouchEvent) => {
    if (disposed || !hostAcceptingInput) return;
    const firstChanged = ev.changedTouches?.[0];
    const target = firstChanged?.target ?? ev.target;

    // Single-finger exclusivity: never allow a 2nd finger to hijack activePress or activeTouchId!
    if (activePress?.owner.kind === "touch") {
      if (openState && target && symPanelEl.contains(target as Node)) {
        lastTouchAt = nowMs();
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
      return;
    }

    if (isNativeSwitch123Target(target)) {
      lastTouchAt = nowMs();
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openPanel("123", false);
      return;
    }

    const symBtn = findSymButtonFromTarget(target);
    if (!symBtn && !(openState && target && symPanelEl.contains(target as Node))) {
      return;
    }

    lastTouchAt = nowMs();
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (!firstChanged || (ev.touches && ev.touches.length > 1)) return;

    activeTouchStartPt = { x: firstChanged.clientX, y: firstChanged.clientY };
    activeTouchMoved = false;
    const hit = symBtn ?? hitSymButtonAtPoint(firstChanged.clientX, firstChanged.clientY);
    beginOwnedPress({ kind: "touch", touchId: firstChanged.identifier }, hit, true);
  };

  const onDocTouchMove = (ev: TouchEvent) => {
    if (disposed || activePress?.owner.kind !== "touch") return;
    const ownedId = activePress.owner.touchId;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === ownedId);
    if (!touch) return;
    lastTouchAt = nowMs();
    ev.preventDefault();
    ev.stopImmediatePropagation();

    if (
      activeTouchStartPt &&
      Math.hypot(touch.clientX - activeTouchStartPt.x, touch.clientY - activeTouchStartPt.y) > 4
    ) {
      activeTouchMoved = true;
    }
    if (!activeTouchMoved) return;

    const hit = hitSymButtonAtPoint(touch.clientX, touch.clientY);
    if (hit !== pressedBtnEl) {
      if (activePress.isBackspaceRepeater) {
        clearBackspaceTimers();
        activePress.isBackspaceRepeater = false;
      }
      activePress.buttonEl = hit;
      setPressedElement(hit);
    }
  };

  const onDocTouchEnd = (ev: TouchEvent) => {
    if (disposed || activePress?.owner.kind !== "touch") return;
    const ownedId = activePress.owner.touchId;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === ownedId);
    if (!touch) return;
    lastTouchAt = nowMs();
    ev.preventDefault();
    ev.stopImmediatePropagation();

    const wasMoved = activeTouchMoved;
    const wasBsRepeater = activePress.isBackspaceRepeater;
    const stationaryBtn = activePress.buttonEl;
    const movedBtn = wasMoved ? hitSymButtonAtPoint(touch.clientX, touch.clientY) : stationaryBtn;
    releaseActivePress();

    if (movedBtn && !(wasBsRepeater && movedBtn.getAttribute("data-kb-sym-action") === "backspace")) {
      executeButtonElement(movedBtn, false);
    }
  };

  const onDocTouchCancel = (ev: TouchEvent) => {
    if (activePress?.owner.kind !== "touch") return;
    const ownedId = activePress.owner.touchId;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === ownedId);
    if (!touch && (ev.changedTouches?.length ?? 0) > 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    releaseActivePress();
  };

  // --- 2. Mouse & Pointer Events (0 focus-theft, cross-boundary doc/win release, slide-out cancel) ---
  const onMouseDown = (ev: MouseEvent) => {
    if (disposed || !hostAcceptingInput || ev.button !== 0) return;
    if (isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (nowMs() - lastTouchAt >= 650) openPanel("123", false);
      return;
    }
    const symBtn = findSymButtonFromTarget(ev.target);
    if (!symBtn && !(openState && ev.target && symPanelEl.contains(ev.target as Node))) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (nowMs() - lastTouchAt < 650) return;
    beginOwnedPress({ kind: "mouse" }, symBtn, true);
  };

  const onDocMouseMove = (ev: MouseEvent) => {
    if (disposed || activePress?.owner.kind !== "mouse") return;
    if (typeof ev.buttons === "number" && (ev.buttons & 1) === 0) {
      releaseActivePress();
      return;
    }
    const hit =
      (ev.target ? findSymButtonFromTarget(ev.target) : null) ??
      hitSymButtonAtPoint(ev.clientX, ev.clientY);
    if (hit !== pressedBtnEl) {
      if (activePress.isBackspaceRepeater) {
        clearBackspaceTimers();
        activePress.isBackspaceRepeater = false;
      }
      activePress.buttonEl = hit;
      setPressedElement(hit);
    }
  };

  const onDocMouseUp = (ev: MouseEvent) => {
    if (disposed) return;
    if (activePress?.owner.kind !== "mouse") {
      const symBtn = findSymButtonFromTarget(ev.target);
      if (symBtn || (openState && ev.target && symPanelEl.contains(ev.target as Node))) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
      return;
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const wasBsRepeater = activePress.isBackspaceRepeater;
    const hitFromTarget = ev.target ? findSymButtonFromTarget(ev.target) : null;
    const finalBtn =
      hitFromTarget ??
      (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)
        ? hitSymButtonAtPoint(ev.clientX, ev.clientY)
        : activePress.buttonEl);
    releaseActivePress();
    if (finalBtn && !(wasBsRepeater && finalBtn.getAttribute("data-kb-sym-action") === "backspace")) {
      executeButtonElement(finalBtn, false);
    }
  };

  const onDocPointerCancelOrUp = (ev: Event) => {
    if (!activePress) return;
    const pType = String(asRecord(ev)?.pointerType || "");
    if (ev.type === "pointercancel") {
      releaseActivePress();
    } else if (ev.type === "pointerup" && pType === "mouse" && activePress.owner.kind === "mouse") {
      // Paired onDocMouseUp handles commit; if mouseup is suppressed by host pointer capture, ensure timer never leaks
      clearBackspaceTimers();
    }
  };

  const onClickCapture = (ev: MouseEvent) => {
    if (disposed) return;
    if (isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    const symBtn = findSymButtonFromTarget(ev.target);
    if (symBtn || (openState && ev.target && symPanelEl.contains(ev.target as Node))) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  };

  const onVisibilityOrWindowBlur = () => {
    if (doc.visibilityState === "hidden") {
      releaseActivePress();
      claimedGamepadButtons.clear();
      recentClaimReleases.clear();
      return;
    }
    releaseActivePress();
  };

  // --- 3. Trackpad & Gamepad Navigation (D-Pad 2D Grid + Claimed Down/Up Pairing + SELECT Passive Entry) ---
  const claimButtonDown = (btn: number) => {
    claimedGamepadButtons.add(btn);
    recentClaimReleases.delete(btn);
  };

  const consumeClaimedButtonUp = (btn: number): boolean => {
    const tNow = nowMs();
    if (claimedGamepadButtons.has(btn)) {
      claimedGamepadButtons.delete(btn);
      recentClaimReleases.set(btn, tNow);
      return true;
    }
    const prevAt = recentClaimReleases.get(btn);
    if (prevAt !== undefined) {
      if (tNow - prevAt <= CLAIM_RELEASE_DEDUP_MS) {
        return true;
      }
      recentClaimReleases.delete(btn);
    }
    return false;
  };

  const releaseVgpOwnedPressMatching = (btn: number, src?: number) => {
    if (activePress?.owner.kind !== "vgp") return;
    const owned = activePress.owner;
    const matchesDirect = owned.button === btn || (src !== undefined && src !== 0 && owned.source === src);
    const matchesLeftPad =
      owned.source === 5 && (btn === PAD_BTN_OK || btn === PAD_BTN_LPAD_CLICK || btn === PAD_BTN_TRIGGER_LEFT || src === 5);
    const matchesRightPad =
      owned.source === 6 && (btn === PAD_BTN_OK || btn === PAD_BTN_RPAD_CLICK || btn === PAD_BTN_TRIGGER_RIGHT || src === 6);
    if (matchesDirect || matchesLeftPad || matchesRightPad) {
      releaseActivePress();
    }
  };

  const moveDpadCursor = (dirBtn: number) => {
    if (!rowButtons.length) return;
    if (!dpadFocusActive) {
      dpadFocusActive = true;
      syncFocusAttributes();
      return;
    }
    const curRow = rowButtons[focusRow] || [];
    const curLen = Math.max(1, curRow.length);
    if (dirBtn === PAD_BTN_DIR_LEFT) {
      focusCol = (focusCol - 1 + curLen) % curLen;
      preferredColRatio = curLen <= 1 ? 0 : focusCol / (curLen - 1);
    } else if (dirBtn === PAD_BTN_DIR_RIGHT) {
      focusCol = (focusCol + 1) % curLen;
      preferredColRatio = curLen <= 1 ? 0 : focusCol / (curLen - 1);
    } else if (dirBtn === PAD_BTN_DIR_UP || dirBtn === PAD_BTN_DIR_DOWN) {
      const ratio = curLen <= 1 ? preferredColRatio : focusCol / (curLen - 1);
      preferredColRatio = ratio;
      const nextRow =
        dirBtn === PAD_BTN_DIR_UP
          ? Math.max(0, focusRow - 1)
          : Math.min(rowButtons.length - 1, focusRow + 1);
      focusRow = nextRow;
      const nextLen = Math.max(1, (rowButtons[nextRow] || []).length);
      focusCol = nextLen <= 1 ? 0 : Math.min(nextLen - 1, Math.round(ratio * (nextLen - 1)));
    }
    syncFocusAttributes();
  };

  const handleGamepadButton = (
    button: number,
    isDown: boolean,
    isRepeat = false,
    source?: number,
  ): boolean => {
    if (disposed) return false;

    if (!isDown) {
      releaseVgpOwnedPressMatching(button, source);
      if (consumeClaimedButtonUp(button)) {
        lastGamepadEdge = { btn: button, down: false, at: nowMs() };
        return true;
      }
    }

    // Trackpad clicks (source 5 / 6) dispatch vgp_onbuttondown onto the hovered [data-key] element directly
    if (source === 5 || source === 6) return false;
    if (!hostAcceptingInput) return false;

    const tNow = nowMs();
    if (
      !isRepeat &&
      lastGamepadEdge &&
      lastGamepadEdge.btn === button &&
      lastGamepadEdge.down === isDown &&
      tNow - lastGamepadEdge.at < 28
    ) {
      return openState || triggerFocused || claimedGamepadButtons.has(button);
    }

    if (!openState) {
      // Dedicated View/Select button (PAD_BTN_SELECT=13) opens ?123 with 2D D-pad focus in both passive & standard modes!
      if (button === PAD_BTN_SELECT) {
        lastGamepadEdge = { btn: button, down: isDown, at: tNow };
        if (isDown) {
          claimButtonDown(button);
          if (!isRepeat) {
            openPanel("123", true);
          }
          return true;
        }
        return false;
      }

      if (!triggerFocused) return false;
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (!isDown) return true;
      if (button === PAD_BTN_OK) {
        claimButtonDown(button);
        if (!isRepeat) {
          openPanel("123", true);
        }
        return true;
      }
      if (button === PAD_BTN_DIR_RIGHT || button === PAD_BTN_DIR_UP || button === PAD_BTN_CANCEL) {
        triggerFocused = false;
        syncFocusAttributes();
        if (button === PAD_BTN_CANCEL) {
          claimButtonDown(button);
          return true;
        }
        return false;
      }
      if (button === PAD_BTN_DIR_LEFT || button === PAD_BTN_DIR_DOWN) {
        claimButtonDown(button);
        return true;
      }
      return false;
    }

    // While Compact Symbol Panel is OPEN:
    if (
      button === PAD_BTN_DIR_UP ||
      button === PAD_BTN_DIR_DOWN ||
      button === PAD_BTN_DIR_LEFT ||
      button === PAD_BTN_DIR_RIGHT
    ) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        moveDpadCursor(button);
      }
      return true;
    }

    if (button === PAD_BTN_CANCEL || button === PAD_BTN_SELECT) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        if (!isRepeat) {
          closePanel(true);
        }
      }
      return true;
    }

    if (button === PAD_BTN_BUMPER_LEFT || button === PAD_BTN_BUMPER_RIGHT) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        if (!isRepeat) {
          switchPage(currentPage === "123" ? "sym2" : "123");
        }
      }
      return true;
    }

    if (button === PAD_BTN_SECONDARY) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        // Ignore native VGP isRepeat: our single timer drives Backspace repeats deterministically!
        if (!isRepeat) {
          beginOwnedPress({ kind: "vgp", button: PAD_BTN_SECONDARY, source: 0 }, null, false);
          activePress!.isBackspaceRepeater = true;
          enqueueCommitAction("backspace", undefined, false);
          armBackspaceRepeat();
        }
      } else {
        releaseVgpOwnedPressMatching(PAD_BTN_SECONDARY, 0);
      }
      return true;
    }

    if (button === PAD_BTN_OPTIONS) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        if (!isRepeat) {
          enqueueCommitAction("space", " ", false);
        }
      }
      return true;
    }

    if (button === PAD_BTN_TRIGGER_RIGHT) {
      const kbNode = getCommitContext().kbNode;
      if (kbNode?.m_rightTrackpad?.active || kbNode?.state?.bRightTrackpadDown) {
        return false;
      }
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        if (!isRepeat) {
          enqueueCommitAction("enter", undefined, false);
        }
      }
      return true;
    }

    if (button === PAD_BTN_OK) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        claimButtonDown(button);
        if (!dpadFocusActive) {
          dpadFocusActive = true;
          syncFocusAttributes();
        }
        const focusedEl = rowButtons[focusRow]?.[focusCol];
        if (!focusedEl) return true;
        const act = focusedEl.getAttribute("data-kb-sym-action");
        if (isRepeat) {
          // Single repeat source for Backspace; allow arrow keys on repeat if held
          if (act === "arrow-left" || act === "arrow-right") {
            executeButtonElement(focusedEl, true);
          }
          return true;
        }
        if (act === "backspace") {
          beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: 0 }, focusedEl, true);
        } else {
          beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: 0 }, focusedEl, false);
          executeButtonElement(focusedEl, true);
        }
      } else {
        releaseVgpOwnedPressMatching(PAD_BTN_OK, 0);
      }
      return true;
    }

    return false;
  };

  const onPanelVgpCapture = (ev: Event) => {
    if (disposed) return;
    const isDown = ev.type === "vgp_onbuttondown";
    const detail = asRecord((ev as CustomEvent).detail);
    const btn = Number(detail?.button);
    const src = typeof detail?.source === "number" ? detail.source : undefined;
    const isRepeat = Boolean(detail?.is_repeat);

    if (!isDown) {
      releaseVgpOwnedPressMatching(btn, src);
    }

    if (!hostAcceptingInput) return;

    if (isDown && btn === PAD_BTN_OK && isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (src !== 5 && src !== 6) claimButtonDown(btn);
      openPanel("123", src !== 5 && src !== 6);
      return;
    }

    // Trackpad click (source 5 = LPAD, 6 = RPAD) MUST carry PAD_BTN_OK (1)!
    const symBtn = findSymButtonFromTarget(ev.target);
    if (symBtn && btn === PAD_BTN_OK && (src === 5 || src === 6 || (!openState && symBtn === triggerEl))) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (isDown) {
        const act = symBtn.getAttribute("data-kb-sym-action");
        if (isRepeat) {
          if (act === "arrow-left" || act === "arrow-right") {
            executeButtonElement(symBtn, false);
          }
          return;
        }
        const ownerSrc = src === 5 || src === 6 ? src : 0;
        if (ownerSrc === 0) claimButtonDown(btn);
        if (symBtn === triggerEl) {
          openPanel("123", ownerSrc === 0);
        } else if (act === "backspace") {
          beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: ownerSrc }, symBtn, true);
        } else {
          beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: ownerSrc }, symBtn, false);
          executeButtonElement(symBtn, ownerSrc === 0);
        }
      } else {
        releaseVgpOwnedPressMatching(btn, src);
      }
      return;
    }

    // D-pad Left from leftmost visible Row_4 key on ABC keyboard focuses the ?123 trigger pill!
    if (
      !openState &&
      !triggerFocused &&
      isDown &&
      btn === PAD_BTN_DIR_LEFT &&
      panel.getAttribute("data-kb-std-layout") === "1"
    ) {
      const targetEl = asRecord(ev.target) as HTMLElement | undefined;
      const keyEl = typeof targetEl?.closest === "function" ? targetEl.closest<HTMLElement>("[data-key]") : undefined;
      if (
        keyEl &&
        panel.contains(keyEl) &&
        (keyEl.getAttribute("data-key") === "SwitchKeys_Steam" ||
          (keyEl.getAttribute("data-key-row") === "4" && keyEl.getAttribute("data-key-col") === "0"))
      ) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        claimButtonDown(btn);
        triggerFocused = true;
        syncFocusAttributes();
        return;
      }
    }
  };

  const handleDocVgpEvent = (ev: Event): boolean => {
    if (disposed) return false;
    const isDown = ev.type === "vgp_onbuttondown";
    const detail = asRecord((ev as CustomEvent).detail);
    const btn = Number(detail?.button);
    const src = typeof detail?.source === "number" ? detail.source : undefined;
    const isRepeat = Boolean(detail?.is_repeat);
    if (!Number.isFinite(btn)) return false;

    if (!isDown) {
      const hadActiveVgpPress =
        activePress?.owner.kind === "vgp" &&
        (activePress.owner.button === btn || (src !== undefined && src !== 0 && activePress.owner.source === src));
      releaseVgpOwnedPressMatching(btn, src);
      if (src === 5 || src === 6) {
        if (hadActiveVgpPress) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          return true;
        }
        return false;
      }
    } else if (src === 5 || src === 6) {
      return false;
    }

    const hasPendingClaim = !isDown && (claimedGamepadButtons.has(btn) || recentClaimReleases.has(btn));
    const canWakeSelect = isDown && hostAcceptingInput && !openState && btn === PAD_BTN_SELECT;
    if (!openState && !triggerFocused && !hasPendingClaim && !canWakeSelect) {
      return false;
    }

    if (handleGamepadButton(btn, isDown, isRepeat, src)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return true;
    }
    return false;
  };

  const onDocVgpCapture = (ev: Event) => {
    handleDocVgpEvent(ev);
  };

  panel.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
  doc.addEventListener("touchmove", onDocTouchMove, { capture: true, passive: false });
  doc.addEventListener("touchend", onDocTouchEnd, { capture: true, passive: false });
  doc.addEventListener("touchcancel", onDocTouchCancel, { capture: true, passive: false });
  panel.addEventListener("mousedown", onMouseDown, true);
  doc.addEventListener("mousemove", onDocMouseMove, true);
  doc.addEventListener("mouseup", onDocMouseUp, true);
  doc.addEventListener("pointerup", onDocPointerCancelOrUp, true);
  doc.addEventListener("pointercancel", onDocPointerCancelOrUp, true);
  panel.addEventListener("click", onClickCapture, true);
  panel.addEventListener("vgp_onbuttondown", onPanelVgpCapture, true);
  panel.addEventListener("vgp_onbuttonup", onPanelVgpCapture, true);
  doc.addEventListener("vgp_onbuttondown", onDocVgpCapture, true);
  doc.addEventListener("vgp_onbuttonup", onDocVgpCapture, true);
  doc.addEventListener("visibilitychange", onVisibilityOrWindowBlur);
  win?.addEventListener?.("blur", onVisibilityOrWindowBlur);

  return {
    isOpen: () => openState,
    isTriggerFocused: () => triggerFocused,
    getPage: () => currentPage,
    open: (page = "123", withDpadFocus = false) => openPanel(page, withDpadFocus),
    setPage: (page) => switchPage(page),
    close: () => closePanel(false),
    syncHostState: (keyboardVisible: boolean, isStandardLayout: boolean) => {
      if (disposed) return;
      const nextAccepting = Boolean(keyboardVisible && isStandardLayout);
      hostAcceptingInput = nextAccepting;
      if (!nextAccepting) {
        resetInteractiveState(false);
      }
    },
    handleGamepadButton,
    handleDocVgpEvent,
    flushQueueForTests: () => actionQueue,
    dispose: () => {
      if (disposed) return;
      const wasOpen = openState;
      disposed = true;
      hostAcceptingInput = false;
      sessionGen += 1;
      releaseActivePress();
      openState = false;
      triggerFocused = false;
      dpadFocusActive = false;
      claimedGamepadButtons.clear();
      recentClaimReleases.clear();
      toggleAttr(kbRoot, COMPACT_SYM_OPEN_ATTR, false);
      toggleAttr(panel, COMPACT_SYM_OPEN_ATTR, false);
      panel.removeAttribute(COMPACT_SYM_PAGE_ATTR);
      if (wasOpen) {
        notifyCompactSymbolPanelState(kbRoot, panel, false);
      }
      panel.removeEventListener("touchstart", onTouchStart, true);
      doc.removeEventListener("touchmove", onDocTouchMove, true);
      doc.removeEventListener("touchend", onDocTouchEnd, true);
      doc.removeEventListener("touchcancel", onDocTouchCancel, true);
      panel.removeEventListener("mousedown", onMouseDown, true);
      doc.removeEventListener("mousemove", onDocMouseMove, true);
      doc.removeEventListener("mouseup", onDocMouseUp, true);
      doc.removeEventListener("pointerup", onDocPointerCancelOrUp, true);
      doc.removeEventListener("pointercancel", onDocPointerCancelOrUp, true);
      panel.removeEventListener("click", onClickCapture, true);
      panel.removeEventListener("vgp_onbuttondown", onPanelVgpCapture, true);
      panel.removeEventListener("vgp_onbuttonup", onPanelVgpCapture, true);
      doc.removeEventListener("vgp_onbuttondown", onDocVgpCapture, true);
      doc.removeEventListener("vgp_onbuttonup", onDocVgpCapture, true);
      doc.removeEventListener("visibilitychange", onVisibilityOrWindowBlur);
      win?.removeEventListener?.("blur", onVisibilityOrWindowBlur);
      triggerEl.remove();
      symPanelEl.remove();
    },
  };
}
