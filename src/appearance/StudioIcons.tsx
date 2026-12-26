import type { ReactNode } from "react";

/** Miniature 16:10 screen wireframe illustrating the 3 keyboard form factors */
export function FormFactorGlyph({ kind }: { kind: "phone" | "balanced" | "docked" }) {
  return (
    <svg width="32" height="20" viewBox="0 0 32 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="0.75" y="0.75" width="30.5" height="18.5" rx="3" stroke="currentColor" strokeOpacity="0.34" strokeWidth="1.2" />
      {kind === "phone" && (
        <>
          <rect x="7.5" y="7.2" width="17" height="10.2" rx="2" fill="var(--kb-mint)" fillOpacity="0.24" stroke="var(--kb-mint)" strokeWidth="1.2" />
          <line x1="13.5" y1="5.3" x2="18.5" y2="5.3" stroke="var(--kb-cyan)" strokeWidth="1.1" strokeLinecap="round" strokeOpacity="0.7" />
        </>
      )}
      {kind === "balanced" && (
        <>
          <rect x="4" y="8" width="24" height="9.2" rx="2" fill="var(--kb-cyan)" fillOpacity="0.2" stroke="var(--kb-cyan)" strokeWidth="1.2" />
          <line x1="13.5" y1="6.1" x2="18.5" y2="6.1" stroke="var(--kb-cyan)" strokeWidth="1.1" strokeLinecap="round" strokeOpacity="0.65" />
        </>
      )}
      {kind === "docked" && (
        <rect x="1.3" y="10.2" width="29.4" height="8.5" rx="1" fill="currentColor" fillOpacity="0.2" stroke="currentColor" strokeOpacity="0.6" strokeWidth="1.1" />
      )}
    </svg>
  );
}

/** Reactive keycap corner radius glyph: corners curve dynamically with radiusPx (0..22) */
export function RadiusGlyph({ radiusPx }: { radiusPx: number }) {
  const rx = Math.max(0.6, Math.min(6.8, 0.6 + (radiusPx / 22) * 6.2));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <rect
        x="2"
        y="2"
        width="12"
        height="12"
        rx={rx.toFixed(2)}
        fill="var(--kb-mint)"
        fillOpacity="0.16"
        stroke="var(--kb-mint)"
        strokeWidth="1.4"
      />
      <path d="M5 6.5h2.5" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Reactive 2x2 inter-key gap glyph: 4 keycaps physically separate as gapPx (0..10) increases */
export function GapGlyph({ gapPx }: { gapPx: number }) {
  const g = Math.max(0.4, Math.min(3.2, 0.4 + (gapPx / 10) * 2.8));
  const size = Number(((13 - g) / 2).toFixed(2));
  const p2 = Number((1.5 + size + g).toFixed(2));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <rect x="1.5" y="1.5" width={size} height={size} rx="1.3" fill="var(--kb-cyan)" fillOpacity="0.22" stroke="var(--kb-cyan)" strokeWidth="1.15" />
      <rect x={p2} y="1.5" width={size} height={size} rx="1.3" fill="var(--kb-cyan)" fillOpacity="0.22" stroke="var(--kb-cyan)" strokeWidth="1.15" />
      <rect x="1.5" y={p2} width={size} height={size} rx="1.3" fill="var(--kb-cyan)" fillOpacity="0.22" stroke="var(--kb-cyan)" strokeWidth="1.15" />
      <rect x={p2} y={p2} width={size} height={size} rx="1.3" fill="var(--kb-cyan)" fillOpacity="0.22" stroke="var(--kb-cyan)" strokeWidth="1.15" />
    </svg>
  );
}

/** Reactive frosted glass blur glyph: haze opacity & halo rings scale with blurPx (0..28) */
export function BlurGlyph({ blurPx }: { blurPx: number }) {
  const ratio = Math.max(0, Math.min(1, blurPx / 28));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <line x1="2" y1="13" x2="13" y2="2" stroke="var(--kb-amber)" strokeOpacity={(0.85 - ratio * 0.5).toFixed(2)} strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="8" r="5.2" fill="var(--kb-cyan)" fillOpacity={(0.12 + ratio * 0.28).toFixed(2)} stroke="var(--kb-cyan)" strokeWidth="1.25" strokeDasharray={ratio > 0.15 ? "2.2 1.4" : undefined} />
      <circle cx="8" cy="8" r={Number((1.8 + ratio * 2).toFixed(2))} fill="#fff" fillOpacity={(0.22 + ratio * 0.4).toFixed(2)} />
    </svg>
  );
}

