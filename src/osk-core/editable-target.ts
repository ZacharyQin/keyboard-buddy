import { asRecord, discoverDocuments, type KeyboardBinding } from "./fiber-probe.ts";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function isReadOnlyTextTarget(el: unknown): boolean {
  const rec = asRecord(el);
  if (!rec) return false;
  if (rec.readOnly === true) return true;
  if (typeof rec.hasAttribute === "function" && rec.hasAttribute("readonly")) {
    const v = String(rec.getAttribute?.("readonly") ?? "").trim().toLowerCase();
    return v !== "false";
  }
  return false;
}

export function isEditableTextTarget(el: unknown): boolean {
  const rec = asRecord(el);
  if (!rec) return false;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA") return !rec.disabled;
  if (tag === "INPUT") {
    if (rec.disabled) return false;
    const rawType = String(rec.type ?? rec.getAttribute?.("type") ?? "text")
      .trim()
      .toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(rawType);
  }
  if (rec.isContentEditable === true) return true;
  if (typeof rec.hasAttribute === "function" && rec.hasAttribute("contenteditable")) {
    const attr = String(rec.getAttribute?.("contenteditable") ?? "").trim().toLowerCase();
    return attr !== "false";
  }
  return false;
}

export function isWritableEditableTextTarget(el: unknown): boolean {
  if (!isEditableTextTarget(el) || isReadOnlyTextTarget(el)) return false;
  const rec = asRecord(el);
  return rec?.isConnected !== false;
}

export function unwrapDeepActiveElement(doc: Document | undefined | null): Element | undefined {
  let cur: Element | null | undefined = doc?.activeElement;
  let depth = 0;
  while (cur && depth < 8) {
    const sr = (cur as HTMLElement).shadowRoot;
    if (sr?.activeElement && sr.activeElement !== cur) {
      cur = sr.activeElement;
      depth += 1;
    } else {
      break;
    }
  }
  return cur ?? undefined;
}

function isNodeContainedInTarget(target: Record<string, unknown>, candidate: unknown): boolean {
  if (!candidate) return false;
  if (candidate === target) return true;
  if (typeof target.contains === "function") {
    try {
      if (target.contains(candidate)) return true;
    } catch {
      /* continue */
    }
  }
  let cur = asRecord(candidate);
  let depth = 0;
  while (cur && depth < 32) {
    if (cur === target) return true;
    const next = cur.parentNode ?? cur.parentElement ?? asRecord(cur.getRootNode?.())?.host;
    if (!next || next === cur) break;
    cur = asRecord(next);
    depth += 1;
  }
  return false;
}

function hasValidContentEditableTargetSelection(
  rec: Record<string, unknown>,
  doc: Record<string, unknown>,
): boolean {
  if (!isWritableEditableTextTarget(rec)) return false;
  if (typeof doc.hasFocus === "function") {
    try {
      if (doc.hasFocus() === false) return false;
    } catch {
      return false;
    }
  }
  const active = unwrapDeepActiveElement(doc as unknown as Document);
  if (active && active !== (rec as unknown as Element) && !isNodeContainedInTarget(rec, active)) {
    return false;
  }
  const win = asRecord(doc.defaultView);
  const getSel = win?.getSelection ?? doc.getSelection;
  if (typeof getSel === "function") {
    const sel = asRecord(getSel.call(win?.getSelection ? win : doc));
    if (!sel) return false;
    const rc = typeof sel.rangeCount === "number" ? sel.rangeCount : undefined;
    if (rc !== undefined) {
      if (rc <= 0) return false;
      if (typeof sel.getRangeAt === "function") {
        const range = asRecord(sel.getRangeAt(0));
        if (!range) return false;
        const startNode = range.startContainer ?? sel.anchorNode;
        const endNode = range.endContainer ?? sel.focusNode ?? startNode;
        if (!isNodeContainedInTarget(rec, startNode) || !isNodeContainedInTarget(rec, endNode)) {
          return false;
        }
        return true;
      }
    }
    const anchor = sel.anchorNode;
    const focus = sel.focusNode ?? anchor;
    if (anchor !== undefined) {
      if (!anchor || !isNodeContainedInTarget(rec, anchor) || !isNodeContainedInTarget(rec, focus)) {
        return false;
      }
      return true;
    }
    // Synthetic selection mock without rangeCount/anchorNode (e.g. minimal Selection.modify mock)
    if (typeof sel.modify === "function" && (!active || active === (rec as unknown as Element))) {
      return true;
    }
  }
  return active === (rec as unknown as Element);
}

