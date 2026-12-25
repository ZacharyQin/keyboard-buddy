import { clamp, TRACKPAD_HALF_SPAN_RATIO, type KeyboardBinding } from "./fiber-probe.ts";

/**
 * Width-adaptive single-trackpad coverage ratio (`0.55 .. 1.0`):
 * - Full-width keyboard (`widthRatio = 1.00`): `0.55` per pad (`10%` center overlap, exact stock SteamOS).
 * - Intermediate floating (`widthRatio = 0.76`): `~0.7632` per pad (`~52.6%` overlap, preserving constant physical thumb reach).
 * - Narrow/phone-compact (`widthRatio <= 0.60`, e.g. `54%`): `1.00` per pad (`100%` full-keyboard overlap),
 *   so either single trackpad alone covers `0%..100%` (`q` -> `p` / `Backspace`) for one-pad swiping identical to finger touch.
 */

/** Steam Deck physical capacitive trackpad dimensions: 32.5 mm × 32.5 mm square (`raw ∈ [-1, 1]` => `16.25 mm` half-span). */
export const STEAM_DECK_PAD_SIZE_MM = 32.5;
export const STEAM_DECK_PAD_HALF_MM = 16.25;

export interface TrackpadDirectConfig {
  enabled: boolean;
  scaleX: number;       // default 1.65 (1.00 .. 2.40): central ~19.7 mm covers 100% keyboard width
  scaleY: number;       // default 1.55 (1.00 .. 2.20): balanced vertical row reach (~21.0 mm) matching horizontal feel
  thumbBias: number;    // default 0.06 (-0.18 .. +0.18): outward anatomical thumb-grip neutral center shift
  spanRatio?: number;   // 0.55 .. 1.00: scales outward bias smoothly for single-pad full-coverage mode
  smoothing?: boolean;  // default true: CHI 2012 1-Euro adaptive jitter filter (burst-resilient)
}

export interface TrackpadVerticalAnchor {
  panelTop: number;
  panelHeight: number;
  keysZoneTop: number;
}

export interface TrackpadDirectStepResult {
  outRawX: number;
  outRawY: number;
  normX: number;
  normY: number;
}

/**
 * Anchors trackpad vertical coordinate space `[−1, +1]` strictly to the stationary 5-row key body
 * `[keysZoneTop .. panelTop + panelHeight]` so mounting or unmounting `.Row_IME` (`imeOffset = keysZoneTop - panelTop`)
 * shifts the cursor on `Row_0 .. Row_4` by **0.000 px**, while pushing the thumb into the upper trackpad headroom
 * (`unclampedKeyNormY > +1.0`) smoothly glides upward across `.Row_IME` (`[panelTop .. keysZoneTop]`).
 */
export function computeImeInvariantTrackpadY(params: {
  unclampedKeyNormY: number;
  effectiveScaleY: number;
  panelTop: number;
  panelHeight: number;
  keysZoneTop: number;
  downstreamScale?: number;
}): { screenY: number; outRawY: number; panelNormY: number } {
  const { unclampedKeyNormY, effectiveScaleY, panelTop, panelHeight, keysZoneTop } = params;
  const effDown =
    Number.isFinite(params.downstreamScale) && (params.downstreamScale as number) > 0.2
      ? (params.downstreamScale as number)
      : 1.25;
  const safePanelH = Math.max(1, panelHeight);
  const imeOffset = clamp(keysZoneTop - panelTop, 0, Math.max(0, safePanelH - 40));
  const keysZoneH = Math.max(40, safePanelH - imeOffset);

  if (imeOffset <= 0.5) {
    const clampedNorm = clamp(unclampedKeyNormY, -1, 1);
    const screenY = panelTop + 0.5 * (1 - clampedNorm) * safePanelH;
    return {
      screenY,
      panelNormY: clampedNorm,
      outRawY: clamp(clampedNorm / effDown, -1, 1),
    };
  }

  let screenY: number;
  if (unclampedKeyNormY <= 1.0) {
    const clampedKeyNorm = clamp(unclampedKeyNormY, -1, 1);
    screenY = keysZoneTop + 0.5 * (1 - clampedKeyNorm) * keysZoneH;
  } else {
    const upperHeadroom = clamp(Math.max(1.0, effectiveScaleY) * 0.94 - 1.0, 0.16, 0.44);
    const overFrac = clamp((unclampedKeyNormY - 1.0) / upperHeadroom, 0, 1);
    screenY = keysZoneTop - overFrac * imeOffset;
  }

  const tyPanel = clamp((screenY - panelTop) / safePanelH, 0, 1);
  const panelNormY = 1 - 2 * tyPanel;
  const outRawY = clamp(panelNormY / effDown, -1, 1);
  return { screenY, outRawY, panelNormY };
}

function lowPassAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1.0 / (2.0 * Math.PI * Math.max(0.1, cutoffHz));
  return 1.0 / (1.0 + tau / Math.max(0.0005, dtSec));
}

class OneEuroAxis {
  private initialized = false;
  private xHat = 0;
  private dxHat = 0;

  reset(): void {
    this.initialized = false;
    this.xHat = 0;
    this.dxHat = 0;
  }

  filter(x: number, dtSec: number, minCutoffHz = 5.2, beta = 11.0, dCutoffHz = 2.4): number {
    if (!this.initialized) {
      this.initialized = true;
      this.xHat = x;
      this.dxHat = 0;
      return x;
    }
    const dx = (x - this.xHat) / dtSec;
    const aD = lowPassAlpha(dCutoffHz, dtSec);
    this.dxHat = aD * dx + (1 - aD) * this.dxHat;
    const cutoff = minCutoffHz + beta * Math.abs(this.dxHat);
    const aX = lowPassAlpha(cutoff, dtSec);
    this.xHat = aX * x + (1 - aX) * this.xHat;
    return this.xHat;
  }
}

interface DirectHandState {
  active: boolean;
  lastWallMs: number;
  synthTimeMs: number;
  filterX: OneEuroAxis;
  filterY: OneEuroAxis;
  history: Array<{ atMs: number; outRawX: number; outRawY: number; normX: number; normY: number }>;
}

/**
 * 100% Drift-Free Absolute Sweet-Spot Mapper + IPC-Burst-Safe 1-Euro Filter ("指哪打哪 / 直来直打"):
 * - Strict positional bijection: every physical spot `(rawX, rawY)` on the 32.5 mm pad ALWAYS maps to the exact same key
 *   with ZERO velocity-integrated origin drift across long multi-syllable swipes and ZERO sudden velocity-knee lurches.
 * - Reconstructs monotonic sub-frame sample intervals (`3 ms`) when Steam's C++ IPC delivers 5-6 hardware samples in a
 *   single `0 ms` burst every `15 ms`.
 * - Provides a `35 ms` pre-click anti-slip lookback anchor so physical trackpad click pressure never rolls the cursor
 *   onto an adjacent narrow keycap.
 */
export class TrackpadDirectMapper {
  private readonly hands: Record<"left" | "right", DirectHandState> = {
    left: {
      active: false,
      lastWallMs: 0,
      synthTimeMs: 0,
      filterX: new OneEuroAxis(),
      filterY: new OneEuroAxis(),
      history: [],
    },
    right: {
      active: false,
      lastWallMs: 0,
      synthTimeMs: 0,
      filterX: new OneEuroAxis(),
      filterY: new OneEuroAxis(),
      history: [],
    },
  };

  reset(hand?: "left" | "right"): void {
    const targets: Array<"left" | "right"> = hand ? [hand] : ["left", "right"];
    for (const h of targets) {
      const st = this.hands[h];
      st.active = false;
      st.lastWallMs = 0;
      st.synthTimeMs = 0;
      st.filterX.reset();
      st.filterY.reset();
      st.history.length = 0;
    }
  }

  transform(
    hand: "left" | "right",
    rawX: number,
    rawY: number,
    nowMs: number,
    config: TrackpadDirectConfig,
    downstreamScale = 1.25,
    verticalAnchor?: TrackpadVerticalAnchor,
  ): TrackpadDirectStepResult {
    const effDown = Number.isFinite(downstreamScale) && downstreamScale > 0.2 ? downstreamScale : 1.25;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      return { outRawX: 0, outRawY: 0, normX: 0, normY: 0 };
    }
    const hasImeAnchor = Boolean(
      verticalAnchor &&
        verticalAnchor.panelHeight > 40 &&
        verticalAnchor.keysZoneTop - verticalAnchor.panelTop > 0.5,
    );

    if (!config.enabled) {
      this.reset(hand);
      const nx = clamp(rawX * effDown, -1, 1);
      const unclampedKeyNormY = rawY * effDown;
      if (hasImeAnchor && verticalAnchor) {
        const ya = computeImeInvariantTrackpadY({
          unclampedKeyNormY,
          effectiveScaleY: effDown,
          panelTop: verticalAnchor.panelTop,
          panelHeight: verticalAnchor.panelHeight,
          keysZoneTop: verticalAnchor.keysZoneTop,
          downstreamScale: effDown,
        });
        return { outRawX: rawX, outRawY: ya.outRawY, normX: nx, normY: ya.panelNormY };
      }
      const ny = clamp(unclampedKeyNormY, -1, 1);
      return { outRawX: rawX, outRawY: rawY, normX: nx, normY: ny };
    }