/** Reactive opacity checkerboard glyph: foreground glass sheet responds live to alpha (0..1) */
/** Reactive acoustic amplitude glyph: peak bars expand dynamically with scalePct (40..200%) */
export function WaveScaleGlyph({ scalePct, accent = "var(--kb-cyan)" }: { scalePct: number; accent?: string }) {
  const norm = Math.max(0, Math.min(1, (scalePct - 40) / 160));
  const midH = Number((4.2 + norm * 8.6).toFixed(2));
  const sideH = Number((2.6 + norm * 5.2).toFixed(2));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <line x1="2" y1="8" x2="14" y2="8" stroke="currentColor" strokeOpacity="0.24" strokeWidth="1" />
      <line x1="4" y1={8 - sideH * 0.5} x2="4" y2={8 + sideH * 0.5} stroke={accent} strokeWidth="1.6" strokeLinecap="round" />
      <line x1="8" y1={8 - midH * 0.5} x2="8" y2={8 + midH * 0.5} stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
      <line x1="12" y1={8 - sideH * 0.5} x2="12" y2={8 + sideH * 0.5} stroke={accent} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function OpacityGlyph({ alpha, accent = "var(--kb-mint)" }: { alpha: number; accent?: string }) {
  const a = Math.max(0.08, Math.min(0.95, alpha));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <rect x="2" y="2" width="5" height="5" rx="0.8" fill="currentColor" fillOpacity="0.3" />
      <rect x="7" y="7" width="5" height="5" rx="0.8" fill="currentColor" fillOpacity="0.3" />
      <rect x="4" y="4" width="10" height="10" rx="2.2" fill={accent} fillOpacity={(a * 0.72).toFixed(2)} stroke={accent} strokeWidth="1.3" />
    </svg>
  );
}

/** Reactive trackpad pointer reticle glyph */
export function PointerGlyph({ alpha }: { alpha: number }) {
  const a = Math.max(0.15, Math.min(1, alpha));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <circle cx="8" cy="8" r="4.8" stroke="var(--kb-cyan)" strokeOpacity={a.toFixed(2)} strokeWidth="1.3" />
      <circle cx="8" cy="8" r="1.8" fill="var(--kb-mint)" fillOpacity={a.toFixed(2)} />
      <path d="M8 1.4v2M8 12.6v2M1.4 8h2M12.6 8h2" stroke="var(--kb-cyan)" strokeOpacity={(a * 0.85).toFixed(2)} strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** Reactive horizontal width glyph: inner bar expands from 44% to 100% */
export function WidthGlyph({ widthPct }: { widthPct: number }) {
  const ratio = Math.max(0, Math.min(1, (widthPct - 44) / 56));
  const w = Number((6.2 + ratio * 6.8).toFixed(2));
  const x = Number(((16 - w) / 2).toFixed(2));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <rect x="1.2" y="2.5" width="13.6" height="11" rx="2" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.1" />
      <rect x={x} y="5" width={w} height="6" rx="1.4" fill="var(--kb-mint)" fillOpacity="0.26" stroke="var(--kb-mint)" strokeWidth="1.3" />
    </svg>
  );
}

/** Reactive vertical key height glyph: keycap stretches vertically from 30px to 54px */
export function HeightGlyph({ heightPx }: { heightPx: number }) {
  const ratio = Math.max(0, Math.min(1, (heightPx - 30) / 24));
  const h = Number((5.6 + ratio * 6.4).toFixed(2));
  const y = Number(((16 - h) / 2).toFixed(2));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <rect x="3.2" y={y} width="9.6" height={h} rx="2" fill="var(--kb-cyan)" fillOpacity="0.24" stroke="var(--kb-cyan)" strokeWidth="1.3" />
      <path d="M8 5.8v4.4" stroke="#fff" strokeOpacity="0.7" strokeWidth="1.1" strokeLinecap="round" />
    </svg>
  );
}