export interface TargetIdentitySnapshot {
  readonly editable: Element | undefined;
  readonly deepActive: Element | undefined;
  readonly vkmRef: unknown;
  readonly vkmInput: unknown;
  readonly vkmVkRef: unknown;
  readonly vkmVrOverride: unknown;
  readonly vkmActiveProps: unknown;
  readonly vkmOnTextEntered: unknown;
  readonly vkmOnEnterKeyPress: unknown;
  readonly kbContext: unknown;
  readonly hasCustomVkm: boolean;
}

export function captureTargetIdentitySnapshot(
  binding: KeyboardBinding,
  panel?: HTMLElement,
): TargetIdentitySnapshot {
  const mgr = asRecord(binding.manager);
  const activeProps = asRecord(mgr?.m_ActiveElementProps);
  const vkmInput = activeProps?.m_elInput;
  const vkmVkRef = mgr?.m_currentVirtualKeyboardRef;
  const vkmVrOverride = mgr?.m_fnVROnTextEnteredOverride;
  const vkmOnTextEntered = activeProps?.onTextEntered;
  const vkmOnEnterKeyPress = activeProps?.onEnterKeyPress;
  const hasCustomVkm = Boolean(
    vkmVkRef &&
      (typeof vkmVrOverride === "function" || typeof vkmOnTextEntered === "function"),
  );
  const ownerDoc =
    (asRecord(mgr?.m_ownerWindow)?.document as Document | undefined) ??
    panel?.ownerDocument ??
    binding.root?.ownerDocument;
  const deepActive = unwrapDeepActiveElement(ownerDoc);
  const editable = resolveFocusedEditableElement(binding, panel);
  return {
    editable,
    deepActive,
    vkmRef: mgr,
    vkmInput,
    vkmVkRef,
    vkmVrOverride,
    vkmActiveProps: activeProps,
    vkmOnTextEntered,
    vkmOnEnterKeyPress,
    kbContext: asRecord(binding.keyboard)?.context,
    hasCustomVkm,
  };
}

export function areTargetSnapshotsCompatible(
  before: TargetIdentitySnapshot,
  after: TargetIdentitySnapshot,
): boolean {
  if (before.editable !== after.editable) return false;
  if (before.vkmRef !== after.vkmRef) return false;
  if (before.vkmInput !== after.vkmInput) return false;
  if (before.hasCustomVkm !== after.hasCustomVkm) return false;
  if (before.vkmVkRef !== after.vkmVkRef) return false;
  if (before.vkmVrOverride !== after.vkmVrOverride) return false;
  if (before.vkmActiveProps !== after.vkmActiveProps) return false;
  if (before.vkmOnTextEntered !== after.vkmOnTextEntered) return false;
  if (before.vkmOnEnterKeyPress !== after.vkmOnEnterKeyPress) return false;
  if (before.kbContext !== after.kbContext) return false;
  if (before.editable === undefined && before.deepActive !== after.deepActive) {
    return false;
  }
  if (before.editable && !isWritableEditableTextTarget(after.editable)) return false;
  return true;
}

export function resolveFocusedEditableElement(
  binding: KeyboardBinding,
  panel?: HTMLElement,
): Element | undefined {
  const mgr = asRecord(binding.manager);
  const directInput = asRecord(mgr?.m_ActiveElementProps)?.m_elInput;
  if (isEditableTextTarget(directInput)) {
    const directRec = asRecord(directInput);
    const sr = asRecord(directRec?.shadowRoot);
    if (sr?.activeElement) {
      let cur: Element | null | undefined = sr.activeElement as Element;
      let depth = 0;
      while (cur && depth < 6) {
        const innerSr: ShadowRoot | null | undefined = (cur as HTMLElement).shadowRoot;
        if (innerSr?.activeElement && innerSr.activeElement !== cur) {
          cur = innerSr.activeElement;
          depth += 1;
        } else {
          break;
        }
      }
      if (cur && isEditableTextTarget(cur)) return cur;
    }
    return directInput as Element;
  }

  const primaryDocs = new Set<Document>();
  const ownerDoc = asRecord(mgr?.m_ownerWindow)?.document as Document | undefined;
  if (ownerDoc?.nodeType === 9) primaryDocs.add(ownerDoc);
  if (panel?.ownerDocument?.nodeType === 9) primaryDocs.add(panel.ownerDocument);
  if (binding.root?.ownerDocument?.nodeType === 9) primaryDocs.add(binding.root.ownerDocument);

  const secondaryFocusedDocs = new Set<Document>();
  const fallbackUnfocusedDocs = new Set<Document>();
  for (const d of discoverDocuments()) {
    if (primaryDocs.has(d)) continue;
    let focused = false;
    try {
      focused = typeof d.hasFocus === "function" && d.hasFocus();
    } catch {
      focused = false;
    }
    if (focused) secondaryFocusedDocs.add(d);
    else fallbackUnfocusedDocs.add(d);
  }

  for (const group of [primaryDocs, secondaryFocusedDocs, fallbackUnfocusedDocs]) {
    for (const d of group) {
      const active = unwrapDeepActiveElement(d);
      if (isEditableTextTarget(active)) return active;
    }
  }
  return undefined;
}

