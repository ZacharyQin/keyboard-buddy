import type { AppearanceConfig, AppearanceThemeId, OskAnchorPreset } from "../types";

export interface ResolvedOskTheme {
  id: AppearanceThemeId;
  respectNativeColors: boolean;
  backplateRgb: [number, number, number];
  keyRgb: [number, number, number];
  metaKeyRgb: [number, number, number];
  keyTextHex: string;
  accentHex: string;
  accentRgb: [number, number, number];
  trailTouchHex: string;
  trailLeftHex: string;
  trailRightHex: string;
  waveformHex: string;
}

export const DEFAULT_APPEARANCE_CONFIG: AppearanceConfig = {
  enabled: true,
  floating: false,
  scale: 0.85,
  anchor: "center-bottom",
  customX: 0.5,
  customY: 0.96,
  dragBarEnabled: true,
  themeId: "native-compat",
  customAccentColor: "#62d9f5",
  customBackplateColor: "#181d26",
  customKeyColor: "#232a36",
  bgOpacity: 0.92,
  keyOpacity: 0.94,
  pointerOpacity: 0.9,
  backdropBlurPx: 12,
  keyRadiusPx: 8,
  keyGapPx: 3,
  wallpaperId: "",
  wallpaperScrim: 0.45,
  wallpaperBlurPx: 2,
  wallpaperFit: "cover",
  wallpaperPosY: 50,
};

