"""Lexicon (Rime runtime, schemas, dictionary add-ons, custom_phrase, licenses & CDN settings) RPC handlers."""
from __future__ import annotations

import json
from pathlib import Path
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .rpc_host import HostContext

from .feature_gates import is_core_assets_configurable
from .ibus_ipc import async_send_ibus_command
from .paths import async_run_as_target_user, load_state, save_state
from .rpc_host import run_ephemeral_worker
from .version import __version__ as PLUGIN_VERSION


async def set_cdn_base_url(host: HostContext, cdn_base_url: str) -> None:
    save_state(host.paths(), {"cdnBaseUrl": (cdn_base_url or "").strip()})


async def set_mirror_prefix(host: HostContext, mirror_prefix: str = "") -> None:
    from .cdn_fetch import validate_mirror_prefix

    cleaned = validate_mirror_prefix(mirror_prefix)
    save_state(host.paths(), {"mirrorPrefix": cleaned})


async def set_enabled(host: HostContext, enabled: bool) -> None:
    paths = host.paths()
    if bool(enabled):
        if not paths.librime_so.is_file():
            raise ValueError("请先下载或导入 librime 运行时")
        if not (paths.rime_user_dir / "build" / "default.yaml").is_file():
            raise ValueError("请先安装并部署至少一个 Rime 词库方案（推荐雾凇拼音）")
        save_state(paths, {"enabled": True})
        await host.reconcile_ibus(paths, force_restart=True)
    else:
        st = load_state(paths)
        bundles = {str(x) for x in (st.get("enabledBundles") or []) if isinstance(x, str)}
        en_on = ("swipe-en-lexicon" in bundles) and (paths.bundles_dir / "swipe-en-lexicon" / "en.json").is_file()
        off_updates: dict[str, Any] = {"enabled": False}
        if not en_on and st.get("swipeEnabled"):
            off_updates["swipeEnabled"] = False
        save_state(paths, off_updates)
        await host.reconcile_ibus(paths, force_restart=True)


async def install_runtime(host: HostContext, custom_url: str = "", custom_sha256: str = "") -> None:
    from .runtime import download_and_install_runtime

    async with host.lock():
        paths = host.paths()
        host.set_task("running", "downloading", "正在下载并校验 librime 运行时...", 5)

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
            host.set_task("idle", "done", "librime 运行时安装完成", 100)
        except Exception as e:
            host.set_task("error", "error", str(e), 0)
            raise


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
            host.set_task("idle", "done", "本地 librime 运行时导入完成", 100)
        except Exception as e:
            host.set_task("error", "error", str(e), 0)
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
    if "swipe-ctc-encoder" in cur_bundles:
        updates["enabledBundles"] = [x for x in cur_bundles if x != "swipe-ctc-encoder"]
    if clear_repos:
        updates["activeRepoId"] = None
        updates["activeSchema"] = "rime_ice"
        updates["enabledAddons"] = []
    else:
        active_repo = str(st.get("activeRepoId") or "").strip()
        catalog = {str(r.get("id") or ""): r for r in load_recommended_repos(plugin_dir)}
        base_default = str((catalog.get(active_repo) or {}).get("defaultSchema") or "rime_ice")
        updates["activeSchema"] = resolve_effective_rime_schema(base_default, {"shuangpin": sp_next})
    if not is_en_swipe_lexicon_active(paths, st) and st.get("swipeEnabled"):
        updates["swipeEnabled"] = False
    return updates


async def remove_runtime_bundle(host: HostContext) -> None:
    from .runtime import remove_runtime

    async with host.lock():
        paths = host.paths()
        st = load_state(paths)
        await host.pause_core_before_rime_deploy(paths)
        await run_ephemeral_worker(remove_runtime, paths)
        save_state(paths, _build_rime_disable_cascade(host.plugin_dir, paths, st, clear_repos=False))
        await host.reconcile_ibus(paths, force_restart=True)


