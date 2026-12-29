import { lookupShuangpinKeycapHint } from "../shuangpin.ts";
import type { OskAnchorPreset, ShuangpinSchemeId } from "../types.ts";

export interface ShuangpinStampOptions {
  active: boolean;
  scheme: ShuangpinSchemeId;
  compact: boolean;
}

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
  "--kb-sp-sub-font-size",
  "--kb-sp-init-font-size",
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
  "--kb-panel-pad-bottom",
  "--kb-std-body-height",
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

export type ModifierIconKind = "backspace" | "enter" | "shift" | "tab" | "caps" | "paste";

export const MOD_ICON_BY_KEY: Readonly<Record<string, ModifierIconKind>> = {
  Backspace: "backspace",
  Enter: "enter",
  Shift: "shift",
  Tab: "tab",
  CapsLock: "caps",
  VKPaste: "paste",
};

/**
 * Switches word-labeled modifier keys (`Backspace`, `Enter`, `Shift`, `Tab`, `CapsLock`, `VKPaste`)
 * to crisp vector icons when floating keyboard width or key height is shrunk enough that multi-letter
 * labels become cramped, while preserving 100% native text & gamepad badges on full/wide layouts.
 */
export function shouldUseCompactModifierIcons(
  floating: boolean,
  effWidthPct: number,
  effKeyHeightPx: number,
  compactLayout: boolean,
): boolean {
  if (!floating) return false;
  const thresholdPct = compactLayout ? 68 : 76;
  return effWidthPct <= thresholdPct || effKeyHeightPx <= 35;
}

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
  "data-kb-compact-semi",
  "data-kb-compact-bs",
  "data-kb-compact-enter",
  "data-kb-compact-lshift",
  "data-kb-keycap",
  "data-kb-meta-keycap",
  "data-kb-mod-icon",
  "data-kb-sp-init",
  "data-kb-sp-sub",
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
  "data-kb-row-ext",
  "data-kb-has-ext",
  "data-kb-ext-row",
  "data-kb-ext-below",
  "data-kb-ext-key",
  "data-kb-ext-label",
  "data-kb-emoji-header",
  "data-kb-emoji-bumper",
  "data-kb-emoji-tablist",
  "data-kb-emoji-tab",
  "data-kb-emoji-spacer",
  "data-kb-emoji-body",
] as const;

export function toggleAttr(el: Element, attr: string, on: boolean, val = "1"): void {
  if (on) {
    if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
  } else if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
  }
}

export function setStylePropIfChanged(
  el: HTMLElement | undefined | null,
  prop: string,
  val: string,
  priority = "",
): boolean {
  const style = el?.style;
  if (!style) return false;
  const curVal = style.getPropertyValue(prop);
  const curPrio = typeof style.getPropertyPriority === "function" ? style.getPropertyPriority(prop) : priority;
  if (curVal === val && curPrio === priority) {
    return false;
  }
  if (priority) {
    style.setProperty(prop, val, priority);
  } else {
    style.setProperty(prop, val);
  }
  return true;
}

export function removeStylePropIfPresent(el: HTMLElement | undefined | null, prop: string): boolean {
  const style = el?.style;
  if (!style) return false;
  if (!style.getPropertyValue(prop)) {
    return false;
  }
  style.removeProperty(prop);
  return true;
}

function stampExtendedPopupContainer(extRow: HTMLElement, hostBtn?: HTMLElement): void {
  toggleAttr(extRow, "data-kb-keycap", false);
  toggleAttr(extRow, "data-kb-meta-keycap", false);
  toggleAttr(extRow, "data-kb-ext-row", true);

  let popBelow = false;
  if (hostBtn && typeof hostBtn.getBoundingClientRect === "function") {
    const br = hostBtn.getBoundingClientRect();
    if (br.height > 0 && br.top < br.height + 22) {
      popBelow = true;
    }
  }
  toggleAttr(extRow, "data-kb-ext-below", popBelow);

  const items =
    typeof extRow.querySelectorAll === "function"
      ? Array.from(extRow.querySelectorAll<HTMLElement>("[parent-row]"))
      : [];
  for (const item of items) {
    toggleAttr(item, "data-kb-ext-key", true);
    if (typeof item.querySelectorAll === "function") {
      for (const sp of Array.from(item.querySelectorAll<HTMLElement>("span"))) {
        toggleAttr(sp, "data-kb-ext-label", true);
      }
    }
  }

  if (typeof extRow.getBoundingClientRect === "function") {
    extRow.style?.removeProperty?.("transform");
    const er = extRow.getBoundingClientRect();
    const vw = extRow.ownerDocument?.defaultView?.innerWidth || 854;
    if (er.width > 0 && vw > 0) {
      if (er.left < 6) {
        extRow.style.transform = `translateX(${Math.round(6 - er.left)}px)`;
      } else if (er.right > vw - 6) {
        extRow.style.transform = `translateX(${Math.round(vw - 6 - er.right)}px)`;
      }
    }
  }
}

