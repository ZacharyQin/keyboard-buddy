#!/usr/bin/env python3
"""Thin Python IBus x librime bridge tailored for SteamOS Game Mode OSK."""
from __future__ import annotations

import os
from pathlib import Path
import re
import sys
from typing import Sequence

HERE = Path(__file__).resolve().parent
if (HERE / "py_modules").is_dir() and str(HERE / "py_modules") not in sys.path:
    sys.path.insert(0, str(HERE / "py_modules"))
elif (HERE.parent / "py_modules").is_dir() and str(HERE.parent / "py_modules") not in sys.path:
    sys.path.insert(0, str(HERE.parent / "py_modules"))

from keyboard_buddy.paths import KBPaths, load_state
from keyboard_buddy.ibus_ipc import IbusControlServer
from keyboard_buddy.rime_api import CandidateItem, RimeLibrary

STEAM_OSK_PAGE_SIZE = 5


def compute_steam_lookup_window(
    candidates: Sequence[CandidateItem],
    page_no: int,
    is_last_page: bool,
    highlighted_index: int,
    page_size: int = STEAM_OSK_PAGE_SIZE,
) -> tuple[list[str], int]:
    """Build candidate array & cursor_pos matching Steam OSK module 34665 paging math.

    Steam OSK computes:
      P = floor(cursor_pos / page_size) * page_size
      prevVisible = cursor_pos >= page_size
      nextVisible = vecCandidates.length - P >= page_size
      visibleSlice = vecCandidates.slice(P, P + page_size)
    """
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


