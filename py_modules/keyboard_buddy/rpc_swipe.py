"""Swipe input, Opt-in capability bundles, and Neptune trigger RPC handlers."""
from __future__ import annotations

import asyncio
import copy
import os
from pathlib import Path
import struct
import time
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Awaitable, Callable
    from .paths import KBPaths
    from .rpc_host import HostContext

from .bundles import _validate_bundle_id
from .feature_gates import can_configure_swipe_ctc, can_enable_swipe_input, is_core_assets_configurable, is_core_lexicon_active, resolve_effective_voice_mode
from .ibus_ipc import async_probe_core_daemon, async_send_ibus_command, is_ibus_socket_file
from .paths import (
    invalidate_tree_bytes_cache,
    load_state,
    purge_entry_no_follow,
    register_active_stage_path,
    replace_state_fields_atomic,
    save_state,
    unregister_active_stage_path,
    update_state_atomic,
)
from .rpc_host import (
    assert_ibus_reconciled,
    check_reconcile_ibus,
    host_clear_download_session,
    host_enter_deploy_phase,
    host_handle_download_interrupt,
    host_start_download_session,
    run_ephemeral_worker,
)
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


_GRAM_TX_STATE_KEYS = ("enabledBundles", "activeSchema", "rimeNeedsRedeploy", "reloadEpoch")