/** Reactive vertical focal Y position glyph (0..100%) */
export function FocalYGlyph({ posY }: { posY: number }) {
  const y = Number((3 + (Math.max(0, Math.min(100, posY)) / 100) * 10).toFixed(2));
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="kb-glyph">
      <rect x="2" y="2" width="12" height="12" rx="2.2" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.2" />
      <line x1="3.5" y1={y} x2="12.5" y2={y} stroke="var(--kb-mint)" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="8" cy={y} r="1.7" fill="var(--kb-cyan)" />
    </svg>
  );
}

/** Miniature 2-keycap + glowing swipe curve theme preview icon */
export function ThemeSwatchGlyph({ dots }: { dots: [string, string, string] }) {
  const [backplate, keyBg, accent] = dots;
  return (
    <svg width="34" height="20" viewBox="0 0 34 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="0.75" y="0.75" width="32.5" height="18.5" rx="4" fill={backplate} stroke="rgba(255,255,255,0.2)" strokeWidth="1.1" />
      <rect x="4" y="4.2" width="11" height="11.6" rx="2.5" fill={keyBg} stroke="rgba(255,255,255,0.18)" strokeWidth="0.9" />
      <rect x="18.5" y="4.2" width="11.5" height="11.6" rx="2.5" fill={keyBg} stroke={accent} strokeOpacity="0.7" strokeWidth="1" />
      <path d="M7.5 11.5 Q 15.5 4.8 25.5 10.5" stroke={accent} strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}

/** Compact dock tab & chip vector icons */
/** Reactive S-curve acceleration glyph for trackpad presets & sliders */
export function AccelCurveGlyph({ kind = "magic" }: { kind?: "magic" | "agile" | "linear" }) {
  return (
    <svg width="26" height="18" viewBox="0 0 26 18" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="0.75" y="0.75" width="24.5" height="16.5" rx="3" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.1" />
      {kind === "linear" ? (
        <line x1="4" y1="14" x2="22" y2="4" stroke="currentColor" strokeOpacity="0.78" strokeWidth="1.6" strokeLinecap="round" />
      ) : kind === "agile" ? (
        <path d="M4 14.2 C 9 14, 10.5 4.2, 22 3.6" stroke="var(--kb-mint)" strokeWidth="1.8" strokeLinecap="round" />
      ) : (
        <path d="M4 14.2 C 11 13.8, 13.5 4.6, 22 3.8" stroke="var(--kb-cyan)" strokeWidth="1.8" strokeLinecap="round" />
      )}
    </svg>
  );
}

export function StudioNavIcon({ kind }: { kind: "layout" | "geometry" | "trackpad" | "theme" | "wallpaper" | "nofocus" | "compact" | "drag" | "engine" }): ReactNode {
  if (kind === "trackpad") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="1.5" y="1.5" width="11" height="11" rx="2.4" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="7.8" cy="6.2" r="2.2" stroke="currentColor" strokeWidth="1.2" />
        <circle cx="7.8" cy="6.2" r="0.85" fill="currentColor" />
        <path d="M7.8 2.9v1.1M7.8 8.4v1.1M4.5 6.2h1.1M10 6.2h1.1" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "layout") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="1.2" y="2" width="11.6" height="10" rx="2" stroke="currentColor" strokeWidth="1.3" />
        <rect x="3.8" y="6" width="6.4" height="4.2" rx="1" fill="currentColor" fillOpacity="0.7" />
      </svg>
    );
  }
  if (kind === "geometry") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="1.8" y="1.8" width="4.4" height="4.4" rx="1.4" stroke="currentColor" strokeWidth="1.3" />
        <rect x="7.8" y="1.8" width="4.4" height="4.4" rx="1.4" stroke="currentColor" strokeWidth="1.3" />
        <rect x="1.8" y="7.8" width="4.4" height="4.4" rx="1.4" stroke="currentColor" strokeWidth="1.3" />
        <rect x="7.8" y="7.8" width="4.4" height="4.4" rx="2.1" fill="currentColor" fillOpacity="0.75" />
      </svg>
    );
  }
  if (kind === "theme") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <circle cx="5" cy="5.5" r="3" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="9" cy="5.5" r="3" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="7" cy="9" r="3" fill="currentColor" fillOpacity="0.45" stroke="currentColor" strokeWidth="1.2" />
      </svg>
    );
  }
  if (kind === "wallpaper") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="1.4" y="2.2" width="11.2" height="9.6" rx="2" stroke="currentColor" strokeWidth="1.3" />
        <circle cx="4.6" cy="5.2" r="1.1" fill="currentColor" />
        <path d="M2.4 10.6l3.2-3 2.3 2.1 1.8-1.6 2 2.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "nofocus") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <circle cx="7" cy="7" r="4.8" stroke="currentColor" strokeWidth="1.25" strokeDasharray="2 1.6" />
        <path d="M7 3.8v6.4M4.8 6L7 3.8 9.2 6" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "compact") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="3" y="2" width="8" height="10" rx="1.8" stroke="currentColor" strokeWidth="1.3" />
        <line x1="5" y1="5.2" x2="9" y2="5.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
        <line x1="5" y1="8.2" x2="9" y2="8.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "drag") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <line x1="3" y1="4.2" x2="11" y2="4.2" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        <rect x="2.2" y="6.8" width="9.6" height="5" rx="1.4" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.15" />
      </svg>
    );
  }
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path d="M7 1.6l1.4 3.6 3.6 1.4-3.6 1.4L7 11.6 5.6 8 2 6.6l3.6-1.4L7 1.6z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
    </svg>
  );
}

