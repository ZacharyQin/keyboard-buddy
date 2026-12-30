"""Lexicon (Rime runtime, schemas, dictionary add-ons, custom_phrase, licenses & CDN settings) RPC handlers."""
from __future__ import annotations

import json
from pathlib import Path
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .feature_gates import is_core_assets_configurable, is_core_engine_ready, is_en_swipe_lexicon_active
from .ibus_ipc import async_send_ibus_command
from .paths import (
    _get_state_mutation_lock,
    async_run_as_target_user,
    atomic_copy_file_no_follow,
    invalidate_tree_bytes_cache,
    load_state,
    purge_entry_no_follow,
    replace_state_fields_atomic,
    save_state,
    update_state_atomic,
)
from .rpc_host import (
    check_reconcile_ibus,
    host_clear_download_session,
    host_enter_deploy_phase,
    host_handle_download_interrupt,
    host_set_uncommitted_core_deploy,
    host_start_download_session,
    run_ephemeral_worker,
)
from .version import __version__ as PLUGIN_VERSION


async def set_cdn_base_url(host: HostContext, cdn_base_url: str) -> None:
    save_state(host.paths(), {"cdnBaseUrl": (cdn_base_url or "").strip()})


async def set_mirror_prefix(host: HostContext, mirror_prefix: str = "") -> None:
    from .cdn_fetch import validate_mirror_prefix

    cleaned = validate_mirror_prefix(mirror_prefix)
    save_state(host.paths(), {"mirrorPrefix": cleaned})


async def set_download_region(host: HostContext, region: str = "auto") -> None:
    from .cdn_fetch import validate_download_region

    cleaned = validate_download_region(region)
    save_state(host.paths(), {"downloadRegion": cleaned})


_LEXICON_ROLLBACK_KEYS: tuple[str, ...] = (
    "enabledAddons",
    "activeRepoId",
    "activeSchema",
    "enabled",
    "shuangpin",
    "reloadEpoch",
    "rimeNeedsRedeploy",
    "swipeEnabled",
    "enabledBundles",
)