def _capture_gram_state_snapshot(st: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    present = {k: copy.deepcopy(st[k]) for k in _GRAM_TX_STATE_KEYS if k in st}
    absent = [k for k in _GRAM_TX_STATE_KEYS if k not in st]
    return present, absent


def _compose_tx_failure_message(exc: BaseException, rb_errors: list[str], rec_err: str) -> str:
    base_msg = str(exc) or exc.__class__.__name__
    parts: list[str] = []
    if rb_errors:
        parts.append(f"回滚异常: {'; '.join(rb_errors)}")
    if rec_err:
        parts.append(f"服务恢复异常: {rec_err}")
    return f"{base_msg} ({'; '.join(parts)})" if parts else base_msg


def enable_bundle_flag(paths: KBPaths, bundle_id: str) -> None:
    bundle_id = _validate_bundle_id(bundle_id)
    state = load_state(paths)
    enabled_bundles = [str(item) for item in (state.get("enabledBundles") or []) if isinstance(item, str)]
    if bundle_id not in enabled_bundles:
        enabled_bundles.append(bundle_id)
        save_state(paths, {"enabledBundles": enabled_bundles})


async def _recover_ibus_safely(host: HostContext, paths: KBPaths) -> str:
    try:
        await check_reconcile_ibus(host, paths, force_restart=True)
        return ""
    except BaseException as rec_exc:
        return str(rec_exc) or rec_exc.__class__.__name__


async def set_bundle_enabled(host: HostContext, bundle_id: str, enabled: bool = True) -> None:
    bundle_id = _validate_bundle_id(bundle_id)
    from .bundles import WANXIANG_GRAM_BUNDLE_ID, _bundle_entry, is_wanxiang_gram_bundle_ready
    from .repos import (
        assemble_rime_workspace,
        ensure_managed_manifest_migrated,
        is_active_primary_repo_installed,
        purge_rime_build_dir_safely,
        restore_rime_user_preserving_live_user_files,
        run_rime_deploy_subprocess,
        snapshot_rime_user_tree,
    )

    if bundle_id == WANXIANG_GRAM_BUNDLE_ID:
        async with host.lock():
            paths = host.paths()
            _bundle_entry(host.plugin_dir, bundle_id)
            want = bool(enabled)
            st_before = load_state(paths)
            if want and not is_core_assets_configurable(paths, st_before):
                raise ValueError("请先初始化核心词库引擎")
            if want and not is_wanxiang_gram_bundle_ready(paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID):
                raise ValueError("请先下载或导入万象 LTS 中文语法模型")

            snap_present, snap_absent = _capture_gram_state_snapshot(st_before)
            tx_token = f"{os.getpid()}-{time.time_ns()}"
            backup_rime_user = paths.data_dir / f".rime-user-tx-{tx_token}"
            primary_installed = is_active_primary_repo_installed(paths)

            pause_attempted = False
            snapshot_created = False
            state_attempted = False
            rime_user_touched = False

            def _mutate_gram_enabled(cur_st: dict[str, Any]) -> dict[str, Any]:
                cur_b = [str(item) for item in (cur_st.get("enabledBundles") or []) if isinstance(item, str)]
                cur_b = list(dict.fromkeys(cur_b))
                if want and bundle_id not in cur_b:
                    cur_b.append(bundle_id)
                elif not want:
                    cur_b = [item for item in cur_b if item != bundle_id]
                return {"enabledBundles": cur_b}

            try:
                if primary_installed:
                    host.set_task(
                        "running",
                        "deploying",
                        "正在启用万象语法模型并重编译 Rime 方案..." if want else "正在停用万象语法模型并重编译 Rime 方案...",
                        65,
                    )
                    pause_attempted = True
                    await host.pause_core_before_rime_deploy(paths)
                    if paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink():
                        await run_ephemeral_worker(ensure_managed_manifest_migrated, paths)
                        await run_ephemeral_worker(snapshot_rime_user_tree, paths.rime_user_dir, backup_rime_user)
                        snapshot_created = True

                state_attempted = True
                update_state_atomic(paths, _mutate_gram_enabled)

                if primary_installed:
                    rime_user_touched = True
                    await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                    if paths.librime_so.is_file():
                        await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                    else:
                        update_state_atomic(
                            paths,
                            lambda cur: {
                                "rimeNeedsRedeploy": True,
                                "reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1,
                            },
                        )
                        await run_ephemeral_worker(purge_rime_build_dir_safely, paths)
                await check_reconcile_ibus(host, paths, force_restart=primary_installed)
            except BaseException as exc:
                rb_errors: list[str] = []
                if pause_attempted or getattr(host, "_deploy_suspended", False):
                    try:
                        await host.pause_core_before_rime_deploy(paths)
                    except BaseException as stop_e:
                        rb_errors.append(f"re-pause daemon: {stop_e}")

                ws_restored = not (rime_user_touched and snapshot_created)
                if rime_user_touched and snapshot_created and backup_rime_user.is_dir():
                    try:
                        await run_ephemeral_worker(
                            restore_rime_user_preserving_live_user_files,
                            backup_rime_user,
                            paths.rime_user_dir,
                            tx_token,
                            paths.user,
                        )
                        ws_restored = True
                    except BaseException as rb_e:
                        rb_errors.append(f"restore rime-user: {rb_e}")

                if state_attempted:
                    try:
                        replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                    except BaseException as rb_e:
                        rb_errors.append(f"restore state: {rb_e}")

                if ws_restored and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                    try:
                        await run_ephemeral_worker(purge_entry_no_follow, backup_rime_user)
                    except BaseException:
                        pass

                rec_err = ""
                if pause_attempted or getattr(host, "_deploy_suspended", False):
                    rec_err = await _recover_ibus_safely(host, paths)

                msg = _compose_tx_failure_message(exc, rb_errors, rec_err)
                host.set_task("error", "error", msg, 0)
                if (rb_errors or rec_err) and not isinstance(exc, asyncio.CancelledError):
                    raise RuntimeError(msg) from exc
                raise

            if snapshot_created and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                try:
                    await run_ephemeral_worker(purge_entry_no_follow, backup_rime_user)
                except BaseException:
                    pass
            host.set_task(
                "idle",
                "done",
                "万象 LTS 中文语法模型已启用" if want else "万象 LTS 中文语法模型已停用",
                100,
            )
        return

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
        if not is_core_lexicon_active(paths, st) and st.get("swipeEnabled"):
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


def _probe_bundle_dir_inode(bundle_dir: Path) -> tuple[int, int] | None:
    import stat as _stat

    try:
        st = os.lstat(bundle_dir)
    except OSError:
        return None
    if _stat.S_ISLNK(st.st_mode) or not _stat.S_ISDIR(st.st_mode):
        return None
    return (int(st.st_dev), int(st.st_ino))


async def _run_gram_install_transaction(
    host: HostContext,
    paths: KBPaths,
    bundle_id: str,
    *,
    done_message: str,
    install_step: Callable[[], Awaitable[Any]],
    is_update_check: bool = False,
    up_to_date_message: str = "",
) -> None:
    from .bundles import WANXIANG_GRAM_FILENAME, remove_bundle as _remove_bundle_on_disk
    from .repos import (
        assemble_rime_workspace,
        ensure_managed_manifest_migrated,
        is_active_primary_repo_installed,
        purge_rime_build_dir_safely,
        restore_rime_user_preserving_live_user_files,
        run_rime_deploy_subprocess,
        snapshot_rime_user_tree,
    )

    st_before = load_state(paths)
    was_enabled = bundle_id in {str(x) for x in (st_before.get("enabledBundles") or []) if isinstance(x, str)}
    ws_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
    ws_synced = (
        (not was_enabled)
        or (not is_active_primary_repo_installed(paths))
        or (ws_gram.is_file() and not ws_gram.is_symlink() and not bool(st_before.get("rimeNeedsRedeploy")))
    )
    snap_present, snap_absent = _capture_gram_state_snapshot(st_before)
    tx_token = f"{os.getpid()}-{time.time_ns()}"
    target_bundle_dir = paths.bundles_dir / bundle_id
    orig_bundle_inode = _probe_bundle_dir_inode(target_bundle_dir)
    had_prior_bundle = orig_bundle_inode is not None
    backup_prev_bundle = paths.bundles_dir / f".{bundle_id}.stage-backup-{tx_token}"
    backup_rime_user = paths.data_dir / f".rime-user-tx-{tx_token}"

    backup_stage_registered = False
    prev_bundle_snapshotted = False
    bundle_installed_this_tx = False
    pause_attempted = False
    snapshot_created = False
    state_attempted = False
    rime_user_touched = False

    try:
        if had_prior_bundle:
            register_active_stage_path(backup_prev_bundle)
            backup_stage_registered = True
            await run_ephemeral_worker(snapshot_rime_user_tree, target_bundle_dir, backup_prev_bundle)
            prev_bundle_snapshotted = True

        dl_res = await install_step()
        host_enter_deploy_phase(host, "正在挂载万象语法模型并重编译 Rime 方案...", 92)
        if is_update_check and isinstance(dl_res, dict) and bool(dl_res.get("unchanged")) and ws_synced:
            if backup_stage_registered:
                unregister_active_stage_path(backup_prev_bundle)
                backup_stage_registered = False
            if prev_bundle_snapshotted and (backup_prev_bundle.exists() or backup_prev_bundle.is_symlink()):
                try:
                    await run_ephemeral_worker(purge_entry_no_follow, backup_prev_bundle, paths.bundles_dir)
                except BaseException:
                    pass
            host.set_task("idle", "up_to_date", up_to_date_message or done_message, 100)
            return

        bundle_installed_this_tx = True
        should_enable = (not is_update_check) or was_enabled

        if should_enable:
            primary_installed = is_active_primary_repo_installed(paths)
            if primary_installed:
                host.set_task("running", "deploying", "正在挂载万象语法模型并重编译 Rime 方案...", 92)
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)
                if paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink():
                    await run_ephemeral_worker(ensure_managed_manifest_migrated, paths)
                    await run_ephemeral_worker(snapshot_rime_user_tree, paths.rime_user_dir, backup_rime_user)
                    snapshot_created = True

            state_attempted = True
            enable_bundle_flag(paths, bundle_id)

            if primary_installed:
                rime_user_touched = True
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                if paths.librime_so.is_file():
                    await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                else:
                    update_state_atomic(
                        paths,
                        lambda cur: {
                            "rimeNeedsRedeploy": True,
                            "reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1,
                        },
                    )
                    await run_ephemeral_worker(purge_rime_build_dir_safely, paths)
            await check_reconcile_ibus(host, paths, force_restart=True)
    except BaseException as exc:
        rb_errors: list[str] = []
        if pause_attempted or getattr(host, "_deploy_suspended", False):
            try:
                await host.pause_core_before_rime_deploy(paths)
            except BaseException as stop_e:
                rb_errors.append(f"re-pause daemon: {stop_e}")

        cur_target_exists = os.path.lexists(target_bundle_dir)
        cur_bundle_inode = _probe_bundle_dir_inode(target_bundle_dir)
        new_bundle_on_disk = cur_target_exists and (
            not had_prior_bundle
            or cur_bundle_inode != orig_bundle_inode
            or bundle_installed_this_tx
        )
        prev_bundle_restored = not prev_bundle_snapshotted

        if new_bundle_on_disk:
            try:
                await run_ephemeral_worker(_remove_bundle_on_disk, paths, bundle_id)
                if prev_bundle_snapshotted and backup_prev_bundle.is_dir() and not backup_prev_bundle.is_symlink():
                    backup_prev_bundle.rename(target_bundle_dir)
                    invalidate_tree_bytes_cache(paths.bundles_dir)
                    prev_bundle_restored = True
            except BaseException as rb_e:
                rb_errors.append(f"rollback bundle {bundle_id}: {rb_e}")
        elif prev_bundle_snapshotted:
            if cur_bundle_inode is not None and cur_bundle_inode == orig_bundle_inode:
                prev_bundle_restored = True
            elif not cur_target_exists and backup_prev_bundle.is_dir() and not backup_prev_bundle.is_symlink():
                try:
                    backup_prev_bundle.rename(target_bundle_dir)
                    invalidate_tree_bytes_cache(paths.bundles_dir)
                    prev_bundle_restored = True
                except BaseException as rb_e:
                    rb_errors.append(f"restore previous bundle {bundle_id}: {rb_e}")

        if backup_stage_registered:
            unregister_active_stage_path(backup_prev_bundle)
        if prev_bundle_restored:
            if backup_prev_bundle.exists() or backup_prev_bundle.is_symlink():
                try:
                    await run_ephemeral_worker(purge_entry_no_follow, backup_prev_bundle, paths.bundles_dir)
                except BaseException:
                    pass
        elif backup_prev_bundle.exists() or backup_prev_bundle.is_symlink():
            rb_errors.append(f"preserved backup {backup_prev_bundle.name}")

        ws_restored = not (rime_user_touched and snapshot_created)
        if rime_user_touched and snapshot_created and backup_rime_user.is_dir():
            try:
                await run_ephemeral_worker(
                    restore_rime_user_preserving_live_user_files,
                    backup_rime_user,
                    paths.rime_user_dir,
                    tx_token,
                    paths.user,
                )
                ws_restored = True
            except BaseException as rb_e:
                rb_errors.append(f"restore rime-user: {rb_e}")

        if state_attempted:
            try:
                replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
            except BaseException as rb_e:
                rb_errors.append(f"restore state: {rb_e}")

        if ws_restored and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
            try:
                await run_ephemeral_worker(purge_entry_no_follow, backup_rime_user)
            except BaseException:
                pass

        rec_err = ""
        if pause_attempted or getattr(host, "_deploy_suspended", False):
            rec_err = await _recover_ibus_safely(host, paths)

        if not rb_errors and not rec_err and await host_handle_download_interrupt(host, exc):
            return

        host_clear_download_session(host)
        msg = _compose_tx_failure_message(exc, rb_errors, rec_err)
        host.set_task("error", "error", msg, 0)
        if (rb_errors or rec_err) and not isinstance(exc, asyncio.CancelledError):
            raise RuntimeError(msg) from exc
        raise

    cleanup_warns: list[str] = []
    if backup_stage_registered:
        unregister_active_stage_path(backup_prev_bundle)
    if prev_bundle_snapshotted and (backup_prev_bundle.exists() or backup_prev_bundle.is_symlink()):
        try:
            await run_ephemeral_worker(purge_entry_no_follow, backup_prev_bundle, paths.bundles_dir)
        except BaseException as cl_exc:
            cleanup_warns.append(f"bundle backup: {cl_exc}")
    if snapshot_created and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
        try:
            await run_ephemeral_worker(purge_entry_no_follow, backup_rime_user)
        except BaseException as cl_exc:
            cleanup_warns.append(f"rime-user snapshot: {cl_exc}")
    warn_suffix = f"（清理警告：{'; '.join(cleanup_warns)}）" if cleanup_warns else ""
    host.set_task("idle", "done", f"{done_message}{warn_suffix}", 100)


