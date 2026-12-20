"""Decky Loader RPC facade for Keyboard Buddy (M1-M4)."""
from __future__ import annotations

import asyncio
import json
import shutil
from pathlib import Path
import sys
from typing import Any

from .custom_phrase import delete_phrase, list_phrases, upsert_phrase
from .ibus_service import install_dropin, query_ibus_status, remove_dropin, sync_ibus_assets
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
        self._bg_lock = asyncio.Lock()

    def _paths(self) -> KBPaths:
        return KBPaths.resolve(self._data_dir_override)

    def _set_task(self, status: str, phase: str = "", message: str = "", progress: int = 0) -> None:
        self._task = {
            "status": status,
            "phase": phase,
            "message": message,
            "progress": max(0, min(100, int(progress))),
        }

    async def _main(self) -> None:
        try:
            import decky  # type: ignore

            self._plugin_dir = Path(decky.DECKY_PLUGIN_DIR)
        except Exception:
            pass
        paths = self._paths()
        sync_ibus_assets(self._plugin_dir, paths)
        st = load_state(paths)
        if st.get("enabled") and paths.librime_so.is_file() and (paths.rime_user_dir / "build" / "default.yaml").is_file():
            await asyncio.to_thread(install_dropin, paths, False)

    async def _unload(self) -> None:
        pass

    async def get_state(self) -> dict[str, Any]:
        paths = self._paths()
        st = load_state(paths)
        rt = get_runtime_status(self._plugin_dir, paths)
        repos = list_catalog_with_status(self._plugin_dir, paths)
        ibus_st = await asyncio.to_thread(query_ibus_status, paths)
        deployed = (paths.rime_user_dir / "build" / "default.yaml").is_file()
        phrases = list_phrases(paths)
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
        }

    async def set_cdn_base_url(self, cdn_base_url: str) -> dict[str, Any]:
        paths = self._paths()
        save_state(paths, {"cdnBaseUrl": (cdn_base_url or "").strip()})
        return await self.get_state()

    async def set_enabled(self, enabled: bool) -> dict[str, Any]:
        paths = self._paths()
        want = bool(enabled)
        if want:
            if not paths.librime_so.is_file():
                raise ValueError("请先下载或导入 librime 运行时")
            if not (paths.rime_user_dir / "build" / "default.yaml").is_file():
                raise ValueError("请先安装并部署至少一个 Rime 词库方案（推荐雾凇拼音）")
            sync_ibus_assets(self._plugin_dir, paths)
            save_state(paths, {"enabled": True})
            await asyncio.to_thread(install_dropin, paths, True)
        else:
            save_state(paths, {"enabled": False})
            await asyncio.to_thread(remove_dropin, paths, True)
        return await self.get_state()

    async def install_runtime(self, custom_url: str = "", custom_sha256: str = "") -> dict[str, Any]:
        async with self._bg_lock:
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
        async with self._bg_lock:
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
            await asyncio.to_thread(remove_dropin, paths, True)
        await asyncio.to_thread(remove_runtime, paths)
        return await self.get_state()

    async def install_and_activate_repo(self, repo_id: str) -> dict[str, Any]:
        async with self._bg_lock:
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
        async with self._bg_lock:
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
        async with self._bg_lock:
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
        if not paths.librime_so.is_file() or not (paths.rime_user_dir / "build" / "default.yaml").is_file():
            raise ValueError("运行时或 Rime 方案尚未部署就绪")

        st = load_state(paths)
        schema = str(st.get("activeSchema") or "rime_ice")
        script = (
            "import json, sys; from pathlib import Path; "
            f"sys.path.insert(0, {str(self._plugin_dir / 'py_modules')!r}); "
            "from keyboard_buddy.rime_api import RimeLibrary; "
            f"lib = RimeLibrary(Path({str(paths.librime_so)!r})); "
            f"lib.initialize(Path({str(paths.shared_data_dir)!r}), Path({str(paths.rime_user_dir)!r})); "
            f"sid = lib.create_session({schema!r}); "
            f"lib.set_simplified(sid, {not bool(traditional)!r}); "
            f"[lib.process_key(sid, ord(c), 0) for c in {clean!r}]; "
            "snap = lib.get_context_snapshot(sid); "
            "out = {'input': " + repr(clean) + ", 'preedit': snap.preedit, 'candidates': [c.text for c in snap.candidates[:10]]}; "
            "lib.destroy_session(sid); lib.finalize(); "
            "print(json.dumps(out, ensure_ascii=False))"
        )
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
