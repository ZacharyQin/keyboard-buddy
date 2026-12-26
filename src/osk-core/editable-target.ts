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
