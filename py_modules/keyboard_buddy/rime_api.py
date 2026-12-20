"""Thin ctypes binding to librime 1.x C API (rime_get_api)."""
from __future__ import annotations

import ctypes
from ctypes import (
    CFUNCTYPE,
    POINTER,
    Structure,
    byref,
    c_char,
    c_char_p,
    c_double,
    c_int,
    c_size_t,
    c_void_p,
    sizeof,
)
from dataclasses import dataclass
from pathlib import Path

from .version import __version__

RimeSessionId = c_size_t
Bool = c_int


def init_rime_struct(struct_obj: Structure) -> None:
    struct_obj.data_size = sizeof(type(struct_obj)) - sizeof(c_int)


class RimeTraits(Structure):
    _fields_ = [
        ("data_size", c_int),
        ("shared_data_dir", c_char_p),
        ("user_data_dir", c_char_p),
        ("distribution_name", c_char_p),
        ("distribution_code_name", c_char_p),
        ("distribution_version", c_char_p),
        ("app_name", c_char_p),
        ("modules", POINTER(c_char_p)),
        ("min_log_level", c_int),
        ("log_dir", c_char_p),
        ("prebuilt_data_dir", c_char_p),
        ("staging_dir", c_char_p),
    ]


class RimeComposition(Structure):
    _fields_ = [
        ("length", c_int),
        ("cursor_pos", c_int),
        ("sel_start", c_int),
        ("sel_end", c_int),
        ("preedit", c_char_p),
    ]


class RimeCandidate(Structure):
    _fields_ = [
        ("text", c_char_p),
        ("comment", c_char_p),
        ("reserved", c_void_p),
    ]


class RimeMenu(Structure):
    _fields_ = [
        ("page_size", c_int),
        ("page_no", c_int),
        ("is_last_page", Bool),
        ("highlighted_candidate_index", c_int),
        ("num_candidates", c_int),
        ("candidates", POINTER(RimeCandidate)),
        ("select_keys", c_char_p),
    ]


class RimeCommit(Structure):
    _fields_ = [
        ("data_size", c_int),
        ("text", c_char_p),
    ]


class RimeContext(Structure):
    _fields_ = [
        ("data_size", c_int),
        ("composition", RimeComposition),
        ("menu", RimeMenu),
        ("commit_text_preview", c_char_p),
        ("select_labels", POINTER(c_char_p)),
    ]


class RimeStatus(Structure):
    _fields_ = [
        ("data_size", c_int),
        ("schema_id", c_char_p),
        ("schema_name", c_char_p),
        ("is_disabled", Bool),
        ("is_composing", Bool),
        ("is_ascii_mode", Bool),
        ("is_full_shape", Bool),
        ("is_simplified", Bool),
        ("is_traditional", Bool),
        ("is_ascii_punct", Bool),
    ]


class RimeSchemaListItem(Structure):
    _fields_ = [
        ("schema_id", c_char_p),
        ("name", c_char_p),
        ("reserved", c_void_p),
    ]


class RimeSchemaList(Structure):
    _fields_ = [
        ("size", c_size_t),
        ("list", POINTER(RimeSchemaListItem)),
    ]


class RimeStringSlice(Structure):
    _fields_ = [
        ("str", c_char_p),
        ("length", c_size_t),
    ]


RimeNotificationHandler = CFUNCTYPE(None, c_void_p, RimeSessionId, c_char_p, c_char_p)


