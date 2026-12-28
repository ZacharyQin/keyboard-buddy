import { applyClampedDomCursorStep } from "../osk-core/index.ts";
import type { CompactSymbolPageId, SimKeyDef } from "./sim-layouts.ts";

export interface SimulatorSymbolModelState {
  readonly simSymPage: CompactSymbolPageId | null;
  readonly typedText: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly tapPinyin: string;
  readonly stagedWord: string;
  readonly simPreedit: string;
  readonly simCands: readonly string[];
  readonly imeExpanded: boolean;
  readonly shifted: boolean;
  readonly swipeEpoch: number;
}

export interface SimulatorSymbolStepResult {
  readonly handled: boolean;
  readonly next: SimulatorSymbolModelState;
  readonly canceledTapPinyin: boolean;
  readonly canceledSwipePreview: boolean;
  readonly abortedSpaceScrub: boolean;
  readonly cursorStepDelta: number;
}

const MAX_SIM_TEXT_CODEPOINTS = 36;

function clampSelection(val: string, start: number, end: number): [number, number] {
  const len = val.length;
  const s = Math.max(0, Math.min(len, Number.isFinite(start) ? Math.trunc(start) : len));
  const e = Math.max(s, Math.min(len, Number.isFinite(end) ? Math.trunc(end) : s));
  return [s, e];
}

function stepPrevCodepointOffset(str: string, utf16Offset: number): number {
  const idx = Math.max(0, Math.min(str.length, utf16Offset));
  if (idx <= 0) return 0;
  const prev = str.charCodeAt(idx - 1);
  if (prev >= 0xdc00 && prev <= 0xdfff && idx >= 2) {
    const lead = str.charCodeAt(idx - 2);
    if (lead >= 0xd800 && lead <= 0xdbff) {
      return idx - 2;
    }
  }
  return idx - 1;
}

function trimToMaxSimCodepoints(
  text: string,
  caretUtf16: number,
  maxCodepoints = MAX_SIM_TEXT_CODEPOINTS,
): { text: string; caret: number } {
  const cps = Array.from(text);
  if (cps.length <= maxCodepoints) {
    return { text, caret: Math.max(0, Math.min(text.length, caretUtf16)) };
  }
  const dropped = cps.slice(0, cps.length - maxCodepoints).join("");
  const kept = cps.slice(cps.length - maxCodepoints).join("");
  const nextCaret = Math.max(0, Math.min(kept.length, caretUtf16 - dropped.length));
  return { text: kept, caret: nextCaret };
}

export function applySimCaretEdit(
  typedText: string,
  selectionStart: number,
  selectionEnd: number,
  backspaces: number,
  insertText: string,
): { typedText: string; caret: number } {
  const [selStart, selEnd] = clampSelection(typedText, selectionStart, selectionEnd);
  let cutStart = selStart;
  if (backspaces > 0) {
    if (selStart !== selEnd) {
      const rem = Math.max(0, backspaces - 1);
      for (let i = 0; i < rem; i++) {
        cutStart = stepPrevCodepointOffset(typedText, cutStart);
      }
    } else {
      for (let i = 0; i < backspaces; i++) {
        cutStart = stepPrevCodepointOffset(typedText, cutStart);
      }
    }
  }
  const rawNext = typedText.slice(0, cutStart) + insertText + typedText.slice(selEnd);
  const rawCaret = cutStart + insertText.length;
  const trimmed = trimToMaxSimCodepoints(rawNext, rawCaret);
  return {
    typedText: trimmed.text,
    caret: trimmed.caret,
  };
}

export function shouldAllowSimSpaceCursorScrub(
  simSymPage: CompactSymbolPageId | null,
  keyId: string,
  spaceCursorEnabled: boolean,
): boolean {
  return simSymPage === null && keyId === " " && spaceCursorEnabled;
}

