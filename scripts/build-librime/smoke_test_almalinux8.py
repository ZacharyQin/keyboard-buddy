#!/usr/bin/env python3
"""Clean AlmaLinux 8 (glibc 2.28) end-to-end librime.so smoke test.

Compatible with /usr/libexec/platform-python (Python 3.6) inside minimal almalinux:8.
Exercises: dlopen -> rime_get_api -> RimeSetup -> RimeInitialize -> deploy
-> RimeSimulateKeySequence("nihao ") -> RimeGetCommit -> Lua 5.4 plugin -> RimeFinalize.
"""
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
import json
import os
import shutil
import sys
import tempfile

RimeSessionId = c_size_t
Bool = c_int


def init_rime_struct(struct_obj):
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


class RimeCommit(Structure):
    _fields_ = [
        ("data_size", c_int),
        ("text", c_char_p),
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
        ("get_context", CFUNCTYPE(Bool, RimeSessionId, c_void_p)),
        ("free_context", CFUNCTYPE(Bool, c_void_p)),
        ("get_status", CFUNCTYPE(Bool, RimeSessionId, c_void_p)),
        ("free_status", CFUNCTYPE(Bool, c_void_p)),
        ("set_option", CFUNCTYPE(None, RimeSessionId, c_char_p, Bool)),
        ("get_option", CFUNCTYPE(Bool, RimeSessionId, c_char_p)),
        ("set_property", CFUNCTYPE(None, RimeSessionId, c_char_p, c_char_p)),
        ("get_property", CFUNCTYPE(Bool, RimeSessionId, c_char_p, POINTER(c_char), c_size_t)),
        ("get_schema_list", CFUNCTYPE(Bool, c_void_p)),
        ("free_schema_list", CFUNCTYPE(None, c_void_p)),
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
    ]


def write_utf8(path, content):
    with open(path, "wb") as fh:
        fh.write(content.encode("utf-8"))


