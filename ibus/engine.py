#!/usr/bin/env python3
"""Dual-engine Python IBus bridge (Rime Pinyin + English Pre-Select Row_IME) for SteamOS OSK."""
from __future__ import annotations

from dataclasses import dataclass, field
import os
from pathlib import Path
import re
import sys
import threading
from typing import Any, Callable, Sequence

HERE = Path(__file__).resolve().parent
if (HERE / "py_modules").is_dir() and str(HERE / "py_modules") not in sys.path:
    sys.path.insert(0, str(HERE / "py_modules"))
elif (HERE.parent / "py_modules").is_dir() and str(HERE.parent / "py_modules") not in sys.path:
    sys.path.insert(0, str(HERE.parent / "py_modules"))

from keyboard_buddy.bundles import load_english_swipe_lexicon
from keyboard_buddy.ibus_ipc import IbusControlServer
from keyboard_buddy.paths import KBPaths, load_state
from keyboard_buddy.rime_api import CandidateItem, RimeLibrary
from keyboard_buddy.swipe_decoder import DecodedCandidate, KinematicStrokeEncoder, OptionalNativeSoCtcEncoder, SwipeDecoder, build_mandarin_syllable_trie
from keyboard_buddy.swipe_lexicon import (
    get_pinyin_phrase_skeletons,
    get_rime_embedded_english_entries,
)
from keyboard_buddy.swipe_trace_recorder import record_swipe_trace, update_trace_outcome

STEAM_OSK_PAGE_SIZE = 5


def _is_ascii_word(text: str) -> bool:
    return bool(text) and text.isascii() and any(ch.isalpha() for ch in text)


def is_ibus_content_sensitive(
    purpose: int,
    hints: int,
    purpose_enum: Any = None,
    hints_enum: Any = None,
) -> bool:
    """Return True when IBus InputPurpose/InputHints marks password, PIN, private, or hidden input."""
    pw_val = int(getattr(purpose_enum, "PASSWORD", 8))
    pin_val = int(getattr(purpose_enum, "PIN", 9))
    sensitive_purposes = {pw_val, pin_val}
    hidden_mask = int(getattr(hints_enum, "HIDDEN_TEXT", 1 << 7)) | int(getattr(hints_enum, "PRIVATE", 1 << 9))
    return (int(purpose) in sensitive_purposes) or bool(int(hints) & hidden_mask)


def resolve_accepted_skeleton(
    word: str,
    skeleton_map: dict[str, str] | None = None,
    fallback_pinyin: str = "",
) -> str:
    clean = str(word or "").strip()
    if not clean:
        return ""
    if skeleton_map and clean in skeleton_map:
        return skeleton_map[clean]
    if _is_ascii_word(clean):
        return clean.lower()
    return str(fallback_pinyin or "").strip("'")


def compute_steam_lookup_window(
    candidates: Sequence[CandidateItem],
    page_no: int,
    is_last_page: bool,
    highlighted_index: int,
    page_size: int = STEAM_OSK_PAGE_SIZE,
) -> tuple[list[str], int]:
    """Build candidate array & cursor_pos matching Steam OSK module 34665 paging math."""
    if not candidates:
        return [], 0
    safe_page = max(0, int(page_no))
    offset = safe_page * page_size
    page_texts = [c.text for c in candidates[:page_size]]
    entries = ([""] * offset) + page_texts
    if not is_last_page and len(page_texts) < page_size:
        entries.extend([""] * (page_size - len(page_texts)))
    hi = max(0, min(int(highlighted_index), len(page_texts) - 1))
    return entries, offset + hi


@dataclass(frozen=True)
class PinyinRerankResult:
    """Fused result across Mandarin syllable paths and optional bilingual English candidates."""

    best_pinyin: str
    override_page0: list[str]
    candidates: list[str]
    word_skeletons: dict[str, str] = field(default_factory=dict)


def rerank_pinyin_paths_with_rime(
    rime: RimeLibrary,
    probe_sid: int,
    paths: Sequence[DecodedCandidate],
    known_phrase_fn: Callable[[str], bool] | None = None,
) -> PinyinRerankResult | None:
    """Probe up to Top-6 syllable paths in librime and fuse acoustic + lexical cohesion."""
    evaluated: list[tuple[float, DecodedCandidate, list[str]]] = []
    for cand in paths[:6]:
        code = cand.text.strip("'")
        if not code:
            continue
        rime.clear_composition(probe_sid)
        if not rime.set_input(probe_sid, code):
            continue
        snap = rime.get_context_snapshot(probe_sid)
        words = [item.text for item in snap.candidates if item.text]
        if not words:
            continue
        n_syl = max(1, len([part for part in code.split("'") if part]))
        top_cjk = sum(1 for ch in words[0] if "\u4e00" <= ch <= "\u9fff")
        best_page_cjk = max(
            (sum(1 for ch in w if "\u4e00" <= ch <= "\u9fff") for w in words[:STEAM_OSK_PAGE_SIZE]),
            default=0,
        )
        if n_syl >= 2:
            if not words[0].isascii() and top_cjk >= n_syl:
                if known_phrase_fn is not None and not known_phrase_fn(code):
                    # Open multi-word sentence stitched by Rime Poet::MakeSentence
                    bonus = 0.18 if n_syl >= 3 else 0.26
                else:
                    # True atomic multi-syllable dictionary entry at Rime Slot 1
                    bonus = 0.72 + 0.12 * min(3, n_syl - 2)
            elif best_page_cjk >= n_syl:
                bonus = 0.32
            else:
                shortfall = max(1, n_syl - max(top_cjk, 1))
                bonus = -0.52 * shortfall
        else:
            bonus = 0.30 if (not words[0].isascii() and top_cjk >= 1) else 0.0
        fused_cost = cand.cost - bonus
        evaluated.append((fused_cost, cand, words))

    rime.clear_composition(probe_sid)
    if not evaluated:
        return None

    evaluated.sort(key=lambda item: (item[0], item[1].cost))
    best_fused, best_cand, best_words = evaluated[0]

    # Interleave up to 3 high-confidence distinct Top-1 phrases from acoustically close runner-up paths
    override: list[str] = [best_words[0]]
    seen: set[str] = {best_words[0]}
    alt_added = 0
    for fused, _cand, words in evaluated[1:]:
        if alt_added >= 3 or (fused - best_fused) > 1.85:
            continue
        alt_top = words[0]
        if alt_top not in seen and alt_top not in best_words[:2]:
            override.append(alt_top)
            seen.add(alt_top)
            alt_added += 1

    for w in best_words[1:]:
        if len(override) >= STEAM_OSK_PAGE_SIZE:
            break
        if w not in seen:
            override.append(w)
            seen.add(w)

    merged_all = list(override)
    word_skeletons: dict[str, str] = {}
    for _fused, cand, words in evaluated:
        sk = cand.text.strip("'")
        for w in words:
            if w and w not in word_skeletons:
                word_skeletons[w] = w.lower() if _is_ascii_word(w) else sk
            if w not in seen:
                merged_all.append(w)
                seen.add(w)

    return PinyinRerankResult(
        best_pinyin=best_cand.text.strip("'"),
        override_page0=override[:STEAM_OSK_PAGE_SIZE],
        candidates=merged_all[:15],
        word_skeletons=word_skeletons,
    )