    const sx = clamp(Number.isFinite(config.scaleX) ? config.scaleX : 1.65, 1.0, 2.5);
    const sy = clamp(Number.isFinite(config.scaleY) ? config.scaleY : 1.55, 1.0, 2.4);
    const rawBias = clamp(Number.isFinite(config.thumbBias) ? config.thumbBias : 0.06, -0.22, 0.22);
    const span = clamp(Number.isFinite(config.spanRatio) ? config.spanRatio! : 1.0, 0.55, 1.0);
    // Outward grip center bias applies at full strength in single-pad narrow mode (`span >= 0.82`),
    // tapering smoothly to 0 in stock full-width split-half mode (`span == 0.55`).
    const biasWeight = clamp((span - 0.55) / 0.27, 0, 1);
    const centerShiftX = (hand === "right" ? 1 : -1) * rawBias * biasWeight;

    const targetNormX = clamp((rawX - centerShiftX) * sx, -1, 1);
    // Allow smooth upper headroom (> +1.0) when .Row_IME is active, clamping cleanly to [-1, 1] otherwise
    const maxNormY = hasImeAnchor ? 1.55 : 1.0;
    const targetNormY = clamp(rawY * sy, -1, maxNormY);

    const resolveAnchoredY = (unclampedNy: number): { outRawY: number; normY: number } => {
      if (hasImeAnchor && verticalAnchor) {
        const ya = computeImeInvariantTrackpadY({
          unclampedKeyNormY: unclampedNy,
          effectiveScaleY: sy,
          panelTop: verticalAnchor.panelTop,
          panelHeight: verticalAnchor.panelHeight,
          keysZoneTop: verticalAnchor.keysZoneTop,
          downstreamScale: effDown,
        });
        return { outRawY: ya.outRawY, normY: ya.panelNormY };
      }
      const cNy = clamp(unclampedNy, -1, 1);
      return { outRawY: clamp(cNy / effDown, -1, 1), normY: cNy };
    };

    const st = this.hands[hand];
    const wallGap = nowMs - st.lastWallMs;
    if (!st.active || !Number.isFinite(wallGap) || wallGap < 0 || wallGap > 95) {
      st.active = true;
      st.lastWallMs = nowMs;
      st.synthTimeMs = nowMs;
      st.filterX.reset();
      st.filterY.reset();
      st.history.length = 0;
      const fx = st.filterX.filter(targetNormX, 0.008);
      const fy = st.filterY.filter(targetNormY, 0.008);
      const ay = resolveAnchoredY(fy);
      const res: TrackpadDirectStepResult = {
        outRawX: clamp(fx / effDown, -1, 1),
        outRawY: ay.outRawY,
        normX: fx,
        normY: ay.normY,
      };
      st.history.push({ atMs: nowMs, ...res });
      return res;
    }

    // Reconstruct uniform ~3ms hardware cadence across batched 0ms IPC bursts!
    let effDtMs: number;
    if (wallGap < 2.5) {
      effDtMs = 3.0;
      st.synthTimeMs += 3.0;
    } else {
      effDtMs = Math.min(28.0, Math.max(3.0, nowMs - st.synthTimeMs));
      st.synthTimeMs = nowMs;
    }
    st.lastWallMs = nowMs;

    const useFilter = config.smoothing !== false;
    const dtSec = effDtMs * 0.001;
    const normX = useFilter ? clamp(st.filterX.filter(targetNormX, dtSec), -1, 1) : targetNormX;
    const filteredY = useFilter ? clamp(st.filterY.filter(targetNormY, dtSec), -1, maxNormY) : targetNormY;
    const ay = resolveAnchoredY(filteredY);

    const res: TrackpadDirectStepResult = {
      outRawX: clamp(normX / effDown, -1, 1),
      outRawY: ay.outRawY,
      normX,
      normY: ay.normY,
    };

    st.history.push({ atMs: st.synthTimeMs, ...res });
    if (st.history.length > 10) {
      st.history.splice(0, st.history.length - 10);
    }
    return res;
  }

  /**
   * Returns a click-stabilized coordinate (`~25-35ms` pre-press lookback) when the thumb was aiming steadily
   * right before physical pad click pressure rolled the contact point.
   */
  getStablePressSample(hand: "left" | "right"): TrackpadDirectStepResult | undefined {
    const hist = this.hands[hand].history;
    if (!hist.length) return undefined;
    const latest = hist[hist.length - 1];
    let candidate = latest;
    for (let i = hist.length - 2; i >= 0; i--) {
      const item = hist[i];
      const age = latest.atMs - item.atMs;
      if (age >= 18 && age <= 45) {
        candidate = item;
        break;
      }
    }
    // Only snap back if the thumb was genuinely aiming (slip < 0.14 norm units ~ 0.7 key width), never during a fast swipe!
    const slip = Math.hypot(latest.normX - candidate.normX, latest.normY - candidate.normY);
    return slip > 0.004 && slip <= 0.14 ? candidate : latest;
  }
}