export function triggerNativeKeyTap(binding: KeyboardBinding, keyEl: HTMLElement, fallbackKey: string): void {
  try {
    if (typeof binding.keyboard.TypeKey === "function") {
      binding.keyboard.TypeKey(keyEl);
      return;
    }
  } catch {
    /* fallback below */
  }
  try {
    binding.manager.HandleVirtualKeyDown(fallbackKey, false);
  } catch {
    /* isolate */
  }
}

export function applyClampedDomCursorStep(
  el: unknown,
  steps: number,
  shifted = false,
): "handled" | "unhandled" {
  if (!isEditableTextTarget(el)) return "unhandled";
  const rec = asRecord(el)!;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();

  if (tag === "INPUT" || tag === "TEXTAREA") {
    try {
      if (typeof rec.selectionStart === "number" && typeof rec.setSelectionRange === "function") {
        const val = typeof rec.value === "string" ? rec.value : "";
        const len = val.length;
        const start = Math.max(0, Math.min(len, rec.selectionStart));
        const end = Math.max(
          start,
          Math.min(len, typeof rec.selectionEnd === "number" ? rec.selectionEnd : start),
        );
        if (steps === 0) return "handled";

        if (!shifted) {
          const target =
            steps < 0
              ? start !== end
                ? Math.max(0, start + steps + 1)
                : Math.max(0, start + steps)
              : start !== end
                ? Math.min(len, end + steps - 1)
                : Math.min(len, end + steps);
          if (target !== start || target !== end) {
            rec.setSelectionRange(target, target, "none");
          }
          return "handled";
        }

        const dir = rec.selectionDirection === "backward" ? "backward" : "forward";
        const anchor = start === end ? start : dir === "backward" ? end : start;
        const active = start === end ? end : dir === "backward" ? start : end;
        const nextActive = Math.max(0, Math.min(len, active + steps));
        const nextStart = Math.min(anchor, nextActive);
        const nextEnd = Math.max(anchor, nextActive);
        const nextDir = nextActive < anchor ? "backward" : nextActive > anchor ? "forward" : "none";
        if (nextStart !== start || nextEnd !== end || nextDir !== rec.selectionDirection) {
          rec.setSelectionRange(nextStart, nextEnd, nextDir);
        }
        return "handled";
      }
    } catch {
      /* fall through to Selection.modify */
    }
  }

  try {
    const doc = asRecord(rec.ownerDocument);
    if (!doc || !hasValidContentEditableTargetSelection(rec, doc)) return "unhandled";
    const sel = asRecord(asRecord(doc.defaultView)?.getSelection?.());
    if (sel && typeof sel.modify === "function") {
      const count = Math.min(16, Math.abs(steps));
      const alter = shifted ? "extend" : "move";
      const direction = steps < 0 ? "backward" : "forward";
      for (let i = 0; i < count; i++) {
        if (!hasValidContentEditableTargetSelection(rec, doc)) {
          return "unhandled";
        }
        sel.modify(alter, direction, "character");
      }
      return "handled";
    }
  } catch {
    /* fall through */
  }

  return "unhandled";
}

function setReactCompatibleInputValue(el: Record<string, unknown>, nextValue: string): void {
  try {
    const proto = Object.getPrototypeOf(el);
    const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : undefined;
    if (desc && typeof desc.set === "function") {
      desc.set.call(el, nextValue);
    } else {
      el.value = nextValue;
    }
  } catch {
    el.value = nextValue;
  }
  try {
    const dispatch = el.dispatchEvent;
    if (typeof dispatch === "function") {
      const win = asRecord(asRecord(el.ownerDocument)?.defaultView);
      const InputEv = (win?.InputEvent ?? globalThis.InputEvent ?? globalThis.Event) as
        | (new (type: string, init?: Record<string, unknown>) => Event)
        | undefined;
      if (InputEv) {
        dispatch.call(el, new InputEv("input", { bubbles: true }));
      }
    }
  } catch {
    /* resilient in synthetic test objects */
  }
}

