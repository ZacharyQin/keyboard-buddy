"""Ultra-thin single-threaded asyncio Decky RPC host for Keyboard Buddy."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import struct
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable, TypeVar

from .ibus_ipc import async_send_ibus_command, is_ibus_socket_ready
from .ibus_service import (
    async_query_ibus_status,
    async_reconcile_ibus_deployment,
    desired_ibus_engines,
    sync_ibus_assets,
)
from .paths import KBPaths, async_run_as_target_user, atomic_write_json, clean_subprocess_env, load_state, save_state
from .version import __version__ as PLUGIN_VERSION

_MAX_TRACE_RECORDS = 5000
_MAX_TRACE_BYTES = 20 * 1024 * 1024


async def _run_ephemeral_worker(fn: Callable[..., Any], *args: Any) -> Any:
    """Run rare blocking archive/network work in a 1-thread pool that immediately exits afterward."""
    from concurrent.futures import ThreadPoolExecutor

    loop = asyncio.get_running_loop()
    with ThreadPoolExecutor(max_workers=1, thread_name_prefix="kb-task") as pool:
        return await loop.run_in_executor(pool, fn, *args)


def _read_ptrie_cached_count(paths: KBPaths) -> int:
    """Read indexed node count from pinyin-ptrie-v5.bin 64-byte header without loading dictionaries."""
    for bin_path in (paths.ptrie_cache_file, paths.cache_dir / "pinyin-ptrie-v4.bin"):
        if not bin_path.is_file():
            continue
        try:
            with bin_path.open("rb") as fh:
                head = fh.read(1100)
            if len(head) >= 24 and head[:4] == b"KBPT":
                sig_len = struct.unpack_from("<I", head, 8)[0]
                meta_off = 12 + sig_len
                if meta_off + 12 <= len(head):
                    _n_syls, n_nodes, _n_edges = struct.unpack_from("<III", head, meta_off)
                    if n_nodes > 0:
                        return min(12000, int(n_nodes))
        except OSError:
            pass
    if (paths.rime_user_dir / "build" / "default.yaml").is_file() or any(paths.repos_dir.glob("**/*.dict.yaml")):
        return 12000
    return 413


def _fast_trace_stats(paths: KBPaths) -> dict[str, Any]:
    """Read JSONL line & byte count directly without importing swipe_trace_recorder or swipe_decoder."""
    tf = paths.swipe_traces_file
    count = 0
    size_bytes = 0
    if tf.is_file() and not tf.is_symlink():
        try:
            size_bytes = tf.stat().st_size
            with tf.open("rb") as fh:
                for line in fh:
                    if line.strip():
                        count += 1
        except OSError:
            count, size_bytes = 0, 0
    return {
        "count": count,
        "maxCount": _MAX_TRACE_RECORDS,
        "bytes": size_bytes,
        "maxBytes": _MAX_TRACE_BYTES,
        "capReached": count >= _MAX_TRACE_RECORDS or size_bytes >= _MAX_TRACE_BYTES,
        "filePath": str(tf),
    }



_VALID_VOICE_MODES = ("local", "online")
_VALID_VOICE_PROVIDERS = ("openai_compat", "elevenlabs")
_VALID_VOICE_HOLD_KEYS = ("SwitchKeys_Layout", "SwitchKeys_Steam", "off")
_VALID_VOICE_SHORTCUTS = ("both", "l1_r1", "r3", "off")


def _mask_api_key(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if len(s) <= 6:
        return "••••••"
    return f"{s[:3]}••••{s[-4:]}"


def _read_voice_secret_preview(paths: KBPaths) -> tuple[bool, str]:
    sf = paths.voice_secret_file
    if not sf.is_file() or sf.is_symlink():
        return False, ""
    try:
        obj = json.loads(sf.read_text(encoding="utf-8"))
        key = str(obj.get("apiKey") or "").strip() if isinstance(obj, dict) else ""
        return bool(key), _mask_api_key(key)
    except Exception:
        return False, ""



def _fast_voice_dev_stats(paths: KBPaths) -> tuple[int, int]:
    vdir = paths.voice_dev_traces_dir
    if not vdir.is_dir() or vdir.is_symlink():
        return 0, 0
    count = 0
    total_bytes = 0
    try:
        for ent in vdir.iterdir():
            if ent.is_file() and not ent.is_symlink():
                total_bytes += ent.stat().st_size
                if ent.suffix == ".wav":
                    count += 1
    except OSError:
        return 0, 0
    return count, total_bytes


def _normalize_voice_state(paths: KBPaths, state: dict[str, Any]) -> dict[str, Any]:
    raw = state.get("voice")
    v = raw if isinstance(raw, dict) else {}
    raw_provider = str(v.get("provider") or "openai_compat").strip()
    provider = "elevenlabs" if raw_provider == "elevenlabs" else "openai_compat"
    if provider == "elevenlabs":
        def_url, def_model = "https://api.elevenlabs.io/v1", "scribe_v2"
    else:
        def_url, def_model = "https://api.openai.com/v1", "gpt-4o-mini-transcribe"

    base_url = str(v.get("baseUrl") or "").strip() or def_url
    model = str(v.get("model") or "").strip() or def_model
    language = str(v.get("language") or "").strip()[:16]
    hold_key = str(v.get("holdKey") or "SwitchKeys_Layout").strip()
    if hold_key not in _VALID_VOICE_HOLD_KEYS:
        hold_key = "SwitchKeys_Layout"
    shortcut = str(v.get("physicalShortcut") or "both").strip()
    if shortcut not in _VALID_VOICE_SHORTCUTS:
        shortcut = "both"

    try:
        raw_opacity = int(v.get("waveformOpacityPct", 38))
    except (TypeError, ValueError):
        raw_opacity = 38
    waveform_opacity_pct = max(10, min(100, raw_opacity))

    from .bundles import is_voice_offline_bundle_ready

    has_key, preview = _read_voice_secret_preview(paths)
    rec_count, rec_bytes = _fast_voice_dev_stats(paths)
    offline_installed = is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline")
    raw_mode = str(v.get("mode") or "").strip()
    if raw_mode in _VALID_VOICE_MODES:
        mode = raw_mode
    elif offline_installed:
        mode = "local"
    elif has_key:
        mode = "online"
    else:
        mode = "local"
    return {
        "enabled": bool(v.get("enabled", True)),
        "mode": mode,
        "offlineInstalled": offline_installed,
        "provider": provider,
        "baseUrl": base_url,
        "model": model,
        "language": language,
        "holdKey": hold_key,
        "physicalShortcut": shortcut,
        "waveformEnabled": bool(v.get("waveformEnabled", True)),
        "waveformOpacityPct": waveform_opacity_pct,
        "spaceCursorEnabled": bool(v.get("spaceCursorEnabled", True)),
        "hasApiKey": has_key,
        "apiKeyPreview": preview,
        "devRecordingEnabled": bool(v.get("devRecordingEnabled", False)),
        "devRecordingCount": rec_count,
        "devRecordingBytes": rec_bytes,
        "devRecordingDir": str(paths.voice_dev_traces_dir),
    }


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
        self._fallback_decoder: Any = None
        self._fallback_trigger: Any = None
        self._daemon_proc: asyncio.subprocess.Process | None = None
        self._event_task: asyncio.Task[None] | None = None
        self._stopping: bool = False

    def _lock(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if self._bg_lock is None or self._bg_lock_loop is not loop:
            self._bg_lock = asyncio.Lock()
            self._bg_lock_loop = loop
        return self._bg_lock

    def _paths(self) -> KBPaths:
        return KBPaths.resolve(self._data_dir_override)

    def _core_binary_path(self) -> Path:
        for cand in (
            self._plugin_dir / "bin" / "keyboard-buddy-core",
            self._plugin_dir / "ibus" / "keyboard-buddy-core",
            self._paths().ibus_core_binary,
        ):
            if cand.is_file():
                return cand
        return self._plugin_dir / "bin" / "keyboard-buddy-core"

    def _set_task(self, status: str, phase: str = "", message: str = "", progress: int = 0) -> None:
        self._task = {
            "status": status,
            "phase": phase,
            "message": message,
            "progress": max(0, min(100, int(progress))),
        }

    async def _ensure_core_daemon(self, paths: KBPaths) -> bool:
        sock = paths.ibus_socket_file
        if is_ibus_socket_ready(sock):
            self._ensure_event_subscriber()
            return True
        if self._data_dir_override is not None and not os.environ.get("KB_RUNTIME_SOCK_DIR"):
            return False
        core_bin = self._core_binary_path()
        if not core_bin.is_file() or not os.access(core_bin, os.X_OK):
            return False
        if self._daemon_proc is not None and self._daemon_proc.returncode is None:
            for _ in range(10):
                if is_ibus_socket_ready(sock):
                    self._ensure_event_subscriber()
                    return True
                await asyncio.sleep(0.025)
            ok = is_ibus_socket_ready(sock)
            if ok:
                self._ensure_event_subscriber()
            return ok

        extra_env: dict[str, str] = {
            "KB_DATA_DIR": str(paths.data_dir),
            "KB_IBUS_SOCKET": str(sock),
            "HOME": str(paths.user.home),
        }
        run_dir = Path(f"/run/user/{paths.user.uid}")
        if run_dir.is_dir():
            extra_env.setdefault("XDG_RUNTIME_DIR", str(run_dir))
            extra_env.setdefault("PIPEWIRE_RUNTIME_DIR", str(run_dir))
            if (run_dir / "pulse").is_dir():
                extra_env.setdefault("PULSE_RUNTIME_PATH", str(run_dir / "pulse"))
        env = clean_subprocess_env(extra_env)
        priv_kwargs: dict[str, Any] = {}
        if os.geteuid() == 0 and paths.user.uid > 0:
            priv_kwargs["user"] = paths.user.uid
            priv_kwargs["group"] = paths.user.gid
        try:
            self._daemon_proc = await asyncio.create_subprocess_exec(
                str(core_bin),
                "--daemon",
                "--data-dir",
                str(paths.data_dir),
                env=env,
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.DEVNULL,
                **priv_kwargs,
            )
        except OSError:
            return False

        for _ in range(18):
            if is_ibus_socket_ready(sock):
                self._ensure_event_subscriber()
                return True
            if self._daemon_proc.returncode is not None:
                break
            await asyncio.sleep(0.025)
        ok = is_ibus_socket_ready(sock)
        if ok:
            self._ensure_event_subscriber()
        return ok

    def _ensure_event_subscriber(self) -> None:
        if self._stopping:
            return
        if self._event_task is not None and not self._event_task.done():
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._event_task = loop.create_task(self._event_subscriber_loop())

    async def _event_subscriber_loop(self) -> None:
        while not self._stopping:
            paths = self._paths()
            sock = paths.ibus_socket_file
            if not sock.exists():
                await asyncio.sleep(0.4)
                continue
            writer: asyncio.StreamWriter | None = None
            try:
                reader, writer = await asyncio.open_unix_connection(str(sock))
                writer.write(b'{"action":"subscribe_events"}\n')
                await writer.drain()
                ack_line = await asyncio.wait_for(reader.readline(), timeout=2.0)
                if not ack_line:
                    await asyncio.sleep(0.3)
                    continue
                while not self._stopping:
                    raw = await reader.readline()
                    if not raw:
                        break
                    try:
                        evt = json.loads(raw.decode("utf-8"))
                    except Exception:
                        continue
                    if evt.get("event") == "soft_trigger":
                        side = str(evt.get("side") or "right")
                        is_down = bool(evt.get("isDown", False))
                        await self._emit_soft_trigger(side, is_down)
                    elif evt.get("event") == "voice_state":
                        await self._emit_voice_state(evt)
            except asyncio.CancelledError:
                break
            except Exception:
                await asyncio.sleep(0.3)
            finally:
                if writer is not None:
                    try:
                        writer.close()
                        await writer.wait_closed()
                    except Exception:
                        pass

    async def _notify_core_reload(self, paths: KBPaths) -> None:
        if is_ibus_socket_ready(paths.ibus_socket_file):
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "reload_state"}, 1.5)

    async def _pause_core_before_rime_deploy(self, paths: KBPaths) -> None:
        if is_ibus_socket_ready(paths.ibus_socket_file):
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "shutdown"}, 1.5)
            await asyncio.sleep(0.05)

    async def _reconcile_ibus(self, paths: KBPaths, force_restart: bool = False) -> None:
        engines = desired_ibus_engines(paths)
        if self._data_dir_override is not None:
            sync_ibus_assets(self._plugin_dir, paths, engine_names=engines)
            return
        need_restart = force_restart or (bool(engines) and not is_ibus_socket_ready(paths.ibus_socket_file))
        await async_reconcile_ibus_deployment(self._plugin_dir, paths, need_restart)
        await self._ensure_core_daemon(paths)
        await self._notify_core_reload(paths)

    async def _main(self) -> None:
        self._stopping = False
        try:
            import decky  # type: ignore

            self._plugin_dir = Path(decky.DECKY_PLUGIN_DIR)
        except Exception:
            pass
        paths = self._paths()
        await self._reconcile_ibus(paths, force_restart=False)

    async def _unload(self) -> None:
        self._stopping = True
        if self._event_task is not None:
            self._event_task.cancel()
            self._event_task = None
        if self._fallback_trigger is not None:
            self._fallback_trigger.close()
            self._fallback_trigger = None
        proc = self._daemon_proc
        self._daemon_proc = None
        if proc is not None and proc.returncode is None:
            paths = self._paths()
            if is_ibus_socket_ready(paths.ibus_socket_file):
                await async_send_ibus_command(paths.ibus_socket_file, {"action": "shutdown"}, 0.8)
            try:
                proc.terminate()
            except OSError:
                pass

    async def _swipe_state(self, paths: KBPaths, state: dict[str, Any], bundles: list[dict[str, Any]]) -> dict[str, Any]:
        installed = any(item.get("id") == "swipe-en-lexicon" and item.get("installed") for item in bundles)
        enabled_bundles = {str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)}
        spellings_count = _read_ptrie_cached_count(paths)
        sock_ready = is_ibus_socket_ready(paths.ibus_socket_file)
        trace_stats: dict[str, Any] | None = None
        if sock_ready:
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "flush_traces"}, timeout=0.6)
            ipc_st = await async_send_ibus_command(paths.ibus_socket_file, {"action": "trace_stats"}, timeout=0.6)
            if ipc_st.get("ok") and "count" in ipc_st:
                trace_stats = ipc_st
        if trace_stats is None:
            trace_stats = _fast_trace_stats(paths)
        return {
            "enabled": bool(state.get("swipeEnabled", False)),
            "touchEnabled": bool(state.get("swipeTouchEnabled", True)),
            "padsEnabled": bool(state.get("swipePadsEnabled", False)),
            "trailEnabled": bool(state.get("swipeTrailEnabled", True)),
            "enLexiconInstalled": installed,
            "enLexiconEnabled": "swipe-en-lexicon" in enabled_bundles,
            "pinyinLexiconReady": spellings_count > 0,
            "pinyinSpellingsCount": spellings_count,
            "ipcSocketReady": sock_ready,
            "traceRecordingEnabled": bool(state.get("swipeTraceRecordingEnabled", False)),
            "traceCount": int(trace_stats["count"]),
            "traceMaxCount": int(trace_stats["maxCount"]),
            "traceCapReached": bool(trace_stats["capReached"]),
            "traceBytes": int(trace_stats["bytes"]),
            "traceFilePath": str(trace_stats["filePath"]),
        }

    async def get_state(self) -> dict[str, Any]:
        from .appearance import get_appearance_state
        from .bundles import get_bundle_statuses
        from .custom_phrase import list_phrases
        from .repos import list_catalog_with_status
        from .runtime import get_runtime_status

        paths = self._paths()
        st = load_state(paths)
        rt = get_runtime_status(self._plugin_dir, paths)
        repos = list_catalog_with_status(self._plugin_dir, paths)
        try:
            ibus_st = await async_query_ibus_status(paths)
        except Exception:
            ibus_st = {
                "dropinInstalled": paths.systemd_dropin_file.is_file(),
                "serviceActive": False,
                "launcherReady": paths.ibus_core_binary.is_file() or paths.ibus_launcher.is_file(),
            }
        try:
            bundles = get_bundle_statuses(self._plugin_dir, paths)
        except Exception:
            bundles = []
        deployed = (paths.rime_user_dir / "build" / "default.yaml").is_file()
        phrases = list_phrases(paths)
        app_state = get_appearance_state(paths, st)
        swipe_st = await self._swipe_state(paths, st, bundles)
        return {
            "enabled": bool(st.get("enabled", False)),
            "activeRepoId": st.get("activeRepoId"),
            "activeSchema": st.get("activeSchema") or "rime_ice",
            "enabledAddons": st.get("enabledAddons") or [],
            "cdnBaseUrl": rt["cdnBaseUrl"],
            "mirrorPrefix": str(st.get("mirrorPrefix") or "").strip(),
            "deployed": deployed,
            "runtime": rt,
            "ibus": ibus_st,
            "repositories": repos,
            "phraseCount": len(phrases),
            "task": dict(self._task),
            "bundles": bundles,
            "swipe": swipe_st,
            "appearance": app_state,
            "voice": _normalize_voice_state(paths, st),
        }

    async def set_cdn_base_url(self, cdn_base_url: str) -> dict[str, Any]:
        paths = self._paths()
        save_state(paths, {"cdnBaseUrl": (cdn_base_url or "").strip()})
        return await self.get_state()

    async def set_mirror_prefix(self, mirror_prefix: str = "") -> dict[str, Any]:
        from .cdn_fetch import validate_mirror_prefix

        paths = self._paths()
        cleaned = validate_mirror_prefix(mirror_prefix)
        save_state(paths, {"mirrorPrefix": cleaned})
        return await self.get_state()

    async def set_bundle_enabled(self, bundle_id: str, enabled: bool = True) -> dict[str, Any]:
        from .bundles import _bundle_entry

        paths = self._paths()
        _bundle_entry(self._plugin_dir, bundle_id)
        st = load_state(paths)
        cur = [str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)]
        cur = list(dict.fromkeys(cur))
        want = bool(enabled)
        if want and bundle_id not in cur:
            cur.append(bundle_id)
        elif not want:
            cur = [item for item in cur if item != bundle_id]
        updates: dict[str, Any] = {"enabledBundles": cur}
        if bundle_id == "voice-zh-offline":
            voice_raw = dict(st.get("voice") or {}) if isinstance(st.get("voice"), dict) else {}
            if want:
                voice_raw["enabled"] = True
                voice_raw["mode"] = "local"
            elif str(voice_raw.get("mode") or "local") == "local":
                voice_raw["enabled"] = False
            updates["voice"] = voice_raw
        save_state(paths, updates)
        await self._reconcile_ibus(paths, force_restart=False)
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
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_trace_state"})
        await self._reconcile_ibus(paths, force_restart=False)
        return await self.get_state()

    async def set_swipe_trace_recording(self, enabled: bool) -> dict[str, Any]:
        paths = self._paths()
        want = bool(enabled)
        save_state(paths, {"swipeTraceRecordingEnabled": want})
        if not want and is_ibus_socket_ready(paths.ibus_socket_file):
            await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_trace_state"})
        await self._notify_core_reload(paths)
        return await self.get_state()

    async def clear_swipe_traces(self) -> dict[str, Any]:
        paths = self._paths()
        cleared_via_ipc = False
        if is_ibus_socket_ready(paths.ibus_socket_file):
            res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_traces"})
            cleared_via_ipc = bool(res.get("ok"))
        if not cleared_via_ipc:
            tf = paths.swipe_traces_file
            if tf.is_file() and not tf.is_symlink():
                try:
                    tf.unlink()
                except OSError:
                    pass
        return await self.get_state()

    def _enable_bundle_flag(self, paths: KBPaths, bundle_id: str) -> None:
        state = load_state(paths)
        enabled_bundles = [str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)]
        if bundle_id not in enabled_bundles:
            enabled_bundles.append(bundle_id)
            save_state(paths, {"enabledBundles": enabled_bundles})

    async def install_bundle(self, bundle_id: str, custom_url: str = "", custom_sha256: str = "") -> dict[str, Any]:
        from .bundles import download_and_install_bundle

        async with self._lock():
            paths = self._paths()
            is_voice_pkg = bundle_id == "voice-zh-offline"
            pkg_label = "本地离线语音工作流" if is_voice_pkg else f"可选扩展包 {bundle_id}"
            self._set_task("running", "downloading", f"正在安装{pkg_label}...", 5)

            def _progress(done: int, total: int) -> None:
                pct = int(done * 90 / total) if total > 0 else 50
                if is_voice_pkg and total >= 1024 * 1024:
                    self._set_task(
                        "running",
                        "downloading",
                        f"正在下载{pkg_label} ({done // (1024 * 1024)} / {total // (1024 * 1024)} MiB)...",
                        pct,
                    )
                else:
                    self._set_task("running", "downloading", f"正在下载{pkg_label} ({done // 1024} KiB)...", pct)

            try:
                await _run_ephemeral_worker(
                    download_and_install_bundle,
                    self._plugin_dir,
                    paths,
                    bundle_id,
                    custom_url.strip(),
                    custom_sha256.strip(),
                    _progress,
                )
                self._enable_bundle_flag(paths, bundle_id)
                await self._reconcile_ibus(
                    paths,
                    force_restart=bundle_id in ("voice-zh-offline", "swipe-ctc-encoder"),
                )
                self._set_task("idle", "done", f"{pkg_label}安装完成", 100)
            except Exception as exc:
                self._set_task("error", "error", str(exc), 0)
                raise
        return await self.get_state()

    async def import_local_bundle(self, bundle_id: str, archive_path: str) -> dict[str, Any]:
        from .bundles import import_local_bundle

        async with self._lock():
            paths = self._paths()
            self._set_task("running", "verifying", "正在校验并导入本地可选词库...", 40)
            try:
                await _run_ephemeral_worker(
                    import_local_bundle,
                    self._plugin_dir,
                    paths,
                    bundle_id,
                    Path(archive_path.strip()),
                )
                self._enable_bundle_flag(paths, bundle_id)
                await self._reconcile_ibus(paths, force_restart=False)
                self._set_task("idle", "done", "本地可选词库导入完成", 100)
            except Exception as exc:
                self._set_task("error", "error", str(exc), 0)
                raise
        return await self.get_state()

    async def remove_bundle(self, bundle_id: str) -> dict[str, Any]:
        from .bundles import remove_bundle

        paths = self._paths()
        remove_bundle(paths, bundle_id)
        state = load_state(paths)
        enabled_bundles = [item for item in (state.get("enabledBundles") or []) if item != bundle_id]
        save_state(paths, {"enabledBundles": enabled_bundles})
        await self._reconcile_ibus(paths, force_restart=False)
        return await self.get_state()

    async def get_swipe_lexicon(self, language: str) -> dict[str, Any]:
        lang = str(language or "").strip().lower()
        if lang == "en":
            from .bundles import load_english_swipe_lexicon

            paths = self._paths()
            st = load_state(paths)
            enabled_bundles = {str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)}
            if "swipe-en-lexicon" not in enabled_bundles:
                return {"language": "en", "ready": False, "version": "", "entries": []}
            version, entries = load_english_swipe_lexicon(paths)
            return {"language": "en", "ready": bool(entries), "version": version, "entries": entries}
        if lang == "pinyin":
            from .swipe_lexicon import get_pinyin_swipe_entries

            version, entries = await _run_ephemeral_worker(get_pinyin_swipe_entries, self._paths())
            return {"language": "pinyin", "ready": bool(entries), "version": version, "entries": entries}
        raise ValueError("language must be en or pinyin")

    def _local_decode_fallback(
        self,
        paths: KBPaths,
        lang: str,
        trace: dict[str, Any],
        keys: list[dict[str, Any]],
    ) -> dict[str, Any]:
        from .bundles import load_english_swipe_lexicon
        from .swipe_decoder import SwipeDecoder
        from .swipe_lexicon import get_pinyin_phrase_skeletons
        from .swipe_trace_recorder import record_swipe_trace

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
                record_swipe_trace(paths, language="en", trace=trace, keys=keys, candidates=[], accept_via="unmatched")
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
            return {"ok": True, "via": "local", "language": "en", "committed": False, "word": words[0], "candidates": words}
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
                record_swipe_trace(paths, language="pinyin", trace=trace, keys=keys, candidates=[], decoded_pinyin="", decoded_paths=[], accept_via="unmatched")
                return {"ok": False, "via": "none", "language": "pinyin", "committed": False, "candidates": [], "error": "No valid Pinyin swipe path"}
            record_swipe_trace(paths, language="pinyin", trace=trace, keys=keys, candidates=[], decoded_pinyin=paths_list[0], decoded_paths=paths_list, accept_via="local_fallback")
            return {"ok": True, "via": "local", "language": "pinyin", "committed": False, "pinyin": paths_list[0], "paths": paths_list, "candidates": []}
        return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Unsupported language"}

    async def swipe_decode_trace(
        self,
        language: str,
        trace: dict[str, Any],
        keys: list[dict[str, Any]],
    ) -> dict[str, Any]:
        paths = self._paths()
        lang = str(language or "auto").strip().lower()
        if not isinstance(trace, dict) or not isinstance(keys, list):
            return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Invalid trace"}

        if is_ibus_socket_ready(paths.ibus_socket_file):
            res = await async_send_ibus_command(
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

        return await _run_ephemeral_worker(
            self._local_decode_fallback,
            paths,
            "en" if lang == "auto" else lang,
            trace,
            keys,
        )

    async def preview_swipe_decode(
        self,
        language: str,
        trace: dict[str, Any],
        keys: list[dict[str, Any]],
    ) -> dict[str, Any]:
        paths = self._paths()
        lang = "en" if str(language or "pinyin").strip().lower() == "en" else "pinyin"
        if not isinstance(trace, dict) or not isinstance(keys, list):
            return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Invalid trace"}

        if await self._ensure_core_daemon(paths):
            res = await async_send_ibus_command(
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
            if not res.get("transportError"):
                return {
                    "ok": False,
                    "via": "ipc",
                    "language": lang,
                    "committed": False,
                    "candidates": [],
                    **({"error": str(res["error"])} if res.get("error") else {}),
                }

        fb = await _run_ephemeral_worker(self._local_decode_fallback, paths, lang, trace, keys)
        cands = [str(x) for x in (fb.get("candidates") or [])]
        if not fb.get("ok"):
            return {"ok": False, "via": "local", "language": lang, "committed": False, "candidates": []}
        return {
            "ok": True,
            "via": "local",
            "language": lang,
            "committed": False,
            "word": cands[0] if cands else str(fb.get("pinyin") or ""),
            "pinyin": str(fb.get("pinyin") or ""),
            "paths": [str(x) for x in (fb.get("paths") or [])],
            "candidates": cands[:5],
        }

    async def swipe_inject_pinyin(self, pinyin: str) -> dict[str, Any]:
        result = await async_send_ibus_command(
            self._paths().ibus_socket_file,
            {"action": "set_pinyin", "pinyin": pinyin},
        )
        return {
            "ok": bool(result.get("ok", False)),
            "via": str(result.get("via") or "none"),
            "preedit": str(result.get("preedit") or ""),
            "candidates": [str(item) for item in (result.get("candidates") or [])],
            **({"error": str(result["error"])} if result.get("error") else {}),
        }

    async def ibus_commit_text(self, text: str) -> dict[str, Any]:
        result = await async_send_ibus_command(
            self._paths().ibus_socket_file,
            {"action": "commit_text", "text": text},
        )
        output = {"ok": bool(result.get("ok", False))}
        if result.get("error"):
            output["error"] = str(result["error"])
        return output

    async def ibus_clear_composition(self) -> dict[str, Any]:
        result = await async_send_ibus_command(
            self._paths().ibus_socket_file,
            {"action": "clear_composition"},
        )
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
        from .runtime import download_and_install_runtime

        async with self._lock():
            paths = self._paths()
            self._set_task("running", "downloading", "正在下载并校验 librime 运行时...", 5)

            def _progress(done: int, total: int) -> None:
                pct = int(done * 90 / total) if total > 0 else 50
                self._set_task("running", "downloading", f"正在下载 librime 运行时 ({done // 1024} KiB)...", pct)

            try:
                await _run_ephemeral_worker(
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
        from .runtime import get_runtime_status, install_runtime_archive

        async with self._lock():
            paths = self._paths()
            self._set_task("running", "verifying", "正在校验并导入本地 librime 运行时...", 40)
            try:
                rt = get_runtime_status(self._plugin_dir, paths)
                await _run_ephemeral_worker(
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
        from .runtime import remove_runtime

        paths = self._paths()
        st = load_state(paths)
        if st.get("enabled"):
            save_state(paths, {"enabled": False})
            await self._reconcile_ibus(paths, force_restart=True)
        await _run_ephemeral_worker(remove_runtime, paths)
        return await self.get_state()

    async def bootstrap_core_engine(self, repo_id: str = "rime-ice") -> dict[str, Any]:
        """1-click minimal-friction onboarding: install librime runtime + neural swipe encoder + main Rime schema, deploy, and auto-enable."""
        from .bundles import download_and_install_bundle
        from .repos import assemble_rime_workspace, download_repo, load_recommended_repos, run_rime_deploy_subprocess
        from .runtime import download_and_install_runtime, get_runtime_status

        target_repo = (repo_id or "rime-ice").strip() or "rime-ice"
        async with self._lock():
            paths = self._paths()
            was_uninitialized = not bool(load_state(paths).get("activeRepoId"))
            catalog = {r["id"]: r for r in load_recommended_repos(self._plugin_dir)}
            if target_repo not in catalog or catalog[target_repo].get("kind") != "schema-pack":
                raise ValueError(f"未知主力词库方案：{target_repo}")
            meta = catalog[target_repo]

            try:
                rt_st = get_runtime_status(self._plugin_dir, paths)
                if not rt_st["installed"] or rt_st["needsUpdate"]:
                    self._set_task("running", "downloading", "正在下载 librime 核心运行时...", 3)

                    def _rt_prog(done: int, total: int) -> None:
                        pct = 3 + (int(done * 23 / total) if total > 0 else 12)
                        mb = done / (1024 * 1024)
                        tmb = total / (1024 * 1024) if total > 0 else 6.0
                        self._set_task("running", "downloading", f"正在下载核心运行时 ({mb:.1f} / {tmb:.1f} MiB)...", pct)

                    await _run_ephemeral_worker(
                        download_and_install_runtime,
                        self._plugin_dir,
                        paths,
                        None,
                        _rt_prog,
                        None,
                    )

                ctc_so = paths.bundles_dir / "swipe-ctc-encoder" / "libkb_swipe_ctc.so"
                if not ctc_so.is_file():
                    self._set_task("running", "downloading", "正在下载神经网络滑行编码器...", 27)

                    def _ctc_prog(done: int, total: int) -> None:
                        pct = 27 + (int(done * 12 / total) if total > 0 else 6)
                        mb = done / (1024 * 1024)
                        tmb = total / (1024 * 1024) if total > 0 else 1.7
                        self._set_task("running", "downloading", f"正在下载滑行编码器 ({mb:.1f} / {tmb:.1f} MiB)...", pct)

                    try:
                        await _run_ephemeral_worker(
                            download_and_install_bundle,
                            self._plugin_dir,
                            paths,
                            "swipe-ctc-encoder",
                            "",
                            "",
                            _ctc_prog,
                        )
                        self._enable_bundle_flag(paths, "swipe-ctc-encoder")
                    except Exception:
                        pass
                else:
                    self._enable_bundle_flag(paths, "swipe-ctc-encoder")

                if not (paths.repos_dir / target_repo).is_dir():
                    self._set_task("running", "downloading", f"正在下载 {meta['name']}...", 40)

                    def _repo_prog(done: int, total: int) -> None:
                        pct = 40 + (int(done * 36 / total) if total > 0 else 18)
                        mb = done / (1024 * 1024)
                        if total > 0:
                            tmb = total / (1024 * 1024)
                            self._set_task("running", "downloading", f"正在下载 {meta['name']} ({mb:.1f} / {tmb:.1f} MiB)...", pct)
                        else:
                            self._set_task("running", "downloading", f"正在下载 {meta['name']} ({mb:.1f} MiB)...", pct)

                    await _run_ephemeral_worker(download_repo, self._plugin_dir, paths, target_repo, None, _repo_prog)

                save_state(
                    paths,
                    {
                        "activeRepoId": target_repo,
                        "activeSchema": meta.get("defaultSchema") or "rime_ice",
                    },
                )

                self._set_task("running", "deploying", f"正在编译部署 {meta['name']} 与索引缓存...", 80)
                await self._pause_core_before_rime_deploy(paths)
                await _run_ephemeral_worker(assemble_rime_workspace, self._plugin_dir, paths)
                await _run_ephemeral_worker(run_rime_deploy_subprocess, self._plugin_dir, paths)
                enable_patch: dict[str, Any] = {"enabled": True}
                if was_uninitialized:
                    enable_patch.update(
                        {
                            "swipeEnabled": True,
                            "swipeTouchEnabled": True,
                            "swipePadsEnabled": True,
                        }
                    )
                save_state(paths, enable_patch)
                await self._reconcile_ibus(paths, force_restart=True)
                self._set_task("idle", "done", f"{meta['name']} 已就绪并自动启用", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def install_and_activate_repo(self, repo_id: str) -> dict[str, Any]:
        from .repos import assemble_rime_workspace, download_repo, load_recommended_repos, run_rime_deploy_subprocess
        from .runtime import download_and_install_runtime

        async with self._lock():
            paths = self._paths()
            catalog = {r["id"]: r for r in load_recommended_repos(self._plugin_dir)}
            if repo_id not in catalog:
                raise ValueError(f"未知词库方案：{repo_id}")
            meta = catalog[repo_id]
            was_uninitialized = not bool(load_state(paths).get("activeRepoId"))

            try:
                if not paths.librime_so.is_file():
                    self._set_task("running", "downloading", "正在自动准备 librime 核心运行时...", 5)

                    def _rt_p(done: int, total: int) -> None:
                        pct = 5 + (int(done * 15 / total) if total > 0 else 8)
                        self._set_task("running", "downloading", f"正在下载核心运行时 ({done // 1024} KiB)...", pct)

                    await _run_ephemeral_worker(download_and_install_runtime, self._plugin_dir, paths, None, _rt_p, None)

                self._set_task("running", "downloading", f"正在拉取 {meta['name']}...", 22)

                def _progress(done: int, total: int) -> None:
                    pct = 22 + (int(done * 46 / total) if total > 0 else 23)
                    mb = done / (1024 * 1024)
                    if total >= 1024 * 1024:
                        self._set_task("running", "downloading", f"正在下载 {meta['name']} ({mb:.1f} / {total / (1024 * 1024):.1f} MiB)...", pct)
                    else:
                        self._set_task("running", "downloading", f"正在下载 {meta['name']} ({done // 1024} KiB)...", pct)

                await _run_ephemeral_worker(download_repo, self._plugin_dir, paths, repo_id, None, _progress)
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
                    self._set_task("running", "deploying", f"正在编译部署 Rime 词库（{meta['name']}）...", 74)
                    await self._pause_core_before_rime_deploy(paths)
                    await _run_ephemeral_worker(assemble_rime_workspace, self._plugin_dir, paths)
                    await _run_ephemeral_worker(run_rime_deploy_subprocess, self._plugin_dir, paths)
                    if was_uninitialized and meta["kind"] == "schema-pack":
                        save_state(paths, {"enabled": True})
                    await self._reconcile_ibus(paths, force_restart=True)
                self._set_task("idle", "done", f"{meta['name']} 已就绪", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def activate_repo(self, repo_id: str, enabled: bool = True) -> dict[str, Any]:
        from .repos import assemble_rime_workspace, load_recommended_repos, run_rime_deploy_subprocess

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
                    await self._pause_core_before_rime_deploy(paths)
                    await _run_ephemeral_worker(assemble_rime_workspace, self._plugin_dir, paths)
                    await _run_ephemeral_worker(run_rime_deploy_subprocess, self._plugin_dir, paths)
                    await self._reconcile_ibus(paths, force_restart=True)
                    self._set_task("idle", "done", "Rime 方案已切换生效", 100)
                except Exception as e:
                    self._set_task("error", "error", str(e), 0)
                    raise
        return await self.get_state()

    async def uninstall_repo(self, repo_id: str) -> dict[str, Any]:
        from .repos import remove_repo

        paths = self._paths()
        await _run_ephemeral_worker(remove_repo, self._plugin_dir, paths, repo_id)
        return await self.get_state()

    async def redeploy_rime(self) -> dict[str, Any]:
        from .repos import assemble_rime_workspace, run_rime_deploy_subprocess

        async with self._lock():
            paths = self._paths()
            self._set_task("running", "deploying", "正在重新编译部署 Rime 工作区...", 50)
            try:
                await self._pause_core_before_rime_deploy(paths)
                await _run_ephemeral_worker(assemble_rime_workspace, self._plugin_dir, paths)
                await _run_ephemeral_worker(run_rime_deploy_subprocess, self._plugin_dir, paths)
                await self._reconcile_ibus(paths, force_restart=True)
                self._set_task("idle", "done", "Rime 重新部署完成", 100)
            except Exception as e:
                self._set_task("error", "error", str(e), 0)
                raise
        return await self.get_state()

    async def get_custom_phrases(self) -> list[dict[str, Any]]:
        from .custom_phrase import list_phrases

        return list_phrases(self._paths())

    async def save_custom_phrase(self, word: str, code: str, weight: int = 100000) -> list[dict[str, Any]]:
        from .custom_phrase import upsert_phrase

        paths = self._paths()
        items = upsert_phrase(paths, word, code, weight)
        st = load_state(paths)
        save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})
        await self._notify_core_reload(paths)
        return items

    async def remove_custom_phrase(self, word: str, code: str) -> list[dict[str, Any]]:
        from .custom_phrase import delete_phrase

        paths = self._paths()
        items = delete_phrase(paths, word, code)
        st = load_state(paths)
        save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})
        await self._notify_core_reload(paths)
        return items

    async def preview_candidates(self, pinyin: str, traditional: bool = False) -> dict[str, Any]:
        paths = self._paths()
        clean = "".join(ch for ch in (pinyin or "").strip().lower() if 0x21 <= ord(ch) <= 0x7E)[:48]
        if not clean:
            return {"input": "", "preedit": "", "candidates": []}
        if not paths.librime_so.is_file() or not (paths.rime_user_dir / "build" / "default.yaml").is_file():
            raise ValueError("运行时或 Rime 方案尚未部署就绪")
        if await self._ensure_core_daemon(paths):
            ipc_res = await async_send_ibus_command(
                paths.ibus_socket_file,
                {"action": "preview_pinyin", "pinyin": clean, "traditional": bool(traditional)},
            )
            if ipc_res.get("ok"):
                return {
                    "input": clean,
                    "preedit": str(ipc_res.get("preedit") or ""),
                    "candidates": [str(x) for x in (ipc_res.get("candidates") or [])],
                }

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
        rc, out_s, err_s = await async_run_as_target_user(["/usr/bin/python3", "-c", script], paths.user, None, 15.0)
        if rc != 0:
            raise RuntimeError((err_s or out_s or "试打查询失败").strip()[-300:])
        lines = [ln for ln in out_s.splitlines() if ln.strip().startswith("{")]
        return json.loads(lines[-1]) if lines else {"input": clean, "preedit": "", "candidates": []}

    async def get_licenses(self) -> dict[str, Any]:
        from .bundles import list_installed_bundle_licenses
        from .repos import load_recommended_repos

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
        paths = self._paths()
        eff_pct = threshold_pct
        if eff_pct is None:
            from .appearance import get_appearance_state

            app = get_appearance_state(paths)
            eff_pct = int(app.get("trackpadTriggerSoftPullPct", 35))
        if await self._ensure_core_daemon(paths):
            res = await async_send_ibus_command(
                paths.ibus_socket_file,
                {"action": "set_trigger_watch", "active": bool(active), "thresholdPct": int(eff_pct)},
                1.5,
            )
            if res.get("ok"):
                return {
                    "ok": True,
                    "active": bool(res.get("active", False)),
                    "thresholdPct": int(res.get("thresholdPct", eff_pct)),
                    "device": res.get("device"),
                }
        if self._fallback_trigger is None:
            from .trigger_monitor import NeptuneTriggerMonitor

            self._fallback_trigger = NeptuneTriggerMonitor(self._emit_soft_trigger)
        return self._fallback_trigger.set_watch(bool(active), eff_pct)

    async def set_appearance_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        from .appearance import update_appearance_config

        paths = self._paths()
        update_appearance_config(paths, patch if isinstance(patch, dict) else {})
        await self._notify_core_reload(paths)
        return await self.get_state()

    async def import_keyboard_wallpaper(self, source_path: str) -> dict[str, Any]:
        from .appearance import import_wallpaper

        paths = self._paths()
        await _run_ephemeral_worker(import_wallpaper, paths, source_path)
        return await self.get_state()

    async def remove_keyboard_wallpaper(self, wallpaper_id: str) -> dict[str, Any]:
        from .appearance import remove_wallpaper

        paths = self._paths()
        remove_wallpaper(paths, wallpaper_id)
        return await self.get_state()

    async def get_keyboard_wallpaper_data(self, wallpaper_id: str) -> dict[str, Any]:
        from .appearance import read_wallpaper_data

        paths = self._paths()
        return read_wallpaper_data(paths, wallpaper_id)

    async def _emit_voice_state(self, payload: dict[str, Any]) -> None:
        try:
            import decky  # type: ignore

            await decky.emit("kb_voice_state", payload)
        except Exception:
            pass

    async def set_voice_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        paths = self._paths()
        p = patch if isinstance(patch, dict) else {}
        st = load_state(paths)
        cur = st.get("voice") if isinstance(st.get("voice"), dict) else {}
        merged = dict(cur)

        if "mode" in p and p["mode"] is not None:
            req_mode = str(p["mode"]).strip()
            if req_mode in _VALID_VOICE_MODES:
                merged["mode"] = req_mode

        prev_raw = str(merged.get("provider") or "openai_compat").strip()
        prev_provider = "elevenlabs" if prev_raw == "elevenlabs" else "openai_compat"
        if "provider" in p and p["provider"] is not None:
            req_p = str(p["provider"]).strip()
            if req_p in ("openai_compat", "elevenlabs", "gateway_compat"):
                next_provider = "elevenlabs" if req_p == "elevenlabs" else "openai_compat"
                merged["provider"] = next_provider
                if next_provider != prev_provider:
                    if "baseUrl" not in p:
                        merged["baseUrl"] = ""
                    if "model" not in p:
                        merged["model"] = ""

        for bool_k in ("enabled", "waveformEnabled", "spaceCursorEnabled", "devRecordingEnabled"):
            if bool_k in p:
                merged[bool_k] = bool(p[bool_k])
        for str_k in ("baseUrl", "model", "language"):
            if str_k in p and p[str_k] is not None:
                merged[str_k] = str(p[str_k]).strip()[:512]
        if "holdKey" in p and str(p["holdKey"]).strip() in _VALID_VOICE_HOLD_KEYS:
            merged["holdKey"] = str(p["holdKey"]).strip()
        if "physicalShortcut" in p and str(p["physicalShortcut"]).strip() in _VALID_VOICE_SHORTCUTS:
            merged["physicalShortcut"] = str(p["physicalShortcut"]).strip()
        if "waveformOpacityPct" in p and p["waveformOpacityPct"] is not None:
            try:
                merged["waveformOpacityPct"] = max(10, min(100, int(p["waveformOpacityPct"])))
            except (TypeError, ValueError):
                pass

        if "apiKey" in p and p["apiKey"] is not None:
            raw_key = str(p["apiKey"]).strip()
            atomic_write_json(paths.voice_secret_file, {"apiKey": raw_key}, paths.user, mode=0o600)

        save_state(paths, {"voice": merged})
        await self._notify_core_reload(paths)
        return await self.get_state()

    async def _call_core_ipc(
        self,
        paths: KBPaths,
        payload: dict[str, Any],
        timeout: float = 2.0,
    ) -> dict[str, Any]:
        if not await self._ensure_core_daemon(paths):
            return {"ok": False, "error": "Native core daemon is not running"}
        res = await async_send_ibus_command(paths.ibus_socket_file, payload, timeout)
        if res.get("transportError"):
            try:
                paths.ibus_socket_file.unlink(missing_ok=True)
            except OSError:
                pass
            if self._daemon_proc is not None and self._daemon_proc.returncode is not None:
                self._daemon_proc = None
            if await self._ensure_core_daemon(paths):
                res = await async_send_ibus_command(paths.ibus_socket_file, payload, timeout)
        return res

    async def test_voice_connection(self, override: dict[str, Any] | None = None) -> dict[str, Any]:
        paths = self._paths()
        cmd: dict[str, Any] = {"action": "voice_test"}
        if isinstance(override, dict) and override:
            cmd["override"] = override
        res = await self._call_core_ipc(paths, cmd, 9.0)
        if not res.get("ok") and "status" not in res:
            return {"ok": False, "status": 0, "latencyMs": 0, "message": str(res.get("error") or "Native core daemon is not running"), "models": []}
        return res

    async def list_voice_models(self, override: dict[str, Any] | None = None) -> dict[str, Any]:
        paths = self._paths()
        cmd: dict[str, Any] = {"action": "voice_models"}
        if isinstance(override, dict) and override:
            cmd["override"] = override
        res = await self._call_core_ipc(paths, cmd, 9.0)
        if not res.get("ok") and "status" not in res:
            return {"ok": False, "status": 0, "latencyMs": 0, "message": str(res.get("error") or "Native core daemon is not running"), "models": []}
        return res

    async def voice_start(
        self,
        source: str = "osk",
        sensitive: bool = False,
        input_context: str = "prose",
    ) -> dict[str, Any]:
        paths = self._paths()
        if bool(sensitive):
            return {"ok": False, "error": "Voice dictation disabled in sensitive fields"}
        ctx = str(input_context or "prose").strip().lower()
        if ctx not in ("prose", "search", "literal", "browser"):
            ctx = "prose"
        return await self._call_core_ipc(
            paths,
            {
                "action": "voice_start",
                "source": str(source or "osk"),
                "sensitive": bool(sensitive),
                "inputContext": ctx,
            },
            2.0,
        )

    async def voice_stop(self) -> dict[str, Any]:
        paths = self._paths()
        if is_ibus_socket_ready(paths.ibus_socket_file):
            return await self._call_core_ipc(paths, {"action": "voice_stop"}, 2.0)
        return {"ok": False, "error": "Native core daemon is not running"}


    async def clear_voice_recordings(self) -> dict[str, Any]:
        import shutil

        paths = self._paths()
        cleared_via_ipc = False
        if is_ibus_socket_ready(paths.ibus_socket_file):
            res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_voice_traces"}, 1.5)
            cleared_via_ipc = bool(res.get("ok"))
        if not cleared_via_ipc:
            vdir = paths.voice_dev_traces_dir
            if vdir.is_dir() and not vdir.is_symlink():
                shutil.rmtree(vdir, ignore_errors=True)
        return await self.get_state()

    async def voice_cancel(self) -> dict[str, Any]:
        paths = self._paths()
        if is_ibus_socket_ready(paths.ibus_socket_file):
            return await async_send_ibus_command(paths.ibus_socket_file, {"action": "voice_cancel"}, 1.5)
        return {"ok": True, "canceled": False}
