"""Swipe input, Opt-in capability bundles, and Neptune trigger RPC handlers."""
from __future__ import annotations

from pathlib import Path
import struct
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths
    from .rpc_host import HostContext

from .feature_gates import can_configure_swipe_ctc, can_enable_swipe_input, resolve_effective_voice_mode
from .ibus_ipc import async_probe_core_daemon, async_send_ibus_command, is_ibus_socket_file
from .paths import load_state, save_state
from .rpc_host import assert_ibus_reconciled, check_reconcile_ibus, run_ephemeral_worker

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
    sock_ready = bool((await async_probe_core_daemon(paths.ibus_socket_file, timeout=0.35))['alive'])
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
        "canEnable": can_enable_swipe_input(paths, state),
        "canConfigureCtc": can_configure_swipe_ctc(paths, state),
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
    want = bool(enabled)
    if bundle_id == "swipe-ctc-encoder" and want and not can_configure_swipe_ctc(paths, st):
        raise ValueError("请先启用词库与滑动输入")
    cur = [str(item) for item in (st.get("enabledBundles") or []) if isinstance(item, str)]
    cur = list(dict.fromkeys(cur))
    if want and bundle_id not in cur:
        cur.append(bundle_id)
    elif not want:
        cur = [item for item in cur if item != bundle_id]
    updates: dict[str, Any] = {"enabledBundles": cur}
    if bundle_id == "swipe-en-lexicon" and not want:
        rime_on = bool(st.get("enabled")) and paths.librime_so.is_file() and (paths.rime_user_dir / "build" / "default.yaml").is_file()
        if not rime_on and st.get("swipeEnabled"):
            updates["swipeEnabled"] = False
    if bundle_id == "voice-zh-offline":
        voice_raw = dict(st.get("voice") or {}) if isinstance(st.get("voice"), dict) else {}
        if want:
            voice_raw["enabled"] = True
            voice_raw["mode"] = "local"
        elif str(voice_raw.get("mode") or "local") == "local":
            voice_raw["enabled"] = False
        updates["voice"] = voice_raw
    save_state(paths, updates)
    await check_reconcile_ibus(host, paths, force_restart=False)