async def remove_rime_core_assets(host: HostContext) -> None:
    from .runtime import remove_rime_core_and_repos

    async with host.lock():
        paths = host.paths()
        st = load_state(paths)
        await host.pause_core_before_rime_deploy(paths)
        await run_ephemeral_worker(remove_rime_core_and_repos, paths)
        save_state(paths, _build_rime_disable_cascade(host.plugin_dir, paths, st, clear_repos=True))
        await host.reconcile_ibus(paths, force_restart=True)


async def bootstrap_core_engine(host: HostContext, repo_id: str = "rime-ice") -> None:
    """1-click pure Lexicon setup: install librime runtime + main Rime schema, deploy, and auto-enable lexicon enhancement."""
    from .repos import assemble_rime_workspace, download_repo, load_recommended_repos, run_rime_deploy_subprocess
    from .runtime import download_and_install_runtime, get_runtime_status

    target_repo = (repo_id or "rime-ice").strip() or "rime-ice"
    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if target_repo not in catalog or catalog[target_repo].get("kind") != "schema-pack":
            raise ValueError(f"未知主力词库方案：{target_repo}")
        meta = catalog[target_repo]

        try:
            rt_st = get_runtime_status(host.plugin_dir, paths)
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

            save_state(
                paths,
                {
                    "activeRepoId": target_repo,
                    "activeSchema": __import__("keyboard_buddy.shuangpin", fromlist=["resolve_effective_rime_schema"]).resolve_effective_rime_schema(str(meta.get("defaultSchema") or "rime_ice"), load_state(paths)),
                },
            )

            host.set_task("running", "deploying", f"正在编译部署 {meta['name']}...", 80)
            await host.pause_core_before_rime_deploy(paths)
            await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
            await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
            save_state(paths, {"enabled": True})
            await host.reconcile_ibus(paths, force_restart=True)
            host.set_task("idle", "done", f"{meta['name']} 已就绪并自动启用", 100)
        except Exception as e:
            host.set_task("error", "error", str(e), 0)
            raise


async def install_and_activate_repo(host: HostContext, repo_id: str) -> None:
    from .repos import assemble_rime_workspace, download_repo, load_recommended_repos, run_rime_deploy_subprocess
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

            await run_ephemeral_worker(download_repo, host.plugin_dir, paths, repo_id, None, _progress)
            st = load_state(paths)
            if meta["kind"] == "schema-pack":
                save_state(
                    paths,
                    {
                        "activeRepoId": repo_id,
                        "activeSchema": __import__("keyboard_buddy.shuangpin", fromlist=["resolve_effective_rime_schema"]).resolve_effective_rime_schema(str(meta.get("defaultSchema") or "rime_ice"), load_state(paths)),
                    },
                )
            else:
                addons = list(dict.fromkeys([*(st.get("enabledAddons") or []), repo_id]))
                save_state(paths, {"enabledAddons": addons})

            st_now = load_state(paths)
            if st_now.get("activeRepoId") and paths.librime_so.is_file():
                host.set_task("running", "deploying", f"正在编译部署 Rime 词库（{meta['name']}）...", 74)
                await host.pause_core_before_rime_deploy(paths)
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                if was_uninitialized and meta["kind"] == "schema-pack":
                    save_state(paths, {"enabled": True})
                await host.reconcile_ibus(paths, force_restart=True)
            host.set_task("idle", "done", f"{meta['name']} 已就绪", 100)
        except Exception as e:
            host.set_task("error", "error", str(e), 0)
            raise


