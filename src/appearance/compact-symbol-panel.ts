import type { IbusClearCompositionOptions, IbusClearCompositionReply, IbusDeliveryStatus } from "../backend.ts";
import { t } from "../i18n.ts";
import {
  applyClampedDomCursorStep,
  applyDomDeltaEditDetailed,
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
const CLAIM_RELEASE_DEDUP_MS = 96;

const GAMESCOPE_CTRL_BYTES: Readonly<Record<string, string>> = {
  Enter: "\x01",
  Backspace: "\x02",
  ArrowLeft: "\x03",
  ArrowRight: "\x04",
};

const SVG_NS = "http://www.w3.org/2000/svg";

interface SymSvgSpec {
  readonly viewBox: string;
  readonly mode: "fill" | "stroke";
  readonly path: string;
  readonly fillRule?: "evenodd";
  readonly strokeWidth?: string;
  readonly isModScale?: boolean;
}

const SYM_ICON_SPECS: Readonly<Record<string, SymSvgSpec>> = {
  // 1:1 Valve native 36x36 solid filled bottom-row icons (zero jump across ABC <-> ?123 <-> #+=!)
  "arrow-left": {
    viewBox: "0 0 36 36",
    mode: "fill",
    path: "M21 10L13 18L21 26V10Z",
  },
  "arrow-right": {
    viewBox: "0 0 36 36",
    mode: "fill",
    path: "M15 10L23 18L15 26L15 10Z",
  },
  dismiss: {
    viewBox: "0 0 36 36",
    mode: "fill",
    fillRule: "evenodd",
    path: "M4 6H32V23H4V6ZM8 10H11V13H8V10ZM13 10H16V13H13V10ZM18 10H21V13H18V10ZM23 10H28V13H23V10ZM8 15H12V18H8V15ZM14 15H22V18H14V15ZM24 15H28V18H24V15ZM12 26L18 32L24 26H12Z",
  },
  // 1:1 main-keyboard [data-kb-mod-icon] modifier vector icons (1.08x icon scale & crisp 1.85-1.95 stroke weight)
  backspace: {
    viewBox: "0 0 20 20",
    mode: "stroke",
    strokeWidth: "1.9",
    isModScale: true,
    path: "M7.3 4.8 L2.4 10 L7.3 15.2 H16.2 A1.5 1.5 0 0 0 17.7 13.7 V6.3 A1.5 1.5 0 0 0 16.2 4.8 Z M10.1 7.9 L14.1 12.1 M14.1 7.9 L10.1 12.1",
  },
  enter: {
    viewBox: "0 0 20 20",
    mode: "stroke",
    strokeWidth: "1.95",
    isModScale: true,
    path: "M15.8 5.2 V10.2 A1.8 1.8 0 0 1 14 12 H4.4 M7.8 8.7 L4.2 12 L7.8 15.3",
  },
  paste: {
    viewBox: "0 0 20 20",
    mode: "stroke",
    strokeWidth: "1.85",
    isModScale: true,
    path: "M7.2 4.8 H5.6 A1.4 1.4 0 0 0 4.2 6.2 V15.6 A1.4 1.4 0 0 0 5.6 17 H14.4 A1.4 1.4 0 0 0 15.8 15.6 V6.2 A1.4 1.4 0 0 0 14.4 4.8 H12.8 M7.6 3.4 H12.4 V5.8 H7.6 Z",
  },
};

export interface IbusActionReply extends IbusClearCompositionReply {
  ok: boolean;
  delivery?: IbusDeliveryStatus;
  error?: string;
}

export interface CompactSymbolTimerApi {
  now?: () => number;
  setTimeout?: (cb: () => void, ms: number) => any;
  clearTimeout?: (id: any) => void;
  setInterval?: (cb: () => void, ms: number) => any;
  clearInterval?: (id: any) => void;
}

export interface CompactSymbolCommitContext {
  panel?: HTMLElement;
  doc?: Document;
  vkm?: Record<string, any>;
  kbNode?: Record<string, any>;
  isSessionAlive?: () => boolean;
  resolveEditable?: () => unknown;
  clearComposition?: (
    expectedToken?: string | IbusClearCompositionOptions,
  ) => Promise<IbusActionReply | void> | IbusActionReply | void;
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
  superseded?: boolean;
}

export interface PreeditGuardResult {
  hadPreedit: boolean;
  cleared: boolean;
  status: "clean" | "cleared" | "skipped_superseded" | "failed_not_executed" | "failed_unknown";
}

function isSingleNodeHidden(el: HTMLElement): boolean {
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

function isImeElementOrAncestorHidden(el: HTMLElement, stopAt?: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  let depth = 0;
  while (cur && depth < 12) {
    if (isSingleNodeHidden(cur)) return true;
    if (stopAt && cur === stopAt) break;
    cur = cur.parentElement;
    depth += 1;
  }
  return false;
}

function isUnavailableBannerText(txt: string): boolean {
  return /\bunavailable\b|not[_\s-]*available|\u4e0d\u53ef\u7528/i.test(txt);
}

function extractContextNonEmptyCandidate(candidates: unknown): string | undefined {
  if (!Array.isArray(candidates)) return undefined;
  for (const item of candidates) {
    if (!item) continue;
    const raw = typeof item === "string" ? item : asRecord(item)?.text;
    if (typeof raw === "string") {
      const clean = raw.trim();
      if (clean.length > 0 && !isUnavailableBannerText(clean)) {
        return clean;
      }
    }
  }
  return undefined;
}

function isPanelShowingAuthoritativeEmptyIme(panel: HTMLElement | undefined): boolean {
  if (!panel || typeof panel.querySelector !== "function") return false;
  const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
  if (!imeRow) return false;
  if (String(imeRow.className || "").includes("Unavailable")) return true;
  if (isImeElementOrAncestorHidden(imeRow, panel)) return true;
  const lip = panel.querySelector<HTMLElement>(".kb-osk-ime-preedit-lip");
  const lipHasText =
    Boolean(lip) &&
    !isImeElementOrAncestorHidden(lip!, panel) &&
    (lip!.textContent || "").trim().length > 0 &&
    !isUnavailableBannerText((lip!.textContent || "").trim());
  if (lipHasText) return false;
  if (typeof imeRow.querySelectorAll === "function") {
    const auxNodes = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-kb-ime-aux="1"]'));
    for (const aux of auxNodes) {
      if (!isImeElementOrAncestorHidden(aux, panel)) {
        const t = (aux.textContent || "").trim();
        if (t.length > 0 && !isUnavailableBannerText(t)) return false;
      }
    }
    const cands = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]'));
    if (cands.length > 0) {
      const anyLive = cands.some(
        (c) =>
          c.getAttribute?.("data-kb-ime-empty") !== "1" &&
          !isImeElementOrAncestorHidden(c, panel) &&
          (c.textContent || "").trim().length > 0 &&
          !isUnavailableBannerText((c.textContent || "").trim()),
      );
      if (!anyLive) return true;
    }
  }
  return false;
}