def _capture_lexicon_state_snapshot(st: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    import copy

    present = {k: copy.deepcopy(st[k]) for k in _LEXICON_ROLLBACK_KEYS if k in st}
    absent = [k for k in _LEXICON_ROLLBACK_KEYS if k not in st]
    return present, absent


async def _recover_ibus_safely(host: HostContext, paths: Any, force_restart: bool = True) -> str:
    """Attempt IBus/daemon reconciliation after pause or rollback; never throw over an active recovery, return '' on success or error detail."""
    try:
        await check_reconcile_ibus(host, paths, force_restart=force_restart)
        return ""
    except BaseException as rec_exc:
        return str(rec_exc) or rec_exc.__class__.__name__


async def _redeploy_if_flagged_after_runtime_ready(
    host: HostContext,
    paths: Any,
    reconcile_after: bool = True,
) -> bool:
    """If an addon was uninstalled while librime.so was absent (`rimeNeedsRedeploy`), rebuild workspace immediately and reconcile service."""
    st = load_state(paths)
    active_primary = str(st.get("activeRepoId") or "").strip()
    if not st.get("rimeNeedsRedeploy") or not active_primary or not paths.librime_so.is_file():
        return False
    if not (paths.repos_dir / active_primary).is_dir() or (paths.repos_dir / active_primary).is_symlink():
        return False
    from .repos import assemble_rime_workspace, preflight_rime_workspace_safety, run_rime_deploy_subprocess

    preflight_rime_workspace_safety(paths, check_repos_root=True)
    host.set_task("running", "deploying", "正在同步最新词典变更并重建 Rime 编译缓存...", 88)
    pause_attempted = False
    try:
        pause_attempted = True
        await host.pause_core_before_rime_deploy(paths)
        await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
        await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
        if reconcile_after:
            await check_reconcile_ibus(host, paths, force_restart=True)
        return True
    except BaseException as exc:
        rec_err = await _recover_ibus_safely(host, paths, force_restart=True) if pause_attempted else ""
        msg = str(exc) or exc.__class__.__name__
        if rec_err:
            msg = f"{msg} (服务恢复异常: {rec_err})"
        host.set_task("error", "error", msg, 0)
        if rec_err and not isinstance(exc, RuntimeError):
            raise RuntimeError(msg) from exc
        if rec_err:
            raise RuntimeError(msg) from exc
        raise


async def set_enabled(host: HostContext, enabled: bool) -> None:
    paths = host.paths()
    if bool(enabled):
        async with host.lock():
            if not paths.librime_so.is_file():
                raise ValueError("请先下载或导入 librime 运行时")
            st_cur = load_state(paths)
            active_primary = str(st_cur.get("activeRepoId") or "").strip()
            try:
                if st_cur.get("rimeNeedsRedeploy") and active_primary and (paths.repos_dir / active_primary).is_dir():
                    await _redeploy_if_flagged_after_runtime_ready(host, paths, reconcile_after=False)
                if not (paths.rime_user_dir / "build" / "default.yaml").is_file():
                    raise ValueError("请先安装并部署至少一个 Rime 词库方案（推荐雾凇拼音）")
                save_state(paths, {"enabled": True})
                await check_reconcile_ibus(host, paths, force_restart=True)
                host.set_task("idle", "done", "Rime 输入引擎已开启", 100)
            except BaseException as exc:
                if host.task.get("status") == "running":
                    host.set_task("error", "error", str(exc) or exc.__class__.__name__, 0)
                if getattr(host, "_deploy_suspended", False):
                    await _recover_ibus_safely(host, paths, force_restart=True)
                raise
    else:
        async with host.lock():
            st = load_state(paths)
            en_on = is_en_swipe_lexicon_active(paths, st)
            off_updates: dict[str, Any] = {"enabled": False}
            if not en_on and st.get("swipeEnabled"):
                off_updates["swipeEnabled"] = False
            save_state(paths, off_updates)
            await check_reconcile_ibus(host, paths, force_restart=True)


async def install_runtime(host: HostContext, custom_url: str = "", custom_sha256: str = "") -> None:
    from .runtime import download_and_install_runtime

    async with host.lock():
        paths = host.paths()
        host.set_task("running", "downloading", "正在下载并校验 librime 运行时...", 5, target_id="runtime", action_kind="runtime", resumable=True, cancellable=True)
        host_start_download_session(host, "runtime", "runtime", resumable=True)

        def _progress(done: int, total: int) -> None:
            pct = int(done * 90 / total) if total > 0 else 50
            host.set_task("running", "downloading", f"正在下载 librime 运行时 ({done // 1024} KiB)...", pct)

        try:
            await run_ephemeral_worker(
                download_and_install_runtime,
                host.plugin_dir,
                paths,
                custom_url.strip() or None,
                _progress,
                custom_sha256.strip() or None,
            )
            host_enter_deploy_phase(host, "正在部署 librime 运行时...", 94)
            await _redeploy_if_flagged_after_runtime_ready(host, paths, reconcile_after=True)
            host.set_task("idle", "done", "librime 运行时安装完成", 100)
        except BaseException as e:
            if await host_handle_download_interrupt(host, e):
                return
            host_clear_download_session(host)
            host.set_task("error", "error", str(e) or e.__class__.__name__, 0)
            raise
        finally:
            host_clear_download_session(host)


async def import_local_runtime(host: HostContext, archive_path: str) -> None:
    from .runtime import get_runtime_status, install_runtime_archive

    async with host.lock():
        paths = host.paths()
        host.set_task("running", "verifying", "正在校验并导入本地 librime 运行时...", 40)
        try:
            rt = get_runtime_status(host.plugin_dir, paths)
            await run_ephemeral_worker(
                install_runtime_archive,
                Path(archive_path.strip()),
                paths,
                rt.get("expectedSha256") or "",
                rt.get("expectedVersion") or "local",
            )
            await _redeploy_if_flagged_after_runtime_ready(host, paths, reconcile_after=True)
            host.set_task("idle", "done", "本地 librime 运行时导入完成", 100)
        except BaseException as e:
            host.set_task("error", "error", str(e) or e.__class__.__name__, 0)
            raise


def _build_rime_disable_cascade(
    plugin_dir: Path,
    paths: Any,
    st: dict[str, Any],
    clear_repos: bool,
) -> dict[str, Any]:
    from .feature_gates import is_en_swipe_lexicon_active
    from .repos import load_recommended_repos
    from .shuangpin import resolve_effective_rime_schema

    sp_raw = st.get("shuangpin")
    sp_next = dict(sp_raw) if isinstance(sp_raw, dict) else {}
    sp_next["enabled"] = False
    sp_next["keycapHints"] = False

    cur_bundles = [str(x) for x in (st.get("enabledBundles") or []) if isinstance(x, str)]
    updates: dict[str, Any] = {
        "enabled": False,
        "shuangpin": sp_next,
        "reloadEpoch": int(st.get("reloadEpoch") or 0) + 1,
    }
    rime_dependent_bundles = {"swipe-ctc-encoder", "rime-wanxiang-gram"}
    if any(b in cur_bundles for b in rime_dependent_bundles):
        updates["enabledBundles"] = [x for x in cur_bundles if x not in rime_dependent_bundles]
    if clear_repos:
        updates["activeRepoId"] = None
        updates["activeSchema"] = "rime_ice"
        updates["enabledAddons"] = []
        updates["rimeNeedsRedeploy"] = False
    else:
        active_repo = str(st.get("activeRepoId") or "").strip()
        catalog = {str(r.get("id") or ""): r for r in load_recommended_repos(plugin_dir)}
        base_default = str((catalog.get(active_repo) or {}).get("defaultSchema") or "rime_ice")
        updates["activeSchema"] = resolve_effective_rime_schema(base_default, {"shuangpin": sp_next})
        if active_repo:
            updates["rimeNeedsRedeploy"] = True
    if not is_en_swipe_lexicon_active(paths, st) and st.get("swipeEnabled"):
        updates["swipeEnabled"] = False
    return updates


async def remove_runtime_bundle(host: HostContext) -> None:
    """H06 transactional runtime-only removal: preflight -> stage runtime -> update state -> reconcile -> purge."""
    import os
    import time
    from .runtime import _list_runtime_stage_residues

    async with host.lock():
        paths = host.paths()
        if paths.data_dir.is_symlink() or paths.runtime_dir.is_symlink():
            if paths.data_dir.is_symlink():
                raise ValueError("Unsafe data_dir: symbolic links are not allowed")
        st_before = load_state(paths)
        snap_present, snap_absent = _capture_lexicon_state_snapshot(st_before)
        tx_token = f"{os.getpid()}-{time.time_ns()}"
        staged_rt = paths.data_dir / f".removing-runtime-{tx_token}"
        pause_attempted = False
        moved_rt = False
        state_attempted = False
        committed = False

        try:
            pause_attempted = True
            await host.pause_core_before_rime_deploy(paths)
            if paths.runtime_dir.exists() or paths.runtime_dir.is_symlink():
                paths.runtime_dir.rename(staged_rt)
                moved_rt = True
                invalidate_tree_bytes_cache(paths.data_dir)
            state_attempted = True
            update_state_atomic(
                paths,
                lambda cur_st: _build_rime_disable_cascade(host.plugin_dir, paths, cur_st, clear_repos=False),
            )
            await check_reconcile_ibus(host, paths, force_restart=True)
            committed = True
        except BaseException as exc:
            rb_errors: list[str] = []
            try:
                await host.pause_core_before_rime_deploy(paths)
            except BaseException:
                pass
            if moved_rt and (staged_rt.exists() or staged_rt.is_symlink()):
                try:
                    if not paths.runtime_dir.exists() and not paths.runtime_dir.is_symlink():
                        staged_rt.rename(paths.runtime_dir)
                        invalidate_tree_bytes_cache(paths.data_dir)
                except BaseException as rb_e:
                    rb_errors.append(f"restore runtime: {rb_e}")
            if state_attempted:
                try:
                    replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                except BaseException as rb_e:
                    rb_errors.append(f"restore state: {rb_e}")
            if pause_attempted:
                rec_err = await _recover_ibus_safely(host, paths, force_restart=True)
                if rec_err:
                    rb_errors.append(f"recover ibus: {rec_err}")
            if rb_errors:
                raise RuntimeError(f"{exc} (回滚异常: {'; '.join(rb_errors)})") from exc
            raise

        if committed:
            try:
                if moved_rt and (staged_rt.exists() or staged_rt.is_symlink()):
                    await run_ephemeral_worker(_purge_path, staged_rt)
                for sp in _list_runtime_stage_residues(paths.data_dir):
                    await run_ephemeral_worker(purge_entry_no_follow, sp, paths.data_dir)
                invalidate_tree_bytes_cache(paths.data_dir)
            except OSError:
                pass


async def remove_rime_core_assets(host: HostContext) -> None:
    """H06 transactional full Rime + repos removal: preflight -> migrate & clean managed rime-user -> stage runtime & repos -> update state -> reconcile -> purge."""
    import os
    import time
    from .repos import clean_managed_rime_user_entries, ensure_managed_manifest_migrated, preflight_rime_workspace_safety
    from .runtime import _list_runtime_stage_residues

    async with host.lock():
        paths = host.paths()
        preflight_rime_workspace_safety(paths, check_repos_root=True)
        st_before = load_state(paths)
        snap_present, snap_absent = _capture_lexicon_state_snapshot(st_before)
        tx_token = f"{os.getpid()}-{time.time_ns()}"
        staged_rt = paths.data_dir / f".removing-runtime-{tx_token}"
        staged_repos = paths.data_dir / f".removing-repos-{tx_token}"
        staged_repos_idx = paths.data_dir / f".removing-repos-idx-{tx_token}"
        backup_rime_user = paths.data_dir / f".rime-user-tx-{tx_token}"

        pause_attempted = False
        snapshot_created = False
        moved_rt = False
        moved_repos = False
        moved_idx = False
        state_attempted = False
        committed = False

        try:
            pause_attempted = True
            await host.pause_core_before_rime_deploy(paths)

            # 1. Migrate legacy provenance BEFORE moving repos/ and snapshot rime-user for atomic rollback
            await run_ephemeral_worker(ensure_managed_manifest_migrated, paths)
            if paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink():
                await run_ephemeral_worker(_snapshot_tree, paths.rime_user_dir, backup_rime_user)
                snapshot_created = True

            # 2. Clean ONLY SHA-256-verified managed files + build/ inside rime-user/
            await run_ephemeral_worker(clean_managed_rime_user_entries, paths, True)

            # 3. Stage runtime/, repos/, and repos-installed.json via O(1) rename
            if paths.runtime_dir.exists() or paths.runtime_dir.is_symlink():
                paths.runtime_dir.rename(staged_rt)
                moved_rt = True
            if paths.repos_dir.exists() or paths.repos_dir.is_symlink():
                paths.repos_dir.rename(staged_repos)
                moved_repos = True
            if paths.repos_state_file.exists() or paths.repos_state_file.is_symlink():
                paths.repos_state_file.rename(staged_repos_idx)
                moved_idx = True

            # 4. Commit cascaded disable state and verify daemon/IBus sync!
            state_attempted = True
            update_state_atomic(
                paths,
                lambda cur_st: _build_rime_disable_cascade(host.plugin_dir, paths, cur_st, clear_repos=True),
            )
            await check_reconcile_ibus(host, paths, force_restart=True)
            committed = True
        except BaseException as exc:
            rb_errors: list[str] = []
            try:
                await host.pause_core_before_rime_deploy(paths)
            except BaseException:
                pass
            ws_restored = not snapshot_created
            if moved_rt and (staged_rt.exists() or staged_rt.is_symlink()):
                try:
                    if not paths.runtime_dir.exists():
                        staged_rt.rename(paths.runtime_dir)
                except BaseException as rb_e:
                    rb_errors.append(f"restore runtime: {rb_e}")
            if moved_repos and (staged_repos.exists() or staged_repos.is_symlink()):
                try:
                    if not paths.repos_dir.exists():
                        staged_repos.rename(paths.repos_dir)
                except BaseException as rb_e:
                    rb_errors.append(f"restore repos: {rb_e}")
            if moved_idx and (staged_repos_idx.exists() or staged_repos_idx.is_symlink()):
                try:
                    if not paths.repos_state_file.exists():
                        staged_repos_idx.rename(paths.repos_state_file)
                except BaseException as rb_e:
                    rb_errors.append(f"restore repos index: {rb_e}")
            if snapshot_created and backup_rime_user.is_dir():
                try:
                    await run_ephemeral_worker(
                        _restore_rime_user_preserving_live_user_files,
                        backup_rime_user,
                        paths.rime_user_dir,
                        tx_token,
                        paths.user,
                    )
                    ws_restored = True
                except BaseException as rb_e:
                    rb_errors.append(f"restore rime-user (backup kept at {backup_rime_user.name}): {rb_e}")
            if state_attempted:
                try:
                    replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                except BaseException as rb_e:
                    rb_errors.append(f"restore state: {rb_e}")
            if ws_restored and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                try:
                    await run_ephemeral_worker(_purge_path, backup_rime_user)
                except BaseException:
                    pass
            if pause_attempted:
                rec_err = await _recover_ibus_safely(host, paths, force_restart=True)
                if rec_err:
                    rb_errors.append(f"recover ibus: {rec_err}")
            if rb_errors:
                raise RuntimeError(f"{exc} (回滚异常: {'; '.join(rb_errors)})") from exc
            raise

        if committed:
            try:
                for p in (staged_rt, staged_repos, staged_repos_idx, backup_rime_user):
                    if p.exists() or p.is_symlink():
                        await run_ephemeral_worker(_purge_path, p)
                for sp in _list_runtime_stage_residues(paths.data_dir):
                    await run_ephemeral_worker(purge_entry_no_follow, sp, paths.data_dir)
                if paths.cache_dir.is_dir() and not paths.cache_dir.is_symlink():
                    for entry in list(paths.cache_dir.iterdir()):
                        nm = entry.name
                        if (
                            (nm.startswith("pinyin-ptrie-") and nm.endswith(".bin"))
                            or (nm.startswith("rime-embedded-en-") and nm.endswith(".json"))
                            or (nm.startswith("pinyin-swipe-skeletons-") and nm.endswith(".json"))
                            or nm == "pinyin-swipe-lexicon.json"
                        ):
                            await run_ephemeral_worker(purge_entry_no_follow, entry, paths.cache_dir)
                invalidate_tree_bytes_cache(paths.data_dir)
            except OSError:
                pass


async def bootstrap_core_engine(host: HostContext, repo_id: str = "rime-ice") -> None:
    """1-click pure Lexicon setup: install librime runtime + main Rime schema, deploy, and auto-enable lexicon enhancement."""
    from .repos import (
        assemble_rime_workspace,
        download_repo,
        is_repo_download_resumable,
        load_recommended_repos,
        run_rime_deploy_subprocess,
    )
    from .runtime import download_and_install_runtime, get_runtime_status

    target_repo = (repo_id or "rime-ice").strip() or "rime-ice"
    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if target_repo not in catalog or catalog[target_repo].get("kind") != "schema-pack":
            raise ValueError(f"未知主力词库方案：{target_repo}")
        meta = catalog[target_repo]
        rt_st = get_runtime_status(host.plugin_dir, paths)
        boot_resumable = is_repo_download_resumable(meta, prefer_upstream=False)
        host_start_download_session(host, 
            "bootstrap",
            "bootstrap",
            resumable=boot_resumable,
            extra_meta={
                "repoId": target_repo,
                "runtimeWasAbsent": None if host.task.get("status") == "paused" else (not rt_st["installed"]),
            },
        )
        if host._dl_session_meta.get("runtimeWasAbsent") is None:
            host._dl_session_meta["runtimeWasAbsent"] = not rt_st["installed"]

        try:
            if not rt_st["installed"] or rt_st["needsUpdate"]:
                host.set_task("running", "downloading", "正在下载 librime 运行时...", 4)

                def _rt_prog(done: int, total: int) -> None:
                    pct = 4 + (int(done * 28 / total) if total > 0 else 14)
                    mb = done / (1024 * 1024)
                    tmb = total / (1024 * 1024) if total > 0 else 4.5
                    host.set_task("running", "downloading", f"正在下载 librime 运行时 ({mb:.1f} / {tmb:.1f} MiB)...", pct)

                await run_ephemeral_worker(
                    download_and_install_runtime,
                    host.plugin_dir,
                    paths,
                    None,
                    _rt_prog,
                    None,
                )

            if not (paths.repos_dir / target_repo).is_dir():
                host.set_task("running", "downloading", f"正在下载 {meta['name']}...", 34)

                def _repo_prog(done: int, total: int) -> None:
                    pct = 34 + (int(done * 44 / total) if total > 0 else 22)
                    mb = done / (1024 * 1024)
                    if total > 0:
                        tmb = total / (1024 * 1024)
                        host.set_task("running", "downloading", f"正在下载 {meta['name']} ({mb:.1f} / {tmb:.1f} MiB)...", pct)
                    else:
                        host.set_task("running", "downloading", f"正在下载 {meta['name']} ({mb:.1f} MiB)...", pct)

                await run_ephemeral_worker(download_repo, host.plugin_dir, paths, target_repo, None, _repo_prog)

            from .repos import purge_rime_build_dir_safely
            from .shuangpin import resolve_effective_rime_schema

            st_pre_deploy = load_state(paths)
            was_unready = not is_core_engine_ready(paths, st_pre_deploy)
            snap_present, snap_absent = _capture_lexicon_state_snapshot(st_pre_deploy)
            planned_schema = resolve_effective_rime_schema(str(meta.get("defaultSchema") or "rime_ice"), st_pre_deploy)
            host_enter_deploy_phase(host, f"正在编译部署 {meta['name']}...", 80)
            if was_unready:
                host_set_uncommitted_core_deploy(host, True)
            pause_attempted = False
            state_committed = False
            try:
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)
                asm_schema = await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths, target_repo)
                eff_schema = asm_schema if isinstance(asm_schema, str) and asm_schema.strip() else planned_schema
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths, 180.0, eff_schema)
                save_state(
                    paths,
                    {
                        "activeRepoId": target_repo,
                        "activeSchema": eff_schema,
                        "enabled": True,
                        "rimeNeedsRedeploy": False,
                    },
                )
                state_committed = True
                host_set_uncommitted_core_deploy(host, False)
                await check_reconcile_ibus(host, paths, force_restart=True)
                host.set_task("idle", "done", f"{meta['name']} 已就绪并自动启用", 100)
            except BaseException:
                host_set_uncommitted_core_deploy(host, False)
                if state_committed:
                    try:
                        replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                    except BaseException:
                        pass
                if was_unready:
                    try:
                        await run_ephemeral_worker(purge_rime_build_dir_safely, paths)
                    except BaseException:
                        pass
                if pause_attempted:
                    await _recover_ibus_safely(host, paths, force_restart=True)
                raise
        except BaseException as e:
            host_set_uncommitted_core_deploy(host, False)
            if await host_handle_download_interrupt(host, e):
                return
            host_clear_download_session(host)
            host.set_task("error", "error", str(e), 0)
            raise
        finally:
            host_set_uncommitted_core_deploy(host, False)
            host_clear_download_session(host)


