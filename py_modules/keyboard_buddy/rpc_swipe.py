"""Swipe input, Opt-in capability bundles, and Neptune trigger RPC handlers."""
from __future__ import annotations

from pathlib import Path
import struct
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths
    from .rpc_host import HostContext

from .ibus_ipc import async_send_ibus_command, is_ibus_socket_ready
from .paths import load_state, save_state
from .rpc_host import run_ephemeral_worker

_MAX_TRACE_RECORDS = 5000
_MAX_TRACE_BYTES = 20 * 1024 * 1024


def read_ptrie_cached_count(paths: KBPaths) -> int:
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


def fast_trace_stats(paths: KBPaths) -> dict[str, Any]:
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


async def build_swipe_state(paths: KBPaths, state: dict[str, Any], bundles: list[dict[str, Any]]) -> dict[str, Any]:
    installed = any(item.get("id") == "swipe-en-lexicon" and item.get("installed") for item in bundles)
    ctc_installed = any(item.get("id") == "swipe-ctc-encoder" and item.get("installed") for item in bundles)
    enabled_bundles = {str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)}
    spellings_count = read_ptrie_cached_count(paths)
    sock_ready = is_ibus_socket_ready(paths.ibus_socket_file)
    trace_stats: dict[str, Any] | None = None
    if sock_ready:
        await async_send_ibus_command(paths.ibus_socket_file, {"action": "flush_traces"}, timeout=0.6)
        ipc_st = await async_send_ibus_command(paths.ibus_socket_file, {"action": "trace_stats"}, timeout=0.6)
        if ipc_st.get("ok") and "count" in ipc_st:
            trace_stats = ipc_st
    if trace_stats is None:
        trace_stats = fast_trace_stats(paths)
    return {
        "enabled": bool(state.get("swipeEnabled", False)),
        "touchEnabled": bool(state.get("swipeTouchEnabled", True)),
        "padsEnabled": bool(state.get("swipePadsEnabled", False)),
        "trailEnabled": bool(state.get("swipeTrailEnabled", True)),
        "enLexiconInstalled": installed,
        "enLexiconEnabled": "swipe-en-lexicon" in enabled_bundles,
        "ctcEncoderInstalled": ctc_installed,
        "ctcEncoderEnabled": ctc_installed and ("swipe-ctc-encoder" in enabled_bundles),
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


def enable_bundle_flag(paths: KBPaths, bundle_id: str) -> None:
    state = load_state(paths)
    enabled_bundles = [str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)]
    if bundle_id not in enabled_bundles:
        enabled_bundles.append(bundle_id)
        save_state(paths, {"enabledBundles": enabled_bundles})


async def set_bundle_enabled(host: HostContext, bundle_id: str, enabled: bool = True) -> None:
    from .bundles import _bundle_entry

    paths = host.paths()
    _bundle_entry(host.plugin_dir, bundle_id)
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
    await host.reconcile_ibus(paths, force_restart=False)


async def install_bundle(host: HostContext, bundle_id: str, custom_url: str = "", custom_sha256: str = "") -> None:
    from .bundles import download_and_install_bundle

    async with host.lock():
        paths = host.paths()
        pkg_labels = {
            "voice-zh-offline": "本地离线语音工作流",
            "swipe-ctc-encoder": "神经网络滑行编码器",
            "swipe-en-lexicon": "英文滑行词库",
        }
        pkg_label = pkg_labels.get(bundle_id, f"可选扩展包 {bundle_id}")
        host.set_task("running", "downloading", f"正在安装{pkg_label}...", 5)

        def _progress(done: int, total: int) -> None:
            pct = int(done * 90 / total) if total > 0 else 50
            if total >= 1024 * 1024:
                host.set_task(
                    "running",
                    "downloading",
                    f"正在下载{pkg_label} ({done / (1024 * 1024):.1f} / {total / (1024 * 1024):.1f} MiB)...",
                    pct,
                )
            else:
                host.set_task("running", "downloading", f"正在下载{pkg_label} ({done // 1024} KiB)...", pct)

        try:
            await run_ephemeral_worker(
                download_and_install_bundle,
                host.plugin_dir,
                paths,
                bundle_id,
                custom_url.strip(),
                custom_sha256.strip(),
                _progress,
            )
            enable_bundle_flag(paths, bundle_id)
            if bundle_id in ("swipe-en-lexicon", "swipe-ctc-encoder") and not load_state(paths).get("swipeEnabled"):
                save_state(paths, {"swipeEnabled": True})
            await host.reconcile_ibus(
                paths,
                force_restart=bundle_id in ("voice-zh-offline", "swipe-ctc-encoder"),
            )
            host.set_task("idle", "done", f"{pkg_label}安装完成", 100)
        except Exception as exc:
            host.set_task("error", "error", str(exc), 0)
            raise


async def import_local_bundle(host: HostContext, bundle_id: str, archive_path: str) -> None:
    from .bundles import import_local_bundle

    async with host.lock():
        paths = host.paths()
        host.set_task("running", "verifying", "正在校验并导入本地可选词库...", 40)
        try:
            await run_ephemeral_worker(
                import_local_bundle,
                host.plugin_dir,
                paths,
                bundle_id,
                Path(archive_path.strip()),
            )
            enable_bundle_flag(paths, bundle_id)
            await host.reconcile_ibus(paths, force_restart=False)
            host.set_task("idle", "done", "本地可选词库导入完成", 100)
        except Exception as exc:
            host.set_task("error", "error", str(exc), 0)
            raise