def merge_bilingual_pinyin_candidates(
    reranked: PinyinRerankResult | None,
    py_paths: Sequence[DecodedCandidate],
    en_cands: Sequence[DecodedCandidate],
) -> PinyinRerankResult | None:
    """Arbitrate Chinese + English swipe candidates on the Chinese keyboard without switching IME.

    Slot policy:
    - Pure English words (or strokes starting on i/u/v with no valid Chinese composition, or
      where English geometry clearly beats fragmented Chinese syllables) take Slot 1 (`index 0`).
    - Exact homographs / close bilingual ambiguities (`women` = 我们/women, `you` = 有/you,
      `steam` vs coherent Chinese match) keep Chinese at Slot 1 and place English at Slot 2 (`index 1`).
    - Pure Chinese strokes (`zhongguo`, `rengongzhineng`, `nihao`) reject mismatched English noise.
    """
    eligible_en = [c for c in en_cands if len(c.text) >= 3 and c.text.isalpha() and c.text.isascii()]
    if not eligible_en:
        return reranked

    top_en = eligible_en[0]
    en_len = max(3.0, float(len(top_en.text)))
    en_norm_spatial = top_en.spatial_cost / en_len

    # Case 0: No valid Mandarin Pinyin path / Rime candidate (e.g. words starting with v/i/u: "valve", "video", "input")
    if reranked is None or not reranked.override_page0:
        if en_norm_spatial > 1.45:
            return None
        en_words = [c.text for c in eligible_en[:15]]
        return PinyinRerankResult(
            best_pinyin="",
            override_page0=en_words[:STEAM_OSK_PAGE_SIZE],
            candidates=en_words,
            word_skeletons={w: w.lower() for w in en_words},
        )

    best_py = next((p for p in py_paths if p.text.strip("'") == reranked.best_pinyin), py_paths[0] if py_paths else None)
    if best_py is None:
        return reranked

    py_letters = best_py.text.replace("'", "")
    py_len = max(2.0, float(len(py_letters)))
    py_norm_spatial = best_py.spatial_cost / py_len

    # Relevance gate: reject unrelated English words on pure Chinese gestures
    if (
        en_norm_spatial > 1.32
        or top_en.spatial_cost > best_py.spatial_cost + 2.25
        or en_norm_spatial > py_norm_spatial + 0.38
    ):
        return reranked

    zh_top = reranked.override_page0[0]
    zh_is_ascii = _is_ascii_word(zh_top)
    n_syl = max(1, len([p for p in reranked.best_pinyin.split("'") if p]))
    exact_homograph = (top_en.text.lower() == py_letters.lower())
    zh_coherent = (not zh_is_ascii) and (len(zh_top) >= n_syl or n_syl == 1)

    def _dedup_repeats(s: str) -> str:
        out: list[str] = []
        for ch in s:
            if not out or out[-1] != ch:
                out.append(ch)
        return "".join(out)

    double_letter_near_homograph = (not exact_homograph) and (_dedup_repeats(top_en.text.lower()) == _dedup_repeats(py_letters.lower()))

    english_takes_slot1 = False
    if zh_is_ascii:
        english_takes_slot1 = True
    elif not exact_homograph:
        if (not zh_coherent) and top_en.spatial_cost <= best_py.spatial_cost + 0.90:
            english_takes_slot1 = True
        elif top_en.spatial_cost + 0.65 < best_py.spatial_cost and en_norm_spatial + 0.11 < py_norm_spatial:
            english_takes_slot1 = True
        elif double_letter_near_homograph and top_en.prior_cost + 0.35 < best_py.prior_cost and top_en.cost <= best_py.cost:
            english_takes_slot1 = True

    en_word = top_en.text
    en_runner = eligible_en[1].text if (len(eligible_en) > 1 and eligible_en[1].spatial_cost <= top_en.spatial_cost + 0.85) else ""

    existing_non_dup = [w for w in reranked.override_page0 if w.lower() != en_word.lower() and (not en_runner or w.lower() != en_runner.lower())]
    all_non_dup = [w for w in reranked.candidates if w.lower() != en_word.lower() and (not en_runner or w.lower() != en_runner.lower())]

    if english_takes_slot1:
        merged_page0: list[str] = [en_word]
        if existing_non_dup:
            merged_page0.append(existing_non_dup[0])
        if en_runner and len(merged_page0) < STEAM_OSK_PAGE_SIZE:
            merged_page0.append(en_runner)
        for w in existing_non_dup[1:]:
            if len(merged_page0) >= STEAM_OSK_PAGE_SIZE:
                break
            merged_page0.append(w)
    else:
        # Chinese keeps Slot 1; English guaranteed Slot 2
        if existing_non_dup:
            merged_page0 = [existing_non_dup[0], en_word, *existing_non_dup[1:]]
        else:
            merged_page0 = [en_word]
        merged_page0 = merged_page0[:STEAM_OSK_PAGE_SIZE]

    merged_all = list(merged_page0)
    for w in all_non_dup:
        if w not in merged_all:
            merged_all.append(w)
    for c in eligible_en[1:5]:
        if c.text not in merged_all and all(x.lower() != c.text.lower() for x in merged_all):
            merged_all.append(c.text)

    merged_skeletons = dict(reranked.word_skeletons)
    for c in eligible_en[:5]:
        merged_skeletons[c.text] = c.text.lower()
    return PinyinRerankResult(
        best_pinyin=reranked.best_pinyin,
        override_page0=merged_page0[:STEAM_OSK_PAGE_SIZE],
        candidates=merged_all[:15],
        word_skeletons=merged_skeletons,
    )