async def install_and_activate_repo(host: HostContext, repo_id: str) -> None:
    from .repos import (
        assemble_rime_workspace,
        download_repo,
        is_repo_download_resumable,
        load_recommended_repos,
        run_rime_deploy_subprocess,
    )
    from .runtime import download_and_install_runtime

    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if repo_id not in catalog:
            raise ValueError(f"未知词库方案：{repo_id}")
        meta = catalog[repo_id]
        cur_st = load_state(paths)
        if meta["kind"] != "schema-pack" and not is_core_assets_configurable(paths, cur_st):
            raise ValueError("请先初始化核心词库引擎")
        was_uninitialized = not bool(cur_st.get("activeRepoId"))
        repo_resumable = is_repo_download_resumable(meta, prefer_upstream=False)
        rt_absent_before = not paths.librime_so.is_file()
        host_start_download_session(host, 
            repo_id,
            "repo",
            resumable=repo_resumable,
            extra_meta={
                "runtimeWasAbsent": None if host.task.get("status") == "paused" else rt_absent_before,
            },
        )
        if host._dl_session_meta.get("runtimeWasAbsent") is None:
            host._dl_session_meta["runtimeWasAbsent"] = rt_absent_before

        try:
            if not paths.librime_so.is_file():
                host.set_task("running", "downloading", "正在自动准备 librime 核心运行时...", 5)

                def _rt_p(done: int, total: int) -> None:
                    pct = 5 + (int(done * 15 / total) if total > 0 else 8)
                    host.set_task("running", "downloading", f"正在下载核心运行时 ({done // 1024} KiB)...", pct)

                await run_ephemeral_worker(download_and_install_runtime, host.plugin_dir, paths, None, _rt_p, None)

            host.set_task("running", "downloading", f"正在拉取 {meta['name']}...", 22)

            def _progress(done: int, total: int) -> None:
                pct = 22 + (int(done * 46 / total) if total > 0 else 23)
                mb = done / (1024 * 1024)
                if total >= 1024 * 1024:
                    host.set_task("running", "downloading", f"正在下载 {meta['name']} ({mb:.1f} / {total / (1024 * 1024):.1f} MiB)...", pct)
                else:
                    host.set_task("running", "downloading", f"正在下载 {meta['name']} ({done // 1024} KiB)...", pct)

            from .repos import purge_rime_build_dir_safely
            from .shuangpin import resolve_effective_rime_schema

            await run_ephemeral_worker(download_repo, host.plugin_dir, paths, repo_id, None, _progress)
            host_enter_deploy_phase(host, f"正在编译部署 Rime 词库（{meta['name']}）...", 74)
            st = load_state(paths)
            was_unready = not is_core_engine_ready(paths, st)
            snap_present, snap_absent = _capture_lexicon_state_snapshot(st)
            if meta["kind"] == "schema-pack":
                if was_unready:
                    host_set_uncommitted_core_deploy(host, True)
                planned_schema = resolve_effective_rime_schema(str(meta.get("defaultSchema") or "rime_ice"), st)
                pause_attempted = False
                state_committed = False
                try:
                    if paths.librime_so.is_file():
                        pause_attempted = True
                        await host.pause_core_before_rime_deploy(paths)
                        asm_schema = await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths, repo_id)
                        eff_schema = asm_schema if isinstance(asm_schema, str) and asm_schema.strip() else planned_schema
                        await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths, 180.0, eff_schema)
                    else:
                        eff_schema = planned_schema
                    save_state(
                        paths,
                        {
                            "activeRepoId": repo_id,
                            "activeSchema": eff_schema,
                            "enabled": True,
                            "rimeNeedsRedeploy": False,
                        },
                    )
                    state_committed = True
                    host_set_uncommitted_core_deploy(host, False)
                    if pause_attempted:
                        await check_reconcile_ibus(host, paths, force_restart=True)
                except BaseException:
                    host_set_uncommitted_core_deploy(host, False)
                    if state_committed:
                        try:
                            replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                        except BaseException:
                            pass
                    if was_unready:
                        try:
                            await run_ephemeral_worker(purge_rime_build_dir_safely, paths)
                        except BaseException:
                            pass
                    if pause_attempted:
                        await _recover_ibus_safely(host, paths, force_restart=True)
                    raise
            else:
                addons = list(dict.fromkeys([*(st.get("enabledAddons") or []), repo_id]))
                pause_attempted = False
                state_committed = False
                try:
                    save_state(paths, {"enabledAddons": addons})
                    state_committed = True
                    st_now = load_state(paths)
                    if st_now.get("activeRepoId") and paths.librime_so.is_file():
                        pause_attempted = True
                        await host.pause_core_before_rime_deploy(paths)
                        await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                        await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                        await check_reconcile_ibus(host, paths, force_restart=True)
                except BaseException:
                    if state_committed:
                        try:
                            replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                        except BaseException:
                            pass
                    if pause_attempted:
                        await _recover_ibus_safely(host, paths, force_restart=True)
                    raise
            host.set_task("idle", "done", f"{meta['name']} 已就绪", 100)
        except BaseException as e:
            host_set_uncommitted_core_deploy(host, False)
            if await host_handle_download_interrupt(host, e):
                return
            host_clear_download_session(host)
            host.set_task("error", "error", str(e), 0)
            raise
        finally:
            host_set_uncommitted_core_deploy(host, False)
            host_clear_download_session(host)