export function TriggerPullGlyph({ pullPct }: { pullPct: number }) {
  const ratio = Math.max(0.15, Math.min(0.95, pullPct / 100));
  const fillW = Number((10.4 * ratio).toFixed(1));
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="2.8" y="4.5" width="12.4" height="9" rx="3.2" stroke="var(--kb-cyan)" strokeWidth="1.3" />
      <rect x="3.8" y="5.7" width={fillW} height="6.6" rx="2.1" fill="var(--kb-mint)" fillOpacity="0.65" />
    </svg>
  );
}


/** Voice & Cursor Studio Dock & Quick-Chip Vector Icons */
export function VoiceDockIcon({
  kind,
}: {
  kind: "trigger" | "wave" | "cursor" | "service" | "mic" | "waveform" | "space";
}): ReactNode {
  if (kind === "trigger" || kind === "mic") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="4.8" y="1.6" width="4.4" height="6.8" rx="2.2" stroke="currentColor" strokeWidth="1.3" />
        <path d="M2.8 6.6a4.2 4.2 0 0 0 8.4 0M7 10.8v1.8M4.8 12.6h4.4" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "wave" || kind === "waveform") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <path d="M1.6 7v0M4.2 4.6v4.8M7 2.4v9.2M9.8 4.2v5.6M12.4 6.2v1.6" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "cursor" || kind === "space") {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
        <rect x="1.5" y="7.8" width="11" height="4.2" rx="1.4" stroke="currentColor" strokeWidth="1.25" />
        <path d="M4.6 4.2L2.6 2.7m0 0l2-1.5m-2 1.5h8.8m0 0l-2-1.5m2 1.5l-2 1.5" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <rect x="1.6" y="2.2" width="10.8" height="4" rx="1.4" stroke="currentColor" strokeWidth="1.25" />
      <rect x="1.6" y="7.8" width="10.8" height="4" rx="1.4" stroke="currentColor" strokeWidth="1.25" />
      <circle cx="4" cy="4.2" r="0.8" fill="currentColor" />
      <circle cx="4" cy="9.8" r="0.8" fill="currentColor" />
    </svg>
  );
}

