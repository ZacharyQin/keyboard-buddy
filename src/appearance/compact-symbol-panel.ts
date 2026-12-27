import { t } from "../i18n.ts";
import {
  applyClampedDomCursorStep,
  applyDomDeltaEdit,
  asRecord,
  COMPACT_SYM_OPEN_ATTR,
  discoverDocuments,
  isEditableTextTarget,
  triggerKeyboardGeometryScan,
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

const BACKSPACE_INITIAL_DELAY_MS = 420;
const BACKSPACE_REPEAT_INTERVAL_MS = 75;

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

export interface CompactSymbolCommitContext {
  panel?: HTMLElement;
  doc?: Document;
  vkm?: Record<string, any>;
  kbNode?: Record<string, any>;
  resolveEditable?: () => unknown;
  clearComposition?: () => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string } | void;
  commitViaIbus?: (text: string) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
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
      const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
      if (imeRow) {
        if ((imeRow.textContent || "").trim().length > 0) return true;
        if (typeof imeRow.querySelector === "function" && imeRow.querySelector('[data-key^="IME_LUT_"]')) {
          return true;
        }
      }
      const lip = panel.querySelector<HTMLElement>(".kb-osk-ime-preedit-lip");
      if (lip && (lip.textContent || "").trim().length > 0) return true;
    }
  }
  const std = asRecord(asRecord(kbNode?.state)?.standardLayout);
  if (std) {
    const layoutId = std.layout;
    if (layoutId === 2 || layoutId === 3) {
      return Boolean(kbNode?.context);
    }
    const token = String(std.locToken ?? std.name ?? "");
    if (/pinyin|chinese_simplified|chinese_traditional/i.test(token)) {
      return Boolean(kbNode?.context);
    }
  }
  if (panel?.classList?.contains?.("Layout_schinese")) {
    return true;
  }
  return false;
}

export function resolveSymbolEditableTarget(
  vkm?: Record<string, any>,
  doc?: Document,
  panel?: HTMLElement,
): unknown {
  const directInput = asRecord(vkm?.m_ActiveElementProps)?.m_elInput;
  if (isEditableTextTarget(directInput) && asRecord(directInput)?.isConnected !== false) {
    return directInput;
  }
  const candidateDocs = new Set<Document>();
  const ownerDoc = asRecord(vkm?.m_ownerWindow)?.document as Document | undefined;
  if (ownerDoc?.nodeType === 9) candidateDocs.add(ownerDoc);
  if (doc?.nodeType === 9) candidateDocs.add(doc);
  if (panel?.ownerDocument?.nodeType === 9) candidateDocs.add(panel.ownerDocument);
  for (const discovered of discoverDocuments()) {
    candidateDocs.add(discovered);
  }
  for (const d of candidateDocs) {
    let cur: Element | null | undefined = d?.activeElement;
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
    if (isEditableTextTarget(cur)) return cur;
  }
  return undefined;
}

export function guardImePreeditBeforeSymbol(ctx: CompactSymbolCommitContext): boolean {
  const hadPreedit = hasActiveImePreedit(ctx.panel, ctx.kbNode);
  let cleared = false;
  try {
    const resetFn = asRecord(ctx.kbNode?.context)?.reset;
    if (typeof resetFn === "function") {
      resetFn.call(ctx.kbNode!.context);
      cleared = true;
    }
  } catch {
    /* resilient across SteamUI builds */
  }
  if (ctx.panel) {
    toggleAttr(ctx.panel, "data-kb-ime-expanded", false);
  }
  if (hadPreedit && typeof ctx.clearComposition === "function") {
    cleared = true;
    try {
      const maybePromise = ctx.clearComposition();
      if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === "function") {
        void (maybePromise as Promise<unknown>).catch(() => {});
      }
    } catch {
      /* ignore transient RPC error */
    }
  }
  return hadPreedit || cleared;
}