export function stampKeyButton(btn: HTMLElement, rowIdxHint = -1, spOpts?: ShuangpinStampOptions): boolean {
  if (btn.hasAttribute("parent-row")) return false;
  const dk = btn.getAttribute("data-key") || "";
  const col = btn.getAttribute("data-key-col") || "";
  const rowAttr = btn.getAttribute("data-key-row");
  const isEmojiTab = rowIdxHint === -2;
  const isRow0 = !isEmojiTab && (rowIdxHint === 0 || rowAttr === "0");

  toggleAttr(btn, "data-kb-key", true);
  toggleAttr(btn, "data-kb-row0-key", isRow0);
  toggleAttr(
    btn,
    "data-kb-compact-hide",
    !isEmojiTab && (COMPACT_HIDDEN_KEYS.has(dk) || (dk === "Shift" && col !== "0")),
  );
  toggleAttr(btn, "data-kb-compact-semi", !isEmojiTab && !isRow0 && dk === ";");
  toggleAttr(btn, "data-kb-compact-bs", dk === "Backspace" && isRow0);
  toggleAttr(btn, "data-kb-compact-enter", dk === "Enter");
  toggleAttr(btn, "data-kb-compact-lshift", dk === "Shift" && col === "0");

  let extRow: HTMLElement | null = null;
  let face: HTMLElement | null = null;
  for (const rawCh of Array.from(btn.children)) {
    const ch = rawCh as HTMLElement;
    if (ch.tagName !== "DIV") continue;
    const isExt =
      ch.hasAttribute("parent-row") ||
      (typeof ch.querySelector === "function" && Boolean(ch.querySelector("[parent-row]")));
    if (isExt) {
      extRow = ch;
    } else {
      face = ch;
    }
  }

  if (extRow) {
    stampExtendedPopupContainer(extRow, btn);
  }
  toggleAttr(btn, "data-kb-has-ext", Boolean(extRow));

  if (!face) return Boolean(extRow);

  const isMeta = !isEmojiTab && (META_EXACT_KEYS.has(dk) || dk.startsWith("VK") || dk.startsWith("SwitchKeys"));
  const isModText = !isEmojiTab && (MOD_LABEL_EXACT_KEYS.has(dk) || dk.startsWith("SwitchKeys"));
  const isArrow = dk === "ArrowLeft" || dk === "ArrowRight";
  const isClose = dk === "VKClose";

  toggleAttr(face, "data-kb-keycap", true);
  toggleAttr(face, "data-kb-meta-keycap", isMeta);

  const svgs = Array.from(face.querySelectorAll("svg"));
  for (const svg of svgs) {
    toggleAttr(svg, "data-kb-key-svg", true);
  }
  const modIcon = !isEmojiTab && svgs.length === 0 ? MOD_ICON_BY_KEY[dk] : undefined;
  toggleAttr(face, "data-kb-mod-icon", Boolean(modIcon), modIcon || "");
  for (const img of Array.from(face.querySelectorAll("img"))) {
    toggleAttr(img, "data-kb-key-img", !isEmojiTab);
  }

  const spans: HTMLElement[] = [];
  for (const ch of Array.from(face.children)) {
    if (ch.tagName === "SPAN") spans.push(ch as HTMLElement);
  }

  if (isArrow) {
    toggleAttr(face, "data-kb-sp-init", false);
    toggleAttr(face, "data-kb-sp-sub", false);
    for (const sp of spans) {
      const empty = !sp.textContent && sp.childElementCount === 0;
      toggleAttr(sp, "data-kb-arrow-empty", empty);
      toggleAttr(sp, "data-kb-arrow-span", !empty);
      toggleAttr(sp, "data-kb-key-label", false);
      toggleAttr(sp, "data-kb-key-sub", false);
    }
    return Boolean(extRow);
  }

  let isShiftedAlpha = false;
  if (spans.length === 1 && dk.length === 1 && dk >= "a" && dk <= "z") {
    const visibleTxt = (spans[0].textContent || "").trim();
    isShiftedAlpha = visibleTxt.length === 1 && visibleTxt >= "A" && visibleTxt <= "Z";
  }
  const spHint =
    spOpts?.active && !isEmojiTab && !isRow0 && !isMeta && !isShiftedAlpha
      ? lookupShuangpinKeycapHint(spOpts.scheme, dk)
      : undefined;
  toggleAttr(face, "data-kb-sp-init", Boolean(spHint?.init), spHint?.init || "");
  toggleAttr(
    face,
    "data-kb-sp-sub",
    Boolean(spHint?.subFull),
    (spOpts?.compact ? spHint?.subCompact : spHint?.subFull) || "",
  );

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
  return Boolean(extRow);
}

