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

function unwrapDeepActiveElement(doc: Document | undefined | null): Element | undefined {
  let cur: Element | null | undefined = doc?.activeElement;
  let depth = 0;
  while (cur && depth < 6) {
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

export function resolveFocusedEditableElement(
  binding: KeyboardBinding,
  panel?: HTMLElement,
): Element | undefined {
  const mgr = asRecord(binding.manager);
  const directInput = asRecord(mgr?.m_ActiveElementProps)?.m_elInput;
  if (isEditableTextTarget(directInput)) return directInput as Element;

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
    const sel = asRecord(asRecord(rec.ownerDocument)?.defaultView)?.getSelection?.();
    if (sel && typeof sel.modify === "function") {
      const count = Math.min(16, Math.abs(steps));
      const alter = shifted ? "extend" : "move";
      const direction = steps < 0 ? "backward" : "forward";
      for (let i = 0; i < count; i++) {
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

export function applyDomDeltaEdit(
  el: unknown,
  backspaces: number,
  insertText: string,
): "handled" | "unhandled" {
  if (!isWritableEditableTextTarget(el)) return "unhandled";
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
    return "handled";
  }

  // ContentEditable fallback via ownerDocument.execCommand (honoring real boolean return value)
  try {
    const doc = asRecord(rec.ownerDocument);
    if (doc && typeof doc.execCommand === "function") {
      if (bs === 0 && insertText.length === 0) return "unhandled";
      let anySucceeded = false;
      for (let i = 0; i < bs; i++) {
        if (doc.execCommand("delete", false) !== true) {
          return anySucceeded ? "handled" : "unhandled";
        }
        anySucceeded = true;
      }
      if (insertText.length > 0) {
        if (doc.execCommand("insertText", false, insertText) !== true) {
          return "unhandled";
        }
        anySucceeded = true;
      }
      return anySucceeded ? "handled" : "unhandled";
    }
  } catch {
    /* unhandled */
  }
  return "unhandled";
}

export function applyDomForwardDelete(el: unknown, count = 1): "handled" | "unhandled" {
  if (!isWritableEditableTextTarget(el)) return "unhandled";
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
    return "handled";
  }

  try {
    const doc = asRecord(rec.ownerDocument);
    if (doc && typeof doc.execCommand === "function") {
      let anySucceeded = false;
      for (let i = 0; i < n; i++) {
        if (doc.execCommand("forwardDelete", false) !== true) {
          return anySucceeded ? "handled" : "unhandled";
        }
        anySucceeded = true;
      }
      return anySucceeded ? "handled" : "unhandled";
    }
  } catch {
    /* ignore */
  }
  return "unhandled";
}