async def activate_repo(host: HostContext, repo_id: str, enabled: bool = True) -> None:
    from .repos import assemble_rime_workspace, load_recommended_repos, purge_rime_build_dir_safely, run_rime_deploy_subprocess
    from .shuangpin import resolve_effective_rime_schema

    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if repo_id not in catalog:
            raise ValueError(f"未知词库方案：{repo_id}")
        meta = catalog[repo_id]
        st = load_state(paths)
        if meta["kind"] != "schema-pack" and not is_core_assets_configurable(paths, st):
            raise ValueError("请先初始化核心词库引擎")

        was_unready = not is_core_engine_ready(paths, st)
        snap_present, snap_absent = _capture_lexicon_state_snapshot(st)
        pause_attempted = False
        state_committed = False
        if meta["kind"] == "schema-pack":
            planned_schema = resolve_effective_rime_schema(str(meta.get("defaultSchema") or "rime_ice"), st)
            next_enabled = True if bool(enabled) else bool(st.get("enabled", False))
            if paths.librime_so.is_file():
                host.set_task("running", "deploying", "正在重新部署 Rime 方案...", 60)
                if was_unready:
                    host_set_uncommitted_core_deploy(host, True)
                try:
                    pause_attempted = True
                    await host.pause_core_before_rime_deploy(paths)
                    asm_schema = await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths, repo_id)
                    eff_schema = asm_schema if isinstance(asm_schema, str) and asm_schema.strip() else planned_schema
                    await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths, 180.0, eff_schema)
                    save_state(
                        paths,
                        {
                            "activeRepoId": repo_id,
                            "activeSchema": eff_schema,
                            "enabled": next_enabled,
                            "rimeNeedsRedeploy": False,
                        },
                    )
                    state_committed = True
                    host_set_uncommitted_core_deploy(host, False)
                    await check_reconcile_ibus(host, paths, force_restart=True)
                    host.set_task("idle", "done", "Rime 方案已切换生效", 100)
                except BaseException as e:
                    host_set_uncommitted_core_deploy(host, False)
                    if state_committed:
                        try:
                            replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                        except BaseException:
                            pass
                    if was_unready:
                        try:
                            await run_ephemeral_worker(purge_rime_build_dir_safely, paths)
                        except BaseException:
                            pass
                    if pause_attempted:
                        await _recover_ibus_safely(host, paths, force_restart=True)
                    host.set_task("error", "error", str(e), 0)
                    raise
            else:
                save_state(
                    paths,
                    {
                        "activeRepoId": repo_id,
                        "activeSchema": planned_schema,
                        "enabled": False,
                    },
                )
            return

        cur = [a for a in (st.get("enabledAddons") or []) if a != repo_id]
        if enabled:
            cur.append(repo_id)
        save_state(paths, {"enabledAddons": cur})
        state_committed = True

        if load_state(paths).get("activeRepoId") and paths.librime_so.is_file():
            host.set_task("running", "deploying", "正在重新部署 Rime 方案...", 60)
            try:
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                await check_reconcile_ibus(host, paths, force_restart=True)
                host.set_task("idle", "done", "Rime 方案已切换生效", 100)
            except BaseException as e:
                if state_committed:
                    try:
                        replace_state_fields_atomic(paths, snap_present, snap_absent, bump_reload_epoch=True)
                    except BaseException:
                        pass
                if pause_attempted:
                    await _recover_ibus_safely(host, paths, force_restart=True)
                host.set_task("error", "error", str(e), 0)
                raise