class RimeApi(Structure):
    _fields_ = [
        ("data_size", c_int),
        ("setup", CFUNCTYPE(None, POINTER(RimeTraits))),
        ("set_notification_handler", CFUNCTYPE(None, RimeNotificationHandler, c_void_p)),
        ("initialize", CFUNCTYPE(None, POINTER(RimeTraits))),
        ("finalize", CFUNCTYPE(None)),
        ("start_maintenance", CFUNCTYPE(Bool, Bool)),
        ("is_maintenance_mode", CFUNCTYPE(Bool)),
        ("join_maintenance_thread", CFUNCTYPE(None)),
        ("deployer_initialize", CFUNCTYPE(None, POINTER(RimeTraits))),
        ("prebuild", CFUNCTYPE(Bool)),
        ("deploy", CFUNCTYPE(Bool)),
        ("deploy_schema", CFUNCTYPE(Bool, c_char_p)),
        ("deploy_config_file", CFUNCTYPE(Bool, c_char_p, c_char_p)),
        ("sync_user_data", CFUNCTYPE(Bool)),
        ("create_session", CFUNCTYPE(RimeSessionId)),
        ("find_session", CFUNCTYPE(Bool, RimeSessionId)),
        ("destroy_session", CFUNCTYPE(Bool, RimeSessionId)),
        ("cleanup_stale_sessions", CFUNCTYPE(None)),
        ("cleanup_all_sessions", CFUNCTYPE(None)),
        ("process_key", CFUNCTYPE(Bool, RimeSessionId, c_int, c_int)),
        ("commit_composition", CFUNCTYPE(Bool, RimeSessionId)),
        ("clear_composition", CFUNCTYPE(None, RimeSessionId)),
        ("get_commit", CFUNCTYPE(Bool, RimeSessionId, POINTER(RimeCommit))),
        ("free_commit", CFUNCTYPE(Bool, POINTER(RimeCommit))),
        ("get_context", CFUNCTYPE(Bool, RimeSessionId, POINTER(RimeContext))),
        ("free_context", CFUNCTYPE(Bool, POINTER(RimeContext))),
        ("get_status", CFUNCTYPE(Bool, RimeSessionId, POINTER(RimeStatus))),
        ("free_status", CFUNCTYPE(Bool, POINTER(RimeStatus))),
        ("set_option", CFUNCTYPE(None, RimeSessionId, c_char_p, Bool)),
        ("get_option", CFUNCTYPE(Bool, RimeSessionId, c_char_p)),
        ("set_property", CFUNCTYPE(None, RimeSessionId, c_char_p, c_char_p)),
        ("get_property", CFUNCTYPE(Bool, RimeSessionId, c_char_p, POINTER(c_char), c_size_t)),
        ("get_schema_list", CFUNCTYPE(Bool, POINTER(RimeSchemaList))),
        ("free_schema_list", CFUNCTYPE(None, POINTER(RimeSchemaList))),
        ("get_current_schema", CFUNCTYPE(Bool, RimeSessionId, POINTER(c_char), c_size_t)),
        ("select_schema", CFUNCTYPE(Bool, RimeSessionId, c_char_p)),
        ("schema_open", CFUNCTYPE(Bool, c_char_p, c_void_p)),
        ("config_open", CFUNCTYPE(Bool, c_char_p, c_void_p)),
        ("config_close", CFUNCTYPE(Bool, c_void_p)),
        ("config_get_bool", CFUNCTYPE(Bool, c_void_p, c_char_p, POINTER(Bool))),
        ("config_get_int", CFUNCTYPE(Bool, c_void_p, c_char_p, POINTER(c_int))),
        ("config_get_double", CFUNCTYPE(Bool, c_void_p, c_char_p, POINTER(c_double))),
        ("config_get_string", CFUNCTYPE(Bool, c_void_p, c_char_p, POINTER(c_char), c_size_t)),
        ("config_get_cstring", CFUNCTYPE(c_char_p, c_void_p, c_char_p)),
        ("config_update_signature", CFUNCTYPE(Bool, c_void_p, c_char_p)),
        ("config_begin_map", CFUNCTYPE(Bool, c_void_p, c_void_p, c_char_p)),
        ("config_next", CFUNCTYPE(Bool, c_void_p)),
        ("config_end", CFUNCTYPE(None, c_void_p)),
        ("simulate_key_sequence", CFUNCTYPE(Bool, RimeSessionId, c_char_p)),
        ("register_module", CFUNCTYPE(Bool, c_void_p)),
        ("find_module", CFUNCTYPE(c_void_p, c_char_p)),
        ("run_task", CFUNCTYPE(Bool, c_char_p)),
        ("get_shared_data_dir", CFUNCTYPE(c_char_p)),
        ("get_user_data_dir", CFUNCTYPE(c_char_p)),
        ("get_sync_dir", CFUNCTYPE(c_char_p)),
        ("get_user_id", CFUNCTYPE(c_char_p)),
        ("get_user_data_sync_dir", CFUNCTYPE(None, POINTER(c_char), c_size_t)),
        ("config_init", CFUNCTYPE(Bool, c_void_p)),
        ("config_load_string", CFUNCTYPE(Bool, c_void_p, c_char_p)),
        ("config_set_bool", CFUNCTYPE(Bool, c_void_p, c_char_p, Bool)),
        ("config_set_int", CFUNCTYPE(Bool, c_void_p, c_char_p, c_int)),
        ("config_set_double", CFUNCTYPE(Bool, c_void_p, c_char_p, c_double)),
        ("config_set_string", CFUNCTYPE(Bool, c_void_p, c_char_p, c_char_p)),
        ("config_get_item", CFUNCTYPE(Bool, c_void_p, c_char_p, c_void_p)),
        ("config_set_item", CFUNCTYPE(Bool, c_void_p, c_char_p, c_void_p)),
        ("config_clear", CFUNCTYPE(Bool, c_void_p, c_char_p)),
        ("config_create_list", CFUNCTYPE(Bool, c_void_p, c_char_p)),
        ("config_create_map", CFUNCTYPE(Bool, c_void_p, c_char_p)),
        ("config_list_size", CFUNCTYPE(c_size_t, c_void_p, c_char_p)),
        ("config_begin_list", CFUNCTYPE(Bool, c_void_p, c_void_p, c_char_p)),
        ("get_input", CFUNCTYPE(c_char_p, RimeSessionId)),
        ("get_caret_pos", CFUNCTYPE(c_size_t, RimeSessionId)),
        ("select_candidate", CFUNCTYPE(Bool, RimeSessionId, c_size_t)),
        ("get_version", CFUNCTYPE(c_char_p)),
        ("set_caret_pos", CFUNCTYPE(None, RimeSessionId, c_size_t)),
        ("select_candidate_on_current_page", CFUNCTYPE(Bool, RimeSessionId, c_size_t)),
        ("candidate_list_begin", CFUNCTYPE(Bool, RimeSessionId, c_void_p)),
        ("candidate_list_next", CFUNCTYPE(Bool, c_void_p)),
        ("candidate_list_end", CFUNCTYPE(None, c_void_p)),
        ("user_config_open", CFUNCTYPE(Bool, c_char_p, c_void_p)),
        ("candidate_list_from_index", CFUNCTYPE(Bool, RimeSessionId, c_void_p, c_int)),
        ("get_prebuilt_data_dir", CFUNCTYPE(c_char_p)),
        ("get_staging_dir", CFUNCTYPE(c_char_p)),
        ("commit_proto", CFUNCTYPE(None, RimeSessionId, c_void_p)),
        ("context_proto", CFUNCTYPE(None, RimeSessionId, c_void_p)),
        ("status_proto", CFUNCTYPE(None, RimeSessionId, c_void_p)),
        ("get_state_label", CFUNCTYPE(c_char_p, RimeSessionId, c_char_p, Bool)),
        ("delete_candidate", CFUNCTYPE(Bool, RimeSessionId, c_size_t)),
        ("delete_candidate_on_current_page", CFUNCTYPE(Bool, RimeSessionId, c_size_t)),
        ("get_state_label_abbreviated", CFUNCTYPE(RimeStringSlice, RimeSessionId, c_char_p, Bool, Bool)),
        ("set_input", CFUNCTYPE(Bool, RimeSessionId, c_char_p)),
        ("get_shared_data_dir_s", CFUNCTYPE(None, POINTER(c_char), c_size_t)),
        ("get_user_data_dir_s", CFUNCTYPE(None, POINTER(c_char), c_size_t)),
        ("get_prebuilt_data_dir_s", CFUNCTYPE(None, POINTER(c_char), c_size_t)),
        ("get_staging_dir_s", CFUNCTYPE(None, POINTER(c_char), c_size_t)),
        ("get_sync_dir_s", CFUNCTYPE(None, POINTER(c_char), c_size_t)),
        ("highlight_candidate", CFUNCTYPE(Bool, RimeSessionId, c_size_t)),
        ("highlight_candidate_on_current_page", CFUNCTYPE(Bool, RimeSessionId, c_size_t)),
        ("change_page", CFUNCTYPE(Bool, RimeSessionId, Bool)),
    ]


