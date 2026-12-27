import type { AppearanceConfig, AppearanceThemeId, OskAnchorPreset, OskLayoutPresetId, TrackpadCurvePresetId } from "../types";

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
  layoutPreset: "native-docked",
  compactLayout: false,
  passiveTouchFocus: true,
  widthPct: 100,
  keyHeightPx: 44,
  scale: 1,
  anchor: "center-bottom",
  customX: 0.5,
  customY: 0.96,
  dragBarEnabled: true,
  themeId: "native-compat",
  customAccentColor: "#62d9f5",
  customBackplateColor: "#181d26",
  customKeyColor: "#232a36",
  bgOpacity: 1,
  keyOpacity: 1,
  pointerOpacity: 0.9,
  backdropBlurPx: 0,
  keyRadiusPx: 0,
  keyGapPx: 3,
  wallpaperId: "",
  wallpaperScrim: 0.45,
  wallpaperBlurPx: 2,
  wallpaperFit: "cover",
  wallpaperPosY: 50,
  trackpadDirectEnabled: true,
  trackpadScaleX: 1.65,
  trackpadScaleY: 1.55,
  trackpadThumbBias: 0.06,
  trackpadTriggerSoftPullPct: 35,
};

export function buildTrackpadPresetPatch(preset: TrackpadCurvePresetId): Partial<AppearanceConfig> {
  if (preset === "direct-compact") {
    return {
      trackpadDirectEnabled: true,
      trackpadScaleX: 1.95,
      trackpadScaleY: 1.75,
      trackpadThumbBias: 0.08,
    };
  }
  if (preset === "stock-linear") {
    return {
      trackpadDirectEnabled: false,
      trackpadScaleX: 1.25,
      trackpadScaleY: 1.25,
      trackpadThumbBias: 0,
    };
  }
  return {
    trackpadDirectEnabled: true,
    trackpadScaleX: 1.65,
    trackpadScaleY: 1.55,
    trackpadThumbBias: 0.06,
  };
}

/**
 * True when appearance engine is disabled OR matches unmodified Stock SteamOS docked DefaultTheme.
 */
export function isPureNativeStockConfig(cfg: AppearanceConfig): boolean {
  if (!cfg.enabled) return true;
  return (
    !cfg.floating &&
    !cfg.compactLayout &&
    cfg.themeId === "native-compat" &&
    !cfg.wallpaperId &&
    cfg.keyRadiusPx === 0 &&
    Math.abs(cfg.keyGapPx - 3) <= 0.5 &&
    cfg.backdropBlurPx === 0 &&
    cfg.bgOpacity >= 0.98 &&
    cfg.keyOpacity >= 0.98
  );
}

export function buildLayoutPresetPatch(preset: OskLayoutPresetId): Partial<AppearanceConfig> {
  if (preset === "phone-compact") {
    return {
      enabled: true,
      floating: true,
      layoutPreset: "phone-compact",
      compactLayout: true,
      passiveTouchFocus: true,
      widthPct: 54,
      scale: 0.54,
      keyHeightPx: 42,
      keyRadiusPx: 9,
      keyGapPx: 4,
      backdropBlurPx: 12,
      bgOpacity: 0.92,
      keyOpacity: 0.94,
    };
  }
  if (preset === "balanced-float") {
    return {
      enabled: true,
      floating: true,
      layoutPreset: "balanced-float",
      compactLayout: false,
      passiveTouchFocus: true,
      widthPct: 76,
      scale: 0.76,
      keyHeightPx: 40,
      keyRadiusPx: 8,
      keyGapPx: 3,
      backdropBlurPx: 12,
      bgOpacity: 0.92,
      keyOpacity: 0.94,
    };
  }
  return {
    enabled: true,
    floating: false,
    layoutPreset: "native-docked",
    compactLayout: false,
    widthPct: 100,
    scale: 1,
    keyHeightPx: 44,
    themeId: "native-compat",
    keyRadiusPx: 0,
    keyGapPx: 3,
    backdropBlurPx: 0,
    bgOpacity: 1,
    keyOpacity: 1,
  };
}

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

