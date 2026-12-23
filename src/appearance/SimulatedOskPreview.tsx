import { Focusable } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { getKeyboardWallpaperData, swipeDecodeTrace } from "../backend";
import { t } from "../i18n";
import type { AppearanceConfig, OskAnchorPreset } from "../types";
import { computeFloatingPlacement, resolveOskTheme, rgbaString } from "./themes";

interface SimKeyDef {
  id: string;
  label: string;
  meta?: boolean;
  widthPct?: string;
  grow?: number;
}

const COMPACT_ROWS: SimKeyDef[][] = [
  [
    { id: "1", label: "1" }, { id: "2", label: "2" }, { id: "3", label: "3" }, { id: "4", label: "4" }, { id: "5", label: "5" },
    { id: "6", label: "6" }, { id: "7", label: "7" }, { id: "8", label: "8" }, { id: "9", label: "9" }, { id: "0", label: "0" },
    { id: "Backspace", label: "⌫", meta: true, widthPct: "13.5%" },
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
    { id: ",", label: "," }, { id: ".", label: "." },
  ],
  [
    { id: "Sym", label: "#+=", meta: true, grow: 1.1 },
    { id: "Globe", label: "🌐", meta: true, grow: 1.0 },
    { id: " ", label: "简体中文 · 滑动试写", grow: 5.2 },
    { id: "Left", label: "‹", meta: true, grow: 0.9 },
    { id: "Right", label: "›", meta: true, grow: 0.9 },
    { id: "Close", label: "⌄", meta: true, grow: 1.0 },
  ],
];

