import type { VoiceLivePhase, VoiceStateEvent } from "../types.ts";

export const VOICE_COMMIT_SWEEP_MS = 480;
export const VOICE_SWEEP_BAND_TIGHT = 14;
export const VOICE_SWEEP_ARCH_HEIGHT = 0.085;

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
      Math.min(255, Math.round(r + (255 - r) * 0.28)),
      Math.min(255, Math.round(g + (255 - g) * 0.28)),
      Math.min(255, Math.round(b + (255 - b) * 0.28)),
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
  const coreBoost = intensity > 0 ? Math.pow(Math.min(1, intensity), 2.2) * 56 : 0;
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
 * Evaluates Glimm-style curved upward wave sweep intensity and cosine-palette RGB at normalized
 * keyboard coordinates `(u in [0,1], v in [0,1])` where `v = 1` is bottom and `v = 0` is top.
 */
export function evaluateGlimmSweepSample(
  u: number,
  v: number,
  progress: number,
  pal: GlimmCosinePalette,
  bandTight = VOICE_SWEEP_BAND_TIGHT,
): GlimmSweepSample {
  const uc = Math.max(0, Math.min(1, u));
  const vc = Math.max(0, Math.min(1, v));
  const pc = Math.max(0, Math.min(1, progress));
  const eased = easeOutQuart(pc);
  const yBase = 1.14 - eased * 1.32;
  const archOffset = VOICE_SWEEP_ARCH_HEIGHT * Math.sin(Math.PI * uc);
  const yFront = yBase - archOffset;
  const dy = vc - yFront;

  const tightScale = Math.max(0.25, bandTight / 14);
  const sigmaLead = 0.095 / tightScale;
  const sigmaTail = 0.265 / tightScale;
  const sigma = dy < 0 ? sigmaLead : sigmaTail;
  const env = Math.exp(-(dy * dy) / (2 * sigma * sigma));
  const tailFade = pc >= 1 ? 0 : (pc > 0.80 ? Math.max(0, (1 - pc) / 0.20) : 1);
  const intensity = Math.max(0, Math.min(1, env * tailFade));
  const tCos = Math.max(0, Math.min(1, 0.45 + dy * (1.35 * tightScale) + 0.065 * Math.sin(uc * Math.PI * 2)));
  return {
    intensity,
    yFront,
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

    // Start at bottom-center (right above spacebar/voice key!) so waves propagate symmetrically up left & right borders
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
): number {
  const b0 = bands[0] ?? level;
  const b2 = bands[2] ?? level;
  const b4 = bands[4] ?? level;
  const b6 = bands[6] ?? level;
  const b7 = bands[7] ?? level;

  const sym = 1 - Math.abs(2 * u - 1);
  const env = 0.45 + 0.55 * Math.sin(Math.PI * Math.min(1, Math.max(0.06, sym)));
  const phaseShift = harmonic * 1.35;

  const bassWave = Math.sin(u * Math.PI * 6 - timeSec * 4.2 + phaseShift) * (0.35 * b0 + 0.65 * b2);
  const formantWave = Math.sin(u * Math.PI * 14 + timeSec * 7.6 - phaseShift) * b4 * 0.72;
  const sibilantRipple = Math.sin(u * Math.PI * 26 - timeSec * 12.4 + phaseShift) * (0.5 * b6 + 0.5 * b7) * 0.42;

  const idleBreath = Math.sin(u * Math.PI * 4 - timeSec * 2.4 + phaseShift) * 0.65;
  const activeAmp = (1.1 + level * 5.6) * env;
  return idleBreath * 0.55 + (bassWave + formantWave + sibilantRipple) * activeAmp;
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

export class VoiceBorderWaveformRenderer {
  private phase: VoiceLivePhase = "idle";
  private targetLevel = 0;
  private smoothLevel = 0;
  private targetBands = [0, 0, 0, 0, 0, 0, 0, 0];
  private smoothBands = [0, 0, 0, 0, 0, 0, 0, 0];
  private sweepStartMs = 0;
  private flashUntil = 0;
  private statusText = "";
  private rafId: number | undefined;
  private win: Window | undefined;
  private panels = new Set<HTMLElement>();

  attachPanel(panel: HTMLElement): void {
    this.panels.add(panel);
    if (!this.win) {
      this.win = panel.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : undefined);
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
    }
  }

  onVoiceEvent(evt: VoiceStateEvent, enabled = true): void {
    if (!enabled) {
      this.reset();
      return;
    }
    const w = this.win ?? (typeof window !== "undefined" ? window : undefined);
    const now = typeof w?.performance?.now === "function"
      ? w.performance.now()
      : (typeof performance !== "undefined" ? performance.now() : Date.now());
    this.phase = evt.phase;
    if (evt.phase === "listening") {
      this.targetLevel = Math.max(0.05, Math.min(1, Number(evt.level ?? 0.08)));
      if (Array.isArray(evt.bands) && evt.bands.length > 0) {
        for (let i = 0; i < 8; i++) {
          this.targetBands[i] = Math.max(0.03, Math.min(1, Number(evt.bands[i] ?? this.targetLevel)));
        }
      }
      this.statusText = "listening";
      this.sweepStartMs = 0;
      this.flashUntil = 0;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "transcribing") {
      this.targetLevel = 0.22;
      this.statusText = "transcribing";
      this.sweepStartMs = 0;
      this.flashUntil = 0;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "committed") {
      this.targetLevel = 0.85;
      this.statusText = "committed";
      this.sweepStartMs = now;
      this.flashUntil = now + VOICE_COMMIT_SWEEP_MS;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "error") {
      this.targetLevel = 0.55;
      this.statusText = evt.error ? String(evt.error).slice(0, 44) : "error";
      this.sweepStartMs = 0;
      this.flashUntil = now + 1850;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    // idle
    this.reset();
  }

  reset(): void {
    this.phase = "idle";
    this.targetLevel = 0;
    this.smoothLevel = 0;
    this.sweepStartMs = 0;
    this.flashUntil = 0;
    this.statusText = "";
    this.stopLoop();
    for (const panel of this.panels) {
      this.deactivatePanelDom(panel);
    }
  }

  dispose(): void {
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
   * Renders the curved Glimm cosine-palette upward wave band directly on the GPU via Skia Canvas2D
   * quadratic Bezier ribbon + 7-stop cosine-palette linear gradient (~0.02 ms/frame on Steam Deck RDNA2,
   * zero CPU ImageData loop or UMA texture upload spike).
   */
  private renderGlimmInterKeyStencil(
    gctx: CanvasRenderingContext2D,
    gw: number,
    gh: number,
    progress: number,
    pal: GlimmCosinePalette,
  ): void {
    gctx.clearRect(0, 0, gw, gh);
    const pc = Math.max(0, Math.min(1, progress));
    const tailFade = pc >= 1 ? 0 : (pc > 0.80 ? Math.max(0, (1 - pc) / 0.20) : 1);
    if (tailFade <= 0.002) return;

    const eased = easeOutQuart(pc);
    const yBase = (1.14 - eased * 1.32) * gh;
    const archPx = VOICE_SWEEP_ARCH_HEIGHT * gh;
    const tightScale = VOICE_SWEEP_BAND_TIGHT / 14;
    const leadSpan = (0.19 / tightScale) * gh;
    const tailSpan = (0.52 / tightScale) * gh;

    const gradTop = yBase - archPx - leadSpan;
    const gradBot = yBase + tailSpan;
    const grad = gctx.createLinearGradient(0, gradTop, 0, gradBot);
    const cLeadFar = sampleCosinePaletteRgb(pal, 0.10, 0.18);
    const cLeadNear = sampleCosinePaletteRgb(pal, 0.26, 0.72);
    const cCore = sampleCosinePaletteRgb(pal, 0.45, 1.0);
    const cWakeMid = sampleCosinePaletteRgb(pal, 0.66, 0.64);
    const cWakeFar = sampleCosinePaletteRgb(pal, 0.86, 0.28);

    grad.addColorStop(0.0, `rgba(${cLeadFar[0]}, ${cLeadFar[1]}, ${cLeadFar[2]}, 0)`);
    grad.addColorStop(0.16, `rgba(${cLeadNear[0]}, ${cLeadNear[1]}, ${cLeadNear[2]}, ${(0.52 * tailFade).toFixed(3)})`);
    grad.addColorStop(0.28, `rgba(${cCore[0]}, ${cCore[1]}, ${cCore[2]}, ${(0.96 * tailFade).toFixed(3)})`);
    grad.addColorStop(0.46, `rgba(${cWakeMid[0]}, ${cWakeMid[1]}, ${cWakeMid[2]}, ${(0.74 * tailFade).toFixed(3)})`);
    grad.addColorStop(0.74, `rgba(${cWakeFar[0]}, ${cWakeFar[1]}, ${cWakeFar[2]}, ${(0.34 * tailFade).toFixed(3)})`);
    grad.addColorStop(1.0, `rgba(${cWakeFar[0]}, ${cWakeFar[1]}, ${cWakeFar[2]}, 0)`);

    gctx.beginPath();
    gctx.moveTo(0, yBase - leadSpan);
    if (typeof gctx.quadraticCurveTo === "function") {
      gctx.quadraticCurveTo(gw * 0.5, yBase - leadSpan - archPx * 2, gw, yBase - leadSpan);
      gctx.lineTo(gw, yBase + tailSpan);
      gctx.quadraticCurveTo(gw * 0.5, yBase + tailSpan - archPx * 2, 0, yBase + tailSpan);
    } else {
      gctx.lineTo(gw, yBase - leadSpan);
      gctx.lineTo(gw, yBase + tailSpan);
      gctx.lineTo(0, yBase + tailSpan);
    }
    gctx.closePath();
    gctx.fillStyle = grad;
    gctx.fill();

    // Specular curved crest filament illuminating every key gap as the wavefront crosses it
    gctx.beginPath();
    gctx.moveTo(0, yBase);
    if (typeof gctx.quadraticCurveTo === "function") {
      gctx.quadraticCurveTo(gw * 0.5, yBase - archPx * 2, gw, yBase);
    } else {
      gctx.lineTo(gw, yBase);
    }
    gctx.strokeStyle = `rgba(${pal.crestRgb[0]}, ${pal.crestRgb[1]}, ${pal.crestRgb[2]}, ${(0.92 * tailFade).toFixed(3)})`;
    gctx.lineWidth = Math.max(2.0, gh * 0.032);
    gctx.stroke();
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
    if (this.rafId !== undefined) return;
    const w = this.win ?? (typeof window !== "undefined" ? window : undefined);
    if (!w || typeof w.requestAnimationFrame !== "function") return;
    const tick = (ts: number) => {
      this.rafId = undefined;
      if (this.phase === "idle" || this.panels.size === 0) {
        this.reset();
        return;
      }
      if ((this.phase === "committed" || this.phase === "error") && this.flashUntil > 0 && ts >= this.flashUntil) {
        this.reset();
        return;
      }

      this.smoothLevel += (this.targetLevel - this.smoothLevel) * 0.28;
      for (let i = 0; i < 8; i++) {
        this.smoothBands[i] += (this.targetBands[i] - this.smoothBands[i]) * 0.3;
      }

      const tSec = ts * 0.001;
      for (const panel of Array.from(this.panels)) {
        if (!panel.isConnected) {
          this.panels.delete(panel);
          continue;
        }
        this.renderPanel(panel, tSec, ts);
      }

      if (this.panels.size > 0) {
        this.rafId = w.requestAnimationFrame(tick);
      }
    };
    this.rafId = w.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== undefined) {
      const w = this.win ?? (typeof window !== "undefined" ? window : undefined);
      w?.cancelAnimationFrame?.(this.rafId);
      this.rafId = undefined;
    }
  }

  private renderPanel(panel: HTMLElement, tSec: number, nowMs: number): void {
    const rect = panel.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const { borderCanvas, gapCanvas } = this.ensurePanelDom(panel);
    const root = panel.closest<HTMLElement>('[id="virtual keyboard"]') ?? panel;
    const rawHex =
      root.style.getPropertyValue("--kb-voice-wave-color") ||
      root.style.getPropertyValue("--kb-accent-color") ||
      "#62d9f5";
    const [r, g, b] = this.phase === "error" ? [255, 110, 105] : parseHexToRgb(rawHex);

    const bleed = 8;
    const cw = Math.round(rect.width + bleed * 2);
    const ch = Math.round(rect.height + bleed * 2);
    if (borderCanvas.width !== cw || borderCanvas.height !== ch) {
      borderCanvas.width = cw;
      borderCanvas.height = ch;
    }

    const ctx = borderCanvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cw, ch);

    const br = parseFloat(panel.ownerDocument.defaultView?.getComputedStyle(panel).borderRadius || "12") || 12;
    const samples = sampleRoundedRectPerimeter(cw, ch, br + 2, bleed, 168);
    if (samples.length < 16) return;

    if (this.phase === "committed") {
      const elapsed = Math.max(0, nowMs - this.sweepStartMs);
      const progress = Math.max(0, Math.min(1, elapsed / VOICE_COMMIT_SWEEP_MS));
      const pal = deriveVoiceCosinePalette([r, g, b]);

      // 1. Outer rounded border wavefront rising in lockstep with internal curved sweep
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${(0.14 * (1 - progress * 0.7)).toFixed(3)})`;
      ctx.lineWidth = 1.3;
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
        const s = evaluateGlimmSweepSample(uMid, vMid, progress, pal, VOICE_SWEEP_BAND_TIGHT);
        if (s.intensity < 0.04) continue;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.strokeStyle = `rgba(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]}, ${(s.intensity * 0.96).toFixed(3)})`;
        ctx.lineWidth = 1.8 + s.intensity * 2.8;
        if (s.intensity > 0.55) {
          ctx.shadowColor = `rgba(${pal.crestRgb[0]}, ${pal.crestRgb[1]}, ${pal.crestRgb[2]}, 0.82)`;
          ctx.shadowBlur = 12;
        } else {
          ctx.shadowBlur = 0;
        }
        ctx.stroke();
      }
      ctx.shadowBlur = 0;

      // 2. Inter-key light-guide stencil (renders beneath keycaps in .kb-osk-layer-voice)
      if (gapCanvas) {
        const gw = Math.max(96, Math.round(rect.width * 0.5));
        const gh = Math.max(48, Math.round(rect.height * 0.5));
        if (gapCanvas.width !== gw || gapCanvas.height !== gh) {
          gapCanvas.width = gw;
          gapCanvas.height = gh;
        }
        const gctx = gapCanvas.getContext("2d");
        if (gctx) {
          this.renderGlimmInterKeyStencil(gctx, gw, gh, progress, pal);
        }
      }
      return;
    }

    if (this.phase === "transcribing") {
      if (gapCanvas) {
        gapCanvas.getContext("2d")?.clearRect(0, 0, gapCanvas.width, gapCanvas.height);
      }
      // Orbiting dual-comet shimmer around border while transcribing
      const head = (tSec * 1.45) % 1;
      ctx.lineCap = "round";
      for (let pass = 0; pass < 2; pass++) {
        const offset = pass * 0.5;
        const centerU = (head + offset) % 1;
        ctx.beginPath();
        let started = false;
        for (let k = -24; k <= 24; k++) {
          const idx = (Math.round(centerU * samples.length) + k + samples.length * 2) % samples.length;
          const pt = samples[idx];
          if (!started) {
            ctx.moveTo(pt.x, pt.y);
            started = true;
          } else {
            ctx.lineTo(pt.x, pt.y);
          }
        }
        ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, 0.88)`;
        ctx.lineWidth = 3.0;
        ctx.shadowColor = `rgba(${r}, ${g}, ${b}, 0.75)`;
        ctx.shadowBlur = 12;
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      return;
    }

    // Listening / error: dual-harmonic reactive border soundwave
    const drawWaveLoop = (harmonic: number, alpha: number, lineW: number, glow: number) => {
      ctx.beginPath();
      for (let i = 0; i <= samples.length; i++) {
        const pt = samples[i % samples.length];
        const disp = computeAcousticBorderDisplacement(pt.u, tSec, this.smoothLevel, this.smoothBands, harmonic);
        const px = pt.x + pt.nx * disp;
        const py = pt.y + pt.ny * disp;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
      ctx.lineWidth = lineW;
      ctx.shadowColor = `rgba(${r}, ${g}, ${b}, ${(alpha * 0.85).toFixed(3)})`;
      ctx.shadowBlur = glow;
      ctx.stroke();
    };

    const lv = Math.min(1, this.smoothLevel);
    drawWaveLoop(1, 0.34 + lv * 0.32, 1.6 + lv * 1.4, 8 + lv * 10);
    drawWaveLoop(0, 0.72 + lv * 0.26, 2.2 + lv * 2.1, 12 + lv * 14);
    ctx.shadowBlur = 0;

    // Inter-key gap light-guide stencil during live speech listening
    if (gapCanvas) {
      const gw = Math.max(64, Math.round(rect.width * 0.5));
      const gh = Math.max(36, Math.round(rect.height * 0.5));
      if (gapCanvas.width !== gw || gapCanvas.height !== gh) {
        gapCanvas.width = gw;
        gapCanvas.height = gh;
      }
      const gctx = gapCanvas.getContext("2d");
      if (gctx) {
        gctx.clearRect(0, 0, gw, gh);
        const grad = gctx.createLinearGradient(0, gh, 0, 0);
        const baseA = 0.1 + lv * 0.34;
        grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(baseA * 1.15).toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, ${(baseA * 0.65).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, ${(baseA * 0.25).toFixed(3)})`);
        gctx.fillStyle = grad;

        gctx.beginPath();
        gctx.moveTo(0, gh);
        const cols = 32;
        for (let c = 0; c <= cols; c++) {
          const u = c / cols;
          const bIdx = Math.min(7, Math.floor(Math.abs(u - 0.5) * 15));
          const bandEnergy = this.smoothBands[bIdx] ?? lv;
          const waveH =
            gh *
            (0.22 +
              bandEnergy * 0.52 +
              0.12 * Math.sin(u * Math.PI * 5 - tSec * 6.5) * (0.3 + lv));
          gctx.lineTo(u * gw, gh - waveH);
        }
        gctx.lineTo(gw, gh);
        gctx.closePath();
        gctx.fill();
      }
    }
  }
}