async def update_repo(host: HostContext, repo_id: str) -> None:
    from .repos import (
        assemble_rime_workspace,
        download_repo,
        is_repo_workspace_synced,
        load_recommended_repos,
        run_rime_deploy_subprocess,
    )

    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if repo_id not in catalog:
            raise ValueError(f"未知词库方案：{repo_id}")
        meta = catalog[repo_id]
        cur_st = load_state(paths)
        if not is_core_assets_configurable(paths, cur_st):
            raise ValueError("请先初始化核心词库引擎")

        pause_attempted = False
        from .repos import is_repo_download_resumable

        upd_resumable = is_repo_download_resumable(meta, prefer_upstream=True)
        host.set_task("running", "downloading", f"正在检查 {meta['name']} 版本更新...", 10)
        host_start_download_session(host, repo_id, "repo_update", resumable=upd_resumable)
        try:
            def _progress(done: int, total: int) -> None:
                pct = 16 + (int(done * 52 / total) if total > 0 else 26)
                mb = done / (1024 * 1024)
                if total >= 1024 * 1024:
                    host.set_task("running", "downloading", f"正在更新 {meta['name']} ({mb:.1f} / {total / (1024 * 1024):.1f} MiB)...", pct)
                else:
                    host.set_task("running", "downloading", f"正在更新 {meta['name']} ({done // 1024} KiB)...", pct)

            dl_info = await run_ephemeral_worker(download_repo, host.plugin_dir, paths, repo_id, None, _progress, True)
            host_enter_deploy_phase(host, f"正在重新编译部署 Rime 词库（{meta['name']}）...", 76)
            is_unchanged = isinstance(dl_info, dict) and bool(dl_info.get("unchanged"))
            st_now = load_state(paths)
            active_id = st_now.get("activeRepoId")
            enabled_addons = set(st_now.get("enabledAddons") or [])
            is_active_target = (
                bool(active_id)
                and paths.librime_so.is_file()
                and (
                    (meta["kind"] == "schema-pack" and repo_id == active_id)
                    or (meta["kind"] == "dict-addon" and repo_id in enabled_addons)
                )
            )
            if is_unchanged and (not is_active_target or is_repo_workspace_synced(paths, meta, repo_id, st_now)):
                host.set_task("idle", "up_to_date", f"{meta['name']} 已是最新", 100)
                return

            if is_active_target:
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                if bool(st_now.get("rimeNeedsRedeploy")):
                    save_state(paths, {"rimeNeedsRedeploy": False})
                await check_reconcile_ibus(host, paths, force_restart=True)
            host.set_task("idle", "done", f"{meta['name']} 更新完成", 100)
        except BaseException as e:
            if not pause_attempted and await host_handle_download_interrupt(host, e):
                return
            host_clear_download_session(host)
            rec_err = await _recover_ibus_safely(host, paths, force_restart=True) if pause_attempted else ""
            msg = str(e) or e.__class__.__name__
            if rec_err:
                msg = f"{msg} (服务恢复异常: {rec_err})"
            host.set_task("error", "error", msg, 0)
            if rec_err:
                raise RuntimeError(msg) from e
            raise
        finally:
            host_clear_download_session(host)


def _snapshot_tree(src: Path, dst: Path) -> None:
    from .repos import snapshot_rime_user_tree

    snapshot_rime_user_tree(src, dst)


def _purge_path(target: Path) -> None:
    purge_entry_no_follow(target)


def _restore_rime_user_preserving_live_user_files(
    backup_dir: Path,
    rime_user_dir: Path,
    tx_token: str,
    user: Any = None,
) -> None:
    from .repos import restore_rime_user_preserving_live_user_files

    restore_rime_user_preserving_live_user_files(backup_dir, rime_user_dir, tx_token, user=user)