def run_ibus_engine(data_dir: Path, ibus_mode: bool = True) -> None:
    import gi

    gi.require_version("IBus", "1.0")
    from gi.repository import GLib, IBus

    paths = KBPaths.resolve(data_dir)
    rime = RimeLibrary(paths.librime_so)
    init_state = load_state(paths)
    active_schema = str(init_state.get("activeSchema") or "rime_ice")
    rime.initialize(paths.shared_data_dir, paths.rime_user_dir)

    # Verify at least one session can be created on startup before claiming bus name
    probe_sid = rime.create_session(schema_id=active_schema)
    rime.destroy_session(probe_sid)

    IBus.init()
    bus = IBus.Bus.new()
    loop = GLib.MainLoop()
    bus.connect("disconnected", lambda *_: loop.quit())

    active_engines: list["KeyboardBuddyEngine"] = []
    focused_engine: "KeyboardBuddyEngine | None" = None

    class KeyboardBuddyEngine(IBus.Engine):
        __gtype_name__ = "KeyboardBuddyRimeEngine"

        def __init__(self, **kwargs):
            super().__init__(**kwargs)
            self._enabled_flag = True
            self._simplified = True
            self._state_mtime_ns = -1
            self._reload_epoch = int(init_state.get("reloadEpoch") or 0)
            self._schema_id = active_schema
            self._session_id = 0
            self._prop_list = IBus.PropList()
            self._simp_prop = self._make_simp_prop()
            self._prop_list.append(self._simp_prop)
            self._sync_state_if_changed()
            active_engines.append(self)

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
            prev = self._session_id
            self._session_id = rime.ensure_session(self._session_id, schema_id=self._schema_id)
            if self._session_id != prev:
                rime.set_simplified(self._session_id, self._simplified)
            return self._session_id

        def _sync_state_if_changed(self) -> None:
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

            if not self._enabled_flag:
                if self._session_id:
                    rime.clear_composition(self._session_id)
                self._hide_all()
                return

            if new_epoch != self._reload_epoch:
                self._reload_epoch = new_epoch
                self._schema_id = new_schema
                self._session_id = 0
                rime.initialize(paths.shared_data_dir, paths.rime_user_dir)
                self._ensure_session()
            elif new_schema != self._schema_id:
                self._schema_id = new_schema
                sid = self._ensure_session()
                rime.select_schema(sid, self._schema_id)
                rime.set_simplified(sid, self._simplified)

        def _hide_all(self) -> None:
            self.hide_preedit_text()
            self.hide_auxiliary_text()
            self.hide_lookup_table()

        def _flush_commit_and_ui(self, sid: int) -> None:
            committed = rime.poll_commit(sid)
            if committed:
                self.commit_text(IBus.Text.new_from_string(committed))

            snap = rime.get_context_snapshot(sid)
            if not snap.is_composing:
                self._hide_all()
                return

            # Keep preedit hidden so Steam OSK renders composition cleanly once in KB.Aux
            # without duplicating (preedit + aux) or injecting raw pinyin into target inputs.
            self.hide_preedit_text()
            if snap.preedit:
                self.update_auxiliary_text(IBus.Text.new_from_string(snap.preedit), True)
            else:
                self.hide_auxiliary_text()

            entries, cursor_pos = compute_steam_lookup_window(
                snap.candidates,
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

        def reset_to_simplified_default(self) -> None:
            self._simplified = True
            if self._session_id:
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
            if self._session_id:
                rime.clear_composition(self._session_id)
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
                active_engines.remove(self)
            except ValueError:
                pass

        def do_focus_out(self) -> None:
            if self._session_id:
                rime.clear_composition(self._session_id)
            self._hide_all()

        def do_reset(self) -> None:
            if self._session_id:
                rime.clear_composition(self._session_id)
            self._hide_all()

        def do_property_activate(self, prop_name: str, prop_state: int) -> None:
            if prop_name == "mode.simp":
                self._simplified = not self._simplified
                sid = self._ensure_session()
                rime.set_simplified(sid, self._simplified)
                self._simp_prop = self._make_simp_prop()
                self._prop_list = IBus.PropList()
                self._prop_list.append(self._simp_prop)
                self.update_property(self._simp_prop)
                if rime.is_composing(sid):
                    self._flush_commit_and_ui(sid)

        def do_candidate_clicked(self, index: int, button: int, state: int) -> None:
            if not self._enabled_flag:
                return
            sid = self._ensure_session()
            if rime.is_composing(sid):
                rime.select_candidate_on_page(sid, int(index) % STEAM_OSK_PAGE_SIZE)
                self._flush_commit_and_ui(sid)

        def do_page_up(self) -> None:
            if not self._enabled_flag:
                return
            sid = self._ensure_session()
            if rime.is_composing(sid):
                rime.change_page(sid, backward=True)
                self._flush_commit_and_ui(sid)

        def do_page_down(self) -> None:
            if not self._enabled_flag:
                return
            sid = self._ensure_session()
            if rime.is_composing(sid):
                rime.change_page(sid, backward=False)
                self._flush_commit_and_ui(sid)

        def do_process_key_event(self, keyval: int, keycode: int, state: int) -> bool:
            if state & IBus.ModifierType.RELEASE_MASK:
                return False

            self._sync_state_if_changed()
            if not self._enabled_flag:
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
                if keyval in (IBus.KEY_Page_Down, IBus.KEY_KP_Page_Down):
                    rime.change_page(sid, backward=False)
                    self._flush_commit_and_ui(sid)
                    return True
                if keyval in (IBus.KEY_Page_Up, IBus.KEY_KP_Page_Up):
                    rime.change_page(sid, backward=True)
                    self._flush_commit_and_ui(sid)
                    return True
                if IBus.KEY_1 <= keyval <= IBus.KEY_5:
                    slot = int(keyval - IBus.KEY_1)
                    handled = rime.select_candidate_on_page(sid, slot)
                    self._flush_commit_and_ui(sid)
                    return handled
                if keyval == IBus.KEY_Escape:
                    rime.clear_composition(sid)
                    self._hide_all()
                    return True
                if keyval in (IBus.KEY_Return, IBus.KEY_KP_Enter):
                    raw_in = rime.api.get_input(sid)
                    raw_txt = raw_in.decode("utf-8", errors="replace") if raw_in else ""
                    rime.clear_composition(sid)
                    self._hide_all()
                    if raw_txt:
                        self.commit_text(IBus.Text.new_from_string(raw_txt))
                    return True

            if not composing:
                if has_mod:
                    return False
                # Only feed letters and printable non-space ASCII when idle
                if not (0x21 <= keyval <= 0x7E):
                    return False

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

    def _ipc_engine() -> "KeyboardBuddyEngine | None":
        if focused_engine is not None and focused_engine in active_engines:
            return focused_engine
        if active_engines:
            return active_engines[-1]
        return None

    def _ipc_handler(request: dict) -> dict:
        action = request.get("action")
        if action == "ping":
            eng = _ipc_engine()
            if eng is not None:
                eng._sync_state_if_changed()
            return {
                "ok": True,
                "enabled": bool(eng is not None and eng._enabled_flag),
                "schema": str(eng._schema_id if eng is not None else active_schema),
                "hasFocusedEngine": focused_engine is not None and focused_engine in active_engines,
            }

        eng = _ipc_engine()
        if action == "set_pinyin":
            pinyin = request.get("pinyin")
            if not isinstance(pinyin, str) or re.fullmatch(r"[a-z']{1,96}", pinyin) is None:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"}
            pinyin = pinyin.strip("'")
            if not pinyin or re.search(r"[a-z]", pinyin) is None:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "Invalid pinyin"}
            if eng is None:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "IBus Rime engine is not active"}
            eng._sync_state_if_changed()
            if not eng._enabled_flag:
                return {"ok": False, "via": "none", "preedit": "", "candidates": [], "error": "IBus Rime engine is not active"}
            sid = eng._ensure_session()
            rime.clear_composition(sid)
            for ch in pinyin:
                rime.process_key(sid, ord(ch), 0)
            eng._flush_commit_and_ui(sid)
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
            if eng is None:
                return {"ok": False, "error": "IBus Rime engine is not active"}
            sid = eng._ensure_session()
            rime.clear_composition(sid)
            eng._hide_all()
            eng.commit_text(IBus.Text.new_from_string(text))
            return {"ok": True}

        if action == "clear_composition":
            if eng is not None:
                if eng._session_id:
                    rime.clear_composition(eng._session_id)
                eng._hide_all()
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
                for eng in list(active_engines):
                    try:
                        eng.reset_to_simplified_default()
                    except Exception:
                        pass

        cfg_bus.connect("value-changed", _on_cfg_changed)

    factory = IBus.Factory.new(bus.get_connection())
    factory.add_engine("pinyin", KeyboardBuddyEngine.__gtype__)
    if ibus_mode:
        bus.request_name("org.freedesktop.IBus.KeyboardBuddy", 0)
    try:
        loop.run()
    finally:
        server.close()