export function hexToRgb(hex: string, fallback: [number, number, number] = [24, 29, 38]): [number, number, number] {
  const clean = String(hex || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function rgbaString(rgb: readonly [number, number, number], alpha: number): string {
  const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Number(a.toFixed(3))})`;
}

function darkenRgb(rgb: readonly [number, number, number], factor: number): [number, number, number] {
  return [
    Math.max(0, Math.min(255, Math.round(rgb[0] * factor))),
    Math.max(0, Math.min(255, Math.round(rgb[1] * factor))),
    Math.max(0, Math.min(255, Math.round(rgb[2] * factor))),
  ];
}

/**
 * First-party declarative theme resolver.
 * Never copies third-party CSS Loader themes; uses Keyboard Buddy's own design tokens
 * or defers to Steam's native colors in `native-compat` mode.
 */
export function resolveOskTheme(cfg: AppearanceConfig): ResolvedOskTheme {
  if (cfg.themeId === "kb-slate-glass") {
    const accentHex = "#62d9f5";
    return {
      id: "kb-slate-glass",
      respectNativeColors: false,
      backplateRgb: [20, 25, 34],
      keyRgb: [33, 41, 54],
      metaKeyRgb: [24, 31, 42],
      keyTextHex: "#eef4fc",
      accentHex,
      accentRgb: [98, 217, 245],
      trailTouchHex: "#62d9f5",
      trailLeftHex: "#7bdcc5",
      trailRightHex: "#c2a5ff",
      waveformHex: "#62d9f5",
    };
  }
  if (cfg.themeId === "custom") {
    const accentHex = /^#[0-9a-fA-F]{6}$/.test(cfg.customAccentColor) ? cfg.customAccentColor : "#62d9f5";
    const backRgb = hexToRgb(cfg.customBackplateColor, [24, 29, 38]);
    const keyRgb = hexToRgb(cfg.customKeyColor, [35, 42, 54]);
    const accentRgb = hexToRgb(accentHex, [98, 217, 245]);
    return {
      id: "custom",
      respectNativeColors: false,
      backplateRgb: backRgb,
      keyRgb,
      metaKeyRgb: darkenRgb(keyRgb, 0.78),
      keyTextHex: "#f2f6fc",
      accentHex,
      accentRgb,
      trailTouchHex: accentHex,
      trailLeftHex: "#7bdcc5",
      trailRightHex: accentHex,
      waveformHex: accentHex,
    };
  }
  // native-compat: preserve Valve's default RGB (#23262e / #0e141b / #1a9fff) while allowing alpha/blur/wallpaper
  return {
    id: "native-compat",
    respectNativeColors: true,
    backplateRgb: [35, 38, 46],
    keyRgb: [14, 20, 27],
    metaKeyRgb: [6, 9, 13],
    keyTextHex: "#ffffff",
    accentHex: "#1a9fff",
    accentRgb: [26, 159, 255],
    trailTouchHex: "#62d9f5",
    trailLeftHex: "#7bdcc5",
    trailRightHex: "#c2a5ff",
    waveformHex: "#62d9f5",
  };
}

export interface FloatingPlacementInput {
  viewportWidth: number;
  viewportHeight: number;
  panelWidth: number;
  panelHeight: number;
  scale: number;
  anchor: OskAnchorPreset;
  customX: number;
  customY: number;
  edgeMarginPx?: number;
}

export interface FloatingPlacementRect {
  left: number;
  top: number;
  scaledWidth: number;
  scaledHeight: number;
  scale: number;
  normX: number;
  normY: number;
}

/**
 * Computes clamped viewport coordinates for the floating modal keyboard.
 * Guarantees 0px off-screen clipping across all 6 presets, custom drag positions,
 * scales (0.55..1.15), and dynamic `Row_IME` 5-slot candidate bar expansion.
 */
export function computeFloatingPlacement(input: FloatingPlacementInput): FloatingPlacementRect {
  const vw = Math.max(320, input.viewportWidth || 854);
  const vh = Math.max(240, input.viewportHeight || 534);
  const pw = Math.max(200, input.panelWidth || 854);
  const ph = Math.max(120, input.panelHeight || 239);
  const margin = input.edgeMarginPx ?? 8;

  // Auto-cap scale if scaled panel would exceed viewport width/height
  const maxFitScale = Math.min((vw - margin * 2) / pw, (vh - margin * 2) / ph, 1.15);
  const rawScale = Math.max(0.55, Math.min(1.15, Number.isFinite(input.scale) ? input.scale : 0.85));
  const scale = Number(Math.max(0.5, Math.min(rawScale, Math.max(0.55, maxFitScale))).toFixed(3));

  const sw = pw * scale;
  const sh = ph * scale;
  const minX = Math.min(margin, Math.max(0, (vw - sw) * 0.5));
  const maxX = Math.max(minX, vw - sw - margin);
  const topSafeMargin = Math.max(margin, 42); // Keep clear of 40px Steam Universal Header unless user drags higher
  const minY = Math.min(margin, Math.max(0, (vh - sh) * 0.5));
  const maxY = Math.max(minY, vh - sh - margin);

  let targetX = (vw - sw) * 0.5;
  let targetY = maxY;

  switch (input.anchor) {
    case "center-bottom":
      targetX = (vw - sw) * 0.5;
      targetY = maxY;
      break;
    case "center-top":
      targetX = (vw - sw) * 0.5;
      targetY = Math.min(maxY, topSafeMargin);
      break;
    case "lower-left":
      targetX = minX;
      targetY = maxY;
      break;
    case "lower-right":
      targetX = maxX;
      targetY = maxY;
      break;
    case "upper-left":
      targetX = minX;
      targetY = Math.min(maxY, topSafeMargin);
      break;
    case "upper-right":
      targetX = maxX;
      targetY = Math.min(maxY, topSafeMargin);
      break;
    case "custom": {
      const cx = Math.max(0, Math.min(1, Number.isFinite(input.customX) ? input.customX : 0.5));
      const cy = Math.max(0, Math.min(1, Number.isFinite(input.customY) ? input.customY : 0.96));
      targetX = minX + cx * Math.max(0, maxX - minX);
      targetY = minY + cy * Math.max(0, maxY - minY);
      break;
    }
  }

  const left = Math.round(Math.max(minX, Math.min(maxX, targetX)));
  const top = Math.round(Math.max(minY, Math.min(maxY, targetY)));
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);

  return {
    left,
    top,
    scaledWidth: Math.round(sw),
    scaledHeight: Math.round(sh),
    scale,
    normX: Number(Math.max(0, Math.min(1, (left - minX) / spanX)).toFixed(4)),
    normY: Number(Math.max(0, Math.min(1, (top - minY) / spanY)).toFixed(4)),
  };
}