async def install_bundle(host: HostContext, bundle_id: str, custom_url: str = "", custom_sha256: str = "") -> None:
    bundle_id = _validate_bundle_id(bundle_id)
    from .bundles import WANXIANG_GRAM_BUNDLE_ID, download_and_install_bundle

    async with host.lock():
        paths = host.paths()
        st_pre = load_state(paths)
        if bundle_id == "swipe-ctc-encoder" and not can_configure_swipe_ctc(paths, st_pre):
            raise ValueError("请先启用词库与滑动输入")
        if bundle_id == WANXIANG_GRAM_BUNDLE_ID and not is_core_assets_configurable(paths, st_pre):
            raise ValueError("请先初始化核心词库引擎")
        pkg_labels = {
            "voice-zh-offline": "本地离线语音工作流",
            "swipe-ctc-encoder": "神经网络滑行编码器",
            "swipe-en-lexicon": "英文滑行词库",
            "rime-wanxiang-gram": "万象 LTS 中文语法模型",
        }
        pkg_label = pkg_labels.get(bundle_id, f"可选扩展包 {bundle_id}")
        is_update_check = (bundle_id == WANXIANG_GRAM_BUNDLE_ID and custom_url.strip() == "__check_update__")
        host.set_task(
            "running",
            "downloading",
            f"正在检查{pkg_label}更新..." if is_update_check else f"正在安装{pkg_label}...",
            5,
        )
        host_start_download_session(host, 
            bundle_id,
            "bundle_update" if is_update_check else "bundle",
            resumable=True,
        )

        def _progress(done: int, total: int) -> None:
            pct = int(done * 90 / total) if total > 0 else 50
            verb = "正在更新" if is_update_check else "正在下载"
            if total >= 1024 * 1024:
                host.set_task(
                    "running",
                    "downloading",
                    f"{verb}{pkg_label} ({done / (1024 * 1024):.1f} / {total / (1024 * 1024):.1f} MiB)...",
                    pct,
                )
            else:
                host.set_task("running", "downloading", f"{verb}{pkg_label} ({done // 1024} KiB)...", pct)

        if bundle_id == WANXIANG_GRAM_BUNDLE_ID:
            try:
                await _run_gram_install_transaction(
                    host,
                    paths,
                    bundle_id,
                    done_message=f"{pkg_label}更新完成" if is_update_check else f"{pkg_label}安装完成",
                    up_to_date_message=f"{pkg_label}已是最新",
                    is_update_check=is_update_check,
                    install_step=lambda: run_ephemeral_worker(
                        download_and_install_bundle,
                        host.plugin_dir,
                        paths,
                        bundle_id,
                        custom_url.strip(),
                        custom_sha256.strip(),
                        _progress,
                    ),
                )
            finally:
                host_clear_download_session(host)
            return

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
            host_enter_deploy_phase(host, f"正在启用{pkg_label}...", 94)
            enable_bundle_flag(paths, bundle_id)
            if bundle_id == "swipe-en-lexicon" and not load_state(paths).get("swipeEnabled"):
                save_state(paths, {"swipeEnabled": True})
            await check_reconcile_ibus(
                host,
                paths,
                force_restart=bundle_id in ("voice-zh-offline", "swipe-ctc-encoder"),
            )
            host.set_task("idle", "done", f"{pkg_label}安装完成", 100)
        except BaseException as exc:
            if not getattr(host, "_deploy_suspended", False) and await host_handle_download_interrupt(host, exc):
                return
            host_clear_download_session(host)
            rec_err = await _recover_ibus_safely(host, paths) if getattr(host, "_deploy_suspended", False) else ""
            msg = _compose_tx_failure_message(exc, [], rec_err)
            host.set_task("error", "error", msg, 0)
            if rec_err and not isinstance(exc, asyncio.CancelledError):
                raise RuntimeError(msg) from exc
            raise
        finally:
            host_clear_download_session(host)


