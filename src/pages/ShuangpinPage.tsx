import { DownloadTaskControls } from "../DownloadTaskControls";
import { Focusable, NavEntryPositionPreferences } from "@decky/ui";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { FaBackspace, FaCheck, FaDownload, FaRedoAlt } from "react-icons/fa";
import {
  bootstrapCoreEngine,
  previewCandidates,
  previewSwipeDecode,
  setShuangpinConfig,
} from "../backend";
import {
  ActionButton,
  Card,
  FocusGrid,
  LockedSection,
  SegmentedSwitch,
  StatusPill,
  ToggleRow,
  useSectionLocked,
} from "../components";
import {
  RimeCoreBootstrapIcon,
  ShuangpinKeycapHintsIcon,
  ShuangpinKeymapIcon,
} from "../FeatureIcons";
import { t } from "../i18n";
import {
  canConfigureShuangpin,
  isCoreLexiconActive,
  isShuangpinEffectivelyActive,
  isShuangpinKeycapHintsEffectivelyActive,
  isShuangpinKeycapHintsEnabled,
  resolveShuangpinScheme,
} from "../oskState";
import {
  SHUANGPIN_DRILLS,
  SHUANGPIN_SCHEMES,
  encodeSyllableToShuangpin,
  getShuangpinSchemeSpec,
  type ShuangpinKeyCell,
  type ShuangpinSchemeSpec,
} from "../shuangpin";
import {
  computeSchemeACandidateWindow,
  SCHEME_A_MAX_CANDIDATE_POOL,
  stepSchemeACandidatePage,
} from "../appearance/sim-symbol-state";
import { isSteamVkmShowing } from "../osk-core/safety-contract";
import type { PluginState, ShuangpinSchemeId } from "../types";
import { updateView } from "../viewState";
import { PAD_BTN_BUMPER_LEFT, PAD_BTN_BUMPER_RIGHT } from "../voice/context-detector";

type ShuangpinStageMode = "drill" | "free";

interface SwipeGestureRef {
  pointerId: number;
  startKey: string;
  startX: number;
  startY: number;
  t0: number;
  isSwiping: boolean;
  points: Array<{ x: number; y: number; t: number; seg: number }>;
}

function countCjkChars(s: string): number {
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x4e00 && cp <= 0x9fff) n += 1;
  }
  return n;
}

function computePrefixMatchLen(committed: string, targetChars: readonly string[]): number {
  let matched = 0;
  const committedChars = Array.from(committed);
  for (let i = 0; i < targetChars.length && i < committedChars.length; i += 1) {
    if (committedChars[i] === targetChars[i]) {
      matched += 1;
    } else {
      break;
    }
  }
  return matched;
}