function stepCodepointsBackward(str: string, utf16Offset: number, codepoints: number): number {
  let idx = Math.max(0, Math.min(str.length, utf16Offset));
  let rem = Math.max(0, codepoints);
  while (idx > 0 && rem > 0) {
    const prev = str.charCodeAt(idx - 1);
    if (prev >= 0xdc00 && prev <= 0xdfff && idx >= 2) {
      const lead = str.charCodeAt(idx - 2);
      if (lead >= 0xd800 && lead <= 0xdbff) {
        idx -= 2;
        rem -= 1;
        continue;
      }
    }
    idx -= 1;
    rem -= 1;
  }
  return idx;
}

function stepCodepointsForward(str: string, utf16Offset: number, codepoints: number): number {
  let idx = Math.max(0, Math.min(str.length, utf16Offset));
  let rem = Math.max(0, codepoints);
  while (idx < str.length && rem > 0) {
    const cur = str.charCodeAt(idx);
    if (cur >= 0xd800 && cur <= 0xdbff && idx + 1 < str.length) {
      const trail = str.charCodeAt(idx + 1);
      if (trail >= 0xdc00 && trail <= 0xdfff) {
        idx += 2;
        rem -= 1;
        continue;
      }
    }
    idx += 1;
    rem -= 1;
  }
  return idx;
}

export interface DomDeltaEditResult {
  readonly status: "handled" | "unhandled" | "partial" | "target_changed" | "unknown";
  readonly backspacesApplied: number;
  readonly textInserted: boolean;
}

export function applyDomDeltaEditDetailed(
  el: unknown,
  backspaces: number,
  insertText: string,
): DomDeltaEditResult {
  if (!isWritableEditableTextTarget(el)) {
    return { status: "unhandled", backspacesApplied: 0, textInserted: false };
  }
  const rec = asRecord(el)!;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
  const bs = Math.max(0, Math.trunc(backspaces));

  if (tag === "INPUT" || tag === "TEXTAREA") {
    const val = typeof rec.value === "string" ? rec.value : "";
    const len = val.length;
    const rawStart = typeof rec.selectionStart === "number" ? rec.selectionStart : len;
    const rawEnd = typeof rec.selectionEnd === "number" ? rec.selectionEnd : rawStart;
    const selStart = Math.max(0, Math.min(len, rawStart));
    const selEnd = Math.max(selStart, Math.min(len, rawEnd));

    let cutStart = selStart;
    if (bs > 0) {
      const effectiveBs = selStart !== selEnd ? Math.max(0, bs - 1) : bs;
      cutStart = stepCodepointsBackward(val, selStart, effectiveBs);
    }
    const nextVal = val.slice(0, cutStart) + insertText + val.slice(selEnd);
    const nextCaret = cutStart + insertText.length;
    setReactCompatibleInputValue(rec, nextVal);
    try {
      if (typeof rec.setSelectionRange === "function") {
        rec.setSelectionRange(nextCaret, nextCaret, "none");
      } else {
        rec.selectionStart = nextCaret;
        rec.selectionEnd = nextCaret;
      }
    } catch {
      /* e.g. input[type=email] without selection API */
    }
    return {
      status: "handled",
      backspacesApplied: bs,
      textInserted: insertText.length > 0,
    };
  }

  let backspacesApplied = 0;
  let textInserted = false;
  const doc = asRecord(rec.ownerDocument);
  if (!doc || typeof doc.execCommand !== "function") {
    return { status: "unhandled", backspacesApplied: 0, textInserted: false };
  }
  if (bs === 0 && insertText.length === 0) {
    return { status: "unhandled", backspacesApplied: 0, textInserted: false };
  }
  try {
    if (!hasValidContentEditableTargetSelection(rec, doc)) {
      return { status: "unhandled", backspacesApplied: 0, textInserted: false };
    }
  } catch {
    return { status: "unhandled", backspacesApplied: 0, textInserted: false };
  }

  for (let i = 0; i < bs; i++) {
    if (i > 0) {
      try {
        if (!hasValidContentEditableTargetSelection(rec, doc)) {
          return {
            status: "target_changed",
            backspacesApplied,
            textInserted: false,
          };
        }
      } catch {
        return { status: "unknown", backspacesApplied, textInserted: false };
      }
    }
    let stepOk = false;
    try {
      stepOk = doc.execCommand("delete", false) === true;
    } catch {
      // execCommand threw mid-step: side effect on DOM is unknown -> NEVER auto-replay!
      return {
        status: "unknown",
        backspacesApplied,
        textInserted: false,
      };
    }
    if (!stepOk) {
      return {
        status: backspacesApplied > 0 ? "partial" : "unhandled",
        backspacesApplied,
        textInserted: false,
      };
    }
    backspacesApplied += 1;
  }

  if (insertText.length > 0) {
    if (bs > 0) {
      try {
        if (!hasValidContentEditableTargetSelection(rec, doc)) {
          return {
            status: "target_changed",
            backspacesApplied,
            textInserted: false,
          };
        }
      } catch {
        return { status: "unknown", backspacesApplied, textInserted: false };
      }
    }
    let insOk = false;
    try {
      insOk = doc.execCommand("insertText", false, insertText) === true;
    } catch {
      return {
        status: "unknown",
        backspacesApplied,
        textInserted: false,
      };
    }
    if (!insOk) {
      return {
        status: backspacesApplied > 0 ? "partial" : "unhandled",
        backspacesApplied,
        textInserted: false,
      };
    }
    textInserted = true;
  }

  return {
    status: backspacesApplied === bs && (insertText.length === 0 || textInserted) ? "handled" : "unhandled",
    backspacesApplied,
    textInserted,
  };
}

