import {
  asRecord,
  discoverDocuments,
  resolveFocusedEditableElement,
  type KeyboardBinding,
} from "../osk-core/index.ts";
import type { VoiceHoldKeyId, VoiceInputContext, VoicePhysicalShortcutId } from "../types.ts";

export const VOICE_KEY_HOLD_MS = 280;

export const PAD_BTN_BUMPER_LEFT = 5;
export const PAD_BTN_BUMPER_RIGHT = 6;
export const PAD_BTN_TRIGGER_LEFT = 7;
export const PAD_BTN_TRIGGER_RIGHT = 8;
export const PAD_BTN_RSTICK_CLICK = 16;
export const PAD_BTN_LPAD_TOUCH = 19;
export const PAD_BTN_LPAD_CLICK = 20;
export const PAD_BTN_RPAD_TOUCH = 21;
export const PAD_BTN_RPAD_CLICK = 22;

export class PhysicalVoiceChordTracker {
  private l1Down = false;
  private r1Down = false;
  private r3Down = false;
  private pttSource: "none" | "l1_r1" | "r3" = "none";

  onButton(
    button: number,
    isDown: boolean,
    mode: VoicePhysicalShortcutId,
  ): "start" | "stop" | "ignore" {
    if (mode === "off") {
      return this.forceReleaseIfActive();
    }
    const allowChord = mode === "both" || mode === "l1_r1";
    const allowR3 = mode === "both" || mode === "r3";

    if (button === PAD_BTN_BUMPER_LEFT) this.l1Down = isDown;
    else if (button === PAD_BTN_BUMPER_RIGHT) this.r1Down = isDown;
    else if (button === PAD_BTN_RSTICK_CLICK) this.r3Down = isDown;
    else return "ignore";

    if (this.pttSource === "none") {
      if (allowR3 && button === PAD_BTN_RSTICK_CLICK && isDown) {
        this.pttSource = "r3";
        return "start";
      }
      if (allowChord && this.l1Down && this.r1Down) {
        this.pttSource = "l1_r1";
        return "start";
      }
      return "ignore";
    }

    if (this.pttSource === "r3" && !this.r3Down) {
      this.pttSource = "none";
      return "stop";
    }
    if (this.pttSource === "l1_r1" && (!this.l1Down || !this.r1Down)) {
      this.pttSource = "none";
      return "stop";
    }
    return "ignore";
  }

  isActive(): boolean {
    return this.pttSource !== "none";
  }

  forceReleaseIfActive(): "stop" | "ignore" {
    this.l1Down = false;
    this.r1Down = false;
    this.r3Down = false;
    if (this.pttSource !== "none") {
      this.pttSource = "none";
      return "stop";
    }
    return "ignore";
  }
}

export function resolveVoiceHoldKeyElement(
  panel: ParentNode,
  preferred: VoiceHoldKeyId,
): HTMLElement | undefined {
  if (preferred === "off" || typeof panel.querySelector !== "function") return undefined;
  if (preferred === "SwitchKeys_Layout") {
    const globe = panel.querySelector<HTMLElement>('[data-key="SwitchKeys_Layout"]');
    if (globe) return globe;
    return panel.querySelector<HTMLElement>('[data-key="SwitchKeys_Steam"]') ?? undefined;
  }
  return panel.querySelector<HTMLElement>(`[data-key="${preferred}"]`) ?? undefined;
}

const SEARCH_HINT_RE =
  /(?:^|[^a-z0-9])(search|filter|query|find|lookup)(?:$|[^a-z0-9])|搜索|查找|筛选|过滤|检索|#searchenterkeylabel|#searchplaceholder/i;
const PROSE_EXCLUSION_RE =
  /(?:^|[^a-z0-9])(chat|message|comment|reply|note|review|post|say|whisper|bio|summary)(?:$|[^a-z0-9])|聊天|消息|发送|评论|回复|留言|笔记|评测|简介|签名|发言/i;
const LITERAL_HINT_RE =
  /(?:^|[^a-z0-9])(url|uri|ip|ipv4|ipv6|host|hostname|port|endpoint|domain|email|apikey|token)(?:$|[^a-z0-9])|https?:\/\/|网址|地址栏|域名|端口/i;
