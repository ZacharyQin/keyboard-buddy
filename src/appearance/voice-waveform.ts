import type { VoiceLivePhase, VoiceStateEvent } from "../types.ts";

export interface PerimeterSample {
  x: number;
  y: number;
  nx: number;
  ny: number;
  u: number;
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
      // Bottom-center -> Bottom-left
      out.push({ x: x0 + r + halfBottom - d, y: y0 + h, nx: 0, ny: 1, u });
      continue;
    }
    d -= halfBottom;
    if (d < arcLen) {
      // Bottom-left corner (pi/2 -> pi)
      const ang = 0.5 * Math.PI + (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + r;
      const cy = y0 + h - r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    if (d < sideLen) {
      // Left edge (bottom -> top)
      out.push({ x: x0, y: y0 + h - r - d, nx: -1, ny: 0, u });
      continue;
    }
    d -= sideLen;
    if (d < arcLen) {
      // Top-left corner (pi -> 3pi/2)
      const ang = Math.PI + (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + r;
      const cy = y0 + r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    if (d < topLen) {
      // Top edge (left -> right)
      out.push({ x: x0 + r + d, y: y0, nx: 0, ny: -1, u });
      continue;
    }
    d -= topLen;
    if (d < arcLen) {
      // Top-right corner (3pi/2 -> 2pi)
      const ang = 1.5 * Math.PI + (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + w - r;
      const cy = y0 + r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    if (d < sideLen) {
      // Right edge (top -> bottom)
      out.push({ x: x0 + w, y: y0 + r + d, nx: 1, ny: 0, u });
      continue;
    }
    d -= sideLen;
    if (d < arcLen) {
      // Bottom-right corner (0 -> pi/2)
      const ang = (d / arcLen) * (0.5 * Math.PI);
      const cx = x0 + w - r;
      const cy = y0 + h - r;
      out.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r, nx: Math.cos(ang), ny: Math.sin(ang), u });
      continue;
    }
    d -= arcLen;
    // Bottom-right -> Bottom-center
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

  // Symmetric distance from bottom-center origin (0 at bottom-center, 1 at top-center)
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
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    this.phase = evt.phase;
    if (evt.phase === "listening") {
      this.targetLevel = Math.max(0.05, Math.min(1, Number(evt.level ?? 0.08)));
      if (Array.isArray(evt.bands) && evt.bands.length > 0) {
        for (let i = 0; i < 8; i++) {
          this.targetBands[i] = Math.max(0.03, Math.min(1, Number(evt.bands[i] ?? this.targetLevel)));
        }
      }
      this.statusText = "listening";
      this.flashUntil = 0;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "transcribing") {
      this.targetLevel = 0.22;
      this.statusText = "transcribing";
      this.flashUntil = 0;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "committed") {
      this.targetLevel = 0.7;
      this.statusText = "committed";
      this.flashUntil = now + 260;
      this.activateAllPanels();
      this.ensureLoop();
      return;
    }

    if (evt.phase === "error") {
      this.targetLevel = 0.55;
      this.statusText = evt.error ? String(evt.error).slice(0, 44) : "error";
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
    for (const panel of this.panels) {
      if (!panel.isConnected) continue;
      this.ensurePanelDom(panel);
      panel.setAttribute("data-kb-voice-active", "1");
      const root = panel.closest<HTMLElement>('[id="virtual keyboard"]');
      root?.setAttribute("data-kb-voice-active", "1");
      this.syncStatusPill(panel);
    }
  }

  private deactivatePanelDom(panel: HTMLElement): void {
    panel.removeAttribute("data-kb-voice-active");
    const root = panel.closest<HTMLElement>('[id="virtual keyboard"]');
    root?.removeAttribute("data-kb-voice-active");
    const pill = panel.querySelector<HTMLElement>(':scope > .kb-osk-voice-pill[data-kb-injected="voice-pill"]');
    if (pill) pill.removeAttribute("data-kb-open");
  }

  private cleanupPanelDom(panel: HTMLElement): void {
    this.deactivatePanelDom(panel);
    panel.querySelector(':scope > .kb-osk-voice-border[data-kb-injected="voice-border"]')?.remove();
    panel.querySelector(':scope > .kb-osk-voice-pill[data-kb-injected="voice-pill"]')?.remove();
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

    const gapCanvas =
      panel.querySelector<HTMLCanvasElement>('.kb-osk-layer-voice[data-kb-voice-slot="1"]') ?? undefined;
    return { borderCanvas, gapCanvas };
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
        this.renderPanel(panel, tSec);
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

  private renderPanel(panel: HTMLElement, tSec: number): void {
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

    if (this.phase === "transcribing") {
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

    // Listening / committed / error: dual-harmonic reactive border soundwave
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

    // Inter-key gap light-guide stencil (renders beneath keycaps when underlay canvas is mounted)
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