async def install_bundle(host: HostContext, bundle_id: str, custom_url: str = "", custom_sha256: str = "") -> None:
    from .bundles import download_and_install_bundle

    async with host.lock():
        paths = host.paths()
        if bundle_id == "swipe-ctc-encoder" and not can_configure_swipe_ctc(paths, load_state(paths)):
            raise ValueError("请先启用词库与滑动输入")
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
            if bundle_id == "swipe-en-lexicon" and not load_state(paths).get("swipeEnabled"):
                save_state(paths, {"swipeEnabled": True})
            await check_reconcile_ibus(host,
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
            await check_reconcile_ibus(host, paths, force_restart=False)
            host.set_task("idle", "done", "本地可选词库导入完成", 100)
        except Exception as exc:
            host.set_task("error", "error", str(exc), 0)
            raise


def _has_saved_voice_api_key(paths: KBPaths) -> bool:
    import json

    sf = paths.voice_secret_file
    if not sf.is_file() or sf.is_symlink():
        return False
    try:
        obj = json.loads(sf.read_text(encoding="utf-8"))
        return bool(isinstance(obj, dict) and str(obj.get("apiKey") or "").strip())
    except Exception:
        return False


def _infer_pre_removal_voice_mode(paths: KBPaths, state: dict[str, Any], had_offline_bundle: bool) -> str:
    voice_raw = state.get("voice")
    v = voice_raw if isinstance(voice_raw, dict) else {}
    raw_mode = str(v.get("mode") or "").strip()
    base_url = str(v.get("baseUrl") or "").strip()
    return resolve_effective_voice_mode(raw_mode, had_offline_bundle, _has_saved_voice_api_key(paths), base_url)


async def remove_bundle(host: HostContext, bundle_id: str) -> None:
    from .bundles import is_voice_offline_bundle_ready, remove_bundle
    from .feature_gates import is_core_lexicon_active

    async with host.lock():
        paths = host.paths()
        pre_state = load_state(paths)
        had_offline_voice = (
            is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline")
            if bundle_id == "voice-zh-offline"
            else False
        )
        eff_voice_mode = (
            _infer_pre_removal_voice_mode(paths, pre_state, had_offline_voice)
            if bundle_id == "voice-zh-offline"
            else "local"
        )
        remove_bundle(paths, bundle_id)
        state = load_state(paths)
        enabled_bundles = [
            str(item)
            for item in (state.get("enabledBundles") or [])
            if isinstance(item, str) and item != bundle_id
        ]
        rm_updates: dict[str, Any] = {"enabledBundles": enabled_bundles}
        if bundle_id == "swipe-en-lexicon":
            if not is_core_lexicon_active(paths, state) and state.get("swipeEnabled"):
                rm_updates["swipeEnabled"] = False
        was_local_voice = False
        if bundle_id == "voice-zh-offline":
            voice_raw = dict(state.get("voice") or {}) if isinstance(state.get("voice"), dict) else {}
            if eff_voice_mode == "local":
                was_local_voice = True
                voice_raw["mode"] = "local"
                voice_raw["enabled"] = False
                rm_updates["voice"] = voice_raw
        save_state(paths, rm_updates)
        should_force_restart = (
            bundle_id == "swipe-ctc-encoder"
            or (bundle_id == "voice-zh-offline" and was_local_voice)
        )
        await check_reconcile_ibus(host,
            paths,
            force_restart=should_force_restart,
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
    if trace_recording_enabled is False and is_ibus_socket_file(paths.ibus_socket_file):
        await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_trace_state"})
    assert_ibus_reconciled(await host.reconcile_ibus(paths, force_restart=False))


async def set_swipe_trace_recording(host: HostContext, enabled: bool) -> None:
    paths = host.paths()
    want = bool(enabled)
    save_state(paths, {"swipeTraceRecordingEnabled": want})
    if not want and is_ibus_socket_file(paths.ibus_socket_file):
        await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_trace_state"})
    await host.notify_core_reload(paths)


async def clear_swipe_traces(host: HostContext) -> None:
    paths = host.paths()
    cleared_via_ipc = False
    if is_ibus_socket_file(paths.ibus_socket_file):
        res = await async_send_ibus_command(paths.ibus_socket_file, {"action": "clear_traces"})
        cleared_via_ipc = bool(res.get("ok"))
    if not cleared_via_ipc:
        tf = paths.swipe_traces_file
        if tf.is_file() and not tf.is_symlink():
            try:
                tf.unlink()
            except OSError:
                pass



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

    res = await host.call_core_ipc(
        paths,
        {"action": "decode_swipe", "language": lang, "trace": trace, "keys": keys},
    )
    if res.get("ok"):
        out: dict[str, Any] = {
            "ok": True,
            "via": "ipc",
            "language": str(res.get("language") or lang),
            "committed": bool(res.get("committed", False)),
            "staged": bool(res.get("staged", False)),
            "applied": bool(res.get("applied", False)),
            "word": str(res.get("word") or ""),
            "pinyin": str(res.get("pinyin") or ""),
            "paths": [str(x) for x in (res.get("paths") or [])],
            "candidates": [str(x) for x in (res.get("candidates") or [])],
        }
        if isinstance(res.get("swipeToken"), int) and res["swipeToken"] > 0:
            out["swipeToken"] = int(res["swipeToken"])
        if isinstance(res.get("engineId"), int) and res["engineId"] > 0:
            out["engineId"] = int(res["engineId"])
        if isinstance(res.get("compositionSeq"), int) and res["compositionSeq"] >= 0:
            out["compositionSeq"] = int(res["compositionSeq"])
        if "hadPriorComposition" in res:
            out["hadPriorComposition"] = bool(res["hadPriorComposition"])
        if "rolledBack" in res:
            out["rolledBack"] = bool(res["rolledBack"])
        if "fenced" in res:
            out["fenced"] = bool(res["fenced"])
        return out
    err_msg = str(res.get("error") or "")
    return {
        "ok": False,
        "via": "ipc" if not res.get("transportError") else "none",
        "language": str(res.get("language") or lang),
        "committed": False,
        "staged": False,
        "applied": False,
        "delivery": _classify_ibus_delivery(res, False),
        **({"stale": True} if res.get("stale") else {}),
        **({"requiresPriorCommit": True} if res.get("requiresPriorCommit") else {}),
        "candidates": [],
        **({"error": err_msg} if err_msg else {}),
    }


async def preview_swipe_decode(
    host: HostContext,
    language: str,
    trace: dict[str, Any],
    keys: list[dict[str, Any]],
    schema_id: str | None = None,
) -> dict[str, Any]:
    paths = host.paths()
    lang = "en" if str(language or "pinyin").strip().lower() == "en" else "pinyin"
    if not isinstance(trace, dict) or not isinstance(keys, list):
        return {"ok": False, "via": "none", "language": lang, "committed": False, "candidates": [], "error": "Invalid trace"}

    ipc_req: dict[str, Any] = {"action": "preview_swipe", "language": lang, "trace": trace, "keys": keys}
    if isinstance(schema_id, str) and schema_id.strip():
        ipc_req["schema"] = schema_id.strip()[:64]
    res = await host.call_core_ipc(paths, ipc_req)
    if res.get("ok") and res.get("candidates"):
        return {
            "ok": True,
            "via": "ipc",
            "language": lang,
            "committed": False,
            "word": str(res.get("word") or res["candidates"][0]),
            "pinyin": str(res.get("pinyin") or ""),
            "paths": [str(x) for x in (res.get("paths") or [])],
            "candidates": [str(x) for x in (res.get("candidates") or [])][:5],
        }
    return {
        "ok": False,
        "via": "ipc" if not res.get("transportError") else "none",
        "language": lang,
        "committed": False,
        "candidates": [],
        **({"error": str(res["error"])} if res.get("error") else {}),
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


def _classify_ibus_delivery(result: dict[str, Any], ok: bool) -> str:
    if ok:
        return "committed"
    raw = result.get("delivery")
    if raw in ("not_executed", "unknown_after_send"):
        return str(raw)
    # Fail-closed: any unrecognized or unannotated failure defaults to unknown_after_send (never auto-resend!)
    return "unknown_after_send"


async def ibus_commit_text(host: HostContext, text: str) -> dict[str, Any]:
    result = await async_send_ibus_command(
        host.paths().ibus_socket_file,
        {"action": "commit_text", "text": text},
    )
    ok = bool(result.get("ok", False))
    output: dict[str, Any] = {"ok": ok, "delivery": _classify_ibus_delivery(result, ok)}
    if result.get("error"):
        output["error"] = str(result["error"])
    return output


async def ibus_clear_composition(
    host: HostContext,
    expected_token: str | dict[str, Any] | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {"action": "clear_composition"}
    if isinstance(expected_token, str) and expected_token.strip():
        payload["expected_token"] = expected_token.strip()[:256]
    elif isinstance(expected_token, dict):
        if expected_token.get("snapshotOnly"):
            payload["snapshot_only"] = True
        tok = expected_token.get("expectedToken")
        if isinstance(tok, str) and tok.strip():
            payload["expected_token"] = tok.strip()[:256]
        eid = expected_token.get("expectedEngineId")
        if isinstance(eid, int) and eid > 0:
            payload["expected_engine_id"] = int(eid)
        cseq = expected_token.get("expectedCompositionSeq")
        if isinstance(cseq, int) and cseq >= 0:
            payload["expected_composition_seq"] = int(cseq)
    result = await async_send_ibus_command(
        host.paths().ibus_socket_file,
        payload,
    )
    ok = bool(result.get("ok", False))
    output: dict[str, Any] = {"ok": ok, "delivery": _classify_ibus_delivery(result, ok)}
    if result.get("skippedSuperseded"):
        output["skippedSuperseded"] = True
    if result.get("snapshotOnly"):
        output["snapshotOnly"] = True
        output["hasComposition"] = bool(result.get("hasComposition", False))
    if isinstance(result.get("engineId"), int) and result["engineId"] > 0:
        output["engineId"] = int(result["engineId"])
    if isinstance(result.get("compositionSeq"), int) and result["compositionSeq"] >= 0:
        output["compositionSeq"] = int(result["compositionSeq"])
    if isinstance(result.get("clearedEngineId"), int) and result["clearedEngineId"] > 0:
        output["clearedEngineId"] = int(result["clearedEngineId"])
    if result.get("error"):
        output["error"] = str(result["error"])
    return output

