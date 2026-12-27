import type { VoiceLivePhase, VoiceStateEvent } from "../types.ts";

export const VOICE_COMMIT_SWEEP_MS = 520;
export const VOICE_STALE_LISTENING_MS = 3500;
export const VOICE_STALE_TRANSCRIBING_MS = 35000;
export const VOICE_SWEEP_BAND_TIGHT = 14;
export const VOICE_SWEEP_ARCH_HEIGHT = 0.075;
export const DEFAULT_VOICE_WAVEFORM_OPACITY_PCT = 38;
export const DEFAULT_VOICE_WAVEFORM_SCALE_PCT = 100;
export const DEFAULT_VOICE_WAVEFORM_COLOR = "theme";

export function normalizeVoiceWaveformColor(raw: string | undefined): string {
  const s = (raw || "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  return DEFAULT_VOICE_WAVEFORM_COLOR;
}

const DEFAULT_SWEEP_BANDS: readonly number[] = [0.62, 0.78, 0.85, 0.71, 0.82, 0.68, 0.58, 0.52];

export interface PerimeterSample {
  x: number;
  y: number;
  nx: number;
  ny: number;
  u: number;
}

export interface GlimmCosinePalette {
  a: [number, number, number];
  b: [number, number, number];
  c: [number, number, number];
  d: [number, number, number];
  crestRgb: [number, number, number];
}

export interface GlimmSweepSample {
  intensity: number;
  yFront: number;
  ripple: number;
  tCos: number;
  rgb: [number, number, number];
}

export function easeOutQuart(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv * inv;
}

function rgbToHue01(r: number, g: number, b: number): number {
  const rn = Math.max(0, Math.min(1, r / 255));
  const gn = Math.max(0, Math.min(1, g / 255));
  const bn = Math.max(0, Math.min(1, b / 255));
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d < 1e-4) return 0.532; // default Slate-Glass cyan hue
  let h = 0;
  if (max === rn) {
    h = ((gn - bn) / d) % 6;
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  h /= 6;
  return h < 0 ? h + 1 : h;
}

/**
 * Builds an Inigo Quilez / Glimm cosine palette `color(t) = a + b * cos(2*pi*(c*t + d))`
 * phase-anchored to the active Keyboard Buddy theme accent/waveform RGB so the wave crest
 * (`t = 0.45`) locks onto the theme color while dispersing smoothly across a ~135-deg aurora arc.
 */
export function deriveVoiceCosinePalette(baseRgb: readonly [number, number, number]): GlimmCosinePalette {
  const r = Math.max(0, Math.min(255, Number(baseRgb[0] ?? 98)));
  const g = Math.max(0, Math.min(255, Number(baseRgb[1] ?? 217)));
  const b = Math.max(0, Math.min(255, Number(baseRgb[2] ?? 245)));
  const hue = rgbToHue01(r, g, b);
  const c0 = 0.38;
  const c1 = 0.36;
  const c2 = 0.40;
  const tAnchor = 0.45;
  return {
    a: [0.50, 0.52, 0.56],
    b: [0.46, 0.44, 0.42],
    c: [c0, c1, c2],
    d: [
      hue - c0 * tAnchor,
      hue - c1 * tAnchor - 1 / 3,
      hue - c2 * tAnchor - 2 / 3,
    ],
    crestRgb: [
      Math.min(255, Math.round(r + (255 - r) * 0.32)),
      Math.min(255, Math.round(g + (255 - g) * 0.32)),
      Math.min(255, Math.round(b + (255 - b) * 0.32)),
    ],
  };
}

export function sampleCosinePaletteRgb(
  pal: GlimmCosinePalette,
  t: number,
  intensity = 0,
): [number, number, number] {
  const tau = Math.PI * 2;
  const tc = Math.max(0, Math.min(1, t));
  const coreBoost = intensity > 0 ? Math.pow(Math.min(1, intensity), 2.2) * 58 : 0;
  const r = Math.max(0, Math.min(1, pal.a[0] + pal.b[0] * Math.cos(tau * (pal.c[0] * tc + pal.d[0]))));
  const g = Math.max(0, Math.min(1, pal.a[1] + pal.b[1] * Math.cos(tau * (pal.c[1] * tc + pal.d[1]))));
  const b = Math.max(0, Math.min(1, pal.a[2] + pal.b[2] * Math.cos(tau * (pal.c[2] * tc + pal.d[2]))));
  return [
    Math.min(255, Math.round(r * 255 + coreBoost)),
    Math.min(255, Math.round(g * 255 + coreBoost)),
    Math.min(255, Math.round(b * 255 + coreBoost)),
  ];
}

/**
 * Multi-harmonic travelling acoustic ripple displacement (in normalized vertical units)
 * driven by residual 8-band voice formants so the rising wavefront vibrates organically
 * across key gaps rather than moving up as a rigid flat bar.
 */
export function computeSweepAcousticRipple(
  u: number,
  progress: number,
  timeSec: number,
  bands: readonly number[] = DEFAULT_SWEEP_BANDS,
  harmonic = 0,
  jitterScale = 1,
): number {
  if (jitterScale <= 0) return 0;
  const uc = Math.max(0, Math.min(1, u));
  const bFloat = uc * 7;
  const b0 = Math.min(7, Math.floor(bFloat));
  const b1 = Math.min(7, b0 + 1);
  const frac = bFloat - b0;
  const e0 = Math.max(0.48, bands[b0] ?? 0.65);
  const e1 = Math.max(0.48, bands[b1] ?? 0.65);
  const bandEnergy = e0 * (1 - frac) + e1 * frac;

  const edgeEnv = 0.42 + 0.58 * Math.sin(Math.PI * Math.min(0.96, Math.max(0.04, uc)));
  const decay = 1 - 0.28 * Math.max(0, Math.min(1, progress));
  const ph = harmonic * 1.75;

  const w1 = Math.sin(uc * Math.PI * 7.0 - timeSec * 18.0 + ph) * 0.048;
  const w2 = Math.sin(uc * Math.PI * 13.0 + timeSec * 27.0 - ph * 1.3) * 0.031 * bandEnergy;
  const w3 =
    Math.sin(uc * Math.PI * 23.0 - timeSec * 39.0 + ph * 0.7) *
    Math.cos(uc * Math.PI * 5.0 + timeSec * 11.0) *
    0.019;

  return (w1 + w2 + w3) * edgeEnv * decay * jitterScale;
}

export function computeSweepFrontY(
  u: number,
  progress: number,
  timeSec = 0,
  bands: readonly number[] = DEFAULT_SWEEP_BANDS,
  harmonic = 0,
  jitterScale = 1,
): number {
  const uc = Math.max(0, Math.min(1, u));
  const eased = easeOutQuart(progress);
  const yBase = 1.12 - eased * 1.28;
  const archOffset = VOICE_SWEEP_ARCH_HEIGHT * Math.sin(Math.PI * uc);
  const ripple = computeSweepAcousticRipple(uc, progress, timeSec, bands, harmonic, jitterScale);
  return yBase - archOffset + ripple;
}

/**
 * Evaluates Glimm-style undulating upward wave sweep intensity and cosine-palette RGB at normalized
 * keyboard coordinates `(u in [0,1], v in [0,1])` where `v = 1` is bottom and `v = 0` is top.
 */
export function evaluateGlimmSweepSample(
  u: number,
  v: number,
  progress: number,
  pal: GlimmCosinePalette,
  bandTight = VOICE_SWEEP_BAND_TIGHT,
  timeSec = 0,
  bands: readonly number[] = DEFAULT_SWEEP_BANDS,
  jitterScale = 1,
): GlimmSweepSample {
  const uc = Math.max(0, Math.min(1, u));
  const vc = Math.max(0, Math.min(1, v));
  const pc = Math.max(0, Math.min(1, progress));
  const eased = easeOutQuart(pc);
  const yBase = 1.12 - eased * 1.28;
  const archOffset = VOICE_SWEEP_ARCH_HEIGHT * Math.sin(Math.PI * uc);
  const ripple = computeSweepAcousticRipple(uc, pc, timeSec, bands, 0, jitterScale);
  const yFront = yBase - archOffset + ripple;
  const dy = vc - yFront;

  const tightScale = Math.max(0.25, bandTight / 14);
  const sigmaLead = 0.095 / tightScale;
  const sigmaTail = 0.265 / tightScale;
  const sigma = dy < 0 ? sigmaLead : sigmaTail;
  const env = Math.exp(-(dy * dy) / (2 * sigma * sigma));
  const tailFade = pc >= 1 ? 0 : (pc > 0.82 ? Math.max(0, (1 - pc) / 0.18) : 1);
  const intensity = Math.max(0, Math.min(1, env * tailFade));
  const tCos = Math.max(
    0,
    Math.min(1, 0.45 + dy * (1.35 * tightScale) + 0.08 * Math.sin(uc * Math.PI * 6 - timeSec * 12)),
  );
  return {
    intensity,
    yFront,
    ripple,
    tCos,
    rgb: sampleCosinePaletteRgb(pal, tCos, intensity),
  };
}

/**
 * Samples `count` evenly parameterized points and outward unit normals `(nx, ny)`
 * around a rounded rectangle `[inset, inset, width - 2*inset, height - 2*inset]`.
 */
export function sampleRoundedRectPerimeter(
  width: number,
  height: number,
  radius: number,
  inset: number,
  count = 160,
): PerimeterSample[] {
  const w = Math.max(24, width - inset * 2);
  const h = Math.max(24, height - inset * 2);
  const r = Math.max(2, Math.min(radius, w * 0.45, h * 0.45));
  const x0 = inset;
  const y0 = inset;
  const topLen = Math.max(0, w - 2 * r);
  const sideLen = Math.max(0, h - 2 * r);
  const arcLen = 0.5 * Math.PI * r;
  const total = 2 * topLen + 2 * sideLen + 4 * arcLen;
  if (total <= 1) return [];

  const out: PerimeterSample[] = [];
  for (let i = 0; i < count; i++) {
    const u = i / count;
    let d = u * total;

    const halfBottom = topLen * 0.5;
    if (d < halfBottom) {
      out.push({ x: x0 + r + halfBottom - d, y: y0 + h, nx: 0, ny: 1, u });
      continue;
    }
    d -= halfBottom;
    if (d < arcLen) {
      const ang = 0.5 * Math.PI + (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + r;
      const cy = y0 + h - r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    if (d < sideLen) {
      out.push({ x: x0, y: y0 + h - r - d, nx: -1, ny: 0, u });
      continue;
    }
    d -= sideLen;
    if (d < arcLen) {
      const ang = Math.PI + (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + r;
      const cy = y0 + r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    if (d < topLen) {
      out.push({ x: x0 + r + d, y: y0, nx: 0, ny: -1, u });
      continue;
    }
    d -= topLen;
    if (d < arcLen) {
      const ang = 1.5 * Math.PI + (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + w - r;
      const cy = y0 + r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    if (d < sideLen) {
      out.push({ x: x0 + w, y: y0 + r + d, nx: 1, ny: 0, u });
      continue;
    }
    d -= sideLen;
    if (d < arcLen) {
      const ang = (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + w - r;
      const cy = y0 + h - r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    out.push({ x: x0 + w - r - d, y: y0 + h, nx: 0, ny: 1, u });
  }
  return out;
}

/**
 * Pure acoustic perimeter wave displacement (in CSS px) driven by 8 speech formant bands.
 */
export function computeAcousticBorderDisplacement(
  u: number,
  timeSec: number,
  level: number,
  bands: readonly number[],
  harmonic = 0,
  scale = 1,
): number {
  const ampScale = Math.max(0.4, Math.min(2.2, Number.isFinite(scale) ? scale : 1));
  const lv = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  const b0 = bands[0] ?? lv;
  const b2 = bands[2] ?? lv;
  const b4 = bands[4] ?? lv;
  const b6 = bands[6] ?? lv;
  const b7 = bands[7] ?? lv;

  const sym = 1 - Math.abs(2 * u - 1);
  const env = 0.45 + 0.55 * Math.sin(Math.PI * Math.min(1, Math.max(0.06, sym)));
  const phaseShift = harmonic * 1.35;

  const voiceCarrier = Math.sin(u * Math.PI * 8 - timeSec * 5.4 + phaseShift) * lv * 0.42;
  const bassWave = Math.sin(u * Math.PI * 6 - timeSec * 4.2 + phaseShift) * (0.35 * b0 + 0.65 * b2);
  const formantWave = Math.sin(u * Math.PI * 14 + timeSec * 7.6 - phaseShift) * b4 * 0.72;
  const sibilantRipple = Math.sin(u * Math.PI * 26 - timeSec * 12.4 + phaseShift) * (0.5 * b6 + 0.5 * b7) * 0.42;

  const idleBreath = Math.sin(u * Math.PI * 4 - timeSec * 2.2 + phaseShift) * 0.36;
  const activeAmp = (0.95 + lv * 6.0) * env * ampScale;
  return idleBreath * (0.4 + 0.22 * ampScale) + (voiceCarrier + bassWave + formantWave + sibilantRipple) * activeAmp;
}

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = (hex || "").trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  if (clean.length >= 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b];
  }
  return [98, 217, 245];
}

function strokeSmoothWaveCurve(
  gctx: CanvasRenderingContext2D,
  xs: Float32Array,
  ys: Float32Array,
  offsetY: number,
): void {
  const n = xs.length;
  if (n < 2) return;
  gctx.beginPath();
  gctx.moveTo(xs[0], ys[0] + offsetY);
  if (typeof gctx.quadraticCurveTo === "function") {
    for (let i = 0; i < n - 1; i++) {
      const mx = (xs[i] + xs[i + 1]) * 0.5;
      const my = (ys[i] + ys[i + 1]) * 0.5 + offsetY;
      gctx.quadraticCurveTo(xs[i], ys[i] + offsetY, mx, my);
    }
    gctx.lineTo(xs[n - 1], ys[n - 1] + offsetY);
  } else {
    for (let i = 1; i < n; i++) {
      gctx.lineTo(xs[i], ys[i] + offsetY);
    }
  }
  gctx.stroke();
}


interface KeycapMaskRect {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

function punchOutKeycapMasks(
  ctx: CanvasRenderingContext2D,
  masks: readonly KeycapMaskRect[],
  scaleX: number,
  scaleY: number,
  offsetX: number,
  offsetY: number,
): void {
  if (masks.length === 0) return;
  const prevOp = ctx.globalCompositeOperation || "source-over";
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "rgba(0, 0, 0, 1)";
  ctx.beginPath();
  const rScale = Math.min(scaleX, scaleY);
  for (let i = 0; i < masks.length; i++) {
    const m = masks[i];
    const x = (m.x + offsetX) * scaleX;
    const y = (m.y + offsetY) * scaleY;
    const w = m.w * scaleX;
    const h = m.h * scaleY;
    if (w <= 1 || h <= 1) continue;
    const rad = Math.max(0, Math.min(m.r * rScale, w * 0.5, h * 0.5));
    if (rad <= 0.6) {
      ctx.moveTo(x, y);
      ctx.lineTo(x + w, y);
      ctx.lineTo(x + w, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
    } else {
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + w - rad, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
      ctx.lineTo(x + w, y + h - rad);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    }
  }
  ctx.fill();
  ctx.globalCompositeOperation = prevOp;
}

export class VoiceBorderWaveformRenderer {
  private readonly onAutoReset?: () => void;
  private phase: VoiceLivePhase = "idle";
  private targetLevel = 0;
  private smoothLevel = 0;
  private targetBands = [0, 0, 0, 0, 0, 0, 0, 0];
  private smoothBands = [0, 0, 0, 0, 0, 0, 0, 0];
  private sweepStartMs = 0;
  private flashUntil = 0;
  private lastEventAtMs = 0;
  private statusText = "";
  private opacityPct = DEFAULT_VOICE_WAVEFORM_OPACITY_PCT;
  private scalePct = DEFAULT_VOICE_WAVEFORM_SCALE_PCT;
  private colorPref = DEFAULT_VOICE_WAVEFORM_COLOR;
  private rafId: number | undefined;
  private rafWin: Window | undefined;
  private win: Window | undefined;
  private clockWin: Window | undefined;
  private lastClockNow = 0;
  private safetyTimer: ReturnType<typeof setTimeout> | undefined;
  private panels = new Set<HTMLElement>();

  constructor(onAutoReset?: () => void) {
    this.onAutoReset = onAutoReset;
  }

  getPhase(): VoiceLivePhase {
    return this.phase;
  }
  private keycapMaskCache = new WeakMap<
    HTMLElement,
    { w: number; h: number; sig: number; masks: KeycapMaskRect[] }
  >();

  private getKeycapMasks(
    panel: HTMLElement,
    panelRect: { left: number; top: number; width: number; height: number },
  ): readonly KeycapMaskRect[] {
    if (typeof panel.querySelectorAll !== "function") return [];
    const pw = Math.round(panelRect.width);
    const ph = Math.round(panelRect.height);
    const nodes = panel.querySelectorAll<HTMLElement>(
      '[data-kb-keycap="1"], .kb-sim-keycap, [data-kb-ime-pill="1"], .kb-sim-ime-pill',
    );
    const count = nodes.length;
    if (count === 0) return [];
    const firstRect = nodes[0].getBoundingClientRect?.();
    const lastRect = nodes[count - 1].getBoundingClientRect?.();
    const sig =
      count * 10007 +
      Math.round((firstRect?.top ?? 0) - panelRect.top) * 31 +
      Math.round((lastRect?.bottom ?? 0) - panelRect.top);
    const hit = this.keycapMaskCache.get(panel);
    if (hit && hit.w === pw && hit.h === ph && hit.sig === sig) {
      return hit.masks;
    }
    const win = panel.ownerDocument?.defaultView;
    const masks: KeycapMaskRect[] = [];
    let sampledRad = -1;
    for (let i = 0; i < count; i++) {
      const el = nodes[i];
      const kr = el.getBoundingClientRect?.();
      if (!kr || kr.width <= 2 || kr.height <= 2) continue;
      const inlineR = parseFloat(el.style?.borderRadius || "");
      let r = Number.isFinite(inlineR) ? inlineR : -1;
      if (r < 0) {
        if (sampledRad < 0) {
          sampledRad = parseFloat(win?.getComputedStyle?.(el)?.borderRadius || "0") || 0;
        }
        r = sampledRad;
      }
      masks.push({
        x: kr.left - panelRect.left,
        y: kr.top - panelRect.top,
        w: kr.width,
        h: kr.height,
        r,
      });
    }
    this.keycapMaskCache.set(panel, { w: pw, h: ph, sig, masks });
    return masks;
  }

  setOpacityPct(pct: number | undefined): void {
    if (typeof pct === "number" && Number.isFinite(pct)) {
      this.opacityPct = Math.max(10, Math.min(100, Math.round(pct)));
    } else {
      this.opacityPct = DEFAULT_VOICE_WAVEFORM_OPACITY_PCT;
    }
  }

  getOpacityPct(): number {
    return this.opacityPct;
  }

  setScalePct(pct: number | undefined): void {
    if (typeof pct === "number" && Number.isFinite(pct)) {
      this.scalePct = Math.max(40, Math.min(200, Math.round(pct)));
    } else {
      this.scalePct = DEFAULT_VOICE_WAVEFORM_SCALE_PCT;
    }
  }

  getScalePct(): number {
    return this.scalePct;
  }

  setColorHex(raw: string | undefined): void {
    this.colorPref = normalizeVoiceWaveformColor(raw);
  }

  getColorHex(): string {
    return this.colorPref;
  }

  private resolveActiveWindow(): Window | undefined {
    let fallbackWin: Window | undefined;
    for (const panel of this.panels) {
      if (!panel.isConnected) continue;
      const doc = panel.ownerDocument;
      const w = doc?.defaultView ?? undefined;
      if (!w || typeof w.requestAnimationFrame !== "function") continue;
      if (!fallbackWin) fallbackWin = w;
      if (doc?.visibilityState !== "hidden") {
        const r = panel.getBoundingClientRect?.();
        if (!r || (r.width >= 40 && r.height >= 40)) {
          this.win = w;
          return w;
        }
      }
    }
    if (fallbackWin) {
      this.win = fallbackWin;
      return fallbackWin;
    }
    return this.win ?? (typeof window !== "undefined" ? window : undefined);
  }

  private readClockNow(w: Window | undefined): number {
    const rawNow =
      typeof w?.performance?.now === "function"
        ? w.performance.now()
        : typeof performance !== "undefined"
          ? performance.now()
          : Date.now();
    if (w && this.clockWin && w !== this.clockWin) {
      const shift = rawNow - this.lastClockNow;
      if (this.sweepStartMs > 0) this.sweepStartMs += shift;
      if (this.flashUntil > 0) this.flashUntil += shift;
      if (this.lastEventAtMs > 0) this.lastEventAtMs += shift;
    }
    if (w) this.clockWin = w;
    this.lastClockNow = rawNow;
    return rawNow;
  }

  private clearSafetyTimer(): void {
    if (this.safetyTimer !== undefined) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = undefined;
    }
  }

  private scheduleSafetyTimer(delayMs: number, triggerAutoReset: boolean): void {
    this.clearSafetyTimer();
    const timer = setTimeout(() => {
      this.safetyTimer = undefined;
      if (this.phase === "idle") return;
      const w = this.resolveActiveWindow();
      const now = this.readClockNow(w);
      if (
        (this.phase === "committed" || this.phase === "error") &&
        this.flashUntil > 0 &&
        now >= this.flashUntil - 8
      ) {
        this.reset();
        return;
      }
      if (this.phase === "listening" && now - this.lastEventAtMs >= VOICE_STALE_LISTENING_MS - 16) {
        this.reset();
        if (triggerAutoReset) this.onAutoReset?.();
        return;
      }
      if (this.phase === "transcribing" && now - this.lastEventAtMs >= VOICE_STALE_TRANSCRIBING_MS - 32) {
        this.reset();
        if (triggerAutoReset) this.onAutoReset?.();
      }
    }, delayMs);
    (timer as unknown as { unref?: () => void })?.unref?.();
    this.safetyTimer = timer;
  }

  attachPanel(panel: HTMLElement): void {
    this.panels.add(panel);
    const panelWin = panel.ownerDocument?.defaultView ?? undefined;
    if (panelWin && (!this.win || panel.ownerDocument?.visibilityState !== "hidden")) {
      this.win = panelWin;
    } else if (!this.win && typeof window !== "undefined") {
      this.win = window;
    }
    if (this.phase !== "idle") {
      this.ensurePanelDom(panel);
      this.activateAllPanels();
      this.ensureLoop();
    }
  }

  detachPanel(panel: HTMLElement): void {
    this.panels.delete(panel);
    this.cleanupPanelDom(panel);
    if (this.panels.size === 0) {
      this.stopLoop();
    } else if (this.rafWin && panel.ownerDocument?.defaultView === this.rafWin && this.phase !== "idle") {
      this.stopLoop();
      this.ensureLoop();
    }
  }

  onVoiceEvent(evt: VoiceStateEvent, enabled = true): void {
    if (!enabled) {
      this.reset();
      return;
    }
    const w = this.resolveActiveWindow();
    const now = this.readClockNow(w);
    this.lastEventAtMs = now;
    this.phase = evt.phase;
    if (evt.phase === "listening") {
      const lv = Math.max(0, Math.min(1, Number.isFinite(Number(evt.level)) ? Number(evt.level) : 0));
      this.targetLevel = lv;
      if (Array.isArray(evt.bands) && evt.bands.length > 0) {
        for (let i = 0; i < 8; i++) {
          const bi = Number(evt.bands[i]);
          this.targetBands[i] = Number.isFinite(bi) ? Math.max(0, Math.min(1, bi)) : lv;
        }
      } else {
        for (let i = 0; i < 8; i++) {
          this.targetBands[i] = lv;
        }
      }
      this.statusText = "listening";
      this.sweepStartMs = 0;
      this.flashUntil = 0;
      this.scheduleSafetyTimer(VOICE_STALE_LISTENING_MS + 60, true);
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "transcribing") {
      this.targetLevel = 0.22;
      this.statusText = "transcribing";
      this.sweepStartMs = 0;
      this.flashUntil = 0;
      this.scheduleSafetyTimer(VOICE_STALE_TRANSCRIBING_MS + 100, true);
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "committed") {
      this.targetLevel = 0.85;
      // Preserve or boost residual formant bands so upward sweep carries lively acoustic jitter
      for (let i = 0; i < 8; i++) {
        this.smoothBands[i] = Math.max(this.smoothBands[i], DEFAULT_SWEEP_BANDS[i]);
        this.targetBands[i] = this.smoothBands[i];
      }
      this.statusText = "committed";
      this.sweepStartMs = now;
      this.flashUntil = now + VOICE_COMMIT_SWEEP_MS;
      this.scheduleSafetyTimer(VOICE_COMMIT_SWEEP_MS + 60, false);
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "error") {
      this.targetLevel = 0.55;
      this.statusText = evt.error ? String(evt.error).slice(0, 44) : "error";
      this.sweepStartMs = 0;
      this.flashUntil = now + 1850;
      this.scheduleSafetyTimer(1920, false);
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    // idle
    this.reset();
  }

  reset(): void {
    this.clearSafetyTimer();
    this.phase = "idle";
    this.targetLevel = 0;
    this.smoothLevel = 0;
    for (let i = 0; i < 8; i++) {
      this.targetBands[i] = 0;
      this.smoothBands[i] = 0;
    }
    this.sweepStartMs = 0;
    this.flashUntil = 0;
    this.lastEventAtMs = 0;
    this.statusText = "";
    this.stopLoop();
    for (const panel of this.panels) {
      this.deactivatePanelDom(panel);
    }
  }

  dispose(): void {
    this.clearSafetyTimer();
    this.stopLoop();
    for (const panel of Array.from(this.panels)) {
      this.cleanupPanelDom(panel);
    }
    this.panels.clear();
  }

  private activateAllPanels(): void {
    const isSweep = this.phase === "committed";
    for (const panel of this.panels) {
      if (!panel.isConnected) continue;
      this.ensurePanelDom(panel);
      panel.setAttribute("data-kb-voice-active", "1");
      const root = panel.closest<HTMLElement>('[id="virtual keyboard"]');
      root?.setAttribute("data-kb-voice-active", "1");
      if (isSweep) {
        panel.setAttribute("data-kb-voice-sweep", "1");
        root?.setAttribute("data-kb-voice-sweep", "1");
      } else {
        panel.removeAttribute("data-kb-voice-sweep");
        root?.removeAttribute("data-kb-voice-sweep");
      }
      this.syncStatusPill(panel);
    }
  }

  private deactivatePanelDom(panel: HTMLElement): void {
    panel.removeAttribute("data-kb-voice-active");
    panel.removeAttribute("data-kb-voice-sweep");
    const root = panel.closest<HTMLElement>('[id="virtual keyboard"]');
    root?.removeAttribute("data-kb-voice-active");
    root?.removeAttribute("data-kb-voice-sweep");
    const pill = panel.querySelector<HTMLElement>(':scope > .kb-osk-voice-pill[data-kb-injected="voice-pill"]');
    if (pill) pill.removeAttribute("data-kb-open");

    const borderCanvas = panel.querySelector<HTMLCanvasElement>(
      ':scope > .kb-osk-voice-border[data-kb-injected="voice-border"]',
    );
    borderCanvas?.getContext("2d")?.clearRect(0, 0, borderCanvas.width, borderCanvas.height);

    const gapCanvas =
      panel.querySelector<HTMLCanvasElement>('.kb-osk-layer-voice[data-kb-voice-slot="1"]') ??
      panel.querySelector<HTMLCanvasElement>(':scope > .kb-osk-voice-gap-fallback[data-kb-injected="voice-gap"]');
    gapCanvas?.getContext("2d")?.clearRect(0, 0, gapCanvas.width, gapCanvas.height);
  }

  private cleanupPanelDom(panel: HTMLElement): void {
    this.deactivatePanelDom(panel);
    panel.querySelector(':scope > .kb-osk-voice-border[data-kb-injected="voice-border"]')?.remove();
    panel.querySelector(':scope > .kb-osk-voice-pill[data-kb-injected="voice-pill"]')?.remove();
    panel.querySelector(':scope > .kb-osk-voice-gap-fallback[data-kb-injected="voice-gap"]')?.remove();
  }

  private ensurePanelDom(panel: HTMLElement): { borderCanvas: HTMLCanvasElement; gapCanvas?: HTMLCanvasElement } {
    const doc = panel.ownerDocument;
    let borderCanvas = panel.querySelector<HTMLCanvasElement>(
      ':scope > .kb-osk-voice-border[data-kb-injected="voice-border"]',
    );
    if (!borderCanvas) {
      borderCanvas = doc.createElement("canvas");
      borderCanvas.className = "kb-osk-voice-border";
      borderCanvas.setAttribute("data-kb-injected", "voice-border");
      borderCanvas.setAttribute("aria-hidden", "true");
      panel.appendChild(borderCanvas);
    }

    let pill = panel.querySelector<HTMLElement>(':scope > .kb-osk-voice-pill[data-kb-injected="voice-pill"]');
    if (!pill) {
      pill = doc.createElement("div");
      pill.className = "kb-osk-voice-pill";
      pill.setAttribute("data-kb-injected", "voice-pill");
      pill.setAttribute("aria-hidden", "true");
      panel.appendChild(pill);
    }

    let gapCanvas =
      panel.querySelector<HTMLCanvasElement>('.kb-osk-layer-voice[data-kb-voice-slot="1"]') ?? undefined;
    if (!gapCanvas) {
      gapCanvas =
        panel.querySelector<HTMLCanvasElement>(
          ':scope > .kb-osk-voice-gap-fallback[data-kb-injected="voice-gap"]',
        ) ?? undefined;
      if (!gapCanvas) {
        gapCanvas = doc.createElement("canvas");
        gapCanvas.className = "kb-osk-voice-gap-fallback";
        gapCanvas.setAttribute("data-kb-injected", "voice-gap");
        gapCanvas.setAttribute("aria-hidden", "true");
        if (panel.firstChild) {
          panel.insertBefore(gapCanvas, panel.firstChild);
        } else {
          panel.appendChild(gapCanvas);
        }
      }
    } else {
      panel.querySelector(':scope > .kb-osk-voice-gap-fallback[data-kb-injected="voice-gap"]')?.remove();
    }

    return { borderCanvas, gapCanvas };
  }

  /**
   * Renders 5 layered undulating GPU Skia quadratic-Bezier cosine-palette strokes + counter-phase
   * harmonic echo filament so the bright wave core itself ripples & jitters organically across key gaps
   * (~0.04 ms/frame on Steam Deck RDNA2, zero 1D flat horizontal gradient bar).
   */
  private renderGlimmInterKeyStencil(
    gctx: CanvasRenderingContext2D,
    gw: number,
    gh: number,
    progress: number,
    tSec: number,
    pal: GlimmCosinePalette,
  ): void {
    gctx.clearRect(0, 0, gw, gh);
    const pc = Math.max(0, Math.min(1, progress));
    const tailFade = pc >= 1 ? 0 : (pc > 0.82 ? Math.max(0, (1 - pc) / 0.18) : 1);
    if (tailFade <= 0.002) return;

    const ampScale = Math.max(0.4, Math.min(2.0, this.scalePct / 100));
    const segs = 48;
    const xs = new Float32Array(segs + 1);
    const yPrimary = new Float32Array(segs + 1);
    const yEcho = new Float32Array(segs + 1);
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      xs[i] = u * gw;
      yPrimary[i] = computeSweepFrontY(u, pc, tSec, this.smoothBands, 0, ampScale) * gh;
      yEcho[i] = (computeSweepFrontY(u, pc, tSec, this.smoothBands, 1, 0.88 * ampScale) + 0.032) * gh;
    }

    const tightScale = VOICE_SWEEP_BAND_TIGHT / 14;
    const bandH = (0.44 / tightScale) * gh * (0.62 + 0.38 * ampScale);
    const cWakeFar = sampleCosinePaletteRgb(pal, 0.86, 0.30);
    const cWakeMid = sampleCosinePaletteRgb(pal, 0.68, 0.66);
    const cCore = sampleCosinePaletteRgb(pal, 0.45, 0.95);
    const cLead = sampleCosinePaletteRgb(pal, 0.22, 0.82);

    gctx.lineCap = "round";
    gctx.lineJoin = "round";

    const op = Math.max(0.1, Math.min(1, this.opacityPct / 100));
    const fade = tailFade * op;

    // 1. Deep undulating aurora wake
    gctx.strokeStyle = `rgba(${cWakeFar[0]}, ${cWakeFar[1]}, ${cWakeFar[2]}, ${(0.22 * fade).toFixed(3)})`;
    gctx.lineWidth = Math.max(9, bandH * 0.78);
    strokeSmoothWaveCurve(gctx, xs, yPrimary, bandH * 0.44);

    // 2. Mid cosine dispersion band
    gctx.strokeStyle = `rgba(${cWakeMid[0]}, ${cWakeMid[1]}, ${cWakeMid[2]}, ${(0.44 * fade).toFixed(3)})`;
    gctx.lineWidth = Math.max(5.5, bandH * 0.44);
    strokeSmoothWaveCurve(gctx, xs, yPrimary, bandH * 0.19);

    // 3. Leading iridescent halo
    gctx.strokeStyle = `rgba(${cCore[0]}, ${cCore[1]}, ${cCore[2]}, ${(0.64 * fade).toFixed(3)})`;
    gctx.lineWidth = Math.max(3.5, bandH * 0.20);
    strokeSmoothWaveCurve(gctx, xs, yPrimary, bandH * 0.03);

    // 4. Counter-phase secondary acoustic harmonic string
    gctx.strokeStyle = `rgba(${cLead[0]}, ${cLead[1]}, ${cLead[2]}, ${(0.58 * fade).toFixed(3)})`;
    gctx.lineWidth = Math.max(1.5, gh * 0.016);
    strokeSmoothWaveCurve(gctx, xs, yEcho, 0);

    // 5. Primary specular jittering wave crest
    gctx.strokeStyle = `rgba(${pal.crestRgb[0]}, ${pal.crestRgb[1]}, ${pal.crestRgb[2]}, ${(0.82 * fade).toFixed(3)})`;
    gctx.lineWidth = Math.max(2.1, gh * 0.024);
    strokeSmoothWaveCurve(gctx, xs, yPrimary, 0);
  }

  private syncStatusPill(panel: HTMLElement): void {
    const pill = panel.querySelector<HTMLElement>(':scope > .kb-osk-voice-pill[data-kb-injected="voice-pill"]');
    if (!pill) return;
    if (this.phase === "listening") {
      pill.textContent = "● REC";
      pill.setAttribute("data-kb-tone", "live");
      pill.setAttribute("data-kb-open", "1");
    } else if (this.phase === "transcribing") {
      pill.textContent = "✦ ASR…";
      pill.setAttribute("data-kb-tone", "work");
      pill.setAttribute("data-kb-open", "1");
    } else if (this.phase === "error") {
      pill.textContent = `⚠ ${this.statusText}`;
      pill.setAttribute("data-kb-tone", "err");
      pill.setAttribute("data-kb-open", "1");
    } else {
      pill.removeAttribute("data-kb-open");
    }
  }

  private ensureLoop(): void {
    const activeW = this.resolveActiveWindow();
    if (this.rafId !== undefined) {
      if (!activeW || this.rafWin === activeW) return;
      this.stopLoop();
    }
    const w = activeW;
    if (!w || typeof w.requestAnimationFrame !== "function") return;
    const tick = (ts: number) => {
      this.rafId = undefined;
      this.rafWin = undefined;
      if (this.phase === "idle" || this.panels.size === 0) {
        this.reset();
        return;
      }
      const nextW = this.resolveActiveWindow() ?? w;
      const now =
        nextW === this.clockWin && typeof nextW?.performance?.now === "function"
          ? this.readClockNow(nextW)
          : Number.isFinite(ts) && ts > 0 && !this.clockWin
            ? ts
            : this.readClockNow(nextW);

      if ((this.phase === "committed" || this.phase === "error") && this.flashUntil > 0 && now >= this.flashUntil) {
        this.reset();
        return;
      }
      if (
        this.phase === "listening" &&
        this.lastEventAtMs > 0 &&
        now - this.lastEventAtMs >= VOICE_STALE_LISTENING_MS
      ) {
        this.reset();
        this.onAutoReset?.();
        return;
      }
      if (
        this.phase === "transcribing" &&
        this.lastEventAtMs > 0 &&
        now - this.lastEventAtMs >= VOICE_STALE_TRANSCRIBING_MS
      ) {
        this.reset();
        this.onAutoReset?.();
        return;
      }

      const alphaL = this.targetLevel > this.smoothLevel ? 0.54 : 0.20;
      this.smoothLevel += (this.targetLevel - this.smoothLevel) * alphaL;
      for (let i = 0; i < 8; i++) {
        const alphaB = this.targetBands[i] > this.smoothBands[i] ? 0.56 : 0.22;
        this.smoothBands[i] += (this.targetBands[i] - this.smoothBands[i]) * alphaB;
      }

      const tSec = now * 0.001;
      for (const panel of Array.from(this.panels)) {
        if (!panel.isConnected) {
          this.panels.delete(panel);
          continue;
        }
        this.renderPanel(panel, tSec, now);
      }

      if (this.panels.size > 0 && typeof nextW?.requestAnimationFrame === "function") {
        this.rafWin = nextW;
        this.rafId = nextW.requestAnimationFrame(tick);
      }
    };
    this.rafWin = w;
    this.rafId = w.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== undefined) {
      const w = this.rafWin ?? this.win ?? (typeof window !== "undefined" ? window : undefined);
      w?.cancelAnimationFrame?.(this.rafId);
      this.rafId = undefined;
      this.rafWin = undefined;
    }
  }

  private renderPanel(panel: HTMLElement, tSec: number, nowMs: number): void {
    const rect = panel.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const ampScale = Math.max(0.4, Math.min(2.0, this.scalePct / 100));
    const { borderCanvas, gapCanvas } = this.ensurePanelDom(panel);
    const root = panel.closest<HTMLElement>('[id="virtual keyboard"]') ?? panel;
    const customHex = this.colorPref !== DEFAULT_VOICE_WAVEFORM_COLOR ? this.colorPref : "";
    const rawHex =
      customHex ||
      root.style?.getPropertyValue?.("--kb-voice-wave-color") ||
      root.style?.getPropertyValue?.("--kb-accent-color") ||
      "#62d9f5";
    const [r, g, b] = this.phase === "error" ? [255, 110, 105] : parseHexToRgb(rawHex);

    const bleed = Math.max(8, Math.ceil(11 * ampScale));
    const cw = Math.round(rect.width + bleed * 2);
    const ch = Math.round(rect.height + bleed * 2);
    if (borderCanvas.width !== cw || borderCanvas.height !== ch) {
      borderCanvas.width = cw;
      borderCanvas.height = ch;
      if (borderCanvas.style) {
        borderCanvas.style.inset = `-${bleed}px`;
        borderCanvas.style.width = `calc(100% + ${bleed * 2}px)`;
        borderCanvas.style.height = `calc(100% + ${bleed * 2}px)`;
      }
    }

    const ctx = borderCanvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    const br = parseFloat(panel.ownerDocument.defaultView?.getComputedStyle(panel).borderRadius || "12") || 12;
    const samples = sampleRoundedRectPerimeter(cw, ch, br + 2, bleed, 168);
    if (samples.length < 16) return;

    const keycapMasks = this.getKeycapMasks(panel, rect);
    const op = Math.max(0.1, Math.min(1, this.opacityPct / 100));

    if (this.phase === "committed") {
      const elapsed = Math.max(0, nowMs - this.sweepStartMs);
      const progress = Math.max(0, Math.min(1, elapsed / VOICE_COMMIT_SWEEP_MS));
      const pal = deriveVoiceCosinePalette([r, g, b]);

      // 1. Subdued outer rounded border wavefront rising & trembling gently with internal wave
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.09 * op * (1 - progress * 0.7)).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      for (let i = 0; i <= samples.length; i++) {
        const pt = samples[i % samples.length];
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      for (let i = 0; i < samples.length; i++) {
        const p0 = samples[i];
        const p1 = samples[(i + 1) % samples.length];
        const uMid = ((p0.x + p1.x) * 0.5 - bleed) / Math.max(1, rect.width);
        const vMid = ((p0.y + p1.y) * 0.5 - bleed) / Math.max(1, rect.height);
        const s = evaluateGlimmSweepSample(
          uMid,
          vMid,
          progress,
          pal,
          VOICE_SWEEP_BAND_TIGHT,
          tSec,
          this.smoothBands,
          1,
        );
        if (s.intensity < 0.05) continue;
        const disp0 =
          computeAcousticBorderDisplacement(p0.u, tSec * 1.35, 0.55 * s.intensity, this.smoothBands, 0, ampScale) * 0.65;
        const disp1 =
          computeAcousticBorderDisplacement(p1.u, tSec * 1.35, 0.55 * s.intensity, this.smoothBands, 0, ampScale) * 0.65;
        const segAlpha = s.intensity * 0.72 * op;
        ctx.beginPath();
        ctx.moveTo(p0.x + p0.nx * disp0, p0.y + p0.ny * disp0);
        ctx.lineTo(p1.x + p1.nx * disp1, p1.y + p1.ny * disp1);
        ctx.strokeStyle = `rgba(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]}, ${segAlpha.toFixed(3)})`;
        ctx.lineWidth = 1.3 + s.intensity * 1.6;
        if (s.intensity > 0.6) {
          ctx.shadowColor = `rgba(${pal.crestRgb[0]}, ${pal.crestRgb[1]}, ${pal.crestRgb[2]}, ${(0.38 * op).toFixed(3)})`;
          ctx.shadowBlur = 5;
        } else {
          ctx.shadowBlur = 0;
        }
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      punchOutKeycapMasks(ctx, keycapMasks, 1, 1, bleed, bleed);

      // 2. Inter-key light-guide stencil (strictly occluded behind keycaps)
      if (gapCanvas) {
        const gw = Math.max(96, Math.round(rect.width * 0.7));
        const gh = Math.max(48, Math.round(rect.height * 0.7));
        if (gapCanvas.width !== gw || gapCanvas.height !== gh) {
          gapCanvas.width = gw;
          gapCanvas.height = gh;
        }
        const gctx = gapCanvas.getContext("2d");
        if (gctx) {
          this.renderGlimmInterKeyStencil(gctx, gw, gh, progress, tSec, pal);
          punchOutKeycapMasks(
            gctx,
            keycapMasks,
            gw / Math.max(1, rect.width),
            gh / Math.max(1, rect.height),
            0,
            0,
          );
        }
      }
      return;
    }

    if (this.phase === "transcribing") {
      if (gapCanvas) {
        gapCanvas.getContext("2d")?.clearRect(0, 0, gapCanvas.width, gapCanvas.height);
      }
      // Calm, low-glare feathered orbiting shimmer while waiting for ASR (0.58 rev/s, cosine-bell tapered tips)
      const head = (tSec * 0.58) % 1;
      const halfSpan = 14;
      ctx.lineCap = "round";
      ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${(0.28 * op).toFixed(3)})`;
      ctx.shadowBlur = 3.5;
      for (let pass = 0; pass < 2; pass++) {
        const centerU = (head + pass * 0.5) % 1;
        const centerIdx = Math.round(centerU * samples.length);
        for (let k = -halfSpan; k < halfSpan; k++) {
          const idx0 = (centerIdx + k + samples.length * 2) % samples.length;
          const idx1 = (idx0 + 1) % samples.length;
          const p0 = samples[idx0];
          const p1 = samples[idx1];
          const normK = (k + 0.5) / (halfSpan + 1);
          const bell = Math.pow(Math.cos(normK * Math.PI * 0.5), 2.0);
          const segAlpha = 0.52 * op * bell;
          if (segAlpha < 0.012) continue;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${segAlpha.toFixed(3)})`;
          ctx.lineWidth = 1.0 + 0.85 * bell;
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;
      punchOutKeycapMasks(ctx, keycapMasks, 1, 1, bleed, bleed);
      return;
    }

    // Listening / error: soft ambient reactive border soundwave + understated vibrating inter-key strings
    const errBoost = this.phase === "error" ? 1.35 : 1.0;
    const effOp = Math.min(1, op * errBoost);
    const drawWaveLoop = (harmonic: number, alpha: number, lineW: number, glow: number) => {
      ctx.beginPath();
      for (let i = 0; i <= samples.length; i++) {
        const pt = samples[i % samples.length];
        const disp =
          computeAcousticBorderDisplacement(pt.u, tSec, this.smoothLevel, this.smoothBands, harmonic, ampScale) * 0.84;
        const px = pt.x + pt.nx * disp;
        const py = pt.y + pt.ny * disp;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = lineW;
      ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.55).toFixed(3)})`;
      ctx.shadowBlur = glow;
      ctx.stroke();
    };

    const lv = Math.min(1, this.smoothLevel);
    drawWaveLoop(1, (0.18 + lv * 0.30) * effOp, 1.0 + lv * 1.1 * ampScale, 2.5 + lv * 4);
    drawWaveLoop(0, (0.42 + lv * 0.42) * effOp, 1.35 + lv * 1.5 * ampScale, 3.5 + lv * 6);
    ctx.shadowBlur = 0;
    punchOutKeycapMasks(ctx, keycapMasks, 1, 1, bleed, bleed);

    if (gapCanvas) {
      const gw = Math.max(96, Math.round(rect.width * 0.7));
      const gh = Math.max(48, Math.round(rect.height * 0.7));
      if (gapCanvas.width !== gw || gapCanvas.height !== gh) {
        gapCanvas.width = gw;
        gapCanvas.height = gh;
      }
      const gctx = gapCanvas.getContext("2d");
      if (gctx) {
        gctx.clearRect(0, 0, gw, gh);
        const pal = deriveVoiceCosinePalette([r, g, b]);
        const grad = gctx.createLinearGradient(0, gh, 0, gh * Math.max(0.06, 0.72 - lv * 0.58 * ampScale));
        const baseA = (0.08 + lv * 0.42) * effOp;
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${Math.min(0.90, baseA * 1.18).toFixed(3)})`);
        grad.addColorStop(0.58, `rgba(${r}, ${g}, ${b}, ${(baseA * 0.52).toFixed(3)})`);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        gctx.fillStyle = grad;

        const segs = 44;
        const xs = new Float32Array(segs + 1);
        const ysA = new Float32Array(segs + 1);
        const ysB = new Float32Array(segs + 1);
        const vibScale = (0.04 + lv * 0.96) * ampScale;
        gctx.beginPath();
        gctx.moveTo(0, gh);
        for (let c = 0; c <= segs; c++) {
          const u = c / segs;
          const bIdx = Math.min(7, Math.floor(Math.abs(u - 0.5) * 15));
          const bandEnergy = this.smoothBands[bIdx] ?? lv;
          const centerArch = 0.55 + 0.45 * Math.sin(Math.PI * u);
          const jitterA =
            Math.sin(u * Math.PI * 9 - tSec * 16) * 0.055 +
            Math.sin(u * Math.PI * 19 + tSec * 25) * 0.032;
          const jitterB = Math.sin(u * Math.PI * 11 + tSec * 19 + 1.4) * 0.046;
          const riseA = (bandEnergy * 0.48 + lv * 0.16) * centerArch * ampScale;
          const riseB = (bandEnergy * 0.40 + lv * 0.13) * centerArch * ampScale;
          const hA = gh * Math.min(0.95, Math.max(0.025, 0.042 + riseA + jitterA * vibScale));
          const hB = gh * Math.min(0.90, Math.max(0.018, 0.030 + riseB + jitterB * vibScale));
          xs[c] = u * gw;
          ysA[c] = gh - hA;
          ysB[c] = gh - hB;
          gctx.lineTo(xs[c], ysA[c]);
        }
        gctx.lineTo(gw, gh);
        gctx.closePath();
        gctx.fill();

        const cEcho = sampleCosinePaletteRgb(pal, 0.72, 0.6);
        gctx.strokeStyle = `rgba(${cEcho[0]}, ${cEcho[1]}, ${cEcho[2]}, ${((0.24 + lv * 0.38) * effOp).toFixed(3)})`;
        gctx.lineWidth = 1.4 + lv * 0.6 * ampScale;
        strokeSmoothWaveCurve(gctx, xs, ysB, 0);

        gctx.strokeStyle = `rgba(${pal.crestRgb[0]}, ${pal.crestRgb[1]}, ${pal.crestRgb[2]}, ${((0.44 + lv * 0.42) * effOp).toFixed(3)})`;
        gctx.lineWidth = 1.8 + lv * 0.8 * ampScale;
        strokeSmoothWaveCurve(gctx, xs, ysA, 0);
        punchOutKeycapMasks(
          gctx,
          keycapMasks,
          gw / Math.max(1, rect.width),
          gh / Math.max(1, rect.height),
          0,
          0,
        );
      }
    }
  }
}