export function extractActiveImeSnapshotToken(
  panel: HTMLElement | undefined,
  kbNode?: Record<string, any>,
): string | undefined {
  if (panel && typeof panel.querySelector === "function") {
    const lip = panel.querySelector<HTMLElement>(".kb-osk-ime-preedit-lip");
    if (lip && !isImeElementOrAncestorHidden(lip, panel)) {
      const lipText = (lip.textContent || "").trim();
      if (lipText.length > 0 && !isUnavailableBannerText(lipText)) {
        return lipText;
      }
    }
    const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
    if (
      imeRow &&
      !String(imeRow.className || "").includes("Unavailable") &&
      !isImeElementOrAncestorHidden(imeRow, panel)
    ) {
      if (typeof imeRow.querySelectorAll === "function") {
        const auxNodes = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-kb-ime-aux="1"]'));
        for (const aux of auxNodes) {
          if (isImeElementOrAncestorHidden(aux, panel)) continue;
          const t = (aux.textContent || "").trim();
          if (t.length > 0 && !isUnavailableBannerText(t)) {
            return t;
          }
        }
        const cands = Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]'));
        for (const c of cands) {
          if (c.getAttribute?.("data-kb-ime-empty") === "1" || isImeElementOrAncestorHidden(c, panel)) continue;
          const t = (c.textContent || "").trim();
          if (t.length > 0 && !isUnavailableBannerText(t)) return t;
        }
      } else if (typeof imeRow.querySelector === "function") {
        const cand = imeRow.querySelector<HTMLElement>('[data-key^="IME_LUT_Select_"]');
        if (
          cand &&
          cand.getAttribute?.("data-kb-ime-empty") !== "1" &&
          !isImeElementOrAncestorHidden(cand, panel)
        ) {
          const t = (cand.textContent || "").trim();
          if (t.length > 0 && !isUnavailableBannerText(t)) return t;
        }
      }
    }
  }

  // If panel has an authoritative empty/hidden/Unavailable .Row_IME, never trust stale leftover fields on kbNode.context!
  if (isPanelShowingAuthoritativeEmptyIme(panel)) {
    return undefined;
  }

  const ctx = asRecord(kbNode?.context);
  if (ctx) {
    for (const key of ["preedit", "preeditText", "composition", "auxText"]) {
      const val = ctx[key];
      if (typeof val === "string") {
        const clean = val.trim();
        if (clean.length > 0 && !isUnavailableBannerText(clean)) {
          return clean;
        }
      }
    }
    const candText = extractContextNonEmptyCandidate(ctx.candidates);
    if (candText) return candText;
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
  if (isPanelShowingAuthoritativeEmptyIme(panel)) {
    return false;
  }
  const ctx = asRecord(kbNode?.context);
  if (ctx) {
    if (ctx.composing === true || ctx.hasPreedit === true) {
      // Guard against stale composing=true when context explicitly carries empty string preedit AND empty candidates
      const explicitEmptyStrings = ["preedit", "preeditText", "composition"].every(
        (k) => ctx[k] === undefined || (typeof ctx[k] === "string" && ctx[k].trim().length === 0),
      );
      const hasExplicitEmptyCands =
        Array.isArray(ctx.candidates) && extractContextNonEmptyCandidate(ctx.candidates) === undefined;
      if (hasExplicitEmptyCands && explicitEmptyStrings) {
        return false;
      }
      return true;
    }
    if (extractContextNonEmptyCandidate(ctx.candidates) !== undefined) {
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
  readonly vkmRef: unknown;
  readonly vkmInput: unknown;
  readonly vkmVkRef: unknown;
  readonly vkmVrOverride: unknown;
  readonly vkmActiveProps: unknown;
  readonly vkmOnTextEntered: unknown;
  readonly vkmOnEnterKeyPress: unknown;
  readonly kbContext: unknown;
  readonly deepActive: unknown;
  readonly hasCustomVkm: boolean;
}

export function captureSymbolTargetDescriptor(ctx: CompactSymbolCommitContext): SymbolTargetDescriptor {
  const rawActiveProps = ctx.vkm?.m_ActiveElementProps;
  const activeProps = asRecord(rawActiveProps);
  const vkmInput = activeProps?.m_elInput;
  const vkmVkRef = ctx.vkm?.m_currentVirtualKeyboardRef;
  const vkmVrOverride = ctx.vkm?.m_fnVROnTextEnteredOverride;
  const vkmOnTextEntered = activeProps?.onTextEntered;
  const vkmOnEnterKeyPress = activeProps?.onEnterKeyPress;
  const hasCustomVkm = Boolean(
    vkmVkRef &&
      (typeof vkmVrOverride === "function" || typeof vkmOnTextEntered === "function"),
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
    vkmRef: ctx.vkm,
    vkmInput,
    vkmVkRef,
    vkmVrOverride,
    vkmActiveProps: rawActiveProps,
    vkmOnTextEntered,
    vkmOnEnterKeyPress,
    kbContext: ctx.kbNode?.context,
    deepActive,
    hasCustomVkm,
  };
}

export function areSymbolTargetDescriptorsCompatible(
  expected: SymbolTargetDescriptor,
  current: SymbolTargetDescriptor,
): boolean {
  if (expected.editable !== current.editable) return false;
  // Compare VKM identity only when an actual singleton VKM properties/state object exists (avoid failing on inline stateless test wrapper `{ HandleVirtualKeyDown }`!)
  if (
    (expected.vkmInput !== undefined ||
      current.vkmInput !== undefined ||
      expected.vkmVkRef !== undefined ||
      current.vkmVkRef !== undefined ||
      expected.vkmActiveProps !== undefined ||
      current.vkmActiveProps !== undefined) &&
    expected.vkmRef !== current.vkmRef
  ) {
    return false;
  }
  if (expected.vkmInput !== current.vkmInput) return false;
  if (expected.hasCustomVkm !== current.hasCustomVkm) return false;
  if (expected.vkmVkRef !== current.vkmVkRef) return false;
  if (expected.vkmVrOverride !== current.vkmVrOverride) return false;
  if (expected.vkmActiveProps !== current.vkmActiveProps) return false;
  if (expected.vkmOnTextEntered !== current.vkmOnTextEntered) return false;
  if (expected.vkmOnEnterKeyPress !== current.vkmOnEnterKeyPress) return false;
  if (expected.kbContext !== current.kbContext) return false;
  if (expected.editable !== undefined && !isWritableEditableTextTarget(current.editable)) {
    return false;
  }
  if (expected.editable === undefined && expected.deepActive !== current.deepActive) {
    return false;
  }
  return true;
}

export async function guardImePreeditBeforeSymbolDetailed(
  ctx: CompactSymbolCommitContext,
  serverSnapshot?: { engineId?: number; compositionSeq?: number } | null,
): Promise<PreeditGuardResult> {
  if (ctx.panel?.getAttribute?.("data-kb-ime-expanded") === "1") {
    collapseOskImeExpanded(ctx.panel);
  }
  const hadPreedit = hasActiveImePreedit(ctx.panel, ctx.kbNode);
  if (!hadPreedit) {
    return { hadPreedit: false, cleared: false, status: "clean" };
  }

  const expectedToken = extractActiveImeSnapshotToken(ctx.panel, ctx.kbNode);
  const clearFn = ctx.clearComposition;

  // Query server-issued (engineId, compositionSeq) BEFORE local context.reset() if not already snapshotted at enqueue time
  let resolvedSnap = serverSnapshot;
  if (!resolvedSnap && typeof clearFn === "function" && clearFn.length >= 1) {
    try {
      const snapReply = await clearFn({ snapshotOnly: true });
      if (
        snapReply &&
        typeof snapReply === "object" &&
        snapReply.snapshotOnly === true &&
        snapReply.ok === true &&
        typeof snapReply.engineId === "number" &&
        typeof snapReply.compositionSeq === "number"
      ) {
        resolvedSnap = {
          engineId: snapReply.engineId,
          compositionSeq: snapReply.compositionSeq,
        };
      }
    } catch {
      /* continue with fail-closed clear below */
    }
  }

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

  if (typeof clearFn === "function") {
    try {
      const arg: string | IbusClearCompositionOptions | undefined =
        resolvedSnap &&
        typeof resolvedSnap.engineId === "number" &&
        typeof resolvedSnap.compositionSeq === "number"
          ? {
              expectedEngineId: resolvedSnap.engineId,
              expectedCompositionSeq: resolvedSnap.compositionSeq,
              ...(expectedToken ? { expectedToken } : {}),
            }
          : expectedToken;
      const reply = await clearFn(arg);
      // Fail-closed: undefined reply or skippedSuperseded MUST NEVER be treated as a verified clear!
      if (!reply || typeof reply !== "object" || reply.ok !== true) {
        const status =
          reply && typeof reply === "object" && reply.delivery === "not_executed"
            ? "failed_not_executed"
            : "failed_unknown";
        return { hadPreedit: true, cleared: false, status };
      }
      if (reply.skippedSuperseded === true) {
        return { hadPreedit: true, cleared: false, status: "skipped_superseded" };
      }
      return { hadPreedit: true, cleared: true, status: "cleared" };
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
  // Never collapse or write behind a newly re-expanded IME candidate sheet!
  if (ctx.panel?.getAttribute?.("data-kb-ime-expanded") === "1" && action !== "dismiss") {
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
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
    }

    const editable = resolveEditable();
    if (editable) {
      const domRes = applyDomDeltaEditDetailed(editable, 0, text);
      if (domRes.status === "handled") {
        return { ok: true, via: "dom", preeditCleared };
      }
      if (
        domRes.status === "partial" ||
        domRes.status === "unknown" ||
        domRes.status === "target_changed"
      ) {
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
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
    if (action === "backspace") {
      const domRes = applyDomDeltaEditDetailed(editable, 1, "");
      if (domRes.status === "handled") {
        return { ok: true, via: "dom", preeditCleared };
      }
      if (
        domRes.status === "partial" ||
        domRes.status === "unknown" ||
        domRes.status === "target_changed"
      ) {
        return { ok: false, via: "none", preeditCleared, ambiguous: true };
      }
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
      if (tag !== "INPUT") {
        const domRes = applyDomDeltaEditDetailed(editable, 0, "\n");
        if (domRes.status === "handled") {
          return { ok: true, via: "dom", preeditCleared };
        }
        if (
          domRes.status === "partial" ||
          domRes.status === "unknown" ||
          domRes.status === "target_changed"
        ) {
          return { ok: false, via: "none", preeditCleared, ambiguous: true };
        }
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
  serverSnapshot?: { engineId?: number; compositionSeq?: number } | null,
): Promise<CompactSymbolCommitResult> {
  const isAlive = () => (ctx.isSessionAlive ? ctx.isSessionAlive() : true);
  if (!isAlive()) {
    return { ok: false, via: "none", preeditCleared: false, canceled: true };
  }

  const guard = await guardImePreeditBeforeSymbolDetailed(ctx, serverSnapshot);
  if (!isAlive()) {
    return {
      ok: false,
      via: "none",
      preeditCleared: guard.cleared,
      canceled: true,
    };
  }

  // Fail-closed: if preedit was active and clearing failed, timed out, or was skipped as superseded,
  // NEVER inject symbols/keys into active IME! (For "dismiss", if skipped_superseded, abort closing a newer target too!)
  if (guard.hadPreedit && !guard.cleared) {
    if (action !== "dismiss" || guard.status === "skipped_superseded") {
      return {
        ok: false,
        via: "none",
        preeditCleared: false,
        clearFailed: true,
        superseded: guard.status === "skipped_superseded",
        ambiguous: guard.status === "failed_unknown",
      };
    }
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
  const spec = SYM_ICON_SPECS[kind];
  if (!spec) return undefined;
  const svg =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS(SVG_NS, "svg")
      : doc.createElement("svg");
  svg.setAttribute("data-kb-key-svg", "1");
  svg.setAttribute("data-kb-sym-icon", kind);
  if (spec.isModScale) {
    svg.setAttribute("data-kb-sym-svg-mod", "1");
  }
  svg.setAttribute("viewBox", spec.viewBox);
  svg.setAttribute("fill", spec.mode === "fill" ? "currentColor" : "none");
  svg.setAttribute("aria-hidden", "true");
  const pathEl =
    typeof doc.createElementNS === "function"
      ? doc.createElementNS(SVG_NS, "path")
      : doc.createElement("path");
  pathEl.setAttribute("d", spec.path);
  if (spec.mode === "fill") {
    pathEl.setAttribute("fill", "currentColor");
    if (spec.fillRule) {
      pathEl.setAttribute("fill-rule", spec.fillRule);
      pathEl.setAttribute("clip-rule", spec.fillRule);
    }
  } else {
    pathEl.setAttribute("stroke", "currentColor");
    pathEl.setAttribute("stroke-width", spec.strokeWidth ?? "1.9");
    pathEl.setAttribute("stroke-linecap", "round");
    pathEl.setAttribute("stroke-linejoin", "round");
  }
  svg.appendChild(pathEl);
  return svg;
}

const SYMBOL_ARIA_LABELS: Readonly<Record<string, string>> = {
  "\u2190": "Left Arrow Symbol",
  "\u2192": "Right Arrow Symbol",
  "\u2191": "Up Arrow Symbol",
  "\u2193": "Down Arrow Symbol",
  "\u2026": "Ellipsis",
  "\u2014": "Em Dash",
  "\u3001": "Ideographic Comma",
  "\u00b7": "Middle Dot",
  "\u2022": "Bullet",
};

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
  const raw = spec.label || spec.id;
  return SYMBOL_ARIA_LABELS[raw] ?? raw;
}

type VgpLeaseSource = 0 | 5 | 6;

type SymPressOwner =
  | { kind: "mouse"; pointerId: number | null }
  | { kind: "touch"; touchId: number; pointerId: number | null }
  | { kind: "vgp"; button: number; source: VgpLeaseSource; controllerIndex: number };

interface ActiveSymPress {
  owner: SymPressOwner;
  pressId: number;
  targetSnapshot: SymbolTargetDescriptor;
  buttonEl: HTMLElement | null;
  isBackspaceRepeater: boolean;
}

interface ButtonLeaseState {
  source: VgpLeaseSource;
  controllerIndex: number;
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
  timers?: CompactSymbolTimerApi;
}

export interface CompactSymbolPanelInstance {
  isOpen(): boolean;
  isTriggerFocused(): boolean;
  getPage(): CompactSymbolPageId;
  open(page?: CompactSymbolPageId, withDpadFocus?: boolean): void;
  setPage(page: CompactSymbolPageId): void;
  close(): void;
  syncHostState(keyboardVisible: boolean, isStandardLayout: boolean): void;
  handleGamepadButton(
    button: number,
    isDown: boolean,
    isRepeat?: boolean,
    source?: number,
    controllerIndex?: number,
  ): boolean;
  handleDocVgpEvent(ev: Event): boolean;
  flushQueueForTests(): Promise<void>;
  dispose(): void;
}

function isExplicitBackspaceSymKey(btnEl: HTMLElement | null | undefined): boolean {
  if (!btnEl || typeof btnEl.getAttribute !== "function") return false;
  return (
    btnEl.getAttribute("data-kb-sym-action") === "backspace" &&
    btnEl.getAttribute("data-kb-sym-key") === "Backspace" &&
    Boolean(btnEl.getAttribute("data-key"))
  );
}

export function mountCompactSymbolPanel(
  options: MountCompactSymbolPanelOptions,
): CompactSymbolPanelInstance {
  const { doc, kbRoot, panel, getCommitContext, isHostLiveVisible, onLayoutChanged, timers } = options;
  const win = doc.defaultView;

  const clockNow = () => (timers?.now ? timers.now() : nowMs());
  const scheduleTimeout = (cb: () => void, ms: number) =>
    timers?.setTimeout ? timers.setTimeout(cb, ms) : setTimeout(cb, ms);
  const cancelScheduledTimeout = (id: any) =>
    timers?.clearTimeout ? timers.clearTimeout(id) : clearTimeout(id);
  const scheduleInterval = (cb: () => void, ms: number) =>
    timers?.setInterval ? timers.setInterval(cb, ms) : setInterval(cb, ms);
  const cancelScheduledInterval = (id: any) =>
    timers?.clearInterval ? timers.clearInterval(id) : clearInterval(id);

  let disposed = false;
  let hostAcceptingInput = true;
  let hostKeyboardSessionGen = 0;
  let openState = false;
  let currentPage: CompactSymbolPageId = "123";
  let triggerFocused = false;
  let dpadFocusActive = false;
  let focusRow = 1;
  let focusCol = 0;
  let preferredColRatio = 0;
  let imeCandCursorIdx = 0;

  let sessionGen = 0;
  let imeSheetGen = 0;
  let wasImeExpandedLastCheck = false;
  let queuePoisonedGen = -1;
  let nextPressId = 1;
  let actionQueue: Promise<void> = Promise.resolve();
  let asyncQueueDepth = 0;
  let repeatInFlight = false;

  let activePress: ActiveSymPress | null = null;
  let activeTouchStartPt: { x: number; y: number } | null = null;
  let lastTouchPointerDown: { id: number; x: number; y: number; at: number } | null = null;
  let lastMousePointerDownId: number | null = null;
  let pressedBtnEl: HTMLElement | null = null;
  let lastTouchAt = -10000;
  let bsDelayTimer: any;
  let bsRepeatTimer: any;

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

  const isDomPanelAndDocVisible = (): boolean => {
    if (doc.visibilityState === "hidden") return false;
    if (panel.isConnected === false || kbRoot.isConnected === false) return false;
    if (panel.style?.display === "none" || panel.style?.visibility === "hidden") return false;
    if (kbRoot.style?.display === "none" || kbRoot.style?.visibility === "hidden") return false;
    try {
      if (win && typeof win.getComputedStyle === "function") {
        const pcs = win.getComputedStyle(panel);
        if (
          pcs.display === "none" ||
          pcs.visibility === "hidden" ||
          parseFloat(pcs.opacity || "1") <= 0.05
        ) {
          return false;
        }
        const rcs = win.getComputedStyle(kbRoot);
        if (
          rcs.display === "none" ||
          rcs.visibility === "hidden" ||
          parseFloat(rcs.opacity || "1") <= 0.05
        ) {
          return false;
        }
      }
    } catch {
      /* ignore synthetic DOM without full CSSOM */
    }
    if (typeof panel.getBoundingClientRect === "function") {
      const pr = panel.getBoundingClientRect();
      if (pr.width <= 0 || pr.height <= 0) return false;
    }
    return true;
  };

  const isLiveAcceptingInput = (): boolean => {
    if (disposed || !hostAcceptingInput) return false;
    const stdAttr = panel.getAttribute("data-kb-std-layout");
    if (stdAttr !== null && stdAttr !== "1") return false;
    if (!isDomPanelAndDocVisible()) return false;
    if (isHostLiveVisible && !isHostLiveVisible()) return false;
    return true;
  };

  const clearBackspaceTimers = () => {
    if (bsDelayTimer !== undefined) {
      cancelScheduledTimeout(bsDelayTimer);
      bsDelayTimer = undefined;
    }
    if (bsRepeatTimer !== undefined) {
      cancelScheduledInterval(bsRepeatTimer);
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

  const syncImeExpandedGeneration = (): boolean => {
    const expandedNow = openState && panel.getAttribute("data-kb-ime-expanded") === "1";
    if (expandedNow && !wasImeExpandedLastCheck) {
      imeSheetGen += 1;
      releaseActivePress();
    }
    wasImeExpandedLastCheck = expandedNow;
    return expandedNow;
  };

  const isImeExpandedSheetOpen = (): boolean => syncImeExpandedGeneration();

  const getVisibleImeCandidateNodes = (): HTMLElement[] => {
    const imeRow =
      typeof panel.querySelector === "function"
        ? panel.querySelector<HTMLElement>(".Row_IME")
        : null;
    if (!imeRow || typeof imeRow.querySelectorAll !== "function") return [];
    return Array.from(imeRow.querySelectorAll<HTMLElement>('[data-key^="IME_LUT_Select_"]')).filter(
      (c) =>
        c.getAttribute("data-kb-ime-empty") !== "1" &&
        !isImeElementOrAncestorHidden(c, panel) &&
        (c.textContent || "").trim().length > 0,
    );
  };

  const moveImeCandidateFocusByVisualLayout = (dirBtn: number, cands: HTMLElement[]) => {
    if (cands.length === 0) return;
    if (imeCandCursorIdx < 0 || imeCandCursorIdx >= cands.length) {
      imeCandCursorIdx = 0;
    }
    if (dirBtn === PAD_BTN_DIR_LEFT) {
      imeCandCursorIdx = (imeCandCursorIdx - 1 + cands.length) % cands.length;
      return;
    }
    if (dirBtn === PAD_BTN_DIR_RIGHT) {
      imeCandCursorIdx = (imeCandCursorIdx + 1) % cands.length;
      return;
    }
    // Group candidates into visual rows by bounding-box Y coordinate if distinct layout rects exist; fallback to 5-col grid
    const rects = cands.map((c) =>
      typeof c.getBoundingClientRect === "function"
        ? c.getBoundingClientRect()
        : { left: 0, top: 0, width: 0, height: 0 },
    );
    const hasDistinctY = rects.some((r, idx) => idx > 0 && Math.abs(r.top - rects[0].top) > 6);
    if (hasDistinctY) {
      const curRect = rects[imeCandCursorIdx];
      const curCenterX = curRect.left + curRect.width * 0.5;
      const goingUp = dirBtn === PAD_BTN_DIR_UP;
      const candidatesInDir: Array<{ idx: number; dy: number; dx: number }> = [];
      for (let i = 0; i < rects.length; i++) {
        const dy = rects[i].top - curRect.top;
        if (goingUp ? dy < -6 : dy > 6) {
          const cx = rects[i].left + rects[i].width * 0.5;
          candidatesInDir.push({ idx: i, dy: Math.abs(dy), dx: Math.abs(cx - curCenterX) });
        }
      }
      if (candidatesInDir.length > 0) {
        const minDy = Math.min(...candidatesInDir.map((item) => item.dy));
        const nearestRow = candidatesInDir.filter((item) => Math.abs(item.dy - minDy) <= 10);
        nearestRow.sort((a, b) => a.dx - b.dx);
        imeCandCursorIdx = nearestRow[0].idx;
      }
      return;
    }
    const cols = 5;
    if (dirBtn === PAD_BTN_DIR_UP) {
      imeCandCursorIdx = Math.max(0, imeCandCursorIdx - cols);
    } else if (dirBtn === PAD_BTN_DIR_DOWN) {
      imeCandCursorIdx = Math.min(cands.length - 1, imeCandCursorIdx + cols);
    }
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
          // Symbol panel Row 0 keys ('1'..'0' & paired brackets) have NO top-right Shift sub-labels,
          // so NEVER stamp `data-kb-num-main="1"` (which shrinks font & shifts 2px downward)!
          if (spec.meta) {
            span.setAttribute("data-kb-mod-label", "1");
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
    expectedSessionGen?: number;
    expectedHostSessionGen?: number;
    boundTarget?: SymbolTargetDescriptor;
    boundPressId?: number;
    onDone?: () => void;
  }

  const enqueueCommitAction = (
    action: CompactSymbolActionKind,
    val: string | undefined,
    opts: EnqueueOptions = {},
  ): void => {
    const {
      allowWhenClosed = false,
      expectedSessionGen = sessionGen,
      expectedHostSessionGen = hostKeyboardSessionGen,
      boundTarget,
      boundPressId,
      onDone,
    } = opts;
    syncImeExpandedGeneration();
    const expectedImeGen = imeSheetGen;
    const initialCtx = getCommitContext();
    const expectedTarget = boundTarget ?? captureSymbolTargetDescriptor(initialCtx);

    const isSessionAlive = (): boolean => {
      if (disposed) return false;
      if (sessionGen !== expectedSessionGen) return false;
      if (hostKeyboardSessionGen !== expectedHostSessionGen) return false;
      if (queuePoisonedGen === expectedSessionGen && action !== "dismiss") return false;
      // Even "dismiss" requires the host keyboard itself to still be live-visible and owned by the SAME target!
      if (!isLiveAcceptingInput()) return false;
      if (!allowWhenClosed) {
        if (!openState) return false;
        syncImeExpandedGeneration();
        if (imeSheetGen !== expectedImeGen || panel.getAttribute("data-kb-ime-expanded") === "1") {
          return false;
        }
      }
      if (boundPressId !== undefined) {
        if (!activePress || activePress.pressId !== boundPressId || !activePress.isBackspaceRepeater) {
          return false;
        }
      }
      const curTarget = captureSymbolTargetDescriptor(getCommitContext());
      if (!areSymbolTargetDescriptorsCompatible(expectedTarget, curTarget)) {
        return false;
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
        const res = await commitCompactSymbolAction(action, val, {
          ...liveCtx,
          isSessionAlive,
        });
        // Poison current session batch if preedit clear failed, was skipped as superseded, or left ambiguous IME state,
        // so queued subsequent actions in the same batch NEVER blindly type on top of corrupted/unverified IME state!
        if (res.clearFailed || res.superseded) {
          queuePoisonedGen = expectedSessionGen;
        }
      })
      .catch(() => {
        queuePoisonedGen = expectedSessionGen;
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
    queuePoisonedGen = -1;
    triggerFocused = false;
    imeCandCursorIdx = 0;
    collapseOskImeExpanded(panel);
    wasImeExpandedLastCheck = false;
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
    // Bump sessionGen on page switch so queued Backspace repeat tasks from the previous page are canceled immediately!
    sessionGen += 1;
    queuePoisonedGen = -1;
    currentPage = page;
    renderPageDom(page);
    if (openState) {
      panel.setAttribute(COMPACT_SYM_PAGE_ATTR, currentPage);
    }
    syncFocusAttributes();
  };

  const resetInteractiveState = (preserveClaimedLeases = false, bumpHostSession = false) => {
    releaseActivePress();
    const wasOpen =
      openState ||
      kbRoot.hasAttribute(COMPACT_SYM_OPEN_ATTR) ||
      panel.hasAttribute(COMPACT_SYM_OPEN_ATTR);

    openState = false;
    dpadFocusActive = false;
    triggerFocused = false;
    imeCandCursorIdx = 0;
    wasImeExpandedLastCheck = false;
    if (!preserveClaimedLeases) {
      activeButtonLeases.clear();
    }

    toggleAttr(kbRoot, COMPACT_SYM_OPEN_ATTR, false);
    toggleAttr(panel, COMPACT_SYM_OPEN_ATTR, false);
    panel.removeAttribute(COMPACT_SYM_PAGE_ATTR);
    syncFocusAttributes();

    // Always advance sessionGen on reset so any in-flight/queued actions (including allowWhenClosed dismiss) are fenced if host resets!
    sessionGen += 1;
    queuePoisonedGen = -1;
    if (bumpHostSession) {
      hostKeyboardSessionGen += 1;
    }
    if (wasOpen) {
      clearTransientKeyboardModifiers(getCommitContext().kbNode);
      notifyCompactSymbolPanelState(kbRoot, panel, false);
      notifyGeometry();
    }
  };

  const closePanel = (preserveClaimedLeases = false) => {
    resetInteractiveState(preserveClaimedLeases, false);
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
    if (btn !== null && (btn.isConnected === false || !isExplicitBackspaceSymKey(btn))) {
      return false;
    }
    if (btn === null && !(activePress.owner.kind === "vgp" && activePress.owner.button === PAD_BTN_SECONDARY)) {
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
    bsDelayTimer = scheduleTimeout(() => {
      bsDelayTimer = undefined;
      if (!isBackspaceRepeatStillValid(pressId)) {
        if (activePress?.pressId === pressId) {
          activePress.isBackspaceRepeater = false;
        }
        clearBackspaceTimers();
        return;
      }
      const fireOneRepeatTick = () => {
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
      };
      // Fire 1st repeat immediately at 420ms, then every 75ms (420, 495, 570, 645...)!
      fireOneRepeatTick();
      if (isBackspaceRepeatStillValid(pressId)) {
        bsRepeatTimer = scheduleInterval(fireOneRepeatTick, BACKSPACE_REPEAT_INTERVAL_MS);
      }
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
      const targetAtPress = boundTarget ?? captureSymbolTargetDescriptor(getCommitContext());
      const hostGenAtPress = hostKeyboardSessionGen;
      closePanel(preserveClaimedLeasesOnClose);
      const postCloseSessionGen = sessionGen;
      enqueueCommitAction("dismiss", undefined, {
        allowWhenClosed: true,
        expectedSessionGen: postCloseSessionGen,
        expectedHostSessionGen: hostGenAtPress,
        boundTarget: targetAtPress,
      });
      return;
    }
    enqueueCommitAction(action, val, { allowWhenClosed: false, boundTarget });
  };

  const isSamePressOwner = (a: SymPressOwner, b: SymPressOwner): boolean => {
    if (a.kind !== b.kind) return false;
    if (a.kind === "mouse") return true;
    if (a.kind === "touch" && b.kind === "touch") return a.touchId === b.touchId;
    if (a.kind === "vgp" && b.kind === "vgp") {
      return (
        a.source === b.source &&
        a.controllerIndex === b.controllerIndex &&
        a.button === b.button
      );
    }
    return false;
  };

  const canOwnerActNow = (candidateOwner: SymPressOwner): boolean => {
    if (!activePress) return true;
    return isSamePressOwner(activePress.owner, candidateOwner);
  };

  // Explicit button-backed press (Touch / Mouse / Trackpad / D-pad A): NEVER treats null btnEl as Backspace!
  const beginOwnedButtonPress = (
    owner: SymPressOwner,
    btnEl: HTMLElement,
    armBackspaceIfBackspaceKey: boolean,
  ): boolean => {
    if (!btnEl || !canOwnerActNow(owner)) {
      return false;
    }
    clearBackspaceTimers();
    const pressId = (nextPressId += 1);
    const targetSnapshot = captureSymbolTargetDescriptor(getCommitContext());
    const isBs = Boolean(armBackspaceIfBackspaceKey && isExplicitBackspaceSymKey(btnEl));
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

  // Explicit physical Gamepad X (PAD_BTN_SECONDARY) Backspace shortcut: dedicated path, never reachable from Touch/Mouse!
  const beginExplicitGamepadBackspaceShortcut = (controllerIndex: number): boolean => {
    const owner: SymPressOwner = {
      kind: "vgp",
      button: PAD_BTN_SECONDARY,
      source: 0,
      controllerIndex,
    };
    if (!canOwnerActNow(owner)) {
      return false;
    }
    clearBackspaceTimers();
    const pressId = (nextPressId += 1);
    const targetSnapshot = captureSymbolTargetDescriptor(getCommitContext());
    const visualBsBtn =
      symPanelEl.querySelector<HTMLElement>('[data-kb-sym-key="Backspace"][data-kb-sym-action="backspace"]') ??
      null;
    activePress = {
      owner,
      pressId,
      targetSnapshot,
      buttonEl: visualBsBtn,
      isBackspaceRepeater: true,
    };
    setPressedElement(visualBsBtn);
    enqueueCommitAction("backspace", undefined, {
      allowWhenClosed: false,
      boundTarget: targetSnapshot,
    });
    armBackspaceRepeat(pressId, targetSnapshot);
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

  const hitSymButtonAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
    if (isImeExpandedSheetOpen()) return null;
    if (typeof doc.elementFromPoint === "function") {
      const el = doc.elementFromPoint(clientX, clientY);
      return findSymButtonFromTarget(el);
    }
    const containerLaidOut = isContainerLaidOut();
    const container = openState ? symPanelEl : triggerEl;
    if (containerLaidOut && typeof container.getBoundingClientRect === "function") {
      const cr = container.getBoundingClientRect();
      if (!isPointInsideRect(clientX, clientY, cr)) {
        return null;
      }
    }
    if (!openState) {
      return isButtonIndividuallyLaidOut(triggerEl) &&
        isPointInsideRect(clientX, clientY, triggerEl.getBoundingClientRect())
        ? triggerEl
        : null;
    }
    for (const row of rowButtons) {
      for (const btn of row) {
        if (isButtonIndividuallyLaidOut(btn) && isPointInsideRect(clientX, clientY, btn.getBoundingClientRect())) {
          return btn;
        }
      }
    }
    return null;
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

  // --- 0. PointerDown tracking (correlating pointerId <-> active touch / mouse owner so 2nd-finger pointercancel never kills 1st finger!) ---
  const onPanelPointerDownCapture = (ev: Event) => {
    if (disposed) return;
    const rec = asRecord(ev);
    const pType = String(rec?.pointerType || "");
    const pid = typeof rec?.pointerId === "number" ? rec.pointerId : null;
    if (pid === null) return;
    if (pType === "touch" && !activePress) {
      lastTouchPointerDown = {
        id: pid,
        x: Number(rec?.clientX || 0),
        y: Number(rec?.clientY || 0),
        at: clockNow(),
      };
    } else if (pType === "mouse" && !activePress) {
      lastMousePointerDownId = pid;
    }
  };

  // --- 1. Touch Events (single-finger & cross-source exclusive, blank-gap safe, exact end-point validation) ---
  const onTouchStart = (ev: TouchEvent) => {
    if (!isLiveAcceptingInput() || isImeExpandedSheetOpen()) return;
    const firstChanged = ev.changedTouches?.[0];
    const target = firstChanged?.target ?? ev.target;

    if (activePress) {
      if (openState && target && symPanelEl.contains(target as Node)) {
        lastTouchAt = clockNow();
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
      return;
    }

    if (isNativeSwitch123Target(target)) {
      lastTouchAt = clockNow();
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openPanel("123", false);
      return;
    }

    const symBtn = findSymButtonFromTarget(target);
    const insideOpenPanel = Boolean(openState && target && symPanelEl.contains(target as Node));
    if (!symBtn && !insideOpenPanel) {
      return;
    }

    lastTouchAt = clockNow();
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (!firstChanged || (ev.touches && ev.touches.length > 1)) return;

    const hit = symBtn ?? hitSymButtonAtPoint(firstChanged.clientX, firstChanged.clientY);
    // CRITICAL [P0-4]: Tapping or holding blank padding/row-gaps inside the symbol panel MUST do NOTHING (0 Backspace, 0 clear, 0 timers)!
    if (!hit) {
      return;
    }

    let matchedPointerId: number | null = null;
    if (
      lastTouchPointerDown &&
      clockNow() - lastTouchPointerDown.at <= 80 &&
      Math.hypot(firstChanged.clientX - lastTouchPointerDown.x, firstChanged.clientY - lastTouchPointerDown.y) <= 24
    ) {
      matchedPointerId = lastTouchPointerDown.id;
    }
    lastTouchPointerDown = null;

    activeTouchStartPt = { x: firstChanged.clientX, y: firstChanged.clientY };
    beginOwnedButtonPress(
      { kind: "touch", touchId: firstChanged.identifier, pointerId: matchedPointerId },
      hit,
      true,
    );
  };

  const onDocTouchMove = (ev: TouchEvent) => {
    if (disposed || activePress?.owner.kind !== "touch") return;
    const ownedId = activePress.owner.touchId;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === ownedId);
    if (!touch) return;
    lastTouchAt = clockNow();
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

  let lastHandledReleaseEvent: Event | null = null;

  const onDocTouchEnd = (ev: TouchEvent) => {
    if (ev === lastHandledReleaseEvent) return;
    if (disposed || activePress?.owner.kind !== "touch") return;
    const ownedId = activePress.owner.touchId;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === ownedId);
    if (!touch) return;
    lastHandledReleaseEvent = ev;
    lastTouchAt = clockNow();
    ev.preventDefault();
    ev.stopImmediatePropagation();

    const wasBsRepeater = activePress.isBackspaceRepeater;
    const boundTarget = activePress.targetSnapshot;
    const finalBtn = resolveTouchReleaseButton(touch.clientX, touch.clientY, activePress.buttonEl);
    releaseActivePress();

    if (finalBtn && !(wasBsRepeater && isExplicitBackspaceSymKey(finalBtn))) {
      executeButtonElement(finalBtn, false, boundTarget);
    }
  };

  const onDocTouchCancel = (ev: TouchEvent) => {
    if (ev === lastHandledReleaseEvent) return;
    if (activePress?.owner.kind !== "touch") return;
    const ownedId = activePress.owner.touchId;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === ownedId);
    if (!touch && (ev.changedTouches?.length ?? 0) > 0) return;
    lastHandledReleaseEvent = ev;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    releaseActivePress();
  };

  // --- 2. Mouse & Pointer Events (blank-gap safe, pointerId-verified cancel, cross-boundary doc+win release) ---
  const onMouseDown = (ev: MouseEvent) => {
    if (!isLiveAcceptingInput() || isImeExpandedSheetOpen() || ev.button !== 0) return;
    if (isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (!activePress && clockNow() - lastTouchAt >= 650) openPanel("123", false);
      return;
    }
    const symBtn = findSymButtonFromTarget(ev.target);
    const insideOpenPanel = Boolean(openState && ev.target && symPanelEl.contains(ev.target as Node));
    if (!symBtn && !insideOpenPanel) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (activePress || clockNow() - lastTouchAt < 650) return;

    const hit =
      symBtn ??
      (Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)
        ? hitSymButtonAtPoint(ev.clientX, ev.clientY)
        : null);
    // CRITICAL [P0-4]: Mouse clicking/holding blank padding or row-gaps inside symbol panel MUST do NOTHING!
    if (!hit) {
      lastMousePointerDownId = null;
      return;
    }

    const pid = lastMousePointerDownId;
    lastMousePointerDownId = null;
    beginOwnedButtonPress({ kind: "mouse", pointerId: pid }, hit, true);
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
    if (ev === lastHandledReleaseEvent) return;
    if (disposed) return;
    if (activePress?.owner.kind !== "mouse") {
      const symBtn = findSymButtonFromTarget(ev.target);
      if (symBtn || (openState && ev.target && symPanelEl.contains(ev.target as Node))) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
      return;
    }
    lastHandledReleaseEvent = ev;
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
    if (finalBtn && !(wasBsRepeater && isExplicitBackspaceSymKey(finalBtn))) {
      executeButtonElement(finalBtn, false, boundTarget);
    }
  };

  const onDocPointerCancelOrUp = (ev: Event) => {
    if (ev === lastHandledReleaseEvent || !activePress) return;
    const rec = asRecord(ev);
    const pType = String(rec?.pointerType || "");
    const pid = typeof rec?.pointerId === "number" ? rec.pointerId : null;

    if (ev.type === "pointercancel") {
      if (pType === "mouse" && activePress.owner.kind === "mouse") {
        if (activePress.owner.pointerId !== null && pid !== null && activePress.owner.pointerId !== pid) {
          return;
        }
        lastHandledReleaseEvent = ev;
        releaseActivePress();
      } else if (pType === "touch" && activePress.owner.kind === "touch") {
        // Only cancel if pointerId matches the owning touch's recorded pointerId (or if owning pointerId was unavailable AND pid is null)!
        if (activePress.owner.pointerId !== null) {
          if (pid !== activePress.owner.pointerId) return;
        } else if (pid !== null) {
          // Owning touch began via pure TouchEvent without pointerdown, while a 2nd finger emitted pointercancel(pointerId=pid):
          // check if pointercancel coordinates match activeTouchStartPt; if clearly different or unknown, do NOT kill 1st finger!
          if (
            activeTouchStartPt &&
            typeof rec?.clientX === "number" &&
            typeof rec?.clientY === "number" &&
            Math.hypot(rec.clientX - activeTouchStartPt.x, rec.clientY - activeTouchStartPt.y) > 24
          ) {
            return;
          }
          if (rec?.isPrimary === false) {
            return;
          }
        }
        lastHandledReleaseEvent = ev;
        releaseActivePress();
      } else if (!pType && pid === null && activePress.owner.kind !== "vgp") {
        lastHandledReleaseEvent = ev;
        releaseActivePress();
      }
    } else if (ev.type === "pointerup" && pType === "mouse" && activePress.owner.kind === "mouse") {
      if (activePress.owner.pointerId !== null && pid !== null && activePress.owner.pointerId !== pid) {
        return;
      }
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
      hostAcceptingInput = false;
      resetInteractiveState(false, true);
      return;
    }
    releaseActivePress();
    // Bump sessionGen on window blur so queued Backspace repeat ticks freeze immediately!
    sessionGen += 1;
  };

  // --- 3. Cross-Channel & Per-Controller Button Lease Table ---
  const normalizeControllerIdx = (ctrlIdx: unknown): number =>
    typeof ctrlIdx === "number" && Number.isFinite(ctrlIdx) && ctrlIdx >= 0 ? Math.trunc(ctrlIdx) : 0;

  const extractVgpControllerIndex = (detail: Record<string, unknown> | undefined): number =>
    normalizeControllerIdx(
      detail?.controllerIndex ?? detail?.controller_index ?? detail?.gamepadIndex ?? detail?.nControllerIndex ?? 0,
    );

  const makeLeaseKey = (src: VgpLeaseSource, ctrlIdx: number, btn: number): string =>
    `${src}:${ctrlIdx}:${btn}`;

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
    ctrlIdx: number,
    btn: number,
    channel: "raw" | "dom",
    isRepeat: boolean,
  ): "execute" | "duplicate_channel_down" | "repeat_down" => {
    const tNow = clockNow();
    pruneStaleButtonLeases(tNow);
    const key = makeLeaseKey(src, ctrlIdx, btn);
    const existing = activeButtonLeases.get(key);
    if (existing) {
      if (existing.upAt === null) {
        if (isRepeat) {
          if (channel === "raw") existing.rawDownSeen = true;
          else existing.domDownSeen = true;
          return "repeat_down";
        }
        // Only source=0 (gamepad) exists on BOTH raw + dom channels!
        // Trackpad sources (5 / 6) only emit DOM events, so never deduplicate across raw/dom for src=5/6;
        // and for src=0, cross-channel duplicate down for the SAME physical press arrives within <= 60ms!
        const alreadySeenSameChannel =
          channel === "raw" ? existing.rawDownSeen : existing.domDownSeen;
        if (src === 0 && !alreadySeenSameChannel && tNow - existing.downAt <= 60) {
          if (channel === "raw") existing.rawDownSeen = true;
          else existing.domDownSeen = true;
          return "duplicate_channel_down";
        }
      } else {
        // Channel A already saw both down & up, and now sibling Channel B's late down arrives within a tight cross-channel race window (60ms)
        // BEFORE Channel B has seen an up! Once Channel B saw up (or >60ms elapsed), a new down is a fresh press!
        const seenDownHere = channel === "raw" ? existing.rawDownSeen : existing.domDownSeen;
        const seenUpHere = channel === "raw" ? existing.rawUpSeen : existing.domUpSeen;
        if (!seenDownHere && !seenUpHere && tNow - existing.downAt <= 60) {
          if (channel === "raw") existing.rawDownSeen = true;
          else existing.domDownSeen = true;
          return "duplicate_channel_down";
        }
      }
    }
    activeButtonLeases.set(key, {
      source: src,
      controllerIndex: ctrlIdx,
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
    ctrlIdx: number,
    btn: number,
    channel: "raw" | "dom",
    isDown: boolean,
  ): boolean => {
    const tNow = clockNow();
    pruneStaleButtonLeases(tNow);
    const lease = activeButtonLeases.get(makeLeaseKey(src, ctrlIdx, btn));
    if (!lease) return false;
    if (isDown) {
      // If still physically held (upAt === null), ALL repeat downs and sibling-channel downs belong to this lease!
      if (lease.upAt === null) return true;
      // If Channel A already completed down+up, catch sibling Channel B's delayed down ONLY within 60ms and before Channel B saw up!
      const seenDownHere = channel === "raw" ? lease.rawDownSeen : lease.domDownSeen;
      const seenUpHere = channel === "raw" ? lease.rawUpSeen : lease.domUpSeen;
      return !seenDownHere && !seenUpHere && tNow - lease.downAt <= 60;
    }
    if (lease.upAt === null) return true;
    const upSeenHere = channel === "raw" ? lease.rawUpSeen : lease.domUpSeen;
    return !upSeenHere && tNow - lease.upAt <= CLAIM_RELEASE_DEDUP_MS;
  };

  const consumeCrossChannelUp = (
    src: VgpLeaseSource,
    ctrlIdx: number,
    btn: number,
    channel: "raw" | "dom",
  ): boolean => {
    const tNow = clockNow();
    pruneStaleButtonLeases(tNow);
    const key = makeLeaseKey(src, ctrlIdx, btn);
    const lease = activeButtonLeases.get(key);
    if (!lease) return false;
    if (lease.upAt === null) {
      lease.upAt = tNow;
      if (channel === "raw") lease.rawUpSeen = true;
      else lease.domUpSeen = true;
      // Delete immediately for single-channel trackpad sources (5 / 6), or for source=0 when every channel that saw down has now seen up
      // (after at least one up, if only one channel ever fired down+up, keep it only for late-up consumption, never to block a fresh down on a specific panel button!).
      if (
        src === 5 ||
        src === 6 ||
        (lease.rawDownSeen && lease.domDownSeen && lease.rawUpSeen && lease.domUpSeen)
      ) {
        activeButtonLeases.delete(key);
      }
      return true;
    }
    const alreadyUpHere = channel === "raw" ? lease.rawUpSeen : lease.domUpSeen;
    if (!alreadyUpHere && tNow - lease.upAt <= CLAIM_RELEASE_DEDUP_MS) {
      if (channel === "raw") lease.rawUpSeen = true;
      else lease.domUpSeen = true;
      // Delete immediately for single-channel trackpad sources (5 / 6), or for source=0 when every channel that saw down has now seen up
      // (after at least one up, if only one channel ever fired down+up, keep it only for late-up consumption, never to block a fresh down on a specific panel button!).
      if (
        src === 5 ||
        src === 6 ||
        (lease.rawDownSeen && lease.domDownSeen && lease.rawUpSeen && lease.domUpSeen)
      ) {
        activeButtonLeases.delete(key);
      }
      return true;
    }
    return false;
  };

  const releaseVgpOwnedPressMatching = (btn: number, src: VgpLeaseSource, ctrlIdx: number) => {
    if (activePress?.owner.kind !== "vgp") return;
    const owned = activePress.owner;
    if (owned.source === src && owned.controllerIndex === ctrlIdx && owned.button === btn) {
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
        wasImeExpandedLastCheck = false;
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
      moveImeCandidateFocusByVisualLayout(button, cands);
      syncImeCandidateFocusHighlight();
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
        wasImeExpandedLastCheck = false;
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
          wasImeExpandedLastCheck = false;
        }
        syncFocusAttributes();
      }
      return true;
    }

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
    controllerIndex: number,
    channel: "raw" | "dom",
  ): boolean => {
    if (disposed) return false;
    if (source === 5 || source === 6) return false;
    const leaseSrc: VgpLeaseSource = 0;
    const ctrlIdx = normalizeControllerIdx(controllerIndex);

    if (!isDown) {
      releaseVgpOwnedPressMatching(button, leaseSrc, ctrlIdx);
      return consumeCrossChannelUp(leaseSrc, ctrlIdx, button, channel);
    }

    // Consume ANY repeat down or delayed sibling-channel down belonging to an already-claimed lease
    // (including held B repeats after B closed the panel, or late DOM B down after raw B down+up finished)!
    if (hasActiveOrPendingLease(leaseSrc, ctrlIdx, button, channel, true)) {
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim === "duplicate_channel_down") {
        return true;
      }
      // If panel already closed (e.g. held B repeating after closing ?123), swallow the repeat down cleanly!
      if (!openState && !triggerFocused) {
        return true;
      }
    }

    if (!isLiveAcceptingInput()) return false;

    if (!openState) {
      if (button === PAD_BTN_SELECT) {
        const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
        if (claim === "execute") {
          openPanel("123", true);
        }
        return true;
      }

      if (!triggerFocused) return false;
      if (button === PAD_BTN_OK) {
        const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
        if (claim === "execute") {
          openPanel("123", true);
        }
        return true;
      }
      if (button === PAD_BTN_DIR_RIGHT || button === PAD_BTN_DIR_UP || button === PAD_BTN_CANCEL) {
        triggerFocused = false;
        syncFocusAttributes();
        if (button === PAD_BTN_CANCEL) {
          claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
          return true;
        }
        return false;
      }
      if (button === PAD_BTN_DIR_LEFT || button === PAD_BTN_DIR_DOWN) {
        claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
        return true;
      }
      return false;
    }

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
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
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
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim !== "duplicate_channel_down") {
        moveDpadCursor(button);
      }
      return true;
    }

    if (button === PAD_BTN_CANCEL || button === PAD_BTN_SELECT) {
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim === "execute") {
        closePanel(true);
      }
      return true;
    }

    if (button === PAD_BTN_BUMPER_LEFT || button === PAD_BTN_BUMPER_RIGHT) {
      const owner: SymPressOwner = { kind: "vgp", button, source: 0, controllerIndex: ctrlIdx };
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim === "execute" && canOwnerActNow(owner)) {
        switchPage(currentPage === "123" ? "sym2" : "123");
      }
      return true;
    }

    if (button === PAD_BTN_SECONDARY) {
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim === "execute") {
        beginExplicitGamepadBackspaceShortcut(ctrlIdx);
      }
      return true;
    }

    if (button === PAD_BTN_OPTIONS) {
      const owner: SymPressOwner = { kind: "vgp", button: PAD_BTN_OPTIONS, source: 0, controllerIndex: ctrlIdx };
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim === "execute" && canOwnerActNow(owner)) {
        enqueueCommitAction("space", " ");
      }
      return true;
    }

    if (button === PAD_BTN_TRIGGER_RIGHT) {
      const kbNode = getCommitContext().kbNode;
      if (kbNode?.m_rightTrackpad?.active || kbNode?.state?.bRightTrackpadDown) {
        return false;
      }
      const owner: SymPressOwner = { kind: "vgp", button: PAD_BTN_TRIGGER_RIGHT, source: 0, controllerIndex: ctrlIdx };
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
      if (claim === "execute" && canOwnerActNow(owner)) {
        enqueueCommitAction("enter", undefined);
      }
      return true;
    }

    if (button === PAD_BTN_OK) {
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, button, channel, isRepeat);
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
      const owner: SymPressOwner = { kind: "vgp", button: PAD_BTN_OK, source: 0, controllerIndex: ctrlIdx };
      if (claim === "repeat_down") {
        if ((act === "arrow-left" || act === "arrow-right") && canOwnerActNow(owner)) {
          executeButtonElement(focusedEl, true);
        }
        return true;
      }
      if (isExplicitBackspaceSymKey(focusedEl)) {
        beginOwnedButtonPress(owner, focusedEl, true);
      } else if (beginOwnedButtonPress(owner, focusedEl, false)) {
        executeButtonElement(focusedEl, true, activePress?.targetSnapshot);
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
    controllerIndex = 0,
  ): boolean => dispatchGamepadButtonInternal(button, isDown, isRepeat, source, controllerIndex, "raw");

  const onPanelVgpCapture = (ev: Event) => {
    if (disposed) return;
    const isDown = ev.type === "vgp_onbuttondown";
    const detail = asRecord((ev as CustomEvent).detail);
    const btn = Number(detail?.button);
    const rawSrc = typeof detail?.source === "number" ? detail.source : undefined;
    const ctrlIdx = extractVgpControllerIndex(detail);
    const isRepeat = Boolean(detail?.is_repeat);
    if (!Number.isFinite(btn)) return;

    const isTrackpadSrc = rawSrc === 5 || rawSrc === 6;
    const leaseSrc: VgpLeaseSource = rawSrc === 5 ? 5 : rawSrc === 6 ? 6 : 0;

    if (!isDown) {
      if (isTrackpadSrc) {
        if (btn === PAD_BTN_OK) {
          releaseVgpOwnedPressMatching(PAD_BTN_OK, leaseSrc, ctrlIdx);
          if (consumeCrossChannelUp(leaseSrc, ctrlIdx, PAD_BTN_OK, "dom")) {
            ev.preventDefault();
            ev.stopImmediatePropagation();
          }
        }
        return;
      }
      releaseVgpOwnedPressMatching(btn, 0, ctrlIdx);
      return;
    }

    if (!isLiveAcceptingInput()) return;

    if (isTrackpadSrc && btn !== PAD_BTN_OK) {
      return;
    }

    if (btn === PAD_BTN_OK && isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      // If a stale closed-panel PAD_BTN_OK lease already saw up (upAt !== null), clear it before claiming this explicit panel button press!
      const staleOkKey = makeLeaseKey(leaseSrc, ctrlIdx, PAD_BTN_OK);
      if (activeButtonLeases.get(staleOkKey)?.upAt !== null) {
        activeButtonLeases.delete(staleOkKey);
      }
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, PAD_BTN_OK, "dom", isRepeat);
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
      const owner: SymPressOwner = {
        kind: "vgp",
        button: PAD_BTN_OK,
        source: leaseSrc,
        controllerIndex: ctrlIdx,
      };
      const claim = claimCrossChannelDown(leaseSrc, ctrlIdx, PAD_BTN_OK, "dom", isRepeat);
      if (claim === "duplicate_channel_down") {
        return;
      }
      if (claim === "repeat_down") {
        if ((act === "arrow-left" || act === "arrow-right") && canOwnerActNow(owner)) {
          executeButtonElement(symBtn, true);
        }
        return;
      }
      if (symBtn === triggerEl) {
        if (canOwnerActNow(owner)) {
          openPanel("123", !isTrackpadSrc);
        }
      } else if (isExplicitBackspaceSymKey(symBtn)) {
        beginOwnedButtonPress(owner, symBtn, true);
      } else if (beginOwnedButtonPress(owner, symBtn, false)) {
        executeButtonElement(symBtn, true, activePress?.targetSnapshot);
      }
      return;
    }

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
        claimCrossChannelDown(0, ctrlIdx, PAD_BTN_DIR_LEFT, "dom", isRepeat);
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
    const ctrlIdx = extractVgpControllerIndex(detail);
    const isRepeat = Boolean(detail?.is_repeat);
    if (!Number.isFinite(btn)) return false;

    if (rawSrc === 5 || rawSrc === 6) {
      const padSrc: VgpLeaseSource = rawSrc;
      if (!isDown) {
        if (btn !== PAD_BTN_OK) return false;
        releaseVgpOwnedPressMatching(PAD_BTN_OK, padSrc, ctrlIdx);
        if (consumeCrossChannelUp(padSrc, ctrlIdx, PAD_BTN_OK, "dom")) {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          return true;
        }
      }
      return false;
    }

    // When closed and not trigger-focused, NEVER intercept a fresh PAD_BTN_OK press inside `panel` at the doc-capture phase,
    // or else doc-capture would swallow `native123` / `triggerEl` presses before `onPanelVgpCapture` sees them!
    if (
      isDown &&
      !openState &&
      !triggerFocused &&
      btn === PAD_BTN_OK &&
      (isNativeSwitch123Target(ev.target) || findSymButtonFromTarget(ev.target) === triggerEl)
    ) {
      return false;
    }

    const hasPendingLease = hasActiveOrPendingLease(0, ctrlIdx, btn, "dom", isDown);
    const canWakeSelect = isDown && isLiveAcceptingInput() && !openState && btn === PAD_BTN_SELECT;
    if (!openState && !triggerFocused && !hasPendingLease && !canWakeSelect) {
      return false;
    }

    if (dispatchGamepadButtonInternal(btn, isDown, isRepeat, rawSrc, ctrlIdx, "dom")) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return true;
    }
    return false;
  };

  const onDocVgpCapture = (ev: Event) => {
    handleDocVgpEvent(ev);
  };

  panel.addEventListener("pointerdown", onPanelPointerDownCapture, true);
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
      const nextAccepting = Boolean(keyboardVisible && isStandardLayout && isDomPanelAndDocVisible());
      const wasAccepting = hostAcceptingInput;
      hostAcceptingInput = nextAccepting;
      if (!nextAccepting) {
        resetInteractiveState(false, true);
      } else {
        if (!wasAccepting) {
          hostKeyboardSessionGen += 1;
        }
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
      hostKeyboardSessionGen += 1;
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
      panel.removeEventListener("pointerdown", onPanelPointerDownCapture, true);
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
