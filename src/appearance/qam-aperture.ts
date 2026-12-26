export interface ApertureBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  radiusPx?: number;
}

export interface DisjointQamSlab {
  left: number;
  top: number;
  right: number;
  bottom: number;
  rTL: number;
  rTR: number;
  rBR: number;
  rBL: number;
}

export interface QamFloatingOverlayInput {
  qamBounds: { left: number; top: number; width: number; height: number };
  qamViewportWidth: number;
  qamViewportHeight: number;
  /** Boxes to uncover & pass pointer/touch input through in spDoc coordinates (panel, dragbar, extended popup). */
  apertureBoxesInSp: ApertureBox[];
  /** Persistent body boxes in spDoc coordinates used for input-occlusion lift (panel + dragbar, excluding transient popups). */
  occlusionBoxesInSp?: ApertureBox[];
  /** Focused input/textarea rest bounding box in spDoc coordinates (with current --kb-qam-lift removed). */
  restInputBoxInSp?: ApertureBox;
  /** While actively dragging .kb-osk-dragbar, expand pass-through hit region to full QAM viewport so fast drags never drop frames. */
  dragging?: boolean;
}

export interface QamFloatingOverlayPlan {
  liftPx: number;
  liftCss: string;
  clipPathCss: string;
  slabsInQam: DisjointQamSlab[];
  passthroughBoxesInQam: ApertureBox[];
}

interface ClampedLocalBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  clippedLeft: boolean;
  clippedTop: boolean;
  clippedRight: boolean;
  clippedBottom: boolean;
  radiusPx: number;
}

export function decomposeDisjointQamSlabs(
  boxesInSp: ApertureBox[],
  qamOffsetLeft: number,
  qamOffsetTop: number,
  qamViewportWidth: number,
  qamViewportHeight: number,
): DisjointQamSlab[] {
  const W = Math.max(0, Math.round(qamViewportWidth));
  const H = Math.max(0, Math.round(qamViewportHeight));
  if (W <= 0 || H <= 0 || boxesInSp.length === 0) return [];

  const localBoxes: ClampedLocalBox[] = [];
  for (const b of boxesInSp) {
    if (!(b.right > b.left && b.bottom > b.top)) continue;
    const rawL = Math.floor(b.left - qamOffsetLeft);
    const rawT = Math.floor(b.top - qamOffsetTop);
    const rawR = Math.ceil(b.right - qamOffsetLeft);
    const rawB = Math.ceil(b.bottom - qamOffsetTop);
    const left = Math.max(0, Math.min(W, rawL));
    const top = Math.max(0, Math.min(H, rawT));
    const right = Math.max(0, Math.min(W, rawR));
    const bottom = Math.max(0, Math.min(H, rawB));
    if (right > left && bottom > top) {
      localBoxes.push({
        left,
        top,
        right,
        bottom,
        clippedLeft: rawL < 0,
        clippedTop: rawT < 0,
        clippedRight: rawR > W,
        clippedBottom: rawB > H,
        radiusPx: Math.max(0, Math.round(b.radiusPx ?? 0)),
      });
    }
  }
  if (localBoxes.length === 0) return [];

  const ys = Array.from(new Set(localBoxes.flatMap((b) => [b.top, b.bottom]))).sort((a, b) => a - b);

  interface RawBandInterval {
    left: number;
    right: number;
    clippedLeft: boolean;
    clippedRight: boolean;
    clippedTop: boolean;
    clippedBottom: boolean;
    radiusPx: number;
  }

  const bands: Array<{ y0: number; y1: number; spans: RawBandInterval[] }> = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const y0 = ys[i];
    const y1 = ys[i + 1];
    if (y1 <= y0) continue;
    const covering = localBoxes
      .filter((b) => b.top <= y0 && b.bottom >= y1)
      .sort((a, b) => a.left - b.left || a.right - b.right);
    if (covering.length === 0) continue;

    const merged: RawBandInterval[] = [];
    for (const c of covering) {
      const span: RawBandInterval = {
        left: c.left,
        right: c.right,
        clippedLeft: c.left === 0 && c.clippedLeft,
        clippedRight: c.right === W && c.clippedRight,
        clippedTop: y0 === 0 && c.clippedTop,
        clippedBottom: y1 === H && c.clippedBottom,
        radiusPx: c.radiusPx,
      };
      const last = merged[merged.length - 1];
      if (last && span.left <= last.right) {
        if (span.right > last.right) {
          last.right = span.right;
          last.clippedRight = span.clippedRight;
        }
        last.clippedTop = last.clippedTop || span.clippedTop;
        last.clippedBottom = last.clippedBottom || span.clippedBottom;
        last.radiusPx = Math.max(last.radiusPx, span.radiusPx);
      } else {
        merged.push(span);
      }
    }

    const prevBand = bands[bands.length - 1];
    const sameAsPrev =
      prevBand &&
      prevBand.y1 === y0 &&
      prevBand.spans.length === merged.length &&
      prevBand.spans.every(
        (s, idx) =>
          s.left === merged[idx].left &&
          s.right === merged[idx].right &&
          s.radiusPx === merged[idx].radiusPx,
      );
    if (sameAsPrev && prevBand) {
      prevBand.y1 = y1;
      prevBand.spans.forEach((s, idx) => {
        s.clippedBottom = merged[idx].clippedBottom;
      });
    } else {
      bands.push({ y0, y1, spans: merged });
    }
  }

  const rawSlabs: Array<RawBandInterval & { top: number; bottom: number }> = [];
  for (const band of bands) {
    for (const sp of band.spans) {
      rawSlabs.push({
        ...sp,
        top: band.y0,
        bottom: band.y1,
      });
    }
  }

  const touchesEdgeSegment = (y: number, segL: number, segR: number, excludeIdx: number): boolean =>
    rawSlabs.some(
      (other, idx) =>
        idx !== excludeIdx &&
        (other.top === y || other.bottom === y) &&
        other.right > segL &&
        other.left < segR,
    );

  return rawSlabs.map((s, idx) => {
    const maxR = Math.max(
      0,
      Math.floor(Math.min(s.radiusPx, (s.right - s.left) * 0.5, (s.bottom - s.top) * 0.5)),
    );
    const rTL =
      maxR > 0 && !s.clippedTop && !s.clippedLeft && !touchesEdgeSegment(s.top, s.left, s.left + maxR, idx)
        ? maxR
        : 0;
    const rTR =
      maxR > 0 && !s.clippedTop && !s.clippedRight && !touchesEdgeSegment(s.top, s.right - maxR, s.right, idx)
        ? maxR
        : 0;
    const rBL =
      maxR > 0 && !s.clippedBottom && !s.clippedLeft && !touchesEdgeSegment(s.bottom, s.left, s.left + maxR, idx)
        ? maxR
        : 0;
    const rBR =
      maxR > 0 && !s.clippedBottom && !s.clippedRight && !touchesEdgeSegment(s.bottom, s.right - maxR, s.right, idx)
        ? maxR
        : 0;
    return {
      left: s.left,
      top: s.top,
      right: s.right,
      bottom: s.bottom,
      rTL,
      rTR,
      rBR,
      rBL,
    };
  });
}