class EnglishSwipeSession:
    """Zero-Backspace native `Row_IME` pre-selection session for English swipe input.

    Avoids SteamOS's blind `OnDeleteSurroundingText` synthetic Backspace loop (`\\x02`) by staging
    candidates in `Row_IME` first and committing cleanly on candidate tap/press, Space, punctuation,
    or continuous next-word swipe.
    """

    def __init__(self, page_size: int = STEAM_OSK_PAGE_SIZE):
        self.page_size = page_size
        self.candidates: list[str] = []
        self.page_no: int = 0
        self.after_committed_word: bool = False

    @property
    def has_menu(self) -> bool:
        return bool(self.candidates)

    @property
    def pending_word(self) -> str:
        if not self.candidates:
            return ""
        idx = min(len(self.candidates) - 1, self.page_no * self.page_size)
        return self.candidates[idx]

    def reset(self) -> None:
        self.candidates = []
        self.page_no = 0
        self.after_committed_word = False

    def lookup_window(self) -> tuple[list[str], int]:
        if not self.candidates:
            return [], 0
        start = self.page_no * self.page_size
        page_slice = [CandidateItem(w) for w in self.candidates[start : start + self.page_size]]
        is_last = (start + self.page_size) >= len(self.candidates)
        return compute_steam_lookup_window(
            page_slice,
            page_no=self.page_no,
            is_last_page=is_last,
            highlighted_index=0,
            page_size=self.page_size,
        )

    def begin_swipe(self, words: Sequence[str]) -> tuple[str, list[str], int]:
        """Auto-commit any prior pending swipe word, then stage the new 5-slot `Row_IME` window."""
        deduped: list[str] = []
        for raw in words:
            w = str(raw).strip()
            if w and w not in deduped:
                deduped.append(w)
        if not deduped:
            return "", [], 0

        auto_commit = ""
        if self.candidates:
            prev = self.candidates[0]
            auto_commit = f" {prev}" if self.after_committed_word else prev
            self.after_committed_word = True

        self.candidates = deduped[:15]
        self.page_no = 0
        entries, cursor_pos = self.lookup_window()
        return auto_commit, entries, cursor_pos

    def select_slot_on_page(self, slot: int) -> str | None:
        """Commit the clicked/pressed candidate slot with smart spacing and zero Backspaces."""
        if not self.candidates or not (0 <= slot < self.page_size):
            return None
        idx = self.page_no * self.page_size + slot
        if idx >= len(self.candidates):
            return None
        chosen = self.candidates[idx]
        commit_str = f" {chosen}" if self.after_committed_word else chosen
        self.candidates = []
        self.page_no = 0
        self.after_committed_word = True
        return commit_str

    def commit_on_space(self) -> str | None:
        """Commit the highlighted pending candidate plus trailing space when Space is pressed."""
        if not self.candidates:
            self.after_committed_word = False
            return None
        chosen = self.pending_word or self.candidates[0]
        commit_str = f" {chosen} " if self.after_committed_word else f"{chosen} "
        self.candidates = []
        self.page_no = 0
        self.after_committed_word = False
        return commit_str

    def flush_before_passthrough_key(self) -> str:
        """Auto-commit pending top word right before letting punctuation/Enter/letter pass through."""
        if not self.candidates:
            self.after_committed_word = False
            return ""
        chosen = self.candidates[0]
        commit_str = f" {chosen}" if self.after_committed_word else chosen
        self.candidates = []
        self.page_no = 0
        self.after_committed_word = False
        return commit_str

    def change_page(self, backward: bool) -> bool:
        if not self.candidates:
            return False
        max_page = max(0, (len(self.candidates) - 1) // self.page_size)
        nxt = self.page_no - 1 if backward else self.page_no + 1
        if not (0 <= nxt <= max_page):
            return False
        self.page_no = nxt
        return True

    def cancel_pending(self) -> bool:
        """Dismiss pending `Row_IME` pre-selection on Backspace/Escape without deleting input text."""
        if self.candidates:
            self.candidates = []
            self.page_no = 0
            return True
        self.after_committed_word = False
        return False


def run_ibus_engine(data_dir: Path, ibus_mode: bool = True) -> None:
    import gi

    gi.require_version("IBus", "1.0")
    from gi.repository import GLib, IBus

    paths = KBPaths.resolve(data_dir)
    init_state = load_state(paths)
    active_schema = str(init_state.get("activeSchema") or "rime_ice")

    rime: RimeLibrary | None = None
    probe_sid: int = 0
    if paths.librime_so.is_file() and (paths.rime_user_dir / "build" / "default.yaml").is_file():
        rime = RimeLibrary(paths.librime_so)
        rime.initialize(paths.shared_data_dir, paths.rime_user_dir)
        probe_sid = rime.create_session(schema_id=active_schema)

    decoder = SwipeDecoder.for_paths(paths, preload_mandarin=False)
    bilingual_en_decoder = SwipeDecoder(encoder=decoder.encoder)
    opt_so_path = paths.bundles_dir / "swipe-ctc-encoder" / "libkb_swipe_ctc.so"
    try:
        enc_so_sig: tuple[bool, int] = (opt_so_path.is_file(), opt_so_path.stat().st_mtime_ns if opt_so_path.is_file() else 0)
    except OSError:
        enc_so_sig = (False, 0)
    en_lex_sig: tuple[int, int, bool] = (-1, -1, False)
    zh_lex_sig: tuple[int, int, str] = (-1, -1, "")
    bi_en_sig: tuple[int, int, bool] = (-1, -1, False)

    def _refresh_encoder_if_needed() -> None:
        nonlocal enc_so_sig, zh_lex_sig
        try:
            exists = opt_so_path.is_file() and not opt_so_path.is_symlink()
            mtime = opt_so_path.stat().st_mtime_ns if exists else 0
        except OSError:
            exists, mtime = False, 0
        cur_sig = (exists, mtime)
        if cur_sig == enc_so_sig:
            return
        enc_so_sig = cur_sig
        kin = KinematicStrokeEncoder()
        if exists:
            ctc = OptionalNativeSoCtcEncoder(opt_so_path, fallback=kin)
            new_enc = ctc if ctc.available else kin
        else:
            new_enc = kin
        decoder.encoder = new_enc
        decoder._use_native_ptrie = decoder.has_native_ptrie
        bilingual_en_decoder.encoder = new_enc
        zh_lex_sig = (-1, -1, "")

    def _sync_mandarin_decoder() -> None:
        _refresh_encoder_if_needed()
        nonlocal zh_lex_sig
        cfg = load_state(paths)
        try:
            cp_mtime = paths.custom_phrase_file.stat().st_mtime_ns if paths.custom_phrase_file.is_file() else 0
        except OSError:
            cp_mtime = 0
        sig = (int(cfg.get("reloadEpoch") or 0), cp_mtime, str(cfg.get("activeRepoId") or ""))
        if sig != zh_lex_sig:
            zh_lex_sig = sig
            if decoder.has_native_ptrie and decoder.set_mandarin_dict_sources(paths):
                return
            ver, phrases, bigrams = get_pinyin_phrase_skeletons(paths)
            decoder.set_mandarin_lexicon(ver, phrases, bigrams)

    def _sync_english_decoder() -> bool:
        nonlocal en_lex_sig
        _refresh_encoder_if_needed()
        cfg = load_state(paths)
        enabled_bundles = {str(x) for x in (cfg.get("enabledBundles") or []) if isinstance(x, str)}
        want_en = bool(cfg.get("swipeEnabled", False)) and ("swipe-en-lexicon" in enabled_bundles)
        en_file = paths.bundles_dir / "swipe-en-lexicon" / "en.json"
        try:
            en_mtime = en_file.stat().st_mtime_ns if en_file.is_file() else 0
        except OSError:
            en_mtime = 0
        sig = (int(cfg.get("reloadEpoch") or 0), en_mtime, want_en)
        if sig != en_lex_sig:
            en_lex_sig = sig
            if want_en and en_mtime > 0:
                ver, entries = load_english_swipe_lexicon(paths)
                decoder.set_english_lexicon(ver or "v1", entries)
            else:
                decoder.clear_english_lexicon()
        return decoder.has_english_lexicon

    def _sync_bilingual_english_decoder() -> SwipeDecoder:
        """Return an English decoder for Chinese-mode mixed swiping (10k bundle or Rime en_dicts)."""
        nonlocal bi_en_sig
        if _sync_english_decoder():
            return decoder
        cfg = load_state(paths)
        sig = (int(cfg.get("reloadEpoch") or 0), 0, False)
        if sig != bi_en_sig or not bilingual_en_decoder.has_english_lexicon:
            bi_en_sig = sig
            ver, entries = get_rime_embedded_english_entries(paths)
            bilingual_en_decoder.set_english_lexicon(ver, entries)
        return bilingual_en_decoder

    warmup_lock = threading.Lock()

    def _bg_warmup_worker() -> None:
        try:
            cfg = load_state(paths)
            try:
                cp_mtime = paths.custom_phrase_file.stat().st_mtime_ns if paths.custom_phrase_file.is_file() else 0
            except OSError:
                cp_mtime = 0
            sig = (int(cfg.get("reloadEpoch") or 0), cp_mtime, str(cfg.get("activeRepoId") or ""))
            if decoder.has_native_ptrie:
                def _apply_native_on_main() -> bool:
                    nonlocal zh_lex_sig
                    with warmup_lock:
                        if decoder.set_mandarin_dict_sources(paths):
                            zh_lex_sig = sig
                    _sync_english_decoder()
                    return False

                GLib.idle_add(_apply_native_on_main)
                return

            ver, phrases, bigrams = get_pinyin_phrase_skeletons(paths)
            built_trie = build_mandarin_syllable_trie(ver, phrases, bigrams)

            def _apply_on_main() -> bool:
                nonlocal zh_lex_sig
                with warmup_lock:
                    decoder._zh_trie = built_trie
                    decoder._zh_known_phrases = {
                        str(row[0]).strip().lower().strip("'")
                        for row in phrases
                        if len(row) >= 2 and str(row[0]).strip()
                    }
                    decoder._zh_cache_key = (str(ver), len(phrases))
                    zh_lex_sig = sig
                _sync_english_decoder()
                return False

            GLib.idle_add(_apply_on_main)
        except Exception:
            pass

    def _deferred_lexicon_warmup() -> bool:
        threading.Thread(target=_bg_warmup_worker, name="kb-lexicon-warmup", daemon=True).start()
        return False

    IBus.init()
    bus = IBus.Bus.new()
    loop = GLib.MainLoop()
    bus.connect("disconnected", lambda *_: loop.quit())

    pinyin_engines: list["KeyboardBuddyPinyinEngine"] = []
    english_engines: list["KeyboardBuddyEnglishEngine"] = []
    focused_engine: Any = None

    class KeyboardBuddyPinyinEngine(IBus.Engine):
        __gtype_name__ = "KeyboardBuddyRimeEngine"

        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self._enabled_flag = True
            self._simplified = True
            self._state_mtime_ns = -1
            self._reload_epoch = int(init_state.get("reloadEpoch") or 0)
            self._schema_id = active_schema
            self._session_id = 0
            self._last_input_was_swipe = False
            self._swipe_override_page0: list[str] | None = None
            self._standalone_candidates: list[str] = []
            self._standalone_page_no: int = 0
            self._last_swipe_committed_ascii: bool = False
            self._sensitive_context: bool = False
            self._pending_trace_id: str | None = None
            self._pending_trace_skeletons: dict[str, str] = {}
            self._pending_trace_pinyin: str = ""
            self._pending_accept_meta: tuple[int | None, str] = (None, "slot")
            self._last_committed_trace_id: str | None = None
            self._prop_list = IBus.PropList()
            self._simp_prop = self._make_simp_prop()
            self._prop_list.append(self._simp_prop)
            self._sync_state_if_changed()
            pinyin_engines.append(self)

        def _make_simp_prop(self) -> IBus.Property:
            lbl = IBus.Text.new_from_string("简" if self._simplified else "繁")
            tip = IBus.Text.new_from_string("简繁切换")
            return IBus.Property.new(
                key="mode.simp",
                type=IBus.PropType.NORMAL,
                label=lbl,
                icon="",
                tooltip=tip,
                sensitive=True,
                visible=True,
                state=IBus.PropState.UNCHECKED,
                prop_list=None,
            )

        def _ensure_session(self) -> int:
            nonlocal probe_sid
            if rime is None:
                return 0
            prev = self._session_id
            self._session_id = rime.ensure_session(self._session_id, schema_id=self._schema_id)
            if self._session_id != prev:
                rime.set_simplified(self._session_id, self._simplified)
            probe_sid = rime.ensure_session(probe_sid, schema_id=self._schema_id)
            rime.set_simplified(probe_sid, self._simplified)
            return self._session_id

        def _sync_state_if_changed(self) -> None:
            nonlocal rime, probe_sid
            try:
                st = os.stat(paths.state_file)
            except OSError:
                self._enabled_flag = False
                return
            if st.st_mtime_ns == self._state_mtime_ns:
                return
            self._state_mtime_ns = st.st_mtime_ns
            cfg = load_state(paths)
            self._enabled_flag = bool(cfg.get("enabled", False))
            new_schema = str(cfg.get("activeSchema") or "rime_ice")
            new_epoch = int(cfg.get("reloadEpoch") or 0)

            if rime is None and self._enabled_flag and paths.librime_so.is_file() and (paths.rime_user_dir / "build" / "default.yaml").is_file():
                rime = RimeLibrary(paths.librime_so)
                rime.initialize(paths.shared_data_dir, paths.rime_user_dir)
                probe_sid = rime.create_session(schema_id=new_schema)

            if not self._enabled_flag or rime is None:
                if rime is not None and self._session_id:
                    rime.clear_composition(self._session_id)
                self._clear_swipe_flags()
                self._hide_all()
                return

            if new_epoch != self._reload_epoch:
                self._reload_epoch = new_epoch
                self._schema_id = new_schema
                self._session_id = 0
                probe_sid = 0
                rime.initialize(paths.shared_data_dir, paths.rime_user_dir)
                self._ensure_session()
            elif new_schema != self._schema_id:
                self._schema_id = new_schema
                sid = self._ensure_session()
                rime.select_schema(sid, self._schema_id)
                rime.set_simplified(sid, self._simplified)
                if probe_sid:
                    rime.select_schema(probe_sid, self._schema_id)
                    rime.set_simplified(probe_sid, self._simplified)

        def _clear_swipe_flags(self) -> None:
            self._last_input_was_swipe = False
            self._swipe_override_page0 = None
            self._standalone_candidates = []
            self._standalone_page_no = 0

        def _clear_trace_tracking(self) -> None:
            self._pending_trace_id = None
            self._pending_trace_skeletons = {}
            self._pending_trace_pinyin = ""
            self._pending_accept_meta = (None, "slot")
            self._last_committed_trace_id = None

        def attach_recorded_trace(
            self,
            trace_id: str | None,
            word_skeletons: dict[str, str] | None = None,
            fallback_pinyin: str = "",
        ) -> None:
            self._pending_trace_id = trace_id
            self._pending_trace_skeletons = dict(word_skeletons or {})
            self._pending_trace_pinyin = str(fallback_pinyin or "")
            self._pending_accept_meta = (None, "slot")
            self._last_committed_trace_id = None

        def _accept_pending_trace(self, chosen: str, slot: int | None, via: str) -> None:
            tid = self._pending_trace_id
            if not tid:
                return
            clean = str(chosen or "").strip()
            sk = resolve_accepted_skeleton(clean, self._pending_trace_skeletons, self._pending_trace_pinyin)
            update_trace_outcome(
                paths,
                tid,
                accepted_word=clean or None,
                accepted_skeleton=sk or None,
                accepted_slot=slot,
                accept_via=via,
            )
            self._pending_trace_id = None
            self._pending_trace_skeletons = {}
            self._pending_trace_pinyin = ""
            self._pending_accept_meta = (None, "slot")
            self._last_committed_trace_id = tid

        def _reject_pending_trace(self, via: str = "cancel_pending") -> None:
            tid = self._pending_trace_id
            self._clear_trace_tracking()
            if tid:
                update_trace_outcome(paths, tid, accept_via=via, rejected=True)

        def _reject_last_committed_trace(self) -> None:
            tid = self._last_committed_trace_id
            self._last_committed_trace_id = None
            if tid:
                update_trace_outcome(paths, tid, rejected=True)

        def _commit_swipe_token(self, token: str) -> None:
            if not token:
                return
            is_asc = _is_ascii_word(token)
            out = f" {token}" if (self._last_swipe_committed_ascii and is_asc) else token
            self._last_swipe_committed_ascii = is_asc
            self.commit_text(IBus.Text.new_from_string(out))

        def _hide_all(self) -> None:
            self.hide_preedit_text()
            self.hide_auxiliary_text()
            self.hide_lookup_table()

        def _render_standalone_ui(self) -> None:
            if not self._standalone_candidates:
                self._hide_all()
                return
            self.hide_preedit_text()
            start = self._standalone_page_no * STEAM_OSK_PAGE_SIZE
            page_slice = [CandidateItem(w) for w in self._standalone_candidates[start : start + STEAM_OSK_PAGE_SIZE]]
            is_last = (start + STEAM_OSK_PAGE_SIZE) >= len(self._standalone_candidates)
            entries, cursor_pos = compute_steam_lookup_window(
                page_slice,
                page_no=self._standalone_page_no,
                is_last_page=is_last,
                highlighted_index=0,
                page_size=STEAM_OSK_PAGE_SIZE,
            )
            if not entries:
                self._hide_all()
                return
            self.hide_auxiliary_text()
            lt = IBus.LookupTable.new(STEAM_OSK_PAGE_SIZE, 0, True, False)
            lt.set_orientation(IBus.Orientation.HORIZONTAL)
            for word in entries:
                lt.append_candidate(IBus.Text.new_from_string(word))
            lt.set_cursor_pos(cursor_pos)
            self.update_lookup_table(lt, True)

        def _flush_commit_and_ui(self, sid: int) -> None:
            if rime is None or not sid:
                self._hide_all()
                return
            committed = rime.poll_commit(sid)
            if committed:
                p_slot, p_via = self._pending_accept_meta
                self._accept_pending_trace(committed, p_slot, p_via)
                self._clear_swipe_flags()
                self._last_swipe_committed_ascii = _is_ascii_word(committed)
                self.commit_text(IBus.Text.new_from_string(committed))

            snap = rime.get_context_snapshot(sid)
            if not snap.is_composing:
                self._clear_swipe_flags()
                self._hide_all()
                return

            self.hide_preedit_text()
            if snap.preedit:
                self.update_auxiliary_text(IBus.Text.new_from_string(snap.preedit), True)
            else:
                self.hide_auxiliary_text()

            cands_for_page = snap.candidates
            if snap.page_no == 0 and self._swipe_override_page0:
                cands_for_page = [CandidateItem(w) for w in self._swipe_override_page0]
            else:
                self._swipe_override_page0 = None

            entries, cursor_pos = compute_steam_lookup_window(
                cands_for_page,
                snap.page_no,
                snap.is_last_page,
                snap.highlighted_index,
                STEAM_OSK_PAGE_SIZE,
            )
            if not entries:
                self.hide_lookup_table()
                return

            lt = IBus.LookupTable.new(STEAM_OSK_PAGE_SIZE, 0, True, False)
            lt.set_orientation(IBus.Orientation.HORIZONTAL)
            for word in entries:
                lt.append_candidate(IBus.Text.new_from_string(word))
            lt.set_cursor_pos(cursor_pos)
            self.update_lookup_table(lt, True)

        def _select_slot_with_override(self, sid: int, slot: int, via: str = "slot") -> bool:
            if self._standalone_candidates:
                idx = self._standalone_page_no * STEAM_OSK_PAGE_SIZE + slot
                if 0 <= idx < len(self._standalone_candidates):
                    chosen = self._standalone_candidates[idx]
                    self._accept_pending_trace(chosen, idx, via)
                    self._clear_swipe_flags()
                    self._hide_all()
                    self._commit_swipe_token(chosen)
                    return True
                return False

            if rime is None or not sid:
                return False
            snap = rime.get_context_snapshot(sid)
            if snap.page_no == 0 and self._swipe_override_page0 and 0 <= slot < len(self._swipe_override_page0):
                chosen = self._swipe_override_page0[slot]
                self._clear_swipe_flags()
                if not _is_ascii_word(chosen):
                    for idx, item in enumerate(snap.candidates[:STEAM_OSK_PAGE_SIZE]):
                        if item.text == chosen:
                            self._pending_accept_meta = (slot, via)
                            handled = rime.select_candidate_on_page(sid, idx)
                            self._flush_commit_and_ui(sid)
                            return handled
                # Bilingual English candidate or runner-up syllable path phrase: commit WYSIWYG directly
                self._accept_pending_trace(chosen, slot, via)
                rime.clear_composition(sid)
                self._hide_all()
                self._commit_swipe_token(chosen)
                return True
            self._pending_accept_meta = (snap.page_no * STEAM_OSK_PAGE_SIZE + slot, via)
            self._clear_swipe_flags()
            handled = rime.select_candidate_on_page(sid, slot)
            self._flush_commit_and_ui(sid)
            return handled

        def _flush_pending_previous_swipe(self, sid: int) -> None:
            """Auto-commit any un-confirmed previous composition before staging the next swipe."""
            if self._standalone_candidates:
                idx = min(len(self._standalone_candidates) - 1, self._standalone_page_no * STEAM_OSK_PAGE_SIZE)
                chosen = self._standalone_candidates[idx]
                self._accept_pending_trace(chosen, idx, "next_swipe")
                self._clear_swipe_flags()
                self._commit_swipe_token(chosen)
                return
            if rime is not None and sid and rime.is_composing(sid):
                snap = rime.get_context_snapshot(sid)
                if snap.page_no == 0 and self._swipe_override_page0:
                    chosen = self._swipe_override_page0[0]
                    self._accept_pending_trace(chosen, 0, "next_swipe")
                    rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._commit_swipe_token(chosen)
                else:
                    rime.commit_composition(sid)
                    prev_commit = rime.poll_commit(sid)
                    if prev_commit:
                        self._accept_pending_trace(prev_commit, 0, "next_swipe")
                    self._clear_swipe_flags()
                    if prev_commit:
                        self._last_swipe_committed_ascii = _is_ascii_word(prev_commit)
                        self.commit_text(IBus.Text.new_from_string(prev_commit))
                    rime.clear_composition(sid)

        def apply_pinyin_swipe(self, reranked: PinyinRerankResult) -> list[str]:
            if rime is None:
                return []
            sid = self._ensure_session()
            if not sid:
                return []

            self._flush_pending_previous_swipe(sid)

            if not reranked.best_pinyin:
                # Pure-English gesture on Chinese keyboard (e.g. starting with v/i/u)
                self._last_input_was_swipe = True
                self._standalone_candidates = list(reranked.candidates or reranked.override_page0)
                self._standalone_page_no = 0
                self._render_standalone_ui()
                return self._standalone_candidates[:STEAM_OSK_PAGE_SIZE]

            rime.set_input(sid, reranked.best_pinyin)
            self._last_input_was_swipe = True
            self._swipe_override_page0 = list(reranked.override_page0)
            self._flush_commit_and_ui(sid)
            snap = rime.get_context_snapshot(sid)
            return reranked.override_page0 or [c.text for c in snap.candidates]

        def reset_to_simplified_default(self) -> None:
            self._simplified = True
            if rime is not None and self._session_id:
                rime.set_simplified(self._session_id, True)
            self._simp_prop = self._make_simp_prop()
            self._prop_list = IBus.PropList()
            self._prop_list.append(self._simp_prop)
            self.register_properties(self._prop_list)

        def do_enable(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self._sync_state_if_changed()
            if self._enabled_flag:
                self._ensure_session()
            self.register_properties(self._prop_list)

        def do_set_content_type(self, purpose: int, hints: int) -> None:
            self._sensitive_context = is_ibus_content_sensitive(purpose, hints, IBus.InputPurpose, IBus.InputHints)

        def do_disable(self) -> None:
            if rime is not None and self._session_id:
                rime.clear_composition(self._session_id)
            self._sensitive_context = False
            self._clear_trace_tracking()
            self._clear_swipe_flags()
            self._last_swipe_committed_ascii = False
            self._hide_all()

        def do_focus_in(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self._sync_state_if_changed()
            self.register_properties(self._prop_list)

        def do_destroy(self) -> None:
            nonlocal focused_engine
            self._sensitive_context = False
            self._clear_trace_tracking()
            if focused_engine is self:
                focused_engine = None
            try:
                pinyin_engines.remove(self)
            except ValueError:
                pass

        def do_focus_out(self) -> None:
            if rime is not None and self._session_id:
                rime.clear_composition(self._session_id)
            self._clear_trace_tracking()
            self._clear_swipe_flags()
            self._last_swipe_committed_ascii = False
            self._hide_all()

        def do_reset(self) -> None:
            if rime is not None and self._session_id:
                rime.clear_composition(self._session_id)
            self._clear_trace_tracking()
            self._clear_swipe_flags()
            self._last_swipe_committed_ascii = False
            self._hide_all()

        def do_property_activate(self, prop_name: str, prop_state: int) -> None:
            if prop_name == "mode.simp" and rime is not None:
                self._simplified = not self._simplified
                sid = self._ensure_session()
                rime.set_simplified(sid, self._simplified)
                self._simp_prop = self._make_simp_prop()
                self._prop_list = IBus.PropList()
                self._prop_list.append(self._simp_prop)
                self.update_property(self._simp_prop)
                if rime.is_composing(sid):
                    self._swipe_override_page0 = None
                    self._flush_commit_and_ui(sid)

        def do_candidate_clicked(self, index: int, button: int, state: int) -> None:
            if not self._enabled_flag or rime is None:
                return
            sid = self._ensure_session()
            if self._standalone_candidates or rime.is_composing(sid):
                self._select_slot_with_override(sid, int(index) % STEAM_OSK_PAGE_SIZE)

        def do_page_up(self) -> None:
            if not self._enabled_flag or rime is None:
                return
            if self._standalone_candidates:
                if self._standalone_page_no > 0:
                    self._standalone_page_no -= 1
                    self._render_standalone_ui()
                return
            sid = self._ensure_session()
            if rime.is_composing(sid):
                self._swipe_override_page0 = None
                rime.change_page(sid, backward=True)
                self._flush_commit_and_ui(sid)

        def do_page_down(self) -> None:
            if not self._enabled_flag or rime is None:
                return
            if self._standalone_candidates:
                max_p = max(0, (len(self._standalone_candidates) - 1) // STEAM_OSK_PAGE_SIZE)
                if self._standalone_page_no < max_p:
                    self._standalone_page_no += 1
                    self._render_standalone_ui()
                return
            sid = self._ensure_session()
            if rime.is_composing(sid):
                self._swipe_override_page0 = None
                rime.change_page(sid, backward=False)
                self._flush_commit_and_ui(sid)

        def do_process_key_event(self, keyval: int, keycode: int, state: int) -> bool:
            if state & IBus.ModifierType.RELEASE_MASK:
                return False

            self._sync_state_if_changed()
            if not self._enabled_flag or rime is None:
                return False

            ctrl_alt_super = (
                IBus.ModifierType.CONTROL_MASK
                | IBus.ModifierType.MOD1_MASK
                | IBus.ModifierType.SUPER_MASK
            )
            has_mod = bool(state & ctrl_alt_super)
            sid = self._ensure_session()
            has_standalone = bool(self._standalone_candidates)
            composing = rime.is_composing(sid)

            if (has_standalone or composing) and not has_mod:
                if keyval == IBus.KEY_BackSpace and (self._last_input_was_swipe or has_standalone):
                    self._reject_pending_trace("cancel_pending")
                    if composing:
                        rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._hide_all()
                    return True
                if keyval in (IBus.KEY_Page_Down, IBus.KEY_KP_Page_Down):
                    self.do_page_down()
                    return True
                if keyval in (IBus.KEY_Page_Up, IBus.KEY_KP_Page_Up):
                    self.do_page_up()
                    return True
                if IBus.KEY_1 <= keyval <= IBus.KEY_5:
                    slot = int(keyval - IBus.KEY_1)
                    return self._select_slot_with_override(sid, slot, via="slot")
                if keyval == IBus.KEY_space and (has_standalone or self._swipe_override_page0):
                    return self._select_slot_with_override(sid, 0, via="space")
                if keyval == IBus.KEY_Escape:
                    self._reject_pending_trace("cancel_pending")
                    if composing:
                        rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._hide_all()
                    return True
                if keyval in (IBus.KEY_Return, IBus.KEY_KP_Enter):
                    if has_standalone:
                        return self._select_slot_with_override(sid, 0, via="enter")
                    raw_txt = rime.get_input(sid)
                    self._accept_pending_trace(raw_txt, None, "enter")
                    rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._hide_all()
                    if raw_txt:
                        self._last_swipe_committed_ascii = _is_ascii_word(raw_txt)
                        self.commit_text(IBus.Text.new_from_string(raw_txt))
                    return True

            if has_standalone and not has_mod and (0x21 <= keyval <= 0x7E):
                # User started manual typing right after a standalone English swipe on Chinese keyboard
                self._select_slot_with_override(sid, 0, via="passthrough")
                self._last_committed_trace_id = None
                composing = False

            if not composing:
                self._last_swipe_committed_ascii = False
                if not has_mod and keyval == IBus.KEY_BackSpace and self._last_committed_trace_id:
                    self._reject_last_committed_trace()
                    return False
                if not has_mod and keyval not in (IBus.KEY_Shift_L, IBus.KEY_Shift_R, IBus.KEY_Caps_Lock):
                    self._last_committed_trace_id = None
                if has_mod:
                    return False
                if not (0x21 <= keyval <= 0x7E):
                    return False

            self._last_committed_trace_id = None
            self._clear_swipe_flags()
            rime_mask = 0
            if state & IBus.ModifierType.SHIFT_MASK:
                rime_mask |= 1 << 0
            if state & IBus.ModifierType.CONTROL_MASK:
                rime_mask |= 1 << 2
            if state & IBus.ModifierType.MOD1_MASK:
                rime_mask |= 1 << 3

            handled = rime.process_key(sid, int(keyval), rime_mask)
            self._flush_commit_and_ui(sid)
            return handled

    class KeyboardBuddyEnglishEngine(IBus.Engine):
        """Native xkb:us::eng replacement: zero-latency tap passthrough + zero-Backspace Row_IME pre-select."""

        __gtype_name__ = "KeyboardBuddyEnglishEngine"

        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self._session = EnglishSwipeSession(page_size=STEAM_OSK_PAGE_SIZE)
            self._prop_list = IBus.PropList()
            self._sensitive_context: bool = False
            self._pending_trace_id: str | None = None
            self._last_committed_trace_id: str | None = None
            english_engines.append(self)

        def _clear_trace_tracking(self) -> None:
            self._pending_trace_id = None
            self._last_committed_trace_id = None

        def attach_recorded_trace(self, trace_id: str | None) -> None:
            self._pending_trace_id = trace_id
            self._last_committed_trace_id = None

        def _accept_pending_trace(self, chosen: str, slot: int | None, via: str) -> None:
            tid = self._pending_trace_id
            if not tid:
                return
            clean = str(chosen or "").strip()
            sk = resolve_accepted_skeleton(clean)
            update_trace_outcome(
                paths,
                tid,
                accepted_word=clean or None,
                accepted_skeleton=sk or None,
                accepted_slot=slot,
                accept_via=via,
            )
            self._pending_trace_id = None
            self._last_committed_trace_id = tid

        def _reject_pending_trace(self, via: str = "cancel_pending") -> None:
            tid = self._pending_trace_id
            self._clear_trace_tracking()
            if tid:
                update_trace_outcome(paths, tid, accept_via=via, rejected=True)

        def _reject_last_committed_trace(self) -> None:
            tid = self._last_committed_trace_id
            self._last_committed_trace_id = None
            if tid:
                update_trace_outcome(paths, tid, rejected=True)

        def _hide_all(self) -> None:
            self.hide_preedit_text()
            self.hide_auxiliary_text()
            self.hide_lookup_table()

        def _render_lookup(self) -> None:
            self.hide_preedit_text()
            self.hide_auxiliary_text()
            entries, cursor_pos = self._session.lookup_window()
            if not entries:
                self.hide_lookup_table()
                return
            lt = IBus.LookupTable.new(STEAM_OSK_PAGE_SIZE, 0, True, False)
            lt.set_orientation(IBus.Orientation.HORIZONTAL)
            for word in entries:
                lt.append_candidate(IBus.Text.new_from_string(word))
            lt.set_cursor_pos(cursor_pos)
            self.update_lookup_table(lt, True)

        def apply_english_swipe(self, candidates: Sequence[str]) -> str:
            auto_commit, entries, _cursor = self._session.begin_swipe(candidates)
            if auto_commit:
                self._accept_pending_trace(auto_commit, 0, "next_swipe")
                self.commit_text(IBus.Text.new_from_string(auto_commit))
            if entries:
                self._render_lookup()
            else:
                self._hide_all()
            return self._session.pending_word

        def _select_slot(self, slot: int, via: str = "slot") -> bool:
            actual_idx = self._session.page_no * STEAM_OSK_PAGE_SIZE + slot
            commit_str = self._session.select_slot_on_page(slot)
            if commit_str is None:
                return False
            self._accept_pending_trace(commit_str, actual_idx, via)
            self._hide_all()
            if commit_str:
                self.commit_text(IBus.Text.new_from_string(commit_str))
            return True

        def do_set_content_type(self, purpose: int, hints: int) -> None:
            self._sensitive_context = is_ibus_content_sensitive(purpose, hints, IBus.InputPurpose, IBus.InputHints)

        def do_enable(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self._session.reset()
            self._clear_trace_tracking()
            self._hide_all()
            self.register_properties(self._prop_list)

        def do_disable(self) -> None:
            self._sensitive_context = False
            self._clear_trace_tracking()
            self._session.reset()
            self._hide_all()

        def do_focus_in(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self.register_properties(self._prop_list)

        def do_focus_out(self) -> None:
            self._clear_trace_tracking()
            self._session.reset()
            self._hide_all()

        def do_reset(self) -> None:
            self._clear_trace_tracking()
            self._session.reset()
            self._hide_all()

        def do_destroy(self) -> None:
            nonlocal focused_engine
            self._sensitive_context = False
            self._clear_trace_tracking()
            if focused_engine is self:
                focused_engine = None
            try:
                english_engines.remove(self)
            except ValueError:
                pass

        def do_candidate_clicked(self, index: int, button: int, state: int) -> None:
            if self._session.has_menu:
                self._select_slot(int(index) % STEAM_OSK_PAGE_SIZE, via="slot")

        def do_page_up(self) -> None:
            if self._session.change_page(backward=True):
                self._render_lookup()

        def do_page_down(self) -> None:
            if self._session.change_page(backward=False):
                self._render_lookup()

        def do_process_key_event(self, keyval: int, keycode: int, state: int) -> bool:
            if state & IBus.ModifierType.RELEASE_MASK:
                return False
            if not self._session.has_menu and not self._session.after_committed_word and not self._last_committed_trace_id:
                return False

            ctrl_alt_super = (
                IBus.ModifierType.CONTROL_MASK
                | IBus.ModifierType.MOD1_MASK
                | IBus.ModifierType.SUPER_MASK
            )
            has_mod = bool(state & ctrl_alt_super)

            if self._session.has_menu and not has_mod:
                if keyval in (IBus.KEY_Page_Down, IBus.KEY_KP_Page_Down):
                    if self._session.change_page(backward=False):
                        self._render_lookup()
                    return True
                if keyval in (IBus.KEY_Page_Up, IBus.KEY_KP_Page_Up):
                    if self._session.change_page(backward=True):
                        self._render_lookup()
                    return True
                # Steam OSK Row_IME candidate click sends keyval '1'..'5' with keycode == slot + 2
                if IBus.KEY_1 <= keyval <= IBus.KEY_5 and keycode in (0, 2, 3, 4, 5, 6):
                    slot = int(keyval - IBus.KEY_1)
                    return self._select_slot(slot, via="slot")
                if keyval == IBus.KEY_space:
                    slot_idx = self._session.page_no * STEAM_OSK_PAGE_SIZE
                    commit_str = self._session.commit_on_space()
                    self._hide_all()
                    if commit_str:
                        self._accept_pending_trace(commit_str, slot_idx, "space")
                        self.commit_text(IBus.Text.new_from_string(commit_str))
                    return True
                if keyval in (IBus.KEY_BackSpace, IBus.KEY_Escape):
                    self._reject_pending_trace("cancel_pending")
                    self._session.cancel_pending()
                    self._hide_all()
                    return True
                if keyval not in (IBus.KEY_Shift_L, IBus.KEY_Shift_R, IBus.KEY_Caps_Lock):
                    flushed = self._session.flush_before_passthrough_key()
                    self._hide_all()
                    if flushed:
                        self._accept_pending_trace(flushed, 0, "passthrough")
                        self._last_committed_trace_id = None
                        self.commit_text(IBus.Text.new_from_string(flushed))
                    return False

            if not has_mod and keyval == IBus.KEY_BackSpace and self._last_committed_trace_id:
                self._reject_last_committed_trace()

            if not has_mod and keyval not in (IBus.KEY_Shift_L, IBus.KEY_Shift_R, IBus.KEY_Caps_Lock):
                self._session.after_committed_word = False
                self._last_committed_trace_id = None
            return False

    def _active_pinyin_engine() -> "KeyboardBuddyPinyinEngine | None":
        if isinstance(focused_engine, KeyboardBuddyPinyinEngine) and focused_engine in pinyin_engines:
            return focused_engine
        return pinyin_engines[-1] if pinyin_engines else None

    def _active_english_engine() -> "KeyboardBuddyEnglishEngine | None":
        if isinstance(focused_engine, KeyboardBuddyEnglishEngine) and focused_engine in english_engines:
            return focused_engine
        return english_engines[-1] if english_engines else None

    def _ipc_handler(request: dict[str, Any]) -> dict[str, Any]:
        action = request.get("action")
        py_eng = _active_pinyin_engine()
        en_eng = _active_english_engine()

        if action == "ping":
            if py_eng is not None:
                py_eng._sync_state_if_changed()
            focused_kind = (
                "pinyin"
                if isinstance(focused_engine, KeyboardBuddyPinyinEngine)
                else "en"
                if isinstance(focused_engine, KeyboardBuddyEnglishEngine)
                else "none"
            )
            return {
                "ok": True,
                "enabled": bool((py_eng is not None and py_eng._enabled_flag) or en_eng is not None),
                "schema": str(py_eng._schema_id if py_eng is not None else active_schema),
                "focusedEngine": focused_kind,
                "hasFocusedEngine": focused_kind != "none",
                "englishEngineActive": en_eng is not None,
                "encoder": decoder.encoder.name,
            }

        if action == "decode_swipe":
            trace = request.get("trace")
            keys = request.get("keys")
            req_lang = str(request.get("language") or "auto").strip().lower()
            if not isinstance(trace, dict) or not isinstance(keys, list):
                return {"ok": False, "candidates": [], "error": "Invalid swipe trace payload"}

            if req_lang == "auto":
                if isinstance(focused_engine, KeyboardBuddyPinyinEngine):
                    req_lang = "pinyin"
                elif isinstance(focused_engine, KeyboardBuddyEnglishEngine):
                    req_lang = "en"
                else:
                    req_lang = "pinyin" if py_eng is not None else "en"

            if req_lang == "pinyin":
                if py_eng is None or rime is None:
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "IBus Rime engine is not active"}
                py_eng._sync_state_if_changed()
                if not py_eng._enabled_flag:
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "IBus Rime engine is disabled"}

                _sync_mandarin_decoder()
                en_dec = _sync_bilingual_english_decoder()
                py_paths = decoder.decode_pinyin(trace, keys, top_k=6)
                en_cands = en_dec.decode_english(trace, keys, top_k=5)

                py_eng._ensure_session()
                reranked = rerank_pinyin_paths_with_rime(rime, probe_sid, py_paths, known_phrase_fn=decoder.is_known_phrase) if py_paths else None
                fused = merge_bilingual_pinyin_candidates(reranked, py_paths, en_cands)
                if fused is None:
                    record_swipe_trace(
                        paths,
                        language="pinyin",
                        trace=trace,
                        keys=keys,
                        candidates=[],
                        decoded_pinyin="",
                        decoded_paths=[p.text for p in py_paths],
                        ibus_sensitive=py_eng._sensitive_context,
                        accept_via="unmatched",
                    )
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "No valid Pinyin or English swipe match"}
                shown = py_eng.apply_pinyin_swipe(fused)
                tid = record_swipe_trace(
                    paths,
                    language="pinyin",
                    trace=trace,
                    keys=keys,
                    candidates=fused.candidates or shown,
                    decoded_pinyin=fused.best_pinyin,
                    decoded_paths=[p.text for p in py_paths],
                    ibus_sensitive=py_eng._sensitive_context,
                )
                py_eng.attach_recorded_trace(tid, fused.word_skeletons, fused.best_pinyin)
                return {
                    "ok": True,
                    "language": "pinyin",
                    "committed": False,
                    "pinyin": fused.best_pinyin,
                    "paths": [p.text for p in py_paths],
                    "candidates": shown,
                }

            if req_lang == "en":
                if not _sync_english_decoder():
                    return {"ok": False, "language": "en", "candidates": [], "error": "English swipe lexicon is not enabled"}
                en_cands = decoder.decode_english(trace, keys, top_k=12)
                if not en_cands:
                    record_swipe_trace(
                        paths,
                        language="en",
                        trace=trace,
                        keys=keys,
                        candidates=[],
                        ibus_sensitive=bool(en_eng._sensitive_context) if en_eng is not None else False,
                        accept_via="unmatched",
                    )
                    return {"ok": False, "language": "en", "candidates": [], "error": "No matching English swipe word"}
                words = [c.text for c in en_cands]
                handled_by_ibus = False
                pending_word = words[0]
                if en_eng is not None:
                    pending_word = en_eng.apply_english_swipe(words)
                    handled_by_ibus = bool(pending_word)
                tid = record_swipe_trace(
                    paths,
                    language="en",
                    trace=trace,
                    keys=keys,
                    candidates=words,
                    ibus_sensitive=bool(en_eng._sensitive_context) if en_eng is not None else False,
                    accepted_word=None if handled_by_ibus else words[0],
                    accepted_skeleton=None if handled_by_ibus else words[0].lower(),
                    accepted_slot=None if handled_by_ibus else 0,
                    accept_via=None if handled_by_ibus else "ipc_unstaged",
                )
                if handled_by_ibus and en_eng is not None:
                    en_eng.attach_recorded_trace(tid)
                return {
                    "ok": True,
                    "language": "en",
                    "committed": handled_by_ibus,
                    "staged": handled_by_ibus,
                    "word": pending_word,
                    "candidates": words,
                }

            return {"ok": False, "candidates": [], "error": f"Unsupported swipe language: {req_lang}"}

        if action == "preview_swipe":
            trace = request.get("trace")
            keys = request.get("keys")
            req_lang = str(request.get("language") or "pinyin").strip().lower()
            if not isinstance(trace, dict) or not isinstance(keys, list):
                return {"ok": False, "candidates": [], "error": "Invalid swipe trace payload"}
            if req_lang == "auto":
                req_lang = "pinyin" if rime is not None else "en"
            if req_lang == "pinyin":
                _sync_mandarin_decoder()
                en_dec = _sync_bilingual_english_decoder()
                py_paths = decoder.decode_pinyin(trace, keys, top_k=6)
                en_cands = en_dec.decode_english(trace, keys, top_k=5)
                reranked = (
                    rerank_pinyin_paths_with_rime(rime, probe_sid, py_paths, known_phrase_fn=decoder.is_known_phrase)
                    if (rime is not None and probe_sid and py_paths)
                    else None
                )
                fused = merge_bilingual_pinyin_candidates(reranked, py_paths, en_cands)
                if fused is None:
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "No valid Pinyin or English swipe match"}
                cands_out = list((fused.candidates or fused.override_page0)[:15])
                if rime is not None and probe_sid and fused.best_pinyin and len(cands_out) < 12:
                    rime.clear_composition(probe_sid)
                    rime.set_input(probe_sid, fused.best_pinyin)
                    snap = rime.get_context_snapshot(probe_sid)
                    for _ in range(3):
                        for cand in snap.candidates:
                            if cand.text and cand.text not in cands_out:
                                cands_out.append(cand.text)
                                if len(cands_out) >= 15:
                                    break
                        if snap.is_last_page or len(cands_out) >= 15 or not rime.change_page(probe_sid, False):
                            break
                        snap = rime.get_context_snapshot(probe_sid)
                    rime.clear_composition(probe_sid)
                if not cands_out:
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "No candidates"}
                return {
                    "ok": True,
                    "language": "pinyin",
                    "committed": False,
                    "word": cands_out[0],
                    "pinyin": fused.best_pinyin,
                    "paths": [p.text for p in py_paths],
                    "candidates": cands_out,
                }
            if req_lang == "en":
                if not _sync_english_decoder():
                    return {"ok": False, "language": "en", "candidates": [], "error": "English swipe lexicon is not enabled"}
                en_cands = decoder.decode_english(trace, keys, top_k=12)
                words = [c.text for c in en_cands[:12]]
                if not words:
                    return {"ok": False, "language": "en", "candidates": [], "error": "No matching English swipe word"}
                return {
                    "ok": True,
                    "language": "en",
                    "committed": False,
                    "word": words[0],
                    "candidates": words,
                }
            return {"ok": False, "candidates": [], "error": f"Unsupported swipe language: {req_lang}"}

        if action == "preview_pinyin":
            pinyin = request.get("pinyin")
            trad = bool(request.get("traditional", False))
            if not isinstance(pinyin, str) or re.fullmatch(r"[a-z']{1,96}", pinyin) is None:
                return {"ok": False, "preedit": "", "candidates": [], "error": "Invalid pinyin"}
            clean_py = pinyin.strip("'")
            if not clean_py or re.search(r"[a-z]", clean_py) is None or rime is None or not probe_sid:
                return {"ok": False, "preedit": "", "candidates": [], "error": "Rime probe unavailable"}
            rime.clear_composition(probe_sid)
            rime.set_simplified(probe_sid, not trad)
            rime.set_input(probe_sid, clean_py)
            snap = rime.get_context_snapshot(probe_sid)
            out_preedit = snap.preedit
            out_cands: list[str] = []
            for _ in range(3):
                for c in snap.candidates:
                    if c.text and c.text not in out_cands:
                        out_cands.append(c.text)
                if snap.is_last_page or len(out_cands) >= 15 or not rime.change_page(probe_sid, False):
                    break
                snap = rime.get_context_snapshot(probe_sid)
            rime.clear_composition(probe_sid)
            if trad:
                rime.set_simplified(probe_sid, True)
            return {"ok": True, "input": clean_py, "preedit": out_preedit, "candidates": out_cands}

        if action == "set_pinyin":
            pinyin = request.get("pinyin")
            if not isinstance(pinyin, str) or re.fullmatch(r"[a-z']{1,96}", pinyin) is None:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"}
            pinyin = pinyin.strip("'")
            if not pinyin or re.search(r"[a-z]", pinyin) is None:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"}
            if py_eng is None or rime is None:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "IBus Rime engine is not active"}
            py_eng._sync_state_if_changed()
            if not py_eng._enabled_flag:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "IBus Rime engine is not active"}
            sid = py_eng._ensure_session()
            rime.clear_composition(sid)
            rime.set_input(sid, pinyin)
            py_eng._clear_swipe_flags()
            py_eng._last_input_was_swipe = True
            py_eng._flush_commit_and_ui(sid)
            snap = rime.get_context_snapshot(sid)
            return {
                "ok": True,
                "via": "ipc",
                "preedit": snap.preedit,
                "candidates": [candidate.text for candidate in snap.candidates],
            }

        if action == "commit_text":
            text = request.get("text")
            if not isinstance(text, str) or not text or len(text) > 2048:
                return {"ok": False, "error": "Invalid text"}
            target_eng: Any = focused_engine if focused_engine in (*pinyin_engines, *english_engines) else (py_eng or en_eng)
            if target_eng is None:
                return {"ok": False, "error": "No Keyboard Buddy IBus engine is active"}
            if isinstance(target_eng, KeyboardBuddyPinyinEngine) and rime is not None:
                sid = target_eng._ensure_session()
                rime.clear_composition(sid)
                target_eng._clear_swipe_flags()
                target_eng._last_swipe_committed_ascii = False
            elif isinstance(target_eng, KeyboardBuddyEnglishEngine):
                target_eng._session.reset()
            target_eng._hide_all()
            target_eng.commit_text(IBus.Text.new_from_string(text))
            return {"ok": True}

        if action == "clear_composition":
            if py_eng is not None and rime is not None and py_eng._session_id:
                rime.clear_composition(py_eng._session_id)
                py_eng._clear_trace_tracking()
                py_eng._clear_swipe_flags()
                py_eng._hide_all()
            if en_eng is not None:
                en_eng._clear_trace_tracking()
                en_eng._session.reset()
                en_eng._hide_all()
            return {"ok": True}

        if action == "clear_trace_state":
            for item in list(pinyin_engines):
                item._clear_trace_tracking()
            for item in list(english_engines):
                item._clear_trace_tracking()
            return {"ok": True}

        return {"ok": False, "error": f"Unknown IPC action: {action}"}

    ipc_server: IbusControlServer | None = None
    try:
        socket_path = getattr(paths, "ibus_socket_file", paths.data_dir / "run" / "ibus.sock")
        ipc_server = IbusControlServer(socket_path)

        def _on_ipc_io(_source: Any, _condition: Any) -> bool:
            assert ipc_server is not None
            return ipc_server.accept_and_handle_once(_ipc_handler)

        GLib.io_add_watch(ipc_server.fileno(), GLib.IO_IN, _on_ipc_io)
    except OSError:
        ipc_server = None

    cfg_bus = bus.get_config()
    if cfg_bus is not None:
        def _on_cfg_changed(_cfg: Any, section: str, name: str, _val: Any) -> None:
            if section == "engine/pinyin" and name == "InitSimplifiedChinese":
                for eng in list(pinyin_engines):
                    try:
                        eng.reset_to_simplified_default()
                    except Exception:
                        pass

        cfg_bus.connect("value-changed", _on_cfg_changed)

    factory = IBus.Factory.new(bus.get_connection())
    factory.add_engine("pinyin", KeyboardBuddyPinyinEngine.__gtype__)
    factory.add_engine("xkb:us::eng", KeyboardBuddyEnglishEngine.__gtype__)
    if ibus_mode:
        bus.request_name("org.freedesktop.IBus.KeyboardBuddy", 0)
    GLib.idle_add(_deferred_lexicon_warmup)
    try:
        loop.run()
    finally:
        if ipc_server is not None:
            ipc_server.close()
        if rime is not None:
            if probe_sid:
                rime.destroy_session(probe_sid)
            rime.finalize()


__all__ = [
    "EnglishSwipeSession",
    "PinyinRerankResult",
    "STEAM_OSK_PAGE_SIZE",
    "compute_steam_lookup_window",
    "is_ibus_content_sensitive",
    "resolve_accepted_skeleton",
    "merge_bilingual_pinyin_candidates",
    "rerank_pinyin_paths_with_rime",
    "run_ibus_engine",
]


if __name__ == "__main__":
    default_data = Path(os.environ.get("KB_DATA_DIR") or (Path.home() / ".local" / "share" / "keyboard-buddy"))
    run_ibus_engine(default_data, ibus_mode=("--ibus" in sys.argv))