const SEARCH_ENTER_LABEL_RE = /^(search|find|filter|搜索|查找|筛选|#searchenterkeylabel)$/i;
const DEDICATED_SEARCH_URL_RE =
  /\/(search|find)(\/|$|\?|#)|[?&](term|q|query|searchtext|keywords|filter)=|steamcommunity\.com\/market\/search/i;

function readAttrSafe(rec: Record<string, any>, name: string): string {
  try {
    if (typeof rec.getAttribute === "function") {
      const v = rec.getAttribute(name);
      if (typeof v === "string") return v;
    }
  } catch {
    /* ignore cross-frame DOM errors */
  }
  return "";
}

function findMatchingBrowserViewUrl(
  binding: KeyboardBinding,
  candidateWindows: Iterable<Record<string, any>>,
): { matched: boolean; url: string } {
  const mgr = asRecord(binding.manager);
  const activeRef = mgr?.m_currentVirtualKeyboardRef;
  if (!activeRef) return { matched: false, url: "" };

  for (const win of candidateWindows) {
    const list = win?.BrowserAndBackstackInstances;
    if (!Array.isArray(list)) continue;
    for (const rawInst of list) {
      const inst = asRecord(rawInst);
      if (!inst) continue;
      if (inst.m_refKeyboard && inst.m_refKeyboard === activeRef) {
        const url = String(inst.DisplayURL ?? inst.m_URLRequested ?? inst.URL ?? inst.m_URL ?? "").trim();
        return { matched: true, url };
      }
    }
  }
  return { matched: false, url: "" };
}

export function detectVoiceInputContext(
  binding: KeyboardBinding,
  panel?: HTMLElement,
): VoiceInputContext {
  try {
    const mgr = asRecord(binding.manager);
    const activeProps = asRecord(mgr?.m_ActiveElementProps);

    const candidateWindows = new Set<Record<string, any>>();
    const ownerWin = asRecord(mgr?.m_ownerWindow);
    if (ownerWin) candidateWindows.add(ownerWin);
    const rootWin = asRecord(binding.root?.ownerDocument?.defaultView);
    if (rootWin) candidateWindows.add(rootWin);
    const panelWin = asRecord(panel?.ownerDocument?.defaultView);
    if (panelWin) candidateWindows.add(panelWin);
    if (typeof window !== "undefined") candidateWindows.add(asRecord(window)!);
    for (const d of discoverDocuments()) {
      const w = asRecord(d.defaultView);
      if (w) candidateWindows.add(w);
    }

    const bv = findMatchingBrowserViewUrl(binding, candidateWindows);
    if (bv.matched) {
      if (bv.url && DEDICATED_SEARCH_URL_RE.test(bv.url)) {
        return "search";
      }
      return "browser";
    }

    const enterLabel = String(
      (typeof mgr?.GetEnterKeyLabel === "function" ? mgr.GetEnterKeyLabel() : undefined) ??
        activeProps?.strEnterKeyLabel ??
        "",
    ).trim();
    if (
      enterLabel &&
      (SEARCH_ENTER_LABEL_RE.test(enterLabel) || enterLabel.toLowerCase().includes("searchenterkeylabel"))
    ) {
      return "search";
    }
    const propType = String(
      activeProps?.type ?? activeProps?.inputType ?? activeProps?.strInputType ?? "",
    )
      .trim()
      .toLowerCase();
    if (propType === "search") return "search";
    if (propType === "url" || propType === "email" || propType === "tel" || propType === "number") {
      return "literal";
    }

    const editable = resolveFocusedEditableElement(binding, panel);
    if (editable) {
      const rec = asRecord(editable)!;
      const tag = String(rec.nodeName ?? rec.tagName ?? "").toUpperCase();
      const hasCeAttr =
        typeof rec.hasAttribute === "function" ? Boolean(rec.hasAttribute("contenteditable")) : false;
      const ceAttr = readAttrSafe(rec, "contenteditable").trim().toLowerCase();
      const isMultiline =
        tag === "TEXTAREA" ||
        rec.isContentEditable === true ||
        (hasCeAttr && (ceAttr === "" || ceAttr === "true" || ceAttr === "plaintext-only")) ||
        ceAttr === "true" ||
        ceAttr === "plaintext-only" ||
        readAttrSafe(rec, "aria-multiline").trim().toLowerCase() === "true";
      if (isMultiline) {
        return "prose";
      }

      const rawType = String(rec.type ?? readAttrSafe(rec, "type") ?? "").trim().toLowerCase();
      const role = readAttrSafe(rec, "role").trim().toLowerCase();
      const inputMode = String(rec.inputMode ?? readAttrSafe(rec, "inputmode") ?? "").trim().toLowerCase();
      const enterHint = String(rec.enterKeyHint ?? readAttrSafe(rec, "enterkeyhint") ?? "").trim().toLowerCase();

      if (rawType === "search" || role === "searchbox" || enterHint === "search" || inputMode === "search") {
        return "search";
      }
      try {
        if (typeof rec.closest === "function" && rec.closest('[role="search"]')) {
          return "search";
        }
      } catch {
        /* ignore */
      }

      if (
        rawType === "url" ||
        rawType === "email" ||
        rawType === "tel" ||
        rawType === "number" ||
        inputMode === "url" ||
        inputMode === "email" ||
        inputMode === "numeric" ||
        inputMode === "decimal" ||
        inputMode === "tel"
      ) {
        return "literal";
      }

      const hintBlob = [
        rec.placeholder,
        readAttrSafe(rec, "placeholder"),
        readAttrSafe(rec, "aria-label"),
        rec.name,
        readAttrSafe(rec, "name"),
        rec.id,
        readAttrSafe(rec, "id"),
        activeProps?.placeholder,
      ]
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .join(" ");

      if (hintBlob) {
        const hasProse = PROSE_EXCLUSION_RE.test(hintBlob);
        if (!hasProse && SEARCH_HINT_RE.test(hintBlob)) return "search";
        if (!hasProse && LITERAL_HINT_RE.test(hintBlob)) return "literal";
        if (hasProse) return "prose";
      }
    }

    const routeWin = ownerWin ?? rootWin;
    const loc = asRecord(routeWin?.location);
    const pathname = String(loc?.pathname ?? "").trim().toLowerCase();
    const hash = String(loc?.hash ?? "").trim().toLowerCase();
    if (
      /^\/(library\/)?search(\/|$)/i.test(pathname) ||
      /^#?\/(library\/)?search(\/|$)/i.test(hash)
    ) {
      return "search";
    }

    const isGameApiOsk = /gameapiosk/i.test(pathname) || /gameapiosk/i.test(hash);
    if (isGameApiOsk && mgr?.m_bDismissOnEnter === true) {
      const ownerBodyText = String(
        asRecord(asRecord(routeWin?.document)?.body)?.textContent ?? "",
      ).slice(0, 320);
      if (PROSE_EXCLUSION_RE.test(ownerBodyText)) return "prose";
      if (SEARCH_HINT_RE.test(ownerBodyText)) return "search";
      return "browser";
    }
  } catch {
    /* default safely to full prose punctuation */
  }
  return "prose";
}
