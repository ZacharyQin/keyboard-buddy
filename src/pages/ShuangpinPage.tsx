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
  ShuangpinKeymapIcon,
  SwipeTrailIcon,
} from "../FeatureIcons";
import { t } from "../i18n";
import {
  canConfigureShuangpin,
  isCoreLexiconActive,
  isShuangpinEffectivelyActive,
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
import type { PluginState, ShuangpinSchemeId } from "../types";
import { updateView } from "../viewState";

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
    <>
      <div className="kb-sp-scheme-top">
        <span className="kb-sp-scheme-name">{t(spec.nameKey)}</span>
        <span className={`kb-sp-scheme-radio${selected ? " is-on" : ""}`} aria-hidden="true">
          <i />
        </span>
      </div>
      <div className="kb-sp-scheme-desc">{t(spec.descKey)}</div>
    </>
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
  onPressKey,
  onBackspace,
  onSpace,
}: {
  cell: ShuangpinKeyCell;
  extraClass?: string;
  guideStep?: "init" | "final" | null;
  pressedKey: string;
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

  if (sectionLocked) {
    return (
      <div className={cls} data-sp-key={lowerKey} aria-disabled="true">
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
  const [solvedCount, setSolvedCount] = useState<number>(0);
  const [solvedIds, setSolvedIds] = useState<Record<string, boolean>>({});
  const [rawCode, setRawCode] = useState<string>("");
  const [committedText, setCommittedText] = useState<string>("");
  const [preedit, setPreedit] = useState<string>("");
  const [candidates, setCandidates] = useState<string[]>([]);
  const [fromSwipe, setFromSwipe] = useState<boolean>(false);
  const [pressedKey, setPressedKey] = useState<string>("");
  const [trailPoints, setTrailPoints] = useState<string>("");

  const reqSeqRef = useRef<number>(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rowsHostRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<SwipeGestureRef | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);

  const activeDrill = SHUANGPIN_DRILLS[drillIdx % SHUANGPIN_DRILLS.length];

  const drillCodes = useMemo(
    () => activeDrill.syllables.map((sy) => encodeSyllableToShuangpin(sy, spec.id)),
    [activeDrill, spec.id],
  );

  // Reset transient composition when switching Shuangpin scheme
  useEffect(() => {
    reqSeqRef.current += 1;
    setRawCode("");
    setPreedit("");
    setCandidates([]);
    setFromSwipe(false);
    if (stageMode === "drill") {
      setCommittedText("");
    }
  }, [spec.id]);

  // Query live librime previewCandidates whenever rawCode changes (tap input)
  useEffect(() => {
    if (fromSwipe) return;
    const clean = rawCode.trim();
    if (!clean || !interactiveReady || sectionLocked) {
      if (!clean) {
        setPreedit("");
        setCandidates([]);
      }
      return;
    }
    const seq = ++reqSeqRef.current;
    void previewCandidates(clean, false, spec.rimeSchemaId)
      .then((res) => {
        if (reqSeqRef.current !== seq) return;
        setPreedit(res.preedit || clean);
        setCandidates(Array.isArray(res.candidates) ? res.candidates.slice(0, 6) : []);
      })
      .catch(() => {
        if (reqSeqRef.current !== seq) return;
        setPreedit(clean);
        setCandidates([]);
      });
  }, [rawCode, fromSwipe, interactiveReady, sectionLocked, spec.rimeSchemaId]);

  const matchedLen = useMemo(() => {
    if (stageMode !== "drill") return 0;
    if (committedText.includes(activeDrill.phrase)) return activeDrill.chars.length;
    return computePrefixMatchLen(committedText, activeDrill.chars);
  }, [stageMode, committedText, activeDrill]);

  const drillComplete = stageMode === "drill" && matchedLen >= activeDrill.chars.length;

  useEffect(() => {
    if (!drillComplete) return;
    const key = `${spec.id}:${activeDrill.id}`;
    if (!solvedIds[key]) {
      setSolvedIds((prev) => ({ ...prev, [key]: true }));
      setSolvedCount((c) => c + 1);
    }
  }, [drillComplete, spec.id, activeDrill.id, solvedIds]);

  // Compute Next-Key Spotlight on the 26-key (+ `;`) keyboard in Guided Drill mode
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
      if (targetEnc.compactAlt && targetEnc.compactAlt[1]) {
        keys[targetEnc.compactAlt[1].toUpperCase()] = "final";
      }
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
      setFromSwipe(false);
      return;
    }
    const cleanLetters = rawCode.replace(/'/g, "");
    const cjkN = countCjkChars(word);
    const consumeChars = cjkN > 0 ? cjkN * 2 : cleanLetters.length;
    if (consumeChars > 0 && consumeChars < cleanLetters.length) {
      setRawCode(cleanLetters.slice(consumeChars));
    } else {
      reqSeqRef.current += 1;
      setRawCode("");
      setPreedit("");
      setCandidates([]);
    }
  };

  const handleSpace = () => {
    if (sectionLocked) return;
    if (drillComplete) {
      advanceDrill();
      return;
    }
    if (candidates.length > 0) {
      commitCandidate(candidates[0]);
    } else if (rawCode) {
      setCommittedText((prev) => prev + rawCode);
      setRawCode("");
      setPreedit("");
      setCandidates([]);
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
        setFromSwipe(false);
      } else {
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
    setFromSwipe(false);
  };

  // Pointer Tap + Swipe Gesture capture directly on the 26-key Mnemonic Stage
  const handleRowsPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (sectionLocked || !interactiveReady) return;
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
    void previewSwipeDecode("pinyin", { points: g.points }, keyPayload)
      .then((res) => {
        if (reqSeqRef.current !== seq) return;
        if (res.ok && Array.isArray(res.candidates) && res.candidates.length > 0) {
          if (drillComplete) setCommittedText("");
          setFromSwipe(true);
          setRawCode(res.pinyin || "");
          setPreedit(res.pinyin || "");
          setCandidates(res.candidates.slice(0, 6));
        }
      })
      .catch(() => undefined);
  };

  const semiCell: ShuangpinKeyCell = { key: ";", finals: ["ing"] };

  return (
    <div
      className="kb-sp-keymap-stage"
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
        } else if (k >= "1" && k <= "6") {
          const idx = Number(k) - 1;
          if (candidates[idx]) {
            e.preventDefault();
            e.stopPropagation();
            commitCandidate(candidates[idx]);
          }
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
      {/* 1. Stage Mode Switcher & Legend Bar */}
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
          <div className="kb-sp-legend-group">
            <span className="kb-sp-legend-item is-init">
              <i />
              {t("spKeymapLegendInit")} V=zh · I=ch · U=sh
            </span>
            {spec.usesOZeroInitial && (
              <span className="kb-sp-legend-item is-zero">
                <i />
                {t("spKeymapLegendZero")} O
              </span>
            )}
          </div>
        </div>

        <div className="kb-sp-head-right">
          {stageMode === "drill" ? (
            <>
              <span className="kb-mono-tag">
                {drillIdx + 1}/{SHUANGPIN_DRILLS.length} · {t("spStageSolvedFmt", { count: solvedCount })}
              </span>
              <ActionButton onClick={advanceDrill} ariaLabel={t("spStageNextDrillBtn")}>
                <FaRedoAlt aria-hidden="true" /> {t("spStageNextDrillBtn")}
              </ActionButton>
            </>
          ) : (
            <div className="kb-sp-example-group">
              {spec.examples.map((ex) => (
                <span className="kb-sp-example-chip" key={ex.word}>
                  <b>{ex.word}</b>
                  <code>{ex.keys}</code>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 2. Guided Drill Target Phrase Strip */}
      {stageMode === "drill" && (
        <div className={`kb-sp-drill-strip${drillComplete ? " is-complete" : ""}`}>
          <div className="kb-sp-drill-chars">
            {activeDrill.chars.map((ch, idx) => {
              const isDone = idx < matchedLen;
              const isCurrent = !drillComplete && idx === matchedLen;
              const enc = drillCodes[idx];
              return (
                <div
                  key={`${activeDrill.id}-${idx}`}
                  className={`kb-sp-drill-char${isDone ? " is-done" : ""}${isCurrent ? " is-current" : ""}`}
                >
                  <span className="kb-sp-drill-hanzi">
                    {ch}
                    {isDone && <FaCheck className="kb-sp-drill-check" aria-hidden="true" />}
                  </span>
                  <span className="kb-sp-drill-py">{activeDrill.syllables[idx]}</span>
                  <code className="kb-sp-drill-code">{enc.display}</code>
                </div>
              );
            })}
          </div>
          {drillComplete && (
            <div className="kb-sp-drill-banner">{t("spStageDrillDone")}</div>
          )}
        </div>
      )}

      {/* 3. Live Output & Real Rime Candidate Ribbon */}
      <div className="kb-sp-live-console">
        <div className="kb-sp-live-buffer">
          {committedText || rawCode ? (
            <>
              {committedText && <span className="kb-sp-committed">{committedText}</span>}
              {rawCode && (
                <span className="kb-sp-composing">
                  {fromSwipe && <em className="kb-sp-swipe-pill">{t("spStageSwipeTag")}</em>}
                  <code>{rawCode}</code>
                  {preedit && preedit !== rawCode && (
                    <span className="kb-sp-preedit-sub">({preedit})</span>
                  )}
                </span>
              )}
              <i className="kb-sp-caret" aria-hidden="true" />
            </>
          ) : (
            <span className="kb-sp-placeholder">
              {stageMode === "drill" ? t("spStageDrillPlaceholder") : t("spStageFreePlaceholder")}
            </span>
          )}
        </div>

        {candidates.length > 0 && (
          <Focusable
            className="kb-sp-cand-ribbon"
            flow-children="row"
            navEntryPreferPosition={NavEntryPositionPreferences.MAINTAIN_X}
          >
            {candidates.map((cand, idx) => {
              const isSpot = idx === 0 && guideSpotlight.readyToCommit;
              return (
                <Focusable
                  key={`${cand}-${idx}`}
                  noFocusRing
                  className={`kb-sp-cand-chip${idx === 0 ? " is-top" : ""}${isSpot ? " is-guide-next" : ""}`}
                  onActivate={() => commitCandidate(cand)}
                  onOKButton={() => commitCandidate(cand)}
                  onOKActionDescription={cand}
                  onClick={() => commitCandidate(cand)}
                  role="button"
                  aria-label={`${idx + 1}. ${cand}`}
                >
                  <span className="kb-sp-cand-idx">{idx + 1}</span>
                  <span className="kb-sp-cand-txt">{cand}</span>
                </Focusable>
              );
            })}
          </Focusable>
        )}
      </div>

      {/* 4. Interactive 26-Key (+ `;` on MS/Sogou) Mnemonic Keyboard with Live Swipe Overlay */}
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
                  onPressKey={handlePressKey}
                  onBackspace={handleBackspace}
                  onSpace={handleSpace}
                />
              )}
            </>
          );

          if (sectionLocked) {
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
      </div>

      {/* 5. Stage Action Bar & Mnemonic Notes */}
      <div className="kb-sp-stage-bar">
        <div className="kb-sp-keymap-foot">
          <span>
            {spec.usesOZeroInitial ? t("spKeymapZeroONote") : t("spKeymapZeroVowelNote")}
          </span>
          {spec.usesSemicolonIng && <span>{t("spKeymapCompactIngNote")}</span>}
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
          >
            ␣ {drillComplete ? t("spStageNextOnSpace") : t("spStageSpaceCommit")}
          </ActionButton>
          <ActionButton
            disabled={!rawCode && !committedText}
            onClick={handleBackspace}
          >
            <FaBackspace aria-hidden="true" /> {t("spStageBackspace")}
          </ActionButton>
          <ActionButton
            variant="ghost"
            disabled={!rawCode && !committedText}
            onClick={handleClear}
          >
            {t("spStageClear")}
          </ActionButton>
        </Focusable>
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
  const schemeId = resolveShuangpinScheme(state);
  const activeSpec = getShuangpinSchemeSpec(schemeId);
  const swipeFollow = Boolean(state?.shuangpin?.swipeFollow);
  const taskRunning = state?.task?.status === "running";

  const activeRepo = state?.repositories?.find((r) => r.id === state.activeRepoId);
  const baseRepoShort = activeRepo?.name
    ? activeRepo.name.replace(/\s*[（(].*?[)）]/g, "")
    : "";

  const stageCardLocked = !coreReady;
  const swipeCardLocked = !coreReady || !shuangpinPrefOn;
  const swipeLockReason = !coreReady ? t("lockNeedCoreInit") : t("lockNeedShuangpinOn");

  return (
    <div className="kb-page-stack">
      {/* Uninitialized Bootstrap Banner (shown ONLY before Rime Core Engine is initialized) */}
      {!coreReady && (
        <Card title={t("spNeedCoreTitle")}>
          <div className="kb-sp-bootstrap-box">
            <div className="kb-sp-bootstrap-info">
              <span className="kb-tile-icon is-off">
                <RimeCoreBootstrapIcon active={false} />
              </span>
              <div className="kb-u-minw0">
                <div className="kb-muted">{t("spNeedCoreDesc")}</div>
              </div>
            </div>
            <div className="kb-u-row kb-u-gap-8">
              <ActionButton
                onClick={() => updateView({ page: "repos", focus: "content" })}
              >
                {t("spGoEnginePageBtn")}
              </ActionButton>
              <ActionButton
                variant="primary"
                disabled={taskRunning}
                onClick={() => void runAction(() => bootstrapCoreEngine("rime-ice"))}
              >
                <FaDownload aria-hidden="true" />{" "}
                {taskRunning ? t("assetDownloading") : t("spGoInitBtn")}
              </ActionButton>
            </div>
          </div>
        </Card>
      )}

      {/* 1. Top Hero Section — Compact 26-Key Interactive Shuangpin Typing & Drill Stage */}
      <section
        className="kb-sp-hero-section"
        data-kb-card-locked={stageCardLocked ? "1" : undefined}
      >
        <div className="kb-sp-hero-top">
          <div className="kb-u-row kb-u-gap-8">
            <span className="kb-sp-hero-title">{t("spHeroStageTitle")}</span>
            <span className="kb-mono-tag">{t(activeSpec.nameKey)}</span>
            <span className="kb-mono-tag">{activeSpec.rimeSchemaId}</span>
          </div>
          <div className="kb-u-row kb-u-gap-6">
            {coreReady && baseRepoShort && (
              <StatusPill ok={coreActive}>
                {t("spBaseLexiconPrefix")} · {baseRepoShort}
              </StatusPill>
            )}
            <StatusPill ok={shuangpinEffectiveOn}>
              {shuangpinPrefOn
                ? `${t(activeSpec.shortNameKey)} · ${t("spStatusActiveFmt")}`
                : t("spStatusFullPinyin")}
            </StatusPill>
          </div>
        </div>

        <LockedSection locked={stageCardLocked} reason={t("lockNeedCoreInit")}>
          <ShuangpinInteractiveStage
            spec={activeSpec}
            interactiveReady={coreReady && !taskRunning}
          />
        </LockedSection>
      </section>

      {/* 2. Lower Controls Card 1 — Master Toggle & 4 Mainstream Shuangpin Schemes */}
      <Card
        title={t("spSchemeCardTitle")}
        locked={stageCardLocked}
        lockedReason={t("lockNeedCoreInit")}
      >
        <ToggleRow
          icon={<ShuangpinKeymapIcon active={shuangpinPrefOn} />}
          title={t("spMasterToggleTitle")}
          badge={
            shuangpinPrefOn ? (
              <span className="kb-mono-tag">{t(activeSpec.shortNameKey)}</span>
            ) : undefined
          }
          description={t("spMasterToggleDesc")}
          checked={shuangpinPrefOn}
          disabled={!state || !coreReady || taskRunning}
          onChange={(next) =>
            void runAction(() => setShuangpinConfig({ enabled: next }))
          }
        />
        {shuangpinPrefOn && !coreActive && (
          <div className="kb-sp-paused-hint">{t("spPausedEngineHint")}</div>
        )}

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

      {/* 3. Lower Controls Card 2 — Swipe Input Synergy */}
      <Card
        title={t("spSwipeCardTitle")}
        locked={swipeCardLocked}
        lockedReason={swipeLockReason}
        right={
          !swipeCardLocked ? (
            <StatusPill ok={true}>
              {swipeFollow ? t("spSwipeModeAllSp") : t("spSwipeModeTapSpSwipePy")}
            </StatusPill>
          ) : undefined
        }
      >
        <ToggleRow
          icon={<SwipeTrailIcon active={swipeFollow} />}
          title={t("spSwipeFollowTitle")}
          description={t("spSwipeFollowDesc")}
          checked={swipeFollow}
          disabled={!state || taskRunning}
          onChange={(next) =>
            void runAction(() => setShuangpinConfig({ swipeFollow: next }))
          }
        />
      </Card>
    </div>
  );
}
