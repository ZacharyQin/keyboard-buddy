import { Focusable, NavEntryPositionPreferences, TextField } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type PointerEvent as ReactPointerEvent } from "react";
import { getKeyboardWallpaperData, previewCandidates, previewSwipeDecode } from "../backend";
import { getLocale, t } from "../i18n";
import { KeyboardFeedback, type FeedbackKey } from "../swipe/feedback";
import {
  computeTrackpadSpanRatio,
  normalizePadButtonArgs,
  projectTrackpadAnalog,
  SoftTriggerArbitrator,
  TrackpadDirectMapper,
  type PadButtonCallbackArg,
} from "../swipe/native-osk";
import { isSteamVkmShowing } from "../swipe/safety-contract";
import { setSoftTriggerLease, subscribeSoftTrigger } from "./softTriggerBridge";
import type { AppearanceConfig, OskAnchorPreset } from "../types";
import {
  computeFloatingPlacement,
  isPureNativeStockConfig,
  resolveOskTheme,
  rgbaString,
} from "./themes";

type SimIconKind = "smiley" | "globe" | "arrow-left" | "arrow-right" | "dismiss";

interface SimKeyDef {
  id: string;
  label: string;
  subLabel?: string;
  meta?: boolean;
  icon?: SimIconKind;
  widthPct?: string;
  grow?: number;
}

const SHIFT_SYMBOL_MAP: Record<string, string> = {
  "`": "~",
  "·": "~",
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
  "「": "『",
  "」": "』",
  "、": "|",
  ";": ":",
  "'": "\"",
  ",": "<",
  ".": ">",
  "/": "?",
};