async def activate_repo(host: HostContext, repo_id: str, enabled: bool = True) -> None:
    from .repos import assemble_rime_workspace, load_recommended_repos, run_rime_deploy_subprocess

    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if repo_id not in catalog:
            raise ValueError(f"未知词库方案：{repo_id}")
        meta = catalog[repo_id]
        st = load_state(paths)
        if meta["kind"] != "schema-pack" and not is_core_assets_configurable(paths, st):
            raise ValueError("请先初始化核心词库引擎")
        if meta["kind"] == "schema-pack":
            save_state(
                paths,
                {
                    "activeRepoId": repo_id,
                    "activeSchema": __import__("keyboard_buddy.shuangpin", fromlist=["resolve_effective_rime_schema"]).resolve_effective_rime_schema(str(meta.get("defaultSchema") or "rime_ice"), load_state(paths)),
                },
            )
        else:
            cur = [a for a in (st.get("enabledAddons") or []) if a != repo_id]
            if enabled:
                cur.append(repo_id)
            save_state(paths, {"enabledAddons": cur})

        if load_state(paths).get("activeRepoId") and paths.librime_so.is_file():
            host.set_task("running", "deploying", "正在重新部署 Rime 方案...", 60)
            try:
                await host.pause_core_before_rime_deploy(paths)
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                await host.reconcile_ibus(paths, force_restart=True)
                host.set_task("idle", "done", "Rime 方案已切换生效", 100)
            except Exception as e:
                host.set_task("error", "error", str(e), 0)
                raise


async def update_repo(host: HostContext, repo_id: str) -> None:
    from .repos import assemble_rime_workspace, download_repo, load_recommended_repos, run_rime_deploy_subprocess

    async with host.lock():
        paths = host.paths()
        catalog = {r["id"]: r for r in load_recommended_repos(host.plugin_dir)}
        if repo_id not in catalog:
            raise ValueError(f"未知词库方案：{repo_id}")
        meta = catalog[repo_id]
        cur_st = load_state(paths)
        if not is_core_assets_configurable(paths, cur_st):
            raise ValueError("请先初始化核心词库引擎")

        try:
            host.set_task("running", "downloading", f"正在拉取 {meta['name']} 最新更新...", 16)

            def _progress(done: int, total: int) -> None:
                pct = 16 + (int(done * 52 / total) if total > 0 else 26)
                mb = done / (1024 * 1024)
                if total >= 1024 * 1024:
                    host.set_task("running", "downloading", f"正在更新 {meta['name']} ({mb:.1f} / {total / (1024 * 1024):.1f} MiB)...", pct)
                else:
                    host.set_task("running", "downloading", f"正在更新 {meta['name']} ({done // 1024} KiB)...", pct)

            await run_ephemeral_worker(download_repo, host.plugin_dir, paths, repo_id, None, _progress, True)
            st_now = load_state(paths)
            active_id = st_now.get("activeRepoId")
            enabled_addons = set(st_now.get("enabledAddons") or [])
            needs_redeploy = (
                bool(active_id)
                and paths.librime_so.is_file()
                and (
                    (meta["kind"] == "schema-pack" and repo_id == active_id)
                    or (meta["kind"] == "dict-addon" and repo_id in enabled_addons)
                )
            )
            if needs_redeploy:
                host.set_task("running", "deploying", f"正在重新编译部署 Rime 词库（{meta['name']}）...", 76)
                await host.pause_core_before_rime_deploy(paths)
                await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
                await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
                await host.reconcile_ibus(paths, force_restart=True)
            host.set_task("idle", "done", f"{meta['name']} 更新完成", 100)
        except Exception as e:
            host.set_task("error", "error", str(e), 0)
            raise


def _snapshot_tree(src: Path, dst: Path) -> None:
    import shutil

    if dst.exists() or dst.is_symlink():
        if dst.is_symlink() or not dst.is_dir():
            dst.unlink(missing_ok=True)
        else:
            shutil.rmtree(dst)
    if src.is_dir() and not src.is_symlink():
        shutil.copytree(src, dst, symlinks=True)


def _purge_path(target: Path) -> None:
    import shutil

    if target.exists() or target.is_symlink():
        if target.is_symlink() or not target.is_dir():
            target.unlink(missing_ok=True)
        else:
            shutil.rmtree(target)