const FULL_ROWS: SimKeyDef[][] = [
  [
    { id: "`", label: "·" },
    { id: "1", label: "1" }, { id: "2", label: "2" }, { id: "3", label: "3" }, { id: "4", label: "4" }, { id: "5", label: "5" },
    { id: "6", label: "6" }, { id: "7", label: "7" }, { id: "8", label: "8" }, { id: "9", label: "9" }, { id: "0", label: "0" },
    { id: "-", label: "-" }, { id: "=", label: "=" },
    { id: "Backspace", label: "⌫", meta: true, grow: 1.45 },
  ],
  [
    { id: "Tab", label: "Tab", meta: true, grow: 1.3 },
    { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
    { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
    { id: "[", label: "[" }, { id: "]", label: "]" }, { id: "\\", label: "\\" },
  ],
  [
    { id: "Caps", label: "Caps", meta: true, grow: 1.5 },
    { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
    { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
    { id: ";", label: ";" }, { id: "'", label: "'" },
    { id: "Enter", label: "Enter", meta: true, grow: 1.65 },
  ],
  [
    { id: "Shift", label: "Shift", meta: true, grow: 1.85 },
    { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
    { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
    { id: ",", label: "," }, { id: ".", label: "." }, { id: "/", label: "/" },
    { id: "ShiftR", label: "Shift", meta: true, grow: 1.85 },
  ],
  [
    { id: "Sym", label: "#+=", meta: true, grow: 1.1 },
    { id: "Globe", label: "🌐", meta: true, grow: 1.0 },
    { id: " ", label: "简体中文（拼音）", grow: 5.8 },
    { id: "Left", label: "‹", meta: true, grow: 0.9 },
    { id: "Right", label: "›", meta: true, grow: 0.9 },
    { id: "Paste", label: "📋", meta: true, grow: 1.0 },
    { id: "Close", label: "⌄", meta: true, grow: 1.0 },
  ],
];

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
  const [stageSize, setStageSize] = useState({ w: 778, h: 232 });
  const [wpDataUrl, setWpDataUrl] = useState<string>("");

  // Zero-jitter drag state: draftCfg in parent updates synchronously on every frame!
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

  // Live swipe / tap simulation state
  const [simPreedit, setSimPreedit] = useState("wo men shi");
  const [simCands, setSimCands] = useState<string[]>(["我们是", "人工智能", "黑神话悟空", "你好", "键盘"]);
  const [typedText, setTypedText] = useState("");
  const [trailPts, setTrailPts] = useState<Array<{ x: number; y: number }>>([]);
  const [trailFading, setTrailFading] = useState(false);
  const [sweptKeys, setSweptKeys] = useState<string[]>([]);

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

  // Measure real stage container size
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 80 && r.height > 80) {
        setStageSize({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    };
    measure();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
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



  const theme = useMemo(() => resolveOskTheme(cfg), [cfg]);
  const effFloating = Boolean(cfg.enabled && cfg.floating);
  const effCompact = Boolean(effFloating && cfg.compactLayout);
  const effWidthPct = effFloating ? cfg.widthPct : 100;
  const rows = effCompact ? COMPACT_ROWS : FULL_ROWS;

  // Proportional scaling factor from real 854px Deck viewport to stageSize.w
  const stageTopHud = 26;
  const usableH = Math.max(140, stageSize.h - stageTopHud);
  const rawHorizScale = stageSize.w / 854;
  // Estimate native unscaled panel height in 854x534 space
  const imeRowBaseH = Math.max(25, Math.min(34, Math.round(cfg.keyHeightPx * 0.68)));
  const row0BaseH = effCompact ? Math.round(cfg.keyHeightPx * 0.78) : cfg.keyHeightPx;
  const totalBaseH =
    11 +
    (imeRowBaseH + cfg.keyGapPx) +
    (row0BaseH + cfg.keyGapPx) +
    4 * (cfg.keyHeightPx + cfg.keyGapPx);
  // Fit comfortably inside stage height so even 54px max keyHeight never overflows the stage
  const maxVertScale = (usableH * 0.84) / Math.max(160, totalBaseH);
  const unitScale = Math.min(rawHorizScale, maxVertScale);

  const simPanelW = effFloating ? Math.round(stageSize.w * (effWidthPct / 100)) : stageSize.w;
  const simKeyH = Math.max(15, Number((cfg.keyHeightPx * unitScale).toFixed(1)));
  const simRow0H = effCompact ? Math.max(13, Number((simKeyH * 0.78).toFixed(1))) : simKeyH;
  const simImeH = Math.max(14, Number((imeRowBaseH * unitScale).toFixed(1)));
  const simGap = Number((cfg.keyGapPx * unitScale).toFixed(2));
  const simPad = Number((simGap * 0.5).toFixed(2));
  const simRadius = Math.max(0, Number((cfg.keyRadiusPx * unitScale).toFixed(1)));
  const simPanelPad = Math.max(3, Math.round(5 * unitScale));

  const simPanelH = Math.round(
    simPanelPad * 2 +
      (simImeH + simGap) +
      (simRow0H + simGap) +
      4 * (simKeyH + simGap),
  );

  // Compute placement inside the stage directly from synchronous draftCfg (zero snap-back gap!)
  const activeAnchor: OskAnchorPreset = cfg.anchor;
  const activeCustomX = cfg.customX;
  const activeCustomY = cfg.customY;

  const minX = effFloating ? 8 : 0;
  const maxX = Math.max(minX, stageSize.w - simPanelW - (effFloating ? 8 : 0));
  const minY = effFloating ? stageTopHud + (cfg.dragBarEnabled ? 13 : 5) : stageSize.h - simPanelH;
  const maxY = Math.max(minY, stageSize.h - simPanelH - (effFloating ? 6 : 0));

  let simLeft = 0;
  let simTop = maxY;
  if (effFloating) {
    const virt = computeFloatingPlacement({
      viewportWidth: 854,
      viewportHeight: 534,
      panelHeight: totalBaseH,
      widthPct: effWidthPct,
      anchor: activeAnchor,
      customX: activeCustomX,
      customY: activeCustomY,
    });
    const virtMaxX = Math.max(1, 854 - virt.targetWidth - 16);
    const virtMaxY = Math.max(1, 534 - totalBaseH - 16);
    const nx = activeAnchor === "custom" ? activeCustomX : Math.max(0, Math.min(1, (virt.left - 8) / virtMaxX));
    const ny = activeAnchor === "custom" ? activeCustomY : Math.max(0, Math.min(1, (virt.top - 8) / virtMaxY));
    simLeft = Math.round(minX + nx * (maxX - minX));
    simTop = Math.round(minY + ny * (maxY - minY));
  }

  // Exact visual token formulas matching OskAppearanceController.ts
  const hasWallpaper = Boolean(cfg.enabled && wpDataUrl);
  const scrimAlpha = cfg.enabled ? (hasWallpaper ? cfg.wallpaperScrim : cfg.bgOpacity) : 0.94;
  const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;
  const keyAlpha = cfg.enabled ? cfg.keyOpacity : 0.95;
  const baseKeyRgb: [number, number, number] = !cfg.enabled || theme.respectNativeColors ? [35, 42, 52] : theme.keyRgb;
  const metaKeyRgb: [number, number, number] = !cfg.enabled || theme.respectNativeColors ? [24, 30, 39] : theme.metaKeyRgb;
  const keyFill = rgbaString(baseKeyRgb, keyAlpha);
  const metaKeyFill = rgbaString(metaKeyRgb, Math.min(1, keyAlpha + 0.04));
  const keyBorderAlpha = Number(Math.max(0.11, Math.min(0.32, 0.1 + keyAlpha * 0.14)).toFixed(3));
  const keyBorder = `rgba(255, 255, 255, ${keyBorderAlpha})`;

  const imeBaseRgb: [number, number, number] = !cfg.enabled || theme.respectNativeColors ? [22, 29, 39] : theme.keyRgb;
  const imePillAlpha = Number(Math.max(0.05, Math.min(0.95, keyAlpha * (0.24 + 0.72 * scrimAlpha))).toFixed(3));
  const imePillFill = rgbaString(imeBaseRgb, imePillAlpha);
  const imePrimaryBorder = rgbaString(theme.accentRgb, Math.max(0.32, imePillAlpha * 0.8));

  const baseImeFont = Math.max(11.4, Math.min(15.2, 8.8 + effWidthPct * 0.064));
  const simImeFontPx = Math.max(8.2, Number((baseImeFont * Math.max(0.72, unitScale)).toFixed(1)));
  const simPreeditFontPx = Math.max(7.5, Number((simImeFontPx - 1.1).toFixed(1)));
  const simKeyFontPx = Math.max(8.5, Number((12.5 * Math.max(0.7, unitScale)).toFixed(1)));

  // Zero-jitter dragbar pointer handlers (locks min/max bounds at drag start & updates draftCfg synchronously)
  const computeNormFromPointer = (clientX: number, clientY: number) => {
    const orig = dragOriginRef.current;
    if (!orig) return null;
    const nextL = Math.max(orig.minX, Math.min(orig.maxX, orig.startLeft + (clientX - orig.startX)));
    const nextT = Math.max(orig.minY, Math.min(orig.maxY, orig.startTop + (clientY - orig.startY)));
    const nx = Number((Math.max(0, Math.min(1, (nextL - orig.minX) / Math.max(1, orig.maxX - orig.minX)))).toFixed(4));
    const ny = Number((Math.max(0, Math.min(1, (nextT - orig.minY) / Math.max(1, orig.maxY - orig.minY)))).toFixed(4));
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

  // Interactive swipe & tap handlers on simulated key grid
  const hitKeyAtPoint = (clientX: number, clientY: number): string => {
    const doc = oskRef.current?.ownerDocument || document;
    const el = doc.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const keyNode = el?.closest?.("[data-sim-key]") as HTMLElement | null;
    return keyNode?.getAttribute("data-sim-key") || "";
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

    // Single-key tap simulation
    if (sess.maxDist < 11) {
      setTrailPts([]);
      const k = sess.startKey;
      if (!k) return;
      if (k === "Backspace") {
        setTypedText((prev) => Array.from(prev).slice(0, -1).join(""));
      } else if (k === " ") {
        setTypedText((prev) => (simCands[0] && !prev ? simCands[0] : `${prev} `));
      } else if (k === "Close" || k === "Enter") {
        if (simCands[0]) setTypedText((prev) => prev + simCands[0]);
      } else if (k.length === 1) {
        setTypedText((prev) => (prev + k).slice(-26));
        if (/^[a-z]$/.test(k)) setSimPreedit(k);
      }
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
        void swipeDecodeTrace(
          "pinyin",
          {
            mode: "touch",
            sensitive: true,
            points: { touch: sess.clientPts, left: [], right: [] },
          },
          keyBoxes,
        )
          .then((res) => {
            if (res?.ok && res.candidates?.length) {
              setSimCands(res.candidates.slice(0, 5));
              setSimPreedit(res.pinyin || res.word || fallbackSeq);
              setTypedText((prev) => (prev + (res.candidates[0] || res.word || "")).slice(-24));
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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div ref={stageRef} className="kb-sim-stage" aria-label={t("appearancePreviewStage")}>
        {/* Simulated SteamOS Top HUD Bar */}
        <div className="kb-sim-hud">
          <span className="kb-sim-hud-badge">
            {effFloating
              ? t("simStageBadge", {
                  width: effWidthPct,
                  mm: physicalMm,
                  height: cfg.keyHeightPx,
                  gap: cfg.keyGapPx,
                })
              : t("appearanceModeDocked")}
          </span>
          <div className="kb-sim-hud-output">
            <span className="kb-muted" style={{ fontSize: "9px", flexShrink: 0 }}>
              {t("simPreviewLabel")}
            </span>
            <span className="kb-sim-hud-typed">
              {typedText || simCands[0] || t("simPreviewPlaceholder")}
            </span>
            {typedText && (
              <span
                className="kb-sim-hud-clear"
                role="button"
                onClick={() => setTypedText("")}
              >
                ×
              </span>
            )}
          </div>
        </div>

        {/* Colorful Mock Steam Workshop Backdrop (reveals translucency, Row_IME transparency & backdrop blur!) */}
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
              className={`kb-screen-anchor-dot${cfg.anchor === spot.id ? " active" : ""}`}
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

        {/* Live Simulated Keyboard Panel */}
        <div
          ref={oskRef}
          className={`kb-sim-osk${effFloating ? " floating" : ""}`}
          style={{
            left: `${simLeft}px`,
            top: `${simTop}px`,
            width: `${simPanelW}px`,
            padding: `${simPanelPad}px`,
            borderRadius: effFloating ? `${Math.max(8, Math.round(15 * unitScale))}px` : "0px",
            backdropFilter: cfg.enabled && cfg.backdropBlurPx > 0 ? `blur(${Math.round(cfg.backdropBlurPx * 0.75)}px)` : "none",
            WebkitBackdropFilter: cfg.enabled && cfg.backdropBlurPx > 0 ? `blur(${Math.round(cfg.backdropBlurPx * 0.75)}px)` : "none",
            transition: isDraggingBar ? "none" : "left 160ms cubic-bezier(0.22, 1, 0.36, 1), top 160ms cubic-bezier(0.22, 1, 0.36, 1), width 140ms ease",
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
                  backgroundSize: cfg.wallpaperFit,
                  backgroundPosition: `50% ${cfg.wallpaperPosY}%`,
                  filter: cfg.wallpaperBlurPx > 0 ? `blur(${Math.round(cfg.wallpaperBlurPx * unitScale)}px)` : "none",
                  transform: cfg.wallpaperBlurPx > 0 ? "scale(1.06)" : "none",
                }}
              />
            )}
            <div
              className="kb-sim-scrim"
              style={{ background: rgbaString(scrimRgb, scrimAlpha) }}
            />
          </div>

          {/* Non-Intrusive Auto-Dimming Top Drag Bar */}
          {effFloating && cfg.dragBarEnabled && (
            <div
              className={`kb-sim-dragbar${isDraggingBar ? " is-dragging" : ""}`}
              style={{ ["--sim-accent" as any]: theme.accentHex }}
              onPointerDown={onDragBarDown}
              onPointerMove={onDragBarMove}
              onPointerUp={onDragBarUp}
              onPointerCancel={onDragBarUp}
            />
          )}

          {/* Simulated Translucent Row_IME Candidate Bar */}
          <div
            className="kb-sim-ime-row"
            style={{
              height: `${simImeH + simGap}px`,
              paddingBottom: "1px",
            }}
          >
            <div
              className="kb-sim-ime-preedit"
              style={{
                padding: `${simPad}px`,
                fontSize: `${simPreeditFontPx}px`,
                color: theme.accentHex,
              }}
            >
              <span>{simPreedit}</span>
            </div>
            {Array.from({ length: 5 }, (_, idx) => {
              const cand = simCands[idx] || "";
              return (
                <div
                  key={idx}
                  className="kb-sim-ime-cell"
                  style={{ padding: `${simPad}px` }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (cand) setTypedText((prev) => (prev + cand).slice(-24));
                  }}
                >
                  <div
                    className="kb-sim-ime-pill"
                    style={{
                      background: imePillFill,
                      borderRadius: `${Math.max(2, Number((simRadius * 0.82).toFixed(1)))}px`,
                      borderColor: idx === 0 ? imePrimaryBorder : keyBorder,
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

          {/* Simulated Key Rows with Equal Horizontal & Vertical Key Gaps + Tactile Borders */}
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
                  return (
                    <div
                      key={k.id}
                      data-sim-key={k.id}
                      className="kb-sim-key-wrap"
                      style={{
                        padding: `${simPad}px`,
                        ...(k.widthPct
                          ? { flex: "0 0 auto", width: k.widthPct }
                          : { flex: `${k.grow ?? 1} 1 0` }),
                      }}
                    >
                      <div
                        className={`kb-sim-keycap${isSwept ? " swept" : ""}`}
                        style={{
                          borderRadius: `${simRadius}px`,
                          background: k.meta ? metaKeyFill : keyFill,
                          borderColor: isSwept ? theme.accentHex : keyBorder,
                          color: theme.keyTextHex,
                          fontSize: `${k.meta || rIdx === 0 ? Math.max(7.5, simKeyFontPx - 1.3) : simKeyFontPx}px`,
                          boxShadow: isSwept
                            ? `0 0 8px ${rgbaString(theme.accentRgb, 0.55)}, inset 0 1px 0 rgba(255,255,255,0.28)`
                            : "inset 0 1px 0 rgba(255,255,255,0.14), 0 1px 2px rgba(0,0,0,0.32)",
                        }}
                      >
                        <span>{k.label}</span>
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