export function stampImeRow(imeRow: HTMLElement): { auxText: string; candCount: number } {
  toggleAttr(imeRow, "data-kb-ime-row", true);
  if (String(imeRow.className || "").includes("Unavailable")) {
    return { auxText: "", candCount: 0 };
  }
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

export const KB_IME_EXPANDED_CHANGE_EVENT = "kb:ime-expanded-change";

export interface SetOskImeExpandedOptions {
  notify?: boolean;
  resetScroll?: boolean;
}

export function setOskImeExpanded(
  panel: HTMLElement | undefined | null,
  nextExpanded: boolean,
  options?: SetOskImeExpandedOptions,
): boolean {
  if (!panel) return false;
  const wasExpanded = panel.getAttribute("data-kb-ime-expanded") === "1";
  toggleAttr(panel, "data-kb-ime-expanded", nextExpanded);
  const btn =
    typeof panel.querySelector === "function"
      ? panel.querySelector<HTMLElement>(".kb-osk-ime-expand-btn")
      : null;
  if (btn) {
    const canExpand = !btn.hasAttribute("data-kb-visible") || btn.getAttribute("data-kb-visible") === "1";
    toggleAttr(btn, "data-kb-expanded", nextExpanded && canExpand);
  }
  if (options?.resetScroll !== false && (wasExpanded !== nextExpanded || !nextExpanded)) {
    const imeRow =
      typeof panel.querySelector === "function"
        ? panel.querySelector<HTMLElement>(".Row_IME")
        : null;
    if (imeRow) {
      imeRow.scrollLeft = 0;
      imeRow.scrollTop = 0;
    }
  }
  const changed = wasExpanded !== nextExpanded;
  if (changed && options?.notify !== false && typeof panel.dispatchEvent === "function") {
    const view = panel.ownerDocument?.defaultView as Record<string, any> | null | undefined;
    const ViewEventTarget = view?.EventTarget;
    const ViewCustomEvent = view?.CustomEvent;
    let ev: any;
    if (
      typeof ViewCustomEvent === "function" &&
      (typeof ViewEventTarget !== "function" || panel instanceof ViewEventTarget)
    ) {
      ev = new ViewCustomEvent(KB_IME_EXPANDED_CHANGE_EVENT, {
        bubbles: false,
        detail: { expanded: nextExpanded },
      });
    } else if (
      typeof (globalThis as any).CustomEvent === "function" &&
      typeof (globalThis as any).EventTarget === "function" &&
      panel instanceof (globalThis as any).EventTarget
    ) {
      ev = new (globalThis as any).CustomEvent(KB_IME_EXPANDED_CHANGE_EVENT, {
        bubbles: false,
        detail: { expanded: nextExpanded },
      });
    } else {
      ev = {
        type: KB_IME_EXPANDED_CHANGE_EVENT,
        bubbles: false,
        detail: { expanded: nextExpanded },
        defaultPrevented: false,
        _stopped: false,
        _stoppedImmediate: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this._stopped = true;
        },
        stopImmediatePropagation() {
          this._stopped = true;
          this._stoppedImmediate = true;
        },
      };
    }
    panel.dispatchEvent(ev as Event);
  }
  return changed;
}

