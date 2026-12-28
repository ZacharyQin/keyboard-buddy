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
  unwrapDeepActiveElement,
} from "../osk-core/index.ts";
import {
  nowMs,
  PAD_BTN_BUMPER_LEFT,
  PAD_BTN_BUMPER_RIGHT,
  PAD_BTN_OPTIONS,
  PAD_BTN_SECONDARY,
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
const CLAIM_RELEASE_DEDUP_MS = 64;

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
  skippedSuperseded?: boolean;
  error?: string;
}

export interface CompactSymbolCommitContext {
  panel?: HTMLElement;
  doc?: Document;
  vkm?: Record<string, any>;
  kbNode?: Record<string, any>;
  isSessionAlive?: () => boolean;
  resolveEditable?: () => unknown;
  clearComposition?: (expectedToken?: string) => Promise<IbusActionReply | void> | IbusActionReply | void;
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
  clearFailed?: boolean;
}

export interface PreeditGuardResult {
  hadPreedit: boolean;
  cleared: boolean;
  status: "clean" | "cleared" | "failed_not_executed" | "failed_unknown";
}

function isImeElementActuallyHidden(el: HTMLElement): boolean {
  if (el.getAttribute?.("aria-hidden") === "true" && !el.classList?.contains?.("kb-osk-ime-preedit-lip")) {
    return true;
  }
  const inlineDisplay = el.style?.display;
  const inlineVis = el.style?.visibility;
  if (inlineDisplay === "none" || inlineVis === "hidden") return true;
  try {
    const win = el.ownerDocument?.defaultView;
    if (win && typeof win.getComputedStyle === "function") {
      const cs = win.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return true;
    }
  } catch {
    /* resilient in synthetic DOM tests */
  }
  return false;
}

export function extractActiveImeSnapshotToken(
  panel: HTMLElement | undefined,
  kbNode?: Record<string, any>,
): string | undefined {
  if (panel && typeof panel.querySelector === "function") {
    const lip = panel.querySelector<HTMLElement>(".kb-osk-ime-preedit-lip");
    if (lip && !isImeElementActuallyHidden(lip)) {
      const lipText = (lip.textContent || "").trim();
      if (lipText.length > 0 && !/not[_\s-]*available|\u4e0d\u53ef\u7528/i.test(lipText)) {
        return lipText;
      }
    }
    const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
    if (imeRow && !String(imeRow.className || "").includes("Unavailable") && !isImeElementActuallyHidden(imeRow)) {
      if (typeof imeRow.querySelectorAll === "function") {
        const auxNodes = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-kb-ime-aux="1"]'));
        for (const aux of auxNodes) {
          if (isImeElementActuallyHidden(aux)) continue;
          const t = (aux.textContent || "").trim();
          if (t.length > 0 && !/not[_\s-]*available|\u4e0d\u53ef\u7528/i.test(t)) {
            return t;
          }
        }
        const cands = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]'));
        for (const c of cands) {
          if (c.getAttribute?.("data-kb-ime-empty") === "1" || isImeElementActuallyHidden(c)) continue;
          const t = (c.textContent || "").trim();
          if (t.length > 0) return t;
        }
      } else if (typeof imeRow.querySelector === "function") {
        const cand = imeRow.querySelector<HTMLElement>('[data-key^="IME_LUT_Select_"]');
        if (cand && cand.getAttribute?.("data-kb-ime-empty") !== "1" && !isImeElementActuallyHidden(cand)) {
          const t = (cand.textContent || "").trim();
          if (t.length > 0) return t;
        }
      }
    }
  }

  const ctx = asRecord(kbNode?.context);
  if (ctx) {
    for (const key of ["preedit", "preeditText", "composition", "auxText"]) {
      const val = ctx[key];
      if (typeof val === "string" && val.trim().length > 0) {
        return val.trim();
      }
    }
    if (Array.isArray(ctx.candidates) && ctx.candidates.length > 0) {
      const first = ctx.candidates[0];
      const text = typeof first === "string" ? first : asRecord(first)?.text;
      if (typeof text === "string" && text.trim().length > 0) {
        return text.trim();
      }
    }
  }
  return undefined;
}