export function computeTrackpadSpanRatio(kbWidth: number, viewportWidth = 854): number {
  if (!Number.isFinite(kbWidth) || kbWidth <= 0 || !Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return TRACKPAD_HALF_SPAN_RATIO;
  }
  const widthRatio = clamp(kbWidth / viewportWidth, 0.25, 1);
  const screenReachRatio = TRACKPAD_HALF_SPAN_RATIO + 0.05 * clamp((1 - widthRatio) / 0.4, 0, 1);
  return Number(clamp(screenReachRatio / widthRatio, TRACKPAD_HALF_SPAN_RATIO, 1).toFixed(4));
}

export function resolveKeyboardPanelElement(binding: KeyboardBinding): HTMLElement {
  const kbDiv = binding.keyboard?.m_keyboardDiv;
  if (kbDiv && kbDiv !== binding.root && typeof kbDiv.getBoundingClientRect === "function" && kbDiv.isConnected !== false) {
    return kbDiv;
  }
  if (typeof binding.root?.querySelector === "function") {
    const panel = binding.root.querySelector<HTMLElement>('[data-kb-osk-panel="1"]');
    if (panel && typeof panel.getBoundingClientRect === "function") {
      return panel;
    }
  }
  return binding.root;
}

export function measureKeyboardPanelAndSpan(binding: KeyboardBinding): {
  kbRect?: { x: number; y: number; width: number; height: number };
  spanRatio: number;
} {
  const panelEl = resolveKeyboardPanelElement(binding);
  const kbRect = typeof panelEl?.getBoundingClientRect === "function" ? panelEl.getBoundingClientRect() : undefined;
  const rawCssPct =
    binding.root?.style?.getPropertyValue?.("--kb-pad-span-pct") ||
    panelEl?.style?.getPropertyValue?.("--kb-pad-span-pct") ||
    "";
  const parsedPct = parseFloat(rawCssPct);
  if (Number.isFinite(parsedPct) && parsedPct >= 50 && parsedPct <= 100) {
    return { kbRect, spanRatio: clamp(parsedPct / 100, TRACKPAD_HALF_SPAN_RATIO, 1) };
  }
  const rootRect =
    panelEl !== binding.root && typeof binding.root?.getBoundingClientRect === "function"
      ? binding.root.getBoundingClientRect()
      : undefined;
  const viewWidth =
    binding.root?.ownerDocument?.defaultView?.innerWidth ||
    (rootRect && rootRect.width > 0 ? rootRect.width : 0) ||
    (kbRect && kbRect.width > 0 ? kbRect.width : 854);
  const spanRatio =
    kbRect && kbRect.width > 0 ? computeTrackpadSpanRatio(kbRect.width, viewWidth) : TRACKPAD_HALF_SPAN_RATIO;
  return { kbRect, spanRatio };
}

/**
 * Mirrors Valve's TouchpadPointerContainer keyboard projection with dynamic `spanRatio` (`0.55 .. 1.0`):
 * - LeftTrackpad:  left = kb.x,                        width = spanRatio * kb.width (`0% ~ spanRatio`)
 * - RightTrackpad: left = kb.x + (1 - spanRatio)*kb.w, width = spanRatio * kb.width (`1-spanRatio ~ 100%`)
 * Used to recover Frame-1 coordinates when Valve's container is still unmounted (`!a?.active`).
 */
export function projectTrackpadAnalog(
  hand: "left" | "right",
  rawX: number,
  rawY: number,
  kbRect: { x: number; y: number; width: number; height: number },
  inputScale = 1.25,
  spanRatio = TRACKPAD_HALF_SPAN_RATIO,
): { x: number; y: number } | undefined {
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || kbRect.width <= 0 || kbRect.height <= 0) return undefined;
  const effSpan = clamp(Number.isFinite(spanRatio) ? spanRatio : TRACKPAD_HALF_SPAN_RATIO, TRACKPAD_HALF_SPAN_RATIO, 1);
  const spanWidth = kbRect.width * effSpan;
  const left = hand === "left" ? kbRect.x : kbRect.x + kbRect.width * (1 - effSpan);
  const tx = 0.5 * (1 + clamp(rawX * inputScale, -1, 1));
  const ty = 0.5 * (1 - clamp(rawY * inputScale, -1, 1));
  return {
    x: left + spanWidth * tx,
    y: kbRect.y + kbRect.height * ty,
  };
}