def main():
    runtime_root = sys.argv[1] if len(sys.argv) > 1 else "/runtime"
    so_path = os.path.join(runtime_root, "lib", "librime.so")
    shared_dir = os.path.join(runtime_root, "share", "rime-data")
    if not os.path.isfile(so_path):
        raise SystemExit("Missing librime.so at " + so_path)

    libc_ver = os.confstr("CS_GNU_LIBC_VERSION")
    cdll = ctypes.CDLL(so_path, mode=ctypes.RTLD_GLOBAL)
    get_api = cdll.rime_get_api
    get_api.restype = POINTER(RimeApi)
    api_ptr = get_api()
    if not api_ptr:
        raise SystemExit("rime_get_api() returned NULL")
    api = api_ptr.contents

    ver = (api.get_version() or b"").decode("utf-8")
    if ver != "1.19.0":
        raise SystemExit("Unexpected librime version: " + repr(ver))
    if not api.find_module(b"lua"):
        raise SystemExit("Merged plugin module 'lua' not registered in librime.so")
    if not api.find_module(b"grammar"):
        raise SystemExit("Merged plugin module 'grammar' (octagram) not registered in librime.so")

    user_dir = tempfile.mkdtemp(prefix="kb-alma8-rime-smoke-")
    try:
        write_utf8(
            os.path.join(user_dir, "default.custom.yaml"),
            "patch:\n  schema_list:\n    - schema: smoke_pinyin\n  menu/page_size: 5\n",
        )
        write_utf8(
            os.path.join(user_dir, "smoke_pinyin.schema.yaml"),
            "\n".join([
                "schema:",
                "  schema_id: smoke_pinyin",
                "  name: Smoke Pinyin",
                "  version: '1.0'",
                "switches:",
                "  - name: ascii_mode",
                "    reset: 0",
                "  - name: simplification",
                "    reset: 0",
                "engine:",
                "  processors:",
                "    - ascii_composer",
                "    - speller",
                "    - selector",
                "    - navigator",
                "    - express_editor",
                "  segmentors:",
                "    - ascii_segmentor",
                "    - abc_segmentor",
                "    - punct_segmentor",
                "    - fallback_segmentor",
                "  translators:",
                "    - lua_translator@smoke_lua",
                "    - script_translator",
                "  filters:",
                "    - simplifier",
                "    - uniquifier",
                "speller:",
                "  alphabet: zyxwvutsrqponmlkjihgfedcba",
                "  delimiter: \" '\"",
                "  algebra:",
                "    - abbrev/^([a-z]).+$/$1/",
                "translator:",
                "  dictionary: smoke_pinyin",
                "  prism: smoke_pinyin",
                "simplifier:",
                "  option_name: simplification",
                "  opencc_config: s2t.json",
                "grammar:",
                "  language: nonexistent-wanxiang-gram",
                "",
            ]),
        )
        write_utf8(
            os.path.join(user_dir, "smoke_pinyin.custom.yaml"),
            'patch:\n  grammar/language: ""\n  translator/contextual_suggestions: false\n',
        )
        write_utf8(
            os.path.join(user_dir, "smoke_pinyin.dict.yaml"),
            '---\nname: smoke_pinyin\nversion: "1.0"\nsort: by_weight\n...\n你好\tni hao\t1000\n世界\tshi jie\t900\n',
        )
        write_utf8(
            os.path.join(user_dir, "rime.lua"),
            "\n".join([
                "function smoke_lua(input, seg)",
                "  if input == 'alma' then",
                "    yield(Candidate('lua', seg.start, seg._end, 'AlmaLinux8LuaOK', ''))",
                "  end",
                "end",
                "",
            ]),
        )

        keep = [
            shared_dir.encode("utf-8"),
            user_dir.encode("utf-8"),
            b"Keyboard Buddy",
            b"keyboard-buddy",
            b"0.1.0",
            b"rime.kb-alma8-deploy",
            b"rime.kb-alma8-smoke",
            b"",
        ]

        def make_traits(app_idx):
            tr = RimeTraits()
            init_rime_struct(tr)
            tr.shared_data_dir = keep[0]
            tr.user_data_dir = keep[1]
            tr.distribution_name = keep[2]
            tr.distribution_code_name = keep[3]
            tr.distribution_version = keep[4]
            tr.app_name = keep[app_idx]
            tr.min_log_level = 2
            tr.log_dir = keep[7]
            return tr

        deploy_tr = make_traits(5)
        api.setup(byref(deploy_tr))
        api.initialize(byref(deploy_tr))
        try:
            if api.start_maintenance(1):
                api.join_maintenance_thread()
        finally:
            api.finalize()

        if not os.path.isfile(os.path.join(user_dir, "build", "smoke_pinyin.schema.yaml")):
            raise SystemExit("Rime deploy did not compile build/smoke_pinyin.schema.yaml")

        run_tr = make_traits(6)
        api.initialize(byref(run_tr))
        try:
            sid = api.create_session()
            if not sid:
                raise SystemExit("RimeCreateSession returned 0")
            try:
                if not api.select_schema(sid, b"smoke_pinyin"):
                    raise SystemExit("RimeSelectSchema('smoke_pinyin') failed")

                # 1. Standard Pinyin simulation: "nihao " -> "你好"
                if not api.simulate_key_sequence(sid, b"nihao "):
                    raise SystemExit("RimeSimulateKeySequence('nihao ') returned False")
                commit = RimeCommit()
                init_rime_struct(commit)
                if not api.get_commit(sid, byref(commit)) or not commit.text:
                    raise SystemExit("RimeGetCommit after 'nihao ' returned empty")
                committed_nihao = commit.text.decode("utf-8")
                api.free_commit(byref(commit))
                if committed_nihao != "你好":
                    raise SystemExit("Expected '你好', got " + repr(committed_nihao))

                # 2. OpenCC s2t simplifier + Lua 5.4 translator check: "alma " -> "AlmaLinux8LuaOK"
                api.set_option(sid, b"simplification", 1)
                if not api.simulate_key_sequence(sid, b"alma "):
                    raise SystemExit("RimeSimulateKeySequence('alma ') returned False")
                commit2 = RimeCommit()
                init_rime_struct(commit2)
                if not api.get_commit(sid, byref(commit2)) or not commit2.text:
                    raise SystemExit("RimeGetCommit after 'alma ' returned empty")
                committed_lua = commit2.text.decode("utf-8")
                api.free_commit(byref(commit2))
                if committed_lua != "AlmaLinux8LuaOK":
                    raise SystemExit("Expected 'AlmaLinux8LuaOK', got " + repr(committed_lua))
            finally:
                api.destroy_session(sid)
        finally:
            api.finalize()

        print(json.dumps({
            "ok": True,
            "hostLibc": libc_ver,
            "librimeVersion": ver,
            "modules": ["lua", "grammar"],
            "commitNihao": committed_nihao,
            "commitLua": committed_lua,
        }))
    finally:
        shutil.rmtree(user_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