async def uninstall_repo(host: HostContext, repo_id: str) -> None:
    import os
    from .paths import atomic_write_json
    from .repos import (
        assemble_rime_workspace,
        clean_managed_rime_user_entries,
        load_installed_repos,
        remove_repo,
        resolve_safe_repo_path,
        run_rime_deploy_subprocess,
        save_installed_repos,
        validate_repo_id,
    )

    async with host.lock():
        paths = host.paths()
        meta = validate_repo_id(host.plugin_dir, repo_id)
        safe_id = str(meta["id"])
        kind = str(meta.get("kind") or "")
        label = str(meta.get("name") or safe_id)
        st_before = load_state(paths)

        # Case A: Uninstalling the currently selected primary schema-pack (active or paused)
        if kind == "schema-pack" and st_before.get("activeRepoId") == safe_id:
            await host.pause_core_before_rime_deploy(paths)
            await run_ephemeral_worker(remove_repo, host.plugin_dir, paths, safe_id, True)
            await run_ephemeral_worker(clean_managed_rime_user_entries, paths, True)
            cascade = _build_rime_disable_cascade(host.plugin_dir, paths, st_before, clear_repos=False)
            cascade["activeRepoId"] = None
            cascade["activeSchema"] = "rime_ice"
            save_state(paths, cascade)
            await host.reconcile_ibus(paths, force_restart=True)
            return

        # Case B: Uninstalling an enabled dict-addon while an active primary schema & librime are ready -> transactional stage + rollback!
        prev_addons = [str(a) for a in (st_before.get("enabledAddons") or []) if isinstance(a, str)]
        was_enabled_addon = safe_id in prev_addons
        active_primary = str(st_before.get("activeRepoId") or "").strip()
        needs_redeploy = (
            was_enabled_addon
            and bool(active_primary)
            and paths.librime_so.is_file()
            and (paths.repos_dir / active_primary).is_dir()
        )
        if not needs_redeploy:
            await run_ephemeral_worker(remove_repo, host.plugin_dir, paths, safe_id, False)
            return

        repo_target = resolve_safe_repo_path(paths, safe_id)
        stage_token = f"{os.getpid()}"
        staged_repo = paths.repos_dir / f".removing-{safe_id}-{stage_token}"
        backup_rime_user = paths.data_dir / f".rime-user-tx-{stage_token}"
        prev_installed = load_installed_repos(paths)

        host.set_task("running", "deploying", f"正在卸载 {label} 并重新编译 Rime 工作区...", 62)
        await host.pause_core_before_rime_deploy(paths)

        moved_repo = False
        if repo_target.exists() or repo_target.is_symlink():
            _purge_path(staged_repo)
            repo_target.rename(staged_repo)
            moved_repo = True

        had_rime_user = paths.rime_user_dir.is_dir() and not paths.rime_user_dir.is_symlink()
        if had_rime_user:
            await run_ephemeral_worker(_snapshot_tree, paths.rime_user_dir, backup_rime_user)

        next_addons = [a for a in prev_addons if a != safe_id]
        save_state(paths, {"enabledAddons": next_addons})

        try:
            await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
            await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
        except Exception as e:
            # Transactional Rollback: restore repo dir, rime-user (including build/), state.json, and restart daemon!
            try:
                if moved_repo and (staged_repo.exists() or staged_repo.is_symlink()):
                    _purge_path(repo_target)
                    staged_repo.rename(repo_target)
                if had_rime_user and backup_rime_user.is_dir():
                    await run_ephemeral_worker(_purge_path, paths.rime_user_dir)
                    backup_rime_user.rename(paths.rime_user_dir)
                atomic_write_json(paths.state_file, st_before, paths.user)
                save_installed_repos(paths, prev_installed)
            finally:
                await run_ephemeral_worker(_purge_path, backup_rime_user)
                await host.reconcile_ibus(paths, force_restart=True)
            host.set_task("error", "error", str(e), 0)
            raise

        # Commit transaction: purge staged repo + workspace backup, update repos-installed.json, and reconcile IBus
        await run_ephemeral_worker(_purge_path, staged_repo)
        await run_ephemeral_worker(_purge_path, backup_rime_user)
        if safe_id in prev_installed:
            next_inst = dict(prev_installed)
            next_inst.pop(safe_id, None)
            save_installed_repos(paths, next_inst)
        await host.reconcile_ibus(paths, force_restart=True)
        host.set_task("idle", "done", f"{label} 已卸载并完成重编译", 100)