/** Miniature keycap with radiating hold-to-speak wave ring */
export function VoiceHoldKeyGlyph({ kind }: { kind: "globe" | "emoji" | "off" }) {
  return (
    <svg width="32" height="20" viewBox="0 0 32 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="1" y="1" width="30" height="18" rx="3.2" stroke="currentColor" strokeOpacity="0.26" strokeWidth="1.1" />
      {kind === "off" ? (
        <>
          <rect x="9" y="4.5" width="14" height="11" rx="2.4" stroke="currentColor" strokeOpacity="0.4" strokeWidth="1.1" />
          <line x1="7" y1="15.5" x2="25" y2="4.5" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.3" strokeLinecap="round" />
        </>
      ) : (
        <>
          <rect x="7.5" y="3.5" width="17" height="13" rx="3.2" stroke="var(--kb-cyan)" strokeOpacity="0.38" strokeWidth="1" strokeDasharray="2 1.5" />
          <rect x="9.5" y="5" width="13" height="10" rx="2.2" fill="var(--kb-cyan)" fillOpacity="0.2" stroke="var(--kb-mint)" strokeWidth="1.25" />
          {kind === "globe" ? (
            <>
              <circle cx="16" cy="10" r="3" stroke="#ebfffb" strokeWidth="1.05" />
              <line x1="13" y1="10" x2="19" y2="10" stroke="#ebfffb" strokeWidth="0.9" />
            </>
          ) : (
            <>
              <circle cx="16" cy="10" r="3" stroke="#ebfffb" strokeWidth="1.05" />
              <path d="M14.7 10.6c.4.6 2.2.6 2.6 0" stroke="#ebfffb" strokeWidth="0.95" strokeLinecap="round" />
            </>
          )}
        </>
      )}
    </svg>
  );
}

/** Miniature Steam Deck bumper / R3 stick chord glyph */
export function GamepadPttGlyph({ kind }: { kind: "both" | "l1_r1" | "r3" | "off" }) {
  const activeBumpers = kind === "both" || kind === "l1_r1";
  const activeStick = kind === "both" || kind === "r3";
  return (
    <svg width="32" height="20" viewBox="0 0 32 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="1" y="1" width="30" height="18" rx="3.2" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.1" />
      <rect
        x="4"
        y="3.6"
        width="9.5"
        height="3.4"
        rx="1.5"
        fill={activeBumpers ? "var(--kb-mint)" : "transparent"}
        fillOpacity={activeBumpers ? "0.35" : "0"}
        stroke={activeBumpers ? "var(--kb-mint)" : "currentColor"}
        strokeOpacity={activeBumpers ? "0.95" : "0.34"}
        strokeWidth="1.1"
      />
      <rect
        x="18.5"
        y="3.6"
        width="9.5"
        height="3.4"
        rx="1.5"
        fill={activeBumpers ? "var(--kb-mint)" : "transparent"}
        fillOpacity={activeBumpers ? "0.35" : "0"}
        stroke={activeBumpers ? "var(--kb-mint)" : "currentColor"}
        strokeOpacity={activeBumpers ? "0.95" : "0.34"}
        strokeWidth="1.1"
      />
      <circle
        cx="21.5"
        cy="12.6"
        r="3.2"
        fill={activeStick ? "var(--kb-cyan)" : "transparent"}
        fillOpacity={activeStick ? "0.28" : "0"}
        stroke={activeStick ? "var(--kb-cyan)" : "currentColor"}
        strokeOpacity={activeStick ? "0.95" : "0.34"}
        strokeWidth="1.2"
      />
      {kind === "off" && (
        <line x1="6" y1="16" x2="26" y2="4" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.3" strokeLinecap="round" />
      )}
    </svg>
  );
}

