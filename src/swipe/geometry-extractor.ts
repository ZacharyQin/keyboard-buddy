import type { FeedbackKey } from "./feedback.ts";

export interface KeyGeometry {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SwipeGeometry {
  keys: KeyGeometry[];
  medianWidth: number;
  touchScale: number;
  rectToViewportScale: number;
}

export interface SwipeGeometryResult {
  geometry: SwipeGeometry;
  feedbackKeys: FeedbackKey[];
}

export function computeCoordinateScales(root: HTMLElement): { touchScale: number; rectToViewportScale: number } {
  const view = root.ownerDocument?.defaultView;
  if (!view || typeof view.getComputedStyle !== "function") return { touchScale: 1, rectToViewportScale: 1 };
  let cssZoom = 1;
  for (let current: HTMLElement | null = root; current; current = current.parentElement) {
    const rawZoom = parseFloat(view.getComputedStyle(current).getPropertyValue("zoom") || "1");
    if (Number.isFinite(rawZoom) && rawZoom > 0) cssZoom *= rawZoom;
  }
  if (Math.abs(cssZoom - 1) < 0.02) return { touchScale: 1, rectToViewportScale: 1 };
  const rectWidth = root.getBoundingClientRect().width;
  const offsetWidth = root.offsetWidth;
  if (offsetWidth > 0 && Math.abs(rectWidth / offsetWidth - 1) < 0.08) {
    return { touchScale: cssZoom, rectToViewportScale: cssZoom };
  }
  return { touchScale: 1, rectToViewportScale: 1 };
}

export function extractSwipeGeometry(root: HTMLElement): SwipeGeometryResult | undefined {
  const feedbackKeys: FeedbackKey[] = [];
  const keys: KeyGeometry[] = [];
  const seen = new Set<string>();
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-key]"))) {
    const key = element.getAttribute("data-key")?.toLowerCase() || "";
    if (!/^[a-z]$/.test(key) || seen.has(key)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    seen.add(key);
    const geometry = { key, x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    keys.push(geometry);
    feedbackKeys.push({ element, rect: geometry });
  }
  if (seen.size !== 26) return undefined;
  const widths = keys.map(item => item.width).sort((a, b) => a - b);
  const medianWidth = widths[Math.floor(widths.length / 2)] || 60;
  const scales = computeCoordinateScales(root);
  return {
    geometry: {
      keys,
      medianWidth,
      touchScale: scales.touchScale,
      rectToViewportScale: scales.rectToViewportScale,
    },
    feedbackKeys,
  };
}

/**
 * O(1)-fast-path live geometry check: detects SteamOS top/bottom floating jumps (e.g. y: 545 -> 345)
 * that do not change width/height and therefore do not fire ResizeObserver.
 */
export function refreshSwipeGeometryIfMoved(
  root: HTMLElement,
  current: SwipeGeometry,
  feedbackKeys?: FeedbackKey[],
): SwipeGeometryResult | undefined {
  if (feedbackKeys && feedbackKeys.length === 26) {
    const anchor = feedbackKeys[0];
    if (anchor?.element && typeof anchor.element.getBoundingClientRect === "function") {
      const r0 = anchor.element.getBoundingClientRect();
      if (r0.width <= 0 || r0.height <= 0) return undefined;
      if (
        Math.abs(r0.x - anchor.rect.x) < 0.5 &&
        Math.abs(r0.y - anchor.rect.y) < 0.5 &&
        Math.abs(r0.width - anchor.rect.width) < 0.5 &&
        Math.abs(r0.height - anchor.rect.height) < 0.5
      ) {
        return { geometry: current, feedbackKeys };
      }
      const nextKeys: KeyGeometry[] = [];
      const nextFeedback: FeedbackKey[] = [];
      for (let idx = 0; idx < feedbackKeys.length; idx++) {
        const item = feedbackKeys[idx];
        const r = item.element.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return undefined;
        const keyName =
          current.keys[idx]?.key ||
          (typeof item.element.getAttribute === "function" ? item.element.getAttribute("data-key")?.toLowerCase() : "") ||
          "";
        if (!/^[a-z]$/.test(keyName)) return undefined;
        const g: KeyGeometry = { key: keyName, x: r.x, y: r.y, width: r.width, height: r.height };
        nextKeys.push(g);
        nextFeedback.push({ element: item.element, rect: g });
      }
      const widths = nextKeys.map(k => k.width).sort((a, b) => a - b);
      const medianWidth = widths[Math.floor(widths.length / 2)] || current.medianWidth || 60;
      const scales = computeCoordinateScales(root);
      return {
        geometry: {
          keys: nextKeys,
          medianWidth,
          touchScale: scales.touchScale,
          rectToViewportScale: scales.rectToViewportScale,
        },
        feedbackKeys: nextFeedback,
      };
    }
  }
  if (typeof root?.querySelectorAll === "function") {
    return extractSwipeGeometry(root);
  }
  return { geometry: current, feedbackKeys: feedbackKeys ?? [] };
}

