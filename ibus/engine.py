#!/usr/bin/env python3
"""Dual-engine Python IBus bridge (Rime Pinyin + English QuickPath) for SteamOS OSK."""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import re
import sys
from typing import Any, Sequence

HERE = Path(__file__).resolve().parent
if (HERE / "py_modules").is_dir() and str(HERE / "py_modules") not in sys.path:
    sys.path.insert(0, str(HERE / "py_modules"))
elif (HERE.parent / "py_modules").is_dir() and str(HERE.parent / "py_modules") not in sys.path:
    sys.path.insert(0, str(HERE.parent / "py_modules"))

from keyboard_buddy.bundles import load_english_swipe_lexicon
from keyboard_buddy.ibus_ipc import IbusControlServer
from keyboard_buddy.paths import KBPaths, load_state
from keyboard_buddy.rime_api import CandidateItem, RimeLibrary
from keyboard_buddy.swipe_decoder import DecodedCandidate, SwipeDecoder

STEAM_OSK_PAGE_SIZE = 5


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
    """Fused result across Top-K Mandarin syllable paths probed through librime."""

    best_pinyin: str
    override_page0: list[str]
    candidates: list[str]


def rerank_pinyin_paths_with_rime(
    rime: RimeLibrary,
    probe_sid: int,
    paths: Sequence[DecodedCandidate],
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
        full_hits = sum(1 for w in words[:STEAM_OSK_PAGE_SIZE] if len(w) >= n_syl)
        bonus = 0.28 * full_hits
        fused_cost = cand.cost - bonus
        evaluated.append((fused_cost, cand, words))

    rime.clear_composition(probe_sid)
    if not evaluated:
        return None

    evaluated.sort(key=lambda item: (item[0], item[1].cost))
    best_fused, best_cand, best_words = evaluated[0]

    # Interleave up to 2 high-confidence distinct Top-1 phrases from close runner-up paths
    override: list[str] = [best_words[0]]
    seen: set[str] = {best_words[0]}
    alt_added = 0
    for fused, _cand, words in evaluated[1:]:
        if alt_added >= 2 or (fused - best_fused) > 1.35:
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
    for _fused, _cand, words in evaluated:
        for w in words:
            if w not in seen:
                merged_all.append(w)
                seen.add(w)

    return PinyinRerankResult(
        best_pinyin=best_cand.text.strip("'"),
        override_page0=override[:STEAM_OSK_PAGE_SIZE],
        candidates=merged_all[:15],
    )


class EnglishSwipeSession:
    """Pure-Python state machine for iPhone QuickPath-style English direct-commit & replacement."""

    def __init__(self, page_size: int = STEAM_OSK_PAGE_SIZE):
        self.page_size = page_size
        self.candidates: list[str] = []
        self.page_no: int = 0
        self.committed_word: str = ""
        self.has_leading_space: bool = False
        self.after_swipe_word: bool = False

    @property
    def has_menu(self) -> bool:
        return bool(self.candidates)

    def reset(self) -> None:
        self.candidates = []
        self.page_no = 0
        self.committed_word = ""
        self.has_leading_space = False
        self.after_swipe_word = False

    def dismiss_menu_for_typing(self) -> None:
        """Dismiss candidate bar on manual keystroke without deleting the committed word."""
        self.candidates = []
        self.page_no = 0
        self.committed_word = ""
        self.has_leading_space = False
        self.after_swipe_word = False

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
        """Auto-commit top-1 (with smart leading space) and prepare 5-slot candidate window."""
        deduped: list[str] = []
        for raw in words:
            w = str(raw).strip()
            if w and w not in deduped:
                deduped.append(w)
        if not deduped:
            return "", [], 0
        top = deduped[0]
        prepend_space = self.after_swipe_word
        commit_str = f" {top}" if prepend_space else top
        self.committed_word = top
        self.has_leading_space = prepend_space
        self.after_swipe_word = True
        self.candidates = deduped[:15]
        self.page_no = 0
        entries, cursor_pos = self.lookup_window()
        return commit_str, entries, cursor_pos

    def select_slot_on_page(self, slot: int) -> tuple[int, str] | None:
        """Replace the auto-committed word with the clicked candidate slot."""
        if not self.candidates or not (0 <= slot < self.page_size):
            return None
        idx = self.page_no * self.page_size + slot
        if idx >= len(self.candidates):
            return None
        chosen = self.candidates[idx]
        if chosen == self.committed_word:
            delete_chars = 0
            commit_str = ""
        else:
            delete_chars = len(self.committed_word)
            commit_str = chosen
        self.candidates = []
        self.page_no = 0
        self.committed_word = ""
        self.has_leading_space = False
        self.after_swipe_word = True
        return delete_chars, commit_str

    def change_page(self, backward: bool) -> bool:
        if not self.candidates:
            return False
        max_page = max(0, (len(self.candidates) - 1) // self.page_size)
        nxt = self.page_no - 1 if backward else self.page_no + 1
        if not (0 <= nxt <= max_page):
            return False
        self.page_no = nxt
        return True

    def handle_backspace(self) -> int | None:
        """One-tap whole-word undo immediately after a swipe; returns deleted char count."""
        if self.committed_word:
            delete_chars = len(self.committed_word) + (1 if self.has_leading_space else 0)
            self.reset()
            return delete_chars
        self.reset()
        return None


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

    decoder = SwipeDecoder.for_paths(paths)
    en_lex_sig: tuple[int, int, bool] = (-1, -1, False)

    def _sync_english_decoder() -> bool:
        nonlocal en_lex_sig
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
        return decoder._en_trie is not None

    _sync_english_decoder()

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

        def _hide_all(self) -> None:
            self.hide_preedit_text()
            self.hide_auxiliary_text()
            self.hide_lookup_table()

        def _flush_commit_and_ui(self, sid: int) -> None:
            if rime is None or not sid:
                self._hide_all()
                return
            committed = rime.poll_commit(sid)
            if committed:
                self._clear_swipe_flags()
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

        def _select_slot_with_override(self, sid: int, slot: int) -> bool:
            if rime is None or not sid:
                return False
            snap = rime.get_context_snapshot(sid)
            if snap.page_no == 0 and self._swipe_override_page0 and 0 <= slot < len(self._swipe_override_page0):
                chosen = self._swipe_override_page0[slot]
                self._clear_swipe_flags()
                for idx, item in enumerate(snap.candidates[:STEAM_OSK_PAGE_SIZE]):
                    if item.text == chosen:
                        handled = rime.select_candidate_on_page(sid, idx)
                        self._flush_commit_and_ui(sid)
                        return handled
                # Alternate runner-up syllable path phrase not on winning path's page 0
                rime.clear_composition(sid)
                self._hide_all()
                self.commit_text(IBus.Text.new_from_string(chosen))
                return True
            self._clear_swipe_flags()
            handled = rime.select_candidate_on_page(sid, slot)
            self._flush_commit_and_ui(sid)
            return handled

        def apply_pinyin_swipe(self, reranked: PinyinRerankResult) -> list[str]:
            if rime is None:
                return []
            sid = self._ensure_session()
            if not sid:
                return []
            # Continuous swipe auto-commit ("连滑顶字"): commit previous pending composition first
            if rime.is_composing(sid):
                rime.commit_composition(sid)
                prev_commit = rime.poll_commit(sid)
                if prev_commit:
                    self.commit_text(IBus.Text.new_from_string(prev_commit))
                rime.clear_composition(sid)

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

        def do_disable(self) -> None:
            if rime is not None and self._session_id:
                rime.clear_composition(self._session_id)
            self._clear_swipe_flags()
            self._hide_all()

        def do_focus_in(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self._sync_state_if_changed()
            self.register_properties(self._prop_list)

        def do_destroy(self) -> None:
            nonlocal focused_engine
            if focused_engine is self:
                focused_engine = None
            try:
                pinyin_engines.remove(self)
            except ValueError:
                pass

        def do_focus_out(self) -> None:
            if rime is not None and self._session_id:
                rime.clear_composition(self._session_id)
            self._clear_swipe_flags()
            self._hide_all()

        def do_reset(self) -> None:
            if rime is not None and self._session_id:
                rime.clear_composition(self._session_id)
            self._clear_swipe_flags()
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
            if rime.is_composing(sid):
                self._select_slot_with_override(sid, int(index) % STEAM_OSK_PAGE_SIZE)

        def do_page_up(self) -> None:
            if not self._enabled_flag or rime is None:
                return
            sid = self._ensure_session()
            if rime.is_composing(sid):
                self._swipe_override_page0 = None
                rime.change_page(sid, backward=True)
                self._flush_commit_and_ui(sid)

        def do_page_down(self) -> None:
            if not self._enabled_flag or rime is None:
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
            composing = rime.is_composing(sid)

            if composing and not has_mod:
                if keyval == IBus.KEY_BackSpace and self._last_input_was_swipe:
                    rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._hide_all()
                    return True
                if keyval in (IBus.KEY_Page_Down, IBus.KEY_KP_Page_Down):
                    self._swipe_override_page0 = None
                    rime.change_page(sid, backward=False)
                    self._flush_commit_and_ui(sid)
                    return True
                if keyval in (IBus.KEY_Page_Up, IBus.KEY_KP_Page_Up):
                    self._swipe_override_page0 = None
                    rime.change_page(sid, backward=True)
                    self._flush_commit_and_ui(sid)
                    return True
                if IBus.KEY_1 <= keyval <= IBus.KEY_5:
                    slot = int(keyval - IBus.KEY_1)
                    return self._select_slot_with_override(sid, slot)
                if keyval == IBus.KEY_Escape:
                    rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._hide_all()
                    return True
                if keyval in (IBus.KEY_Return, IBus.KEY_KP_Enter):
                    raw_txt = rime.get_input(sid)
                    rime.clear_composition(sid)
                    self._clear_swipe_flags()
                    self._hide_all()
                    if raw_txt:
                        self.commit_text(IBus.Text.new_from_string(raw_txt))
                    return True

            if not composing:
                if has_mod:
                    return False
                if not (0x21 <= keyval <= 0x7E):
                    return False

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
        """Native xkb:us::eng replacement: zero-latency tap passthrough + QuickPath swipe bar."""

        __gtype_name__ = "KeyboardBuddyEnglishEngine"

        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self._session = EnglishSwipeSession(page_size=STEAM_OSK_PAGE_SIZE)
            self._prop_list = IBus.PropList()
            english_engines.append(self)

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
            commit_str, entries, _cursor = self._session.begin_swipe(candidates)
            if not commit_str:
                return ""
            self.commit_text(IBus.Text.new_from_string(commit_str))
            if entries:
                self._render_lookup()
            else:
                self._hide_all()
            return self._session.committed_word

        def _select_slot(self, slot: int) -> bool:
            action = self._session.select_slot_on_page(slot)
            if action is None:
                return False
            delete_chars, commit_str = action
            self._hide_all()
            if delete_chars > 0:
                self.delete_surrounding_text(-delete_chars, delete_chars)
            if commit_str:
                self.commit_text(IBus.Text.new_from_string(commit_str))
            return True

        def do_enable(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self._session.reset()
            self._hide_all()
            self.register_properties(self._prop_list)

        def do_disable(self) -> None:
            self._session.reset()
            self._hide_all()

        def do_focus_in(self) -> None:
            nonlocal focused_engine
            focused_engine = self
            self.register_properties(self._prop_list)

        def do_focus_out(self) -> None:
            self._session.reset()
            self._hide_all()

        def do_reset(self) -> None:
            self._session.reset()
            self._hide_all()

        def do_destroy(self) -> None:
            nonlocal focused_engine
            if focused_engine is self:
                focused_engine = None
            try:
                english_engines.remove(self)
            except ValueError:
                pass

        def do_candidate_clicked(self, index: int, button: int, state: int) -> None:
            if self._session.has_menu:
                self._select_slot(int(index) % STEAM_OSK_PAGE_SIZE)

        def do_page_up(self) -> None:
            if self._session.change_page(backward=True):
                self._render_lookup()

        def do_page_down(self) -> None:
            if self._session.change_page(backward=False):
                self._render_lookup()

        def do_process_key_event(self, keyval: int, keycode: int, state: int) -> bool:
            if state & IBus.ModifierType.RELEASE_MASK:
                return False
            if not self._session.has_menu and not self._session.committed_word and not self._session.after_swipe_word:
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
                    return self._select_slot(slot)
                if keyval == IBus.KEY_Escape:
                    self._session.dismiss_menu_for_typing()
                    self._hide_all()
                    return True

            if not has_mod and keyval == IBus.KEY_BackSpace:
                deleted = self._session.handle_backspace()
                self._hide_all()
                if deleted is not None and deleted > 0:
                    self.delete_surrounding_text(-deleted, deleted)
                    return True
                return False

            # Any normal key (letters, Space, Enter, punctuation) passes straight through to Steam OSK
            if keyval not in (IBus.KEY_Shift_L, IBus.KEY_Shift_R, IBus.KEY_Caps_Lock):
                self._session.dismiss_menu_for_typing()
                self._hide_all()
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
                py_paths = decoder.decode_pinyin(trace, keys, top_k=6)
                if not py_paths:
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "No valid Pinyin swipe path"}
                py_eng._ensure_session()
                reranked = rerank_pinyin_paths_with_rime(rime, probe_sid, py_paths)
                if reranked is None:
                    return {"ok": False, "language": "pinyin", "candidates": [], "error": "Rime returned no candidates"}
                shown = py_eng.apply_pinyin_swipe(reranked)
                return {
                    "ok": True,
                    "language": "pinyin",
                    "committed": False,
                    "pinyin": reranked.best_pinyin,
                    "paths": [p.text for p in py_paths],
                    "candidates": shown,
                }

            if req_lang == "en":
                if not _sync_english_decoder():
                    return {"ok": False, "language": "en", "candidates": [], "error": "English swipe lexicon is not enabled"}
                en_cands = decoder.decode_english(trace, keys, top_k=10)
                if not en_cands:
                    return {"ok": False, "language": "en", "candidates": [], "error": "No matching English swipe word"}
                words = [c.text for c in en_cands]
                committed = False
                committed_word = words[0]
                if en_eng is not None:
                    committed_word = en_eng.apply_english_swipe(words)
                    committed = bool(committed_word)
                return {
                    "ok": True,
                    "language": "en",
                    "committed": committed,
                    "word": committed_word,
                    "candidates": words,
                }

            return {"ok": False, "candidates": [], "error": f"Unsupported swipe language: {req_lang}"}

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
            py_eng._last_input_was_swipe = True
            py_eng._swipe_override_page0 = None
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
            elif isinstance(target_eng, KeyboardBuddyEnglishEngine):
                target_eng._session.reset()
            target_eng._hide_all()
            target_eng.commit_text(IBus.Text.new_from_string(text))
            return {"ok": True}

        if action == "clear_composition":
            if py_eng is not None and rime is not None:
                if py_eng._session_id:
                    rime.clear_composition(py_eng._session_id)
                py_eng._clear_swipe_flags()
                py_eng._hide_all()
            if en_eng is not None:
                en_eng._session.reset()
                en_eng._hide_all()
            return {"ok": True}

        return {"ok": False, "error": "Unknown IPC action"}

    socket_path = getattr(paths, "ibus_socket_file", paths.data_dir / "run" / "ibus.sock")
    server = IbusControlServer(socket_path)

    def _on_ipc_io(_source, _condition) -> bool:
        return server.accept_and_handle_once(_ipc_handler)

    GLib.io_add_watch(server.fileno(), GLib.IO_IN, _on_ipc_io)

    cfg_bus = bus.get_config()
    if cfg_bus is not None:
        def _on_cfg_changed(_cfg, section: str, name: str, _val) -> None:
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
    try:
        loop.run()
    finally:
        server.close()
        if rime is not None:
            if probe_sid:
                rime.destroy_session(probe_sid)
            rime.finalize()
