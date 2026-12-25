import type { OskAnchorPreset } from "../types.ts";

export const ALL_SIX_LOCATIONS: OskAnchorPreset[] = [
  "center-bottom",
  "lower-left",
  "upper-left",
  "center-top",
  "upper-right",
  "lower-right",
];

export const KB_ROOT_VAR_NAMES = [
  "--kb-key-height",
  "--kb-key-gap",
  "--kb-backdrop-blur",
  "--kb-key-radius",
  "--kb-key-pad",
  "--kb-key-border",
  "--kb-key-shadow",
  "--kb-key-font-size",
  "--kb-key-num-font-size",
  "--kb-key-sub-font-size",
  "--kb-key-mod-font-size",
  "--kb-key-icon-size",
  "--kb-ime-font-size",
  "--kb-ime-preedit-size",
  "--kb-ime-row-height",
  "--kb-ime-preedit-band",
  "--kb-ime-bottom-gap",
  "--kb-ime-right-guard",
  "--kb-ime-pill-bg",
  "--kb-ime-primary-border",
  "--kb-panel-pad",
  "--kb-wallpaper-url",
  "--kb-wallpaper-fit",
  "--kb-wallpaper-posy",
  "--kb-wallpaper-blur",
  "--kb-wallpaper-overscan",
  "--kb-scrim-fill",
  "--kb-key-bg",
  "--kb-meta-key-bg",
  "--kb-key-fg",
  "--kb-native-key-opacity",
  "--kb-accent-color",
  "--kb-trail-touch",
  "--kb-trail-left",
  "--kb-trail-right",
  "--kb-voice-wave-color",
  "--kb-pad-span-pct",
] as const;

export const PAD_BTN_SECONDARY = 3; // X button -> Backspace + hold-to-repeat
export const PAD_BTN_OPTIONS = 4; // Y button -> Space
export const PAD_BTN_BUMPER_LEFT = 5; // L1 -> IME_LUT_Up (prev candidate page)
export const PAD_BTN_BUMPER_RIGHT = 6; // R1 -> IME_LUT_Down (next candidate page)
export const PAD_BTN_TRIGGER_LEFT = 7; // L2 -> Left pad click (when pad active) or Shift hold
export const PAD_BTN_TRIGGER_RIGHT = 8; // R2 -> Right pad click (when pad active) or Enter
export const PAD_BTN_LPAD_TOUCH = 19;
export const PAD_BTN_LPAD_CLICK = 20;
export const PAD_BTN_RPAD_TOUCH = 21;
export const PAD_BTN_RPAD_CLICK = 22;

export function unregisterTrackpadSub(sub: any): void {
  try {
    if (typeof sub?.Unregister === "function") sub.Unregister();
    else if (typeof sub?.unregister === "function") sub.unregister();
  } catch {
    /* ignore */
  }
}


export const COMPACT_HIDDEN_KEYS = new Set([
  "·",
  "`",
  "~",
  "-",
  "_",
  "—",
  "=",
  "+",
  "Tab",
  "[",
  "{",
  "【",
  "]",
  "}",
  "】",
  "\\",
  "|",
  "、",
  "CapsLock",
  ";",
  ":",
  "；",
  "：",
  "'",
  "\"",
  "‘",
  "’",
  "“",
  "”",
  "/",
  "?",
  "？",
  "VKPaste",
]);

export const META_EXACT_KEYS = new Set([
  "Shift",
  "Backspace",
  "Enter",
  "Tab",
  "CapsLock",
  "ArrowLeft",
  "ArrowRight",
]);

export const MOD_LABEL_EXACT_KEYS = new Set([
  "Backspace",
  "Enter",
  "Shift",
  "Tab",
  "CapsLock",
]);

export const REPEATABLE_PAD_KEYS = new Set(["Backspace", "ArrowLeft", "ArrowRight"]);

export const KB_STAMP_ATTRS = [
  "data-kb-std-layout",
  "data-kb-pad-active",
  "data-kb-pad-layer",
  "data-kb-pad-hover",
  "data-kb-subpanel",
  "data-kb-row",
  "data-kb-key",
  "data-kb-row0-key",
  "data-kb-compact-hide",
  "data-kb-compact-bs",
  "data-kb-compact-enter",
  "data-kb-compact-lshift",
  "data-kb-keycap",
  "data-kb-meta-keycap",
  "data-kb-key-svg",
  "data-kb-key-img",
  "data-kb-key-label",
  "data-kb-key-sub",
  "data-kb-close-sub",
  "data-kb-mod-label",
  "data-kb-num-main",
  "data-kb-arrow-span",
  "data-kb-arrow-empty",
  "data-kb-has-ime",
  "data-kb-ime-has-aux",
  "data-kb-ime-expanded",
  "data-kb-ime-row",
  "data-kb-ime-slot",
  "data-kb-ime-aux",
  "data-kb-ime-aux-text",
  "data-kb-ime-cell",
  "data-kb-ime-pager",
  "data-kb-ime-empty",
  "data-kb-ime-pill",
  "data-kb-ime-primary",
  "data-kb-ime-text",
] as const;

