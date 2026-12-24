"""Decky Loader RPC facade for Keyboard Buddy."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import shutil
from typing import Any

from .appearance import (
    get_appearance_state,
    import_wallpaper,
    read_wallpaper_data,
    remove_wallpaper,
    update_appearance_config,
)
from .bundles import (
    download_and_install_bundle,
    get_bundle_statuses,
    import_local_bundle,
    list_installed_bundle_licenses,
    load_english_swipe_lexicon,
    remove_bundle,
)
from .custom_phrase import delete_phrase, list_phrases, upsert_phrase
from .ibus_ipc import is_ibus_socket_ready, send_ibus_command
from .ibus_service import (
    desired_ibus_engines,
    query_ibus_status,
    reconcile_ibus_deployment,
    remove_dropin,
    sync_ibus_assets,
)
from .paths import KBPaths, load_state, run_as_target_user, save_state
from .repos import (
    assemble_rime_workspace,
    download_repo,
    list_catalog_with_status,
    load_recommended_repos,
    remove_repo,
    run_rime_deploy_subprocess,
)
from .runtime import (
    download_and_install_runtime,
    get_runtime_status,
    install_runtime_archive,
    remove_runtime,
)
from .swipe_decoder import SwipeDecoder
from .swipe_trace_recorder import (
    clear_recorded_traces,
    get_trace_recording_stats,
    record_swipe_trace,
)
from .swipe_lexicon import get_pinyin_phrase_skeletons, get_pinyin_swipe_entries
from .trigger_monitor import NeptuneTriggerMonitor
from .version import __version__ as PLUGIN_VERSION


class Plugin:
    def __init__(self, plugin_dir: Path | None = None, data_dir: Path | None = None):
        self._plugin_dir: Path = plugin_dir or Path(__file__).resolve().parents[2]
        self._data_dir_override: Path | None = data_dir
        self._task: dict[str, Any] = {
            "status": "idle",
            "phase": "",
            "message": "",
            "progress": 0,
        }
        self._bg_lock: asyncio.Lock | None = None
        self._bg_lock_loop: asyncio.AbstractEventLoop | None = None
        self._fallback_decoder: SwipeDecoder | None = None
        self._trigger_monitor = NeptuneTriggerMonitor(self._emit_soft_trigger)

    def _lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._bg_lock is None or self._bg_lock_loop is not loop:
            self._bg_lock = asyncio.Lock()
            self._bg_lock_loop = loop
        return self._bg_lock

    def _paths(self) -> KBPaths:
        return KBPaths.resolve(self._data_dir_override)

    def _set_task(self, status: str, phase: str = "", message: str = "", progress: int = 0) -> None:
        self._task = {
            "status": status,
            "phase": phase,
            "message": message,
            "progress": max(0, min(100, int(progress))),
        }

    async def _reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> None:
        engines = desired_ibus_engines(paths)
        if self._data_dir_override is not None:
            sync_ibus_assets(self._plugin_dir, paths, engine_names=engines)
            return
        need_restart = force_restart or (bool(engines) and not is_ibus_socket_ready(paths.ibus_socket_file))
        await asyncio.to_thread(reconcile_ibus_deployment, self._plugin_dir, paths, need_restart)

    async def _main(self) -> None:
        try:
            import decky  # type: ignore

            self._plugin_dir = Path(decky.DECKY_PLUGIN_DIR)
        except Exception:
            pass
        paths = self._paths()
        if not (paths.bundles_dir / "swipe-ctc-encoder" / "libkb_swipe_ctc.so").is_file():
            asyncio.create_task(asyncio.to_thread(get_pinyin_phrase_skeletons, paths))
        await self._reconcile_ibus(paths, force_restart=False)

    async def _unload(self) -> None:
        self._trigger_monitor.close()

    def _swipe_state(self, paths: KBPaths, state: dict[str, Any], bundles: list[dict[str, Any]]) -> dict[str, Any]:
        installed = any(item.get("id") == "swipe-en-lexicon" and item.get("installed") for item in bundles)
        enabled_bundles = {str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)}
        try:
            _version, pinyin_entries = get_pinyin_swipe_entries(paths)
        except Exception:
            pinyin_entries = []
        trace_stats = get_trace_recording_stats(paths)
        return {
            "enabled": bool(state.get("swipeEnabled", False)),
            "touchEnabled": bool(state.get("swipeTouchEnabled", True)),
            "padsEnabled": bool(state.get("swipePadsEnabled", False)),
            "trailEnabled": bool(state.get("swipeTrailEnabled", True)),
            "enLexiconInstalled": installed,
            "enLexiconEnabled": "swipe-en-lexicon" in enabled_bundles,
            "pinyinLexiconReady": bool(pinyin_entries),
            "pinyinSpellingsCount": len(pinyin_entries),
            "ipcSocketReady": is_ibus_socket_ready(paths.ibus_socket_file),
            "traceRecordingEnabled": bool(state.get("swipeTraceRecordingEnabled", False)),
            "traceCount": int(trace_stats["count"]),
            "traceMaxCount": int(trace_stats["maxCount"]),
            "traceCapReached": bool(trace_stats["capReached"]),
            "traceBytes": int(trace_stats["bytes"]),
            "traceFilePath": str(trace_stats["filePath"]),
        }

    async def get_state(self) -> dict[str, Any]:
        paths = self._paths()
        st = load_state(paths)
        rt = get_runtime_status(self._plugin_dir, paths)
        repos = list_catalog_with_status(self._plugin_dir, paths)
        try:
            ibus_st = await asyncio.to_thread(query_ibus_status, paths)
        except Exception:
            ibus_st = {
                "dropinInstalled": paths.systemd_dropin_file.is_file(),
                "serviceActive": False,
                "launcherReady": paths.ibus_launcher.is_file(),
            }
        try:
            bundles = get_bundle_statuses(self._plugin_dir, paths)
        except Exception:
            bundles = []
        deployed = (paths.rime_user_dir / "build" / "default.yaml").is_file()
        phrases = list_phrases(paths)
        app_state = get_appearance_state(paths, st)
        self._trigger_monitor.set_threshold_pct(app_state.get("trackpadTriggerSoftPullPct", 35))
        return {
            "enabled": bool(st.get("enabled", False)),
            "activeRepoId": st.get("activeRepoId"),
            "activeSchema": st.get("activeSchema") or "rime_ice",
            "enabledAddons": st.get("enabledAddons") or [],
            "cdnBaseUrl": rt["cdnBaseUrl"],
            "deployed": deployed,
            "runtime": rt,
            "ibus": ibus_st,
            "repositories": repos,
            "phraseCount": len(phrases),
            "task": dict(self._task),
            "bundles": bundles,
            "swipe": self._swipe_state(paths, st, bundles),
            "appearance": app_state,
        }

    async def set_cdn_base_url(self, cdn_base_url: str) -> dict[str, Any]:
        paths = self._paths()
        save_state(paths, {"cdnBaseUrl": (cdn_base_url or "").strip()})
        return await self.get_state()

    async def set_swipe_config(
        self,
        enabled: bool,
        touch_enabled: bool = True,
        pads_enabled: bool = False,
        trail_enabled: bool = True,
        en_lexicon_enabled: bool = True,
        trace_recording_enabled: bool | None = None,
    ) -> dict[str, Any]:
        paths = self._paths()
        state = load_state(paths)
        enabled_bundles = [item for item in (state.get("enabledBundles") or []) if isinstance(item, str)]
        enabled_bundles = list(dict.fromkeys(enabled_bundles))
        if en_lexicon_enabled and "swipe-en-lexicon" not in enabled_bundles:
            enabled_bundles.append("swipe-en-lexicon")
        if not en_lexicon_enabled:
            enabled_bundles = [item for item in enabled_bundles if item != "swipe-en-lexicon"]
        updates: dict[str, Any] = {
            "swipeEnabled": bool(enabled),
            "swipeTouchEnabled": bool(touch_enabled),
            "swipePadsEnabled": bool(pads_enabled),
            "swipeTrailEnabled": bool(trail_enabled),
            "enabledBundles": enabled_bundles,
        }
        if trace_recording_enabled is not None:
            updates["swipeTraceRecordingEnabled"] = bool(trace_recording_enabled)
        save_state(paths, updates)
        if trace_recording_enabled is False and is_ibus_socket_ready(paths.ibus_socket_file):
            await asyncio.to_thread(send_ibus_command, paths.ibus_socket_file, {"action": "clear_trace_state"})
        await self._reconcile_ibus(paths, force_restart=False)
        return await self.get_state()

    async def set_swipe_trace_recording(self, enabled: bool) -> dict[str, Any]:
        paths = self._paths()
        want = bool(enabled)
        save_state(paths, {"swipeTraceRecordingEnabled": want})
        if not want and is_ibus_socket_ready(paths.ibus_socket_file):
            await asyncio.to_thread(send_ibus_command, paths.ibus_socket_file, {"action": "clear_trace_state"})
        return await self.get_state()

    async def clear_swipe_traces(self) -> dict[str, Any]:
        paths = self._paths()
        await asyncio.to_thread(clear_recorded_traces, paths)
        if is_ibus_socket_ready(paths.ibus_socket_file):
            await asyncio.to_thread(send_ibus_command, paths.ibus_socket_file, {"action": "clear_trace_state"})
        return await self.get_state()

    def _enable_bundle_flag(self, paths: KBPaths, bundle_id: str) -> None:
        state = load_state(paths)
        enabled_bundles = [str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)]
        if bundle_id not in enabled_bundles:
            enabled_bundles.append(bundle_id)
            save_state(paths, {"enabledBundles": enabled_bundles})

    async def install_bundle(self, bundle_id: str, custom_url: str = "", custom_sha256: str = "") -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            self._set_task("running", "downloading", f"正在安装可选词库 {bundle_id}...", 5)

            def _progress(done: int, total: int) -> None:
                pct = int(done * 90 / total) if total > 0 else 50
                self._set_task("running", "downloading", f"正在下载可选词库 ({done // 1024} KiB)...", pct)

            try:
                await asyncio.to_thread(
                    download_and_install_bundle,
                    self._plugin_dir,
                    paths,
                    bundle_id,
                    custom_url.strip(),
                    custom_sha256.strip(),
                    _progress,
                )
                self._enable_bundle_flag(paths, bundle_id)
                await self._reconcile_ibus(paths, force_restart=False)
                self._set_task("idle", "done", "可选词库安装完成", 100)
            except Exception as exc:
                self._set_task("error", "error", str(exc), 0)
                raise
        return await self.get_state()

    async def import_local_bundle(self, bundle_id: str, archive_path: str) -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            self._set_task("running", "verifying", "正在校验并导入本地可选词库...", 40)
            try:
                await asyncio.to_thread(import_local_bundle, self._plugin_dir, paths, bundle_id, Path(archive_path.strip()))
                self._enable_bundle_flag(paths, bundle_id)
                await self._reconcile_ibus(paths, force_restart=False)
                self._set_task("idle", "done", "本地可选词库导入完成", 100)
            except Exception as exc:
                self._set_task("error", "error", str(exc), 0)
                raise
        return await self.get_state()

    async def remove_bundle(self, bundle_id: str) -> dict[str, Any]:
        paths = self._paths()
        await asyncio.to_thread(remove_bundle, paths, bundle_id)
        state = load_state(paths)
        enabled_bundles = [item for item in (state.get("enabledBundles") or []) if item != bundle_id]
        save_state(paths, {"enabledBundles": enabled_bundles})
        await self._reconcile_ibus(paths, force_restart=False)
        return await self.get_state()

    async def get_swipe_lexicon(self, language: str) -> dict[str, Any]:
        lang = str(language or "").strip().lower()
        if lang == "en":
            paths = self._paths()
            st = load_state(paths)
            enabled_bundles = {str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)}
            if "swipe-en-lexicon" not in enabled_bundles:
                return {"language": "en", "ready": False, "version": "", "entries": []}
            version, entries = load_english_swipe_lexicon(paths)
            return {"language": "en", "ready": bool(entries), "version": version, "entries": entries}
        if lang == "pinyin":
            version, entries = await asyncio.to_thread(get_pinyin_swipe_entries, self._paths())
            return {"language": "pinyin", "ready": bool(entries), "version": version, "entries": entries}
        raise ValueError("language must be en or pinyin")

    def _local_decode_fallback(
        self,
        paths: KBPaths,
        lang: str,
        trace: dict[str, Any],
        keys: list[dict[str, Any]],
    ) -> dict[str, Any]:
        if self._fallback_decoder is None:
            self._fallback_decoder = SwipeDecoder.for_paths(paths)
        dec = self._fallback_decoder
        if lang == "en":
            st = load_state(paths)
            enabled_bundles = {str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)}
            if "swipe-en-lexicon" not in enabled_bundles:
                return {"ok": False, "via": "none", "language": "en", "committed": False, "candidates": [], "error": "English swipe lexicon is disabled"}
            ver, entries = load_english_swipe_lexicon(paths)
            if not entries:
                return {"ok": False, "via": "none", "language": "en", "committed": False, "candidates": [], "error": "English swipe lexicon is not installed"}
            dec.set_english_lexicon(ver or "v1", entries)
            cands = dec.decode_english(trace, keys, top_k=8)
            words = [c.text for c in cands]
            if not words:
                record_swipe_trace(
                    paths,
                    language="en",
                    trace=trace,
                    keys=keys,
                    candidates=[],
                    accept_via="unmatched",
                )
                return {"ok": False, "via": "none", "language": "en", "committed": False, "candidates": [], "error": "No matching English swipe word"}
            record_swipe_trace(
                paths,
                language="en",
                trace=trace,
                keys=keys,
                candidates=words,
                accepted_word=words[0],
                accepted_skeleton=words[0].lower(),
                accepted_slot=0,
                accept_via="local_fallback",
            )
            return {
                "ok": True,
                "via": "local",
                "language": "en",
                "committed": False,
                "word": words[0],
                "candidates": words,
            }
        if lang == "pinyin":
            try:
                if not (dec.has_native_ptrie and dec.set_mandarin_dict_sources(paths)):
                    ver_zh, phrases_zh, bigrams_zh = get_pinyin_phrase_skeletons(paths)
                    dec.set_mandarin_lexicon(ver_zh, phrases_zh, bigrams_zh)
            except Exception:
                pass
            cands = dec.decode_pinyin(trace, keys, top_k=6)
            paths_list = [c.text for c in cands]
            if not paths_list:
                record_swipe_trace(
                    paths,
                    language="pinyin",
                    trace=trace,
                    keys=keys,
                    candidates=[],
                    decoded_pinyin="",
                    decoded_paths=[],
                    accept_via="unmatched",
                )
                return {"ok": False, "via": "none", "language": "pinyin", "committed": False, "candidates": [], "error": "No valid Pinyin swipe path"}
            record_swipe_trace(
                paths,
                language="pinyin",
                trace=trace,
                keys=keys,
                candidates=[],
                decoded_pinyin=paths_list[0],
                decoded_paths=paths_list,
                accept_via="local_fallback",
            )
            return {
                "ok": True,
                "via": "local",
                "language": "pinyin",
                "committed": False,
                "pinyin": paths_list[0],
                "paths": paths_list,
                "candidates": [],
            }
        return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Unsupported language"}

    async def swipe_decode_trace(
        self,
        language: str,
        trace: dict[str, Any],
        keys: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Decode one swipe gesture via the active IBus engine (with local fallback)."""
        paths = self._paths()
        lang = str(language or "auto").strip().lower()
        if not isinstance(trace, dict) or not isinstance(keys, list):
            return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Invalid trace"}

        if is_ibus_socket_ready(paths.ibus_socket_file):
            res = await asyncio.to_thread(
                send_ibus_command,
                paths.ibus_socket_file,
                {"action": "decode_swipe", "language": lang, "trace": trace, "keys": keys},
            )
            if res.get("ok"):
                return {
                    "ok": True,
                    "via": "ipc",
                    "language": str(res.get("language") or lang),
                    "committed": bool(res.get("committed", False)),
                    "word": str(res.get("word") or ""),
                    "pinyin": str(res.get("pinyin") or ""),
                    "paths": [str(x) for x in (res.get("paths") or [])],
                    "candidates": [str(x) for x in (res.get("candidates") or [])],
                }
            # If IPC engine is up and explicitly rejected (e.g. no match), only fallback when English engine wasn't registered yet
            err_msg = str(res.get("error") or "")
            if not res.get("transportError") and "not active" not in err_msg:
                return {
                    "ok": False,
                    "via": "ipc",
                    "language": str(res.get("language") or lang),
                    "committed": False,
                    "candidates": [],
                    **({"error": err_msg} if err_msg else {}),
                }

        return await asyncio.to_thread(self._local_decode_fallback, paths, "en" if lang == "auto" else lang, trace, keys)

    async def preview_swipe_decode(
        self,
        language: str,
        trace: dict[str, Any],
        keys: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Pure read-only swipe decode for Appearance Studio preview (no active focus needed, no trace writes)."""
        paths = self._paths()
        lang = "en" if str(language or "pinyin").strip().lower() == "en" else "pinyin"
        if not isinstance(trace, dict) or not isinstance(keys, list):
            return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Invalid trace"}

        if is_ibus_socket_ready(paths.ibus_socket_file):
            res = await asyncio.to_thread(
                send_ibus_command,
                paths.ibus_socket_file,
                {"action": "preview_swipe", "language": lang, "trace": trace, "keys": keys},
            )
            if res.get("ok") and res.get("candidates"):
                return {
                    "ok": True,
                    "via": "ipc",
                    "language": lang,
                    "committed": False,
                    "word": str(res.get("word") or res["candidates"][0]),
                    "pinyin": str(res.get("pinyin") or ""),
                    "paths": [str(x) for x in (res.get("paths") or [])],
                    "candidates": [str(x) for x in (res.get("candidates") or [])],
                }

        def _decode_local() -> tuple[list[tuple[str, float, bool]], list[str]]:
            if self._fallback_decoder is None:
                self._fallback_decoder = SwipeDecoder.for_paths(paths)
            dec = self._fallback_decoder
            if lang == "en":
                ver, entries = load_english_swipe_lexicon(paths)
                if not entries:
                    return [], []
                dec.set_english_lexicon(ver or "v1", entries)
                return [], [c.text for c in dec.decode_english(trace, keys, top_k=5)]
            try:
                if not (dec.has_native_ptrie and dec.set_mandarin_dict_sources(paths)):
                    ver_zh, phrases_zh, bigrams_zh = get_pinyin_phrase_skeletons(paths)
                    dec.set_mandarin_lexicon(ver_zh, phrases_zh, bigrams_zh)
            except Exception:
                pass
            cands = dec.decode_pinyin(trace, keys, top_k=6)
            scored = [(c.text.strip("'"), float(c.cost), bool(dec.is_known_phrase(c.text.strip("'")))) for c in cands if c.text.strip("'")]
            return scored, []

        py_scored, en_items = await asyncio.to_thread(_decode_local)
        if lang == "en":
            if not en_items:
                return {"ok": False, "via": "local", "language": "en", "committed": False, "candidates": []}
            return {"ok": True, "via": "local", "language": "en", "committed": False, "word": en_items[0], "candidates": en_items[:5]}

        if not py_scored or not paths.librime_so.is_file() or not (paths.rime_user_dir / "build" / "default.yaml").is_file():
            return {"ok": False, "via": "local", "language": "pinyin", "committed": False, "candidates": []}

        st = load_state(paths)
        schema = str(st.get("activeSchema") or "rime_ice")
        rerank_script = "\n".join([
            "import json, sys",
            "from pathlib import Path",
            f"sys.path.insert(0, {str(self._plugin_dir / 'py_modules')!r})",
            "from keyboard_buddy.rime_api import RimeLibrary",
            f"items = {py_scored!r}",
            f"lib = RimeLibrary(Path({str(paths.librime_so)!r}))",
            f"lib.initialize(Path({str(paths.shared_data_dir)!r}), Path({str(paths.rime_user_dir)!r}))",
            f"sid = lib.create_session({schema!r})",
            "lib.set_simplified(sid, True)",
            "ev = []",
            "for code, cost, is_known in items[:6]:",
            "    lib.clear_composition(sid)",
            "    if not lib.set_input(sid, code): continue",
            "    snap = lib.get_context_snapshot(sid)",
            "    words = [c.text for c in snap.candidates[:8] if c.text]",
            "    if not words: continue",
            "    n_syl = max(1, len([p for p in code.split(chr(39)) if p]))",
            "    top_cjk = sum(1 for ch in words[0] if '\u4e00' <= ch <= '\u9fff')",
            "    best_cjk = max((sum(1 for ch in w if '\u4e00' <= ch <= '\u9fff') for w in words[:5]), default=0)",
            "    if n_syl >= 2:",
            "        if (not words[0].isascii()) and top_cjk >= n_syl:",
            "            bonus = (0.72 + 0.12 * min(3, n_syl - 2)) if is_known else (0.18 if n_syl >= 3 else 0.26)",
            "        elif best_cjk >= n_syl: bonus = 0.32",
            "        else: bonus = -0.52 * max(1, n_syl - max(top_cjk, 1))",
            "    else: bonus = 0.30 if ((not words[0].isascii()) and top_cjk >= 1) else 0.0",
            "    ev.append((cost - bonus, cost, code, snap.preedit, words))",
            "lib.destroy_session(sid)",
            "lib.finalize()",
            "ev.sort(key=lambda x: (x[0], x[1]))",
            "out = {'ok': False, 'candidates': []}",
            "if ev:", 
            "    bf, _, bcode, bpre, bwords = ev[0]",
            "    cands = [bwords[0]]; seen = {bwords[0]}; alt = 0",
            "    for f, _, _, _, ws in ev[1:]:",
            "        if alt >= 3 or (f - bf) > 1.85: continue",
            "        if ws[0] not in seen and ws[0] not in bwords[:2]: cands.append(ws[0]); seen.add(ws[0]); alt += 1",
            "    for w in bwords[1:]:",
            "        if len(cands) >= 5: break",
            "        if w not in seen: cands.append(w); seen.add(w)",
            "    out = {'ok': True, 'pinyin': bpre or bcode.replace(chr(39), ' '), 'candidates': cands[:5], 'word': cands[0]}",
            "print(json.dumps(out, ensure_ascii=False))",
        ])
        res = await asyncio.to_thread(
            run_as_target_user, [shutil.which("python3") or "/usr/bin/python3", "-c", rerank_script], paths.user, None, 15.0
        )
        lines = [ln for ln in (res.stdout or "").splitlines() if ln.strip().startswith("{")]
        parsed = json.loads(lines[-1]) if (res.returncode == 0 and lines) else {}
        cands_list = [str(x) for x in (parsed.get("candidates") or [])]
        if not parsed.get("ok") or not cands_list:
            return {"ok": False, "via": "local", "language": "pinyin", "committed": False, "candidates": []}
        return {
            "ok": True,
            "via": "local",
            "language": "pinyin",
            "committed": False,
            "word": cands_list[0],
            "pinyin": str(parsed.get("pinyin") or ""),
            "paths": [x[0] for x in py_scored],
            "candidates": cands_list[:5],
        }

    async def swipe_inject_pinyin(self, pinyin: str) -> dict[str, Any]:
        result = await asyncio.to_thread(send_ibus_command, self._paths().ibus_socket_file, {"action": "set_pinyin", "pinyin": pinyin})
        return {
            "ok": bool(result.get("ok", False)),
            "via": str(result.get("via") or "none"),
            "preedit": str(result.get("preedit") or ""),
            "candidates": [str(item) for item in (result.get("candidates") or [])],
            **({"error": str(result["error"])} if result.get("error") else {}),
        }

    async def ibus_commit_text(self, text: str) -> dict[str, Any]:
        result = await asyncio.to_thread(send_ibus_command, self._paths().ibus_socket_file, {"action": "commit_text", "text": text})
        output = {"ok": bool(result.get("ok", False))}
        if result.get("error"):
            output["error"] = str(result["error"])
        return output

    async def ibus_clear_composition(self) -> dict[str, Any]:
        result = await asyncio.to_thread(send_ibus_command, self._paths().ibus_socket_file, {"action": "clear_composition"})
        output = {"ok": bool(result.get("ok", False))}
        if result.get("error"):
            output["error"] = str(result["error"])
        return output

    async def set_enabled(self, enabled: bool) -> dict[str, Any]:
        paths = self._paths()
        want = bool(enabled)
        if want:
            if not paths.librime_so.is_file():
                raise ValueError("请先下载或导入 librime 运行时")
            if not (paths.rime_user_dir / "build" / "default.yaml").is_file():
                raise ValueError("请先安装并部署至少一个 Rime 词库方案（推荐雾凇拼音）")
            save_state(paths, {"enabled": True})
            await self._reconcile_ibus(paths, force_restart=True)
        else:
            save_state(paths, {"enabled": False})
            await self._reconcile_ibus(paths, force_restart=True)
        return await self.get_state()

    async def install_runtime(self, custom_url: str = "", custom_sha256: str = "") -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            self._set_task("running", "downloading", "正在下载并校验 librime 运行时...", 5)

            def _progress(done: int, total: int) -> None:
                pct = int(done * 90 / total) if total > 0 else 50
                self._set_task("running", "downloading", f"正在下载 librime 运行时 ({done // 1024} KiB)...", pct)

            try:
                await asyncio.to_thread(
                    download_and_install_runtime,
                    self._plugin_dir,
                    paths,
                    custom_url.strip() or None,
                    _progress,
                    custom_sha256.strip() or None,
                )
                self._set_task("idle", "done", "librime 运行时安装完成", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def import_local_runtime(self, archive_path: str) -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            self._set_task("running", "verifying", "正在校验并导入本地 librime 运行时...", 40)
            try:
                rt = get_runtime_status(self._plugin_dir, paths)
                await asyncio.to_thread(
                    install_runtime_archive,
                    Path(archive_path.strip()),
                    paths,
                    rt.get("expectedSha256") or "",
                    rt.get("expectedVersion") or "local",
                )
                self._set_task("idle", "done", "本地 librime 运行时导入完成", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def remove_runtime_bundle(self) -> dict[str, Any]:
        paths = self._paths()
        st = load_state(paths)
        if st.get("enabled"):
            save_state(paths, {"enabled": False})
            await self._reconcile_ibus(paths, force_restart=True)
        await asyncio.to_thread(remove_runtime, paths)
        return await self.get_state()

    async def install_and_activate_repo(self, repo_id: str) -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            catalog = {r["id"]: r for r in load_recommended_repos(self._plugin_dir)}
            if repo_id not in catalog:
                raise ValueError(f"未知词库方案：{repo_id}")
            meta = catalog[repo_id]
            self._set_task("running", "downloading", f"正在拉取 {meta['name']}...", 10)

            def _progress(done: int, total: int) -> None:
                pct = 10 + (int(done * 45 / total) if total > 0 else 25)
                self._set_task("running", "downloading", f"正在下载 {meta['name']} ({done // 1024} KiB)...", pct)

            try:
                await asyncio.to_thread(download_repo, self._plugin_dir, paths, repo_id, None, _progress)
                st = load_state(paths)
                if meta["kind"] == "schema-pack":
                    save_state(
                        paths,
                        {
                            "activeRepoId": repo_id,
                            "activeSchema": meta.get("defaultSchema") or "rime_ice",
                        },
                    )
                else:
                    addons = list(dict.fromkeys([*(st.get("enabledAddons") or []), repo_id]))
                    save_state(paths, {"enabledAddons": addons})

                st_now = load_state(paths)
                if st_now.get("activeRepoId") and paths.librime_so.is_file():
                    self._set_task("running", "deploying", f"正在编译部署 Rime 词库（{meta['name']}）...", 70)
                    await asyncio.to_thread(assemble_rime_workspace, self._plugin_dir, paths)
                    await asyncio.to_thread(run_rime_deploy_subprocess, self._plugin_dir, paths)
                self._set_task("idle", "done", f"{meta['name']} 已就绪", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def activate_repo(self, repo_id: str, enabled: bool = True) -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            catalog = {r["id"]: r for r in load_recommended_repos(self._plugin_dir)}
            if repo_id not in catalog:
                raise ValueError(f"未知词库方案：{repo_id}")
            meta = catalog[repo_id]
            st = load_state(paths)
            if meta["kind"] == "schema-pack":
                save_state(
                    paths,
                    {
                        "activeRepoId": repo_id,
                        "activeSchema": meta.get("defaultSchema") or "rime_ice",
                    },
                )
            else:
                cur = [a for a in (st.get("enabledAddons") or []) if a != repo_id]
                if enabled:
                    cur.append(repo_id)
                save_state(paths, {"enabledAddons": cur})

            if load_state(paths).get("activeRepoId") and paths.librime_so.is_file():
                self._set_task("running", "deploying", "正在重新部署 Rime 方案...", 60)
                try:
                    await asyncio.to_thread(assemble_rime_workspace, self._plugin_dir, paths)
                    await asyncio.to_thread(run_rime_deploy_subprocess, self._plugin_dir, paths)
                    self._set_task("idle", "done", "Rime 方案已切换生效", 100)
                except Exception as e:
                    self._set_task("error", "error", str(e), 0)
                    raise
        return await self.get_state()

    async def uninstall_repo(self, repo_id: str) -> dict[str, Any]:
        paths = self._paths()
        await asyncio.to_thread(remove_repo, self._plugin_dir, paths, repo_id)
        return await self.get_state()

    async def redeploy_rime(self) -> dict[str, Any]:
        async with self._lock():
            paths = self._paths()
            self._set_task("running", "deploying", "正在重新编译部署 Rime 工作区...", 50)
            try:
                await asyncio.to_thread(assemble_rime_workspace, self._plugin_dir, paths)
                await asyncio.to_thread(run_rime_deploy_subprocess, self._plugin_dir, paths)
                self._set_task("idle", "done", "Rime 重新部署完成", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def get_custom_phrases(self) -> list[dict[str, Any]]:
        return list_phrases(self._paths())

    async def save_custom_phrase(self, word: str, code: str, weight: int = 100000) -> list[dict[str, Any]]:
        paths = self._paths()
        items = upsert_phrase(paths, word, code, weight)
        st = load_state(paths)
        save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})
        return items

    async def remove_custom_phrase(self, word: str, code: str) -> list[dict[str, Any]]:
        paths = self._paths()
        items = delete_phrase(paths, word, code)
        st = load_state(paths)
        save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})
        return items

    async def preview_candidates(self, pinyin: str, traditional: bool = False) -> dict[str, Any]:
        paths = self._paths()
        clean = "".join(ch for ch in (pinyin or "").strip().lower() if 0x21 <= ord(ch) <= 0x7E)[:48]
        if not clean:
            return {"input": "", "preedit": "", "candidates": []}
        if is_ibus_socket_ready(paths.ibus_socket_file):
            ipc_res = await asyncio.to_thread(
                send_ibus_command,
                paths.ibus_socket_file,
                {"action": "preview_pinyin", "pinyin": clean, "traditional": bool(traditional)},
            )
            if ipc_res.get("ok"):
                return {
                    "input": clean,
                    "preedit": str(ipc_res.get("preedit") or ""),
                    "candidates": [str(x) for x in (ipc_res.get("candidates") or [])],
                }
        if not paths.librime_so.is_file() or not (paths.rime_user_dir / "build" / "default.yaml").is_file():
            raise ValueError("运行时或 Rime 方案尚未部署就绪")

        st = load_state(paths)
        schema = str(st.get("activeSchema") or "rime_ice")
        script = "\n".join([
            "import json, sys",
            "from pathlib import Path",
            f"sys.path.insert(0, {str(self._plugin_dir / 'py_modules')!r})",
            "from keyboard_buddy.rime_api import RimeLibrary",
            f"lib = RimeLibrary(Path({str(paths.librime_so)!r}))",
            f"lib.initialize(Path({str(paths.shared_data_dir)!r}), Path({str(paths.rime_user_dir)!r}))",
            f"sid = lib.create_session({schema!r})",
            f"lib.set_simplified(sid, {not bool(traditional)!r})",
            f"lib.set_input(sid, {clean!r})",
            "snap = lib.get_context_snapshot(sid)",
            "pre = snap.preedit",
            "cands = []",
            "for _ in range(3):",
            "    cands.extend([c.text for c in snap.candidates if c.text and c.text not in cands])",
            "    if snap.is_last_page or len(cands) >= 15 or not lib.change_page(sid, False):",
            "        break",
            "    snap = lib.get_context_snapshot(sid)",
            f"out = {{'input': {clean!r}, 'preedit': pre, 'candidates': cands[:15]}}",
            "lib.destroy_session(sid)",
            "lib.finalize()",
            "print(json.dumps(out, ensure_ascii=False))",
        ])
        res = await asyncio.to_thread(
            run_as_target_user, [shutil.which("python3") or "/usr/bin/python3", "-c", script], paths.user, None, 15.0
        )
        if res.returncode != 0:
            raise RuntimeError((res.stderr or res.stdout or "试打查询失败").strip()[-300:])
        lines = [ln for ln in res.stdout.splitlines() if ln.strip().startswith("{")]
        return json.loads(lines[-1]) if lines else {"input": clean, "preedit": "", "candidates": []}

    async def get_licenses(self) -> dict[str, Any]:
        paths = self._paths()
        repos = load_recommended_repos(self._plugin_dir)
        runtime_files: list[dict[str, str]] = []
        if paths.licenses_dir.is_dir():
            for fp in sorted(paths.licenses_dir.iterdir()):
                if fp.is_file():
                    runtime_files.append(
                        {
                            "name": fp.name,
                            "excerpt": fp.read_text(encoding="utf-8", errors="replace")[:2400],
                        }
                    )
        runtime_files.extend(list_installed_bundle_licenses(paths))
        plugin_notices: list[dict[str, str]] = []
        notices_path = self._plugin_dir / "dist" / "notices.json"
        if notices_path.is_file():
            try:
                raw_notices = json.loads(notices_path.read_text(encoding="utf-8"))
                for entry in raw_notices.get("entries", []):
                    docs = entry.get("documents") or []
                    combined = "\n\n".join(
                        f"[{d.get('title', 'LICENSE')}]\n{d.get('text', '')}".strip()
                        for d in docs
                        if d.get("text")
                    )
                    plugin_notices.append(
                        {
                            "id": str(entry.get("id") or entry.get("name") or ""),
                            "name": str(entry.get("name") or ""),
                            "version": str(entry.get("version") or ""),
                            "license": str(entry.get("license") or ""),
                            "source": str(entry.get("source") or ""),
                            "text": combined[:4000],
                        }
                    )
            except Exception:
                plugin_notices = []
        if not plugin_notices:
            lic = self._plugin_dir / "LICENSE"
            if lic.is_file():
                plugin_notices.append(
                    {
                        "id": "project",
                        "name": "Keyboard Buddy",
                        "version": PLUGIN_VERSION,
                        "license": "BSD-3-Clause",
                        "source": "https://github.com/ZacharyQin/keyboard-buddy",
                        "text": lic.read_text(encoding="utf-8", errors="replace")[:4000],
                    }
                )
        return {
            "pluginNotices": plugin_notices,
            "repositories": [
                {
                    "id": r["id"],
                    "name": r["name"],
                    "license": r["license"],
                    "url": r["url"],
                }
                for r in repos
            ],
            "runtimeFiles": runtime_files,
        }

    async def _emit_soft_trigger(self, side: str, is_down: bool) -> None:
        try:
            import decky  # type: ignore[import-not-found]

            await decky.emit("kb_soft_trigger", side, bool(is_down))
        except Exception:
            pass

    async def set_trigger_watch(self, active: bool, threshold_pct: int | None = None) -> dict[str, Any]:
        eff_pct = threshold_pct
        if eff_pct is None:
            app = get_appearance_state(self._paths())
            eff_pct = int(app.get("trackpadTriggerSoftPullPct", 35))
        return self._trigger_monitor.set_watch(bool(active), eff_pct)

    async def set_appearance_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        paths = self._paths()
        updated = await asyncio.to_thread(update_appearance_config, paths, patch if isinstance(patch, dict) else {})
        self._trigger_monitor.set_threshold_pct(updated.get("trackpadTriggerSoftPullPct", 35))
        return await self.get_state()

    async def import_keyboard_wallpaper(self, source_path: str) -> dict[str, Any]:
        paths = self._paths()
        await asyncio.to_thread(import_wallpaper, paths, source_path)
        return await self.get_state()

    async def remove_keyboard_wallpaper(self, wallpaper_id: str) -> dict[str, Any]:
        paths = self._paths()
        await asyncio.to_thread(remove_wallpaper, paths, wallpaper_id)
        return await self.get_state()

    async def get_keyboard_wallpaper_data(self, wallpaper_id: str) -> dict[str, Any]:
        paths = self._paths()
        return await asyncio.to_thread(read_wallpaper_data, paths, wallpaper_id)