export async function commitCompactSymbolAction(
  action: CompactSymbolActionKind,
  value: string | undefined,
  ctx: CompactSymbolCommitContext,
): Promise<CompactSymbolCommitResult> {
  const preeditCleared = guardImePreeditBeforeSymbol(ctx);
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
      try {
        const res = await ctx.commitViaIbus(text);
        if (res?.ok) {
          return { ok: true, via: "ibus", preeditCleared: true };
        }
      } catch {
        /* fall through to SteamClient.Input */
      }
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
      if (tag === "TEXTAREA" && applyDomDeltaEdit(editable, 0, "\n") === "handled") {
        return { ok: true, via: "dom", preeditCleared };
      }
      try {
        const win = asRecord(asRecord(rec?.ownerDocument)?.defaultView);
        const KeyEv = (win?.KeyboardEvent ?? globalThis.KeyboardEvent) as
          | (new (type: string, init?: Record<string, unknown>) => Event)
          | undefined;
        if (KeyEv && typeof rec?.dispatchEvent === "function") {
          rec.dispatchEvent(
            new KeyEv("keydown", {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            }),
          );
          rec.dispatchEvent(
            new KeyEv("keyup", {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              which: 13,
              bubbles: true,
            }),
          );
          return { ok: true, via: "dom", preeditCleared };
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

export interface MountCompactSymbolPanelOptions {
  doc: Document;
  kbRoot: HTMLElement;
  panel: HTMLElement;
  getCommitContext: () => CompactSymbolCommitContext;
  onLayoutChanged?: () => void;
}

export interface CompactSymbolPanelInstance {
  isOpen(): boolean;
  getPage(): CompactSymbolPageId;
  open(page?: CompactSymbolPageId, withDpadFocus?: boolean): void;
  setPage(page: CompactSymbolPageId): void;
  close(): void;
  syncHostState(keyboardVisible: boolean, isStandardLayout: boolean): void;
  handleGamepadButton(button: number, isDown: boolean, isRepeat?: boolean, source?: number): boolean;
  dispose(): void;
}

export function mountCompactSymbolPanel(
  options: MountCompactSymbolPanelOptions,
): CompactSymbolPanelInstance {
  const { doc, kbRoot, panel, getCommitContext, onLayoutChanged } = options;

  let disposed = false;
  let openState = false;
  let currentPage: CompactSymbolPageId = "123";
  let triggerFocused = false;
  let dpadFocusActive = false;
  let focusRow = 1;
  let focusCol = 0;
  let preferredColRatio = 0;

  let activeTouchId: number | null = null;
  let activeTouchStartPt: { x: number; y: number } | null = null;
  let activeTouchMoved = false;
  let backspaceFiredOnTouchDown = false;
  let pressedBtnEl: HTMLElement | null = null;
  let lastTouchAt = 0;
  let bsDelayTimer: ReturnType<typeof setTimeout> | undefined;
  let bsRepeatTimer: ReturnType<typeof setInterval> | undefined;
  let lastGamepadEdge: { btn: number; down: boolean; at: number } | undefined;

  // Remove any stale injected nodes before mounting fresh pair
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

  const syncFocusAttributes = () => {
    toggleAttr(triggerEl, "data-kb-sym-focus", !openState && triggerFocused);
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

  const openPanel = (page: CompactSymbolPageId = "123", withDpadFocus = false) => {
    if (disposed) return;
    clearBackspaceTimers();
    setPressedElement(null);
    triggerFocused = false;
    guardImePreeditBeforeSymbol(getCommitContext());
    if (currentPage !== page || rowButtons.length === 0) {
      currentPage = page;
      renderPageDom(page);
    }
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
    notifyGeometry();
  };

  const switchPage = (page: CompactSymbolPageId) => {
    if (disposed) return;
    clearBackspaceTimers();
    setPressedElement(null);
    currentPage = page;
    renderPageDom(page);
    if (openState) {
      panel.setAttribute(COMPACT_SYM_PAGE_ATTR, currentPage);
    }
    syncFocusAttributes();
  };

  const closePanel = () => {
    if (!openState && !kbRoot.hasAttribute(COMPACT_SYM_OPEN_ATTR) && !panel.hasAttribute(COMPACT_SYM_OPEN_ATTR)) {
      return;
    }
    clearBackspaceTimers();
    setPressedElement(null);
    activeTouchId = null;
    openState = false;
    dpadFocusActive = false;
    triggerFocused = false;
    toggleAttr(kbRoot, COMPACT_SYM_OPEN_ATTR, false);
    toggleAttr(panel, COMPACT_SYM_OPEN_ATTR, false);
    panel.removeAttribute(COMPACT_SYM_PAGE_ATTR);
    syncFocusAttributes();
    notifyGeometry();
  };

  const armBackspaceRepeat = () => {
    clearBackspaceTimers();
    bsDelayTimer = setTimeout(() => {
      bsDelayTimer = undefined;
      if (disposed || !openState) return;
      bsRepeatTimer = setInterval(() => {
        if (disposed || !openState) {
          clearBackspaceTimers();
          return;
        }
        void commitCompactSymbolAction("backspace", undefined, getCommitContext());
      }, BACKSPACE_REPEAT_INTERVAL_MS);
    }, BACKSPACE_INITIAL_DELAY_MS);
  };

  const executeButtonElement = (btnEl: HTMLElement | null | undefined, startRepeatOnHold = false) => {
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
      closePanel();
      return;
    }
    if (action === "dismiss") {
      closePanel();
      void commitCompactSymbolAction("dismiss", undefined, getCommitContext());
      return;
    }
    void commitCompactSymbolAction(action, val, getCommitContext());
    if (startRepeatOnHold && action === "backspace") {
      armBackspaceRepeat();
    }
  };

  const findSymButtonFromTarget = (target: EventTarget | null): HTMLElement | null => {
    const el = asRecord(target) as HTMLElement | undefined;
    if (!el) return null;
    if (el === triggerEl) return triggerEl;
    if (typeof el.closest === "function") {
      const hit = el.closest<HTMLElement>("[data-kb-sym-action]");
      if (hit && (hit === triggerEl || symPanelEl.contains(hit))) return hit;
    }
    let cur: HTMLElement | null = el;
    while (cur && cur !== panel) {
      if (cur === triggerEl || (cur.hasAttribute?.("data-kb-sym-action") && symPanelEl.contains(cur))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  const hitSymButtonAtPoint = (clientX: number, clientY: number, fallbackTarget?: EventTarget | null): HTMLElement | null => {
    if (typeof doc.elementFromPoint === "function") {
      const el = doc.elementFromPoint(clientX, clientY);
      const hit = findSymButtonFromTarget(el);
      if (hit) return hit;
    }
    if (openState) {
      for (const row of rowButtons) {
        for (const btn of row) {
          if (typeof btn.getBoundingClientRect === "function") {
            const r = btn.getBoundingClientRect();
            if (r.width > 0 && r.height > 0 && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
              return btn;
            }
          }
        }
      }
    } else if (typeof triggerEl.getBoundingClientRect === "function") {
      const tr = triggerEl.getBoundingClientRect();
      if (tr.width > 0 && tr.height > 0 && clientX >= tr.left && clientX <= tr.right && clientY >= tr.top && clientY <= tr.bottom) {
        return triggerEl;
      }
    }
    return findSymButtonFromTarget(fallbackTarget ?? null);
  };

  const isNativeSwitch123Target = (target: EventTarget | null): boolean => {
    if (openState) return false;
    const el = asRecord(target) as HTMLElement | undefined;
    if (!el || typeof el.closest !== "function") return false;
    const keyEl = el.closest<HTMLElement>('[data-key="SwitchKeys_123"]');
    return Boolean(keyEl && panel.contains(keyEl));
  };

  // --- 1. Touch Events (single-tap, slide-to-aim, Backspace hold-to-repeat, native SwitchKeys_123 upgrade) ---
  const onTouchStart = (ev: TouchEvent) => {
    if (disposed) return;
    const target = ev.changedTouches?.[0]?.target ?? ev.target;
    if (isNativeSwitch123Target(target)) {
      lastTouchAt = nowMs();
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openPanel("123", false);
      return;
    }
    const symBtn = findSymButtonFromTarget(target);
    if (!symBtn && !openState) return;
    if (openState && target && !symPanelEl.contains(target as Node)) return;

    lastTouchAt = nowMs();
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (ev.changedTouches.length < 1) return;
    const touch = ev.changedTouches[0];
    activeTouchId = touch.identifier;
    activeTouchStartPt = { x: touch.clientX, y: touch.clientY };
    activeTouchMoved = false;
    const hit = symBtn ?? hitSymButtonAtPoint(touch.clientX, touch.clientY, target);
    setPressedElement(hit);
    backspaceFiredOnTouchDown = hit?.getAttribute("data-kb-sym-action") === "backspace";
    if (backspaceFiredOnTouchDown) {
      void commitCompactSymbolAction("backspace", undefined, getCommitContext());
      armBackspaceRepeat();
    }
  };

  const onTouchMove = (ev: TouchEvent) => {
    if (disposed || activeTouchId === null) return;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === activeTouchId);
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
    const hit = hitSymButtonAtPoint(touch.clientX, touch.clientY, pressedBtnEl);
    if (hit !== pressedBtnEl) {
      if (pressedBtnEl?.getAttribute("data-kb-sym-action") === "backspace") {
        clearBackspaceTimers();
      }
      backspaceFiredOnTouchDown = false;
      setPressedElement(hit);
    }
  };

  const onTouchEnd = (ev: TouchEvent) => {
    if (disposed || activeTouchId === null) return;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === activeTouchId);
    if (!touch) return;
    lastTouchAt = nowMs();
    ev.preventDefault();
    ev.stopImmediatePropagation();
    const skipRepeatCommit =
      backspaceFiredOnTouchDown && pressedBtnEl?.getAttribute("data-kb-sym-action") === "backspace";
    const finalBtn = activeTouchMoved
      ? (hitSymButtonAtPoint(touch.clientX, touch.clientY, pressedBtnEl) ?? pressedBtnEl)
      : (pressedBtnEl ?? findSymButtonFromTarget(touch.target));
    activeTouchId = null;
    activeTouchStartPt = null;
    activeTouchMoved = false;
    backspaceFiredOnTouchDown = false;
    clearBackspaceTimers();
    setPressedElement(null);
    if (finalBtn && !(skipRepeatCommit && finalBtn.getAttribute("data-kb-sym-action") === "backspace")) {
      executeButtonElement(finalBtn, false);
    }
  };

  const onTouchCancel = (ev: TouchEvent) => {
    if (activeTouchId === null) return;
    const touch = Array.from(ev.changedTouches || []).find((item) => item.identifier === activeTouchId);
    if (!touch) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    activeTouchId = null;
    activeTouchStartPt = null;
    activeTouchMoved = false;
    backspaceFiredOnTouchDown = false;
    clearBackspaceTimers();
    setPressedElement(null);
  };

  // --- 2. Mouse Events (0 focus-theft, touch-ghost guarded) ---
  const onMouseDown = (ev: MouseEvent) => {
    if (disposed || ev.button !== 0) return;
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
    if (symBtn) {
      setPressedElement(symBtn);
      executeButtonElement(symBtn, true);
    }
  };

  const onMouseUp = (ev: MouseEvent) => {
    if (disposed) return;
    const symBtn = findSymButtonFromTarget(ev.target);
    if (!pressedBtnEl && !symBtn && !(openState && ev.target && symPanelEl.contains(ev.target as Node))) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    clearBackspaceTimers();
    setPressedElement(null);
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

  // --- 3. Trackpad & Gamepad Navigation (D-Pad 2D Grid + A/B/X/Y/L1/R1/R2 + Trackpad Hover Click) ---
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
    // Trackpad clicks (source 5 / 6) dispatch vgp_onbuttondown onto the hovered [data-key] element directly
    if (source === 5 || source === 6) return false;

    const tNow = nowMs();
    if (
      !isRepeat &&
      lastGamepadEdge &&
      lastGamepadEdge.btn === button &&
      lastGamepadEdge.down === isDown &&
      tNow - lastGamepadEdge.at < 28
    ) {
      return openState || triggerFocused;
    }

    if (!openState) {
      if (!triggerFocused) return false;
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (!isDown) return true;
      if (button === PAD_BTN_OK && !isRepeat) {
        openPanel("123", true);
        return true;
      }
      if (button === PAD_BTN_DIR_RIGHT || button === PAD_BTN_DIR_UP || button === PAD_BTN_CANCEL) {
        triggerFocused = false;
        syncFocusAttributes();
        return button === PAD_BTN_CANCEL;
      }
      return true;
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
        moveDpadCursor(button);
      }
      return true;
    }

    if (button === PAD_BTN_CANCEL) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown && !isRepeat) {
        closePanel();
      }
      return true;
    }

    if (button === PAD_BTN_BUMPER_LEFT || button === PAD_BTN_BUMPER_RIGHT) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown && !isRepeat) {
        switchPage(currentPage === "123" ? "sym2" : "123");
      }
      return true;
    }

    if (button === PAD_BTN_SECONDARY) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        if (!isRepeat) {
          void commitCompactSymbolAction("backspace", undefined, getCommitContext());
          armBackspaceRepeat();
        }
      } else {
        clearBackspaceTimers();
      }
      return true;
    }

    if (button === PAD_BTN_OPTIONS) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown && !isRepeat) {
        void commitCompactSymbolAction("space", " ", getCommitContext());
      }
      return true;
    }

    if (button === PAD_BTN_TRIGGER_RIGHT) {
      const kbNode = getCommitContext().kbNode;
      if (kbNode?.m_rightTrackpad?.active || kbNode?.state?.bRightTrackpadDown) {
        return false;
      }
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown && !isRepeat) {
        void commitCompactSymbolAction("enter", undefined, getCommitContext());
      }
      return true;
    }

    if (button === PAD_BTN_OK) {
      lastGamepadEdge = { btn: button, down: isDown, at: tNow };
      if (isDown) {
        if (!dpadFocusActive) {
          dpadFocusActive = true;
          syncFocusAttributes();
        }
        const focusedEl = rowButtons[focusRow]?.[focusCol];
        if (!focusedEl) return true;
        const act = focusedEl.getAttribute("data-kb-sym-action");
        if (isRepeat && act !== "backspace" && act !== "arrow-left" && act !== "arrow-right") {
          return true;
        }
        setPressedElement(focusedEl);
        executeButtonElement(focusedEl, !isRepeat);
      } else {
        clearBackspaceTimers();
        setPressedElement(null);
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

    if (isDown && btn === PAD_BTN_OK && isNativeSwitch123Target(ev.target)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      openPanel("123", src !== 5 && src !== 6);
      return;
    }

    // Trackpad click (source 5 = LPAD, 6 = RPAD) directly targeting triggerEl or a symbol button
    const symBtn = findSymButtonFromTarget(ev.target);
    if (symBtn && (src === 5 || src === 6 || (!openState && symBtn === triggerEl && btn === PAD_BTN_OK))) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      if (isDown) {
        const act = symBtn.getAttribute("data-kb-sym-action");
        if (isRepeat && act !== "backspace" && act !== "arrow-left" && act !== "arrow-right") {
          return;
        }
        setPressedElement(symBtn);
        if (symBtn === triggerEl) {
          openPanel("123", src !== 5 && src !== 6);
        } else {
          executeButtonElement(symBtn, !isRepeat);
        }
      } else {
        clearBackspaceTimers();
        setPressedElement(null);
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
        triggerFocused = true;
        syncFocusAttributes();
        return;
      }
    }
  };

  const onDocVgpCapture = (ev: Event) => {
    if (disposed || (!openState && !triggerFocused)) return;
    const isDown = ev.type === "vgp_onbuttondown";
    const detail = asRecord((ev as CustomEvent).detail);
    const btn = Number(detail?.button);
    const src = typeof detail?.source === "number" ? detail.source : undefined;
    const isRepeat = Boolean(detail?.is_repeat);
    if (!Number.isFinite(btn)) return;
    if (src === 5 || src === 6) return;
    if (handleGamepadButton(btn, isDown, isRepeat, src)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }
  };

  panel.addEventListener("touchstart", onTouchStart, { capture: true, passive: false });
  panel.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
  panel.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
  panel.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: false });
  panel.addEventListener("mousedown", onMouseDown, true);
  panel.addEventListener("mouseup", onMouseUp, true);
  panel.addEventListener("click", onClickCapture, true);
  panel.addEventListener("vgp_onbuttondown", onPanelVgpCapture, true);
  panel.addEventListener("vgp_onbuttonup", onPanelVgpCapture, true);
  doc.addEventListener("vgp_onbuttondown", onDocVgpCapture, true);
  doc.addEventListener("vgp_onbuttonup", onDocVgpCapture, true);

  return {
    isOpen: () => openState,
    getPage: () => currentPage,
    open: (page = "123", withDpadFocus = false) => openPanel(page, withDpadFocus),
    setPage: (page) => switchPage(page),
    close: () => closePanel(),
    syncHostState: (keyboardVisible: boolean, isStandardLayout: boolean) => {
      if (disposed) return;
      if ((!keyboardVisible || !isStandardLayout) && (openState || triggerFocused)) {
        closePanel();
      }
    },
    handleGamepadButton,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      clearBackspaceTimers();
      setPressedElement(null);
      activeTouchId = null;
      openState = false;
      triggerFocused = false;
      dpadFocusActive = false;
      toggleAttr(kbRoot, COMPACT_SYM_OPEN_ATTR, false);
      toggleAttr(panel, COMPACT_SYM_OPEN_ATTR, false);
      panel.removeAttribute(COMPACT_SYM_PAGE_ATTR);
      panel.removeEventListener("touchstart", onTouchStart, true);
      panel.removeEventListener("touchmove", onTouchMove, true);
      panel.removeEventListener("touchend", onTouchEnd, true);
      panel.removeEventListener("touchcancel", onTouchCancel, true);
      panel.removeEventListener("mousedown", onMouseDown, true);
      panel.removeEventListener("mouseup", onMouseUp, true);
      panel.removeEventListener("click", onClickCapture, true);
      panel.removeEventListener("vgp_onbuttondown", onPanelVgpCapture, true);
      panel.removeEventListener("vgp_onbuttonup", onPanelVgpCapture, true);
      doc.removeEventListener("vgp_onbuttondown", onDocVgpCapture, true);
      doc.removeEventListener("vgp_onbuttonup", onDocVgpCapture, true);
      triggerEl.remove();
      symPanelEl.remove();
    },
  };
}