/** Miniature 3-phase acoustic wave preview glyph */
export function WaveStageGlyph({ kind }: { kind: "listening" | "transcribing" | "sweep" }) {
  return (
    <svg width="34" height="20" viewBox="0 0 34 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect
        x="1.2"
        y="1.6"
        width="31.6"
        height="16.8"
        rx="3.6"
        stroke={kind === "transcribing" ? "var(--kb-cyan)" : "currentColor"}
        strokeOpacity={kind === "transcribing" ? "0.55" : "0.28"}
        strokeWidth="1.15"
        strokeDasharray={kind === "transcribing" ? "8 5" : undefined}
      />
      {kind === "listening" && (
        <path
          d="M4 14.5 Q 7.5 8.2 11 13.4 T 18 11.2 T 25 13.2 T 30 11.8"
          stroke="var(--kb-mint)"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      )}
      {kind === "transcribing" && (
        <path
          d="M6 18.4 H 1.8 V 5.2 Q 1.8 1.6 5.4 1.6 H 15"
          stroke="var(--kb-cyan)"
          strokeWidth="1.9"
          strokeLinecap="round"
        />
      )}
      {kind === "sweep" && (
        <>
          <path d="M4.2 12.6 Q 11 7.8 17.5 9.8 T 29.8 7.6" stroke="var(--kb-cyan)" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M17 15.2V5.4M14.2 8L17 5.2 19.8 8" stroke="var(--kb-mint)" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
    </svg>
  );
}

/** Standard ASR Protocol Architecture Glyph (OpenAI Compatible vs ElevenLabs Scribe) */
export function AsrProtocolGlyph({
  kind,
}: {
  kind: "local_workflow" | "online_cloud" | "openai_compat" | "elevenlabs";
}) {
  return (
    <svg width="32" height="20" viewBox="0 0 32 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="0.8" y="0.8" width="30.4" height="18.4" rx="3.4" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1.1" />
      {kind === "local_workflow" ? (
        <>
          <circle cx="6.5" cy="10" r="2.1" fill="var(--kb-mint)" />
          <circle cx="13" cy="6.8" r="2.1" fill="var(--kb-cyan)" />
          <circle cx="19.5" cy="13.2" r="2.1" fill="var(--kb-mint)" />
          <circle cx="25.8" cy="10" r="2.1" fill="var(--kb-cyan)" />
          <path d="M8.4 9.1L11.2 7.6M14.8 8L17.8 12M21.4 12.2L24 10.9" stroke="var(--kb-mint)" strokeWidth="1.2" strokeLinecap="round" />
        </>
      ) : kind === "online_cloud" ? (
        <>
          <path
            d="M10.2 14.2h11.3a3.1 3.1 0 0 0 .3-6.2 4.4 4.4 0 0 0-8.5-1.1 3.4 3.4 0 0 0-3.1 7.3Z"
            fill="var(--kb-cyan)"
            fillOpacity="0.18"
            stroke="var(--kb-cyan)"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path d="M16 12.6V9.2M14.3 10.8L16 9.1l1.7 1.7" stroke="var(--kb-mint)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : kind === "openai_compat" ? (
        <>
          <circle cx="10.5" cy="10" r="4.2" fill="var(--kb-mint)" fillOpacity="0.2" stroke="var(--kb-mint)" strokeWidth="1.25" />
          <path d="M16.5 7.5h10M16.5 10h7.2M16.5 12.5h8.6" stroke="var(--kb-cyan)" strokeWidth="1.25" strokeLinecap="round" />
        </>
      ) : (
        <>
          <rect x="7" y="5.2" width="3.2" height="9.6" rx="1.4" fill="var(--kb-cyan)" fillOpacity="0.82" />
          <rect x="12.2" y="5.2" width="3.2" height="9.6" rx="1.4" fill="var(--kb-mint)" fillOpacity="0.82" />
          <path d="M18.8 10.5c1.5-3.2 3-3.2 4.5 0s3 3.2 4.5 0" stroke="var(--kb-cyan)" strokeWidth="1.35" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

/** Spacebar trackpad cursor scrub glyph */
export function SpaceScrubGlyph({ active }: { active: boolean }) {
  return (
    <svg width="34" height="20" viewBox="0 0 34 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <rect x="1" y="1" width="32" height="18" rx="3.4" stroke="currentColor" strokeOpacity="0.25" strokeWidth="1.1" />
      <rect
        x="4.5"
        y="9.8"
        width="25"
        height="5.6"
        rx="2"
        fill={active ? "var(--kb-cyan)" : "currentColor"}
        fillOpacity={active ? "0.22" : "0.1"}
        stroke={active ? "var(--kb-cyan)" : "currentColor"}
        strokeOpacity={active ? "0.9" : "0.35"}
        strokeWidth="1.15"
      />
      <path d="M11 6L8.6 4.4 11 2.8M23 2.8L25.4 4.4 23 6M9.5 4.4h15" stroke="var(--kb-mint)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