export function syncImeChromeOverlay(panel: HTMLElement, hasIme: boolean, auxText: string, candCount: number): void {
  toggleAttr(panel, "data-kb-has-ime", hasIme);
  toggleAttr(panel, "data-kb-ime-has-aux", hasIme && auxText.length > 0);
  if (!hasIme || candCount === 0) {
    setOskImeExpanded(panel, false);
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

export function inspectOskDomRows(panel: HTMLElement | null | undefined): {
  rowCount: number;
  standardRowsFound: boolean;
} {
  if (!panel || !panel.children) {
    return { rowCount: 0, standardRowsFound: false };
  }
  let rowCount = 0;
  let standardRowsFound = false;
  for (const raw of Array.from(panel.children)) {
    if (!raw || raw.nodeType !== 1) continue;
    const child = raw as HTMLElement;
    if (child.hasAttribute("data-kb-injected") || child.classList.contains("Row_IME")) {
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
      rowCount += 1;
      if (matchedRow === 1) {
        standardRowsFound = true;
      }
    }
  }
  return { rowCount, standardRowsFound };
}

export function stampKeyboardStructure(panel: HTMLElement, spOpts?: ShuangpinStampOptions): void {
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
      let rowHasExt = false;
      for (const btn of Array.from(child.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
        if (stampKeyButton(btn, matchedRow, spOpts)) rowHasExt = true;
      }
      toggleAttr(child, "data-kb-row-ext", rowHasExt);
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

    const tablist =
      child.getAttribute("role") === "tablist"
        ? child
        : typeof child.querySelector === "function"
          ? child.querySelector<HTMLElement>('[role="tablist"]')
          : null;
    if (tablist) {
      toggleAttr(child, "data-kb-emoji-header", true);
      toggleAttr(tablist, "data-kb-emoji-tablist", true);
      for (const sib of Array.from(child.children) as HTMLElement[]) {
        if (sib !== tablist) {
          toggleAttr(sib, "data-kb-emoji-bumper", true);
        }
      }
      for (const tabSlot of Array.from(tablist.children) as HTMLElement[]) {
        const btn =
          tabSlot.getAttribute("role") === "button" && tabSlot.hasAttribute("data-key")
            ? tabSlot
            : typeof tabSlot.querySelector === "function"
              ? tabSlot.querySelector<HTMLElement>('[role="button"][data-key]')
              : null;
        if (btn && (btn.getAttribute("data-key") || "").length > 0) {
          stampKeyButton(btn, -2);
          toggleAttr(btn, "data-kb-emoji-tab", true);
        } else {
          toggleAttr(tabSlot, "data-kb-emoji-spacer", true);
        }
      }
      continue;
    }

    if (child.getAttribute("role") === "tabpanel") {
      toggleAttr(child, "data-kb-emoji-body", true);
      let bodyHasExt = false;
      if (typeof child.querySelectorAll === "function") {
        for (const extItem of Array.from(child.querySelectorAll<HTMLElement>("[parent-row]"))) {
          const extParent = extItem.parentElement as HTMLElement | null;
          if (extParent && extParent.getAttribute("data-kb-ext-row") !== "1") {
            stampExtendedPopupContainer(extParent, extParent.parentElement as HTMLElement | undefined);
            if (extParent.parentElement) toggleAttr(extParent.parentElement, "data-kb-has-ext", true);
          }
          bodyHasExt = true;
        }
      }
      toggleAttr(child, "data-kb-row-ext", bodyHasExt);
      continue;
    }

    if (child.classList.contains("Panel")) {
      toggleAttr(child, "data-kb-subpanel", true);
      let subHasExt = false;
      for (const btn of Array.from(child.querySelectorAll<HTMLElement>('[role="button"][data-key]'))) {
        if (stampKeyButton(btn, -1, spOpts)) subHasExt = true;
      }
      toggleAttr(child, "data-kb-row-ext", subHasExt);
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