export function stepSimulatorCompactSymbolKey(
  state: SimulatorSymbolModelState,
  keyId: string,
  rows: readonly (readonly SimKeyDef[])[],
  opts?: { clipboardText?: string; inputEl?: HTMLInputElement | null },
): SimulatorSymbolStepResult {
  const hasPreedit = Boolean(
    state.stagedWord || state.tapPinyin || state.simPreedit || state.simCands.length > 0,
  );

  const readLiveSelection = (): [number, number] => {
    const el = opts?.inputEl;
    if (el && typeof el.selectionStart === "number") {
      const s = el.selectionStart;
      const e = typeof el.selectionEnd === "number" ? el.selectionEnd : s;
      return clampSelection(state.typedText, s, e);
    }
    return clampSelection(state.typedText, state.selectionStart, state.selectionEnd);
  };

  if (keyId === "CompactSym123") {
    const [s, e] = readLiveSelection();
    return {
      handled: true,
      next: {
        ...state,
        simSymPage: "123",
        selectionStart: s,
        selectionEnd: e,
        imeExpanded: false,
        shifted: false,
        swipeEpoch: state.swipeEpoch + 1,
      },
      canceledTapPinyin: false,
      canceledSwipePreview: true,
      abortedSpaceScrub: true,
      cursorStepDelta: 0,
    };
  }

  if (keyId === "CompactSymMore") {
    const [s, e] = readLiveSelection();
    return {
      handled: true,
      next: {
        ...state,
        simSymPage: "sym2",
        selectionStart: s,
        selectionEnd: e,
        imeExpanded: false,
      },
      canceledTapPinyin: false,
      canceledSwipePreview: false,
      abortedSpaceScrub: true,
      cursorStepDelta: 0,
    };
  }

  if (keyId === "CompactSymABC") {
    const [s, e] = readLiveSelection();
    return {
      handled: true,
      next: {
        ...state,
        simSymPage: null,
        selectionStart: s,
        selectionEnd: e,
        imeExpanded: false,
      },
      canceledTapPinyin: false,
      canceledSwipePreview: false,
      abortedSpaceScrub: true,
      cursorStepDelta: 0,
    };
  }

  if (state.simSymPage === null) {
    return {
      handled: false,
      next: state,
      canceledTapPinyin: false,
      canceledSwipePreview: false,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  // Real OSK 1:1 parity on Close (dismiss): clear active uncommitted preedit without committing it, and close symbol panel!
  if (keyId === "Close") {
    const [s, e] = readLiveSelection();
    return {
      handled: true,
      next: {
        ...state,
        simSymPage: null,
        selectionStart: s,
        selectionEnd: e,
        tapPinyin: "",
        stagedWord: "",
        simPreedit: "",
        simCands: [],
        imeExpanded: false,
        swipeEpoch: state.swipeEpoch + 1,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: true,
      abortedSpaceScrub: true,
      cursorStepDelta: 0,
    };
  }

  if (keyId === "Tab" || keyId === "Sym") {
    return {
      handled: true,
      next: state,
      canceledTapPinyin: false,
      canceledSwipePreview: false,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  // All actual input actions on the symbol panel (Paste, Enter, Space, Backspace, Left, Right, Literal)
  // deterministically clear uncommitted preedit FIRST before executing, matching Real OSK guardImePreeditBeforeSymbol!
  const clearedState: SimulatorSymbolModelState = {
    ...state,
    tapPinyin: "",
    stagedWord: "",
    simPreedit: "",
    simCands: [],
    imeExpanded: false,
    swipeEpoch: hasPreedit ? state.swipeEpoch + 1 : state.swipeEpoch,
  };

  const [selStart, selEnd] = readLiveSelection();

  if (keyId === "Paste") {
    const clip = typeof opts?.clipboardText === "string" ? opts.clipboardText : "";
    if (clip.length > 0) {
      const edited = applySimCaretEdit(clearedState.typedText, selStart, selEnd, 0, clip);
      return {
        handled: true,
        next: {
          ...clearedState,
          typedText: edited.typedText,
          selectionStart: edited.caret,
          selectionEnd: edited.caret,
        },
        canceledTapPinyin: hasPreedit,
        canceledSwipePreview: hasPreedit,
        abortedSpaceScrub: false,
        cursorStepDelta: 0,
      };
    }
    return {
      handled: true,
      next: {
        ...clearedState,
        selectionStart: selStart,
        selectionEnd: selEnd,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: hasPreedit,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  if (keyId === "Enter") {
    return {
      handled: true,
      next: {
        ...clearedState,
        selectionStart: selStart,
        selectionEnd: selEnd,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: hasPreedit,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  if (keyId === "Left" || keyId === "Right") {
    const delta = keyId === "Left" ? -1 : 1;
    let nextCaret = selStart;
    if (opts?.inputEl) {
      applyClampedDomCursorStep(opts.inputEl, delta, false);
      if (typeof opts.inputEl.selectionStart === "number") {
        nextCaret = opts.inputEl.selectionStart;
      }
    } else {
      nextCaret =
        delta < 0
          ? selStart !== selEnd
            ? selStart
            : stepPrevCodepointOffset(clearedState.typedText, selStart)
          : selStart !== selEnd
            ? selEnd
            : Math.min(clearedState.typedText.length, selEnd + 1);
    }
    return {
      handled: true,
      next: {
        ...clearedState,
        selectionStart: nextCaret,
        selectionEnd: nextCaret,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: hasPreedit,
      abortedSpaceScrub: false,
      cursorStepDelta: delta,
    };
  }

  if (keyId === "Backspace") {
    const edited = applySimCaretEdit(clearedState.typedText, selStart, selEnd, 1, "");
    return {
      handled: true,
      next: {
        ...clearedState,
        typedText: edited.typedText,
        selectionStart: edited.caret,
        selectionEnd: edited.caret,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: hasPreedit,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  if (keyId === " ") {
    const edited = applySimCaretEdit(clearedState.typedText, selStart, selEnd, 0, " ");
    return {
      handled: true,
      next: {
        ...clearedState,
        typedText: edited.typedText,
        selectionStart: edited.caret,
        selectionEnd: edited.caret,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: hasPreedit,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  const keyDef = rows.flat().find((item) => item.id === keyId);
  const outGlyph = keyDef?.symValue ?? keyDef?.label ?? keyId;
  if (outGlyph.length >= 1) {
    const edited = applySimCaretEdit(clearedState.typedText, selStart, selEnd, 0, outGlyph);
    return {
      handled: true,
      next: {
        ...clearedState,
        typedText: edited.typedText,
        selectionStart: edited.caret,
        selectionEnd: edited.caret,
      },
      canceledTapPinyin: hasPreedit,
      canceledSwipePreview: hasPreedit,
      abortedSpaceScrub: false,
      cursorStepDelta: 0,
    };
  }

  return {
    handled: true,
    next: clearedState,
    canceledTapPinyin: hasPreedit,
    canceledSwipePreview: hasPreedit,
    abortedSpaceScrub: false,
    cursorStepDelta: 0,
  };
}