async def import_local_bundle(host: HostContext, bundle_id: str, archive_path: str) -> None:
    bundle_id = _validate_bundle_id(bundle_id)
    from .bundles import WANXIANG_GRAM_BUNDLE_ID, import_local_bundle as _import_bundle_on_disk

    async with host.lock():
        paths = host.paths()
        if bundle_id == WANXIANG_GRAM_BUNDLE_ID and not is_core_assets_configurable(paths, load_state(paths)):
            raise ValueError("请先初始化核心词库引擎")
        host.set_task("running", "verifying", "正在校验并导入本地可选词库...", 40)

        if bundle_id == WANXIANG_GRAM_BUNDLE_ID:
            await _run_gram_install_transaction(
                host,
                paths,
                bundle_id,
                done_message="本地可选词库导入完成",
                install_step=lambda: run_ephemeral_worker(
                    _import_bundle_on_disk,
                    host.plugin_dir,
                    paths,
                    bundle_id,
                    Path(archive_path.strip()),
                ),
            )
            return

        try:
            await run_ephemeral_worker(
                _import_bundle_on_disk,
                host.plugin_dir,
                paths,
                bundle_id,
                Path(archive_path.strip()),
            )
            enable_bundle_flag(paths, bundle_id)
            await check_reconcile_ibus(host, paths, force_restart=False)
            host.set_task("idle", "done", "本地可选词库导入完成", 100)
        except BaseException as exc:
            rec_err = await _recover_ibus_safely(host, paths) if getattr(host, "_deploy_suspended", False) else ""
            msg = _compose_tx_failure_message(exc, [], rec_err)
            host.set_task("error", "error", msg, 0)
            if rec_err and not isinstance(exc, asyncio.CancelledError):
                raise RuntimeError(msg) from exc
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
    bundle_id = _validate_bundle_id(bundle_id)
    from .bundles import (
        WANXIANG_GRAM_BUNDLE_ID,
        commit_staged_bundle_removal,
        is_voice_offline_bundle_ready,
        remove_bundle as _remove_bundle_on_disk,
        restore_staged_bundle_removal,
        stage_bundle_for_removal,
    )
    from .feature_gates import is_core_lexicon_active
    from .repos import (
        assemble_rime_workspace,
        clean_managed_rime_user_entries,
        ensure_managed_manifest_migrated,
        is_active_primary_repo_installed,
        purge_rime_build_dir_safely,
        restore_rime_user_preserving_live_user_files,
        run_rime_deploy_subprocess,
        snapshot_rime_user_tree,
    )

    async with host.lock():
        paths = host.paths()
        if bundle_id == WANXIANG_GRAM_BUNDLE_ID:
            st_before = load_state(paths)
            snap_present, snap_absent = _capture_gram_state_snapshot(st_before)
            tx_token = f"{os.getpid()}-{time.time_ns()}"
            backup_rime_user = paths.data_dir / f".rime-user-tx-{tx_token}"

            host.set_task("running", "deploying", "正在卸载万象 LTS 中文语法模型并同步方案...", 35)
            pause_attempted = False
            snapshot_created = False
            staged_bundle: Path | None = None
            state_attempted = False
            rime_user_touched = False

            try:
                # Step 1: Stop daemon first so librime-octagram releases MappedFile mmap on .gram
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)

                # Snapshot rime-user (with O(1) .gram hardlink) BEFORE staging bundle removal
                if paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink():
                    await run_ephemeral_worker(ensure_managed_manifest_migrated, paths)
                    await run_ephemeral_worker(snapshot_rime_user_tree, paths.rime_user_dir, backup_rime_user)
                    snapshot_created = True

                # Step 2: Acquire publish lock + exclusive .lease and rename bundle to `.rime-wanxiang-gram.old-removing-<tx>`
                staged_bundle = await run_ephemeral_worker(stage_bundle_for_removal, paths, bundle_id, tx_token)

                # Step 3: Atomically clean enabledBundles (and flag rimeNeedsRedeploy when librime.so is offline)
                primary_installed = is_active_primary_repo_installed(paths)
                librime_online = paths.librime_so.is_file()

                def _strip_gram_state(cur_st: dict[str, Any]) -> dict[str, Any]:
                    eb = [
                        str(item)
                        for item in (cur_st.get("enabledBundles") or [])
                        if isinstance(item, str) and item != bundle_id
                    ]
                    upd: dict[str, Any] = {"enabledBundles": eb}
                    if primary_installed and not librime_online:
                        upd["rimeNeedsRedeploy"] = True
                        upd["reloadEpoch"] = int(cur_st.get("reloadEpoch") or 0) + 1
                    return upd

                state_attempted = True
                update_state_atomic(paths, _strip_gram_state)

                # Step 4: Re-assemble & recompile Rime workspace (or clean all managed rime-user entries including .gram hardlink when no primary repo is active)
                rime_user_touched = True
                if primary_installed:
                    await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                    if librime_online:
                        await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                    else:
                        await run_ephemeral_worker(purge_rime_build_dir_safely, paths)
                else:
                    await run_ephemeral_worker(clean_managed_rime_user_entries, paths, True)

                # Step 5: Reconcile & bring up new core daemon BEFORE permanently purging staged bundle!
                await check_reconcile_ibus(host, paths, force_restart=True)
            except BaseException as exc:
                rb_errors: list[str] = []
                if pause_attempted or getattr(host, "_deploy_suspended", False):
                    try:
                        await host.pause_core_before_rime_deploy(paths)
                    except BaseException as stop_e:
                        rb_errors.append(f"re-pause daemon: {stop_e}")

                if staged_bundle is not None:
                    try:
                        restored_ok = await run_ephemeral_worker(
                            restore_staged_bundle_removal,
                            paths,
                            bundle_id,
                            staged_bundle,
                        )
                        if not restored_ok:
                            rb_errors.append(f"restore bundle from {staged_bundle.name}")
                    except BaseException as rb_e:
                        rb_errors.append(f"restore bundle: {rb_e}")

                ws_restored = not (rime_user_touched and snapshot_created)
                if rime_user_touched and snapshot_created and backup_rime_user.is_dir():
                    try:
                        await run_ephemeral_worker(
                            restore_rime_user_preserving_live_user_files,
                            backup_rime_user,
                            paths.rime_user_dir,
                            tx_token,
                            paths.user,
                        )
                        ws_restored = True
                    except BaseException as rb_e:
                        rb_errors.append(f"restore rime-user: {rb_e}")

                if state_attempted:
                    try:
                        replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                    except BaseException as rb_e:
                        rb_errors.append(f"restore state: {rb_e}")

                if ws_restored and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                    try:
                        await run_ephemeral_worker(purge_entry_no_follow, backup_rime_user)
                    except BaseException:
                        pass

                rec_err = ""
                if pause_attempted or getattr(host, "_deploy_suspended", False):
                    rec_err = await _recover_ibus_safely(host, paths)

                msg = _compose_tx_failure_message(exc, rb_errors, rec_err)
                host.set_task("error", "error", msg, 0)
                if (rb_errors or rec_err) and not isinstance(exc, asyncio.CancelledError):
                    raise RuntimeError(msg) from exc
                raise

            # Commit phase: permanently purge staged bundle & rime-user snapshot in independent try/except blocks
            cleanup_warns: list[str] = []
            try:
                await run_ephemeral_worker(commit_staged_bundle_removal, paths, bundle_id, staged_bundle)
            except BaseException as cl_exc:
                cleanup_warns.append(f"staged bundle: {cl_exc}")
            if snapshot_created and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                try:
                    await run_ephemeral_worker(purge_entry_no_follow, backup_rime_user)
                except BaseException as cl_exc:
                    cleanup_warns.append(f"rime-user snapshot: {cl_exc}")
            cleanup_warn = f"（清理警告：{'; '.join(cleanup_warns)}）" if cleanup_warns else ""
            host.set_task("idle", "done", f"万象 LTS 中文语法模型已卸载并同步更新方案{cleanup_warn}", 100)
            return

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
        _remove_bundle_on_disk(paths, bundle_id)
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
        await check_reconcile_ibus(
            host,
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
    candidate_state = {**state, "enabledBundles": enabled_bundles}
    eff_swipe_enabled = bool(enabled) and can_enable_swipe_input(paths, candidate_state)
    updates: dict[str, Any] = {
        "swipeEnabled": eff_swipe_enabled,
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