function formatCcwSlabSubpath(s: DisjointQamSlab): string {
  const { left: x1, top: y1, right: x2, bottom: y2, rTL, rTR, rBR, rBL } = s;
  const parts: string[] = [`M ${x1} ${y1 + rTL}`];
  parts.push(`V ${y2 - rBL}`);
  if (rBL > 0) parts.push(`A ${rBL} ${rBL} 0 0 0 ${x1 + rBL} ${y2}`);
  parts.push(`H ${x2 - rBR}`);
  if (rBR > 0) parts.push(`A ${rBR} ${rBR} 0 0 0 ${x2} ${y2 - rBR}`);
  parts.push(`V ${y1 + rTR}`);
  if (rTR > 0) parts.push(`A ${rTR} ${rTR} 0 0 0 ${x2 - rTR} ${y1}`);
  parts.push(`H ${x1 + rTL}`);
  if (rTL > 0) parts.push(`A ${rTL} ${rTL} 0 0 0 ${x1} ${y1 + rTL}`);
  parts.push("Z");
  return parts.join(" ");
}

/**
 * Builds a CSS `path("...")` using clockwise outer viewport (+1 winding) and
 * counter-clockwise disjoint cutout slabs (-1 winding) so Blink/Skia carves an exact
 * alpha=0 window through QuickAccess_uid2 without ever calling SetWindowStackingOrder(2).
 */
export function buildQamApertureClipPath(
  qamViewportWidth: number,
  qamViewportHeight: number,
  slabs: DisjointQamSlab[],
): string {
  const W = Math.max(0, Math.round(qamViewportWidth));
  const H = Math.max(0, Math.round(qamViewportHeight));
  if (W <= 0 || H <= 0 || slabs.length === 0) return "none";
  const outerCw = `M 0 0 H ${W} V ${H} H 0 Z`;
  const holesCcw = slabs.map(formatCcwSlabSubpath).join(" ");
  return `path("${outerCw} ${holesCcw}")`;
}

export function computeQamFloatingOverlayPlan(input: QamFloatingOverlayInput): QamFloatingOverlayPlan {
  const W = Math.max(0, Math.round(input.qamViewportWidth));
  const H = Math.max(0, Math.round(input.qamViewportHeight));
  const slabsInQam = decomposeDisjointQamSlabs(
    input.apertureBoxesInSp,
    input.qamBounds.left,
    input.qamBounds.top,
    W,
    H,
  );
  const clipPathCss = buildQamApertureClipPath(W, H, slabsInQam);

  let liftPx = 0;
  const occBoxes = (input.occlusionBoxesInSp ?? input.apertureBoxesInSp).filter(
    (b) => b.right > b.left && b.bottom > b.top,
  );
  const restIn = input.restInputBoxInSp;
  if (occBoxes.length > 0 && restIn && restIn.right - restIn.left > 8 && restIn.bottom - restIn.top > 8) {
    let occLeft = Infinity;
    let occTop = Infinity;
    let occRight = -Infinity;
    let occBottom = -Infinity;
    for (const b of occBoxes) {
      if (b.left < occLeft) occLeft = b.left;
      if (b.top < occTop) occTop = b.top;
      if (b.right > occRight) occRight = b.right;
      if (b.bottom > occBottom) occBottom = b.bottom;
    }
    const xOverlap = occRight > restIn.left - 6 && occLeft < restIn.right + 6;
    const yOverlap = occBottom > restIn.top - 6 && occTop < restIn.bottom + 8;
    if (xOverlap && yOverlap) {
      const qamHeight = input.qamBounds.height > 100 ? input.qamBounds.height : H || 454;
      liftPx = Math.round(Math.min(qamHeight * 0.56, Math.max(0, restIn.bottom - occTop + 10)));
    }
  }

  const passthroughBoxesInQam: ApertureBox[] =
    input.dragging && W > 0 && H > 0 && slabsInQam.length > 0
      ? [{ left: 0, top: 0, right: W, bottom: H }]
      : slabsInQam.map((s) => ({
          left: s.left,
          top: s.top,
          right: s.right,
          bottom: s.bottom,
        }));

  return {
    liftPx,
    liftCss: liftPx > 0 ? `-${liftPx}px` : "0px",
    clipPathCss,
    slabsInQam,
    passthroughBoxesInQam,
  };
}