export function hasActiveImePreedit(
  panel: HTMLElement | undefined,
  kbNode?: Record<string, any>,
): boolean {
  if (extractActiveImeSnapshotToken(panel, kbNode) !== undefined) {
    return true;
  }
  if (panel && typeof panel.querySelector === "function") {
    const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
    if (imeRow && !String(imeRow.className || "").includes("Unavailable") && !isImeElementActuallyHidden(imeRow)) {
      if (typeof imeRow.querySelectorAll === "function") {
        const cands = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]'));
        if (
          cands.some(
            (c) =>
              c.getAttribute?.("data-kb-ime-empty") !== "1" &&
              !isImeElementActuallyHidden(c) &&
              (c.textContent || "").trim().length > 0,
          )
        ) {
          return true;
        }
      } else if (typeof imeRow.querySelector === "function") {
        const cand = imeRow.querySelector<HTMLElement>('[data-key^="IME_LUT_Select_"]');
        if (
          cand &&
          cand.getAttribute?.("data-kb-ime-empty") !== "1" &&
          !isImeElementActuallyHidden(cand) &&
          (cand.textContent || "").trim().length > 0
        ) {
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
    if (Array.isArray(ctx.candidates) && ctx.candidates.length > 0) {
      return true;
    }
  }

  return false;
}

function unwrapShadowEditable(el: unknown): unknown {
  const rec = asRecord(el);
  if (!rec) return el;
  const sr = asRecord(rec.shadowRoot);
  if (!sr?.activeElement) return el;
  let cur: Element | null | undefined = sr.activeElement as Element;
  let depth = 0;
  while (cur && depth < 8) {
    const innerSr: ShadowRoot | null | undefined = (cur as HTMLElement).shadowRoot;
    if (innerSr?.activeElement && innerSr.activeElement !== cur) {
      cur = innerSr.activeElement;
      depth += 1;
    } else {
      break;
    }
  }
  return isWritableEditableTextTarget(cur) ? cur : el;
}

export function resolveSymbolEditableTarget(
  vkm?: Record<string, any>,
  doc?: Document,
  panel?: HTMLElement,
): unknown {
  const directInput = asRecord(vkm?.m_ActiveElementProps)?.m_elInput;
  if (directInput) {
    const unwrapped = unwrapShadowEditable(directInput);
    if (isWritableEditableTextTarget(unwrapped)) {
      return unwrapped;
    }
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

    const cur = unwrapDeepActiveElement(d);
    if (!cur || (panel && typeof panel.contains === "function" && panel.contains(cur as Node))) {
      continue;
    }
    if (isWritableEditableTextTarget(cur)) {
      return cur;
    }
  }
  return undefined;
}

export interface SymbolTargetDescriptor {
  readonly editable: unknown;
  readonly vkmInput: unknown;
  readonly deepActive: unknown;
  readonly hasCustomVkm: boolean;
}

export function captureSymbolTargetDescriptor(ctx: CompactSymbolCommitContext): SymbolTargetDescriptor {
  const activeProps = asRecord(ctx.vkm?.m_ActiveElementProps);
  const vkmInput = activeProps?.m_elInput;
  const hasCustomVkm = Boolean(
    ctx.vkm?.m_currentVirtualKeyboardRef &&
      (typeof ctx.vkm?.m_fnVROnTextEnteredOverride === "function" ||
        typeof activeProps?.onTextEntered === "function"),
  );
  const resolveEditable =
    ctx.resolveEditable ?? (() => resolveSymbolEditableTarget(ctx.vkm, ctx.doc, ctx.panel));
  const editable = resolveEditable();
  const ownerDoc =
    (asRecord(ctx.vkm?.m_ownerWindow)?.document as Document | undefined) ??
    ctx.doc ??
    ctx.panel?.ownerDocument;
  const deepActive = unwrapDeepActiveElement(ownerDoc);
  return {
    editable,
    vkmInput,
    deepActive,
    hasCustomVkm,
  };
}

export function areSymbolTargetDescriptorsCompatible(
  expected: SymbolTargetDescriptor,
  current: SymbolTargetDescriptor,
): boolean {
  if (expected.editable !== current.editable) return false;
  if (expected.vkmInput !== current.vkmInput) return false;
  if (expected.hasCustomVkm !== current.hasCustomVkm) return false;
  if (expected.editable !== undefined && !isWritableEditableTextTarget(current.editable)) {
    return false;
  }
  if (expected.editable === undefined && !expected.hasCustomVkm && expected.deepActive !== current.deepActive) {
    return false;
  }
  return true;
}

export async function guardImePreeditBeforeSymbolDetailed(
  ctx: CompactSymbolCommitContext,
): Promise<PreeditGuardResult> {
  if (ctx.panel?.getAttribute?.("data-kb-ime-expanded") === "1") {
    collapseOskImeExpanded(ctx.panel);
  }
  const hadPreedit = hasActiveImePreedit(ctx.panel, ctx.kbNode);
  if (!hadPreedit) {
    return { hadPreedit: false, cleared: false, status: "clean" };
  }

  const expectedToken = extractActiveImeSnapshotToken(ctx.panel, ctx.kbNode);
  let resetSucceeded = false;
  try {
    const resetFn = asRecord(ctx.kbNode?.context)?.reset;
    if (typeof resetFn === "function") {
      resetFn.call(ctx.kbNode!.context);
      resetSucceeded = true;
    }
  } catch {
    resetSucceeded = false;
  }

  if (typeof ctx.clearComposition === "function") {
    try {
      const reply = await ctx.clearComposition(expectedToken);
      if (reply === undefined) {
        return { hadPreedit: true, cleared: true, status: "cleared" };
      }
      if (reply.ok === true) {
        return { hadPreedit: true, cleared: true, status: "cleared" };
      }
      const status =
        reply.delivery === "not_executed" ? "failed_not_executed" : "failed_unknown";
      return { hadPreedit: true, cleared: false, status };
    } catch {
      return { hadPreedit: true, cleared: false, status: "failed_unknown" };
    }
  }

  if (resetSucceeded && !hasActiveImePreedit(ctx.panel, ctx.kbNode)) {
    return { hadPreedit: true, cleared: true, status: "cleared" };
  }
  return { hadPreedit: true, cleared: false, status: "failed_not_executed" };
}

export async function guardImePreeditBeforeSymbol(ctx: CompactSymbolCommitContext): Promise<boolean> {
  const res = await guardImePreeditBeforeSymbolDetailed(ctx);
  return res.hadPreedit && res.cleared;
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

function resolveFunctionalVkmKey(
  action: CompactSymbolActionKind,
  panel: HTMLElement | undefined,
): string {
  if (action === "backspace") return "Backspace";
  if (action === "enter") return "Enter";
  if (action === "arrow-left") return "ArrowLeft";
  if (action === "arrow-right") return "ArrowRight";
  if (action === "paste") return "VKPaste";
  if (action === "dismiss") {
    const hasDone = Boolean(panel?.querySelector?.('[data-key="VKDone"]'));
    return hasDone ? "VKDone" : "VKClose";
  }
  return "";
}

function executeSyncPostPreeditDispatch(
  action: CompactSymbolActionKind,
  value: string | undefined,
  ctx: CompactSymbolCommitContext,
  preeditCleared: boolean,
): CompactSymbolCommitResult | "needs_async_ibus" {
  if (ctx.panel?.getAttribute?.("data-kb-ime-expanded") === "1") {
    collapseOskImeExpanded(ctx.panel);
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
        // VKM threw inside HandleVirtualKeyDown: effect may have partially mutated input; NEVER duplicate via fallback!
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
    }

    const editable = resolveEditable();
    if (editable && applyDomDeltaEdit(editable, 0, text) === "handled") {
      return { ok: true, via: "dom", preeditCleared };
    }

    if (typeof ctx.commitViaIbus === "function") {
      return "needs_async_ibus";
    }

    const steamInput = ctx.getSteamInput?.();
    if (typeof steamInput?.ControllerKeyboardSendText === "function") {
      try {
        steamInput.ControllerKeyboardSendText(text);
        return { ok: true, via: "steam-input", preeditCleared };
      } catch {
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
    }

    return { ok: false, via: "none", preeditCleared };
  }

  const vkmKey = resolveFunctionalVkmKey(action, ctx.panel);
  if (!vkmKey) return { ok: false, via: "none", preeditCleared };

  if (vkm && typeof vkm.HandleVirtualKeyDown === "function") {
    try {
      vkm.HandleVirtualKeyDown(vkmKey, false);
      return { ok: true, via: "vkm", preeditCleared };
    } catch {
      return { ok: false, via: "none", preeditCleared, ambiguous: true };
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
      return { ok: false, via: "none", preeditCleared, ambiguous: true };
    }
  }

  return { ok: false, via: "none", preeditCleared };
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

  const guard = await guardImePreeditBeforeSymbolDetailed(ctx);
  if (!isAlive()) {
    return {
      ok: false,
      via: "none",
      preeditCleared: guard.cleared,
      canceled: true,
    };
  }

  // Fail-closed: if preedit was active and clearing failed or timed out, NEVER inject symbols/keys into active IME!
  // (Exception: "dismiss" closing the OSK may still hide the keyboard shell safely.)
  if (guard.hadPreedit && !guard.cleared && action !== "dismiss") {
    return {
      ok: false,
      via: "none",
      preeditCleared: false,
      clearFailed: true,
      ambiguous: guard.status === "failed_unknown",
    };
  }

  const preeditCleared = guard.cleared;
  const syncRes = executeSyncPostPreeditDispatch(action, value, ctx, preeditCleared);
  if (syncRes !== "needs_async_ibus") {
    return syncRes;
  }

  const text = action === "space" ? " " : String(value ?? "");
  if (!text) return { ok: false, via: "none", preeditCleared };

  if (!isAlive()) {
    return { ok: false, via: "none", preeditCleared, canceled: true };
  }

  let ibusReply: IbusActionReply | undefined;
  try {
    ibusReply = await ctx.commitViaIbus!(text);
  } catch {
    return { ok: false, via: "none", preeditCleared, ambiguous: true };
  }

  if (!isAlive()) {
    return { ok: false, via: "none", preeditCleared, canceled: true };
  }
  if (ibusReply?.ok === true) {
    return { ok: true, via: "ibus", preeditCleared: true };
  }

  // Strict fail-closed whitelist: ONLY allow SteamClient.Input fallback when IBus explicitly proves "not_executed"!
  const explicitlyNotExecuted =
    ibusReply?.ok === false && ibusReply.delivery === "not_executed";
  if (!explicitlyNotExecuted) {
    return { ok: false, via: "none", preeditCleared, ambiguous: true };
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
      return { ok: false, via: "none", preeditCleared, ambiguous: true };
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

type VgpLeaseSource = 0 | 5 | 6;

type SymPressOwner =
  | { kind: "mouse" }
  | { kind: "touch"; touchId: number }
  | { kind: "vgp"; button: number; source: VgpLeaseSource };

interface ActiveSymPress {
  owner: SymPressOwner;
  pressId: number;
  targetSnapshot: SymbolTargetDescriptor;
  buttonEl: HTMLElement | null;
  isBackspaceRepeater: boolean;
}

interface ButtonLeaseState {
  source: VgpLeaseSource;
  button: number;
  downAt: number;
  rawDownSeen: boolean;
  domDownSeen: boolean;
  rawUpSeen: boolean;
  domUpSeen: boolean;
  upAt: number | null;
}

export interface MountCompactSymbolPanelOptions {
  doc: Document;
  kbRoot: HTMLElement;
  panel: HTMLElement;
  getCommitContext: () => CompactSymbolCommitContext;
  isHostLiveVisible?: () => boolean;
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
  const { doc, kbRoot, panel, getCommitContext, isHostLiveVisible, onLayoutChanged } = options;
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
  let imeCandCursorIdx = 0;

  let sessionGen = 0;
  let nextPressId = 1;
  let actionQueue: Promise<void> = Promise.resolve();
  let asyncQueueDepth = 0;
  let repeatInFlight = false;

  let activePress: ActiveSymPress | null = null;
  let activeTouchStartPt: { x: number; y: number } | null = null;
  let pressedBtnEl: HTMLElement | null = null;
  let lastTouchAt = 0;
  let bsDelayTimer: ReturnType<typeof setTimeout> | undefined;
  let bsRepeatTimer: ReturnType<typeof setInterval> | undefined;

  const activeButtonLeases = new Map<string, ButtonLeaseState>();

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

  const isLiveAcceptingInput = (): boolean => {
    if (disposed || !hostAcceptingInput || panel.isConnected === false) return false;
    const stdAttr = panel.getAttribute("data-kb-std-layout");
    if (stdAttr !== null && stdAttr !== "1") return false;
    if (isHostLiveVisible && !isHostLiveVisible()) return false;
    return true;
  };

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
    nextPressId += 1;
    repeatInFlight = false;
    activePress = null;
    activeTouchStartPt = null;
    setPressedElement(null);
  };

  const isImeExpandedSheetOpen = (): boolean =>
    openState && panel.getAttribute("data-kb-ime-expanded") === "1";

  const getVisibleImeCandidateNodes = (): HTMLElement[] => {
    const imeRow =
      typeof panel.querySelector === "function"
        ? panel.querySelector<HTMLElement>(".Row_IME")
        : null;
    if (!imeRow || typeof imeRow.querySelectorAll !== "function") return [];
    return Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]')).filter(
      (c) =>
        c.getAttribute("data-kb-ime-empty") !== "1" &&
        !isImeElementActuallyHidden(c) &&
        (c.textContent || "").trim().length > 0,
    );
  };

  const syncImeCandidateFocusHighlight = () => {
    const cands = getVisibleImeCandidateNodes();
    if (!isImeExpandedSheetOpen() || cands.length === 0) {
      for (const c of cands) {
        toggleAttr(c, "data-kb-sym-focus", false);
      }
      return;
    }
    if (imeCandCursorIdx >= cands.length) {
      imeCandCursorIdx = cands.length - 1;
    }
    if (imeCandCursorIdx < 0) {
      imeCandCursorIdx = 0;
    }
    for (let i = 0; i < cands.length; i++) {
      toggleAttr(cands[i], "data-kb-sym-focus", i === imeCandCursorIdx);
    }
  };

  const syncFocusAttributes = () => {
    const liveAccepting = isLiveAcceptingInput();
    const sheetOpen = isImeExpandedSheetOpen();
    toggleAttr(triggerEl, "data-kb-sym-focus", !openState && triggerFocused && liveAccepting);
    for (let r = 0; r < rowButtons.length; r++) {
      const row = rowButtons[r];
      for (let c = 0; c < row.length; c++) {
        const focused = openState && !sheetOpen && dpadFocusActive && r === focusRow && c === focusCol;
        toggleAttr(row[c], "data-kb-sym-focus", focused);
      }
    }
    syncImeCandidateFocusHighlight();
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

  interface EnqueueOptions {
    allowWhenClosed?: boolean;
    boundTarget?: SymbolTargetDescriptor;
    boundPressId?: number;
    onDone?: () => void;
  }

  const enqueueCommitAction = (
    action: CompactSymbolActionKind,
    val: string | undefined,
    opts: EnqueueOptions = {},
  ): void => {
    const { allowWhenClosed = false, boundTarget, boundPressId, onDone } = opts;
    const expectedGen = sessionGen;
    const initialCtx = getCommitContext();
    const expectedTarget = boundTarget ?? captureSymbolTargetDescriptor(initialCtx);

    const isSessionAlive = (): boolean => {
      if (disposed || sessionGen !== expectedGen) return false;
      if (!allowWhenClosed && (!openState || !isLiveAcceptingInput())) return false;
      if (boundPressId !== undefined) {
        if (!activePress || activePress.pressId !== boundPressId || !activePress.isBackspaceRepeater) {
          return false;
        }
      }
      if (action !== "dismiss") {
        const curTarget = captureSymbolTargetDescriptor(getCommitContext());
        if (!areSymbolTargetDescriptorsCompatible(expectedTarget, curTarget)) {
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
      const fastRes = executeSyncPostPreeditDispatch(action, val, initialCtx, false);
      if (fastRes !== "needs_async_ibus") {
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
    if (!isLiveAcceptingInput()) return;
    releaseActivePress();
    sessionGen += 1;
    triggerFocused = false;
    imeCandCursorIdx = 0;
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

  const resetInteractiveState = (preserveClaimedLeases = false) => {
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
    imeCandCursorIdx = 0;
    if (!preserveClaimedLeases) {
      activeButtonLeases.clear();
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

  const closePanel = (preserveClaimedLeases = false) => {
    resetInteractiveState(preserveClaimedLeases);
  };

  const isBackspaceRepeatStillValid = (expectedPressId: number): boolean => {
    if (
      disposed ||
      !openState ||
      !isLiveAcceptingInput() ||
      isImeExpandedSheetOpen() ||
      !activePress ||
      activePress.pressId !== expectedPressId ||
      !activePress.isBackspaceRepeater
    ) {
      return false;
    }
    const btn = activePress.buttonEl;
    if (btn && (btn.isConnected === false || btn.getAttribute("data-kb-sym-action") !== "backspace")) {
      return false;
    }
    const curTarget = captureSymbolTargetDescriptor(getCommitContext());
    if (!areSymbolTargetDescriptorsCompatible(activePress.targetSnapshot, curTarget)) {
      return false;
    }
    return true;
  };

  const armBackspaceRepeat = (pressId: number, boundTarget: SymbolTargetDescriptor) => {
    clearBackspaceTimers();
    bsDelayTimer = setTimeout(() => {
      bsDelayTimer = undefined;
      if (!isBackspaceRepeatStillValid(pressId)) {
        if (activePress?.pressId === pressId) {
          activePress.isBackspaceRepeater = false;
        }
        clearBackspaceTimers();
        return;
      }
      bsRepeatTimer = setInterval(() => {
        if (!isBackspaceRepeatStillValid(pressId)) {
          if (activePress?.pressId === pressId) {
            activePress.isBackspaceRepeater = false;
          }
          clearBackspaceTimers();
          return;
        }
        if (repeatInFlight) return;
        repeatInFlight = true;
        enqueueCommitAction("backspace", undefined, {
          allowWhenClosed: false,
          boundTarget,
          boundPressId: pressId,
          onDone: () => {
            repeatInFlight = false;
          },
        });
      }, BACKSPACE_REPEAT_INTERVAL_MS);
    }, BACKSPACE_INITIAL_DELAY_MS);
  };

  const executeButtonElement = (
    btnEl: HTMLElement | null | undefined,
    preserveClaimedLeasesOnClose = false,
    boundTarget?: SymbolTargetDescriptor,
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
      closePanel(preserveClaimedLeasesOnClose);
      return;
    }
    if (action === "dismiss") {
      closePanel(preserveClaimedLeasesOnClose);
      enqueueCommitAction("dismiss", undefined, { allowWhenClosed: true });
      return;
    }
    enqueueCommitAction(action, val, { allowWhenClosed: false, boundTarget });
  };

  const isSamePressOwner = (a: SymPressOwner, b: SymPressOwner): boolean => {
    if (a.kind !== b.kind) return false;
    if (a.kind === "mouse") return true;
    if (a.kind === "touch" && b.kind === "touch") return a.touchId === b.touchId;
    if (a.kind === "vgp" && b.kind === "vgp") return a.source === b.source && a.button === b.button;
    return false;
  };

  const beginOwnedPress = (
    owner: SymPressOwner,
    btnEl: HTMLElement | null,
    fireImmediateIfBackspace: boolean,
  ): boolean => {
    if (activePress && !isSamePressOwner(activePress.owner, owner)) {
      return false;
    }
    clearBackspaceTimers();
    const pressId = (nextPressId += 1);
    const targetSnapshot = captureSymbolTargetDescriptor(getCommitContext());
    const isBs = Boolean(
      fireImmediateIfBackspace &&
        (!btnEl || btnEl.getAttribute("data-kb-sym-action") === "backspace"),
    );
    activePress = {
      owner,
      pressId,
      targetSnapshot,
      buttonEl: btnEl,
      isBackspaceRepeater: isBs,
    };
    setPressedElement(btnEl);
    if (isBs) {
      enqueueCommitAction("backspace", undefined, {
        allowWhenClosed: false,
        boundTarget: targetSnapshot,
      });
      armBackspaceRepeat(pressId, targetSnapshot);
    }
    return true;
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
    if (isImeExpandedSheetOpen()) return null;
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

  const isSameRect = (
    a: { left: number; top: number; width: number; height: number },
    b: { left: number; top: number; width: number; height: number },
  ): boolean =>
    a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

  const isButtonIndividuallyLaidOut = (btn: HTMLElement | null): boolean => {
    if (!btn || typeof btn.getBoundingClientRect !== "function") return false;
    const br = btn.getBoundingClientRect();
    if (br.width <= 0 || br.height <= 0) return false;
    if (!openState) {
      // Trigger pill in CSS is ~11.8% width at bottom-left; if it equals the full panel width or shares
      // the identical unlaid-out mock default rect as symPanelEl, CSS layout is not active.
      if (typeof symPanelEl.getBoundingClientRect === "function") {
        const sr = symPanelEl.getBoundingClientRect();
        if (isSameRect(br, sr)) return false;
      }
      return true;
    }
    const firstRow = rowButtons[0] || [];
    if (firstRow.length >= 2) {
      const r0 = firstRow[0].getBoundingClientRect();
      const r1 = firstRow[1].getBoundingClientRect();
      if (isSameRect(br, r0) && isSameRect(r0, r1)) {
        return false;
      }
    }
    return true;
  };

  const isContainerLaidOut = (): boolean => {
    const container = openState ? symPanelEl : triggerEl;
    if (typeof container.getBoundingClientRect !== "function") return false;
    const cr = container.getBoundingClientRect();
    if (cr.width <= 0 || cr.height <= 0) return false;
    if (!openState) {
      return isButtonIndividuallyLaidOut(triggerEl);
    }
    if (typeof triggerEl.getBoundingClientRect === "function") {
      const tr = triggerEl.getBoundingClientRect();
      if (isSameRect(cr, tr)) {
        return false;
      }
    }
    return true;
  };

  const resolveTouchReleaseButton = (
    clientX: number,
    clientY: number,
    fallbackStationaryBtn: HTMLElement | null,
  ): HTMLElement | null => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return fallbackStationaryBtn;
    }
    if (isImeExpandedSheetOpen()) return null;
    if (typeof doc.elementFromPoint === "function") {
      return findSymButtonFromTarget(doc.elementFromPoint(clientX, clientY));
    }
    const containerLaidOut = isContainerLaidOut();
    const container = openState ? symPanelEl : triggerEl;
    if (containerLaidOut && typeof container.getBoundingClientRect === "function") {
      const cr = container.getBoundingClientRect();
      if (!isPointInsideRect(clientX, clientY, cr)) {
        return null;
      }
    }
    if (openState) {
      for (const row of rowButtons) {
        for (const btn of row) {
          if (isButtonIndividuallyLaidOut(btn) && isPointInsideRect(clientX, clientY, btn.getBoundingClientRect())) {
            return btn;
          }
        }
      }
    } else if (isButtonIndividuallyLaidOut(triggerEl)) {
      return isPointInsideRect(clientX, clientY, triggerEl.getBoundingClientRect()) ? triggerEl : null;
    }
    if (fallbackStationaryBtn && isButtonIndividuallyLaidOut(fallbackStationaryBtn)) {
      if (!isPointInsideRect(clientX, clientY, fallbackStationaryBtn.getBoundingClientRect())) {
        return null;
      }
    }
    return fallbackStationaryBtn;
  };

  const isNativeSwitch123Target = (target: EventTarget | null): boolean => {
    if (openState || !isLiveAcceptingInput()) return false;
    const el = asRecord(target) as HTMLElement | undefined;
    if (!el || typeof el.closest !== "function") return false;
    const keyEl = el.closest<HTMLElement>('[data-key="SwitchKeys_123"]');
    return Boolean(keyEl && panel.contains(keyEl));
  };

  // --- 1. Touch Events (single-finger & cross-source exclusive, exact end-point validation, Backspace hold-to-repeat) ---
  const onTouchStart = (ev: TouchEvent) => {
    if (!isLiveAcceptingInput() || isImeExpandedSheetOpen()) return;
    const firstChanged = ev.changedTouches?.[0];
    const target = firstChanged?.target ?? ev.target;

    // Cross-source & multi-finger exclusivity: never hijack an active press owned by touch/mouse/VGP!
    if (activePress) {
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

    const movedFar =
      Boolean(activeTouchStartPt) &&
      Math.hypot(touch.clientX - activeTouchStartPt!.x, touch.clientY - activeTouchStartPt!.y) > 4;
    const hit = resolveTouchReleaseButton(
      touch.clientX,
      touch.clientY,
      movedFar ? null : activePress.buttonEl,
    );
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

    const wasBsRepeater = activePress.isBackspaceRepeater;
    const boundTarget = activePress.targetSnapshot;
    const finalBtn = resolveTouchReleaseButton(touch.clientX, touch.clientY, activePress.buttonEl);
    releaseActivePress();

    if (finalBtn && !(wasBsRepeater && finalBtn.getAttribute("data-kb-sym-action") === "backspace")) {
      executeButtonElement(finalBtn, false, boundTarget);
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

  // --- 2. Mouse & Pointer Events (0 focus-theft, cross-boundary doc+win release, slide-out cancel) ---
  const onMouseDown = (ev: MouseEvent) => {
    if (!isLiveAcceptingInput() || isImeExpandedSheetOpen() || ev.button !== 0) return;
    if (isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!activePress && nowMs() - lastTouchAt >= 650) openPanel("123", false);
      return;
    }
    const symBtn = findSymButtonFromTarget(ev.target);
    if (!symBtn && !(openState && ev.target && symPanelEl.contains(ev.target as Node))) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (activePress || nowMs() - lastTouchAt < 650) return;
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
    const boundTarget = activePress.targetSnapshot;
    const hitFromTarget = ev.target ? findSymButtonFromTarget(ev.target) : null;
    const finalBtn =
      hitFromTarget ??
      (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)
        ? resolveTouchReleaseButton(ev.clientX, ev.clientY, activePress.buttonEl)
        : activePress.buttonEl);
    releaseActivePress();
    if (finalBtn && !(wasBsRepeater && finalBtn.getAttribute("data-kb-sym-action") === "backspace")) {
      executeButtonElement(finalBtn, false, boundTarget);
    }
  };

  const onDocPointerCancelOrUp = (ev: Event) => {
    if (!activePress) return;
    const pType = String(asRecord(ev)?.pointerType || "");
    if (ev.type === "pointercancel") {
      if (pType === "mouse" && activePress.owner.kind === "mouse") {
        releaseActivePress();
      } else if (pType === "touch" && activePress.owner.kind === "touch") {
        releaseActivePress();
      } else if (!pType && activePress.owner.kind !== "vgp") {
        releaseActivePress();
      }
    } else if (ev.type === "pointerup" && pType === "mouse" && activePress.owner.kind === "mouse") {
      // Paired onDocMouseUp handles commit; ensure Backspace timer stops immediately on pointerup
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
      activeButtonLeases.clear();
      return;
    }
    releaseActivePress();
  };

  // --- 3. Cross-Channel Button Lease Table (pairing raw trackpadInput + DOM vgp_onbuttondown/up cleanly) ---
  const makeLeaseKey = (src: VgpLeaseSource, btn: number): string => `${src}:${btn}`;

  const pruneStaleButtonLeases = (tNow: number) => {
    for (const [k, lease] of Array.from(activeButtonLeases.entries())) {
      if (lease.upAt !== null && tNow - lease.upAt > CLAIM_RELEASE_DEDUP_MS) {
        activeButtonLeases.delete(k);
      } else if (lease.upAt === null && tNow - lease.downAt > 15000) {
        activeButtonLeases.delete(k);
      }
    }
  };

  const claimCrossChannelDown = (
    src: VgpLeaseSource,
    btn: number,
    channel: "raw" | "dom",
    isRepeat: boolean,
  ): "execute" | "duplicate_channel_down" | "repeat_down" => {
    const tNow = nowMs();
    pruneStaleButtonLeases(tNow);
    const key = makeLeaseKey(src, btn);
    const existing = activeButtonLeases.get(key);
    if (existing && existing.upAt === null) {
      if (isRepeat) {
        if (channel === "raw") existing.rawDownSeen = true;
        else existing.domDownSeen = true;
        return "repeat_down";
      }
      const alreadySeenSameChannel =
        channel === "raw" ? existing.rawDownSeen : existing.domDownSeen;
      if (!alreadySeenSameChannel && tNow - existing.downAt <= CLAIM_RELEASE_DEDUP_MS) {
        if (channel === "raw") existing.rawDownSeen = true;
        else existing.domDownSeen = true;
        return "duplicate_channel_down";
      }
    }
    activeButtonLeases.set(key, {
      source: src,
      button: btn,
      downAt: tNow,
      rawDownSeen: channel === "raw",
      domDownSeen: channel === "dom",
      rawUpSeen: false,
      domUpSeen: false,
      upAt: null,
    });
    return isRepeat ? "repeat_down" : "execute";
  };

  const hasActiveOrPendingLease = (
    src: VgpLeaseSource,
    btn: number,
    channel: "raw" | "dom",
    isDown: boolean,
  ): boolean => {
    const tNow = nowMs();
    pruneStaleButtonLeases(tNow);
    const lease = activeButtonLeases.get(makeLeaseKey(src, btn));
    if (!lease) return false;
    if (isDown) {
      if (lease.upAt !== null) return false;
      const seenHere = channel === "raw" ? lease.rawDownSeen : lease.domDownSeen;
      return !seenHere || tNow - lease.downAt <= CLAIM_RELEASE_DEDUP_MS;
    }
    if (lease.upAt === null) return true;
    const upSeenHere = channel === "raw" ? lease.rawUpSeen : lease.domUpSeen;
    return !upSeenHere && tNow - lease.upAt <= CLAIM_RELEASE_DEDUP_MS;
  };

  const consumeCrossChannelUp = (
    src: VgpLeaseSource,
    btn: number,
    channel: "raw" | "dom",
  ): boolean => {
    const tNow = nowMs();
    pruneStaleButtonLeases(tNow);
    const key = makeLeaseKey(src, btn);
    const lease = activeButtonLeases.get(key);
    if (!lease) return false;
    if (lease.upAt === null) {
      lease.upAt = tNow;
      if (channel === "raw") lease.rawUpSeen = true;
      else lease.domUpSeen = true;
      if (
        (lease.rawDownSeen ? lease.rawUpSeen : true) &&
        (lease.domDownSeen ? lease.domUpSeen : true) &&
        lease.rawDownSeen === lease.domDownSeen
      ) {
        activeButtonLeases.delete(key);
      }
      return true;
    }
    const alreadyUpHere = channel === "raw" ? lease.rawUpSeen : lease.domUpSeen;
    if (!alreadyUpHere && tNow - lease.upAt <= CLAIM_RELEASE_DEDUP_MS) {
      if (channel === "raw") lease.rawUpSeen = true;
      else lease.domUpSeen = true;
      activeButtonLeases.delete(key);
      return true;
    }
    activeButtonLeases.delete(key);
    return false;
  };

  const releaseVgpOwnedPressMatching = (btn: number, src: VgpLeaseSource) => {
    if (activePress?.owner.kind !== "vgp") return;
    const owned = activePress.owner;
    if (owned.source === src && owned.button === btn) {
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

  const handleExpandedImeGamepadButton = (
    button: number,
    isRepeat: boolean,
  ): boolean => {
    const cands = getVisibleImeCandidateNodes();
    const kbNode = getCommitContext().kbNode;

    if (button === PAD_BTN_CANCEL || button === PAD_BTN_SELECT) {
      if (!isRepeat) {
        collapseOskImeExpanded(panel);
        syncFocusAttributes();
      }
      return true;
    }

    if (
      button === PAD_BTN_DIR_LEFT ||
      button === PAD_BTN_DIR_RIGHT ||
      button === PAD_BTN_DIR_UP ||
      button === PAD_BTN_DIR_DOWN
    ) {
      if (cands.length > 0) {
        const cols = 5;
        if (button === PAD_BTN_DIR_LEFT) {
          imeCandCursorIdx = (imeCandCursorIdx - 1 + cands.length) % cands.length;
        } else if (button === PAD_BTN_DIR_RIGHT) {
          imeCandCursorIdx = (imeCandCursorIdx + 1) % cands.length;
        } else if (button === PAD_BTN_DIR_UP) {
          imeCandCursorIdx = Math.max(0, imeCandCursorIdx - cols);
        } else if (button === PAD_BTN_DIR_DOWN) {
          imeCandCursorIdx = Math.min(cands.length - 1, imeCandCursorIdx + cols);
        }
        syncImeCandidateFocusHighlight();
      }
      return true;
    }

    if (button === PAD_BTN_BUMPER_LEFT || button === PAD_BTN_BUMPER_RIGHT) {
      if (!isRepeat) {
        kbNode?.TypeKeyInternal?.({
          strKey: button === PAD_BTN_BUMPER_LEFT ? "IME_LUT_Up" : "IME_LUT_Down",
        });
        syncImeCandidateFocusHighlight();
      }
      return true;
    }

    if (button === PAD_BTN_OK) {
      if (!isRepeat) {
        const targetCand = cands[imeCandCursorIdx] ?? cands[0];
        if (targetCand) {
          const dataKey = targetCand.getAttribute("data-key") || "";
          if (typeof kbNode?.TypeKey === "function") {
            kbNode.TypeKey(targetCand);
          } else if (dataKey && typeof kbNode?.TypeKeyInternal === "function") {
            kbNode.TypeKeyInternal({ strKey: dataKey });
          } else {
            targetCand.click?.();
          }
        }
        collapseOskImeExpanded(panel);
        syncFocusAttributes();
      }
      return true;
    }

    if (button === PAD_BTN_SECONDARY) {
      if (!isRepeat) {
        const bsEl =
          typeof panel.querySelector === "function"
            ? panel.querySelector<HTMLElement>('[data-key="Backspace"]')
            : null;
        if (bsEl && typeof kbNode?.TypeKey === "function") {
          kbNode.TypeKey(bsEl);
        } else if (typeof kbNode?.TypeKeyInternal === "function") {
          kbNode.TypeKeyInternal({ strKey: "Backspace" });
        } else {
          collapseOskImeExpanded(panel);
        }
        if (!hasActiveImePreedit(panel, kbNode)) {
          collapseOskImeExpanded(panel);
        }
        syncFocusAttributes();
      }
      return true;
    }

    // Swallow OPTIONS (Y) and R2 while expanded IME candidate sheet occludes symbol keys!
    if (button === PAD_BTN_OPTIONS || button === PAD_BTN_TRIGGER_RIGHT) {
      return true;
    }

    return false;
  };

  const dispatchGamepadButtonInternal = (
    button: number,
    isDown: boolean,
    isRepeat: boolean,
    source: number | undefined,
    channel: "raw" | "dom",
  ): boolean => {
    if (disposed) return false;
    if (source === 5 || source === 6) return false;
    const leaseSrc: VgpLeaseSource = 0;

    if (!isDown) {
      releaseVgpOwnedPressMatching(button, leaseSrc);
      return consumeCrossChannelUp(leaseSrc, button, channel);
    }

    // If a sibling channel already claimed this physical button press (e.g. raw B down closed the panel,
    // and now the paired DOM vgp_onbuttondown arrives for the same press), swallow the duplicate cleanly!
    if (hasActiveOrPendingLease(leaseSrc, button, channel, true) && !isRepeat) {
      claimCrossChannelDown(leaseSrc, button, channel, false);
      return true;
    }

    if (!isLiveAcceptingInput()) return false;

    if (!openState) {
      if (button === PAD_BTN_SELECT) {
        const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
        if (claim === "execute") {
          openPanel("123", true);
        }
        return true;
      }

      if (!triggerFocused) return false;
      if (button === PAD_BTN_OK) {
        const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
        if (claim === "execute") {
          openPanel("123", true);
        }
        return true;
      }
      if (button === PAD_BTN_DIR_RIGHT || button === PAD_BTN_DIR_UP || button === PAD_BTN_CANCEL) {
        triggerFocused = false;
        syncFocusAttributes();
        if (button === PAD_BTN_CANCEL) {
          claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
          return true;
        }
        return false;
      }
      if (button === PAD_BTN_DIR_LEFT || button === PAD_BTN_DIR_DOWN) {
        claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
        return true;
      }
      return false;
    }

    // When .Row_IME is re-expanded while ?123/#+= is open, route gamepad controls to the candidate sheet
    // instead of operating the occluded symbol grid underneath!
    if (isImeExpandedSheetOpen()) {
      const handled = [
        PAD_BTN_CANCEL,
        PAD_BTN_SELECT,
        PAD_BTN_DIR_LEFT,
        PAD_BTN_DIR_RIGHT,
        PAD_BTN_DIR_UP,
        PAD_BTN_DIR_DOWN,
        PAD_BTN_BUMPER_LEFT,
        PAD_BTN_BUMPER_RIGHT,
        PAD_BTN_OK,
        PAD_BTN_SECONDARY,
        PAD_BTN_OPTIONS,
        PAD_BTN_TRIGGER_RIGHT,
      ].includes(button);
      if (!handled) return false;
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim !== "duplicate_channel_down") {
        handleExpandedImeGamepadButton(button, claim === "repeat_down");
      }
      return true;
    }

    if (
      button === PAD_BTN_DIR_UP ||
      button === PAD_BTN_DIR_DOWN ||
      button === PAD_BTN_DIR_LEFT ||
      button === PAD_BTN_DIR_RIGHT
    ) {
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim !== "duplicate_channel_down") {
        moveDpadCursor(button);
      }
      return true;
    }

    if (button === PAD_BTN_CANCEL || button === PAD_BTN_SELECT) {
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim === "execute") {
        closePanel(true);
      }
      return true;
    }

    if (button === PAD_BTN_BUMPER_LEFT || button === PAD_BTN_BUMPER_RIGHT) {
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim === "execute") {
        switchPage(currentPage === "123" ? "sym2" : "123");
      }
      return true;
    }

    if (button === PAD_BTN_SECONDARY) {
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim === "execute") {
        beginOwnedPress({ kind: "vgp", button: PAD_BTN_SECONDARY, source: 0 }, null, true);
      }
      return true;
    }

    if (button === PAD_BTN_OPTIONS) {
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim === "execute") {
        enqueueCommitAction("space", " ");
      }
      return true;
    }

    if (button === PAD_BTN_TRIGGER_RIGHT) {
      const kbNode = getCommitContext().kbNode;
      if (kbNode?.m_rightTrackpad?.active || kbNode?.state?.bRightTrackpadDown) {
        return false;
      }
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim === "execute") {
        enqueueCommitAction("enter", undefined);
      }
      return true;
    }

    if (button === PAD_BTN_OK) {
      const claim = claimCrossChannelDown(leaseSrc, button, channel, isRepeat);
      if (claim === "duplicate_channel_down") {
        return true;
      }
      if (!dpadFocusActive) {
        dpadFocusActive = true;
        syncFocusAttributes();
      }
      const focusedEl = rowButtons[focusRow]?.[focusCol];
      if (!focusedEl) return true;
      const act = focusedEl.getAttribute("data-kb-sym-action");
      if (claim === "repeat_down") {
        if (act === "arrow-left" || act === "arrow-right") {
          executeButtonElement(focusedEl, true);
        }
        return true;
      }
      if (act === "backspace") {
        beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: 0 }, focusedEl, true);
      } else {
        if (beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: 0 }, focusedEl, false)) {
          executeButtonElement(focusedEl, true, activePress?.targetSnapshot);
        }
      }
      return true;
    }

    return false;
  };

  const handleGamepadButton = (
    button: number,
    isDown: boolean,
    isRepeat = false,
    source?: number,
  ): boolean => dispatchGamepadButtonInternal(button, isDown, isRepeat, source, "raw");

  const onPanelVgpCapture = (ev: Event) => {
    if (disposed) return;
    const isDown = ev.type === "vgp_onbuttondown";
    const detail = asRecord((ev as CustomEvent).detail);
    const btn = Number(detail?.button);
    const rawSrc = typeof detail?.source === "number" ? detail.source : undefined;
    const isRepeat = Boolean(detail?.is_repeat);
    if (!Number.isFinite(btn)) return;

    const isTrackpadSrc = rawSrc === 5 || rawSrc === 6;
    const leaseSrc: VgpLeaseSource = rawSrc === 5 ? 5 : rawSrc === 6 ? 6 : 0;

    if (!isDown) {
      if (isTrackpadSrc) {
        if (btn === PAD_BTN_OK) {
          releaseVgpOwnedPressMatching(PAD_BTN_OK, leaseSrc);
          if (consumeCrossChannelUp(leaseSrc, PAD_BTN_OK, "dom")) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
          }
        }
        return;
      }
      releaseVgpOwnedPressMatching(btn, 0);
      return;
    }

    if (!isLiveAcceptingInput()) return;

    // Trackpad events (source 5 / 6) only trigger clicks on PAD_BTN_OK (1); never treat non-OK as D-pad/trigger!
    if (isTrackpadSrc && btn !== PAD_BTN_OK) {
      return;
    }

    if (btn === PAD_BTN_OK && isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const claim = claimCrossChannelDown(leaseSrc, PAD_BTN_OK, "dom", isRepeat);
      if (claim === "execute") {
        openPanel("123", !isTrackpadSrc);
      }
      return;
    }

    const symBtn = findSymButtonFromTarget(ev.target);
    if (
      !isImeExpandedSheetOpen() &&
      symBtn &&
      btn === PAD_BTN_OK &&
      (isTrackpadSrc || (!openState && symBtn === triggerEl))
    ) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const act = symBtn.getAttribute("data-kb-sym-action");
      const claim = claimCrossChannelDown(leaseSrc, PAD_BTN_OK, "dom", isRepeat);
      if (claim === "duplicate_channel_down") {
        return;
      }
      if (claim === "repeat_down") {
        if (act === "arrow-left" || act === "arrow-right") {
          executeButtonElement(symBtn, true);
        }
        return;
      }
      if (symBtn === triggerEl) {
        openPanel("123", !isTrackpadSrc);
      } else if (act === "backspace") {
        beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: leaseSrc }, symBtn, true);
      } else {
        if (beginOwnedPress({ kind: "vgp", button: PAD_BTN_OK, source: leaseSrc }, symBtn, false)) {
          executeButtonElement(symBtn, true, activePress?.targetSnapshot);
        }
      }
      return;
    }

    // D-pad Left (strictly gamepad source !== 5/6) from leftmost visible Row_4 key on ABC keyboard focuses ?123 trigger pill!
    if (
      !isTrackpadSrc &&
      !openState &&
      !triggerFocused &&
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
        claimCrossChannelDown(0, PAD_BTN_DIR_LEFT, "dom", isRepeat);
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
    const rawSrc = typeof detail?.source === "number" ? detail.source : undefined;
    const isRepeat = Boolean(detail?.is_repeat);
    if (!Number.isFinite(btn)) return false;

    if (rawSrc === 5 || rawSrc === 6) {
      const padSrc: VgpLeaseSource = rawSrc;
      if (!isDown) {
        if (btn !== PAD_BTN_OK) return false;
        releaseVgpOwnedPressMatching(PAD_BTN_OK, padSrc);
        if (consumeCrossChannelUp(padSrc, PAD_BTN_OK, "dom")) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          return true;
        }
      }
      return false;
    }

    const hasPendingLease = hasActiveOrPendingLease(0, btn, "dom", isDown);
    const canWakeSelect = isDown && isLiveAcceptingInput() && !openState && btn === PAD_BTN_SELECT;
    if (!openState && !triggerFocused && !hasPendingLease && !canWakeSelect) {
      return false;
    }

    if (dispatchGamepadButtonInternal(btn, isDown, isRepeat, rawSrc, "dom")) {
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
  if (win && win !== (doc as unknown)) {
    win.addEventListener?.("mouseup", onDocMouseUp, true);
    win.addEventListener?.("pointerup", onDocPointerCancelOrUp, true);
    win.addEventListener?.("pointercancel", onDocPointerCancelOrUp, true);
    win.addEventListener?.("touchend", onDocTouchEnd as EventListener, true);
    win.addEventListener?.("touchcancel", onDocTouchCancel as EventListener, true);
  }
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
      } else {
        syncFocusAttributes();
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
      activeButtonLeases.clear();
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
      if (win && win !== (doc as unknown)) {
        win.removeEventListener?.("mouseup", onDocMouseUp, true);
        win.removeEventListener?.("pointerup", onDocPointerCancelOrUp, true);
        win.removeEventListener?.("pointercancel", onDocPointerCancelOrUp, true);
        win.removeEventListener?.("touchend", onDocTouchEnd as EventListener, true);
        win.removeEventListener?.("touchcancel", onDocTouchCancel as EventListener, true);
      }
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
