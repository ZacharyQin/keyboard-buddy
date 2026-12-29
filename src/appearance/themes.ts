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
 * Computes permanent width-ratio `unitScale` (`stageW / STEAM_SCREEN_W`), adaptive `effectiveStageH`,
 * and vertical drag bounds `[bodyMinY, bodyMaxY]` for `SimulatedOskPreview`:
 * - In Appearance Studio (`!isVoiceStage`), `unitScale` is permanently locked to `stageW / STEAM_SCREEN_W`
 *   (clamped to `[0.25, 1.25]`), invariant across `keyHeightPx`, `widthPct`, and `floating`, so every keyboard
 *   renders at near-1:1 (~92% with collapsed sidebar) physical size and exact 1:1 isotropic aspect ratio.
 * - When internal keyboard height needs more vertical space than `baseFloorH`, `effectiveStageH` adaptively
 *   expands `.kb-sim-stage` rather than shrinking `unitScale`, preserving vertical drag headroom (`>= 36px`)
 *   and keeping `.kb-sim-dragbar` (`top: -13px`) clear of the `28px` `.kb-sim-hud`.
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
  totalWithImeBaseH?: number;
}): {
  unitScale: number;
  effectiveStageH: number;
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
  const rawHorizScale = stageW / STEAM_SCREEN_W;
  const unitScale = isVoiceStage
    ? Number(Math.min(rawHorizScale, 0.86).toFixed(4))
    : Number(Math.max(0.25, Math.min(1.25, rawHorizScale)).toFixed(4));

  const simKeyH = Math.max(11, Number((keyHeightPx * unitScale).toFixed(1)));
  const simRow0H = compactLayout ? Math.max(10.5, Number((simKeyH * 0.96).toFixed(1))) : simKeyH;
  const simGap = Number((keyGapPx * unitScale).toFixed(2));
  const simPanelPad = pureStock
    ? Math.max(1, Math.round(2.5 * unitScale))
    : Math.max(2, Math.round(5 * unitScale));
  const simKeysBodyH = Math.round(
    simPanelPad * 2 + (simRow0H + simGap) + 4 * (simKeyH + simGap),
  );

  const baseFloorH = Math.max(252, stageH);
  const dragTopClearance = floating ? (dragBarEnabled ? 14 : 4) : 0;
  const minSimPanelTop = SIM_STAGE_TOP_HUD_PX + dragTopClearance;
  const bottomPad = floating ? 6 : 0;

  let neededStageH: number;
  if (floating) {
    const floatDragHeadroom = Math.max(
      36,
      Math.round(68 - Math.max(0, keyHeightPx - 30) * 1.1),
    );
    neededStageH = minSimPanelTop + simKeysBodyH + bottomPad + floatDragHeadroom;
  } else {
    const dockedTopBreathing = 8;
    neededStageH = SIM_STAGE_TOP_HUD_PX + dockedTopBreathing + simKeysBodyH;
  }
  const effectiveStageH = isVoiceStage ? stageH : Math.max(baseFloorH, neededStageH);

  const simScreenW = stageW;
  const simScreenH = Math.max(140, effectiveStageH - SIM_STAGE_TOP_HUD_PX);
  const simScreenLeft = 0;
  const simScreenTop = SIM_STAGE_TOP_HUD_PX;

  const bodyMinY = floating ? minSimPanelTop : effectiveStageH - simKeysBodyH;
  const bodyMaxY = Math.max(bodyMinY, effectiveStageH - simKeysBodyH - bottomPad);

  return {
    unitScale,
    effectiveStageH,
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
