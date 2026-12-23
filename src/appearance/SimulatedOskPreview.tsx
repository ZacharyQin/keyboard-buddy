import { Focusable } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { getKeyboardWallpaperData, previewCandidates, swipeDecodeTrace } from "../backend";
import { t } from "../i18n";
import type { AppearanceConfig, OskAnchorPreset } from "../types";
import {
  computeFloatingPlacement,
  isPureNativeStockConfig,
  resolveOskTheme,
  rgbaString,
} from "./themes";

interface SimKeyDef {
  id: string;
  label: string;
  subLabel?: string;
  meta?: boolean;
  isCloseIcon?: boolean;
  widthPct?: string;
  grow?: number;
}

const SHIFT_SYMBOL_MAP: Record<string, string> = {
  "`": "~",
  "1": "!",
  "2": "@",
  "3": "#",
  "4": "$",
  "5": "%",
  "6": "^",
  "7": "&",
  "8": "*",
  "9": "(",
  "0": ")",
  "-": "_",
  "=": "+",
  "[": "{",
  "]": "}",
  "\\": "|",
  ";": ":",
  "'": "\"",
  ",": "<",
  ".": ">",
  "/": "?",
};

const COMPACT_ROWS: SimKeyDef[][] = [
  [
    { id: "1", label: "1", subLabel: "!" },
    { id: "2", label: "2", subLabel: "@" },
    { id: "3", label: "3", subLabel: "#" },
    { id: "4", label: "4", subLabel: "$" },
    { id: "5", label: "5", subLabel: "%" },
    { id: "6", label: "6", subLabel: "^" },
    { id: "7", label: "7", subLabel: "&" },
    { id: "8", label: "8", subLabel: "*" },
    { id: "9", label: "9", subLabel: "(" },
    { id: "0", label: "0", subLabel: ")" },
    { id: "Backspace", label: "⌫", meta: true, widthPct: "14.5%" },
  ],
  [
    { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
    { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
  ],
  [
    { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
    { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
    { id: "Enter", label: "↵", meta: true, widthPct: "11.4%" },
  ],
  [
    { id: "Shift", label: "⇧", meta: true, widthPct: "12.2%" },
    { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
    { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
    { id: ",", label: ",", subLabel: "<" }, { id: ".", label: ".", subLabel: ">" },
  ],
  [
    { id: "Sym", label: "#+=", meta: true, grow: 1.1 },
    { id: "Globe", label: "🌐", meta: true, grow: 1.0 },
    { id: " ", label: "简体中文", grow: 5.2 },
    { id: "Left", label: "‹", meta: true, grow: 0.9 },
    { id: "Right", label: "›", meta: true, grow: 0.9 },
    { id: "Close", label: "", meta: true, isCloseIcon: true, grow: 1.0 },
  ],
];

const FULL_ROWS: SimKeyDef[][] = [
  [
    { id: "`", label: "`", subLabel: "~" },
    { id: "1", label: "1", subLabel: "!" },
    { id: "2", label: "2", subLabel: "@" },
    { id: "3", label: "3", subLabel: "#" },
    { id: "4", label: "4", subLabel: "$" },
    { id: "5", label: "5", subLabel: "%" },
    { id: "6", label: "6", subLabel: "^" },
    { id: "7", label: "7", subLabel: "&" },
    { id: "8", label: "8", subLabel: "*" },
    { id: "9", label: "9", subLabel: "(" },
    { id: "0", label: "0", subLabel: ")" },
    { id: "-", label: "-", subLabel: "_" },
    { id: "=", label: "=", subLabel: "+" },
    { id: "Backspace", label: "⌫", meta: true, grow: 1.45 },
  ],
  [
    { id: "Tab", label: "Tab", meta: true, grow: 1.3 },
    { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
    { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
    { id: "[", label: "[", subLabel: "{" },
    { id: "]", label: "]", subLabel: "}" },
    { id: "\\", label: "\\", subLabel: "|" },
  ],
  [
    { id: "Caps", label: "Caps", meta: true, grow: 1.5 },
    { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
    { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
    { id: ";", label: ";", subLabel: ":" },
    { id: "'", label: "'", subLabel: "\"" },
    { id: "Enter", label: "Enter", meta: true, grow: 1.65 },
  ],
  [
    { id: "Shift", label: "Shift", meta: true, grow: 1.85 },
    { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
    { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
    { id: ",", label: ",", subLabel: "<" },
    { id: ".", label: ".", subLabel: ">" },
    { id: "/", label: "/", subLabel: "?" },
    { id: "ShiftR", label: "Shift", meta: true, grow: 1.85 },
  ],
  [
    { id: "Sym", label: "#+=", meta: true, grow: 1.1 },
    { id: "Globe", label: "🌐", meta: true, grow: 1.0 },
    { id: " ", label: "简体中文（拼音）", grow: 5.8 },
    { id: "Left", label: "‹", meta: true, grow: 0.9 },
    { id: "Right", label: "›", meta: true, grow: 0.9 },
    { id: "Paste", label: "📋", meta: true, grow: 1.0 },
    { id: "Close", label: "", meta: true, isCloseIcon: true, grow: 1.0 },
  ],
];

const DEFAULT_ZH_CANDS = ["你好", "游戏", "键盘", "测试", "Steam"];
const DEFAULT_EN_CANDS = ["steam", "deck", "keyboard", "hello", "game"];

const ANCHOR_HOTSPOTS: Array<{
  id: OskAnchorPreset;
  labelKey: Parameters<typeof t>[0];
  style: { left?: string; right?: string; top?: string; bottom?: string; transform?: string };
}> = [
  { id: "upper-left", labelKey: "appearanceAnchorUpperLeft", style: { left: "8px", top: "30px" } },
  { id: "center-top", labelKey: "appearanceAnchorTop", style: { left: "50%", top: "30px", transform: "translateX(-50%)" } },
  { id: "upper-right", labelKey: "appearanceAnchorUpperRight", style: { right: "8px", top: "30px" } },
  { id: "lower-left", labelKey: "appearanceAnchorLowerLeft", style: { left: "8px", bottom: "8px" } },
  { id: "center-bottom", labelKey: "appearanceAnchorBottom", style: { left: "50%", bottom: "8px", transform: "translateX(-50%)" } },
  { id: "lower-right", labelKey: "appearanceAnchorLowerRight", style: { right: "8px", bottom: "8px" } },
];

function buildSmoothSvgPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} l 0.1 0.1`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

function DismissKeyboardGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
      <rect x="2.5" y="3.5" width="15" height="9" rx="1.8" stroke="currentColor" strokeWidth="1.5" opacity="0.88" />
      <rect x="5" y="5.8" width="1.8" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="8" y="5.8" width="1.8" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="11" y="5.8" width="1.8" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="13.8" y="5.8" width="1.5" height="1.6" rx="0.4" fill="currentColor" />
      <rect x="6.2" y="8.9" width="7.6" height="1.5" rx="0.5" fill="currentColor" />
      <path d="M6.8 15L10 17.6L13.2 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SimulatedOskPreview({
  cfg,
  physicalMm,
  onLivePatch,
}: {
  cfg: AppearanceConfig;
  physicalMm: number;
  onLivePatch: (updates: Partial<AppearanceConfig>, flushImmediate?: boolean) => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const oskRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 780, h: 268 });
  const [wpDataUrl, setWpDataUrl] = useState<string>("");

  const [isDraggingBar, setIsDraggingBar] = useState(false);
  const dragOriginRef = useRef<{
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } | null>(null);

  // Interactive bilingual tap + swipe input simulation state
  const [simLang, setSimLang] = useState<"zh" | "en">("zh");
  const [shifted, setShifted] = useState(false);
  const [capsLocked, setCapsLocked] = useState(false);
  const [tapPinyin, setTapPinyin] = useState("");
  const [simPreedit, setSimPreedit] = useState("pin yin");
  const [simCands, setSimCands] = useState<string[]>(DEFAULT_ZH_CANDS);
  const [typedText, setTypedText] = useState("");
  const [lastSwipeLen, setLastSwipeLen] = useState(0);
  const [trailPts, setTrailPts] = useState<Array<{ x: number; y: number }>>([]);
  const [trailFading, setTrailFading] = useState(false);
  const [sweptKeys, setSweptKeys] = useState<string[]>([]);

  const pinyinReqRef = useRef(0);
  const swipeSessionRef = useRef<{
    active: boolean;
    startClientX: number;
    startClientY: number;
    maxDist: number;
    startKey: string;
    relPts: Array<{ x: number; y: number }>;
    clientPts: Array<{ x: number; y: number; t: number }>;
    keysHit: string[];
  } | null>(null);
  const fadeTimerRef = useRef<number | undefined>(undefined);

  // Measure inner padding-box dimensions (clientWidth/clientHeight) via ownerDocument's ResizeObserver + transition hooks
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const cw = el.clientWidth;
      const ch = el.clientHeight;
      if (cw > 80 && ch > 80) {
        setStageSize((prev) => (prev.w === cw && prev.h === ch ? prev : { w: cw, h: ch }));
      }
    };
    measure();
    const win = el.ownerDocument?.defaultView || (typeof window !== "undefined" ? window : undefined);
    const RO = (win as any)?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : undefined);
    let ro: ResizeObserver | undefined;
    if (typeof RO === "function") {
      ro = new RO(measure);
      ro?.observe(el);
    }
    win?.addEventListener("resize", measure);
    const navEl = el.closest(".kb-page-frame")?.querySelector(".kb-page-nav");
    navEl?.addEventListener("transitionend", measure);
    return () => {
      ro?.disconnect();
      win?.removeEventListener("resize", measure);
      navEl?.removeEventListener("transitionend", measure);
    };
  }, []);

  // Load actual selected custom wallpaper for live preview
  useEffect(() => {
    let cancelled = false;
    if (!cfg.enabled || !cfg.wallpaperId) {
      setWpDataUrl("");
      return;
    }
    void getKeyboardWallpaperData(cfg.wallpaperId)
      .then((res) => {
        if (!cancelled && res?.ok && res.base64 && res.mime) {
          setWpDataUrl(`data:${res.mime};base64,${res.base64}`);
        }
      })
      .catch(() => {
        if (!cancelled) setWpDataUrl("");
      });
    return () => {
      cancelled = true;
    };
  }, [cfg.enabled, cfg.wallpaperId]);

  const queryTapPinyin = (nextPy: string) => {
    setTapPinyin(nextPy);
    setLastSwipeLen(0);
    if (!nextPy) {
      pinyinReqRef.current += 1;
      setSimPreedit("");
      setSimCands(DEFAULT_ZH_CANDS);
      return;
    }
    setSimPreedit(nextPy);
    const reqId = ++pinyinReqRef.current;
    void previewCandidates(nextPy, false)
      .then((res) => {
        if (pinyinReqRef.current !== reqId) return;
        if (res?.candidates?.length) {
          setSimPreedit(res.preedit || nextPy);
          setSimCands(res.candidates.slice(0, 5));
        } else {
          setSimCands([nextPy, ...DEFAULT_ZH_CANDS.slice(0, 4)]);
        }
      })
      .catch(() => {
        if (pinyinReqRef.current === reqId) {
          setSimCands([nextPy, ...DEFAULT_ZH_CANDS.slice(0, 4)]);
        }
      });
  };

  const toggleLanguage = () => {
    pinyinReqRef.current += 1;
    if (simLang === "zh") {
      if (tapPinyin) {
        setTypedText((prev) => (prev + tapPinyin).slice(-32));
        setTapPinyin("");
      }
      setSimLang("en");
      setSimPreedit("en");
      setSimCands(DEFAULT_EN_CANDS);
      setLastSwipeLen(0);
    } else {
      setSimLang("zh");
      setShifted(false);
      setCapsLocked(false);
      setTapPinyin("");
      setSimPreedit("pin yin");
      setSimCands(DEFAULT_ZH_CANDS);
      setLastSwipeLen(0);
    }
  };

  const commitCandidate = (cand: string) => {
    if (!cand) return;
    if (simLang === "zh" && tapPinyin) {
      pinyinReqRef.current += 1;
      setTypedText((prev) => (prev + cand).slice(-32));
      setTapPinyin("");
      setSimPreedit("");
      setLastSwipeLen(0);
      return;
    }
    if (lastSwipeLen > 0) {
      setTypedText((prev) => {
        const chars = Array.from(prev);
        const kept = chars.slice(0, Math.max(0, chars.length - lastSwipeLen)).join("");
        return (kept + cand).slice(-32);
      });
      setLastSwipeLen(Array.from(cand).length);
      return;
    }
    const needSpace = simLang === "en" && /[a-zA-Z0-9]$/.test(typedText);
    const piece = needSpace ? ` ${cand}` : cand;
    setTypedText((prev) => (prev + piece).slice(-32));
    setLastSwipeLen(0);
  };

  const pureStock = isPureNativeStockConfig(cfg);
  const effCfg: AppearanceConfig = cfg.enabled
    ? cfg
    : {
        ...cfg,
        floating: false,
        compactLayout: false,
        widthPct: 100,
        keyHeightPx: 44,
        themeId: "native-compat",
        bgOpacity: 1,
        keyOpacity: 1,
        backdropBlurPx: 0,
        keyRadiusPx: 0,
        keyGapPx: 3,
        wallpaperId: "",
      };

  const theme = useMemo(() => resolveOskTheme(effCfg), [effCfg]);
  const effFloating = Boolean(cfg.enabled && effCfg.floating);
  const effCompact = Boolean(effFloating && effCfg.compactLayout);
  const effWidthPct = effFloating ? effCfg.widthPct : 100;
  const effKeyHeightPx = effFloating ? effCfg.keyHeightPx : 44;
  const rows = effCompact ? COMPACT_ROWS : FULL_ROWS;

  // Proportional scaling factor from real 854px Deck viewport to stageSize.w
  const stageTopHud = 26;
  const usableH = Math.max(160, stageSize.h - stageTopHud);
  const rawHorizScale = stageSize.w / 854;
  const imeRowBaseH = Math.max(25, Math.min(33, Math.round(effKeyHeightPx * 0.66)));
  const imeBottomGapBase = pureStock ? 0 : effFloating ? 5 : 3;
  const row0BaseH = effCompact ? Math.round(effKeyHeightPx * 0.96) : effKeyHeightPx;
  const panelPadBase = pureStock ? 2.5 : 5;
  const keysBodyBaseH =
    panelPadBase * 2 +
    (row0BaseH + effCfg.keyGapPx) +
    4 * (effKeyHeightPx + effCfg.keyGapPx);
  const totalBaseH = keysBodyBaseH + (imeRowBaseH + effCfg.keyGapPx + imeBottomGapBase);

  const maxVertScale = (usableH - (effFloating ? 14 : 2)) / Math.max(160, totalBaseH);
  const unitScale = Math.min(rawHorizScale, maxVertScale);

  const simPanelW = effFloating ? Math.round(stageSize.w * (effWidthPct / 100)) : stageSize.w;
  const simKeyH = Math.max(16, Number((effKeyHeightPx * unitScale).toFixed(1)));
  const simRow0H = effCompact ? Math.max(15, Number((simKeyH * 0.96).toFixed(1))) : simKeyH;
  const simImeH = Math.max(14, Number((imeRowBaseH * unitScale).toFixed(1)));
  const simImeBottomGap = pureStock ? 0 : Math.max(2, Math.round(imeBottomGapBase * unitScale));
  const simGap = Number((effCfg.keyGapPx * unitScale).toFixed(2));
  const simPad = Number((simGap * 0.5).toFixed(2));
  const simRadius = pureStock ? 0 : Math.max(0, Number((effCfg.keyRadiusPx * unitScale).toFixed(1)));
  const simPanelPad = pureStock ? Math.max(1, Math.round(2 * unitScale)) : Math.max(3, Math.round(5 * unitScale));

  const simImeTotalH = Math.round(simImeH + simGap + simImeBottomGap);
  const simKeysBodyH = Math.round(
    simPanelPad * 2 +
      (simRow0H + simGap) +
      4 * (simKeyH + simGap),
  );
  const simPanelH = simKeysBodyH + simImeTotalH;

  const activeAnchor: OskAnchorPreset = effCfg.anchor;
  const activeCustomX = effCfg.customX;
  const activeCustomY = effCfg.customY;

  const minX = effFloating ? 8 : 0;
  const maxX = Math.max(minX, stageSize.w - simPanelW - (effFloating ? 8 : 0));
  const minY = effFloating ? stageTopHud + (effCfg.dragBarEnabled ? 13 : 5) : stageSize.h - simPanelH;
  const maxY = Math.max(minY, stageSize.h - simPanelH - (effFloating ? 6 : 0));

  let simLeft = 0;
  let simTop = maxY;
  if (effFloating) {
    const virt = computeFloatingPlacement({
      viewportWidth: 854,
      viewportHeight: 534,
      panelHeight: keysBodyBaseH,
      widthPct: effWidthPct,
      anchor: activeAnchor,
      customX: activeCustomX,
      customY: activeCustomY,
    });
    const virtMaxX = Math.max(1, 854 - virt.targetWidth - 16);
    const virtMaxY = Math.max(1, 534 - keysBodyBaseH - 16);
    const nx = activeAnchor === "custom" ? activeCustomX : Math.max(0, Math.min(1, (virt.left - 8) / virtMaxX));
    const ny = activeAnchor === "custom" ? activeCustomY : Math.max(0, Math.min(1, (virt.top - 8) / virtMaxY));
    simLeft = Math.round(minX + nx * (maxX - minX));
    simTop = Math.round(minY + ny * (maxY - minY));
  }

  // Exact visual token formulas matching OskAppearanceController.ts & Stock SteamOS DefaultTheme (#23262e / #0e141b / #000000)
  const hasWallpaper = Boolean(cfg.enabled && !pureStock && wpDataUrl);
  const scrimAlpha = pureStock ? 1 : hasWallpaper ? effCfg.wallpaperScrim : effCfg.bgOpacity;
  const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;
  const keyAlpha = pureStock ? 1 : effCfg.keyOpacity;
  const keyFill = rgbaString(theme.keyRgb, keyAlpha);
  const metaKeyFill = rgbaString(theme.metaKeyRgb, pureStock ? 1 : Math.min(1, keyAlpha + 0.04));

  const flatStockKeys =
    pureStock ||
    (theme.respectNativeColors && effCfg.keyRadiusPx === 0 && !hasWallpaper && keyAlpha >= 0.98);
  const keyBorderAlpha = Number(Math.max(0.11, Math.min(0.32, 0.1 + keyAlpha * 0.14)).toFixed(3));
  const keyBorder = flatStockKeys ? "transparent" : `rgba(255, 255, 255, ${keyBorderAlpha})`;
  const keyShadow = flatStockKeys
    ? "none"
    : "inset 0 1px 0 rgba(255,255,255,0.14), 0 1px 2px rgba(0,0,0,0.32)";

  const imeBaseRgb: [number, number, number] = theme.keyRgb;
  const imePillAlpha = pureStock
    ? 1
    : Number(Math.max(0.05, Math.min(0.96, keyAlpha * (0.24 + 0.74 * scrimAlpha))).toFixed(3));
  const imePillFill = rgbaString(imeBaseRgb, imePillAlpha);
  const imePrimaryBorder = flatStockKeys
    ? "transparent"
    : rgbaString(theme.accentRgb, Math.max(0.32, imePillAlpha * 0.8));

  // Proportional typography scaling matching OskAppearanceController.ts
  const baseMainFont = Math.max(11.6, Math.min(16.2, 8.8 + effWidthPct * 0.052 + (effKeyHeightPx - 40) * 0.13));
  const simKeyFontPx = Math.max(8.2, Number((baseMainFont * unitScale).toFixed(1)));
  const simNumFontPx = Math.max(7.8, Number(((baseMainFont - 0.8) * unitScale).toFixed(1)));
  const simSubFontPx = Math.max(6.2, Number((baseMainFont * 0.64 * unitScale).toFixed(1)));
  const simModFontPx = Math.max(7.4, Number((baseMainFont * 0.82 * unitScale).toFixed(1)));
  const simIconPx = Math.max(10, Math.round(baseMainFont * 1.12 * unitScale));

  const baseImeFont = Math.max(11.2, Math.min(15.0, 8.6 + effWidthPct * 0.062));
  const simImeFontPx = Math.max(8.0, Number((baseImeFont * unitScale).toFixed(1)));
  const simPreeditFontPx = Math.max(7.2, Number(((baseImeFont - 1.5) * unitScale).toFixed(1)));
  const imeRightGuardCss = pureStock ? "0%" : effCompact ? "14.5%" : effFloating ? "8.5%" : "6.5%";

  const isUpper = shifted || capsLocked;

  const computeNormFromPointer = (clientX: number, clientY: number) => {
    const orig = dragOriginRef.current;
    if (!orig) return null;
    const nextL = Math.max(orig.minX, Math.min(orig.maxX, orig.startLeft + (clientX - orig.startX)));
    const nextT = Math.max(orig.minY, Math.min(orig.maxY, orig.startTop + (clientY - orig.startY)));
    const nx = Number(Math.max(0, Math.min(1, (nextL - orig.minX) / Math.max(1, orig.maxX - orig.minX))).toFixed(4));
    const ny = Number(Math.max(0, Math.min(1, (nextT - orig.minY) / Math.max(1, orig.maxY - orig.minY))).toFixed(4));
    return { x: nx, y: ny };
  };

  const onDragBarDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!effFloating) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragOriginRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startLeft: simLeft,
      startTop: simTop,
      minX,
      maxX,
      minY,
      maxY,
    };
    setIsDraggingBar(true);
  };

  const onDragBarMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const next = computeNormFromPointer(e.clientX, e.clientY);
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    onLivePatch({ anchor: "custom", customX: next.x, customY: next.y }, false);
  };

  const onDragBarUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const finalPos = computeNormFromPointer(e.clientX, e.clientY);
    dragOriginRef.current = null;
    if (finalPos) {
      onLivePatch({ anchor: "custom", customX: finalPos.x, customY: finalPos.y }, true);
    }
    setIsDraggingBar(false);
  };

  const hitKeyAtPoint = (clientX: number, clientY: number): string => {
    const doc = oskRef.current?.ownerDocument || document;
    const el = doc.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const keyNode = el?.closest?.("[data-sim-key]") as HTMLElement | null;
    return keyNode?.getAttribute("data-sim-key") || "";
  };

  const handleSingleKeyTap = (k: string) => {
    if (!k) return;
    if (k === "Globe") {
      toggleLanguage();
      return;
    }
    if (k === "Shift" || k === "ShiftR") {
      setShifted((prev) => !prev);
      return;
    }
    if (k === "Caps") {
      setCapsLocked((prev) => !prev);
      setShifted(false);
      return;
    }
    if (k === "Backspace") {
      if (simLang === "zh" && tapPinyin) {
        queryTapPinyin(tapPinyin.slice(0, -1));
      } else {
        setTypedText((prev) => Array.from(prev).slice(0, -1).join(""));
        setLastSwipeLen(0);
      }
      return;
    }
    if (k === " ") {
      if (simLang === "zh" && tapPinyin) {
        commitCandidate(simCands[0] || tapPinyin);
      } else {
        setTypedText((prev) => `${prev} `.slice(-32));
        setLastSwipeLen(0);
      }
      return;
    }
    if (k === "Enter") {
      if (simLang === "zh" && tapPinyin) {
        pinyinReqRef.current += 1;
        setTypedText((prev) => (prev + tapPinyin).slice(-32));
        setTapPinyin("");
        setSimPreedit("");
        setLastSwipeLen(0);
      }
      return;
    }
    if (k === "Close" || k === "Tab" || k === "Sym" || k === "Left" || k === "Right" || k === "Paste") {
      return;
    }

    // Letter key tap
    if (/^[a-z]$/.test(k)) {
      if (simLang === "zh" && !isUpper) {
        queryTapPinyin((tapPinyin + k).slice(0, 24));
      } else {
        const ch = isUpper ? k.toUpperCase() : k;
        setTypedText((prev) => (prev + ch).slice(-32));
        setLastSwipeLen(0);
        if (shifted) setShifted(false);
        if (simLang === "en") {
          setSimPreedit(ch);
        }
      }
      return;
    }

    // Number / punctuation key tap
    if (k.length === 1) {
      if (simLang === "zh" && tapPinyin && !shifted && /^[1-5]$/.test(k)) {
        const idx = Number(k) - 1;
        if (simCands[idx]) {
          commitCandidate(simCands[idx]);
          return;
        }
      }
      let outChar = shifted && SHIFT_SYMBOL_MAP[k] ? SHIFT_SYMBOL_MAP[k] : k;
      if (simLang === "zh" && !shifted) {
        if (k === ",") outChar = "，";
        else if (k === ".") outChar = "。";
      }
      if (simLang === "zh" && tapPinyin) {
        const committed = simCands[0] || tapPinyin;
        pinyinReqRef.current += 1;
        setTypedText((prev) => (prev + committed + outChar).slice(-32));
        setTapPinyin("");
        setSimPreedit("");
      } else {
        setTypedText((prev) => (prev + outChar).slice(-32));
      }
      setLastSwipeLen(0);
      if (shifted) setShifted(false);
    }
  };

  const onKeysPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const panelEl = oskRef.current;
    if (!panelEl) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.(".kb-sim-dragbar") || target?.closest?.(".kb-sim-ime-row")) return;

    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    if (fadeTimerRef.current !== undefined) {
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = undefined;
    }

    const panelRect = panelEl.getBoundingClientRect();
    const rx = e.clientX - panelRect.left;
    const ry = e.clientY - panelRect.top;
    const k = hitKeyAtPoint(e.clientX, e.clientY);
    const initialHit = /^[a-z]$/.test(k) ? [k] : [];

    setTrailFading(false);
    setTrailPts([{ x: rx, y: ry }]);
    setSweptKeys(initialHit);

    swipeSessionRef.current = {
      active: true,
      startClientX: e.clientX,
      startClientY: e.clientY,
      maxDist: 0,
      startKey: k,
      relPts: [{ x: rx, y: ry }],
      clientPts: [{ x: Number(e.clientX.toFixed(2)), y: Number(e.clientY.toFixed(2)), t: Math.round(performance.now()) }],
      keysHit: [...initialHit],
    };
  };

  const onKeysPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const sess = swipeSessionRef.current;
    const panelEl = oskRef.current;
    if (!sess?.active || !panelEl) return;

    const dx0 = e.clientX - sess.startClientX;
    const dy0 = e.clientY - sess.startClientY;
    const dist0 = Math.hypot(dx0, dy0);
    if (dist0 > sess.maxDist) sess.maxDist = dist0;

    const lastC = sess.clientPts[sess.clientPts.length - 1];
    if (Math.hypot(e.clientX - lastC.x, e.clientY - lastC.y) < 2.5) return;

    const panelRect = panelEl.getBoundingClientRect();
    const rx = Math.max(0, Math.min(panelRect.width, e.clientX - panelRect.left));
    const ry = Math.max(0, Math.min(panelRect.height, e.clientY - panelRect.top));

    sess.relPts.push({ x: rx, y: ry });
    sess.clientPts.push({ x: Number(e.clientX.toFixed(2)), y: Number(e.clientY.toFixed(2)), t: Math.round(performance.now()) });
    setTrailPts([...sess.relPts]);

    const k = hitKeyAtPoint(e.clientX, e.clientY);
    if (/^[a-z]$/.test(k) && sess.keysHit[sess.keysHit.length - 1] !== k) {
      sess.keysHit.push(k);
      setSweptKeys([...sess.keysHit]);
    }
  };

  const finishKeysPointer = () => {
    const sess = swipeSessionRef.current;
    const panelEl = oskRef.current;
    if (!sess?.active) return;
    sess.active = false;
    swipeSessionRef.current = null;

    setTrailFading(true);
    fadeTimerRef.current = window.setTimeout(() => {
      setTrailPts([]);
      setSweptKeys([]);
      setTrailFading(false);
    }, 340);

    // Single-key tap typing (点选打字)
    if (sess.maxDist < 11) {
      setTrailPts([]);
      handleSingleKeyTap(sess.startKey);
      return;
    }

    // Multi-key swipe gesture -> live pitch-canonical decode via swipeDecodeTrace(sensitive=true)!
    const fallbackSeq = sess.keysHit.join("");
    if (fallbackSeq) setSimPreedit(sess.keysHit.join(" "));

    if (panelEl && sess.clientPts.length >= 3) {
      const keyBoxes: Array<{ key: string; x: number; y: number; width: number; height: number }> = [];
      for (const node of Array.from(panelEl.querySelectorAll<HTMLElement>("[data-sim-key]"))) {
        const k = node.getAttribute("data-sim-key") || "";
        if (/^[a-z]$/.test(k)) {
          const r = node.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            keyBoxes.push({ key: k, x: r.left, y: r.top, width: r.width, height: r.height });
          }
        }
      }
      if (keyBoxes.length === 26) {
        const decodeLang = simLang === "en" ? "en" : "pinyin";
        void swipeDecodeTrace(
          decodeLang,
          {
            mode: "touch",
            sensitive: true,
            points: { touch: sess.clientPts, left: [], right: [] },
          },
          keyBoxes,
        )
          .then((res) => {
            if (res?.ok && res.candidates?.length) {
              const topWord = res.candidates[0] || res.word || "";
              setTapPinyin("");
              setSimCands(res.candidates.slice(0, 5));
              setSimPreedit(res.pinyin || res.word || fallbackSeq);
              setTypedText((prev) => {
                const needSpace = decodeLang === "en" && /[a-zA-Z0-9]$/.test(prev);
                const piece = needSpace ? ` ${topWord}` : topWord;
                setLastSwipeLen(Array.from(topWord).length);
                return (prev + piece).slice(-32);
              });
            } else if (fallbackSeq) {
              setSimCands([fallbackSeq, ...simCands.slice(0, 4)]);
            }
          })
          .catch(() => {
            if (fallbackSeq) setSimCands([fallbackSeq, ...simCands.slice(0, 4)]);
          });
      }
    }
  };

  const svgPath = useMemo(() => buildSmoothSvgPath(trailPts), [trailPts]);

  const spaceLabel =
    simLang === "en"
      ? effCompact
        ? "English · Swipe / Tap"
        : "English (US)"
      : effCompact
        ? "简体中文 · 点按/划词"
        : "简体中文（拼音）";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div ref={stageRef} className="kb-sim-stage" aria-label={t("appearancePreviewStage")}>
        {/* Simulated SteamOS Top HUD Bar with Bilingual Switcher */}
        <div className="kb-sim-hud">
          <div style={{ display: "flex", alignItems: "center", gap: 7, minWidth: 0 }}>
            <span className="kb-sim-hud-badge">
              {!cfg.enabled
                ? t("simStageStockOff")
                : effFloating
                  ? t("simStageBadge", {
                      width: effWidthPct,
                      mm: physicalMm,
                      height: effKeyHeightPx,
                      gap: effCfg.keyGapPx,
                    })
                  : t("appearanceModeDocked")}
            </span>
            <Focusable
              noFocusRing
              className="kb-sim-lang-btn"
              onActivate={toggleLanguage}
              onOKButton={toggleLanguage}
              onClick={toggleLanguage}
              onOKActionDescription={t("simToggleLang")}
              role="button"
              aria-label={t("simToggleLang")}
            >
              🌐 {simLang === "zh" ? "拼 中" : "EN"}
            </Focusable>
          </div>
          <div className="kb-sim-hud-output">
            <span className="kb-muted" style={{ fontSize: "9px", flexShrink: 0 }}>
              {t("simPreviewLabel")}
            </span>
            <span className="kb-sim-hud-typed">
              {typedText
                ? `${typedText}${tapPinyin ? ` [${tapPinyin}]` : ""}`
                : tapPinyin
                  ? `[${tapPinyin}] → ${simCands[0] || ""}`
                  : t("simPreviewPlaceholder")}
            </span>
            {(typedText || tapPinyin) && (
              <span
                className="kb-sim-hud-clear"
                role="button"
                onClick={() => {
                  setTypedText("");
                  setTapPinyin("");
                  setLastSwipeLen(0);
                  setSimPreedit(simLang === "zh" ? "pin yin" : "en");
                }}
              >
                ×
              </span>
            )}
          </div>
        </div>

        {/* Colorful Mock Steam Workshop Backdrop */}
        <div className="kb-sim-backdrop" aria-hidden="true">
          <div className="kb-sim-workshop-card c1">
            <div className="kb-sim-art" />
            <span style={{ width: "74%" }} />
            <span style={{ width: "52%" }} />
          </div>
          <div className="kb-sim-workshop-card c2">
            <div className="kb-sim-art" />
            <span style={{ width: "82%" }} />
            <span style={{ width: "60%" }} />
          </div>
          <div className="kb-sim-workshop-card c3">
            <div className="kb-sim-art" />
            <span style={{ width: "68%" }} />
            <span style={{ width: "46%" }} />
          </div>
        </div>

        {/* 6 Interactive Snap Anchor Hotspots */}
        {effFloating &&
          ANCHOR_HOTSPOTS.map((spot) => (
            <Focusable
              key={spot.id}
              noFocusRing
              className={`kb-screen-anchor-dot${effCfg.anchor === spot.id ? " active" : ""}`}
              style={spot.style}
              onActivate={() => onLivePatch({ anchor: spot.id }, true)}
              onOKButton={() => onLivePatch({ anchor: spot.id }, true)}
              onOKActionDescription={t(spot.labelKey)}
              onClick={() => onLivePatch({ anchor: spot.id }, true)}
              aria-label={t(spot.labelKey)}
            >
              <span />
            </Focusable>
          ))}

        {/* Live Simulated Keyboard Panel — 100% edge-to-edge when docked, fluid % when floating */}
        <div
          ref={oskRef}
          className={`kb-sim-osk${effFloating ? " floating" : " docked"}`}
          style={{
            ...(effFloating
              ? {
                  left: `${simLeft}px`,
                  top: `${simTop}px`,
                  right: "auto",
                  bottom: "auto",
                  width: `${effWidthPct}%`,
                }
              : {
                  left: "0px",
                  right: "0px",
                  bottom: "0px",
                  top: "auto",
                  width: "100%",
                }),
            padding: pureStock ? "3px 3px 1px 1px" : `${simPanelPad}px`,
            borderRadius: effFloating ? `${Math.max(8, Math.round(15 * unitScale))}px` : "0px",
            boxShadow: effFloating
              ? "0 12px 32px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.14)"
              : "none",
            backdropFilter:
              cfg.enabled && !pureStock && effCfg.backdropBlurPx > 0
                ? `blur(${Math.round(effCfg.backdropBlurPx * 0.75)}px)`
                : "none",
            WebkitBackdropFilter:
              cfg.enabled && !pureStock && effCfg.backdropBlurPx > 0
                ? `blur(${Math.round(effCfg.backdropBlurPx * 0.75)}px)`
                : "none",
            transition: isDraggingBar
              ? "none"
              : "left 160ms cubic-bezier(0.22, 1, 0.36, 1), top 160ms cubic-bezier(0.22, 1, 0.36, 1), width 140ms ease",
          }}
          onPointerDown={onKeysPointerDown}
          onPointerMove={onKeysPointerMove}
          onPointerUp={finishKeysPointer}
          onPointerCancel={finishKeysPointer}
        >
          {/* Underlay Stack: Custom Wallpaper + Scrim */}
          <div className="kb-sim-underlay" aria-hidden="true">
            {hasWallpaper && (
              <div
                className="kb-sim-wallpaper"
                style={{
                  backgroundImage: `url("${wpDataUrl}")`,
                  backgroundSize: effCfg.wallpaperFit,
                  backgroundPosition: `50% ${effCfg.wallpaperPosY}%`,
                  filter: effCfg.wallpaperBlurPx > 0 ? `blur(${Math.round(effCfg.wallpaperBlurPx * unitScale)}px)` : "none",
                  transform: effCfg.wallpaperBlurPx > 0 ? "scale(1.06)" : "none",
                }}
              />
            )}
            <div
              className="kb-sim-scrim"
              style={{ background: rgbaString(scrimRgb, scrimAlpha) }}
            />
          </div>

          {/* Non-Intrusive Auto-Dimming Top Drag Bar */}
          {effFloating && effCfg.dragBarEnabled && (
            <div
              className={`kb-sim-dragbar${isDraggingBar ? " is-dragging" : ""}`}
              style={{ ["--sim-accent" as any]: theme.accentHex }}
              onPointerDown={onDragBarDown}
              onPointerMove={onDragBarMove}
              onPointerUp={onDragBarUp}
              onPointerCancel={onDragBarUp}
            />
          )}

          {/* Simulated Row_IME Candidate Bar (with right-guard inset clear of Backspace!) */}
          <div
            className="kb-sim-ime-row"
            style={{
              height: `${simImeH + simGap}px`,
              marginBottom: `${simImeBottomGap}px`,
              paddingRight: imeRightGuardCss,
            }}
          >
            <div
              className="kb-sim-ime-preedit"
              style={{
                padding: `${simPad}px`,
                fontSize: `${simPreeditFontPx}px`,
                color: pureStock ? "#ffffff" : theme.accentHex,
              }}
            >
              <span>{simPreedit || (simLang === "zh" ? "拼" : "EN")}</span>
            </div>
            {Array.from({ length: 5 }, (_, idx) => {
              const cand = simCands[idx] || "";
              return (
                <div
                  key={idx}
                  className="kb-sim-ime-cell"
                  style={{ padding: `${simPad}px` }}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    commitCandidate(cand);
                  }}
                >
                  <div
                    className="kb-sim-ime-pill"
                    style={{
                      background: imePillFill,
                      borderRadius: `${pureStock ? 0 : Math.max(2, Number((simRadius * 0.82).toFixed(1)))}px`,
                      borderColor: idx === 0 ? imePrimaryBorder : keyBorder,
                      boxShadow: flatStockKeys ? "none" : "inset 0 1px 0 rgba(255, 255, 255, 0.09)",
                      fontSize: `${simImeFontPx}px`,
                      color: theme.keyTextHex,
                    }}
                  >
                    <span>{cand || "·"}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Simulated Key Rows with Proportional Fonts, Top-Right Secondary Symbols & Stock Fidelity */}
          {rows.map((row, rIdx) => {
            const rowOuterH = (rIdx === 0 ? simRow0H : simKeyH) + simGap;
            const isCompactRow2 = effCompact && rIdx === 2;
            return (
              <div
                key={rIdx}
                className="kb-sim-row"
                style={{
                  height: `${rowOuterH}px`,
                  paddingLeft: isCompactRow2 ? "2.6%" : "0px",
                }}
              >
                {row.map((k) => {
                  const isSwept = sweptKeys.includes(k.id);
                  const isShiftActive =
                    (k.id === "Shift" || k.id === "ShiftR") && shifted
                      ? true
                      : k.id === "Caps" && capsLocked;
                  const displayMain =
                    k.id === " "
                      ? spaceLabel
                      : /^[a-z]$/.test(k.id)
                        ? isUpper
                          ? k.label.toUpperCase()
                          : k.label
                        : shifted && k.subLabel
                          ? k.subLabel
                          : k.label;
                  const displaySub = !shifted && k.subLabel ? k.subLabel : undefined;

                  return (
                    <div
                      key={k.id}
                      data-sim-key={k.id}
                      className="kb-sim-key-wrap"
                      style={{
                        padding: pureStock ? "1px 1px 1.5px 1.5px" : `${simPad}px`,
                        ...(k.widthPct
                          ? { flex: "0 0 auto", width: k.widthPct }
                          : { flex: `${k.grow ?? 1} 1 0` }),
                      }}
                    >
                      <div
                        className={`kb-sim-keycap${isSwept ? " swept" : ""}`}
                        style={{
                          position: "relative",
                          borderRadius: `${simRadius}px`,
                          background: isShiftActive
                            ? rgbaString(theme.accentRgb, 0.34)
                            : k.meta
                              ? metaKeyFill
                              : keyFill,
                          borderColor: isSwept || isShiftActive ? theme.accentHex : keyBorder,
                          color: theme.keyTextHex,
                          fontSize: `${k.meta ? simModFontPx : rIdx === 0 ? simNumFontPx : simKeyFontPx}px`,
                          boxShadow: isSwept
                            ? `0 0 8px ${rgbaString(theme.accentRgb, 0.55)}, inset 0 1px 0 rgba(255,255,255,0.28)`
                            : keyShadow,
                        }}
                      >
                        {displaySub && (
                          <span
                            className="kb-sim-sublabel"
                            style={{
                              fontSize: `${simSubFontPx}px`,
                            }}
                          >
                            {displaySub}
                          </span>
                        )}
                        {k.isCloseIcon ? (
                          <DismissKeyboardGlyph size={simIconPx} />
                        ) : (
                          <span style={displaySub ? { transform: "translateY(1px)" } : undefined}>
                            {displayMain}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}

          {/* Glowing Bezier Swipe Light-Trail SVG Overlay */}
          {svgPath && (
            <svg
              className="kb-sim-trail-svg"
              aria-hidden="true"
              style={{
                opacity: trailFading ? 0 : 1,
                transition: trailFading ? "opacity 320ms ease-out" : "none",
              }}
            >
              <path
                d={svgPath}
                fill="none"
                stroke={theme.trailTouchHex}
                strokeWidth={7}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.28}
              />
              <path
                d={svgPath}
                fill="none"
                stroke={theme.trailTouchHex}
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity={0.95}
              />
            </svg>
          )}
        </div>
      </div>
    </div>
  );
}