export function resolveOskTheme(cfg: AppearanceConfig): ResolvedOskTheme {
  if (cfg.themeId === "kb-slate-glass") {
    const accentHex = "#62d9f5";
    return {
      id: "kb-slate-glass",
      respectNativeColors: false,
      backplateRgb: [18, 23, 32],
      keyRgb: [32, 40, 54],
      metaKeyRgb: [22, 29, 40],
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
  // Exact measured Stock SteamOS DefaultTheme colors: #23262e backplate, #0e141b keys, #000000 modifiers
  return {
    id: "native-compat",
    respectNativeColors: true,
    backplateRgb: [35, 38, 46],
    keyRgb: [14, 20, 27],
    metaKeyRgb: [0, 0, 0],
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
  panelWidth?: number;
  panelHeight: number;
  widthPct?: number;
  scale?: number;
  anchor: OskAnchorPreset;
  customX: number;
  customY: number;
  edgeMarginPx?: number;
}

export interface FloatingPlacementRect {
  left: number;
  top: number;
  targetWidth: number;
  scaledWidth: number;
  scaledHeight: number;
  scale: number;
  normX: number;
  normY: number;
}

export function computeFloatingPlacement(input: FloatingPlacementInput): FloatingPlacementRect {
  const vw = Math.max(320, input.viewportWidth || 854);
  const vh = Math.max(240, input.viewportHeight || 534);
  const margin = input.edgeMarginPx ?? 8;

  const pct =
    typeof input.widthPct === "number" && Number.isFinite(input.widthPct)
      ? Math.max(44, Math.min(100, input.widthPct))
      : Math.max(44, Math.min(100, Math.round((input.scale ?? 0.85) * 100)));

  const maxAllowedW = Math.max(260, vw - margin * 2);
  const targetWidth = Math.round(Math.min(maxAllowedW, Math.max(320, (vw * pct) / 100)));
  const ph = Math.max(120, Math.min(vh - margin * 2, input.panelHeight || 214));

  const minX = Math.min(margin, Math.max(0, (vw - targetWidth) * 0.5));
  const maxX = Math.max(minX, vw - targetWidth - margin);
  const topSafeMargin = vh >= 480 ? Math.max(margin, STEAM_TOP_STATUS_BAR_PX + 4) : Math.max(margin, 8);
  const minY = Math.min(topSafeMargin, Math.max(0, vh - ph - margin));
  const maxY = Math.max(minY, vh - ph - margin);

  let targetX = (vw - targetWidth) * 0.5;
  let targetY = maxY;

  switch (input.anchor) {
    case "center-bottom":
      targetX = (vw - targetWidth) * 0.5;
      targetY = maxY;
      break;
    case "center-top":
      targetX = (vw - targetWidth) * 0.5;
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
    targetWidth,
    scaledWidth: targetWidth,
    scaledHeight: Math.round(ph),
    scale: 1,
    normX: Number(Math.max(0, Math.min(1, (left - minX) / spanX)).toFixed(4)),
    normY: Number(Math.max(0, Math.min(1, (top - minY) / spanY)).toFixed(4)),
  };
}

export const STEAM_SCREEN_W = 854;
export const STEAM_SCREEN_H = 534;
export const STEAM_TOP_STATUS_BAR_PX = 40;
export const STEAM_BOTTOM_FOOTER_BAR_PX = 40;
export const STEAM_USABLE_WORKSPACE_H = STEAM_SCREEN_H - STEAM_TOP_STATUS_BAR_PX; // 494
export const STEAM_CONTENT_VIEWPORT_H = STEAM_USABLE_WORKSPACE_H - STEAM_BOTTOM_FOOTER_BAR_PX; // 454

export const SIM_STAGE_TOP_HUD_PX = 28;
export const SIM_FLOAT_VIRTUAL_SCREEN_H = 360;

/**
 * Computes decoupled `unitScale` and vertical drag bounds `[bodyMinY, bodyMaxY]` for `SimulatedOskPreview`:
 * - In Appearance Studio floating mode (`!isVoiceStage && floating`), `unitScale` is anchored to a fixed
 *   virtual screen height (`SIM_FLOAT_VIRTUAL_SCREEN_H = 360`) independent of `keyHeightPx`, so lowering
 *   `keyHeightPx` shrinks the simulated keyboard in place and expands vertical drag travel (`bodyMaxY - bodyMinY`),
 *   instead of inversely inflating `unitScale` and locking `bodyMaxY === bodyMinY`.
 * - `bodyMinY` reserves `14px` below the `28px` HUD when `dragBarEnabled` is active so `.kb-sim-dragbar` (`top: -13px`)
 *   never hides behind `.kb-sim-hud`, while allowing full upward travel to the top edge (pushing down only when `.Row_IME` mounts).
 */
export function computeSimStageVerticalMetrics(params: {
  stageW: number;
  stageH: number;
  floating: boolean;
  isVoiceStage: boolean;
  dragBarEnabled: boolean;
  compactLayout: boolean;
  pureStock: boolean;
  keyHeightPx: number;
  keyGapPx: number;
  totalWithImeBaseH: number;
}): {
  unitScale: number;
  simScreenW: number;
  simScreenH: number;
  simScreenLeft: number;
  simScreenTop: number;
  simKeyH: number;
  simRow0H: number;
  simGap: number;
  simPanelPad: number;
  simKeysBodyH: number;
  minSimPanelTop: number;
  bodyMinY: number;
  bodyMaxY: number;
} {
  const {
    stageW,
    stageH,
    floating,
    isVoiceStage,
    dragBarEnabled,
    compactLayout,
    pureStock,
    keyHeightPx,
    keyGapPx,
  } = params;
  const bezelPadY = isVoiceStage ? 0 : 6;
  const availW = Math.max(200, stageW - (isVoiceStage ? 0 : 16));
  const availH = Math.max(140, stageH - SIM_STAGE_TOP_HUD_PX - bezelPadY * 2);
  const rawHorizScale = stageW / 854;

  // Scheme A: In Appearance Studio (!isVoiceStage), embed the usable Steam Deck workspace (854x494,
  // excluding the permanent 40px top Steam title/status bar) scaled isotropically in X and Y so both
  // vertical workspace occupancy and keyboard W/H aspect ratio match the real OSK 1:1.
  const unitScale = isVoiceStage
    ? Number(Math.min(rawHorizScale, 0.86).toFixed(4))
    : Number(Math.min(availW / STEAM_SCREEN_W, availH / STEAM_USABLE_WORKSPACE_H).toFixed(4));

  const simScreenW = Math.round(STEAM_SCREEN_W * unitScale);
  const simScreenH = Math.round(STEAM_USABLE_WORKSPACE_H * unitScale);
  const simScreenLeft = Math.max(0, Math.round((stageW - simScreenW) * 0.5));
  const simScreenTop = isVoiceStage
    ? SIM_STAGE_TOP_HUD_PX
    : SIM_STAGE_TOP_HUD_PX + Math.max(2, Math.round((stageH - SIM_STAGE_TOP_HUD_PX - simScreenH) * 0.5));

  const simKeyH = Math.max(11, Number((keyHeightPx * unitScale).toFixed(1)));
  const simRow0H = compactLayout ? Math.max(10.5, Number((simKeyH * 0.96).toFixed(1))) : simKeyH;
  const simGap = Number((keyGapPx * unitScale).toFixed(2));
  const simPanelPad = pureStock
    ? Math.max(1, Math.round(2.5 * unitScale))
    : Math.max(2, Math.round(5 * unitScale));
  const simKeysBodyH = Math.round(
    simPanelPad * 2 + (simRow0H + simGap) + 4 * (simKeyH + simGap),
  );

  const simEdgeMargin = floating ? Math.max(3, Math.round(8 * unitScale)) : 0;
  const dragTopClearance = floating ? (dragBarEnabled ? 14 : 4) : 0;
  const minSimPanelTop = simScreenTop + dragTopClearance;
  const screenBottom = isVoiceStage ? stageH : simScreenTop + simScreenH;
  const bodyMinY = floating ? minSimPanelTop : screenBottom - simKeysBodyH;
  const bodyMaxY = Math.max(bodyMinY, screenBottom - simKeysBodyH - simEdgeMargin);

  return {
    unitScale,
    simScreenW,
    simScreenH,
    simScreenLeft,
    simScreenTop,
    simKeyH,
    simRow0H,
    simGap,
    simPanelPad,
    simKeysBodyH,
    minSimPanelTop,
    bodyMinY,
    bodyMaxY,
  };
}

export const DRAGBAR_TAP_DEADZONE_PX = 3;

/**
 * Gamescope hides the Xwayland hardware cursor on touch/gamepad input by warping the X11 core
 * pointer in one jump to `(output_w - 1, output_h - 1)` — e.g. `(1279, 799)` physical -> `(852.7, 532.7)` CSS
 * on an `854x534` (`1.5x` DPI) viewport. Rejects instantaneous (>96px) jumps into the bottom-right 4px
 * parking corner so clicking or dragging `.kb-osk-dragbar` never teleports the keyboard to `(1.0, 1.0)`.
 */
export function isGamescopeCursorParkWarp(
  clientX: number,
  clientY: number,
  prevX: number,
  prevY: number,
  viewportWidth: number,
  viewportHeight: number,
): boolean {
  const vw = Math.max(320, viewportWidth || 854);
  const vh = Math.max(240, viewportHeight || 534);
  if (clientX < vw - 4 || clientY < vh - 4) return false;
  return Math.hypot(clientX - prevX, clientY - prevY) > 96;
}