export function applyDomDeltaEdit(
  el: unknown,
  backspaces: number,
  insertText: string,
): "handled" | "unhandled" {
  const res = applyDomDeltaEditDetailed(el, backspaces, insertText);
  return res.status === "handled" ? "handled" : "unhandled";
}

export interface DomForwardDeleteResult {
  readonly status: "handled" | "unhandled" | "partial" | "target_changed" | "unknown";
  readonly deletedCount: number;
}

export function applyDomForwardDeleteDetailed(
  el: unknown,
  count = 1,
): DomForwardDeleteResult {
  if (!isWritableEditableTextTarget(el)) {
    return { status: "unhandled", deletedCount: 0 };
  }
  const rec = asRecord(el)!;
  const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
  const n = Math.max(1, Math.min(32, Math.trunc(count)));

  if (tag === "INPUT" || tag === "TEXTAREA") {
    const val = typeof rec.value === "string" ? rec.value : "";
    const len = val.length;
    const rawStart = typeof rec.selectionStart === "number" ? rec.selectionStart : len;
    const rawEnd = typeof rec.selectionEnd === "number" ? rec.selectionEnd : rawStart;
    const selStart = Math.max(0, Math.min(len, rawStart));
    const selEnd = Math.max(selStart, Math.min(len, rawEnd));

    const cutEnd =
      selStart !== selEnd
        ? stepCodepointsForward(val, selEnd, Math.max(0, n - 1))
        : stepCodepointsForward(val, selStart, n);
    const nextVal = val.slice(0, selStart) + val.slice(cutEnd);
    setReactCompatibleInputValue(rec, nextVal);
    try {
      if (typeof rec.setSelectionRange === "function") {
        rec.setSelectionRange(selStart, selStart, "none");
      } else {
        rec.selectionStart = selStart;
        rec.selectionEnd = selStart;
      }
    } catch {
      /* ignore */
    }
    return { status: "handled", deletedCount: n };
  }

  let deletedCount = 0;
  const doc = asRecord(rec.ownerDocument);
  if (!doc || typeof doc.execCommand !== "function") {
    return { status: "unhandled", deletedCount: 0 };
  }
  try {
    if (!hasValidContentEditableTargetSelection(rec, doc)) {
      return { status: "unhandled", deletedCount: 0 };
    }
  } catch {
    return { status: "unhandled", deletedCount: 0 };
  }

  for (let i = 0; i < n; i++) {
    if (i > 0) {
      try {
        if (!hasValidContentEditableTargetSelection(rec, doc)) {
          return { status: "target_changed", deletedCount };
        }
      } catch {
        return { status: "unknown", deletedCount };
      }
    }
    let stepOk = false;
    try {
      stepOk = doc.execCommand("forwardDelete", false) === true;
    } catch {
      return { status: "unknown", deletedCount };
    }
    if (!stepOk) {
      return {
        status: deletedCount > 0 ? "partial" : "unhandled",
        deletedCount,
      };
    }
    deletedCount += 1;
  }

  return {
    status: deletedCount === n ? "handled" : "unhandled",
    deletedCount,
  };
}

export function applyDomForwardDelete(el: unknown, count = 1): "handled" | "unhandled" {
  const res = applyDomForwardDeleteDetailed(el, count);
  return res.status === "handled" ? "handled" : "unhandled";
}