async def remove_bundle(host: HostContext, bundle_id: str) -> None:
    from .bundles import remove_bundle

    paths = host.paths()
    remove_bundle(paths, bundle_id)
    state = load_state(paths)
    enabled_bundles = [item for item in (state.get("enabledBundles") or []) if item != bundle_id]
    save_state(paths, {"enabledBundles": enabled_bundles})
    await host.reconcile_ibus(
        paths,
        force_restart=bundle_id in ("voice-zh-offline", "swipe-ctc-encoder"),
    )


async def set_swipe_config(
    host: HostContext,
    enabled: bool,
    touch_enabled: bool = True,
    pads_enabled: bool = False,
    trail_enabled: bool = True,
    en_lexicon_enabled: bool = True,
    trace_recording_enabled: bool | None = None,
) -> None:
    paths = host.paths()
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
    await host.reconcile_ibus(paths, force_restart=False)


async def set_swipe_trace_recording(host: HostContext, enabled: bool) -> None:
    paths = host.paths()
    want = bool(enabled)
    save_state(paths, {"swipeTraceRecordingEnabled": want})
    if not want and is_ibus_socket_ready(paths.ibus_socket_file):
        await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_trace_state"})
    await host.notify_core_reload(paths)


async def clear_swipe_traces(host: HostContext) -> None:
    paths = host.paths()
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


async def get_swipe_lexicon(host: HostContext, language: str) -> dict[str, Any]:
    lang = str(language or "").strip().lower()
    if lang == "en":
        from .bundles import load_english_swipe_lexicon

        paths = host.paths()
        st = load_state(paths)
        enabled_bundles = {str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)}
        if "swipe-en-lexicon" not in enabled_bundles:
            return {"language": "en", "ready": False, "version": "", "entries": []}
        version, entries = load_english_swipe_lexicon(paths)
        return {"language": "en", "ready": bool(entries), "version": version, "entries": entries}
    if lang == "pinyin":
        from .swipe_lexicon import get_pinyin_swipe_entries

        version, entries = await run_ephemeral_worker(get_pinyin_swipe_entries, host.paths())
        return {"language": "pinyin", "ready": bool(entries), "version": version, "entries": entries}
    raise ValueError("language must be en or pinyin")


def local_decode_fallback(
    host: HostContext,
    paths: KBPaths,
    lang: str,
    trace: dict[str, Any],
    keys: list[dict[str, Any]],
) -> dict[str, Any]:
    from .bundles import load_english_swipe_lexicon
    from .swipe_decoder import SwipeDecoder
    from .swipe_lexicon import get_pinyin_phrase_skeletons
    from .swipe_trace_recorder import record_swipe_trace

    if host.fallback_decoder is None:
        host.fallback_decoder = SwipeDecoder.for_paths(paths)
    dec = host.fallback_decoder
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
    host: HostContext,
    language: str,
    trace: dict[str, Any],
    keys: list[dict[str, Any]],
) -> dict[str, Any]:
    paths = host.paths()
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

    return await run_ephemeral_worker(
        local_decode_fallback,
        host,
        paths,
        "en" if lang == "auto" else lang,
        trace,
        keys,
    )


async def preview_swipe_decode(
    host: HostContext,
    language: str,
    trace: dict[str, Any],
    keys: list[dict[str, Any]],
) -> dict[str, Any]:
    paths = host.paths()
    lang = "en" if str(language or "pinyin").strip().lower() == "en" else "pinyin"
    if not isinstance(trace, dict) or not isinstance(keys, list):
        return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Invalid trace"}

    if await host.ensure_core_daemon(paths):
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

    fb = await run_ephemeral_worker(local_decode_fallback, host, paths, lang, trace, keys)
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


async def swipe_inject_pinyin(host: HostContext, pinyin: str) -> dict[str, Any]:
    result = await async_send_ibus_command(
        host.paths().ibus_socket_file,
        {"action": "set_pinyin", "pinyin": pinyin},
    )
    return {
        "ok": bool(result.get("ok", False)),
        "via": str(result.get("via") or "none"),
        "preedit": str(result.get("preedit") or ""),
        "candidates": [str(item) for item in (result.get("candidates") or [])],
        **({"error": str(result["error"])} if result.get("error") else {}),
    }


async def ibus_commit_text(host: HostContext, text: str) -> dict[str, Any]:
    result = await async_send_ibus_command(
        host.paths().ibus_socket_file,
        {"action": "commit_text", "text": text},
    )
    output = {"ok": bool(result.get("ok", False))}
    if result.get("error"):
        output["error"] = str(result["error"])
    return output


async def ibus_clear_composition(host: HostContext) -> dict[str, Any]:
    result = await async_send_ibus_command(
        host.paths().ibus_socket_file,
        {"action": "clear_composition"},
    )
    output = {"ok": bool(result.get("ok", False))}
    if result.get("error"):
        output["error"] = str(result["error"])
    return output

