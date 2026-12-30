"""Ultra-thin single-threaded asyncio Decky RPC facade composing orthogonal domain modules."""
from __future__ import annotations

from pathlib import Path
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths

from . import rpc_appearance, rpc_cursor, rpc_lan, rpc_lexicon, rpc_maintenance, rpc_swipe, rpc_voice
from .ibus_service import async_query_ibus_status
from .paths import load_state
from .rpc_host import HostContext


class Plugin:
    def __init__(self, plugin_dir: Path | None = None, data_dir: Path | None = None):
        resolved_dir = plugin_dir or Path(__file__).resolve().parents[2]
        self._host = HostContext(
            plugin_dir=resolved_dir,
            data_dir_override=data_dir,
            ensure_daemon_hook=lambda p: self._ensure_core_daemon(p),
            state_getter=lambda: self.get_state(),
        )

    async def _ensure_core_daemon(self, paths: KBPaths) -> bool:
        return await self._host.ensure_core_daemon_impl(paths)

    async def _main(self) -> None:
        self._host.stopping = False
        try:
            import decky  # type: ignore

            self._host.plugin_dir = Path(decky.DECKY_PLUGIN_DIR)
        except Exception:
            pass
        rec = await self._host.reconcile_ibus(self._host.paths(), force_restart=False)
        if not rec.get("ok", True) and rec.get("error"):
            self._host.set_task("error", "ibus", str(rec["error"]), 0)

    async def _unload(self) -> None:
        await self._host.unload()
    async def get_state(self) -> dict[str, Any]:
        from .appearance import get_appearance_state
        from .bundles import get_bundle_statuses
        from .cdn_fetch import resolve_effective_download_region
        from .custom_phrase import list_phrases
        from .repos import is_unmanaged_wanxiang_gram_present, list_catalog_with_status
        from .runtime import get_runtime_status
        from .shuangpin import normalize_shuangpin_state

        paths = self._host.paths()
        st = load_state(paths)
        rt = get_runtime_status(self._host.plugin_dir, paths)
        repos = list_catalog_with_status(self._host.plugin_dir, paths)
        try:
            ibus_st = await async_query_ibus_status(paths)
        except Exception:
            ibus_st = {
                "dropinInstalled": paths.systemd_dropin_file.is_file(),
                "serviceActive": False,
                "launcherReady": paths.ibus_core_binary.is_file() or paths.ibus_launcher.is_file(),
            }
        try:
            bundles = get_bundle_statuses(self._host.plugin_dir, paths)
        except Exception:
            bundles = []
        deployed = (not self._host._uncommitted_core_deploy) and (paths.rime_user_dir / "build" / "default.yaml").is_file()
        phrases = list_phrases(paths)
        app_state = get_appearance_state(paths, st)
        swipe_st = await rpc_swipe.build_swipe_state(paths, st, bundles)
        return {
            "enabled": bool(st.get("enabled", False)),
            "activeRepoId": st.get("activeRepoId"),
            "activeSchema": st.get("activeSchema") or "rime_ice",
            "enabledAddons": st.get("enabledAddons") or [],
            "cdnBaseUrl": rt["cdnBaseUrl"],
            "mirrorPrefix": str(st.get("mirrorPrefix") or "").strip(),
            "downloadRegion": dl_reg if (dl_reg := str(st.get("downloadRegion") or "auto").strip().lower()) in ("auto", "cn", "global") else "auto",
            "effectiveDownloadRegion": resolve_effective_download_region(st),
            "unmanagedWanxiangGram": is_unmanaged_wanxiang_gram_present(paths),
            "reloadEpoch": int(st.get("reloadEpoch") or 0),
            "deployed": deployed,
            "runtime": rt,
            "ibus": ibus_st,
            "repositories": repos,
            "phraseCount": len(phrases),
            "task": dict(self._host.task),
            "bundles": bundles,
            "swipe": swipe_st,
            "appearance": app_state,
            "voice": rpc_voice.normalize_voice_state(paths, st),
            "cursor": rpc_cursor.normalize_cursor_state(st),
            "shuangpin": normalize_shuangpin_state(st),
        }

    # --- Domain 1: Lexicon & Rime ---
    async def set_cdn_base_url(self, cdn_base_url: str) -> dict[str, Any]:
        await rpc_lexicon.set_cdn_base_url(self._host, cdn_base_url)
        return await self.get_state()
    async def set_mirror_prefix(self, mirror_prefix: str = "") -> dict[str, Any]:
        await rpc_lexicon.set_mirror_prefix(self._host, mirror_prefix)
        return await self.get_state()
    async def set_download_region(self, region: str = "auto") -> dict[str, Any]:
        await rpc_lexicon.set_download_region(self._host, region)
        return await self.get_state()
    async def set_enabled(self, enabled: bool) -> dict[str, Any]:
        await rpc_lexicon.set_enabled(self._host, enabled)
        return await self.get_state()
    async def install_runtime(self, custom_url: str = "", custom_sha256: str = "") -> dict[str, Any]:
        await rpc_lexicon.install_runtime(self._host, custom_url, custom_sha256)
        return await self.get_state()
    async def import_local_runtime(self, archive_path: str) -> dict[str, Any]:
        await rpc_lexicon.import_local_runtime(self._host, archive_path)
        return await self.get_state()
    async def remove_runtime_bundle(self) -> dict[str, Any]:
        await rpc_lexicon.remove_runtime_bundle(self._host)
        return await self.get_state()
    async def remove_rime_core_assets(self) -> dict[str, Any]:
        await rpc_lexicon.remove_rime_core_assets(self._host)
        return await self.get_state()
    async def bootstrap_core_engine(self, repo_id: str = "rime-ice") -> dict[str, Any]:
        await rpc_lexicon.bootstrap_core_engine(self._host, repo_id)
        return await self.get_state()
    async def install_and_activate_repo(self, repo_id: str) -> dict[str, Any]:
        await rpc_lexicon.install_and_activate_repo(self._host, repo_id)
        return await self.get_state()
    async def activate_repo(self, repo_id: str, enabled: bool = True) -> dict[str, Any]:
        await rpc_lexicon.activate_repo(self._host, repo_id, enabled)
        return await self.get_state()
    async def update_repo(self, repo_id: str) -> dict[str, Any]:
        await rpc_lexicon.update_repo(self._host, repo_id)
        return await self.get_state()
    async def uninstall_repo(self, repo_id: str) -> dict[str, Any]:
        await rpc_lexicon.uninstall_repo(self._host, repo_id)
        return await self.get_state()
    async def redeploy_rime(self) -> dict[str, Any]:
        await rpc_lexicon.redeploy_rime(self._host)
        return await self.get_state()
    async def set_shuangpin_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        await rpc_lexicon.set_shuangpin_config(self._host, patch)
        return await self.get_state()
    async def get_custom_phrases(self) -> list[dict[str, Any]]:
        return await rpc_lexicon.get_custom_phrases(self._host)
    async def save_custom_phrase(self, word: str, code: str, weight: int = 100000) -> list[dict[str, Any]]:
        return await rpc_lexicon.save_custom_phrase(self._host, word, code, weight)
    async def remove_custom_phrase(self, word: str, code: str) -> list[dict[str, Any]]:
        return await rpc_lexicon.remove_custom_phrase(self._host, word, code)
    async def preview_candidates(self, pinyin: str, traditional: bool = False, schema_id: str | None = None) -> dict[str, Any]:
        return await rpc_lexicon.preview_candidates(self._host, pinyin, traditional, schema_id)
    async def get_licenses(self) -> dict[str, Any]:
        return await rpc_lexicon.get_licenses(self._host)
    async def get_license_document(self, doc_id: str, offset: int = 0, limit: int = 32768) -> dict[str, Any]:
        return await rpc_lexicon.get_license_document(self._host, doc_id, offset, limit)

    # --- Domain 2: Swipe & Opt-in Bundles ---
    async def set_bundle_enabled(self, bundle_id: str, enabled: bool = True) -> dict[str, Any]:
        await rpc_swipe.set_bundle_enabled(self._host, bundle_id, enabled)
        return await self.get_state()
    async def install_bundle(self, bundle_id: str, custom_url: str = "", custom_sha256: str = "") -> dict[str, Any]:
        await rpc_swipe.install_bundle(self._host, bundle_id, custom_url, custom_sha256)
        return await self.get_state()
    async def import_local_bundle(self, bundle_id: str, archive_path: str) -> dict[str, Any]:
        await rpc_swipe.import_local_bundle(self._host, bundle_id, archive_path)
        return await self.get_state()
    async def remove_bundle(self, bundle_id: str) -> dict[str, Any]:
        await rpc_swipe.remove_bundle(self._host, bundle_id)
        return await self.get_state()
    async def set_swipe_config(self, enabled: bool, touch_enabled: bool = True, pads_enabled: bool = False, trail_enabled: bool = True, en_lexicon_enabled: bool = True, trace_recording_enabled: bool | None = None) -> dict[str, Any]:
        await rpc_swipe.set_swipe_config(self._host, enabled, touch_enabled, pads_enabled, trail_enabled, en_lexicon_enabled, trace_recording_enabled)
        return await self.get_state()
    async def set_swipe_trace_recording(self, enabled: bool) -> dict[str, Any]:
        await rpc_swipe.set_swipe_trace_recording(self._host, enabled)
        return await self.get_state()
    async def clear_swipe_traces(self) -> dict[str, Any]:
        await rpc_swipe.clear_swipe_traces(self._host)
        return await self.get_state()

    async def swipe_decode_trace(self, language: str, trace: dict[str, Any], keys: list[dict[str, Any]]) -> dict[str, Any]:
        return await rpc_swipe.swipe_decode_trace(self._host, language, trace, keys)
    async def preview_swipe_decode(self, language: str, trace: dict[str, Any], keys: list[dict[str, Any]], schema_id: str | None = None) -> dict[str, Any]:
        return await rpc_swipe.preview_swipe_decode(self._host, language, trace, keys, schema_id)

    async def swipe_inject_pinyin(self, pinyin: str) -> dict[str, Any]:
        return await rpc_swipe.swipe_inject_pinyin(self._host, pinyin)
    async def ibus_commit_text(self, text: str) -> dict[str, Any]:
        return await rpc_swipe.ibus_commit_text(self._host, text)
    async def ibus_clear_composition(self, expected_token: str | dict[str, Any] | None = None) -> dict[str, Any]:
        return await rpc_swipe.ibus_clear_composition(self._host, expected_token)

    # --- Domain 3: Appearance, Wallpapers & Neptune Soft-Trigger Watch ---
    async def set_appearance_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        await rpc_appearance.set_appearance_config(self._host, patch)
        return await self.get_state()
    async def import_keyboard_wallpaper(self, source_path: str) -> dict[str, Any]:
        await rpc_appearance.import_keyboard_wallpaper(self._host, source_path)
        return await self.get_state()
    async def remove_keyboard_wallpaper(self, wallpaper_id: str) -> dict[str, Any]:
        await rpc_appearance.remove_keyboard_wallpaper(self._host, wallpaper_id)
        return await self.get_state()
    async def get_keyboard_wallpaper_data(self, wallpaper_id: str) -> dict[str, Any]:
        return await rpc_appearance.get_keyboard_wallpaper_data(self._host, wallpaper_id)
    async def set_trigger_watch(self, active: bool, threshold_pct: int | None = None) -> dict[str, Any]:
        return await rpc_appearance.set_trigger_watch(self._host, active, threshold_pct)

    # --- Domain 4: Voice Dictation ---
    async def set_voice_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        await rpc_voice.set_voice_config(self._host, patch)
        return await self.get_state()
    async def test_voice_connection(self, override: dict[str, Any] | None = None) -> dict[str, Any]:
        return await rpc_voice.test_voice_connection(self._host, override)
    async def list_voice_models(self, override: dict[str, Any] | None = None) -> dict[str, Any]:
        return await rpc_voice.list_voice_models(self._host, override)
    async def voice_start(self, source: str = "osk", sensitive: bool = False, input_context: str = "prose") -> dict[str, Any]:
        return await rpc_voice.voice_start(self._host, source, sensitive, input_context)
    async def voice_stop(self) -> dict[str, Any]:
        return await rpc_voice.voice_stop(self._host)
    async def clear_voice_recordings(self) -> dict[str, Any]:
        await rpc_voice.clear_voice_recordings(self._host)
        return await self.get_state()
    async def voice_cancel(self) -> dict[str, Any]:
        return await rpc_voice.voice_cancel(self._host)

    # --- Domain 5: Spacebar Cursor ---
    async def set_cursor_config(self, patch: dict[str, Any]) -> dict[str, Any]:
        await rpc_cursor.set_cursor_config(self._host, patch)
        return await self.get_state()

    # --- Domain 6: LAN Phone QR Real-Time Companion Input ---
    async def lan_input_start(self, ttl_seconds: int = 600, locale: str = "zh-cn", bind_local_only: bool = False) -> dict[str, Any]:
        return await rpc_lan.lan_input_start(self._host, ttl_seconds, locale, bind_local_only)
    async def lan_input_stop(self) -> dict[str, Any]:
        return await rpc_lan.lan_input_stop(self._host)
    async def lan_input_status(self) -> dict[str, Any]:
        return await rpc_lan.lan_input_status(self._host)

    # --- Domain 7: OTA Self-Updater, Privacy Diagnostics & Storage Maintenance ---
    async def get_update_status(self) -> dict[str, Any]: return await rpc_maintenance.get_update_status(self._host)
    async def check_for_updates(self, force: bool = True) -> dict[str, Any]: return await rpc_maintenance.check_for_updates(self._host, force)
    async def prepare_native_install(self, start_handoff: bool = True) -> dict[str, Any]: return await rpc_maintenance.prepare_native_install(self._host, start_handoff)
    async def install_update(self) -> dict[str, Any]: return await rpc_maintenance.install_update(self._host)
    async def restart_plugin_loader(self) -> dict[str, Any]: return await rpc_maintenance.restart_plugin_loader(self._host)
    async def export_diagnostics(self, frontend_errors: list[dict[str, Any]] | None = None, frontend_probe: dict[str, Any] | None = None) -> dict[str, Any]: return await rpc_maintenance.export_diagnostics(self._host, frontend_errors, frontend_probe)
    async def upload_diagnostics(self, category: str = "general", frontend_errors: list[dict[str, Any]] | None = None, frontend_probe: dict[str, Any] | None = None) -> dict[str, Any]: return await rpc_maintenance.upload_diagnostics(self._host, category, frontend_errors, frontend_probe)
    async def start_diagnostic_share(self, frontend_errors: list[dict[str, Any]] | None = None, locale: str = "zh-cn", ttl_seconds: int = 600, bind_local_only: bool = False, frontend_probe: dict[str, Any] | None = None, preserve_expires_at_ms: int | None = None, client_token: str = "") -> dict[str, Any]: return await rpc_maintenance.start_diagnostic_share(self._host, frontend_errors, locale, ttl_seconds, bind_local_only, frontend_probe, preserve_expires_at_ms, client_token)
    async def stop_diagnostic_share(self, session_id: int | None = None, client_token: str = "") -> dict[str, Any]: return await rpc_maintenance.stop_diagnostic_share(self._host, session_id, client_token)
    async def get_diagnostic_share_status(self) -> dict[str, Any]: return await rpc_maintenance.get_diagnostic_share_status(self._host)
    async def get_storage_usage(self) -> dict[str, Any]: return await rpc_maintenance.get_storage_usage(self._host)
    async def clear_storage_category(self, category: str = "allSafe") -> dict[str, Any]: return await rpc_maintenance.clear_storage_category(self._host, category)
    async def pause_download_task(self) -> dict[str, Any]: await self._host.pause_download_task(); return await self.get_state()
    async def cancel_download_task(self) -> dict[str, Any]: await self._host.cancel_download_task(); return await self.get_state()