export function toggleAttr(el: Element, attr: string, on: boolean, val = "1"): void {
  if (on) {
    if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

export function stampKeyButton(btn: HTMLElement, rowIdxHint = -1): void {
  if (btn.hasAttribute("parent-row")) return;
  const dk = btn.getAttribute("data-key") || "";
  const col = btn.getAttribute("data-key-col") || "";
  const rowAttr = btn.getAttribute("data-key-row");
  const isRow0 = rowIdxHint === 0 || rowAttr === "0";

  toggleAttr(btn, "data-kb-key", true);
  toggleAttr(btn, "data-kb-row0-key", isRow0);
  toggleAttr(btn, "data-kb-compact-hide", COMPACT_HIDDEN_KEYS.has(dk) || (dk === "Shift" && col !== "0"));
  toggleAttr(btn, "data-kb-compact-bs", dk === "Backspace" && isRow0);
  toggleAttr(btn, "data-kb-compact-enter", dk === "Enter");
  toggleAttr(btn, "data-kb-compact-lshift", dk === "Shift" && col === "0");

  const face = btn.firstElementChild as HTMLElement | null;
  if (!face || face.tagName !== "DIV" || face.hasAttribute("parent-row")) return;

  const isMeta = META_EXACT_KEYS.has(dk) || dk.startsWith("VK") || dk.startsWith("SwitchKeys");
  const isModText = MOD_LABEL_EXACT_KEYS.has(dk) || dk.startsWith("SwitchKeys");
  const isArrow = dk === "ArrowLeft" || dk === "ArrowRight";
  const isClose = dk === "VKClose";

  toggleAttr(face, "data-kb-keycap", true);
  toggleAttr(face, "data-kb-meta-keycap", isMeta);

  for (const svg of Array.from(face.querySelectorAll("svg"))) {
    toggleAttr(svg, "data-kb-key-svg", true);
  }
  for (const img of Array.from(face.querySelectorAll("img"))) {
    toggleAttr(img, "data-kb-key-img", true);
  }

  const spans: HTMLElement[] = [];
  for (const ch of Array.from(face.children)) {
    if (ch.tagName === "SPAN") spans.push(ch as HTMLElement);
  }

  if (isArrow) {
    for (const sp of spans) {
      const empty = !sp.textContent && sp.childElementCount === 0;
      toggleAttr(sp, "data-kb-arrow-empty", empty);
      toggleAttr(sp, "data-kb-arrow-span", !empty);
      toggleAttr(sp, "data-kb-key-label", false);
      toggleAttr(sp, "data-kb-key-sub", false);
    }
    return;
  }

  if (spans.length >= 2) {
    const first = spans[0];
    const last = spans[spans.length - 1];
    toggleAttr(first, "data-kb-close-sub", isClose);
    toggleAttr(first, "data-kb-key-sub", !isClose);
    toggleAttr(first, "data-kb-key-label", false);

    toggleAttr(last, "data-kb-key-label", true);
    toggleAttr(last, "data-kb-mod-label", isModText);
    toggleAttr(last, "data-kb-num-main", isRow0 && !isMeta);
    toggleAttr(last, "data-kb-key-sub", false);
    toggleAttr(last, "data-kb-close-sub", false);
  } else if (spans.length === 1) {
    const only = spans[0];
    const hideCloseLabel = isClose && Boolean(face.querySelector("svg"));
    toggleAttr(only, "data-kb-close-sub", hideCloseLabel);
    toggleAttr(only, "data-kb-key-label", !hideCloseLabel);
    toggleAttr(only, "data-kb-mod-label", !hideCloseLabel && isModText);
    toggleAttr(only, "data-kb-num-main", false);
    toggleAttr(only, "data-kb-key-sub", false);
  }
}

export function stampImeRow(imeRow: HTMLElement): { auxText: string; candCount: number } {
  toggleAttr(imeRow, "data-kb-ime-row", true);
  let auxText = "";
  let candCount = 0;
  const kids = Array.from(imeRow.children) as HTMLElement[];
  for (let i = 0; i < kids.length; i++) {
    const slot = kids[i];
    toggleAttr(slot, "data-kb-ime-slot", true);
    const dk = slot.getAttribute("data-key") || "";
    const isPager = dk === "IME_LUT_Up" || dk === "IME_LUT_Down";
    const isCol = !isPager && (dk.startsWith("IME_LUT_") || slot.hasAttribute("data-key-col"));
    if (!isPager && !isCol && i === 0) {
      auxText = (slot.textContent || "").trim();
      toggleAttr(slot, "data-kb-ime-aux", true);
      toggleAttr(slot, "data-kb-ime-cell", false);
      toggleAttr(slot, "data-kb-ime-pager", false);
      toggleAttr(slot, "data-kb-ime-empty", false);
      const sp = slot.querySelector("span");
      if (sp) toggleAttr(sp, "data-kb-ime-aux-text", true);
    } else if (isPager) {
      toggleAttr(slot, "data-kb-ime-pager", true);
      toggleAttr(slot, "data-kb-ime-cell", false);
      toggleAttr(slot, "data-kb-ime-aux", false);
      toggleAttr(slot, "data-kb-ime-empty", false);
      const pill = slot.firstElementChild as HTMLElement | null;
      if (pill && pill.tagName === "DIV") {
        toggleAttr(pill, "data-kb-ime-pill", true);
        toggleAttr(pill, "data-kb-ime-primary", false);
      }
      const sp = slot.querySelector("span");
      if (sp) toggleAttr(sp, "data-kb-ime-text", true);
    } else if (isCol) {
      const txt = (slot.textContent || "").trim();
      const isEmpty = txt.length === 0;
      if (!isEmpty) candCount += 1;
      toggleAttr(slot, "data-kb-ime-cell", true);
      toggleAttr(slot, "data-kb-ime-pager", false);
      toggleAttr(slot, "data-kb-ime-aux", false);
      toggleAttr(slot, "data-kb-ime-empty", isEmpty);
      const pill = slot.firstElementChild as HTMLElement | null;
      if (pill && pill.tagName === "DIV") {
        toggleAttr(pill, "data-kb-ime-pill", true);
        toggleAttr(pill, "data-kb-ime-primary", slot.getAttribute("data-key-col") === "0" || slot.classList.contains("Col_0"));
      }
      const sp = slot.querySelector("span");
      if (sp) toggleAttr(sp, "data-kb-ime-text", true);
    }
  }
  return { auxText, candCount };
}

export function syncImeChromeOverlay(panel: HTMLElement, hasIme: boolean, auxText: string, candCount: number): void {
  toggleAttr(panel, "data-kb-has-ime", hasIme);
  toggleAttr(panel, "data-kb-ime-has-aux", hasIme && auxText.length > 0);
  if (!hasIme || candCount === 0) {
    toggleAttr(panel, "data-kb-ime-expanded", false);
  }
  const lip = panel.querySelector<HTMLElement>(':scope > .kb-osk-ime-chrome > .kb-osk-ime-preedit-lip');
  if (lip && lip.textContent !== auxText) {
    lip.textContent = auxText;
  }
  const btn = panel.querySelector<HTMLElement>(':scope > .kb-osk-ime-chrome > .kb-osk-ime-expand-btn');
  if (btn) {
    const showBtn = hasIme && candCount > 0;
    toggleAttr(btn, "data-kb-visible", showBtn);
    toggleAttr(btn, "data-kb-expanded", showBtn && panel.getAttribute("data-kb-ime-expanded") === "1");
  }
}

export function stampKeyboardStructure(panel: HTMLElement): void {
  let hasStandardRows = false;
  let foundIme = false;
  let imeAuxText = "";
  let imeCandCount = 0;
  for (const raw of Array.from(panel.children)) {
    if (raw.nodeType !== 1) continue;
    const child = raw as HTMLElement;
    if (child.hasAttribute("data-kb-injected")) continue;

    if (child.classList.contains("Row_IME")) {
      const info = stampImeRow(child);
      foundIme = info.candCount > 0 || info.auxText.length > 0;
      imeAuxText = info.auxText;
      imeCandCount = info.candCount;
      continue;
    }

    let matchedRow = -1;
    for (let r = 0; r <= 4; r++) {
      if (child.classList.contains(`Row_${r}`)) {
        matchedRow = r;
        break;
      }
    }
    if (matchedRow >= 0) {
      if (matchedRow === 1) hasStandardRows = true;
      toggleAttr(child, "data-kb-row", true, String(matchedRow));
      for (const btn of Array.from(child.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
        stampKeyButton(btn, matchedRow);
      }
      continue;
    }

    if (
      child.tagName === "DIV" &&
      child.childElementCount === 1 &&
      child.firstElementChild?.tagName?.toLowerCase() === "svg"
    ) {
      toggleAttr(child, "data-kb-pad-layer", true);
      continue;
    }

    if (child.classList.contains("Panel")) {
      toggleAttr(child, "data-kb-subpanel", true);
      for (const btn of Array.from(child.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
        stampKeyButton(btn, -1);
      }
    }
  }
  toggleAttr(panel, "data-kb-std-layout", hasStandardRows);
  syncImeChromeOverlay(panel, foundIme, imeAuxText, imeCandCount);
}

export function unstampKeyboardStructure(panel: HTMLElement): void {
  for (const attr of KB_STAMP_ATTRS) {
    panel.removeAttribute(attr);
  }
  const selector = KB_STAMP_ATTRS.map((a) => `[${a}]`).join(",");
  for (const el of Array.from(panel.querySelectorAll<HTMLElement>(selector))) {
    for (const attr of KB_STAMP_ATTRS) {
      el.removeAttribute(attr);
    }
  }
}


export function asRec(val: unknown): Record<string, any> | undefined {
  return val !== null && (typeof val === "object" || typeof val === "function")
    ? (val as Record<string, any>)
    : undefined;
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function isEditableDomElement(el: unknown): boolean {
  const node = asRec(el);
  if (!node || node.nodeType !== 1) return false;
  const tag = String(node.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable === true) return true;
  const ce = typeof node.getAttribute === "function" ? String(node.getAttribute("contenteditable") || "") : "";
  return ce === "true" || ce === "plaintext-only";
}

