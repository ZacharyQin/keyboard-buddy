import type { AppearanceConfig } from "../types.ts";
import { nowMs, stampKeyboardStructure, toggleAttr } from "./dom-stamper.ts";

export function collapseOskImeExpanded(panel: HTMLElement | undefined): void {
  if (!panel) return;
  toggleAttr(panel, "data-kb-ime-expanded", false);
  const btn =
    typeof panel.querySelector === "function"
      ? panel.querySelector<HTMLElement>(".kb-osk-ime-expand-btn")
      : null;
  if (btn) {
    toggleAttr(btn, "data-kb-expanded", false);
  }
  const imeRow =
    typeof panel.querySelector === "function"
      ? panel.querySelector<HTMLElement>(".Row_IME")
      : null;
  if (imeRow) {
    imeRow.scrollLeft = 0;
    imeRow.scrollTop = 0;
  }
}

export function measureOskImeExtraHeight(panel: HTMLElement, cfg: AppearanceConfig): number {
    const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
    if (!imeRow) return 0;
    if (panel.getAttribute("data-kb-ime-expanded") === "1") {
      const hasAux = panel.getAttribute("data-kb-ime-has-aux") === "1";
      const effKeyH = cfg.floating ? cfg.keyHeightPx : 44;
      const rowH = Math.max(25, Math.min(33, Math.round(effKeyH * 0.66)));
      const gap = cfg.keyGapPx || 4;
      const bottomGap = cfg.floating ? 5 : 3;
      return Math.round(rowH + gap + bottomGap + (hasAux ? 15 : 0));
    }
    const h = imeRow.offsetHeight || 0;
    if (h <= 0) return 0;
    const win = panel.ownerDocument?.defaultView;
    const cs = win ? win.getComputedStyle(imeRow) : undefined;
    const mt = cs ? parseFloat(cs.marginTop || "0") || 0 : 0;
    const mb = cs ? parseFloat(cs.marginBottom || "0") || 0 : 5;
    return Math.round(h + mt + mb);
  }