@dataclass(frozen=True)
class CandidateItem:
    text: str
    comment: str = ""


@dataclass(frozen=True)
class ContextSnapshot:
    is_composing: bool
    preedit: str
    cursor_pos: int
    page_size: int
    page_no: int
    is_last_page: bool
    highlighted_index: int
    candidates: list[CandidateItem]


class RimeLibrary:
    """Process-scoped librime wrapper."""

    _setup_called: bool = False

    def __init__(self, librime_so: Path | str):
        self.so_path = Path(librime_so)
        self._cdll = ctypes.CDLL(str(self.so_path), mode=ctypes.RTLD_GLOBAL)
        get_api = self._cdll.rime_get_api
        get_api.restype = POINTER(RimeApi)
        api_ptr = get_api()
        if not api_ptr:
            raise RuntimeError("rime_get_api() returned NULL")
        self.api = api_ptr.contents
        self._keepalive: list[bytes] = []
        self._initialized = False

    def version(self) -> str:
        raw = self.api.get_version()
        return raw.decode("utf-8", errors="replace") if raw else ""

    def has_module(self, name: str) -> bool:
        return bool(self.api.find_module(name.encode("utf-8")))

    def _build_traits(
        self,
        shared_data_dir: Path,
        user_data_dir: Path,
        app_name: str = "rime.keyboard-buddy",
        min_log_level: int = 2,
    ) -> RimeTraits:
        shared_data_dir.mkdir(parents=True, exist_ok=True)
        user_data_dir.mkdir(parents=True, exist_ok=True)
        keep = [
            str(shared_data_dir).encode("utf-8"),
            str(user_data_dir).encode("utf-8"),
            b"Keyboard Buddy",
            b"keyboard-buddy",
            __version__.encode("ascii"),
            app_name.encode("utf-8"),
            b"",
        ]
        self._keepalive = keep
        traits = RimeTraits()
        init_rime_struct(traits)
        traits.shared_data_dir = keep[0]
        traits.user_data_dir = keep[1]
        traits.distribution_name = keep[2]
        traits.distribution_code_name = keep[3]
        traits.distribution_version = keep[4]
        traits.app_name = keep[5]
        traits.min_log_level = min_log_level
        traits.log_dir = keep[6]  # "" -> stderr only, avoids filling /tmp with glog files
        return traits

    def initialize(
        self,
        shared_data_dir: Path,
        user_data_dir: Path,
        app_name: str = "rime.keyboard-buddy",
    ) -> None:
        if self._initialized:
            self.finalize()
        traits = self._build_traits(shared_data_dir, user_data_dir, app_name=app_name)
        if not RimeLibrary._setup_called:
            self.api.setup(byref(traits))
            RimeLibrary._setup_called = True
        self.api.initialize(byref(traits))
        self._initialized = True

    def deploy(self, shared_data_dir: Path, user_data_dir: Path) -> bool:
        """Run full Rime workspace maintenance/compilation."""
        self.initialize(shared_data_dir, user_data_dir, app_name="rime.keyboard-buddy-deploy")
        try:
            started = bool(self.api.start_maintenance(1))
            if started:
                self.api.join_maintenance_thread()
            return (user_data_dir / "build" / "default.yaml").is_file()
        finally:
            self.finalize()

    def finalize(self) -> None:
        if self._initialized:
            self.api.finalize()
            self._initialized = False

    def create_session(self, schema_id: str | None = None) -> int:
        sid = int(self.api.create_session())
        if not sid:
            raise RuntimeError("Rime create_session() returned 0")
        if schema_id:
            self.select_schema(sid, schema_id)
        return sid

    def ensure_session(self, session_id: int, schema_id: str | None = None) -> int:
        if session_id and bool(self.api.find_session(session_id)):
            return session_id
        return self.create_session(schema_id=schema_id)

    def destroy_session(self, session_id: int) -> None:
        if session_id and bool(self.api.find_session(session_id)):
            self.api.destroy_session(session_id)

    def select_schema(self, session_id: int, schema_id: str) -> bool:
        return bool(self.api.select_schema(session_id, schema_id.encode("utf-8")))

    def current_schema(self, session_id: int) -> str:
        buf = ctypes.create_string_buffer(128)
        if bool(self.api.get_current_schema(session_id, buf, sizeof(buf))):
            return buf.value.decode("utf-8", errors="replace")
        return ""

    def list_schemas(self) -> list[tuple[str, str]]:
        sl = RimeSchemaList()
        if not bool(self.api.get_schema_list(byref(sl))):
            return []
        try:
            out: list[tuple[str, str]] = []
            for i in range(sl.size):
                item = sl.list[i]
                sid = item.schema_id.decode("utf-8", errors="replace") if item.schema_id else ""
                name = item.name.decode("utf-8", errors="replace") if item.name else sid
                if sid:
                    out.append((sid, name))
            return out
        finally:
            self.api.free_schema_list(byref(sl))

    def set_simplified(self, session_id: int, simplified: bool) -> None:
        trad_flag = 0 if simplified else 1
        simp_flag = 1 if simplified else 0
        for opt in (b"traditionalization", b"zh_trad", b"s2t"):
            if int(bool(self.api.get_option(session_id, opt))) != trad_flag:
                self.api.set_option(session_id, opt, trad_flag)
        if int(bool(self.api.get_option(session_id, b"simplification"))) != simp_flag:
            self.api.set_option(session_id, b"simplification", simp_flag)

    def process_key(self, session_id: int, keyval: int, mask: int = 0) -> bool:
        return bool(self.api.process_key(session_id, int(keyval), int(mask)))

    def set_input(self, session_id: int, input_code: str) -> bool:
        return bool(self.api.set_input(session_id, input_code.encode("utf-8")))

    def get_input(self, session_id: int) -> str:
        raw = self.api.get_input(session_id)
        return raw.decode("utf-8", errors="replace") if raw else ""

    def select_candidate_on_page(self, session_id: int, index: int) -> bool:
        return bool(self.api.select_candidate_on_current_page(session_id, int(index)))

    def change_page(self, session_id: int, backward: bool) -> bool:
        return bool(self.api.change_page(session_id, 1 if backward else 0))

    def clear_composition(self, session_id: int) -> None:
        self.api.clear_composition(session_id)

    def commit_composition(self, session_id: int) -> bool:
        return bool(self.api.commit_composition(session_id))

    def poll_commit(self, session_id: int) -> str | None:
        commit = RimeCommit()
        init_rime_struct(commit)
        if not bool(self.api.get_commit(session_id, byref(commit))):
            return None
        try:
            return commit.text.decode("utf-8", errors="replace") if commit.text else None
        finally:
            self.api.free_commit(byref(commit))

    def is_composing(self, session_id: int) -> bool:
        st = RimeStatus()
        init_rime_struct(st)
        if not bool(self.api.get_status(session_id, byref(st))):
            return False
        try:
            return bool(st.is_composing)
        finally:
            self.api.free_status(byref(st))

    def get_context_snapshot(self, session_id: int) -> ContextSnapshot:
        ctx = RimeContext()
        init_rime_struct(ctx)
        if not bool(self.api.get_context(session_id, byref(ctx))):
            return ContextSnapshot(False, "", 0, 5, 0, True, 0, [])
        try:
            comp = ctx.composition
            menu = ctx.menu
            preedit = comp.preedit.decode("utf-8", errors="replace") if comp.preedit else ""
            cands: list[CandidateItem] = []
            for i in range(menu.num_candidates):
                c = menu.candidates[i]
                text = c.text.decode("utf-8", errors="replace") if c.text else ""
                comment = c.comment.decode("utf-8", errors="replace") if c.comment else ""
                cands.append(CandidateItem(text=text, comment=comment))
            is_comp = bool(comp.length > 0 or menu.num_candidates > 0)
            return ContextSnapshot(
                is_composing=is_comp,
                preedit=preedit,
                cursor_pos=int(comp.cursor_pos),
                page_size=int(menu.page_size or 5),
                page_no=int(menu.page_no),
                is_last_page=bool(menu.is_last_page),
                highlighted_index=int(menu.highlighted_candidate_index),
                candidates=cands,
            )
        finally:
            self.api.free_context(byref(ctx))