function isAnyRealVkmShowing(doc?: Document | null): boolean {
  try {
    const win = (doc?.defaultView || (typeof window !== "undefined" ? window : undefined)) as any;
    const sharedWin = typeof window !== "undefined" ? (window as any) : undefined;
    for (const w of [sharedWin, sharedWin?.opener, win?.opener, win].filter(Boolean)) {
      const windows = w?.SteamUIStore?.m_WindowStore?.SteamUIWindows;
      if (Array.isArray(windows)) {
        for (const uiWin of windows) {
          if (isSteamVkmShowing(uiWin?.VirtualKeyboardManager)) {
            return true;
          }
        }
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

function SchemeOptionTile({
  spec,
  selected,
  disabled,
  onSelect,
}: {
  spec: ShuangpinSchemeSpec;
  selected: boolean;
  disabled: boolean;
  onSelect: (id: ShuangpinSchemeId) => void;
}) {
  const sectionLocked = useSectionLocked();
  const effDisabled = disabled || sectionLocked;
  const body = (
    <div className="kb-sp-scheme-top">
      <span className="kb-sp-scheme-name">{t(spec.nameKey)}</span>
      <span className={`kb-sp-scheme-radio${selected ? " is-on" : ""}`} aria-hidden="true">
        <i />
      </span>
    </div>
  );

  if (effDisabled) {
    return (
      <div
        className={`kb-sp-scheme-card${selected ? " is-selected" : ""}`}
        aria-disabled="true"
      >
        {body}
      </div>
    );
  }

  const fire = () => {
    if (!selected) {
      onSelect(spec.id);
    }
  };

  return (
    <Focusable
      noFocusRing
      className={`kb-sp-scheme-card${selected ? " is-selected" : ""}`}
      onActivate={fire}
      onOKButton={fire}
      onOKActionDescription={t(spec.nameKey)}
      onGamepadFocus={(event) => {
        (event.currentTarget as HTMLElement | null)?.scrollIntoView?.({ block: "nearest" });
      }}
      onClick={fire}
      role="radio"
      aria-checked={selected}
      aria-label={t(spec.nameKey)}
    >
      {body}
    </Focusable>
  );
}

function InteractiveKeycap({
  cell,
  extraClass = "",
  guideStep,
  pressedKey,
  suppressedFocus = false,
  onPressKey,
  onBackspace,
  onSpace,
}: {
  cell: ShuangpinKeyCell;
  extraClass?: string;
  guideStep?: "init" | "final" | null;
  pressedKey: string;
  suppressedFocus?: boolean;
  onPressKey: (ch: string) => void;
  onBackspace: () => void;
  onSpace: () => void;
}) {
  const sectionLocked = useSectionLocked();
  const lowerKey = cell.key.toLowerCase();
  const isPressed = pressedKey === lowerKey;
  const cls = [
    extraClass || "kb-sp-key",
    cell.specialInitial ? "has-special-init" : "",
    cell.zeroInitialLead ? "has-zero-init" : "",
    guideStep ? "is-guide-next" : "",
    isPressed ? "is-pressed" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const inner = (
    <>
      <div className="kb-sp-key-top">
        <span className="kb-sp-key-letter">{cell.key}</span>
        <span className="kb-sp-key-badges">
          {guideStep && (
            <span className="kb-sp-key-badge is-guide">
              {guideStep === "init" ? t("spStageStepInit") : t("spStageStepFinal")}
            </span>
          )}
          {cell.specialInitial && (
            <span className="kb-sp-key-badge is-init">{cell.specialInitial}</span>
          )}
          {cell.zeroInitialLead && (
            <span className="kb-sp-key-badge is-zero">{t("spKeymapZeroBadge")}</span>
          )}
        </span>
      </div>
      <div className="kb-sp-key-finals">
        {cell.finals.map((fin) => (
          <span className="kb-sp-key-final-line" key={fin}>
            {fin}
          </span>
        ))}
      </div>
    </>
  );

  if (sectionLocked || suppressedFocus) {
    return (
      <div
        className={cls}
        data-sp-key={lowerKey}
        aria-disabled={sectionLocked ? "true" : undefined}
        aria-hidden={suppressedFocus ? "true" : undefined}
      >
        {inner}
      </div>
    );
  }

  return (
    <Focusable
      noFocusRing
      className={cls}
      data-sp-key={lowerKey}
      onActivate={() => onPressKey(lowerKey)}
      onOKButton={() => onPressKey(lowerKey)}
      onOKActionDescription={cell.key}
      onSecondaryButton={(evt: Event) => {
        evt?.stopPropagation?.();
        onBackspace();
      }}
      onSecondaryActionDescription={t("spStageBackspace")}
      onOptionsButton={(evt: Event) => {
        evt?.stopPropagation?.();
        onSpace();
      }}
      onOptionsActionDescription={t("spStageSpaceCommit")}
      aria-label={cell.key}
      role="button"
    >
      {inner}
    </Focusable>
  );
}

function ShuangpinInteractiveStage({
  spec,
  interactiveReady,
}: {
  spec: ShuangpinSchemeSpec;
  interactiveReady: boolean;
}) {
  const sectionLocked = useSectionLocked();
  const [stageMode, setStageMode] = useState<ShuangpinStageMode>("drill");
  const [drillIdx, setDrillIdx] = useState<number>(0);
  const [rawCode, setRawCode] = useState<string>("");
  const [committedText, setCommittedText] = useState<string>("");
  const [preedit, setPreedit] = useState<string>("");
  const [candidates, setCandidates] = useState<string[]>([]);
  const [candOffset, setCandOffset] = useState<number>(0);
  const [candExpanded, setCandExpanded] = useState<boolean>(false);
  const [fromSwipe, setFromSwipe] = useState<boolean>(false);
  const [pressedKey, setPressedKey] = useState<string>("");
  const [trailPoints, setTrailPoints] = useState<string>("");

  const reqSeqRef = useRef<number>(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const rowsHostRef = useRef<HTMLDivElement | null>(null);
  const expandedSheetRef = useRef<HTMLDivElement | null>(null);
  const sheetDragRef = useRef<{
    pointerId: number;
    startY: number;
    startScrollTop: number;
    moved: boolean;
  } | null>(null);
  const gestureRef = useRef<SwipeGestureRef | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);
  const candStateRef = useRef<{
    candidates: string[];
    candOffset: number;
    candExpanded: boolean;
  }>({
    candidates: [],
    candOffset: 0,
    candExpanded: false,
  });
  candStateRef.current = { candidates, candOffset, candExpanded };
  const liveStageRef = useRef({ sectionLocked, interactiveReady });
  liveStageRef.current = { sectionLocked, interactiveReady };

  const {
    pageSize,
    clampedOffset,
    visibleCandidates,
    canPagePrev,
    canPageNext,
    leadingCandidate,
  } = computeSchemeACandidateWindow(candidates, candOffset, candExpanded);

  const resetExpandedScroll = () => {
    if (expandedSheetRef.current) {
      expandedSheetRef.current.scrollTop = 0;
    }
  };

  const resetCandidatePaging = (nextCands?: string[]) => {
    const list = nextCands ?? candStateRef.current.candidates;
    candStateRef.current = {
      candidates: list,
      candOffset: 0,
      candExpanded: false,
    };
    setCandOffset(0);
    setCandExpanded(false);
    resetExpandedScroll();
  };

  const pageCandidates = (dir: -1 | 1): boolean => {
    const cur = candStateRef.current;
    if (cur.candidates.length === 0) return false;
    const step = stepSchemeACandidatePage(cur.candidates, cur.candOffset, cur.candExpanded, dir);
    if (!step.moved) return false;
    candStateRef.current = { ...cur, candOffset: step.nextOffset };
    setCandOffset(step.nextOffset);
    resetExpandedScroll();
    return true;
  };

  const toggleCandExpanded = () => {
    const cur = candStateRef.current;
    const anchored =
      cur.candidates.length > 0 ? Math.min(cur.candOffset, Math.max(0, cur.candidates.length - 1)) : 0;
    const nextExpanded = !cur.candExpanded;
    candStateRef.current = {
      ...cur,
      candOffset: anchored,
      candExpanded: nextExpanded,
    };
    setCandOffset(anchored);
    setCandExpanded(nextExpanded);
    resetExpandedScroll();
  };

  const activeDrill = SHUANGPIN_DRILLS[drillIdx % SHUANGPIN_DRILLS.length];

  const drillCodes = useMemo(
    () => activeDrill.syllables.map((sy) => encodeSyllableToShuangpin(sy, spec.id)),
    [activeDrill, spec.id],
  );

  useEffect(() => {
    reqSeqRef.current += 1;
    setRawCode("");
    setPreedit("");
    setCandidates([]);
    resetCandidatePaging([]);
    setFromSwipe(false);
    if (stageMode === "drill") {
      setCommittedText("");
    }
  }, [spec.id]);

  useEffect(() => {
    if (fromSwipe) return;
    resetCandidatePaging();
    const clean = rawCode.trim();
    if (!clean || !interactiveReady || sectionLocked) {
      if (!clean) {
        setPreedit("");
        setCandidates([]);
        resetCandidatePaging([]);
      }
      return;
    }
    const seq = ++reqSeqRef.current;
    void previewCandidates(clean, false, spec.rimeSchemaId)
      .then((res) => {
        if (reqSeqRef.current !== seq) return;
        const nextCands = Array.isArray(res.candidates)
          ? res.candidates.slice(0, SCHEME_A_MAX_CANDIDATE_POOL)
          : [];
        setPreedit(res.preedit || clean);
        resetCandidatePaging(nextCands);
        setCandidates(nextCands);
      })
      .catch(() => {
        if (reqSeqRef.current !== seq) return;
        setPreedit(clean);
        resetCandidatePaging([]);
        setCandidates([]);
      });
  }, [rawCode, fromSwipe, interactiveReady, sectionLocked, spec.rimeSchemaId]);

  useEffect(() => {
    const stageEl = stageRootRef.current;
    if (!stageEl) return;
    const doc = stageEl.ownerDocument || (typeof document !== "undefined" ? document : null);
    const seenEvents = new WeakSet<Event>();

    const onVgpButton = (ev: Event) => {
      if (seenEvents.has(ev)) return;
      const detail = (ev as CustomEvent).detail as Record<string, unknown> | undefined;
      const rawSrc = typeof detail?.source === "number" ? detail.source : undefined;
      if (rawSrc === 5 || rawSrc === 6) return;
      const btn = Number(detail?.button ?? (ev as any).button);
      if (btn !== PAD_BTN_BUMPER_LEFT && btn !== PAD_BTN_BUMPER_RIGHT) return;

      const live = liveStageRef.current;
      if (live.sectionLocked || !live.interactiveReady || candStateRef.current.candidates.length === 0) {
        return;
      }
      if (isAnyRealVkmShowing(doc)) return;

      const targetInStage = Boolean(
        ev.target && typeof stageEl.contains === "function" && stageEl.contains(ev.target as Node),
      );
      const focusInStage = Boolean(
        doc?.activeElement && typeof stageEl.contains === "function" && stageEl.contains(doc.activeElement),
      );
      const r = typeof stageEl.getBoundingClientRect === "function" ? stageEl.getBoundingClientRect() : null;
      const vh = (doc?.defaultView as any)?.innerHeight || 534;
      const stageVisible =
        doc?.visibilityState !== "hidden" &&
        (!r ||
          (r.width === 0 && r.height === 0) ||
          (r.width > 40 && r.height > 40 && r.bottom > 24 && r.top < vh - 16));
      if (!targetInStage && !focusInStage && !stageVisible) return;

      seenEvents.add(ev);
      ev.preventDefault();
      ev.stopPropagation();
      (ev as any).stopImmediatePropagation?.();
      if (ev.type === "vgp_onbuttondown") {
        const isRepeat = Boolean(detail?.is_repeat ?? detail?.bRepeat ?? (ev as any).repeat);
        if (!isRepeat) {
          pageCandidates(btn === PAD_BTN_BUMPER_LEFT ? -1 : 1);
        }
      }
    };

    stageEl.addEventListener("vgp_onbuttondown", onVgpButton, true);
    stageEl.addEventListener("vgp_onbuttonup", onVgpButton, true);
    doc?.addEventListener("vgp_onbuttondown", onVgpButton, true);
    doc?.addEventListener("vgp_onbuttonup", onVgpButton, true);
    return () => {
      stageEl.removeEventListener("vgp_onbuttondown", onVgpButton, true);
      stageEl.removeEventListener("vgp_onbuttonup", onVgpButton, true);
      doc?.removeEventListener("vgp_onbuttondown", onVgpButton, true);
      doc?.removeEventListener("vgp_onbuttonup", onVgpButton, true);
    };
  }, []);

  const matchedLen = useMemo(() => {
    if (stageMode !== "drill") return 0;
    if (committedText.includes(activeDrill.phrase)) return activeDrill.chars.length;
    return computePrefixMatchLen(committedText, activeDrill.chars);
  }, [stageMode, committedText, activeDrill]);

  const drillComplete = stageMode === "drill" && matchedLen >= activeDrill.chars.length;

  const guideSpotlight = useMemo((): { keys: Record<string, "init" | "final">; readyToCommit: boolean } => {
    if (stageMode !== "drill" || drillComplete || sectionLocked) {
      return { keys: {}, readyToCommit: false };
    }
    const cleanLetters = rawCode.replace(/'/g, "");
    const sylOffset = Math.floor(cleanLetters.length / 2);
    const posInSyl = cleanLetters.length % 2;
    const targetIdx = matchedLen + sylOffset;
    if (targetIdx >= drillCodes.length) {
      return { keys: {}, readyToCommit: candidates.length > 0 };
    }
    const targetEnc = drillCodes[targetIdx];
    const keys: Record<string, "init" | "final"> = {};
    if (posInSyl === 0) {
      const k0 = (targetEnc.primary[0] || "").toUpperCase();
      if (k0) keys[k0] = "init";
    } else {
      const k1 = (targetEnc.primary[1] || "").toUpperCase();
      if (k1) keys[k1] = "final";
    }
    return { keys, readyToCommit: false };
  }, [stageMode, drillComplete, sectionLocked, rawCode, matchedLen, drillCodes, candidates.length]);

  const flashKey = (ch: string) => {
    setPressedKey(ch);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setPressedKey(""), 150);
  };

  const advanceDrill = () => {
    reqSeqRef.current += 1;
    setDrillIdx((idx) => (idx + 1) % SHUANGPIN_DRILLS.length);
    setRawCode("");
    setCommittedText("");
    setPreedit("");
    setCandidates([]);
    resetCandidatePaging([]);
    setFromSwipe(false);
  };

  const handlePressKey = (ch: string) => {
    if (sectionLocked) return;
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    flashKey(ch);
    if (drillComplete) {
      setCommittedText("");
    }
    resetCandidatePaging();
    setFromSwipe(false);
    setRawCode((prev) => (prev.length < 32 ? prev + ch : prev));
  };

  const commitCandidate = (word: string) => {
    if (!word) return;
    const nextCommitted = committedText + word;
    setCommittedText(nextCommitted);
    if (fromSwipe) {
      reqSeqRef.current += 1;
      setRawCode("");
      setPreedit("");
      setCandidates([]);
      resetCandidatePaging([]);
      setFromSwipe(false);
      return;
    }
    const cleanLetters = rawCode.replace(/'/g, "");
    const cjkN = countCjkChars(word);
    const asciiRuns = (word.match(/[A-Za-z0-9]+/g) || []).length;
    const units = cjkN + asciiRuns;
    const consumeChars = units > 0 ? units * 2 : 2;
    if (consumeChars > 0 && consumeChars < cleanLetters.length) {
      resetCandidatePaging();
      setRawCode(cleanLetters.slice(consumeChars));
    } else {
      reqSeqRef.current += 1;
      setRawCode("");
      setPreedit("");
      setCandidates([]);
      resetCandidatePaging([]);
    }
  };

  const handleSpace = () => {
    if (sectionLocked) return;
    if (drillComplete) {
      advanceDrill();
      return;
    }
    if (candidates.length > 0) {
      commitCandidate(visibleCandidates[0] || leadingCandidate || candidates[0]);
    } else if (rawCode) {
      setCommittedText((prev) => prev + rawCode);
      setRawCode("");
      setPreedit("");
      setCandidates([]);
      resetCandidatePaging([]);
      setFromSwipe(false);
    } else if (stageMode === "free" && committedText) {
      setCommittedText((prev) => prev + " ");
    }
  };

  const handleBackspace = () => {
    if (sectionLocked) return;
    if (fromSwipe || rawCode.length > 0) {
      if (fromSwipe) {
        reqSeqRef.current += 1;
        setRawCode("");
        setPreedit("");
        setCandidates([]);
        resetCandidatePaging([]);
        setFromSwipe(false);
      } else {
        resetCandidatePaging();
        setRawCode((prev) => prev.slice(0, -1));
      }
      return;
    }
    if (committedText.length > 0) {
      const chars = Array.from(committedText);
      chars.pop();
      setCommittedText(chars.join(""));
    }
  };

  const handleClear = () => {
    if (sectionLocked) return;
    reqSeqRef.current += 1;
    setRawCode("");
    setCommittedText("");
    setPreedit("");
    setCandidates([]);
    resetCandidatePaging([]);
    setFromSwipe(false);
  };

  const handleRowsPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (sectionLocked || !interactiveReady || candExpanded) return;
    const host = rowsHostRef.current;
    const keyEl = (e.target as HTMLElement | null)?.closest?.("[data-sp-key]") as HTMLElement | null;
    if (!host || !keyEl) return;
    const startKey = keyEl.getAttribute("data-sp-key") || "";
    if (!startKey) return;
    const rect = host.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    try {
      host.setPointerCapture?.(e.pointerId);
    } catch {
      /* ignore synthetic pointerId */
    }
    gestureRef.current = {
      pointerId: e.pointerId,
      startKey,
      startX: x,
      startY: y,
      t0: performance.now(),
      isSwiping: false,
      points: [{ x, y, t: 0, seg: 0 }],
    };
    setTrailPoints("");
  };

  const handleRowsPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    const host = rowsHostRef.current;
    if (!g || g.pointerId !== e.pointerId || !host) return;
    const rect = host.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const dist = Math.hypot(x - g.startX, y - g.startY);
    if (!g.isSwiping && dist >= 20 && g.startKey !== ";") {
      g.isSwiping = true;
    }
    if (g.isSwiping) {
      const tNow = Math.max(1, Math.round(performance.now() - g.t0));
      g.points.push({ x, y, t: tNow, seg: 0 });
      const tail = g.points.slice(-48);
      setTrailPoints(tail.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" "));
    }
  };

  const finishGesture = (e: ReactPointerEvent<HTMLDivElement>, canceled: boolean) => {
    const g = gestureRef.current;
    const host = rowsHostRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    setTrailPoints("");
    if (canceled || !g.isSwiping || !host) {
      return;
    }
    suppressNextClickRef.current = true;
    setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 80);

    if (g.points.length < 4) return;
    const hostRect = host.getBoundingClientRect();
    const keyEls = Array.from(host.querySelectorAll<HTMLElement>(".kb-sp-key[data-sp-key]"));
    const keyPayload: Array<{ key: string; x: number; y: number; width: number; height: number }> = [];
    for (const el of keyEls) {
      const k = el.getAttribute("data-sp-key") || "";
      if (k.length === 1 && k >= "a" && k <= "z") {
        const kr = el.getBoundingClientRect();
        keyPayload.push({
          key: k,
          x: kr.left - hostRect.left,
          y: kr.top - hostRect.top,
          width: kr.width,
          height: kr.height,
        });
      }
    }
    if (keyPayload.length !== 26) return;
    const seq = ++reqSeqRef.current;
    void previewSwipeDecode("pinyin", { points: { touch: g.points } }, keyPayload, spec.rimeSchemaId)
      .then((res) => {
        if (reqSeqRef.current !== seq) return;
        if (res.ok && Array.isArray(res.candidates) && res.candidates.length > 0) {
          const nextCands = res.candidates.slice(0, SCHEME_A_MAX_CANDIDATE_POOL);
          if (drillComplete) setCommittedText("");
          setFromSwipe(true);
          setRawCode(res.pinyin || "");
          setPreedit(res.pinyin || "");
          resetCandidatePaging(nextCands);
          setCandidates(nextCands);
        }
      })
      .catch(() => undefined);
  };

  const semiCell: ShuangpinKeyCell = { key: ";", finals: ["ing"] };

  const renderPagerButtons = (keyPrefix: string) => (
    <>
      {canPagePrev && (
        <Focusable
          key={`${keyPrefix}-prev`}
          noFocusRing
          data-sp-cand-pager="prev"
          className="kb-sp-cand-pager"
          onActivate={() => {
            pageCandidates(-1);
          }}
          onOKButton={() => {
            pageCandidates(-1);
          }}
          onOKActionDescription={t("licensesPrevPage")}
          onSecondaryButton={(evt: Event) => {
            evt?.stopPropagation?.();
            handleBackspace();
          }}
          onSecondaryActionDescription={t("spStageBackspace")}
          onOptionsButton={(evt: Event) => {
            evt?.stopPropagation?.();
            handleSpace();
          }}
          onOptionsActionDescription={t("spStageSpaceCommit")}
          onClick={(ev) => {
            ev.stopPropagation();
            if (sheetDragRef.current?.moved) return;
            pageCandidates(-1);
          }}
          role="button"
          aria-label={t("licensesPrevPage")}
        >
          <span>‹</span>
        </Focusable>
      )}
      {canPageNext && (
        <Focusable
          key={`${keyPrefix}-next`}
          noFocusRing
          data-sp-cand-pager="next"
          className="kb-sp-cand-pager"
          onActivate={() => {
            pageCandidates(1);
          }}
          onOKButton={() => {
            pageCandidates(1);
          }}
          onOKActionDescription={t("licensesNextPage")}
          onSecondaryButton={(evt: Event) => {
            evt?.stopPropagation?.();
            handleBackspace();
          }}
          onSecondaryActionDescription={t("spStageBackspace")}
          onOptionsButton={(evt: Event) => {
            evt?.stopPropagation?.();
            handleSpace();
          }}
          onOptionsActionDescription={t("spStageSpaceCommit")}
          onClick={(ev) => {
            ev.stopPropagation();
            if (sheetDragRef.current?.moved) return;
            pageCandidates(1);
          }}
          role="button"
          aria-label={t("licensesNextPage")}
        >
          <span>›</span>
        </Focusable>
      )}
    </>
  );

  return (
    <div
      ref={stageRootRef}
      className="kb-sp-keymap-stage"
      data-sp-page-size={pageSize}
      aria-label={t(spec.nameKey)}
      onKeyDown={(e) => {
        if (sectionLocked || !interactiveReady) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const k = e.key;
        if (/^[a-zA-Z]$/.test(k)) {
          e.preventDefault();
          e.stopPropagation();
          handlePressKey(k.toLowerCase());
        } else if (k === ";" && spec.usesSemicolonIng) {
          e.preventDefault();
          e.stopPropagation();
          handlePressKey(";");
        } else if (k >= "1" && k <= "5") {
          const idx = Number(k) - 1;
          if (visibleCandidates[idx]) {
            e.preventDefault();
            e.stopPropagation();
            commitCandidate(visibleCandidates[idx]);
          }
        } else if ((k === "PageDown" || k === "=") && candidates.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          pageCandidates(1);
        } else if ((k === "PageUp" || k === "-") && candidates.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          pageCandidates(-1);
        } else if (k === " ") {
          e.preventDefault();
          e.stopPropagation();
          handleSpace();
        } else if (k === "Backspace") {
          e.preventDefault();
          e.stopPropagation();
          handleBackspace();
        } else if (k === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          handleClear();
        }
      }}
    >
      {/* Band 1: Mode Switch + Inline Drill Target Chips + Next Button */}
      <div className="kb-sp-keymap-head">
        <div className="kb-sp-head-left">
          <SegmentedSwitch<ShuangpinStageMode>
            value={stageMode}
            options={[
              { id: "drill", label: t("spStageModeDrill") },
              { id: "free", label: t("spStageModeFree") },
            ]}
            onChange={(nextMode) => {
              setStageMode(nextMode);
              handleClear();
            }}
          />

          {stageMode === "drill" && (
            <div className={`kb-sp-drill-chars${drillComplete ? " is-complete" : ""}`}>
              {activeDrill.chars.map((ch, idx) => {
                const isDone = idx < matchedLen;
                const isCurrent = !drillComplete && idx === matchedLen;
                const enc = drillCodes[idx];
                return (
                  <div
                    key={`${activeDrill.id}-${idx}`}
                    className={`kb-sp-drill-chip${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}`}
                  >
                    <span className="kb-sp-drill-hanzi">
                      {ch}
                      {isDone && <FaCheck className="kb-sp-drill-check" aria-hidden="true" />}
                    </span>
                    <span className="kb-sp-drill-meta">
                      <span className="kb-sp-drill-py">{activeDrill.syllables[idx]}</span>
                      <code className="kb-sp-drill-code">{enc.display}</code>
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {stageMode === "drill" && (
          <div className="kb-sp-head-right">
            <span className="kb-mono-tag">
              {drillIdx + 1}/{SHUANGPIN_DRILLS.length}
            </span>
            <ActionButton onClick={advanceDrill} ariaLabel={t("spStageNextDrillBtn")}>
              <FaRedoAlt aria-hidden="true" /> {t("spStageNextDrillBtn")}
            </ActionButton>
          </div>
        )}
      </div>

      {/* Band 2: Single-Row Input Bar, Inline 5-Word Paged Candidates + Expand Chevron & Key Actions */}
      <div className="kb-sp-live-console">
        <div className="kb-sp-console-main">
          <div className="kb-sp-live-buffer">
            {committedText && <span className="kb-sp-committed">{committedText}</span>}
            {rawCode && (
              <span className="kb-sp-composing">
                <code>{rawCode}</code>
                {preedit && preedit !== rawCode && (
                  <span className="kb-sp-preedit-sub">{preedit}</span>
                )}
              </span>
            )}
            <i className="kb-sp-caret" aria-hidden="true" />
          </div>

          {candidates.length > 0 && (
            <Focusable
              className="kb-sp-cand-ribbon"
              flow-children="row"
              navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
            >
              {!candExpanded &&
                visibleCandidates.map((cand, idx) => {
                  const globalIdx = clampedOffset + idx;
                  const isSpot = idx === 0 && guideSpotlight.readyToCommit;
                  return (
                    <Focusable
                      key={`${globalIdx}-${cand}`}
                      noFocusRing
                      data-sp-cand-idx={globalIdx}
                      className={`kb-sp-cand-chip${idx === 0 ? " is-top" : ""}${isSpot ? " is-guide-next" : ""}`}
                      onActivate={() => commitCandidate(cand)}
                      onOKButton={() => commitCandidate(cand)}
                      onOKActionDescription={cand}
                      onSecondaryButton={(evt: Event) => {
                        evt?.stopPropagation?.();
                        handleBackspace();
                      }}
                      onSecondaryActionDescription={t("spStageBackspace")}
                      onOptionsButton={(evt: Event) => {
                        evt?.stopPropagation?.();
                        handleSpace();
                      }}
                      onOptionsActionDescription={t("spStageSpaceCommit")}
                      onClick={() => commitCandidate(cand)}
                      role="button"
                      aria-label={`${idx + 1}. ${cand}`}
                    >
                      <span className="kb-sp-cand-idx">{idx + 1}</span>
                      <span className="kb-sp-cand-txt">{cand}</span>
                    </Focusable>
                  );
                })}
              {!candExpanded && renderPagerButtons("sp-ribbon-pager")}
              {(candidates.length > 5 || candExpanded) && (
                <Focusable
                  key="sp-cand-expand"
                  noFocusRing
                  data-sp-cand-expand="1"
                  className={`kb-sp-cand-expand-btn${candExpanded ? " is-expanded" : ""}`}
                  aria-expanded={candExpanded}
                  aria-label={t(candExpanded ? "imeCollapseCandidates" : "imeExpandCandidates")}
                  onOKActionDescription={t(candExpanded ? "imeCollapseCandidates" : "imeExpandCandidates")}
                  onActivate={toggleCandExpanded}
                  onOKButton={toggleCandExpanded}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    toggleCandExpanded();
                  }}
                  role="button"
                >
                  <svg
                    className="kb-sp-cand-expand-icon"
                    width={12}
                    height={12}
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="M4.2 6.2L8 10L11.8 6.2"
                      stroke="currentColor"
                      strokeWidth="1.9"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </Focusable>
              )}
            </Focusable>
          )}
        </div>

        <Focusable
          className="kb-sp-stage-actions"
          flow-children="row"
          navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
        >
          <ActionButton
            variant={guideSpotlight.readyToCommit || drillComplete ? "primary" : "default"}
            disabled={!drillComplete && !rawCode && candidates.length === 0 && !committedText}
            onClick={handleSpace}
            ariaLabel={drillComplete ? t("spStageNextOnSpace") : t("spStageSpaceCommit")}
          >
            ␣{drillComplete ? ` ${t("spStageNextOnSpace")}` : ""}
          </ActionButton>
          <ActionButton
            disabled={!rawCode && !committedText}
            onClick={handleBackspace}
            ariaLabel={t("spStageBackspace")}
          >
            <FaBackspace aria-hidden="true" />
          </ActionButton>
          {(rawCode || committedText) && (
            <ActionButton
              variant="ghost"
              onClick={handleClear}
              ariaLabel={t("spStageClear")}
            >
              {t("spStageClear")}
            </ActionButton>
          )}
        </Focusable>
      </div>

      {/* Band 3: Interactive 26-Key (+ `;` on MS/Sogou) Keyboard + Expandable 30-Word Multi-Row Overlay Sheet */}
      <div
        ref={rowsHostRef}
        className="kb-sp-keymap-rows"
        onPointerDown={handleRowsPointerDown}
        onPointerMove={handleRowsPointerMove}
        onPointerUp={(e) => finishGesture(e, false)}
        onPointerCancel={(e) => finishGesture(e, true)}
      >
        {trailPoints && (
          <svg className="kb-sp-swipe-svg" aria-hidden="true">
            <polyline points={trailPoints} />
          </svg>
        )}

        {spec.rows.map((row, rIdx) => {
          const showSemi = rIdx === 1 && spec.usesSemicolonIng;
          const rowInner = (
            <>
              {row.map((cell) => (
                <InteractiveKeycap
                  key={cell.key}
                  cell={cell}
                  guideStep={guideSpotlight.keys[cell.key] || null}
                  pressedKey={pressedKey}
                  suppressedFocus={candExpanded}
                  onPressKey={handlePressKey}
                  onBackspace={handleBackspace}
                  onSpace={handleSpace}
                />
              ))}
              {showSemi && (
                <InteractiveKeycap
                  key=";"
                  cell={semiCell}
                  extraClass="kb-sp-semi-key"
                  guideStep={guideSpotlight.keys[";"] || null}
                  pressedKey={pressedKey}
                  suppressedFocus={candExpanded}
                  onPressKey={handlePressKey}
                  onBackspace={handleBackspace}
                  onSpace={handleSpace}
                />
              )}
            </>
          );

          if (sectionLocked || candExpanded) {
            return (
              <div
                className={`kb-sp-keymap-row row-${rIdx + 1}${showSemi ? " has-semi" : ""}`}
                key={rIdx}
              >
                {rowInner}
              </div>
            );
          }
          return (
            <Focusable
              key={rIdx}
              className={`kb-sp-keymap-row row-${rIdx + 1}${showSemi ? " has-semi" : ""}`}
              flow-children="row"
              navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
            >
              {rowInner}
            </Focusable>
          );
        })}

        {candExpanded && candidates.length > 0 && (
          <div
            ref={expandedSheetRef}
            className="kb-sp-cand-expanded-sheet"
            onPointerDown={(ev) => {
              ev.stopPropagation();
              if (!expandedSheetRef.current) return;
              sheetDragRef.current = {
                pointerId: ev.pointerId,
                startY: ev.clientY,
                startScrollTop: expandedSheetRef.current.scrollTop,
                moved: false,
              };
            }}
            onPointerMove={(ev) => {
              ev.stopPropagation();
              const drag = sheetDragRef.current;
              if (!drag || drag.pointerId !== ev.pointerId || !expandedSheetRef.current) return;
              const dy = ev.clientY - drag.startY;
              if (!drag.moved && Math.abs(dy) >= 5) {
                drag.moved = true;
                try {
                  expandedSheetRef.current.setPointerCapture?.(ev.pointerId);
                } catch {
                  /* ignore synthetic pointerId */
                }
              }
              if (drag.moved) {
                expandedSheetRef.current.scrollTop = drag.startScrollTop - dy;
              }
            }}
            onPointerUp={(ev) => {
              ev.stopPropagation();
              const drag = sheetDragRef.current;
              if (drag && drag.pointerId === ev.pointerId) {
                if (drag.moved) {
                  ev.preventDefault();
                }
                setTimeout(() => {
                  if (sheetDragRef.current?.pointerId === ev.pointerId) {
                    sheetDragRef.current = null;
                  }
                }, 0);
              }
            }}
            onPointerCancel={(ev) => {
              ev.stopPropagation();
              sheetDragRef.current = null;
            }}
            onClickCapture={(ev) => {
              if (sheetDragRef.current?.moved) {
                ev.preventDefault();
                ev.stopPropagation();
              }
            }}
          >
            <Focusable
              className="kb-sp-cand-expanded-grid"
              flow-children="row"
              navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
              onCancelButton={() => {
                setCandExpanded(false);
              }}
              onCancelActionDescription={t("imeCollapseCandidates")}
            >
              {visibleCandidates.map((cand, idx) => {
                const globalIdx = clampedOffset + idx;
                const isSpot = idx === 0 && guideSpotlight.readyToCommit;
                return (
                  <Focusable
                    key={`${globalIdx}-${cand}`}
                    noFocusRing
                    data-sp-cand-idx={globalIdx}
                    className={`kb-sp-cand-chip${idx === 0 ? " is-top" : ""}${isSpot ? " is-guide-next" : ""}`}
                    onActivate={() => commitCandidate(cand)}
                    onOKButton={() => commitCandidate(cand)}
                    onOKActionDescription={cand}
                    onSecondaryButton={(evt: Event) => {
                      evt?.stopPropagation?.();
                      handleBackspace();
                    }}
                    onSecondaryActionDescription={t("spStageBackspace")}
                    onOptionsButton={(evt: Event) => {
                      evt?.stopPropagation?.();
                      handleSpace();
                    }}
                    onOptionsActionDescription={t("spStageSpaceCommit")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      if (sheetDragRef.current?.moved) return;
                      commitCandidate(cand);
                    }}
                    role="button"
                    aria-label={idx < 5 ? `${idx + 1}. ${cand}` : cand}
                  >
                    {idx < 5 && <span className="kb-sp-cand-idx">{idx + 1}</span>}
                    <span className="kb-sp-cand-txt">{cand}</span>
                  </Focusable>
                );
              })}
              {renderPagerButtons("sp-sheet-pager")}
            </Focusable>
          </div>
        )}
      </div>
    </div>
  );
}

export function ShuangpinPage({
  state,
  runAction,
}: {
  state: PluginState | null;
  runAction: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const coreReady = canConfigureShuangpin(state);
  const coreActive = isCoreLexiconActive(state);
  const shuangpinPrefOn = Boolean(state?.shuangpin?.enabled);
  const shuangpinEffectiveOn = isShuangpinEffectivelyActive(state);
  const keycapHintsPrefOn = isShuangpinKeycapHintsEnabled(state);
  const keycapHintsEffectiveOn = isShuangpinKeycapHintsEffectivelyActive(state);
  const schemeId = resolveShuangpinScheme(state);
  const activeSpec = getShuangpinSchemeSpec(schemeId);
  const [bootstrapping, setBootstrapping] = useState(false);
  const taskRunning = state?.task?.status === "running";

  const stageCardLocked = !coreReady;

  return (
    <div className="kb-page-stack">
      {!coreReady && (
        <Card>
          <div className="kb-sp-bootstrap-box">
            <div className="kb-sp-bootstrap-info">
              <span className="kb-tile-icon is-off">
                <RimeCoreBootstrapIcon active={false} />
              </span>
              <span className="kb-sp-scheme-name">{t("spNeedCoreTitle")}</span>
            </div>
            <div className="kb-u-row kb-u-gap-8">
              <ActionButton
                onClick={() => updateView({ page: "repos", focus: "content" })}
              >
                {t("spGoEnginePageBtn")}
              </ActionButton>
              <DownloadTaskControls
                targetId="bootstrap"
                task={state?.task}
                optimisticBusy={bootstrapping}
                defaultResumable={true}
                onResume={() => {
                  setBootstrapping(true);
                  void runAction(() => bootstrapCoreEngine("rime-ice")).finally(() => setBootstrapping(false));
                }}
                idleNode={
                  <ActionButton
                    variant="primary"
                    disabled={taskRunning}
                    onClick={() => {
                      setBootstrapping(true);
                      void runAction(() => bootstrapCoreEngine("rime-ice")).finally(() => setBootstrapping(false));
                    }}
                  >
                    <FaDownload aria-hidden="true" /> {t("spGoInitBtn")}
                  </ActionButton>
                }
              />
            </div>
          </div>
        </Card>
      )}

      {/* 1. Self-Evident Top Hero Stage (Zero Header Bar, Zero Technical Badges) */}
      <section
        className="kb-sp-hero-section"
        data-kb-card-locked={stageCardLocked ? "1" : undefined}
      >
        <LockedSection locked={stageCardLocked}>
          <ShuangpinInteractiveStage
            spec={activeSpec}
            interactiveReady={coreReady && !taskRunning}
          />
        </LockedSection>
      </section>

      {/* 2. Master Switch + 4-Column Single-Row Scheme Selector */}
      <Card
        locked={stageCardLocked}
        lockedReason={t("lockNeedCoreInit")}
      >
        <FocusGrid className="kb-sp-toggle-grid">
          <ToggleRow
            icon={<ShuangpinKeymapIcon active={shuangpinEffectiveOn} />}
            title={t("spMasterToggleTitle")}
            badge={
              shuangpinPrefOn && !coreActive ? (
                <StatusPill ok={false}>{t("qamTagNeedLexicon")}</StatusPill>
              ) : undefined
            }
            checked={shuangpinPrefOn}
            disabled={!state || !coreReady || taskRunning}
            onChange={(next) =>
              void runAction(() => setShuangpinConfig({ enabled: next }))
            }
          />
          <ToggleRow
            icon={<ShuangpinKeycapHintsIcon active={keycapHintsEffectiveOn} />}
            title={t("spKeycapHintsTitle")}
            checked={shuangpinPrefOn && keycapHintsPrefOn}
            disabled={!state || !coreReady || taskRunning || !shuangpinPrefOn}
            onChange={(next) =>
              void runAction(() => setShuangpinConfig({ keycapHints: next }))
            }
          />
        </FocusGrid>

        <FocusGrid className="kb-sp-scheme-grid kb-u-mt-8">
          {SHUANGPIN_SCHEMES.map((spec) => (
            <SchemeOptionTile
              key={spec.id}
              spec={spec}
              selected={spec.id === schemeId}
              disabled={!state || !coreReady || taskRunning}
              onSelect={(nextScheme) =>
                void runAction(() => setShuangpinConfig({ scheme: nextScheme }))
              }
            />
          ))}
        </FocusGrid>
      </Card>

    </div>
  );
}