async def uninstall_repo(host: HostContext, repo_id: str) -> None:
    import os
    import time
    from .repos import (
        assemble_rime_workspace,
        clean_managed_rime_user_entries,
        ensure_managed_manifest_migrated,
        load_installed_repos,
        preflight_rime_workspace_safety,
        purge_rime_build_dir_safely,
        remove_repo,
        resolve_safe_repo_path,
        run_rime_deploy_subprocess,
        save_installed_repos,
        validate_repo_id,
        verify_addon_stems_absent_from_workspace,
    )

    async with host.lock():
        paths = host.paths()
        meta = validate_repo_id(host.plugin_dir, repo_id)
        safe_id = str(meta["id"])
        kind = str(meta.get("kind") or "")
        label = str(meta.get("name") or safe_id)

        # Unified upfront safety preflight BEFORE any repo delete, state write, or build/ cleanup (B3-1 + H06)!
        repo_target = resolve_safe_repo_path(paths, safe_id)
        preflight_rime_workspace_safety(paths, check_repos_root=True)
        st_before = load_state(paths)
        prev_installed = load_installed_repos(paths)
        snap_present, snap_absent = _capture_lexicon_state_snapshot(st_before)
        tx_token = f"{os.getpid()}-{time.time_ns()}"

        # ======================================================================
        # Case A: Uninstalling the currently selected primary schema-pack (H06 transactional!)
        # ======================================================================
        if kind == "schema-pack" and st_before.get("activeRepoId") == safe_id:
            staged_repo = paths.repos_dir / f".removing-{safe_id}-{tx_token}"
            backup_rime_user = paths.data_dir / f".rime-user-tx-{tx_token}"
            pause_attempted = False
            snapshot_created = False
            moved_repo = False
            index_attempted = False
            state_attempted = False
            committed = False

            try:
                host.set_task("running", "deploying", f"正在卸载主方案 {label}...", 50)
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)

                await run_ephemeral_worker(ensure_managed_manifest_migrated, paths)
                if paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink():
                    await run_ephemeral_worker(_snapshot_tree, paths.rime_user_dir, backup_rime_user)
                    snapshot_created = True

                await run_ephemeral_worker(clean_managed_rime_user_entries, paths, True)
                if repo_target.exists() or repo_target.is_symlink():
                    repo_target.rename(staged_repo)
                    moved_repo = True
                    invalidate_tree_bytes_cache(paths.repos_dir)

                if safe_id in prev_installed:
                    next_inst = dict(prev_installed)
                    next_inst.pop(safe_id, None)
                    index_attempted = True
                    save_installed_repos(paths, next_inst)

                def _apply_primary_cascade(cur_st: dict[str, Any]) -> dict[str, Any]:
                    cascade = _build_rime_disable_cascade(host.plugin_dir, paths, cur_st, clear_repos=False)
                    cascade["activeRepoId"] = None
                    cascade["activeSchema"] = "rime_ice"
                    cascade["rimeNeedsRedeploy"] = False
                    return cascade

                state_attempted = True
                update_state_atomic(paths, _apply_primary_cascade)
                await check_reconcile_ibus(host, paths, force_restart=True)
                committed = True
            except BaseException as exc:
                rb_errors: list[str] = []
                try:
                    await host.pause_core_before_rime_deploy(paths)
                except BaseException:
                    pass
                ws_restored = not snapshot_created
                if moved_repo and (staged_repo.exists() or staged_repo.is_symlink()):
                    try:
                        if not repo_target.exists() and not repo_target.is_symlink():
                            staged_repo.rename(repo_target)
                            invalidate_tree_bytes_cache(paths.repos_dir)
                    except BaseException as rb_e:
                        rb_errors.append(f"restore repo: {rb_e}")
                if snapshot_created and backup_rime_user.is_dir():
                    try:
                        await run_ephemeral_worker(
                            _restore_rime_user_preserving_live_user_files,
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
                if index_attempted:
                    try:
                        save_installed_repos(paths, prev_installed)
                    except BaseException as rb_e:
                        rb_errors.append(f"restore index: {rb_e}")
                if ws_restored and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                    try:
                        await run_ephemeral_worker(_purge_path, backup_rime_user)
                    except BaseException:
                        pass
                rec_err = await _recover_ibus_safely(host, paths, force_restart=True) if pause_attempted else ""
                if rec_err:
                    rb_errors.append(f"recover ibus: {rec_err}")
                msg = str(exc) or exc.__class__.__name__
                if rb_errors:
                    msg = f"{msg} (回滚异常: {'; '.join(rb_errors)})"
                host.set_task("error", "error", msg, 0)
                if rb_errors:
                    raise RuntimeError(msg) from exc
                raise

            if committed:
                cleanup_warn = ""
                try:
                    if moved_repo and (staged_repo.exists() or staged_repo.is_symlink()):
                        await run_ephemeral_worker(_purge_path, staged_repo)
                    if snapshot_created and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                        await run_ephemeral_worker(_purge_path, backup_rime_user)
                    from .repos import _list_repo_stage_residues
                    for sp in _list_repo_stage_residues(paths.repos_dir, safe_id):
                        await run_ephemeral_worker(purge_entry_no_follow, sp, paths.repos_dir)
                    invalidate_tree_bytes_cache(paths.data_dir)
                except BaseException as cl_exc:
                    cleanup_warn = f"（临时备份清理警告：{cl_exc}）"
                host.set_task("idle", "done", f"{label} 已卸载{cleanup_warn}", 100)
            return

        prev_addons = [str(a) for a in (st_before.get("enabledAddons") or []) if isinstance(a, str)]
        was_enabled_addon = safe_id in prev_addons
        active_primary = str(st_before.get("activeRepoId") or "").strip()
        primary_installed = (
            bool(active_primary)
            and (paths.repos_dir / active_primary).is_dir()
            and not (paths.repos_dir / active_primary).is_symlink()
        )
        needs_redeploy = was_enabled_addon and primary_installed and paths.librime_so.is_file()

        # Collect addon stems BEFORE staging/removing repo_target so we can verify complete removal from workspace!
        removed_addon_stems: list[str] = []
        if was_enabled_addon and repo_target.is_dir() and not repo_target.is_symlink():
            for df in sorted(repo_target.glob("*.dict.yaml")):
                if not df.is_symlink() and df.is_file():
                    removed_addon_stems.append(df.name[: -len(".dict.yaml")])

        # ======================================================================
        # Case B1: Uninstalling an inactive repo (not in enabledAddons, not active primary)
        # ======================================================================
        if not was_enabled_addon:
            await run_ephemeral_worker(remove_repo, host.plugin_dir, paths, safe_id, False)
            return

        # ======================================================================
        # Case B2 & Case C: Transactional uninstall of an enabled dict-addon
        # (Unified for BOTH offline missing-librime [B2] and online redeploy [C] — fixes B3-1, H04, H02, H05, H06!)
        # ======================================================================
        staged_repo = paths.repos_dir / f".removing-{safe_id}-{tx_token}"
        backup_rime_user = paths.data_dir / f".rime-user-tx-{tx_token}"

        pause_attempted = False
        moved_repo = False
        snapshot_created = False
        state_attempted = False
        index_attempted = False
        committed = False

        try:
            if needs_redeploy:
                host.set_task("running", "deploying", f"正在卸载 {label} 并重新编译 Rime 工作区...", 62)
                pause_attempted = True
                await host.pause_core_before_rime_deploy(paths)

            # STEP 1 (H04 CRITICAL): Migrate legacy pre-manifest provenance BEFORE renaming repo_target or mutating enabledAddons!
            if paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink():
                await run_ephemeral_worker(ensure_managed_manifest_migrated, paths)
                await run_ephemeral_worker(_snapshot_tree, paths.rime_user_dir, backup_rime_user)
                snapshot_created = True

            # STEP 2: Stage repo removal via O(1) rename
            if repo_target.exists() or repo_target.is_symlink():
                repo_target.rename(staged_repo)
                moved_repo = True
                invalidate_tree_bytes_cache(paths.repos_dir)

            # STEP 3: Atomically strip addon from enabledAddons (and set rimeNeedsRedeploy if runtime is currently absent)
            state_attempted = True
            if needs_redeploy:
                update_state_atomic(
                    paths,
                    lambda cur_st: {
                        "enabledAddons": [
                            str(a) for a in (cur_st.get("enabledAddons") or []) if isinstance(a, str) and a != safe_id
                        ]
                    },
                )
            elif primary_installed:
                update_state_atomic(
                    paths,
                    lambda cur_st: {
                        "enabledAddons": [
                            str(a) for a in (cur_st.get("enabledAddons") or []) if isinstance(a, str) and a != safe_id
                        ],
                        "rimeNeedsRedeploy": True,
                        "reloadEpoch": int(cur_st.get("reloadEpoch") or 0) + 1,
                    },
                )
            else:
                update_state_atomic(
                    paths,
                    lambda cur_st: {
                        "enabledAddons": [
                            str(a) for a in (cur_st.get("enabledAddons") or []) if isinstance(a, str) and a != safe_id
                        ],
                        "rimeNeedsRedeploy": False,
                    },
                )

            # STEP 4: Re-assemble workspace (NEVER swallowing errors!) and verify addon stems & import_tables are gone!
            if primary_installed:
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(
                    verify_addon_stems_absent_from_workspace,
                    host.plugin_dir,
                    paths,
                    removed_addon_stems,
                )
            else:
                # No primary schema installed: safely invalidate stale build/ with anti-symlink boundary guard
                await run_ephemeral_worker(purge_rime_build_dir_safely, paths)

            # STEP 5: Compile with librime (if runtime installed) or purge stale build/ (if offline)
            if needs_redeploy:
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
            else:
                await run_ephemeral_worker(purge_rime_build_dir_safely, paths)

            # STEP 6: Update repos-installed.json index
            if safe_id in prev_installed:
                next_inst = dict(prev_installed)
                next_inst.pop(safe_id, None)
                index_attempted = True
                save_installed_repos(paths, next_inst)

            # STEP 7: Reconcile IBus & core daemon BEFORE marking committed!
            if needs_redeploy:
                await check_reconcile_ibus(host, paths, force_restart=True)
            committed = True
        except BaseException as exc:
            # H02-1 + H02-2 + H02-3 + H03-2 + H03-3: Independent multi-resource rollback; failure in one NEVER blocks others!
            rb_errors: list[str] = []
            if pause_attempted:
                try:
                    # H03-2: If check_reconcile_ibus spawned a new daemon before failing, stop it BEFORE rolling back rime-user/!
                    await host.pause_core_before_rime_deploy(paths)
                except BaseException as stop_e:
                    rb_errors.append(f"re-pause daemon before rollback: {stop_e}")

            repo_restored = not moved_repo
            workspace_restored = not snapshot_created

            # 1) Independently restore staged_repo -> repo_target
            if moved_repo and (staged_repo.exists() or staged_repo.is_symlink()):
                try:
                    if not repo_target.exists() and not repo_target.is_symlink():
                        staged_repo.rename(repo_target)
                        repo_restored = True
                        invalidate_tree_bytes_cache(paths.repos_dir)
                except BaseException as rb_e:
                    rb_errors.append(f"restore repo (kept at {staged_repo.name}): {rb_e}")

            # 2) Independently restore rime-user workspace while preserving live user files & custom_phrase.txt
            if snapshot_created and backup_rime_user.is_dir():
                try:
                    await run_ephemeral_worker(
                        _restore_rime_user_preserving_live_user_files,
                        backup_rime_user,
                        paths.rime_user_dir,
                        tx_token,
                        paths.user,
                    )
                    workspace_restored = True
                except BaseException as rb_e:
                    rb_errors.append(f"restore rime-user (backup kept at {backup_rime_user.name}): {rb_e}")

            # 3) Independently restore lexicon-scoped state fields (even if step 1 or step 2 failed!)
            if state_attempted:
                try:
                    lex_only_keys = (
                        "enabledAddons",
                        "activeRepoId",
                        "activeSchema",
                        "enabled",
                        "shuangpin",
                        "reloadEpoch",
                        "rimeNeedsRedeploy",
                    )
                    lex_present = {k: snap_present[k] for k in lex_only_keys if k in snap_present}
                    lex_absent = [k for k in lex_only_keys if k in snap_absent]
                    replace_state_fields_atomic(paths, lex_present, lex_absent, bump_reload_epoch=True)
                except BaseException as rb_e:
                    rb_errors.append(f"restore state: {rb_e}")

            # 4) Independently restore repos-installed.json (even if earlier steps failed!)
            if index_attempted:
                try:
                    save_installed_repos(paths, prev_installed)
                except BaseException as rb_e:
                    rb_errors.append(f"restore repos index: {rb_e}")

            # 5) Only purge backup_rime_user when workspace_restored succeeded
            if workspace_restored and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                try:
                    await run_ephemeral_worker(_purge_path, backup_rime_user)
                except BaseException:
                    pass

            # 6) Always attempt daemon/IBus recovery if pause was attempted, and ALWAYS exit "running" task status!
            rec_err = ""
            if pause_attempted:
                rec_err = await _recover_ibus_safely(host, paths, force_restart=True)
                if rec_err:
                    rb_errors.append(f"recover ibus: {rec_err}")

            base_msg = str(exc) or exc.__class__.__name__
            full_msg = f"{base_msg} (回滚详情: {'; '.join(rb_errors)})" if rb_errors else base_msg
            host.set_task("error", "error", full_msg, 0)
            import asyncio as _asyncio
            if rb_errors and not isinstance(exc, _asyncio.CancelledError):
                raise RuntimeError(full_msg) from exc
            raise

        # Post-commit garbage collection: protected so cleanup errors NEVER leave task stuck in "running" (H02-2)!
        if committed:
            cleanup_warn = ""
            try:
                if moved_repo and (staged_repo.exists() or staged_repo.is_symlink()):
                    await run_ephemeral_worker(_purge_path, staged_repo)
                if snapshot_created and (backup_rime_user.exists() or backup_rime_user.is_symlink()):
                    await run_ephemeral_worker(_purge_path, backup_rime_user)
                from .repos import _list_repo_stage_residues
                for sp in _list_repo_stage_residues(paths.repos_dir, safe_id):
                    await run_ephemeral_worker(purge_entry_no_follow, sp, paths.repos_dir)
                invalidate_tree_bytes_cache(paths.data_dir)
            except BaseException as cl_exc:
                cleanup_warn = f"（暂存清理警告：{cl_exc}）"
            if needs_redeploy:
                host.set_task("idle", "done", f"{label} 已卸载并完成重编译{cleanup_warn}", 100)


async def redeploy_rime(host: HostContext) -> None:
    from .repos import assemble_rime_workspace, run_rime_deploy_subprocess

    async with host.lock():
        paths = host.paths()
        host.set_task("running", "deploying", "正在重新编译部署 Rime 工作区...", 50)
        pause_attempted = False
        try:
            pause_attempted = True
            await host.pause_core_before_rime_deploy(paths)
            await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
            await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
            await check_reconcile_ibus(host, paths, force_restart=True)
            host.set_task("idle", "done", "Rime 重新部署完成", 100)
        except BaseException as e:
            rec_err = await _recover_ibus_safely(host, paths, force_restart=True) if pause_attempted else ""
            msg = str(e) or e.__class__.__name__
            if rec_err:
                msg = f"{msg} (服务恢复异常: {rec_err})"
            host.set_task("error", "error", msg, 0)
            if rec_err:
                raise RuntimeError(msg) from e
            raise


async def get_custom_phrases(host: HostContext) -> list[dict[str, Any]]:
    from .custom_phrase import list_phrases

    return list_phrases(host.paths())


async def save_custom_phrase(host: HostContext, word: str, code: str, weight: int = 100000) -> list[dict[str, Any]]:
    from .custom_phrase import upsert_phrase

    async with host.lock():
        paths = host.paths()
        if not is_core_assets_configurable(paths, load_state(paths)):
            raise ValueError("请先初始化核心词库引擎")
        from .shuangpin import normalize_shuangpin_state, sync_custom_phrase_double

        items = upsert_phrase(paths, word, code, weight)
        st = load_state(paths)
        sync_custom_phrase_double(paths, normalize_shuangpin_state(st)["scheme"])
        update_state_atomic(paths, lambda cur: {"reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1})
        await host.notify_core_reload(paths)
        return items


async def remove_custom_phrase(host: HostContext, word: str, code: str) -> list[dict[str, Any]]:
    from .custom_phrase import delete_phrase

    async with host.lock():
        paths = host.paths()
        if not is_core_assets_configurable(paths, load_state(paths)):
            raise ValueError("请先初始化核心词库引擎")
        from .shuangpin import normalize_shuangpin_state, sync_custom_phrase_double

        items = delete_phrase(paths, word, code)
        st = load_state(paths)
        sync_custom_phrase_double(paths, normalize_shuangpin_state(st)["scheme"])
        update_state_atomic(paths, lambda cur: {"reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1})
        await host.notify_core_reload(paths)
        return items


async def preview_candidates(
    host: HostContext,
    pinyin: str,
    traditional: bool = False,
    schema_id: str | None = None,
) -> dict[str, Any]:
    paths = host.paths()
    clean = "".join(ch for ch in (pinyin or "").strip().lower() if 0x21 <= ord(ch) <= 0x7E)[:48]
    if not clean:
        return {"input": "", "preedit": "", "candidates": []}
    if not paths.librime_so.is_file() or not (paths.rime_user_dir / "build" / "default.yaml").is_file():
        raise ValueError("运行时或 Rime 方案尚未部署就绪")
    req_schema = str(schema_id).strip()[:64] if isinstance(schema_id, str) and schema_id.strip() else ""
    if await host.ensure_core_daemon(paths):
        ipc_payload: dict[str, Any] = {"action": "preview_pinyin", "pinyin": clean, "traditional": bool(traditional)}
        if req_schema:
            ipc_payload["schema"] = req_schema
        ipc_res = await async_send_ibus_command(paths.ibus_socket_file, ipc_payload)
        if ipc_res.get("ok"):
            return {
                "input": clean,
                "preedit": str(ipc_res.get("preedit") or ""),
                "candidates": [str(x) for x in (ipc_res.get("candidates") or [])],
            }

    st = load_state(paths)
    schema = req_schema or str(st.get("activeSchema") or "rime_ice")
    script = "\n".join([
        "import json, sys",
        "from pathlib import Path",
        f"sys.path.insert(0, {str(host.plugin_dir / 'py_modules')!r})",
        "from keyboard_buddy.rime_api import RimeLibrary",
        f"lib = RimeLibrary(Path({str(paths.librime_so)!r}))",
        f"lib.initialize(Path({str(paths.shared_data_dir)!r}), Path({str(paths.rime_user_dir)!r}))",
        f"sid = lib.create_session({schema!r})",
        f"lib.set_simplified(sid, {not bool(traditional)!r})",
        f"lib.set_input(sid, {clean!r})",
        "snap = lib.get_context_snapshot(sid)",
        "pre = snap.preedit",
        "cands = []",
        "for _ in range(13):",
        "    cands.extend([c.text for c in snap.candidates if c.text and c.text not in cands])",
        "    if snap.is_last_page or len(cands) >= 60 or not lib.change_page(sid, False):",
        "        break",
        "    snap = lib.get_context_snapshot(sid)",
        f"out = {{'input': {clean!r}, 'preedit': pre, 'candidates': cands[:60]}}",
        "lib.destroy_session(sid)",
        "lib.finalize()",
        "print(json.dumps(out, ensure_ascii=False))",
    ])
    rc, out_s, err_s = await async_run_as_target_user(["/usr/bin/python3", "-c", script], paths.user, None, 15.0)
    if rc != 0:
        raise RuntimeError((err_s or out_s or "试打查询失败").strip()[-300:])
    lines = [ln for ln in out_s.splitlines() if ln.strip().startswith("{")]
    return json.loads(lines[-1]) if lines else {"input": clean, "preedit": "", "candidates": []}


async def get_licenses(host: HostContext) -> dict[str, Any]:
    import asyncio
    from .licenses_catalog import build_licenses_catalog

    return await asyncio.to_thread(build_licenses_catalog, host.plugin_dir, host.paths())


async def get_license_document(
    host: HostContext,
    doc_id: str,
    offset: int = 0,
    limit: int = 32768,
) -> dict[str, Any]:
    import asyncio
    from .licenses_catalog import read_whitelisted_license_document

    return await asyncio.to_thread(
        read_whitelisted_license_document,
        host.plugin_dir,
        host.paths(),
        doc_id,
        offset,
        limit,
    )


async def set_shuangpin_config(host: HostContext, patch: dict[str, Any]) -> None:
    from .repos import assemble_rime_workspace, load_recommended_repos, run_rime_deploy_subprocess
    from .shuangpin import (
        SHUANGPIN_DISPLAY_NAMES,
        VALID_SHUANGPIN_SCHEMES,
        are_all_shuangpin_schemas_prebuilt,
        normalize_shuangpin_state,
        resolve_effective_rime_schema,
        sync_custom_phrase_double,
    )

    async with host.lock():
        paths = host.paths()
        st = load_state(paths)
        if not is_core_assets_configurable(paths, st):
            raise ValueError("请先初始化核心词库引擎")

        raw_sp = st.get("shuangpin")
        sp_dict = raw_sp if isinstance(raw_sp, dict) else {}
        cur = normalize_shuangpin_state(st)
        hints_pref = bool(
            sp_dict["keycapHintsPref"]
            if "keycapHintsPref" in sp_dict
            else sp_dict.get("keycapHints", True)
        )
        p = patch if isinstance(patch, dict) else {}
        nxt_enabled = cur["enabled"]
        if "enabled" in p and p["enabled"] is not None:
            nxt_enabled = bool(p["enabled"])
        nxt_scheme = cur["scheme"]
        if "scheme" in p and p["scheme"] is not None:
            cand_sc = str(p["scheme"]).strip().lower()
            if cand_sc in VALID_SHUANGPIN_SCHEMES:
                nxt_scheme = cand_sc
        if "keycapHints" in p and p["keycapHints"] is not None and nxt_enabled:
            hints_pref = bool(p["keycapHints"])
        nxt: dict[str, Any] = {
            "enabled": nxt_enabled,
            "scheme": nxt_scheme,
            "keycapHints": hints_pref if nxt_enabled else False,
            "keycapHintsPref": hints_pref,
        }

        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        active_repo = str(st.get("activeRepoId") or "rime-ice")
        base_default = str((catalog.get(active_repo) or {}).get("defaultSchema") or "rime_ice")
        next_effective_schema = resolve_effective_rime_schema(base_default, {"shuangpin": nxt})
        prev_effective_schema = str(st.get("activeSchema") or base_default)
        schema_changed = (
            nxt["enabled"] != cur["enabled"]
            or (nxt["enabled"] and nxt["scheme"] != cur["scheme"])
            or next_effective_schema != prev_effective_schema
        )

        if nxt["scheme"] != cur["scheme"] or schema_changed:
            sync_custom_phrase_double(paths, nxt["scheme"])

        needs_one_time_prebuild = (
            schema_changed
            and paths.librime_so.is_file()
            and bool(st.get("activeRepoId"))
            and not are_all_shuangpin_schemas_prebuilt(paths, base_default)
        )

        # Keep reloadEpoch untouched on prebuilt hot-switches so keyboard-buddy-core takes the
        # in-memory `librime::select_schema` fast path (< 20 ms, zero ibus-daemon restart)!
        save_state(
            paths,
            {
                "shuangpin": nxt,
                "activeSchema": next_effective_schema,
            },
        )

        if needs_one_time_prebuild:
            label = SHUANGPIN_DISPLAY_NAMES.get(nxt["scheme"], "双拼") if nxt["enabled"] else "全拼"
            host.set_task("running", "deploying", "正在首次预编译全拼与四套双拼索引（仅需一次）...", 58)
            try:
                await host.pause_core_before_rime_deploy(paths)
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                await check_reconcile_ibus(host, paths, force_restart=True)
                host.set_task("idle", "done", f"已完成预编译并切换至{label}模式", 100)
            except Exception as e:
                host.set_task("error", "error", str(e), 0)
                raise
        elif schema_changed or nxt["scheme"] != cur["scheme"]:
            await host.notify_core_reload(paths)