async def redeploy_rime(host: HostContext) -> None:
    from .repos import assemble_rime_workspace, run_rime_deploy_subprocess

    async with host.lock():
        paths = host.paths()
        host.set_task("running", "deploying", "正在重新编译部署 Rime 工作区...", 50)
        try:
            await host.pause_core_before_rime_deploy(paths)
            await run_ephemeral_worker(assemble_rime_workspace, host.plugin_dir, paths)
            await run_ephemeral_worker(run_rime_deploy_subprocess, host.plugin_dir, paths)
            await host.reconcile_ibus(paths, force_restart=True)
            host.set_task("idle", "done", "Rime 重新部署完成", 100)
        except Exception as e:
            host.set_task("error", "error", str(e), 0)
            raise


async def get_custom_phrases(host: HostContext) -> list[dict[str, Any]]:
    from .custom_phrase import list_phrases

    return list_phrases(host.paths())


async def save_custom_phrase(host: HostContext, word: str, code: str, weight: int = 100000) -> list[dict[str, Any]]:
    from .custom_phrase import upsert_phrase

    paths = host.paths()
    if not is_core_assets_configurable(paths, load_state(paths)):
        raise ValueError("请先初始化核心词库引擎")
    from .shuangpin import normalize_shuangpin_state, sync_custom_phrase_double

    items = upsert_phrase(paths, word, code, weight)
    st = load_state(paths)
    sync_custom_phrase_double(paths, normalize_shuangpin_state(st)["scheme"])
    save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})
    await host.notify_core_reload(paths)
    return items


async def remove_custom_phrase(host: HostContext, word: str, code: str) -> list[dict[str, Any]]:
    from .custom_phrase import delete_phrase

    paths = host.paths()
    if not is_core_assets_configurable(paths, load_state(paths)):
        raise ValueError("请先初始化核心词库引擎")
    from .shuangpin import normalize_shuangpin_state, sync_custom_phrase_double

    items = delete_phrase(paths, word, code)
    st = load_state(paths)
    sync_custom_phrase_double(paths, normalize_shuangpin_state(st)["scheme"])
    save_state(paths, {"reloadEpoch": int(st.get("reloadEpoch") or 0) + 1})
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


async def get_licenses(host: HostContext) -> dict[str, Any]:
    from .bundles import list_installed_bundle_licenses
    from .repos import load_recommended_repos

    paths = host.paths()
    repos = load_recommended_repos(host.plugin_dir)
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
    source_archive: dict[str, str] = {
        "name": f"keyboard-buddy-{PLUGIN_VERSION}-sources.zip",
        "url": f"https://github.com/ZacharyQin/keyboard-buddy/raw/sources/keyboard-buddy-{PLUGIN_VERSION}-sources.zip",
    }
    notices_path = host.plugin_dir / "dist" / "notices.json"
    if notices_path.is_file():
        try:
            raw_notices = json.loads(notices_path.read_text(encoding="utf-8"))
            sa = raw_notices.get("sourceArchive")
            if isinstance(sa, dict) and sa.get("name") and sa.get("url"):
                source_archive = {"name": str(sa["name"]), "url": str(sa["url"])}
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
        lic = host.plugin_dir / "LICENSE"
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
        "sourceArchive": source_archive,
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
                await host.reconcile_ibus(paths, force_restart=True)
                host.set_task("idle", "done", f"已完成预编译并切换至{label}模式", 100)
            except Exception as e:
                host.set_task("error", "error", str(e), 0)
                raise
        elif schema_changed or nxt["scheme"] != cur["scheme"]:
            await host.notify_core_reload(paths)