export function mountOskImeChrome(doc: Document, panel: HTMLElement, imeCleanups: Map<HTMLElement, () => void>): void {
    let chrome = panel.querySelector<HTMLElement>(':scope > .kb-osk-ime-chrome[data-kb-injected="ime-chrome"]');
    if (chrome) return;

    chrome = doc.createElement("div");
    chrome.className = "kb-osk-ime-chrome";
    chrome.setAttribute("data-kb-injected", "ime-chrome");

    const lip = doc.createElement("div");
    lip.className = "kb-osk-ime-preedit-lip";
    lip.setAttribute("aria-hidden", "true");

    const btn = doc.createElement("div");
    btn.className = "kb-osk-ime-expand-btn";
    btn.setAttribute("role", "button");
    btn.setAttribute("aria-label", "Toggle candidate sheet");

    const svgNs = "http://www.w3.org/2000/svg";
    const svg = doc.createElementNS(svgNs, "svg");
    svg.setAttribute("class", "kb-osk-ime-chevron");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    const pathEl = doc.createElementNS(svgNs, "path");
    pathEl.setAttribute("d", "M4.2 6.2L8 10L11.8 6.2");
    pathEl.setAttribute("stroke", "currentColor");
    pathEl.setAttribute("stroke-width", "1.9");
    pathEl.setAttribute("stroke-linecap", "round");
    pathEl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pathEl);
    btn.appendChild(svg);

    chrome.append(lip, btn);
    panel.appendChild(chrome);

    let lastToggleAt = 0;
    const toggleExpand = (ev: Event) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      const tNow = nowMs();
      if (tNow - lastToggleAt < 90) return;
      lastToggleAt = tNow;
      const next = panel.getAttribute("data-kb-ime-expanded") !== "1";
      toggleAttr(panel, "data-kb-ime-expanded", next);
      toggleAttr(btn, "data-kb-expanded", next);
      const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
      if (imeRow) {
        imeRow.scrollLeft = 0;
        imeRow.scrollTop = 0;
      }
    };
    const preventFocus = (ev: Event) => {
      ev.preventDefault?.();
      ev.stopPropagation?.();
    };

    btn.addEventListener("mousedown", preventFocus, true);
    btn.addEventListener("touchstart", preventFocus, { capture: true, passive: false });
    btn.addEventListener("click", toggleExpand, true);
    btn.addEventListener("touchend", toggleExpand, { capture: true, passive: false });
    btn.addEventListener("vgp_onbuttonup", toggleExpand as EventListener);

    // Touch horizontal scroll on 1-row .Row_IME + auto-collapse expanded sheet on word candidate tap/click
    let touchScroll: { startX: number; startScroll: number; moved: boolean } | undefined;
    const onPanelTouchStart = (ev: TouchEvent) => {
      if (panel.getAttribute("data-kb-ime-expanded") === "1" || ev.touches.length !== 1) {
        touchScroll = undefined;
        return;
      }
      const target = ev.target as HTMLElement | null;
      const imeRow = target?.closest?.(".Row_IME") as HTMLElement | null;
      if (!imeRow || !panel.contains(imeRow)) {
        touchScroll = undefined;
        return;
      }
      touchScroll = {
        startX: ev.touches[0].clientX,
        startScroll: imeRow.scrollLeft,
        moved: false,
      };
    };
    const onPanelTouchMove = (ev: TouchEvent) => {
      if (!touchScroll || ev.touches.length !== 1) return;
      const imeRow = panel.querySelector<HTMLElement>(".Row_IME");
      if (!imeRow) return;
      const dx = ev.touches[0].clientX - touchScroll.startX;
      if (!touchScroll.moved && Math.abs(dx) >= 6) {
        touchScroll.moved = true;
      }
      if (touchScroll.moved) {
        imeRow.scrollLeft = touchScroll.startScroll - dx;
        ev.stopPropagation();
      }
    };
    const onPanelClickCapture = (ev: Event) => {
      if (touchScroll?.moved) {
        touchScroll = undefined;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        return;
      }
      touchScroll = undefined;
      if (panel.getAttribute("data-kb-ime-expanded") === "1") {
        const target = ev.target as HTMLElement | null;
        const cell = target?.closest?.('[data-kb-ime-cell="1"]');
        if (cell && panel.contains(cell)) {
          queueMicrotask(() => {
            collapseOskImeExpanded(panel);
          });
        }
      }
    };
    const onPanelVgpUp = (ev: Event) => {
      if (panel.getAttribute("data-kb-ime-expanded") === "1") {
        const target = ev.target as HTMLElement | null;
        const cell = target?.closest?.('[data-kb-ime-cell="1"]');
        if (cell && panel.contains(cell)) {
          queueMicrotask(() => {
            collapseOskImeExpanded(panel);
          });
        }
      }
    };

    panel.addEventListener("touchstart", onPanelTouchStart, { capture: true, passive: true });
    panel.addEventListener("touchmove", onPanelTouchMove, { capture: true, passive: true });
    panel.addEventListener("click", onPanelClickCapture, true);
    panel.addEventListener("vgp_onbuttonup", onPanelVgpUp, false);

    stampKeyboardStructure(panel);

    imeCleanups.set(panel, () => {
      btn.removeEventListener("mousedown", preventFocus, true);
      btn.removeEventListener("touchstart", preventFocus, true);
      btn.removeEventListener("click", toggleExpand, true);
      btn.removeEventListener("touchend", toggleExpand, true);
      btn.removeEventListener("vgp_onbuttonup", toggleExpand as EventListener);
      panel.removeEventListener("touchstart", onPanelTouchStart, true);
      panel.removeEventListener("touchmove", onPanelTouchMove, true);
      panel.removeEventListener("click", onPanelClickCapture, true);
      panel.removeEventListener("vgp_onbuttonup", onPanelVgpUp, false);
    });
  }