function buildCompactRows(lang: "zh" | "en"): SimKeyDef[][] {
  const isZh = lang === "zh";
  return [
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
      { id: "Backspace", label: "Backspace", meta: true, widthPct: "14.5%" },
    ],
    [
      { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
      { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
    ],
    [
      { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
      { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
      { id: "Enter", label: "Enter", meta: true, widthPct: "10%" },
    ],
    [
      { id: "Shift", label: "Shift", meta: true, widthPct: "11.8%" },
      { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
      { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
      isZh ? { id: ",", label: "，" } : { id: ",", label: ",", subLabel: "<" },
      isZh ? { id: ".", label: "。" } : { id: ".", label: ".", subLabel: ">" },
    ],
    [
      { id: "Sym", label: "", meta: true, icon: "smiley", widthPct: "8.2%" },
      { id: "Globe", label: "", meta: true, icon: "globe", widthPct: "8.2%" },
      { id: " ", label: "", grow: 1 },
      { id: "Left", label: "", meta: true, icon: "arrow-left", widthPct: "8.2%" },
      { id: "Right", label: "", meta: true, icon: "arrow-right", widthPct: "8.2%" },
      { id: "Close", label: "", meta: true, icon: "dismiss", widthPct: "8.2%" },
    ],
  ];
}

function buildFullRows(lang: "zh" | "en", pasteLabel: string): SimKeyDef[][] {
  const isZh = lang === "zh";
  return [
    [
      isZh ? { id: "`", label: "·", subLabel: "~" } : { id: "`", label: "`", subLabel: "~" },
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
      { id: "Backspace", label: "Backspace", meta: true, widthPct: "11.7%" },
    ],
    [
      { id: "Tab", label: "Tab", meta: true, widthPct: "9.4%" },
      { id: "q", label: "q" }, { id: "w", label: "w" }, { id: "e", label: "e" }, { id: "r", label: "r" }, { id: "t", label: "t" },
      { id: "y", label: "y" }, { id: "u", label: "u" }, { id: "i", label: "i" }, { id: "o", label: "o" }, { id: "p", label: "p" },
      isZh ? { id: "[", label: "「", subLabel: "『" } : { id: "[", label: "[", subLabel: "{" },
      isZh ? { id: "]", label: "」", subLabel: "』" } : { id: "]", label: "]", subLabel: "}" },
      isZh ? { id: "\\", label: "、", subLabel: "|" } : { id: "\\", label: "\\", subLabel: "|" },
    ],
    [
      { id: "Caps", label: "Caps", meta: true, widthPct: "11.7%" },
      { id: "a", label: "a" }, { id: "s", label: "s" }, { id: "d", label: "d" }, { id: "f", label: "f" }, { id: "g", label: "g" },
      { id: "h", label: "h" }, { id: "j", label: "j" }, { id: "k", label: "k" }, { id: "l", label: "l" },
      { id: ";", label: ";", subLabel: ":" },
      { id: "'", label: "'", subLabel: "\"" },
      { id: "Enter", label: "Enter", meta: true, widthPct: "11.7%" },
    ],
    [
      { id: "Shift", label: "Shift", meta: true, widthPct: "14%" },
      { id: "z", label: "z" }, { id: "x", label: "x" }, { id: "c", label: "c" }, { id: "v", label: "v" },
      { id: "b", label: "b" }, { id: "n", label: "n" }, { id: "m", label: "m" },
      isZh ? { id: ",", label: "，" } : { id: ",", label: ",", subLabel: "<" },
      isZh ? { id: ".", label: "。" } : { id: ".", label: ".", subLabel: ">" },
      { id: "/", label: "/", subLabel: "?" },
      { id: "ShiftR", label: "Shift", meta: true, widthPct: "14%" },
    ],
    [
      { id: "Sym", label: "", meta: true, icon: "smiley", widthPct: "7%" },
      { id: "Globe", label: "", meta: true, icon: "globe", widthPct: "7%" },
      { id: " ", label: "", grow: 1 },
      { id: "Left", label: "", meta: true, icon: "arrow-left", widthPct: "7%" },
      { id: "Right", label: "", meta: true, icon: "arrow-right", widthPct: "7%" },
      { id: "Paste", label: pasteLabel, meta: true, widthPct: "7%" },
      { id: "Close", label: "", meta: true, icon: "dismiss", widthPct: "7%" },
    ],
  ];
}

const TOP_ANCHOR_HOTSPOTS: Array<{
  id: OskAnchorPreset;
  labelKey: Parameters<typeof t>[0];
  style: { left?: string; right?: string; top?: string; bottom?: string; transform?: string };
}> = [
  { id: "upper-left", labelKey: "appearanceAnchorUpperLeft", style: { left: "8px", top: "0px" } },
  { id: "center-top", labelKey: "appearanceAnchorTop", style: { left: "50%", top: "0px", transform: "translateX(-50%)" } },
  { id: "upper-right", labelKey: "appearanceAnchorUpperRight", style: { right: "8px", top: "0px" } },
];

const BOTTOM_ANCHOR_HOTSPOTS: Array<{
  id: OskAnchorPreset;
  labelKey: Parameters<typeof t>[0];
  style: { left?: string; right?: string; top?: string; bottom?: string; transform?: string };
}> = [
  { id: "lower-left", labelKey: "appearanceAnchorLowerLeft", style: { left: "8px", bottom: "0px" } },
  { id: "center-bottom", labelKey: "appearanceAnchorBottom", style: { left: "50%", bottom: "0px", transform: "translateX(-50%)" } },
  { id: "lower-right", labelKey: "appearanceAnchorLowerRight", style: { right: "8px", bottom: "0px" } },
];

function SimKeyIcon({ kind, size, langBadge }: { kind: SimIconKind; size: number; langBadge?: string }) {
  if (kind === "smiley") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.5" opacity="0.88" />
        <circle cx="7.4" cy="8.3" r="1.05" fill="currentColor" />
        <circle cx="12.6" cy="8.3" r="1.05" fill="currentColor" />
        <path d="M6.9 11.8C7.6 13.2 8.7 13.9 10 13.9C11.3 13.9 12.4 13.2 13.1 11.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "globe") {
    return (
      <span style={{ position: "relative", display: "inline-flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
        <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.45" opacity="0.9" />
          <ellipse cx="10" cy="10" rx="3.4" ry="7.2" stroke="currentColor" strokeWidth="1.3" opacity="0.82" />
          <path d="M3.2 10H16.8M4.3 6.5H15.7M4.3 13.5H15.7" stroke="currentColor" strokeWidth="1.2" opacity="0.76" />
        </svg>
        {langBadge && (
          <span
            style={{
              position: "absolute",
              right: -4,
              bottom: -3,
              fontSize: "6.5px",
              lineHeight: 1,
              fontWeight: 800,
              padding: "0.5px 1.5px",
              borderRadius: "2.5px",
              background: "rgba(10, 15, 23, 0.86)",
              color: "currentColor",
              opacity: 0.92,
            }}
          >
            {langBadge}
          </span>
        )}
      </span>
    );
  }
  if (kind === "arrow-left") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path d="M12.5 5.2L7.5 10L12.5 14.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "arrow-right") {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ pointerEvents: "none" }}>
        <path d="M7.5 5.2L12.5 10L7.5 14.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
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

function appendCommittedWord(base: string, word: string): string {
  if (!word) return base;
  const needSpace = /[A-Za-z0-9]$/.test(base) && /^[A-Za-z0-9]/.test(word);
  return ((needSpace ? `${base} ${word}` : `${base}${word}`)).slice(-36);
}

export function SimulatedOskPreview({
  cfg,
  trailEnabled = true,
  onLivePatch,
}: {
  cfg: AppearanceConfig;
  trailEnabled?: boolean;
  physicalMm?: number;
  onLivePatch: (updates: Partial<AppearanceConfig>, flushImmediate?: boolean) => void;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const oskRef = useRef<HTMLDivElement | null>(null);
  const hudInputWrapRef = useRef<HTMLDivElement | null>(null);
  const fallbackVkRef = useRef<any>(null);
  const [realOskOpen, setRealOskOpen] = useState(false);
  const leftPadLayerRef = useRef<HTMLDivElement | null>(null);
  const rightPadLayerRef = useRef<HTMLDivElement | null>(null);
  const leftPadCursorRef = useRef<SVGSVGElement | null>(null);
  const rightPadCursorRef = useRef<SVGSVGElement | null>(null);
  const [stageSize, setStageSize] = useState({ w: 780, h: 252 });
  const [wpDataUrl, setWpDataUrl] = useState<string>("");

  const [isDraggingBar, setIsDraggingBar] = useState(false);
  const dragOriginRef = useRef<{
    startX: number;
    startY: number;
    startLeft: number;
    startBodyTop: number;
    minX: number;
    maxX: number;
    bodyMinY: number;
    bodyMaxY: number;
  } | null>(null);

  // 1:1 authentic bilingual IME simulation state (matches real SteamOS OSK + ibus/engine.py)
  const [simLang, setSimLang] = useState<"zh" | "en">("zh");
  const [shifted, setShifted] = useState(false);
  const [capsLocked, setCapsLocked] = useState(false);
  const [tapPinyin, setTapPinyin] = useState("");
  const [stagedWord, setStagedWord] = useState("");
  const [simPreedit, setSimPreedit] = useState("");
  const [simCands, setSimCands] = useState<string[]>([]);
  const [imeExpanded, setImeExpanded] = useState(false);
  const [typedText, setTypedText] = useState("");
  const [pressedTapKey, setPressedTapKey] = useState("");
  const simImeRowRef = useRef<HTMLDivElement | null>(null);
  const imeScrollDragRef = useRef<{ pointerId: number; startX: number; startScroll: number; moved: boolean } | null>(null);

  const pinyinReqRef = useRef(0);
  const swipeReqRef = useRef(0);
  const activeFeedbackRef = useRef<KeyboardFeedback | null>(null);

  const swipeSessionRef = useRef<{
    active: boolean;
    claimed: boolean;
    startClientX: number;
    startClientY: number;
    maxDist: number;
    startKey: string;
    startKeyRect?: { left: number; top: number; right: number; bottom: number; width: number; height: number };
    clientPts: Array<{ x: number; y: number; t: number; seg: number }>;
    feedback?: KeyboardFeedback;
  } | null>(null);

  // Dispose any active KeyboardFeedback SVG/style cleanly on unmount
  useEffect(() => {
    return () => {
      activeFeedbackRef.current?.dispose();
      activeFeedbackRef.current = null;
    };
  }, []);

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

  const clearActiveIme = () => {
    setTapPinyin("");
    setStagedWord("");
    setSimPreedit("");
    setSimCands([]);
    setImeExpanded(false);
  };

  const queryTapPinyin = (nextPy: string) => {
    setStagedWord("");
    setTapPinyin(nextPy);
    if (!nextPy) {
      pinyinReqRef.current += 1;
      setSimPreedit("");
      setSimCands([]);
      return;
    }
    setSimPreedit(nextPy);
    const reqId = ++pinyinReqRef.current;
    void previewCandidates(nextPy, false)
      .then((res) => {
        if (pinyinReqRef.current !== reqId) return;
        if (res?.candidates?.length) {
          setSimPreedit(res.preedit || nextPy);
          setSimCands(res.candidates.slice(0, 15));
        } else {
          setSimCands([]);
        }
      })
      .catch(() => {
        if (pinyinReqRef.current === reqId) {
          setSimCands([]);
        }
      });
  };

  const toggleLanguage = () => {
    pinyinReqRef.current += 1;
    swipeReqRef.current += 1;
    const pending = stagedWord || (simLang === "zh" && tapPinyin ? simCands[0] || tapPinyin : "");
    if (pending) {
      setTypedText((prev) => appendCommittedWord(prev, pending));
    }
    if (simLang === "zh") {
      setSimLang("en");
    } else {
      setSimLang("zh");
      setShifted(false);
      setCapsLocked(false);
    }
    clearActiveIme();
  };

  const commitCandidate = (cand: string) => {
    if (!cand) return;
    pinyinReqRef.current += 1;
    swipeReqRef.current += 1;
    setTypedText((prev) => appendCommittedWord(prev, cand));
    clearActiveIme();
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
  const pasteLabel = getLocale() === "en" ? "Paste" : "粘贴";
  const rows = useMemo(
    () => (effCompact ? buildCompactRows(simLang) : buildFullRows(simLang, pasteLabel)),
    [effCompact, simLang, pasteLabel],
  );

  // Conditional .Row_IME mounting: 5-row keyboard at rest, grows UPWARD only when preedit/candidates exist (0px key shift!)
  const hasActiveIme = Boolean(simPreedit || simCands.length > 0);
  useEffect(() => {
    if (simImeRowRef.current) {
      simImeRowRef.current.scrollLeft = 0;
    }
  }, [simPreedit, simCands]);


  const stageTopHud = 28;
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
  const totalWithImeBaseH = keysBodyBaseH + (imeRowBaseH + effCfg.keyGapPx + imeBottomGapBase);

  // Scale consistently so mounting/unmounting .Row_IME NEVER changes unitScale or key dimensions!
  const maxVertScale = (usableH - (effFloating ? 14 : 2)) / Math.max(160, totalWithImeBaseH);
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

  const simPreeditLipH = simPreedit ? Math.max(10, Math.round(13 * unitScale)) : 0;
  const simImeReserveMaxH = Math.round(simImeH + Math.max(10, Math.round(13 * unitScale)) + simGap + simImeBottomGap);
  const simImeTotalH = Math.round(simPreeditLipH + simImeH + simGap + simImeBottomGap);
  const simKeysBodyH = Math.round(
    simPanelPad * 2 +
      (simRow0H + simGap) +
      4 * (simKeyH + simGap),
  );
  const simActualPanelH = simKeysBodyH + (hasActiveIme ? simImeTotalH : 0);
  useEffect(() => {
    (oskRef.current as any)?.__kbSimTrackpad?.reprojectActivePads?.();
  }, [hasActiveIme, simPreeditLipH, imeExpanded]);

  const activeAnchor: OskAnchorPreset = effCfg.anchor;
  const activeCustomX = effCfg.customX;
  const activeCustomY = effCfg.customY;

  const minX = effFloating ? 8 : 0;
  const maxX = Math.max(minX, stageSize.w - simPanelW - (effFloating ? 8 : 0));
  // Anchor vertical range strictly by 5-row key body so .Row_IME grows UPWARD with 0px Backspace shift!
  const bodyMinY = effFloating ? stageTopHud + (effCfg.dragBarEnabled ? 13 : 5) + simImeReserveMaxH : stageSize.h - simKeysBodyH;
  const bodyMaxY = Math.max(bodyMinY, stageSize.h - simKeysBodyH - (effFloating ? 6 : 0));

  let simLeft = 0;
  let baseBodySimTop = bodyMaxY;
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
    baseBodySimTop = Math.round(bodyMinY + ny * (bodyMaxY - bodyMinY));
  }
  const simTop = effFloating
    ? Math.max(stageTopHud + 2, Math.min(stageSize.h - simActualPanelH - 2, baseBodySimTop - (hasActiveIme ? simImeTotalH : 0)))
    : stageSize.h - simActualPanelH;

  const hasWallpaper = Boolean(cfg.enabled && !pureStock && wpDataUrl);
  const scrimAlpha = pureStock ? 1 : hasWallpaper ? effCfg.wallpaperScrim : effCfg.bgOpacity;
  const scrimRgb: [number, number, number] = hasWallpaper ? [10, 14, 20] : theme.backplateRgb;
  const keyAlpha = pureStock ? 1 : effCfg.keyOpacity;
  const keyFill = rgbaString(theme.keyRgb, keyAlpha);
  const metaKeyFill = rgbaString(theme.metaKeyRgb, pureStock ? 1 : Math.min(1, keyAlpha + 0.04));
  const pointerKeyFill = rgbaString(theme.accentRgb, Math.max(0.18, effCfg.pointerOpacity * 0.85));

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

  const baseMainFont = Math.max(11.6, Math.min(16.2, 8.8 + effWidthPct * 0.052 + (effKeyHeightPx - 40) * 0.13));
  const simKeyFontPx = Math.max(8.2, Number((baseMainFont * unitScale).toFixed(1)));
  const simNumFontPx = Math.max(7.8, Number(((baseMainFont - 0.8) * unitScale).toFixed(1)));
  const simSubFontPx = Math.max(6.2, Number((baseMainFont * 0.64 * unitScale).toFixed(1)));
  const simModFontPx = Math.max(7.0, Number((baseMainFont * 0.76 * unitScale).toFixed(1)));
  const simIconPx = Math.max(11, Math.round(baseMainFont * 1.14 * unitScale));

  const baseImeFont = Math.max(11.2, Math.min(15.0, 8.6 + effWidthPct * 0.062));
  const simImeFontPx = Math.max(8.0, Number((baseImeFont * unitScale).toFixed(1)));
  const simPreeditFontPx = Math.max(7.2, Number(((baseImeFont - 1.5) * unitScale).toFixed(1)));
  const imeRightGuardCss = pureStock ? "0%" : effCompact ? "14.5%" : effFloating ? "8.5%" : "6.5%";

  const isUpper = shifted || capsLocked;

  const computeNormFromPointer = (clientX: number, clientY: number) => {
    const orig = dragOriginRef.current;
    if (!orig) return null;
    const nextL = Math.max(orig.minX, Math.min(orig.maxX, orig.startLeft + (clientX - orig.startX)));
    const nextBodyT = Math.max(orig.bodyMinY, Math.min(orig.bodyMaxY, orig.startBodyTop + (clientY - orig.startY)));
    const nx = Number(Math.max(0, Math.min(1, (nextL - orig.minX) / Math.max(1, orig.maxX - orig.minX))).toFixed(4));
    const ny = Number(
      Math.max(0, Math.min(1, (nextBodyT - orig.bodyMinY) / Math.max(1, orig.bodyMaxY - orig.bodyMinY))).toFixed(4),
    );
    return { x: nx, y: ny };
  };

  const onDragBarDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!effFloating) return;
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
    dragOriginRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startLeft: simLeft,
      startBodyTop: baseBodySimTop,
      minX,
      maxX,
      bodyMinY,
      bodyMaxY,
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

  const hitSimTargetAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
    const panelEl = oskRef.current;
    if (!panelEl) return null;
    const doc = panelEl.ownerDocument || document;
    if (typeof doc.elementsFromPoint === "function") {
      for (const el of doc.elementsFromPoint(clientX, clientY)) {
        const targetNode = (el as HTMLElement)?.closest?.("[data-sim-ime-expand], [data-sim-cand-idx], [data-sim-key]") as HTMLElement | null;
        if (targetNode && panelEl.contains(targetNode)) {
          return targetNode;
        }
      }
    }
    for (const node of Array.from(panelEl.querySelectorAll<HTMLElement>("[data-sim-ime-expand], [data-sim-cand-idx], [data-sim-key]"))) {
      const r = node.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return node;
      }
    }
    return null;
  };

  const hitKeyNodeAtPoint = (clientX: number, clientY: number): HTMLElement | null => {
    const target = hitSimTargetAtPoint(clientX, clientY);
    return target?.hasAttribute("data-sim-key") ? target : null;
  };

  const collectAlphaFeedbackKeys = (panelEl: HTMLElement): FeedbackKey[] => {
    const out: FeedbackKey[] = [];
    for (const node of Array.from(panelEl.querySelectorAll<HTMLElement>("[data-sim-key]"))) {
      const k = node.getAttribute("data-sim-key") || "";
      if (/^[a-z]$/.test(k)) {
        const r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          out.push({
            element: node,
            rect: { x: r.left, y: r.top, width: r.width, height: r.height },
          });
        }
      }
    }
    return out;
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
      if (stagedWord) {
        // Cancel pending swipe word in 1 tap (exact ibus/engine.py cancel_pending behavior!)
        clearActiveIme();
      } else if (simLang === "zh" && tapPinyin) {
        queryTapPinyin(tapPinyin.slice(0, -1));
      } else {
        setTypedText((prev) => Array.from(prev).slice(0, -1).join(""));
        clearActiveIme();
      }
      return;
    }
    if (k === " ") {
      if (stagedWord) {
        commitCandidate(stagedWord);
      } else if (simLang === "zh" && tapPinyin) {
        commitCandidate(simCands[0] || tapPinyin);
      } else {
        setTypedText((prev) => `${prev} `.slice(-36));
      }
      return;
    }
    if (k === "Enter") {
      if (stagedWord) {
        commitCandidate(stagedWord);
      } else if (simLang === "zh" && tapPinyin) {
        pinyinReqRef.current += 1;
        setTypedText((prev) => appendCommittedWord(prev, tapPinyin));
        clearActiveIme();
      }
      return;
    }
    if (k === "Close" || k === "Tab" || k === "Sym" || k === "Left" || k === "Right" || k === "Paste") {
      return;
    }

    if (/^[a-z]$/.test(k)) {
      if (simLang === "zh" && !isUpper) {
        if (stagedWord) {
          const toCommit = stagedWord;
          setTypedText((prev) => appendCommittedWord(prev, toCommit));
          setStagedWord("");
        }
        queryTapPinyin(((stagedWord ? "" : tapPinyin) + k).slice(0, 24));
      } else {
        const ch = isUpper ? k.toUpperCase() : k;
        const flushed = stagedWord;
        clearActiveIme();
        setTypedText((prev) => (appendCommittedWord(prev, flushed) + ch).slice(-36));
        if (shifted) setShifted(false);
      }
      return;
    }

    if (k.length === 1) {
      if ((stagedWord || (simLang === "zh" && tapPinyin)) && !shifted && /^[1-5]$/.test(k)) {
        const idx = Number(k) - 1;
        if (simCands[idx]) {
          commitCandidate(simCands[idx]);
          return;
        }
      }
      const keyDef = rows.flat().find((item) => item.id === k);
      const baseGlyph = keyDef?.label || k;
      const outChar = shifted && (keyDef?.subLabel || SHIFT_SYMBOL_MAP[baseGlyph] || SHIFT_SYMBOL_MAP[k])
        ? (keyDef?.subLabel || SHIFT_SYMBOL_MAP[baseGlyph] || SHIFT_SYMBOL_MAP[k])
        : baseGlyph;

      const pending = stagedWord || (simLang === "zh" && tapPinyin ? simCands[0] || tapPinyin : "");
      pinyinReqRef.current += 1;
      clearActiveIme();
      setTypedText((prev) => (appendCommittedWord(prev, pending) + outChar).slice(-36));
      if (shifted) setShifted(false);
    }
  };

  const onKeysPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const panelEl = oskRef.current;
    if (!panelEl) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest?.(".kb-sim-dragbar") || target?.closest?.(".kb-sim-ime-shell")) return;

    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }

    const keyNode = hitKeyNodeAtPoint(e.clientX, e.clientY);
    const k = keyNode?.getAttribute("data-sim-key") || "";
    const kr = keyNode?.getBoundingClientRect();
    const now = Math.round(performance.now());

    if (k) setPressedTapKey(k);

    swipeSessionRef.current = {
      active: true,
      claimed: false,
      startClientX: e.clientX,
      startClientY: e.clientY,
      maxDist: 0,
      startKey: k,
      startKeyRect: kr
        ? { left: kr.left, top: kr.top, right: kr.right, bottom: kr.bottom, width: kr.width, height: kr.height }
        : undefined,
      clientPts: [
        {
          x: Number(e.clientX.toFixed(2)),
          y: Number(e.clientY.toFixed(2)),
          t: now,
          seg: 0,
        },
      ],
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
    const now = Math.round(performance.now());
    if (Math.hypot(e.clientX - lastC.x, e.clientY - lastC.y) < 1.5 && now - lastC.t < 12) return;

    const nextPt = {
      x: Number(e.clientX.toFixed(2)),
      y: Number(e.clientY.toFixed(2)),
      t: now,
      seg: 0,
    };
    sess.clientPts.push(nextPt);

    // Claim swipe ONLY when starting on [a-z] and exiting startKey by >= 0.52 * keyWidth (exact NativeTouchCapture parity!)
    if (!sess.claimed && /^[a-z]$/.test(sess.startKey) && sess.startKeyRect) {
      const sr = sess.startKeyRect;
      const hitNode = hitKeyNodeAtPoint(e.clientX, e.clientY);
      const hitId = hitNode?.getAttribute("data-sim-key") || "";
      const outsideMargin =
        e.clientX < sr.left - sr.width * 0.1 ||
        e.clientX > sr.right + sr.width * 0.1 ||
        e.clientY < sr.top - sr.height * 0.1 ||
        e.clientY > sr.bottom + sr.height * 0.1;
      const exitedStart = (hitId !== "" && hitId !== sess.startKey) || outsideMargin;

      if (exitedStart && dist0 >= sr.width * 0.52) {
        sess.claimed = true;
        setPressedTapKey("");
        if (trailEnabled) {
          activeFeedbackRef.current?.dispose();
          const fbKeys = collectAlphaFeedbackKeys(panelEl);
          if (fbKeys.length === 26) {
            try {
              const fb = new KeyboardFeedback(panelEl, fbKeys, () => panelEl.isConnected, 1, unitScale);
              sess.feedback = fb;
              activeFeedbackRef.current = fb;
              for (const buffered of sess.clientPts) {
                fb.point("touch", { x: buffered.x, y: buffered.y, time: buffered.t, seg: 0 });
              }
            } catch {
              /* ignore transient DOM teardown */
            }
          }
        }
        return;
      }
    }

    if (sess.claimed && sess.feedback) {
      sess.feedback.point("touch", { x: nextPt.x, y: nextPt.y, time: nextPt.t, seg: 0 });
    }
  };

  const finishKeysPointer = () => {
    const sess = swipeSessionRef.current;
    const panelEl = oskRef.current;
    setPressedTapKey("");
    if (!sess?.active) return;
    sess.active = false;
    swipeSessionRef.current = null;

    // Let KeyboardFeedback decay its 320ms comet tail & 100ms key highlights identically to the real OSK!
    if (sess.feedback) {
      sess.feedback.finish("completed");
    }

    if (!sess.claimed) {
      if (sess.maxDist < (sess.startKeyRect ? sess.startKeyRect.width * 0.75 : 14)) {
        handleSingleKeyTap(sess.startKey);
      }
      return;
    }

    if (panelEl && sess.clientPts.length >= 3) {
      runSimSwipeDecode("touch", { touch: sess.clientPts, left: [], right: [] });
    }
  };

  const padSpanRatio = computeTrackpadSpanRatio(effFloating ? effWidthPct : 100, 100);
  const padSpanPctCss = `${Number((padSpanRatio * 100).toFixed(2))}%`;
  const simCursorSize = Math.max(14, Math.round(30 * unitScale));
  const simPointerAlpha = pureStock ? 0.85 : effCfg.pointerOpacity;
  const simPointerFill = pureStock
    ? "rgba(98, 217, 245, 0.85)"
    : rgbaString(theme.accentRgb, simPointerAlpha);
  const simPointerStroke = rgbaString([0, 0, 0], Number((simPointerAlpha * 0.72).toFixed(3)));

  type SimSwipePt = { x: number; y: number; t: number; seg: number };

  const runSimSwipeDecode = (
    mode: "touch" | "pads",
    points: { touch: SimSwipePt[]; left: SimSwipePt[]; right: SimSwipePt[] },
  ) => {
    const panelEl = oskRef.current;
    if (!panelEl) return;
    const fbKeys = collectAlphaFeedbackKeys(panelEl);
    if (fbKeys.length !== 26) return;
    const keyBoxes = fbKeys.map((fk) => ({
      key: fk.element.getAttribute("data-sim-key") || "",
      x: fk.rect.x,
      y: fk.rect.y,
      width: fk.rect.width,
      height: fk.rect.height,
    }));
    const live = latestSimBridgeRef.current;
    const decodeLang = live.simLang === "en" ? "en" : "pinyin";
    const reqId = ++swipeReqRef.current;
    void previewSwipeDecode(
      decodeLang,
      {
        mode,
        sensitive: true,
        points,
      },
      keyBoxes,
    )
      .then((res) => {
        if (swipeReqRef.current !== reqId) return;
        if (res?.ok && res.candidates?.length) {
          const cur = latestSimBridgeRef.current;
          const topWord = res.candidates[0] || res.word || "";
          const prevPending =
            cur.stagedWord || (cur.simLang === "zh" && cur.tapPinyin ? cur.simCands[0] || cur.tapPinyin : "");
          pinyinReqRef.current += 1;
          if (prevPending) {
            setTypedText((prev) => appendCommittedWord(prev, prevPending));
          }
          setTapPinyin("");
          setStagedWord(topWord);
          setSimCands(res.candidates.slice(0, 15));
          setSimPreedit(decodeLang === "pinyin" ? (res.pinyin || "").replace(/'/g, " ") : "");
        }
      })
      .catch(() => undefined);
  };

  const directEnabledHere = Boolean(cfg.enabled && (effCfg.trackpadDirectEnabled ?? true));
  const directScaleX = effCfg.trackpadScaleX ?? 1.65;
  const directScaleY = effCfg.trackpadScaleY ?? 1.55;
  const directThumbBias = effCfg.trackpadThumbBias ?? 0.06;
  const triggerSoftPullPct = cfg.enabled ? (effCfg.trackpadTriggerSoftPullPct ?? 35) : 95;

  const latestSimBridgeRef = useRef({
    simLang,
    stagedWord,
    tapPinyin,
    simCands,
    typedText,
    padSpanRatio,
    simCursorSize,
    unitScale,
    trailEnabled,
    directEnabledHere,
    directScaleX,
    directScaleY,
    directThumbBias,
    triggerSoftPullPct,
    toggleImeExpanded: () => setImeExpanded((prev) => !prev),
    handleSingleKeyTap,
    commitCandidate,
    hitSimTargetAtPoint,
    collectAlphaFeedbackKeys,
    runSimSwipeDecode,
  });
  latestSimBridgeRef.current = {
    simLang,
    stagedWord,
    tapPinyin,
    simCands,
    typedText,
    padSpanRatio,
    simCursorSize,
    unitScale,
    trailEnabled,
    directEnabledHere,
    directScaleX,
    directScaleY,
    directThumbBias,
    triggerSoftPullPct,
    toggleImeExpanded: () => setImeExpanded((prev) => !prev),
    handleSingleKeyTap,
    commitCandidate,
    hitSimTargetAtPoint,
    collectAlphaFeedbackKeys,
    runSimSwipeDecode,
  };

  // 1:1 Dual-Trackpad Hardware & Cursor Engine inside Hero Section (LPAD_TOUCH=19, LPAD_CLICK=20, RPAD_TOUCH=21, RPAD_CLICK=22, L2=7, R2=8)
  useEffect(() => {
    const stageEl = stageRef.current;
    const panelEl = oskRef.current;
    if (!stageEl || !panelEl) return;

    const doc = panelEl.ownerDocument || document;
    const win = (doc.defaultView || (typeof window !== "undefined" ? window : undefined)) as any;
    const sharedWin = typeof window !== "undefined" ? (window as any) : undefined;
    // IMPORTANT: `SP` (`doc.defaultView`) has a stub `SteamUIStore` WITHOUT `m_GamepadNavigationManager` (`spNavSources: 0`)
    // and without `SteamClient.Input`! Prioritize `SharedJSContext` (`sharedWin`) and require real `m_rgGamepadInputSources`.
    const candidateWins = [sharedWin, sharedWin?.opener, win?.opener, win].filter(Boolean);
    let steamUiStore: any;
    let steamClientInput: any;
    for (const w of candidateWins) {
      if (
        !steamUiStore &&
        Array.isArray(w?.SteamUIStore?.m_GamepadNavigationManager?.m_rgGamepadInputSources) &&
        w.SteamUIStore.m_GamepadNavigationManager.m_rgGamepadInputSources.length > 0
      ) {
        steamUiStore = w.SteamUIStore;
      }
      if (!steamClientInput && typeof w?.SteamClient?.Input?.SetKeyboardActionset === "function") {
        steamClientInput = w.SteamClient.Input;
      }
    }
    if (!steamUiStore) {
      for (const w of candidateWins) {
        if (w?.SteamUIStore) {
          steamUiStore = w.SteamUIStore;
          break;
        }
      }
    }

    const isAnyRealVkmShowing = (): boolean => {
      try {
        for (const uiWin of steamUiStore?.m_WindowStore?.SteamUIWindows || []) {
          const vkm = uiWin?.VirtualKeyboardManager;
          if (isSteamVkmShowing(vkm)) {
            return true;
          }
        }
      } catch {
        /* ignore */
      }
      return false;
    };

    const isHeroOnScreen = (): boolean => {
      if (!stageEl.isConnected || doc.visibilityState === "hidden") return false;
      const r = stageEl.getBoundingClientRect();
      const vh = win?.innerHeight || 534;
      return r.width > 40 && r.height > 40 && r.bottom > 44 && r.top < vh - 24;
    };

    let tpInput: any;
    try {
      const sources: any[] = steamUiStore?.m_GamepadNavigationManager?.m_rgGamepadInputSources || [];
      const protoSrc = sources.find(
        (s) => s && typeof s.EnableAnalogInputMessages === "function" && typeof s.RegisterForAnalog === "function",
      );
      if (protoSrc?.constructor) {
        tpInput = new protoSrc.constructor();
      }
    } catch {
      tpInput = undefined;
    }

    type PadHand = "left" | "right";
    type ActivePadPress =
      | { kind: "cand" }
      | { kind: "meta"; keyId: string }
      | {
          kind: "alpha";
          keyId: string;
          keyRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
          startX: number;
          startY: number;
          maxDist: number;
          seg: number;
        };

    const simMapper = new TrackpadDirectMapper();
    let xBtnDelayTimer: ReturnType<typeof setTimeout> | undefined;
    let xBtnRepeatTimer: ReturnType<typeof setInterval> | undefined;
    const clearXBtnTimers = () => {
      if (xBtnDelayTimer !== undefined) {
        clearTimeout(xBtnDelayTimer);
        xBtnDelayTimer = undefined;
      }
      if (xBtnRepeatTimer !== undefined) {
        clearInterval(xBtnRepeatTimer);
        xBtnRepeatTimer = undefined;
      }
    };
    const touching: Record<PadHand, boolean> = { left: false, right: false };
    const padActive: Record<PadHand, boolean> = { left: false, right: false };
    const lastRaw: Record<PadHand, { x: number; y: number }> = {
      left: { x: 0, y: 0 },
      right: { x: 0, y: 0 },
    };
    const lastClient: Record<PadHand, { x: number; y: number } | undefined> = {
      left: undefined,
      right: undefined,
    };
    const hoveredEl: Record<PadHand, HTMLElement | null> = { left: null, right: null };
    const pressed: Record<PadHand, ActivePadPress | undefined> = { left: undefined, right: undefined };
    const hideTimers: Record<PadHand, ReturnType<typeof setTimeout> | undefined> = {
      left: undefined,
      right: undefined,
    };
    const bsDelayTimers: Record<PadHand, ReturnType<typeof setTimeout> | undefined> = {
      left: undefined,
      right: undefined,
    };
    const bsRepeatTimers: Record<PadHand, ReturnType<typeof setInterval> | undefined> = {
      left: undefined,
      right: undefined,
    };

    let padSwipeSess: {
      claimed: boolean;
      segIds: Record<PadHand, number>;
      points: Record<PadHand, SimSwipePt[]>;
      feedback?: KeyboardFeedback;
    } | null = null;
    let handoffTimer: ReturnType<typeof setTimeout> | undefined;
    let actionsetOwned = false;
    let disposed = false;

    const clampNum = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

    const clearHandoff = () => {
      if (handoffTimer !== undefined) {
        clearTimeout(handoffTimer);
        handoffTimer = undefined;
      }
    };

    const clearBackspaceTimers = (hand: PadHand) => {
      if (bsDelayTimers[hand] !== undefined) {
        clearTimeout(bsDelayTimers[hand]);
        bsDelayTimers[hand] = undefined;
      }
      if (bsRepeatTimers[hand] !== undefined) {
        clearInterval(bsRepeatTimers[hand]);
        bsRepeatTimers[hand] = undefined;
      }
    };

    const setHoveredNode = (hand: PadHand, nextEl: HTMLElement | null) => {
      const prevEl = hoveredEl[hand];
      if (prevEl === nextEl) return;
      hoveredEl[hand] = nextEl;
      const other: PadHand = hand === "left" ? "right" : "left";
      if (prevEl && hoveredEl[other] !== prevEl) {
        prevEl.removeAttribute("data-sim-pad-hover");
      }
      if (nextEl) {
        nextEl.setAttribute("data-sim-pad-hover", "1");
        if (nextEl.hasAttribute("data-sim-cand-idx")) {
          nextEl.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        }
      }
    };

    const lastRawIn: Record<PadHand, { x: number; y: number }> = {
      left: { x: 0, y: 0 },
      right: { x: 0, y: 0 },
    };
    let cachedRects: {
      at: number;
      panel: { left: number; top: number; right: number; bottom: number; width: number; height: number };
      keysZoneTop: number;
      leftW: number;
      leftH: number;
      rightW: number;
      rightH: number;
    } | null = null;
    let cursorRafId: number | undefined;
    const dirtyVisualHands = new Set<PadHand>();

    const getSimRects = (force = false) => {
      const now = performance.now();
      if (!force && cachedRects && (pressed.left || pressed.right || now - cachedRects.at < 120)) {
        return cachedRects;
      }
      const livePanel = oskRef.current;
      if (!livePanel) return null;
      const pr = livePanel.getBoundingClientRect();
      if (pr.width <= 20 || pr.height <= 20) return null;
      const row0 = livePanel.querySelector<HTMLElement>(".kb-sim-row");
      let keysZoneTop = pr.top;
      if (row0) {
        const r0 = row0.getBoundingClientRect();
        const padTop = parseFloat(livePanel.style.paddingTop || "3") || 3;
        const imeOff = Math.max(0, r0.top - (pr.top + padTop));
        if (imeOff > 1) {
          keysZoneTop = pr.top + imeOff;
        }
      }
      const ll = leftPadLayerRef.current?.getBoundingClientRect();
      const rl = rightPadLayerRef.current?.getBoundingClientRect();
      const spanW = pr.width * latestSimBridgeRef.current.padSpanRatio;
      cachedRects = {
        at: now,
        panel: {
          left: pr.left,
          top: pr.top,
          right: pr.right,
          bottom: pr.bottom,
          width: pr.width,
          height: pr.height,
        },
        keysZoneTop,
        leftW: ll && ll.width > 10 ? ll.width : spanW,
        leftH: ll && ll.height > 10 ? ll.height : pr.height,
        rightW: rl && rl.width > 10 ? rl.width : spanW,
        rightH: rl && rl.height > 10 ? rl.height : pr.height,
      };
      return cachedRects;
    };

    const hidePadCursor = (hand: PadHand) => {
      if (hideTimers[hand] !== undefined) {
        clearTimeout(hideTimers[hand]);
        hideTimers[hand] = undefined;
      }
      padActive[hand] = false;
      touching[hand] = false;
      simMapper.reset(hand);
      dirtyVisualHands.delete(hand);
      const curSvg = hand === "left" ? leftPadCursorRef.current : rightPadCursorRef.current;
      if (curSvg) {
        curSvg.style.opacity = "0";
      }
      setHoveredNode(hand, null);
    };

    const renderCursorAndHoverNow = (hand: PadHand) => {
      if (disposed || !padActive[hand]) return;
      const rects = getSimRects(false);
      if (!rects) return;
      const br = latestSimBridgeRef.current;
      const raw = lastRaw[hand];
      const curSvg = hand === "left" ? leftPadCursorRef.current : rightPadCursorRef.current;
      if (curSvg) {
        const lw = hand === "left" ? rects.leftW : rects.rightW;
        const lh = hand === "left" ? rects.leftH : rects.rightH;
        const sz = br.simCursorSize;
        const nx = 0.5 * (1 + clampNum(raw.x * 1.25, -1, 1));
        const ny = 0.5 * (1 - clampNum(raw.y * 1.25, -1, 1));
        const lx = clampNum(nx * lw - 0.5 * sz, 0, Math.max(0, lw - sz));
        const ly = clampNum(ny * lh - 0.5 * sz, 0, Math.max(0, lh - sz));
        const scale = pressed[hand] ? 0.84 : 1;
        curSvg.style.opacity = "1";
        curSvg.style.transform = `translate3d(${lx.toFixed(1)}px, ${ly.toFixed(1)}px, 0) scale(${scale})`;
      }
      const pt = lastClient[hand];
      if (pt) {
        const hitNode = br.hitSimTargetAtPoint(pt.x, pt.y);
        setHoveredNode(hand, hitNode);
      }
    };

    const flushDirtyCursors = () => {
      cursorRafId = undefined;
      for (const h of Array.from(dirtyVisualHands)) {
        dirtyVisualHands.delete(h);
        renderCursorAndHoverNow(h);
      }
    };

    const updateCursorAndHover = (
      hand: PadHand,
      rx: number,
      ry: number,
      immediateDom = false,
    ): { x: number; y: number } | undefined => {
      const wasInactive = !padActive[hand];
      const rects = getSimRects(wasInactive);
      if (!rects) return undefined;
      const panelRect = rects.panel;
      const br = latestSimBridgeRef.current;
      const pt = projectTrackpadAnalog(
        hand,
        rx,
        ry,
        { x: panelRect.left, y: panelRect.top, width: panelRect.width, height: panelRect.height },
        1.25,
        br.padSpanRatio,
      );
      if (!pt) return undefined;
      const cxClient = clampNum(pt.x, panelRect.left + 1, panelRect.right - 1);
      const cyClient = clampNum(pt.y, panelRect.top + 1, panelRect.bottom - 1);
      lastClient[hand] = { x: cxClient, y: cyClient };
      padActive[hand] = true;
      touching[hand] = true;

      if (hideTimers[hand] !== undefined) clearTimeout(hideTimers[hand]);
      hideTimers[hand] = setTimeout(() => {
        hideTimers[hand] = undefined;
        if (!pressed[hand]) {
          hidePadCursor(hand);
          if (
            padSwipeSess?.claimed &&
            handoffTimer !== undefined &&
            !pressed.left &&
            !pressed.right &&
            !touching.left &&
            !touching.right &&
            latestSimBridgeRef.current.padSpanRatio >= 0.99
          ) {
            commitPadSwipeNow();
          }
        }
      }, 105);

      if (immediateDom || wasInactive || typeof win?.requestAnimationFrame !== "function") {
        renderCursorAndHoverNow(hand);
      } else {
        dirtyVisualHands.add(hand);
        if (cursorRafId === undefined) {
          cursorRafId = win.requestAnimationFrame(flushDirtyCursors);
        }
      }
      return { x: cxClient, y: cyClient };
    };

    const claimPadSwipe = () => {
      if (!padSwipeSess) return;
      if (!padSwipeSess.claimed) {
        padSwipeSess.claimed = true;
        setPressedTapKey("");
      }
      const br = latestSimBridgeRef.current;
      const livePanel = oskRef.current;
      if (!padSwipeSess.feedback && br.trailEnabled && livePanel) {
        activeFeedbackRef.current?.dispose();
        const fbKeys = br.collectAlphaFeedbackKeys(livePanel);
        if (fbKeys.length === 26) {
          try {
            const fb = new KeyboardFeedback(livePanel, fbKeys, () => livePanel.isConnected, 1, br.unitScale);
            padSwipeSess.feedback = fb;
            activeFeedbackRef.current = fb;
            for (const p of padSwipeSess.points.left) {
              fb.point("left", { x: p.x, y: p.y, time: p.t, seg: p.seg });
            }
            for (const p of padSwipeSess.points.right) {
              fb.point("right", { x: p.x, y: p.y, time: p.t, seg: p.seg });
            }
          } catch {
            /* ignore transient DOM teardown */
          }
        }
      }
    };

    const commitPadSwipeNow = () => {
      clearHandoff();
      const sess = padSwipeSess;
      padSwipeSess = null;
      if (!sess) return;
      sess.feedback?.finish("completed");
      const totalPts = sess.points.left.length + sess.points.right.length;
      if (sess.claimed && totalPts >= 3) {
        latestSimBridgeRef.current.runSimSwipeDecode("pads", {
          touch: [],
          left: sess.points.left,
          right: sess.points.right,
        });
      }
    };

    const onAnalog = (pad: number, _ctrl: number, rawInX: number, rawInY: number) => {
      if (disposed || !isHeroOnScreen() || isAnyRealVkmShowing()) return;
      const hand: PadHand | undefined = pad === 19 ? "left" : pad === 21 ? "right" : undefined;
      if (!hand) return;
      lastRawIn[hand] = { x: rawInX, y: rawInY };
      const rectsNow = getSimRects(!padActive[hand]);
      const br = latestSimBridgeRef.current;
      const step = simMapper.transform(
        hand,
        rawInX,
        rawInY,
        performance.now(),
        {
          enabled: br.directEnabledHere,
          scaleX: br.directScaleX,
          scaleY: br.directScaleY,
          thumbBias: br.directThumbBias,
          spanRatio: br.padSpanRatio,
        },
        1.25,
        rectsNow
          ? {
              panelTop: rectsNow.panel.top,
              panelHeight: rectsNow.panel.height,
              keysZoneTop: rectsNow.keysZoneTop,
            }
          : undefined,
      );
      const rx = step.outRawX;
      const ry = step.outRawY;
      lastRaw[hand] = { x: rx, y: ry };
      const pt = updateCursorAndHover(hand, rx, ry);
      if (!pt) return;

      const curPress = pressed[hand];
      if (curPress?.kind === "alpha" && padSwipeSess) {
        const dist0 = Math.hypot(pt.x - curPress.startX, pt.y - curPress.startY);
        if (dist0 > curPress.maxDist) curPress.maxDist = dist0;

        const pts = padSwipeSess.points[hand];
        const lastP = pts[pts.length - 1];
        const now = Math.round(performance.now());
        if (lastP && Math.hypot(pt.x - lastP.x, pt.y - lastP.y) < 1.2 && now - lastP.t < 10) return;

        const nextPt: SimSwipePt = {
          x: Number(pt.x.toFixed(2)),
          y: Number(pt.y.toFixed(2)),
          t: now,
          seg: curPress.seg,
        };
        pts.push(nextPt);

        if (!padSwipeSess.claimed) {
          const sr = curPress.keyRect;
          const hitNode = latestSimBridgeRef.current.hitSimTargetAtPoint(pt.x, pt.y);
          const hitKey = hitNode?.getAttribute("data-sim-key") || "";
          const outsideMargin =
            pt.x < sr.left - sr.width * 0.1 ||
            pt.x > sr.right + sr.width * 0.1 ||
            pt.y < sr.top - sr.height * 0.1 ||
            pt.y > sr.bottom + sr.height * 0.1;
          const exitedStart = (hitKey !== "" && hitKey !== curPress.keyId) || outsideMargin;
          if (exitedStart && dist0 >= sr.width * 0.52) {
            claimPadSwipe();
            return;
          }
        }

        if (padSwipeSess.claimed) {
          padSwipeSess.feedback?.point(hand, { x: nextPt.x, y: nextPt.y, time: nextPt.t, seg: nextPt.seg });
        }
      }
    };

    const onPadButton = (
      isDown: boolean,
      btnOrEv: PadButtonCallbackArg | undefined,
      sourceType?: number,
      controllerIndex?: number,
      bRepeat?: boolean,
    ) => {
      if (disposed) return;
      const norm = normalizePadButtonArgs(btnOrEv, sourceType, controllerIndex, bRepeat);
      if (!norm || norm.bRepeat) return;
      const btn = norm.button;

      const touchHand: PadHand | undefined = btn === 19 ? "left" : btn === 21 ? "right" : undefined;
      if (touchHand) {
        touching[touchHand] = isDown;
        if (!isDown) {
          if (!pressed[touchHand]) hidePadCursor(touchHand);
          if (
            padSwipeSess?.claimed &&
            handoffTimer !== undefined &&
            !pressed.left &&
            !pressed.right &&
            !touching.left &&
            !touching.right &&
            latestSimBridgeRef.current.padSpanRatio >= 0.99
          ) {
            commitPadSwipeNow();
          }
        }
        return;
      }

      if (!isHeroOnScreen() || isAnyRealVkmShowing()) return;

      if (btn === 3) {
        // X button -> Backspace in Hero preview unless a KbSliderTile currently holds focus (where X resets slider!)
        const activeEl = doc.activeElement as HTMLElement | null;
        const onSliderTile = Boolean(activeEl?.closest?.(".kb-slider-tile"));
        if (isDown) {
          const curBr = latestSimBridgeRef.current;
          const hasHeroText = Boolean(curBr.typedText || curBr.stagedWord || curBr.tapPinyin);
          if (!onSliderTile && (hasHeroText || padActive.left || padActive.right)) {
            curBr.handleSingleKeyTap("Backspace");
            clearXBtnTimers();
            xBtnDelayTimer = setTimeout(() => {
              xBtnDelayTimer = undefined;
              xBtnRepeatTimer = setInterval(() => {
                if (disposed) {
                  clearXBtnTimers();
                  return;
                }
                latestSimBridgeRef.current.handleSingleKeyTap("Backspace");
              }, 75);
            }, 420);
          }
        } else {
          clearXBtnTimers();
        }
        return;
      }

      if (btn === 4) {
        if (isDown) {
          const curBr = latestSimBridgeRef.current;
          const hasHeroText = Boolean(curBr.typedText || curBr.stagedWord || curBr.tapPinyin);
          if (hasHeroText || padActive.left || padActive.right) {
            curBr.handleSingleKeyTap(" ");
          }
        }
        return;
      }

      let pHand: PadHand | undefined;
      if (btn === 20) pHand = "left";
      else if (btn === 22) pHand = "right";
      else if (btn === 7 && (touching.left || padActive.left || Boolean(pressed.left))) pHand = "left";
      else if (btn === 8 && (touching.right || padActive.right || Boolean(pressed.right))) pHand = "right";
      if (!pHand) return;

      const br = latestSimBridgeRef.current;

      if (isDown) {
        if (pressed[pHand]) return;
        const stable = simMapper.getStablePressSample(pHand);
        if (stable) {
          lastRaw[pHand] = { x: stable.outRawX, y: stable.outRawY };
        }
        const pt =
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true) ??
          lastClient[pHand];
        if (!pt) return;

        const targetNode = hoveredEl[pHand] ?? br.hitSimTargetAtPoint(pt.x, pt.y);
        if (targetNode?.hasAttribute("data-sim-ime-expand")) {
          pressed[pHand] = { kind: "cand" };
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          br.toggleImeExpanded();
          return;
        }
        const candIdxAttr = targetNode?.getAttribute("data-sim-cand-idx");
        if (candIdxAttr !== null && candIdxAttr !== undefined) {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          const cand = br.simCands[Number(candIdxAttr)];
          pressed[pHand] = { kind: "cand" };
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          if (cand) br.commitCandidate(cand);
          return;
        }

        const keyId = targetNode?.getAttribute("data-sim-key") || "";
        if (!keyId) {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          return;
        }

        if (!/^[a-z]$/.test(keyId)) {
          if (padSwipeSess?.claimed && handoffTimer !== undefined) commitPadSwipeNow();
          pressed[pHand] = { kind: "meta", keyId };
          setPressedTapKey(keyId);
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
          br.handleSingleKeyTap(keyId);
          if (keyId === "Backspace") {
            clearBackspaceTimers(pHand);
            const repeatHand = pHand;
            bsDelayTimers[repeatHand] = setTimeout(() => {
              bsDelayTimers[repeatHand] = undefined;
              if (disposed || pressed[repeatHand]?.kind !== "meta") return;
              bsRepeatTimers[repeatHand] = setInterval(() => {
                if (disposed || pressed[repeatHand]?.kind !== "meta") {
                  clearBackspaceTimers(repeatHand);
                  return;
                }
                latestSimBridgeRef.current.handleSingleKeyTap("Backspace");
              }, 75);
            }, 420);
          }
          return;
        }

        // Alphabet [a-z] press: single-key tap (< drag threshold) or single-pad / bimanual dual-pad swipe!
        clearHandoff();
        if (!padSwipeSess) {
          padSwipeSess = {
            claimed: false,
            segIds: { left: -1, right: -1 },
            points: { left: [], right: [] },
          };
        }
        padSwipeSess.segIds[pHand] += 1;
        const seg = Math.max(0, padSwipeSess.segIds[pHand]);
        const kr = targetNode!.getBoundingClientRect();
        const now = Math.round(performance.now());
        pressed[pHand] = {
          kind: "alpha",
          keyId,
          keyRect: {
            left: kr.left,
            top: kr.top,
            right: kr.right,
            bottom: kr.bottom,
            width: kr.width,
            height: kr.height,
          },
          startX: pt.x,
          startY: pt.y,
          maxDist: 0,
          seg,
        };
        const firstPt: SimSwipePt = {
          x: Number(pt.x.toFixed(2)),
          y: Number(pt.y.toFixed(2)),
          t: now,
          seg,
        };
        padSwipeSess.points[pHand].push(firstPt);
        updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);

        const otherHand: PadHand = pHand === "left" ? "right" : "left";
        if (padSwipeSess.claimed || pressed[otherHand]?.kind === "alpha") {
          claimPadSwipe();
          padSwipeSess.feedback?.point(pHand, { x: firstPt.x, y: firstPt.y, time: firstPt.t, seg });
        } else {
          setPressedTapKey(keyId);
        }
      } else {
        const curPress = pressed[pHand];
        clearBackspaceTimers(pHand);
        delete pressed[pHand];
        setPressedTapKey("");
        if (padActive[pHand]) {
          updateCursorAndHover(pHand, lastRaw[pHand].x, lastRaw[pHand].y, true);
        }
        if (!curPress) return;

        if (curPress.kind === "alpha" && padSwipeSess) {
          padSwipeSess.feedback?.release(pHand);
          if (!padSwipeSess.claimed) {
            padSwipeSess.feedback?.finish("canceled");
            padSwipeSess = null;
            br.handleSingleKeyTap(curPress.keyId);
            return;
          }
          if (!pressed.left && !pressed.right) {
            const otherHand: PadHand = pHand === "left" ? "right" : "left";
            const singlePadFull = br.padSpanRatio >= 0.99 && !touching[otherHand];
            if (singlePadFull) {
              commitPadSwipeNow();
            } else {
              clearHandoff();
              handoffTimer = setTimeout(() => {
                handoffTimer = undefined;
                if (!disposed && !pressed.left && !pressed.right) {
                  commitPadSwipeNow();
                }
              }, 210);
            }
          }
        }
      }
    };

    const syncActionset = () => {
      if (disposed) return;
      const shouldOwn = isHeroOnScreen() && !isAnyRealVkmShowing();
      const pullPct = latestSimBridgeRef.current.triggerSoftPullPct ?? 35;
      setSoftTriggerLease("hero-sim", shouldOwn && pullPct < 92, pullPct);
      try {
        if (shouldOwn) {
          tpInput?.EnableAnalogInputMessages?.(true);
          steamClientInput?.SetKeyboardActionset?.(true, false);
          actionsetOwned = true;
        } else if (actionsetOwned) {
          actionsetOwned = false;
          hidePadCursor("left");
          hidePadCursor("right");
          if (!isAnyRealVkmShowing()) {
            tpInput?.EnableAnalogInputMessages?.(false);
            steamClientInput?.SetKeyboardActionset?.(false, false);
          }
        }
      } catch {
        /* resilient across SteamUI builds */
      }
    };

    let subAnalog: any;
    let subDown: any;
    let subUp: any;
    let softArb: SoftTriggerArbitrator | undefined;
    let unsubSoftTrigger: (() => void) | undefined;
    if (tpInput) {
      subAnalog = tpInput.RegisterForAnalog(onAnalog);
      subDown = tpInput.RegisterForGamepadButtonDown(
        (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number, rep?: boolean) =>
          onPadButton(true, btnOrEv, src, ctrl, rep),
      );
      subUp = tpInput.RegisterForGamepadButtonUp(
        (btnOrEv: PadButtonCallbackArg, src?: number, ctrl?: number) =>
          onPadButton(false, btnOrEv, src, ctrl, false),
      );
      softArb = new SoftTriggerArbitrator(tpInput, {
        isEnabled: () =>
          !disposed &&
          isHeroOnScreen() &&
          !isAnyRealVkmShowing() &&
          (latestSimBridgeRef.current.triggerSoftPullPct ?? 35) < 92,
        isPadTouched: (side) => Boolean(touching[side] || padActive[side]),
      });
      unsubSoftTrigger = subscribeSoftTrigger((side, down) => {
        softArb?.handleSoftTrigger(side, down);
      });
    }

    const reprojectActivePads = () => {
      cachedRects = null;
      const fresh = getSimRects(true);
      if (!fresh) return;
      const br = latestSimBridgeRef.current;
      for (const h of ["left", "right"] as const) {
        if (!padActive[h]) continue;
        const step = simMapper.transform(
          h,
          lastRawIn[h].x,
          lastRawIn[h].y,
          performance.now(),
          {
            enabled: br.directEnabledHere,
            scaleX: br.directScaleX,
            scaleY: br.directScaleY,
            thumbBias: br.directThumbBias,
            spanRatio: br.padSpanRatio,
          },
          1.25,
          {
            panelTop: fresh.panel.top,
            panelHeight: fresh.panel.height,
            keysZoneTop: fresh.keysZoneTop,
          },
        );
        lastRaw[h] = { x: step.outRawX, y: step.outRawY };
        updateCursorAndHover(h, step.outRawX, step.outRawY, true);
      }
    };

    (panelEl as any).__kbSimTrackpad = {
      onAnalog,
      onPadButton,
      syncActionset,
      reprojectActivePads,
      hasNativeTpInput: Boolean(tpInput),
      hasSteamClientInput: Boolean(steamClientInput),
    };
    const syncAll = () => {
      if (disposed) return;
      setRealOskOpen(isAnyRealVkmShowing());
      syncActionset();
    };
    const vkmUnsubs: Array<() => void> = [];
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      for (const uiWin of steamUiStore?.m_WindowStore?.SteamUIWindows || []) {
        const subObj = uiWin?.VirtualKeyboardManager?.m_bIsVirtualKeyboardShowing;
        if (subObj && typeof subObj.Subscribe === "function") {
          const sub = subObj.Subscribe(() => {
            syncAll();
            if (reopenTimer !== undefined) clearTimeout(reopenTimer);
            reopenTimer = setTimeout(syncAll, 70);
          });
          vkmUnsubs.push(() => {
            try {
              sub?.Unsubscribe?.();
              sub?.unsubscribe?.();
              if (typeof sub === "function") sub();
            } catch {
              /* ignore */
            }
          });
        }
      }
    } catch {
      /* ignore */
    }
    syncAll();
    const watchdog = setInterval(syncAll, 1000);
    const scroller = stageEl.closest(".kb-wysiwyg-studio") || stageEl.parentElement;
    scroller?.addEventListener("scroll", syncActionset, { passive: true });
    doc.addEventListener("visibilitychange", syncAll);

    const unreg = (h: any) => {
      try {
        if (typeof h?.Unregister === "function") h.Unregister();
        else if (typeof h?.unregister === "function") h.unregister();
      } catch {
        /* ignore */
      }
    };

    return () => {
      disposed = true;
      if (cursorRafId !== undefined && typeof win?.cancelAnimationFrame === "function") {
        win.cancelAnimationFrame(cursorRafId);
        cursorRafId = undefined;
      }
      clearInterval(watchdog);
      if (reopenTimer !== undefined) clearTimeout(reopenTimer);
      for (const fn of vkmUnsubs) fn();
      scroller?.removeEventListener("scroll", syncActionset);
      doc.removeEventListener("visibilitychange", syncAll);
      clearHandoff();
      clearXBtnTimers();
      clearBackspaceTimers("left");
      clearBackspaceTimers("right");
      hidePadCursor("left");
      hidePadCursor("right");
      delete (panelEl as any).__kbSimTrackpad;
      setSoftTriggerLease("hero-sim", false);
      unsubSoftTrigger?.();
      softArb?.detach();
      unreg(subAnalog);
      unreg(subDown);
      unreg(subUp);
      try {
        if (!isAnyRealVkmShowing()) {
          tpInput?.EnableAnalogInputMessages?.(false);
          steamClientInput?.SetKeyboardActionset?.(false, false);
        }
        tpInput?.Destroy?.();
      } catch {
        /* ignore */
      }
    };
  }, []);

  const activeComposingText = stagedWord || (tapPinyin ? simPreedit || tapPinyin : "");
  const hasContent = Boolean(typedText || activeComposingText);

  const resolvePrimaryVkm = (): any => {
    const doc = stageRef.current?.ownerDocument || document;
    const win = (doc.defaultView || (typeof window !== "undefined" ? window : undefined)) as any;
    const sharedWin = typeof window !== "undefined" ? (window as any) : undefined;
    for (const w of [sharedWin, sharedWin?.opener, win?.opener, win].filter(Boolean)) {
      const windows = w?.SteamUIStore?.m_WindowStore?.SteamUIWindows;
      if (Array.isArray(windows) && windows.length > 0) {
        for (const uw of windows) {
          if (uw?.VirtualKeyboardManager && !uw?.IsStandaloneKeyboardWindow?.() && !uw?.IsDesktopOverlayWindow?.()) {
            return uw.VirtualKeyboardManager;
          }
        }
        if (windows[0]?.VirtualKeyboardManager) return windows[0].VirtualKeyboardManager;
      }
    }
    return undefined;
  };

  const clearAllHudText = () => {
    pinyinReqRef.current += 1;
    swipeReqRef.current += 1;
    setTypedText("");
    clearActiveIme();
  };

  const toggleRealOsk = () => {
    const vkm = resolvePrimaryVkm();
    const inputEl = hudInputWrapRef.current?.querySelector<HTMLInputElement>("input") || null;
    if (isSteamVkmShowing(vkm)) {
      try {
        vkm?.SetVirtualKeyboardHidden?.();
        inputEl?.blur?.();
      } catch {
        /* ignore */
      }
      setRealOskOpen(false);
      return;
    }

    const pending = stagedWord || (simLang === "zh" && tapPinyin ? simCands[0] || tapPinyin : "");
    if (pending) {
      setTypedText((prev) => appendCommittedWord(prev, pending));
    }
    clearActiveIme();

    try {
      inputEl?.focus?.();
      inputEl?.click?.();
    } catch {
      /* ignore */
    }

    setTimeout(() => {
      const liveVkm = resolvePrimaryVkm();
      if (!liveVkm) return;
      if (!isSteamVkmShowing(liveVkm)) {
        try {
          if (!fallbackVkRef.current && typeof liveVkm.CreateVirtualKeyboardRef === "function") {
            fallbackVkRef.current = liveVkm.CreateVirtualKeyboardRef({
              onEnterKeyPress: () => liveVkm.SetVirtualKeyboardHidden?.(),
              BIsElementValidForInput: () => Boolean(hudInputWrapRef.current?.isConnected),
            });
          }
          inputEl?.focus?.();
          if (fallbackVkRef.current?.ShowModalKeyboard && effFloating) {
            fallbackVkRef.current.ShowModalKeyboard();
          } else if (fallbackVkRef.current?.ShowVirtualKeyboard) {
            fallbackVkRef.current.ShowVirtualKeyboard();
          } else {
            liveVkm.SetVirtualKeyboardVisible?.();
          }
        } catch {
          /* ignore */
        }
      }
      setRealOskOpen(isSteamVkmShowing(liveVkm));
    }, 24);
  };

  const scaleBadgePct = Math.round(unitScale * 100);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <div ref={stageRef} className="kb-sim-stage" aria-label={t("appearancePreviewStage")}>
        {/* Top Interactive HUD: Live Scale Ratio + Click-to-Summon Real 1:1 OSK Input + Direct 1:1 Toggle Button */}
        <Focusable
          className="kb-sim-hud"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          <span className="kb-sim-hud-scale" aria-hidden="true">
            {t("simHudScaleBadge", { pct: scaleBadgePct })}
          </span>

          <div
            ref={hudInputWrapRef}
            className={`kb-sim-hud-output${hasContent ? " has-text" : ""}${realOskOpen ? " is-live-osk" : ""}`}
            onClick={() => {
              if (!realOskOpen) {
                const pending = stagedWord || (simLang === "zh" && tapPinyin ? simCands[0] || tapPinyin : "");
                if (pending) setTypedText((prev) => appendCommittedWord(prev, pending));
                clearActiveIme();
              }
            }}
          >
            <div className="kb-field-core kb-sim-hud-input-core">
              <TextField
                value={typedText}
                {...({ placeholder: t("simPreviewPlaceholder") } as Record<string, unknown>)}
                onChange={(ev: ChangeEvent<HTMLInputElement>) => setTypedText(ev.target.value)}
              />
            </div>
            {!realOskOpen && activeComposingText && (
              <span className="kb-sim-hud-composing">{activeComposingText}</span>
            )}
            {hasContent && (
              <Focusable
                noFocusRing
                className="kb-sim-hud-clear"
                role="button"
                aria-label={t("commonClear")}
                onOKActionDescription={t("commonClear")}
                onActivate={clearAllHudText}
                onOKButton={clearAllHudText}
                onClick={(e) => {
                  e.stopPropagation();
                  clearAllHudText();
                }}
              >
                ×
              </Focusable>
            )}
          </div>

          <Focusable
            noFocusRing
            className={`kb-sim-hud-realbtn${realOskOpen ? " active" : ""}`}
            role="button"
            aria-pressed={realOskOpen}
            aria-label={t(realOskOpen ? "simHideRealOsk" : "simOpenRealOsk")}
            onOKActionDescription={t(realOskOpen ? "simHideRealOsk" : "simOpenRealOsk")}
            onActivate={toggleRealOsk}
            onOKButton={toggleRealOsk}
            onClick={toggleRealOsk}
          >
            <SimKeyIcon kind="dismiss" size={11} />
            <span>{t(realOskOpen ? "simHideRealOsk" : "simOpenRealOsk")}</span>
          </Focusable>
        </Focusable>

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

        {/* Upper 3 Snap Anchor Hotspots (2D X-Maintaining Row 1) */}
        {effFloating && (
          <Focusable
            className="kb-screen-anchor-row is-top"
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
          >
            {TOP_ANCHOR_HOTSPOTS.map((spot) => (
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
          </Focusable>
        )}

        {/* Live Simulated Keyboard Panel */}
        <div
          ref={oskRef}
          className={`kb-sim-osk${effFloating ? " floating" : " docked"}${realOskOpen ? " is-yielded" : ""}`}
          data-sim-stock-hover={pureStock || theme.respectNativeColors ? "1" : "0"}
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
            padding: pureStock || !effFloating ? "3px 3px 1px 1px" : `${simPanelPad}px`,
            borderRadius: effFloating ? `${Math.max(8, Math.round(16 * unitScale))}px` : "0px",
            boxShadow: effFloating
              ? "0 16px 42px rgba(0, 0, 0, 0.52), 0 0 0 1px rgba(255, 255, 255, 0.14)"
              : "none",
            backdropFilter: "none",
            WebkitBackdropFilter: "none",
            ["--sim-accent" as any]: theme.accentHex,
            ["--kb-trail-touch" as any]: theme.trailTouchHex,
            ["--kb-trail-left" as any]: theme.trailLeftHex,
            ["--kb-trail-right" as any]: theme.trailRightHex,
            transition: isDraggingBar
              ? "none"
              : "left 160ms cubic-bezier(0.22, 1, 0.36, 1), width 140ms ease",
          }}
          onPointerDown={onKeysPointerDown}
          onPointerMove={onKeysPointerMove}
          onPointerUp={finishKeysPointer}
          onPointerCancel={finishKeysPointer}
        >
          {/* Underlay Stack: Isolated Static GPU Backdrop-Blur + Custom Wallpaper + Scrim */}
          <div
            className="kb-sim-underlay"
            aria-hidden="true"
            style={{
              backdropFilter:
                cfg.enabled && !pureStock && !isDraggingBar && effCfg.backdropBlurPx > 0
                  ? `blur(${Math.round(effCfg.backdropBlurPx * 0.75)}px)`
                  : "none",
              WebkitBackdropFilter:
                cfg.enabled && !pureStock && !isDraggingBar && effCfg.backdropBlurPx > 0
                  ? `blur(${Math.round(effCfg.backdropBlurPx * 0.75)}px)`
                  : "none",
            }}
          >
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

          {/* Apple iOS-Style 2-Tier Pinyin Lip + Non-Truncating Scroll Ribbon + Expandable Candidate Sheet */}
          {hasActiveIme && (() => {
            const expandBtnW = Math.max(18, Math.round(24 * unitScale));
            const rowH = simImeH + simGap;
            return (
              <div
                className="kb-sim-ime-shell"
                style={{
                  height: `${simPreeditLipH + rowH}px`,
                  marginBottom: `${simImeBottomGap}px`,
                }}
              >
                {simPreedit && (
                  <div
                    className="kb-sim-ime-preedit-lip"
                    style={{
                      height: `${simPreeditLipH}px`,
                      fontSize: `${simPreeditFontPx}px`,
                      color: pureStock ? "#ffffff" : theme.accentHex,
                    }}
                  >
                    {simPreedit}
                  </div>
                )}
                <div
                  ref={simImeRowRef}
                  style={{
                    width: imeExpanded ? undefined : `calc(100% - ${expandBtnW + 3}px)`,
                    ...(imeExpanded
                      ? {
                          position: "absolute",
                          left: 0,
                          right: 0,
                          top: `${simPreeditLipH}px`,
                          height: `${rowH + simImeBottomGap + Math.round(simKeysBodyH - simPanelPad * 2)}px`,
                          padding: `${Math.max(2, Math.round(3 * unitScale))}px ${expandBtnW + 4}px ${Math.max(3, Math.round(4 * unitScale))}px ${Math.max(2, Math.round(2 * unitScale))}px`,
                          background: rgbaString(scrimRgb, Math.max(0.92, scrimAlpha)),
                          borderRadius: `${Math.max(4, Math.round(simRadius * 0.9))}px`,
                          border: `1px solid ${keyBorder}`,
                          zIndex: 10,
                        }
                      : {
                          height: `${rowH}px`,
                        }),
                  }}
                  className={`kb-sim-ime-row${imeExpanded ? " is-expanded" : ""}`}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    if (imeExpanded || !simImeRowRef.current) return;
                    imeScrollDragRef.current = {
                      pointerId: ev.pointerId,
                      startX: ev.clientX,
                      startScroll: simImeRowRef.current.scrollLeft,
                      moved: false,
                    };
                  }}
                  onPointerMove={(ev) => {
                    const drag = imeScrollDragRef.current;
                    if (!drag || drag.pointerId !== ev.pointerId || !simImeRowRef.current) return;
                    const dx = ev.clientX - drag.startX;
                    if (!drag.moved && Math.abs(dx) >= 5) {
                      drag.moved = true;
                      try { simImeRowRef.current.setPointerCapture?.(ev.pointerId); } catch { /* ignore synthetic/CEF pointerId */ }
                    }
                    if (drag.moved) {
                      simImeRowRef.current.scrollLeft = drag.startScroll - dx;
                    }
                  }}
                  onPointerUp={(ev) => {
                    const drag = imeScrollDragRef.current;
                    if (drag && drag.pointerId === ev.pointerId) {
                      if (drag.moved) {
                        ev.preventDefault();
                        ev.stopPropagation();
                      }
                      setTimeout(() => {
                        if (imeScrollDragRef.current?.pointerId === ev.pointerId) {
                          imeScrollDragRef.current = null;
                        }
                      }, 0);
                    }
                  }}
                  onPointerCancel={() => {
                    imeScrollDragRef.current = null;
                  }}
                >
                  <Focusable
                    style={{ display: "contents" }}
                    flow-children="row"
                    navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
                  >
                    {simCands.map((cand, idx) => (
                      <Focusable
                        key={idx}
                        noFocusRing
                        data-sim-cand-idx={idx}
                        className="kb-sim-ime-cell"
                        style={{
                          padding: `${simPad}px`,
                          height: `${rowH}px`,
                        }}
                        onActivate={() => commitCandidate(cand)}
                        onOKButton={() => commitCandidate(cand)}
                        onOKActionDescription={cand}
                        onPointerDown={(ev) => {
                          ev.stopPropagation();
                        }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (imeScrollDragRef.current?.moved) return;
                          commitCandidate(cand);
                        }}
                        role="button"
                        aria-label={cand}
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
                          <span>{cand}</span>
                        </div>
                      </Focusable>
                    ))}
                  </Focusable>
                </div>
                {simCands.length > 0 && (
                  <div
                    data-sim-ime-expand="1"
                    className="kb-sim-ime-expand-btn"
                    role="button"
                    aria-label={imeExpanded ? t("imeCollapseCandidates") : t("imeExpandCandidates")}
                    style={{
                      top: `${simPreeditLipH + simPad}px`,
                      width: `${expandBtnW}px`,
                      height: `${Math.max(12, rowH - simPad * 2)}px`,
                      borderRadius: `${pureStock ? 0 : Math.max(2, Number((simRadius * 0.82).toFixed(1)))}px`,
                    }}
                    onPointerDown={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                    }}
                    onClick={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      setImeExpanded((prev) => !prev);
                    }}
                  >
                    <svg
                      width={Math.max(9, Math.round(12 * unitScale))}
                      height={Math.max(9, Math.round(12 * unitScale))}
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                      style={{
                        pointerEvents: "none",
                        transform: imeExpanded ? "rotate(180deg)" : "none",
                        transition: "transform 130ms ease",
                      }}
                    >
                      <path
                        d="M4.2 6.2L8 10L11.8 6.2"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>
                )}
              </div>
            );
          })()}

          {/* 5 Key Rows matching SteamOS DOM structure & column proportions 1:1 */}
          {rows.map((row, rIdx) => {
            const rowOuterH = (rIdx === 0 ? simRow0H : simKeyH) + simGap;
            const isCompactRow1 = effCompact && rIdx === 1;
            const isCompactRow2 = effCompact && rIdx === 2;
            return (
              <div
                key={rIdx}
                className="kb-sim-row"
                style={{
                  height: `${rowOuterH}px`,
                  paddingLeft: isCompactRow1 ? "1%" : isCompactRow2 ? "1.8%" : "0px",
                  paddingRight: isCompactRow1 ? "1%" : "0px",
                }}
              >
                {row.map((k) => {
                  const isTapPressed = pressedTapKey === k.id;
                  const isShiftActive =
                    (k.id === "Shift" || k.id === "ShiftR") && shifted
                      ? true
                      : k.id === "Caps" && capsLocked;
                  const displayMain =
                    /^[a-z]$/.test(k.id)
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
                        className="kb-sim-keycap"
                        style={{
                          position: "relative",
                          borderRadius: `${simRadius}px`,
                          background: isTapPressed
                            ? pointerKeyFill
                            : isShiftActive
                              ? rgbaString(theme.accentRgb, 0.34)
                              : k.meta
                                ? metaKeyFill
                                : keyFill,
                          borderColor: isTapPressed || isShiftActive ? theme.accentHex : keyBorder,
                          color: theme.keyTextHex,
                          fontSize: `${k.meta ? simModFontPx : rIdx === 0 ? simNumFontPx : simKeyFontPx}px`,
                          boxShadow: keyShadow,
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
                        {k.icon ? (
                          <SimKeyIcon
                            kind={k.icon}
                            size={simIconPx}
                            langBadge={k.icon === "globe" ? (simLang === "zh" ? "中" : "EN") : undefined}
                          />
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

          {/* 1:1 Left & Right Trackpad Coverage Layers + Native SVG Cursor Reticles */}
          <div
            ref={leftPadLayerRef}
            className="kb-sim-pad-layer is-left"
            style={{ width: padSpanPctCss }}
            aria-hidden="true"
          >
            <svg
              ref={leftPadCursorRef}
              className="kb-sim-pad-cursor"
              viewBox="0 0 30 30"
              width={simCursorSize}
              height={simCursorSize}
              style={{ opacity: 0 }}
            >
              <circle cx="15" cy="15" r="10" fill={simPointerFill} stroke={simPointerStroke} strokeWidth="3" />
            </svg>
          </div>
          <div
            ref={rightPadLayerRef}
            className="kb-sim-pad-layer is-right"
            style={{ width: padSpanPctCss }}
            aria-hidden="true"
          >
            <svg
              ref={rightPadCursorRef}
              className="kb-sim-pad-cursor"
              viewBox="0 0 30 30"
              width={simCursorSize}
              height={simCursorSize}
              style={{ opacity: 0 }}
            >
              <circle cx="15" cy="15" r="10" fill={simPointerFill} stroke={simPointerStroke} strokeWidth="3" />
            </svg>
          </div>
        </div>

        {/* Lower 3 Snap Anchor Hotspots (2D X-Maintaining Row 2) */}
        {effFloating && (
          <Focusable
            className="kb-screen-anchor-row is-bottom"
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
          >
            {BOTTOM_ANCHOR_HOTSPOTS.map((spot) => (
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
          </Focusable>
        )}
      </div>
    </div>
  );
}
