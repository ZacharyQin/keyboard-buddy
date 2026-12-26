export type OskResizeCorner = "bl" | "br";

export const OSK_MIN_WIDTH_PCT = 44;
export const OSK_MAX_WIDTH_PCT = 100;
export const OSK_MIN_KEY_HEIGHT_PX = 30;
export const OSK_MAX_KEY_HEIGHT_PX = 54;

export interface CornerResizeStepInput {
  corner: OskResizeCorner;
  viewportWidth: number;
  viewportHeight: number;
  startLeft: number;
  startBodyTop: number;
  startWidth: number;
  startWidthPct: number;
  startKeyHeightPx: number;
  dx: number;
  dy: number;
  keyGapPx?: number;
  compactLayout?: boolean;
  panelPadPx?: number;
  edgeMarginPx?: number;
  topSafeBodyY?: number;
}

export interface CornerResizeStepResult {
  widthPct: number;
  scale: number;
  keyHeightPx: number;
  targetWidth: number;
  keysBodyHeight: number;
  left: number;
  bodyTop: number;
  customX: number;
  customY: number;
  anchor: "custom";
  layoutPreset: "custom";
}

export function estimateOskKeysBodyHeight(
  keyHeightPx: number,
  keyGapPx = 3,
  compactLayout = false,
  panelPadPx = 5,
): number {
  const kh = Math.max(OSK_MIN_KEY_HEIGHT_PX, Math.min(OSK_MAX_KEY_HEIGHT_PX, Math.round(keyHeightPx)));
  const row0 = compactLayout ? Math.round(kh * 0.96) : kh;
  return Math.round(panelPadPx * 2 + (row0 + keyGapPx) + 4 * (kh + keyGapPx));
}

function widthFromPct(vw: number, pct: number, maxAllowedW: number): number {
  return Math.round(Math.min(maxAllowedW, Math.max(320, (vw * pct) / 100)));
}

/**
 * Pure opposite-corner-anchored floating keyboard resize solver:
 * - `corner === "br"`: anchors top-left `(startLeft, startBodyTop)` while pulling right & bottom edges.
 * - `corner === "bl"`: anchors top-right `(startLeft + startWidth, startBodyTop)` while pulling left & bottom edges.
 * Back-solves normalized `(customX, customY)` matching `computeFloatingPlacement` so release causes 0px jump.
 */
export function computeCornerResizeStep(input: CornerResizeStepInput): CornerResizeStepResult {
  const vw = Math.max(320, input.viewportWidth || 854);
  const vh = Math.max(240, input.viewportHeight || 534);
  const margin = input.edgeMarginPx ?? 8;
  const keyGap = input.keyGapPx ?? 3;
  const compact = Boolean(input.compactLayout);
  const panelPad = input.panelPadPx ?? 5;
  const topSafeY = input.topSafeBodyY ?? (vh >= 480 ? Math.max(margin, 44) : Math.max(margin, 8));

  const maxAllowedW = Math.max(260, vw - margin * 2);
  const minW = widthFromPct(vw, OSK_MIN_WIDTH_PCT, maxAllowedW);
  const startRight = input.startLeft + input.startWidth;

  let widthPct: number;
  let nextLeft: number;

  if (input.corner === "br") {
    const maxWFromLeft = Math.max(minW, vw - margin - input.startLeft);
    const desiredW = Math.max(minW, Math.min(Math.min(maxAllowedW, maxWFromLeft), input.startWidth + input.dx));
    if (desiredW >= maxAllowedW - 0.5 && input.startLeft <= margin + 1 && input.dx > 4) {
      widthPct = OSK_MAX_WIDTH_PCT;
    } else {
      widthPct = Math.max(OSK_MIN_WIDTH_PCT, Math.min(OSK_MAX_WIDTH_PCT, Math.round((desiredW / vw) * 100)));
    }
    while (widthPct > OSK_MIN_WIDTH_PCT && input.startLeft + widthFromPct(vw, widthPct, maxAllowedW) > vw - margin + 0.5) {
      widthPct -= 1;
    }
    const tw = widthFromPct(vw, widthPct, maxAllowedW);
    const minX = Math.min(margin, Math.max(0, (vw - tw) * 0.5));
    const maxX = Math.max(minX, vw - tw - margin);
    nextLeft = Math.round(Math.max(minX, Math.min(maxX, input.startLeft)));
  } else {
    const maxWFromRight = Math.max(minW, startRight - margin);
    const desiredW = Math.max(minW, Math.min(Math.min(maxAllowedW, maxWFromRight), input.startWidth - input.dx));
    if (desiredW >= maxAllowedW - 0.5 && startRight >= vw - margin - 1 && input.dx < -4) {
      widthPct = OSK_MAX_WIDTH_PCT;
    } else {
      widthPct = Math.max(OSK_MIN_WIDTH_PCT, Math.min(OSK_MAX_WIDTH_PCT, Math.round((desiredW / vw) * 100)));
    }
    while (widthPct > OSK_MIN_WIDTH_PCT && startRight - widthFromPct(vw, widthPct, maxAllowedW) < margin - 0.5) {
      widthPct -= 1;
    }
    const tw = widthFromPct(vw, widthPct, maxAllowedW);
    const minX = Math.min(margin, Math.max(0, (vw - tw) * 0.5));
    const maxX = Math.max(minX, vw - tw - margin);
    nextLeft = Math.round(Math.max(minX, Math.min(maxX, startRight - tw)));
  }

  const targetWidth = widthFromPct(vw, widthPct, maxAllowedW);
  const rowSlope = compact ? 4.96 : 5.0;
  let keyHeightPx = Math.max(
    OSK_MIN_KEY_HEIGHT_PX,
    Math.min(OSK_MAX_KEY_HEIGHT_PX, Math.round(input.startKeyHeightPx + input.dy / rowSlope)),
  );
  while (
    keyHeightPx > OSK_MIN_KEY_HEIGHT_PX &&
    input.startBodyTop + estimateOskKeysBodyHeight(keyHeightPx, keyGap, compact, panelPad) > vh - margin
  ) {
    keyHeightPx -= 1;
  }

  const keysBodyHeight = estimateOskKeysBodyHeight(keyHeightPx, keyGap, compact, panelPad);
  const minX = Math.min(margin, Math.max(0, (vw - targetWidth) * 0.5));
  const maxX = Math.max(minX, vw - targetWidth - margin);
  const bodyMinY = Math.min(topSafeY, Math.max(0, vh - keysBodyHeight - margin));
  const bodyMaxY = Math.max(bodyMinY, vh - keysBodyHeight - margin);
  const bodyTop = Math.round(Math.max(bodyMinY, Math.min(bodyMaxY, input.startBodyTop)));

  const customX =
    maxX <= minX ? 0.5 : Number(Math.max(0, Math.min(1, (nextLeft - minX) / Math.max(1, maxX - minX))).toFixed(4));
  const customY =
    bodyMaxY <= bodyMinY
      ? 0.96
      : Number(Math.max(0, Math.min(1, (bodyTop - bodyMinY) / Math.max(1, bodyMaxY - bodyMinY))).toFixed(4));

  return {
    widthPct,
    scale: Number((widthPct / 100).toFixed(2)),
    keyHeightPx,
    targetWidth,
    keysBodyHeight,
    left: nextLeft,
    bodyTop,
    customX,
    customY,
    anchor: "custom",
    layoutPreset: "custom",
  };
}
