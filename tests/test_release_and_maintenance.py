"""Regression tests for Option A v2 voice bundle URLs, Ed25519 release manifest builder, and maintenance RPCs."""
from __future__ import annotations

import asyncio
from contextlib import contextmanager
import errno
import io
import gzip
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tarfile
import tempfile
import threading
import time
import unittest
from unittest.mock import AsyncMock, patch

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.bundles import (
    download_and_install_bundle,
    is_voice_offline_bundle_ready,
    load_bundles_manifest,
)
from keyboard_buddy.cdn_fetch import build_asset_candidate_urls, is_verified_cache_reusable
from keyboard_buddy.ibus_ipc import (
    IbusControlServer,
    PROTOCOL_VERSION,
    async_probe_core_daemon,
    async_send_ibus_command,
    compute_binary_fingerprint,
    is_ibus_socket_ready,
    socket_inode_identity,
)
from keyboard_buddy.paths import (
    KBPaths,
    UserIdentity,
    build_target_user_subprocess_env,
    compute_install_space_needed,
    ensure_disk_space,
    save_state,
)
from keyboard_buddy.plugin import Plugin
from keyboard_buddy.version import __version__ as PLUGIN_VERSION
from keyboard_buddy.rpc_host import HostContext


@contextmanager
def isolated_kb_env(base_dir: Path):
    """Isolate HOME, KB_HOME_DIR, KB_DATA_DIR, and KB_RUNTIME_SOCK_DIR so tests never touch real ~/Downloads."""
    fake_home = base_dir / "home"
    (fake_home / "Downloads").mkdir(parents=True, exist_ok=True)
    data_dir = base_dir / "kb-data"
    sock_dir = base_dir / "run"
    sock_dir.mkdir(parents=True, exist_ok=True)
    env_patch = {
        "HOME": str(fake_home),
        "KB_HOME_DIR": str(fake_home),
        "KB_DATA_DIR": str(data_dir),
        "KB_RUNTIME_SOCK_DIR": str(sock_dir),
    }
    removed_keys = ("DECKY_USER", "SUDO_USER", "DECKY_USER_HOME")
    saved = {k: os.environ.get(k) for k in (*env_patch.keys(), *removed_keys)}
    try:
        for k in removed_keys:
            os.environ.pop(k, None)
        os.environ.update(env_patch)
        yield fake_home, data_dir, sock_dir
    finally:
        for k, prev in saved.items():
            if prev is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = prev


class TestReleaseAndMaintenance(unittest.TestCase):
    def test_option_a_voice_bundle_manifest_uses_external_hf_and_release_without_git_or_r2(self) -> None:
        manifest = load_bundles_manifest(REPO_ROOT)
        voice = manifest["bundles"]["voice-zh-offline"]
        self.assertEqual(voice["version"], "voice-zh-offline-v2")
        self.assertTrue(voice["filename"].endswith(".tar.zst"))
        self.assertTrue(voice.get("skipDefaultCdn"))
        urls = voice.get("urls") or []
        self.assertGreaterEqual(len(urls), 3)
        self.assertIn("hf-mirror.com", urls[0])
        self.assertIn("huggingface.co", urls[1])
        self.assertIn("github.com/ZacharyQin/keyboard-buddy/releases/download/assets-v1/", urls[2])

        cands_global = build_asset_candidate_urls(
            voice["filename"],
            expected_size=voice["size"],
            direct_urls=urls,
            skip_default_cdn=True,
            mirror_prefix="https://gh-proxy.com",
            region="global",
        )
        cand_urls_global = [u for _, u in cands_global]
        self.assertEqual(cand_urls_global[0], urls[1])
        self.assertEqual(cand_urls_global[1], urls[2])
        self.assertEqual(cand_urls_global[2], f"https://gh-proxy.com/{urls[2]}")
        self.assertEqual(cand_urls_global[3], urls[0])

        cands_cn = build_asset_candidate_urls(
            voice["filename"],
            expected_size=voice["size"],
            direct_urls=urls,
            skip_default_cdn=True,
            mirror_prefix="",
            region="cn",
        )
        cand_urls_cn = [u for _, u in cands_cn]
        self.assertEqual(cand_urls_cn[0], urls[0])
        self.assertEqual(cand_urls_cn[1], urls[1])
        self.assertEqual(cand_urls_cn[2], urls[2])
        for u in cand_urls_global + cand_urls_cn:
            self.assertNotIn("jsdelivr.net", u)
            self.assertNotIn("update.192168233.xyz", u)
            self.assertNotIn("raw.githubusercontent.com", u)

    def test_ort_only_voice_bundle_is_ready_without_legacy_so_or_onnx(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bdir = Path(tmp) / "voice-zh-offline"
            (bdir / "paraformer").mkdir(parents=True)
            for rel in (
                "libonnxruntime.so",
                "firered_stream_vad.aicv",
                "lexicon.aicl",
                "bert_mlm.aicb",
                "firered_punc.aicb",
                "paraformer/model.int8.ort",
                "paraformer/tokens.txt",
            ):
                (bdir / rel).write_bytes(b"stub")
            self.assertTrue(is_voice_offline_bundle_ready(bdir))

    def test_build_release_manifest_signs_ed25519_and_enforces_anti_downgrade(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            key_pem = tdir / "ed25519.pem"
            subprocess.run(["openssl", "genpkey", "-algorithm", "ED25519", "-out", str(key_pem)], check=True, capture_output=True)
            pub_der = subprocess.check_output(["openssl", "pkey", "-in", str(key_pem), "-pubout", "-outform", "DER"], stderr=subprocess.DEVNULL)
            pub_hex = pub_der[-32:].hex()

            zip_path = tdir / "keyboard-buddy-0.1.0.zip"
            zip_path.write_bytes(b"PK\x03\x04deterministic-test-archive")
            out_dir = tdir / "out"

            subprocess.run(
                [
                    sys.executable,
                    str(REPO_ROOT / "scripts/build-release-manifest.py"),
                    "--version",
                    "0.1.0",
                    "--archive",
                    str(zip_path),
                    "--changelog",
                    str(REPO_ROOT / "CHANGELOG.md"),
                    "--out-dir",
                    str(out_dir),
                    "--signing-key-file",
                    str(key_pem),
                    "--expected-pubkey",
                    pub_hex,
                ],
                check=True,
                capture_output=True,
            )
            latest = json.loads((out_dir / "latest.json").read_text(encoding="utf-8"))
            sig_txt = (out_dir / "latest.json.sig").read_text(encoding="utf-8").strip()
            self.assertEqual(latest["version"], "0.1.0")
            self.assertEqual(latest["asset_name"], "keyboard-buddy-0.1.0.zip")
            self.assertGreater(len(sig_txt), 40)

            downgrade = subprocess.run(
                [
                    sys.executable,
                    str(REPO_ROOT / "scripts/build-release-manifest.py"),
                    "--version",
                    "0.1.0",
                    "--archive",
                    str(zip_path),
                    "--out-dir",
                    str(out_dir),
                    "--signing-key-file",
                    str(key_pem),
                    "--expected-pubkey",
                    pub_hex,
                    "--check-not-older-than",
                    "0.2.0",
                ],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(downgrade.returncode, 0)

    def test_plugin_licenses_source_archive_and_maintenance_rpcs(self) -> None:
        real_downloads = Path.home() / "Downloads"
        before_real_downloads = (
            set(os.listdir(real_downloads)) if real_downloads.is_dir() else set()
        )

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                with isolated_kb_env(Path(tmp)) as (fake_home, data_dir, _sock_dir):
                    plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                    lic = await plugin.get_licenses()
                    self.assertIn("sourceArchive", lic)
                    self.assertTrue(lic["sourceArchive"]["url"].endswith("-sources.zip"))

                    core_bin = plugin._host.core_binary_path()
                    self.assertTrue(
                        core_bin.is_file() and os.access(core_bin, os.X_OK),
                        f"Native keyboard-buddy-core binary must exist for maintenance RPC test: {core_bin}",
                    )
                    upd = await plugin.get_update_status()
                    self.assertIn("currentVersion", upd)

                    cp = plugin._host.paths().custom_phrase_file
                    cp.parent.mkdir(parents=True, exist_ok=True)
                    cp.write_text("绝密短语测试\tjuemi\t99999\n", encoding="utf-8")
                    await plugin.set_voice_config({"apiKey": "sk-UNITTEST-SECRET-7777", "baseUrl": "https://10.0.0.9:8443/v1"})
                    diag = await plugin.export_diagnostics(
                        [{"at": 1, "source": "ui", "message": 'err API Key: sk-ERR-999 token="alpha beta" https://[2001:db8::1]/secret/path /home/deck/foo'}]
                    )
                    self.assertTrue(diag.get("ok"), f"diag={diag}")
                    fname = str(diag.get("fileName") or "")
                    self.assertTrue(fname.startswith("keyboard-buddy-diag-") and fname.endswith(".json"), f"diag={diag}")
                    saved_path = fake_home / "Downloads" / fname
                    self.assertTrue(saved_path.is_file(), f"Expected diagnostic file in isolated fake_home, got {saved_path} (diag={diag})")
                    blob = json.dumps(diag, ensure_ascii=False)
                    self.assertNotIn("绝密短语测试", blob)
                    self.assertNotIn("sk-UNITTEST-SECRET", blob)
                    self.assertNotIn("sk-ERR-999", blob)
                    self.assertNotIn("alpha beta", blob)
                    self.assertNotIn("2001:db8::1", blob)
                    self.assertNotIn("/secret/path", blob)
                    self.assertNotIn("10.0.0.9", blob)

                    st = await plugin.get_storage_usage()
                    self.assertTrue(st.get("ok"), f"storage={st}")
                    cleared = await plugin.clear_storage_category("allSafe")
                    self.assertTrue(cleared.get("ok"))

                    # T-10 & H-03: Real Python -> Rust CoreDaemon diagnostic share start / status / session-scoped stop!
                    try:
                        share_started = await plugin.start_diagnostic_share(
                            [{"at": 2, "source": "plugin.bundle", "message": "[KB_ERR] TypeError:RUNTIME_FAULT (reconcileAll@12:4)"}],
                            locale="zh-cn",
                            ttl_seconds=90,
                            bind_local_only=True,
                            client_token="py-e2e-tok-1",
                        )
                        self.assertTrue(share_started.get("ok"), f"share_started={share_started}")
                        self.assertTrue(share_started.get("active"))
                        self.assertIsInstance(share_started.get("candidates"), list)
                        self.assertGreaterEqual(len(share_started["candidates"]), 1)
                        sid = int(share_started["sessionId"])
                        self.assertGreater(sid, 0)
                        self.assertEqual(share_started.get("clientToken"), "py-e2e-tok-1")

                        share_st = await plugin.get_diagnostic_share_status()
                        self.assertTrue(share_st.get("ok"))
                        self.assertTrue(share_st.get("active"))
                        self.assertEqual(share_st.get("sessionId"), sid)

                        # Stale session stop MUST NOT close current session!
                        stale_stop = await plugin.stop_diagnostic_share(session_id=sid + 999)
                        self.assertTrue(stale_stop.get("ok"))
                        self.assertTrue(stale_stop.get("ignoredStaleStop"))
                        self.assertTrue(stale_stop.get("active"))

                        # Owned session stop closes cleanly
                        owned_stop = await plugin.stop_diagnostic_share(session_id=sid, client_token="py-e2e-tok-1")
                        self.assertTrue(owned_stop.get("ok"))
                        self.assertFalse(owned_stop.get("active"))
                    finally:
                        await plugin._unload()

        asyncio.run(scenario())
        after_real_downloads = (
            set(os.listdir(real_downloads)) if real_downloads.is_dir() else set()
        )
        self.assertEqual(
            after_real_downloads,
            before_real_downloads,
            "Isolated tests must NEVER pollute host ~/Downloads",
        )

    def test_settings_asset_uninstaller_cascades_and_preserves_custom_phrases(self) -> None:
        from unittest.mock import AsyncMock, patch
        from keyboard_buddy.paths import load_state, save_state

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                with isolated_kb_env(Path(tmp)) as (_fake_home, data_dir, _sock_dir):
                    plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                    paths = plugin._host.paths()

                    # 1) Offline Voice Pack uninstall in local mode without API key -> disables voice.enabled & notifies reload_state
                    vdir = paths.bundles_dir / "voice-zh-offline"
                    (vdir / "paraformer").mkdir(parents=True, exist_ok=True)
                    for rel in (
                        "libonnxruntime.so",
                        "firered_stream_vad.aicv",
                        "lexicon.aicl",
                        "bert_mlm.aicb",
                        "firered_punc.aicb",
                        "paraformer/model.int8.ort",
                        "paraformer/tokens.txt",
                    ):
                        (vdir / rel).write_bytes(b"stub")
                    save_state(
                        paths,
                        {
                            "enabledBundles": ["voice-zh-offline", "swipe-ctc-encoder", "swipe-en-lexicon"],
                            "voice": {"enabled": True, "mode": "local"},
                        },
                    )
                    with patch.object(plugin._host, "notify_core_reload", new=AsyncMock()) as mock_reload:
                        st_after_voice = await plugin.remove_bundle("voice-zh-offline")
                        self.assertGreaterEqual(mock_reload.await_count, 1)
                    self.assertFalse(vdir.exists())
                    self.assertNotIn("voice-zh-offline", load_state(paths)["enabledBundles"])
                    self.assertFalse(st_after_voice["voice"]["offlineInstalled"])
                    self.assertFalse(st_after_voice["voice"]["enabled"])

                    # 2) Neural CTC Encoder uninstall -> removes bundle, removes from enabledBundles, notifies reload_state, falls back cleanly
                    ctc_dir = paths.bundles_dir / "swipe-ctc-encoder"
                    ctc_dir.mkdir(parents=True, exist_ok=True)
                    (ctc_dir / "libkb_swipe_ctc.so").write_bytes(b"ctc-stub")
                    with patch.object(plugin._host, "notify_core_reload", new=AsyncMock()) as mock_reload_ctc:
                        st_after_ctc = await plugin.remove_bundle("swipe-ctc-encoder")
                        self.assertGreaterEqual(mock_reload_ctc.await_count, 1)
                    self.assertFalse(ctc_dir.exists())
                    self.assertNotIn("swipe-ctc-encoder", load_state(paths)["enabledBundles"])
                    self.assertFalse(st_after_ctc["swipe"]["ctcEncoderInstalled"])
                    self.assertFalse(st_after_ctc["swipe"]["ctcEncoderEnabled"])

                    # 3) English Swipe Lexicon uninstall:
                    # 3a) When Rime Chinese engine is active -> keeps swipeEnabled = True, disables enLexiconEnabled
                    paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths.librime_so.write_bytes(b"\x7fELFmock")
                    (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                    (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
                    en_dir = paths.bundles_dir / "swipe-en-lexicon"
                    en_dir.mkdir(parents=True, exist_ok=True)
                    (en_dir / "en.json").write_text('{"version":"v1","entries":[["deck",10]]}', encoding="utf-8")
                    save_state(
                        paths,
                        {
                            "enabled": True,
                            "activeRepoId": "rime-ice",
                            "swipeEnabled": True,
                            "enabledBundles": ["swipe-en-lexicon"],
                        },
                    )
                    st_en_rime_on = await plugin.remove_bundle("swipe-en-lexicon")
                    self.assertFalse(en_dir.exists())
                    self.assertFalse(st_en_rime_on["swipe"]["enLexiconEnabled"])
                    self.assertTrue(st_en_rime_on["swipe"]["enabled"], "Chinese Rime active must keep swipeEnabled True")

                    # 3b) When Rime Chinese engine is OFF -> deleting English Swipe Lexicon cascades swipeEnabled = False
                    en_dir.mkdir(parents=True, exist_ok=True)
                    (en_dir / "en.json").write_text('{"version":"v1","entries":[["deck",10]]}', encoding="utf-8")
                    save_state(
                        paths,
                        {
                            "enabled": False,
                            "swipeEnabled": True,
                            "enabledBundles": ["swipe-en-lexicon"],
                        },
                    )
                    st_en_rime_off = await plugin.remove_bundle("swipe-en-lexicon")
                    self.assertFalse(st_en_rime_off["swipe"]["enLexiconEnabled"])
                    self.assertFalse(st_en_rime_off["swipe"]["enabled"], "No active lexicon must cascade swipeEnabled False")

                    # 4) Rime Core Runtime + Installed Repos 1-click uninstall ->
                    #    deletes runtime/, repos/, rime-user/build/, preserves custom_phrase.txt,
                    #    removes swipe-ctc-encoder from enabledBundles, notifies reload_state,
                    #    and atomically cascades enabled=False, shuangpin.enabled=False, shuangpin.keycapHints=False, swipeEnabled=False!
                    paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths.librime_so.write_bytes(b"\x7fELFmock")
                    (paths.bundles_dir / "swipe-ctc-encoder").mkdir(parents=True, exist_ok=True)
                    (paths.bundles_dir / "swipe-ctc-encoder" / "libkb_swipe_ctc.so").write_bytes(b"ctc-stub")
                    (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                    (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text("schema:\n", encoding="utf-8")
                    paths.repos_state_file.write_text('{"rime-ice":{"installedAt":1}}', encoding="utf-8")
                    (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                    (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
                    paths.cache_dir.mkdir(parents=True, exist_ok=True)
                    paths.ptrie_cache_file.write_bytes(b"KBPTmock")
                    paths.custom_phrase_file.write_text("保留短语\tblsy\t100000\n", encoding="utf-8")
                    save_state(
                        paths,
                        {
                            "enabled": True,
                            "activeRepoId": "rime-ice",
                            "activeSchema": "double_pinyin_flypy",
                            "enabledAddons": ["mw2fcitx-moegirl"],
                            "swipeEnabled": True,
                            "enabledBundles": ["swipe-ctc-encoder"],
                            "shuangpin": {"enabled": True, "scheme": "flypy", "keycapHints": True, "keycapHintsPref": True},
                        },
                    )

                    with patch.object(plugin._host, "notify_core_reload", new=AsyncMock()) as mock_rime_reload:
                        st_after_rime = await plugin.remove_rime_core_assets()
                        self.assertGreaterEqual(mock_rime_reload.await_count, 1)
                    self.assertFalse(paths.runtime_dir.exists())
                    self.assertFalse(paths.repos_dir.exists())
                    self.assertFalse(paths.repos_state_file.exists())
                    self.assertFalse((paths.rime_user_dir / "build").exists())
                    self.assertFalse(paths.ptrie_cache_file.exists())
                    # custom_phrase.txt MUST remain intact!
                    self.assertTrue(paths.custom_phrase_file.is_file())
                    self.assertIn("保留短语", paths.custom_phrase_file.read_text(encoding="utf-8"))

                    raw_disk_state = load_state(paths)
                    self.assertFalse(raw_disk_state["enabled"])
                    self.assertIsNone(raw_disk_state["activeRepoId"])
                    self.assertEqual(raw_disk_state["enabledAddons"], [])
                    self.assertNotIn("swipe-ctc-encoder", raw_disk_state["enabledBundles"])
                    self.assertFalse(raw_disk_state["shuangpin"]["enabled"])
                    self.assertFalse(raw_disk_state["shuangpin"]["keycapHints"])
                    self.assertFalse(raw_disk_state["swipeEnabled"])

                    self.assertFalse(st_after_rime["enabled"])
                    self.assertFalse(st_after_rime["deployed"])
                    self.assertFalse(st_after_rime["runtime"]["installed"])
                    self.assertFalse(st_after_rime["swipe"]["ctcEncoderEnabled"])
                    self.assertFalse(st_after_rime["shuangpin"]["enabled"])
                    self.assertFalse(st_after_rime["shuangpin"]["keycapHints"])
                    self.assertFalse(st_after_rime["swipe"]["enabled"])
                    self.assertEqual(st_after_rime["phraseCount"], 1)
                    self.assertIsNone(st_after_rime["activeRepoId"])
                    self.assertEqual(st_after_rime["enabledAddons"], [])

                    # 4b) remove_runtime_bundle also clears swipe-ctc-encoder from enabledBundles and notifies reload_state
                    paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths.librime_so.write_bytes(b"\x7fELFmock")
                    save_state(
                        paths,
                        {
                            "enabled": True,
                            "activeRepoId": "rime-ice",
                            "enabledBundles": ["swipe-ctc-encoder", "swipe-en-lexicon"],
                        },
                    )
                    with patch.object(plugin._host, "notify_core_reload", new=AsyncMock()) as mock_rt_reload:
                        await plugin.remove_runtime_bundle()
                        self.assertGreaterEqual(mock_rt_reload.await_count, 1)
                    self.assertEqual(load_state(paths)["enabledBundles"], ["swipe-en-lexicon"])

                    # 5) uninstall_repo on an active dict-addon acquires host.lock(), strips enabledAddons, and triggers workspace redeploy!
                    from keyboard_buddy import rpc_lexicon

                    paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths.librime_so.write_bytes(b"\x7fELFmock")
                    from keyboard_buddy.repos import assemble_rime_workspace

                    (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                    (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                        "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                        encoding="utf-8",
                    )
                    (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                        '---\nname: rime_ice\nversion: "1.0"\nimport_tables:\n  - cn_dicts/8105\n...\n词\tci\t10\n',
                        encoding="utf-8",
                    )
                    (paths.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
                    (paths.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").write_text(
                        '---\nname: moegirl\nversion: "1.0"\n...\n萌娘\tmeng niang\t99\n',
                        encoding="utf-8",
                    )
                    (paths.repos_dir / "zhwiktionary").mkdir(parents=True, exist_ok=True)
                    paths.repos_state_file.write_text(
                        '{"rime-ice":{"installedAt":1},"mw2fcitx-moegirl":{"installedAt":2},"zhwiktionary":{"installedAt":3}}',
                        encoding="utf-8",
                    )
                    save_state(
                        paths,
                        {
                            "enabled": True,
                            "activeRepoId": "rime-ice",
                            "enabledAddons": ["mw2fcitx-moegirl"],
                        },
                    )
                    # Assemble initial workspace with moegirl mounted into rime_ice.dict.yaml import_tables
                    assemble_rime_workspace(REPO_ROOT, paths)
                    self.assertTrue((paths.rime_user_dir / "moegirl.dict.yaml").is_file())
                    self.assertIn("moegirl", (paths.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8"))

                    worker_calls: list[str] = []
                    orig_worker = rpc_lexicon.run_ephemeral_worker

                    async def real_workspace_worker(fn, *w_args):
                        worker_calls.append(fn.__name__)
                        if fn.__name__ == "run_rime_deploy_subprocess":
                            # Simulate librime writing compiled build/default.yaml while executing REAL assemble_rime_workspace!
                            bdir = paths.rime_user_dir / "build"
                            bdir.mkdir(parents=True, exist_ok=True)
                            (bdir / "default.yaml").write_text("schema_list: [{schema: rime_ice}]\n", encoding="utf-8")
                            return None
                        return await orig_worker(fn, *w_args)

                    with (
                        patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=real_workspace_worker),
                        patch.object(plugin._host, "pause_core_before_rime_deploy", new=AsyncMock()) as mock_pause,
                        patch.object(plugin._host, "reconcile_ibus", new=AsyncMock(return_value=True)) as mock_reconcile,
                    ):
                        # 5a) Uninstalling an INACTIVE dict-addon removes files without unnecessary Rime redeploy
                        await plugin.uninstall_repo("zhwiktionary")
                        self.assertEqual(worker_calls, ["remove_repo"])
                        self.assertEqual(mock_pause.await_count, 0)

                        # 5b) Uninstalling an ACTIVE dict-addon runs REAL assemble_rime_workspace, removes moegirl.dict.yaml AND strips moegirl from rime_ice.dict.yaml import_tables!
                        worker_calls.clear()
                        await plugin.uninstall_repo("mw2fcitx-moegirl")
                        self.assertIn("assemble_rime_workspace", worker_calls)
                        self.assertIn("run_rime_deploy_subprocess", worker_calls)
                        self.assertIn("_purge_path", worker_calls)
                        self.assertFalse((paths.repos_dir / "mw2fcitx-moegirl").exists())
                        self.assertFalse((paths.rime_user_dir / "moegirl.dict.yaml").exists())
                        self.assertNotIn(
                            "moegirl",
                            (paths.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8"),
                            "Real workspace re-assembly must remove uninstalled addon from rime_ice.dict.yaml import_tables",
                        )
                        self.assertEqual(mock_pause.await_count, 1)
                        self.assertEqual(mock_reconcile.await_count, 1)
                        self.assertEqual(load_state(paths)["enabledAddons"], [])

        asyncio.run(scenario())

    def test_t03_t04_h01_h03_threaded_handshake_matrix_slow_ibus_non_takeover_and_real_timeout(self) -> None:
        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                with isolated_kb_env(Path(tmp)) as (_fake_home, data_dir, _sock_dir):
                    plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                    host = plugin._host
                    paths = host.paths()
                    core_bin = host.core_binary_path()
                    self.assertTrue(
                        core_bin.is_file() and os.access(core_bin, os.X_OK),
                        f"Built native keyboard-buddy-core binary required: {core_bin}",
                    )
                    real_fp = compute_binary_fingerprint(core_bin)
                    self.assertRegex(real_fp, r"^\d+:[0-9a-f]{8}$")

                    # 1) M-09 & H07: Session env isolation when /run/user/<uid> does NOT exist
                    fake_other_user = UserIdentity("deck", 99999, 99999, paths.user.home)
                    fake_paths = KBPaths(user=fake_other_user, data_dir=paths.data_dir, is_custom_data_dir=True)
                    with patch.dict(
                        os.environ,
                        {
                            "XDG_RUNTIME_DIR": "/run/user/0",
                            "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/0/bus",
                            "PIPEWIRE_RUNTIME_DIR": "/run/user/0",
                            "PULSE_RUNTIME_PATH": "/run/user/0/pulse",
                        },
                        clear=False,
                    ), patch("os.geteuid", return_value=0):
                        env_cross, priv_cross = build_target_user_subprocess_env(fake_paths)
                        self.assertEqual(priv_cross, {"user": 99999, "group": 99999})
                        self.assertEqual(env_cross.get("KB_USER_SESSION_AVAILABLE"), "0")
                        self.assertNotIn("XDG_RUNTIME_DIR", env_cross)
                        self.assertNotIn("DBUS_SESSION_BUS_ADDRESS", env_cross)
                        self.assertNotIn("PIPEWIRE_RUNTIME_DIR", env_cross)
                        self.assertNotIn("PULSE_RUNTIME_PATH", env_cross)

                    # M-09: Even when session_ok=True (owned XDG_RUNTIME_DIR exists WITHOUT pulse/ subdir),
                    # an inherited foreign PULSE_RUNTIME_PATH MUST still be stripped!
                    owned_xdg = Path(tmp) / "owned-xdg-no-pulse"
                    owned_xdg.mkdir(parents=True, exist_ok=True)
                    (owned_xdg / "bus").write_text("", encoding="utf-8")
                    cur_uid = os.getuid()
                    cur_user = UserIdentity("deck", cur_uid, os.getgid(), paths.user.home)
                    cur_paths = KBPaths(user=cur_user, data_dir=paths.data_dir, is_custom_data_dir=True)
                    with patch.dict(
                        os.environ,
                        {
                            "XDG_RUNTIME_DIR": str(owned_xdg),
                            "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/0/bus",
                            "PIPEWIRE_RUNTIME_DIR": "/run/user/0",
                            "PULSE_RUNTIME_PATH": "/run/user/0/pulse",
                        },
                        clear=False,
                    ), patch("keyboard_buddy.paths._is_owned_real_dir", side_effect=lambda p, uid: Path(p) == owned_xdg):
                        env_partial, _ = build_target_user_subprocess_env(cur_paths)
                        self.assertEqual(env_partial.get("KB_USER_SESSION_AVAILABLE"), "1")
                        self.assertEqual(env_partial.get("XDG_RUNTIME_DIR"), str(owned_xdg))
                        self.assertEqual(env_partial.get("DBUS_SESSION_BUS_ADDRESS"), f"unix:path={owned_xdg}/bus")
                        self.assertNotIn(
                            "PULSE_RUNTIME_PATH",
                            env_partial,
                            "Foreign PULSE_RUNTIME_PATH must be stripped when target pulse/ dir does not exist",
                        )

                    with patch("os.geteuid", return_value=1000):
                        _, priv_nonroot = build_target_user_subprocess_env(paths)
                        self.assertEqual(priv_nonroot, {})

                    # 2) H08/H-03 & T-04: Dead socket ECONNREFUSED parity + REAL unmocked socket timeout
                    paths.ibus_socket_file.parent.mkdir(parents=True, exist_ok=True)
                    stale_sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                    stale_sock.bind(str(paths.ibus_socket_file))
                    stale_sock.close()
                    self.assertTrue(paths.ibus_socket_file.exists())
                    self.assertFalse(is_ibus_socket_ready(paths.ibus_socket_file))

                    dead_stop = await plugin.stop_diagnostic_share()
                    dead_status = await plugin.get_diagnostic_share_status()
                    self.assertFalse(dead_stop["ok"])
                    self.assertEqual(dead_stop["status"], "unreachable")
                    self.assertFalse(dead_status["ok"])
                    self.assertEqual(dead_status["status"], "unreachable")
                    paths.ibus_socket_file.unlink(missing_ok=True)

                    # Real unmocked hung server exercising asyncio.open_unix_connection + readline timeout!
                    hung_accepted = asyncio.Event()
                    hung_release = asyncio.Event()

                    async def real_hung_handler(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
                        try:
                            _ = await reader.readline()
                            hung_accepted.set()
                            await hung_release.wait()
                        finally:
                            writer.close()

                    hung_srv = await asyncio.start_unix_server(real_hung_handler, path=str(paths.ibus_socket_file))
                    try:
                        raw_timeout = await async_send_ibus_command(
                            paths.ibus_socket_file,
                            {"action": "diag_share_stop"},
                            timeout=0.18,
                        )
                        self.assertTrue(hung_accepted.is_set(), "Hung server must actually accept and receive request")
                        self.assertFalse(raw_timeout["ok"])
                        self.assertTrue(raw_timeout["transportError"])
                        self.assertTrue(raw_timeout["timedOut"])
                        self.assertTrue(raw_timeout["connected"])
                        self.assertEqual(raw_timeout["phase"], "read")

                        # T-04: Verify BOTH get_diagnostic_share_status() AND stop_diagnostic_share() against real hung server!
                        real_status_to = await asyncio.wait_for(plugin.get_diagnostic_share_status(), timeout=3.0)
                        self.assertFalse(real_status_to["ok"])
                        self.assertEqual(real_status_to["status"], "timeout")
                        self.assertTrue(real_status_to["transportError"])

                        real_stop_to = await asyncio.wait_for(plugin.stop_diagnostic_share(session_id=7), timeout=3.5)
                        self.assertFalse(real_stop_to["ok"])
                        self.assertEqual(real_stop_to["status"], "timeout")
                        self.assertTrue(real_stop_to["transportError"])
                    finally:
                        hung_release.set()
                        hung_srv.close()
                        await hung_srv.wait_closed()
                        paths.ibus_socket_file.unlink(missing_ok=True)

                    # 3) T-03: Threaded Unix server testing version mismatch, same-version wrong fingerprint,
                    #    same-version MISSING fingerprint, protocol mismatch, and matching fingerprint!
                    server_state: dict[str, object] = {
                        "version": "0.0.1-old",
                        "buildFingerprint": real_fp,
                        "protocolVersion": PROTOCOL_VERSION,
                        "pingCount": 0,
                        "delaySec": 0.0,
                        "diagStartCount": 0,
                        "shutdownCount": 0,
                    }
                    ctrl_srv = IbusControlServer(paths.ibus_socket_file)

                    def threaded_handler(req: dict) -> dict:
                        act = req.get("action")
                        delay = float(server_state["delaySec"])  # type: ignore[arg-type]
                        if delay > 0:
                            time.sleep(delay)
                        if act == "ping":
                            server_state["pingCount"] = int(server_state["pingCount"]) + 1  # type: ignore[arg-type]
                            return {
                                "ok": True,
                                "version": server_state["version"],
                                "protocolVersion": server_state["protocolVersion"],
                                "buildFingerprint": server_state["buildFingerprint"],
                                "ibusMode": True,
                                "ibusConnected": True,
                            }
                        if act == "diag_share_start":
                            server_state["diagStartCount"] = int(server_state["diagStartCount"]) + 1  # type: ignore[arg-type]
                            time.sleep(0.35)
                            return {"ok": True, "active": True}
                        if act == "shutdown":
                            server_state["shutdownCount"] = int(server_state["shutdownCount"]) + 1  # type: ignore[arg-type]
                            threading.Thread(target=ctrl_srv.stop, daemon=True).start()
                            return {"ok": True}
                        return {"ok": True}

                    ctrl_srv.start_threaded(threaded_handler)
                    try:
                        # 3a) Wrong version, valid fingerprint
                        self.assertFalse(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_ver = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version=PLUGIN_VERSION,
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_ver["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 2)

                        # 3b) Same version "0.1.0", different buildFingerprint
                        server_state["version"] = PLUGIN_VERSION
                        server_state["buildFingerprint"] = "123:deadbeef"
                        self.assertFalse(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_fp = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version=PLUGIN_VERSION,
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_fp["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 4)

                        # 3c) Same version "0.1.0", EMPTY/missing buildFingerprint (H-02)
                        server_state["buildFingerprint"] = ""
                        self.assertFalse(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_empty_fp = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version=PLUGIN_VERSION,
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_empty_fp["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 6)

                        # 3d) Same version + matching fingerprint, wrong protocolVersion
                        server_state["buildFingerprint"] = real_fp
                        server_state["protocolVersion"] = 1
                        self.assertFalse(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_proto = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version=PLUGIN_VERSION,
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_proto["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 8)

                        # 3e) Matching version + fingerprint + protocolVersion
                        server_state["protocolVersion"] = PROTOCOL_VERSION
                        self.assertTrue(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_ok = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version=PLUGIN_VERSION,
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_ok["status"], "ready")
                        self.assertEqual(server_state["pingCount"], 10)

                        # 4) H-01: Side-effecting call_core_ipc("diag_share_start") timing out MUST NOT unlink
                        #    ibus.sock, MUST NOT spawn a second daemon, and MUST NOT replay diag_share_start!
                        orig_inode = socket_inode_identity(paths.ibus_socket_file)
                        self.assertIsNotNone(orig_inode)
                        side_res = await host.call_core_ipc(
                            paths,
                            {"action": "diag_share_start", "locale": "zh-cn"},
                            timeout=0.12,
                        )
                        self.assertFalse(side_res["ok"])
                        self.assertTrue(side_res.get("timedOut"))
                        await asyncio.sleep(0.30)
                        self.assertEqual(server_state["diagStartCount"], 1, "Side-effecting IPC must NEVER be replayed")
                        self.assertEqual(socket_inode_identity(paths.ibus_socket_file), orig_inode)
                        self.assertIsNone(host._daemon_proc)

                        # 5) H-01: Live `--ibus` daemon responding slowly to ping (1.5s > 0.45s & 1.25s)
                        #    MUST NOT have its socket deleted and MUST NOT spawn a split-brain second `--daemon`!
                        server_state["delaySec"] = 1.5
                        busy_ready = await host.ensure_core_daemon(paths)
                        self.assertFalse(busy_ready)
                        self.assertEqual(
                            socket_inode_identity(paths.ibus_socket_file),
                            orig_inode,
                            "Busy live --ibus socket inode must NEVER be unlinked on ping timeout",
                        )
                        self.assertEqual(server_state["shutdownCount"], 0)
                        self.assertIsNone(host._daemon_proc, "Must NEVER spawn a 2nd --daemon over a live --ibus socket")

                        # 6) Same-version mismatched fingerprint retirement & replacement by real current binary
                        await asyncio.sleep(0.4)  # let in-flight delayed handler finish cleanly
                        server_state["delaySec"] = 0.0
                        server_state["buildFingerprint"] = "999:cafebabe"
                        replaced = await host.ensure_core_daemon(paths)
                        self.assertTrue(replaced, "Positively verified mismatched daemon must be retired and replaced")
                        self.assertEqual(server_state["shutdownCount"], 1)
                        self.assertTrue(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                        )
                    finally:
                        ctrl_srv.stop()
                        await host.unload()

                    # 7) H-01: Foreign Unix socket returning {"ok": false} or unverified {"ok": true}
                    #    MUST classify as "invalid_response", send ZERO shutdowns, and preserve socket inode!
                    paths.ibus_socket_file.unlink(missing_ok=True)
                    foreign_state = {"shutdowns": 0, "reply": {"ok": False, "error": "unknown_method"}}
                    foreign_srv = IbusControlServer(paths.ibus_socket_file)

                    def foreign_handler(req: dict) -> dict:
                        if req.get("action") == "shutdown":
                            foreign_state["shutdowns"] = int(foreign_state["shutdowns"]) + 1  # type: ignore[arg-type]
                        return dict(foreign_state["reply"])  # type: ignore[arg-type]

                    foreign_srv.start_threaded(foreign_handler)
                    try:
                        f_inode = socket_inode_identity(paths.ibus_socket_file)
                        for fake_reply in (
                            {"ok": False, "error": "unknown_method"},
                            {"ok": True, "service": "some-other-daemon"},
                        ):
                            foreign_state["reply"] = fake_reply
                            p_inv = await async_probe_core_daemon(
                                paths.ibus_socket_file,
                                expected_version=PLUGIN_VERSION,
                                expected_fingerprint=real_fp,
                            )
                            self.assertEqual(p_inv["status"], "invalid_response")
                            self.assertFalse(p_inv["confirmedKbDaemon"])
                            ens_inv = await host.ensure_core_daemon(paths)
                            self.assertFalse(ens_inv)
                            self.assertEqual(foreign_state["shutdowns"], 0, "Must NEVER send shutdown to unverified socket")
                            self.assertEqual(socket_inode_identity(paths.ibus_socket_file), f_inode)
                    finally:
                        foreign_srv.stop()

                    # 8) H-01: Socket inode swap between initial mismatch probe (proc A) and _shutdown_verified_mismatch:
                    #    replacement proc B (matching real_fp) MUST receive ZERO shutdown commands!
                    paths.ibus_socket_file.unlink(missing_ok=True)
                    proc_b_state = {"shutdowns": 0, "diagStops": []}
                    srv_b = IbusControlServer(paths.ibus_socket_file)

                    def proc_b_handler(req: dict) -> dict:
                        act = req.get("action")
                        if act == "shutdown":
                            proc_b_state["shutdowns"] += 1  # type: ignore[operator]
                        if act == "diag_share_stop":
                            proc_b_state["diagStops"].append(req)  # type: ignore[attr-defined]
                            return {"ok": True, "active": False, "status": "stopped"}
                        return {
                            "ok": True,
                            "backend": "rust",
                            "version": PLUGIN_VERSION,
                            "protocolVersion": PROTOCOL_VERSION,
                            "buildFingerprint": real_fp,
                            "ibusMode": True,
                            "ibusConnected": True,
                        }

                    srv_b.start_threaded(proc_b_handler)
                    try:
                        b_inode = socket_inode_identity(paths.ibus_socket_file)
                        assert b_inode is not None
                        stale_probe_a = {
                            "status": "mismatch",
                            "confirmedKbDaemon": True,
                            "socketInode": (b_inode[0], b_inode[1] + 99999),
                            "ibusMode": False,
                            "ibusConnected": False,
                        }
                        retire_swapped = await host._retire_stale_daemon(paths, stale_probe_a, PLUGIN_VERSION, real_fp)
                        self.assertEqual(retire_swapped, "ready")
                        self.assertEqual(proc_b_state["shutdowns"], 0, "New process B must NEVER receive stale shutdown!")

                        # 9) H-03 #6: When start_diagnostic_share times out, Python reconciles & cancels
                        #    the background ticket using its exact `clientToken`!
                        with patch.object(
                            host,
                            "call_core_ipc",
                            new=AsyncMock(return_value={"ok": False, "timedOut": True, "transportError": True, "error": "timed out"}),
                        ):
                            to_start = await plugin.start_diagnostic_share(
                                [],
                                locale="en",
                                ttl_seconds=60,
                                bind_local_only=True,
                                client_token="tok-orphan-guard-77",
                            )
                        self.assertFalse(to_start["ok"])
                        self.assertEqual(to_start["status"], "timeout")
                        self.assertTrue(to_start["reconciledAfterTimeout"])
                        self.assertEqual(len(proc_b_state["diagStops"]), 1)
                        self.assertEqual(proc_b_state["diagStops"][0].get("clientToken"), "tok-orphan-guard-77")
                    finally:
                        srv_b.stop()

        asyncio.run(scenario())

    def test_h02_reconcile_ibus_detects_real_failures_and_propagates_to_callers(self) -> None:
        from keyboard_buddy import rpc_lexicon

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                with isolated_kb_env(Path(tmp)) as (_fake_home, _data_dir, _sock_dir):
                    # Production-mode HostContext (data_dir_override=None, isolated via KB_HOME_DIR/KB_DATA_DIR)
                    host = HostContext(plugin_dir=REPO_ROOT, data_dir_override=None)
                    paths = host.paths()
                    paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths.librime_so.write_bytes(b"\x7fELFmock")
                    (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                    (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
                    (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                    (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text("schema:\n", encoding="utf-8")
                    save_state(paths, {"enabled": True, "activeRepoId": "rime-ice"})

                    # Case A: daemon-reload fails with empty error string -> reconcile_ibus MUST report ok=False
                    with (
                        patch(
                            "keyboard_buddy.rpc_host.async_reconcile_ibus_deployment",
                            new=AsyncMock(
                                return_value={
                                    "daemonReloaded": False,
                                    "restartRequested": True,
                                    "serviceRestarted": True,
                                    "serviceActive": True,
                                    "dropinInstalled": True,
                                    "error": "",
                                }
                            ),
                        ),
                        patch.object(host, "ensure_core_daemon", new=AsyncMock(return_value=True)),
                        patch.object(host, "notify_core_reload", new=AsyncMock(return_value=True)),
                    ):
                        rec_dr = await host.reconcile_ibus(paths, force_restart=True)
                        self.assertFalse(rec_dr["ok"])
                        self.assertIn("daemon-reload", rec_dr["error"])
                        with self.assertRaises(RuntimeError):
                            await rpc_lexicon.set_enabled(host, True)

                    # Case B: service restart fails -> redeploy_rime MUST raise RuntimeError & set task error (never "已就绪")
                    with (
                        patch.object(rpc_lexicon, "run_ephemeral_worker", new=AsyncMock(return_value={})),
                        patch.object(host, "pause_core_before_rime_deploy", new=AsyncMock()),
                        patch(
                            "keyboard_buddy.rpc_host.async_reconcile_ibus_deployment",
                            new=AsyncMock(
                                return_value={
                                    "daemonReloaded": True,
                                    "restartRequested": True,
                                    "serviceRestarted": False,
                                    "serviceActive": False,
                                    "dropinInstalled": True,
                                    "error": "Job for ibus-gamescope.service failed",
                                }
                            ),
                        ),
                        patch.object(host, "ensure_core_daemon", new=AsyncMock(return_value=True)),
                        patch.object(host, "notify_core_reload", new=AsyncMock(return_value=True)),
                    ):
                        with self.assertRaises(RuntimeError) as ctx_rs:
                            await rpc_lexicon.redeploy_rime(host)
                        self.assertIn("ibus-gamescope.service", str(ctx_rs.exception))
                        self.assertEqual(host.task["status"], "error")

                    # Case C: notify_core_reload returns False -> reconcile_ibus MUST report ok=False
                    with (
                        patch(
                            "keyboard_buddy.rpc_host.async_reconcile_ibus_deployment",
                            new=AsyncMock(
                                return_value={
                                    "daemonReloaded": True,
                                    "restartRequested": False,
                                    "serviceRestarted": False,
                                    "serviceActive": True,
                                    "dropinInstalled": True,
                                    "error": "",
                                }
                            ),
                        ),
                        patch.object(host, "ensure_core_daemon", new=AsyncMock(return_value=True)),
                        patch.object(host, "notify_core_reload", new=AsyncMock(return_value=False)),
                    ):
                        rec_rl = await host.reconcile_ibus(paths, force_restart=False)
                        self.assertFalse(rec_rl["ok"])
                        self.assertIn("reload_state", rec_rl["error"])

                    # Case D: missing plugin binary EVEN WHEN deployed paths.ibus_core_binary exists -> MUST NOT fallback!
                    empty_plug = Path(tmp) / "empty-plugin"
                    import shutil as _shutil
                    _shutil.copytree(REPO_ROOT / "ibus", empty_plug / "ibus")
                    paths.ibus_core_binary.parent.mkdir(parents=True, exist_ok=True)
                    _shutil.copy2(host.core_binary_path(), paths.ibus_core_binary)
                    missing_host = HostContext(plugin_dir=empty_plug, data_dir_override=None)
                    self.assertFalse(
                        missing_host.core_binary_path().is_file(),
                        "core_binary_path() MUST NOT fall back to deployed paths.ibus_core_binary!",
                    )
                    with patch(
                        "keyboard_buddy.rpc_host.async_reconcile_ibus_deployment",
                        new=AsyncMock(
                            return_value={
                                "daemonReloaded": True,
                                "restartRequested": False,
                                "serviceRestarted": False,
                                "serviceActive": True,
                                "dropinInstalled": True,
                                "error": "",
                            }
                        ),
                    ):
                        rec_missing = await missing_host.reconcile_ibus(paths, force_restart=False)
                    self.assertFalse(rec_missing["ok"])
                    self.assertIn("missing", rec_missing["error"])

                    # Case E: `ibus_service.async_reload_and_maybe_restart` detects `ibus engine <prev_engine>` failure!
                    from keyboard_buddy import ibus_service
                    paths.systemd_dropin_file.parent.mkdir(parents=True, exist_ok=True)
                    paths.systemd_dropin_file.write_text("[Service]\n", encoding="utf-8")

                    async def fake_run_user_eng_fail(cmd, _user, timeout=15.0):
                        if cmd == ["ibus", "engine"]:
                            return (0, "pinyin\n", "")
                        if cmd == ["ibus", "engine", "pinyin"]:
                            return (1, "", "No engine named pinyin")
                        if cmd[:3] == ["systemctl", "--user", "is-active"]:
                            return (0, "active\n", "")
                        return (0, "", "")

                    with patch("keyboard_buddy.ibus_service.async_run_as_target_user", side_effect=fake_run_user_eng_fail):
                        eng_fail_res = await ibus_service.async_reload_and_maybe_restart(paths, restart_service=True)
                    self.assertTrue(eng_fail_res["engineRestoreAttempted"])
                    self.assertFalse(eng_fail_res["engineRestored"])
                    self.assertIn("Failed to restore IBus engine pinyin", eng_fail_res["error"])

                    # Case F: Real CoreDaemon running headless (`ibusMode=False`) + corrupt `librime.so`:
                    #   - When `engineRestoreAttempted=True`, headless `--daemon` is rejected (`ibusAttached=False`)!
                    #   - Even when `engineRestoreAttempted=False`, real Rust `reload_state` rejects corrupt `librime.so`!
                    try:
                        with patch(
                            "keyboard_buddy.rpc_host.async_reconcile_ibus_deployment",
                            new=AsyncMock(
                                return_value={
                                    "daemonReloaded": True,
                                    "restartRequested": True,
                                    "serviceRestarted": True,
                                    "serviceActive": True,
                                    "dropinInstalled": True,
                                    "previousEngine": "pinyin",
                                    "engineRestoreAttempted": True,
                                    "engineRestored": True,
                                    "error": "",
                                }
                            ),
                        ):
                            rec_headless_and_bad_rime = await host.reconcile_ibus(paths, force_restart=True)
                        self.assertFalse(rec_headless_and_bad_rime["ok"])
                        self.assertFalse(rec_headless_and_bad_rime["ibusAttached"])
                        self.assertFalse(rec_headless_and_bad_rime["reloaded"])
                        self.assertIn("not attached in --ibus mode", rec_headless_and_bad_rime["error"])
                        self.assertIn("reload_state failed", rec_headless_and_bad_rime["error"])
                    finally:
                        await host.unload()

        asyncio.run(scenario())

    def test_h05_h06_manual_zip_save_failure_and_unified_1gib_disk_space_budget(self) -> None:
        from keyboard_buddy import rpc_maintenance

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                tdir = Path(tmp)
                with isolated_kb_env(tdir) as (_fake_home, data_dir, _sock_dir):
                    plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                    paths = plugin._host.paths()

                    # 1) H-05: prepare_native_install(start_handoff=False) skips loopback handoff server
                    #    and preserves zipSaved=False + localZipSaveError when Downloads save fails
                    with (
                        patch.object(
                            rpc_maintenance,
                            "_run_maintenance_cli",
                            new=AsyncMock(
                                return_value={
                                    "ok": True,
                                    "zipVerified": True,
                                    "zipSaved": False,
                                    "localZipDisplayPath": "",
                                    "localZipSaveError": "Permission denied writing ~/Downloads",
                                    "releaseUrl": "https://github.com/ZacharyQin/keyboard-buddy/releases/tag/v0.2.0",
                                    "version": "0.2.0",
                                    "sha256": "a" * 64,
                                    "size": 1024,
                                    "source": "github-releases",
                                }
                            ),
                        ),
                        patch.object(plugin._host, "call_core_ipc", new=AsyncMock()) as mock_ipc,
                    ):
                        res_no_handoff = await plugin.prepare_native_install(False)
                        self.assertTrue(res_no_handoff["ok"])
                        self.assertTrue(res_no_handoff["zipVerified"])
                        self.assertFalse(res_no_handoff["zipSaved"])
                        self.assertFalse(res_no_handoff["handoffStarted"])
                        self.assertEqual(res_no_handoff["localZipDisplayPath"], "")
                        self.assertIn("Permission denied", res_no_handoff["localZipSaveError"])
                        self.assertEqual(mock_ipc.await_count, 0, "Must NOT start loopback server when host lacks native installer")

                    # 2) H-06 + Storage Floor: Unified pre-download & pre-extraction disk budget for voice-zh-offline
                    #    (size = 402,622,227 B, unpackedSize = 488,999,740 B, margin = 256 MiB, post-install floor = 1 GiB)
                    voice_manifest = load_bundles_manifest(REPO_ROOT)["bundles"]["voice-zh-offline"]
                    arch_sz = int(voice_manifest["size"])
                    unpacked_sz = int(voice_manifest["unpackedSize"])
                    self.assertEqual(
                        compute_install_space_needed(arch_sz, unpacked_sz, archive_already_on_disk=False),
                        unpacked_sz + 1024 * 1024 * 1024,
                    )
                    self.assertEqual(
                        compute_install_space_needed(
                            arch_sz,
                            unpacked_sz,
                            archive_already_on_disk=True,
                            reclaimable_bytes=arch_sz,
                        ),
                        (unpacked_sz - arch_sz) + 1024 * 1024 * 1024,
                    )
                    self.assertEqual(
                        compute_install_space_needed(
                            arch_sz,
                            unpacked_sz,
                            archive_already_on_disk=False,
                            margin_bytes=32 * 1024 * 1024,
                            min_post_install_free_bytes=0,
                        ),
                        925_176_399,
                    )
                    self.assertEqual(
                        compute_install_space_needed(
                            arch_sz,
                            unpacked_sz,
                            archive_already_on_disk=True,
                            margin_bytes=32 * 1024 * 1024,
                            min_post_install_free_bytes=0,
                        ),
                        522_554_172,
                    )

                    # 2a) At 800 MiB free (even with a corrupt unverified file in cache_dir!),
                    #     download_and_install_bundle MUST fail before calling fetch_verified_asset!
                    paths.cache_dir.mkdir(parents=True, exist_ok=True)
                    corrupt_cache = paths.cache_dir / voice_manifest["filename"]
                    corrupt_cache.write_bytes(b"corrupt-partial-cache")
                    self.assertFalse(
                        is_verified_cache_reusable(
                            paths.cache_dir,
                            voice_manifest["filename"],
                            voice_manifest["sha256"],
                        )
                    )

                    class Stat800MiB:
                        f_bavail = (800 * 1024 * 1024) // 4096
                        f_frsize = 4096

                    with (
                        patch("os.statvfs", return_value=Stat800MiB()),
                        patch("keyboard_buddy.cdn_fetch.fetch_verified_asset") as spy_fetch,
                    ):
                        with self.assertRaises(OSError) as ctx_low:
                            download_and_install_bundle(REPO_ROOT, paths, "voice-zh-offline")
                        self.assertEqual(ctx_low.exception.errno, errno.ENOSPC)
                        self.assertEqual(spy_fetch.call_count, 0, "fetch_verified_asset must NOT be invoked on low disk space")
                    corrupt_cache.unlink(missing_ok=True)

                    # 2b) At 1 GiB initial free space, Gate 1 (865.5 MiB <= 1024 MiB) passes,
                    #     and after downloading ~367.5 MiB (leaving ~656.5 MiB free),
                    #     Gate 2 (498.0 MiB <= 656.5 MiB) ALSO passes without false rejection!
                    plugin_copy = tdir / "plugin-1gib"
                    (plugin_copy / "config").mkdir(parents=True, exist_ok=True)
                    elf64_stub = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56
                    members = {
                        "libonnxruntime.so": elf64_stub,
                        "firered_stream_vad.aicv": b"AICV",
                        "lexicon.aicl": b"AICL",
                        "bert_mlm.aicb": b"AICB",
                        "firered_punc.aicb": b"AICB",
                        "paraformer/model.int8.ort": b"ORT",
                        "paraformer/tokens.txt": b"<blk> 0\n",
                    }
                    # H-06: Build a REAL sparse `.tar` whose actual `stat().st_size == 385_382_813`!
                    # Any regression to `archive.stat().st_size * 3` (1.15 GiB > 656.5 MiB remaining) WILL FAIL!
                    sparse_src = tdir / "sparse-voice-368m.tar"
                    with tarfile.open(sparse_src, mode="w") as tf:
                        for rel, body in members.items():
                            ti = tarfile.TarInfo(name=rel)
                            ti.size = len(body)
                            ti.mode = 0o755 if rel.endswith(".so") else 0o644
                            tf.addfile(ti, io.BytesIO(body))
                    os.truncate(sparse_src, arch_sz)
                    self.assertEqual(sparse_src.stat().st_size, arch_sz)
                    from keyboard_buddy.cdn_fetch import sha256_file
                    arc_sha = sha256_file(sparse_src)

                    m_copy = load_bundles_manifest(REPO_ROOT)
                    m_copy["bundles"]["voice-zh-offline"]["sha256"] = arc_sha
                    (plugin_copy / "config/bundles-manifest.json").write_text(json.dumps(m_copy), encoding="utf-8")

                    free_bytes_state = [1900 * 1024 * 1024]  # 1900 MiB before sparse download (leaves ~1532.5 MiB with 0 sparse reclaim)

                    class DynamicStatVfs:
                        f_frsize = 1

                        @property
                        def f_bavail(self) -> int:
                            return free_bytes_state[0]

                    def fake_fetch_writing_368mib(**kwargs):
                        free_bytes_state[0] -= arch_sz
                        dl_dest = paths.data_dir / ".dl-simulated-voice.tar"
                        dl_dest.parent.mkdir(parents=True, exist_ok=True)
                        dl_dest.unlink(missing_ok=True)
                        os.link(sparse_src, dl_dest)
                        self.assertEqual(dl_dest.stat().st_size, arch_sz)
                        return dl_dest

                    with (
                        patch("os.statvfs", side_effect=lambda _p: DynamicStatVfs()),
                        patch("keyboard_buddy.cdn_fetch.fetch_verified_asset", side_effect=fake_fetch_writing_368mib) as spy_ok,
                    ):
                        installed_info = download_and_install_bundle(plugin_copy, paths, "voice-zh-offline")
                        self.assertEqual(spy_ok.call_count, 1)
                        self.assertEqual(installed_info["sha256"], arc_sha)
                        self.assertTrue(is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline"))
                    sparse_src.unlink(missing_ok=True)

                    # 3) H-06: High-ratio repo archive (`< 60 KiB` compressed `.tar.gz` -> `48 MiB` uncompressed dict)
                    #    verifies `inspect_tar_unpacked_bytes` enforces real 48 MiB + 32 MiB = 80 MiB budget AND
                    #    `local_archive` extracts directly without calling `shutil.copy2`!
                    from keyboard_buddy.repos import download_repo
                    hi_repo_tgz = tdir / "hi-ratio-rime-ice.tar.gz"
                    with gzip.open(hi_repo_tgz, "wb", compresslevel=6) as gzf:
                        with tarfile.open(mode="w", fileobj=gzf) as tf:
                            big_dict = b"a\ta\t1\n" * (8 * 1024 * 1024)  # 48 MiB uncompressed!
                            ti = tarfile.TarInfo(name="rime-ice/rime_ice.dict.yaml")
                            ti.size = len(big_dict)
                            ti.mode = 0o644
                            tf.addfile(ti, io.BytesIO(big_dict))
                    self.assertLess(hi_repo_tgz.stat().st_size, 256 * 1024)

                    class Stat65MiB:
                        f_bavail = 65 * 1024 * 1024
                        f_frsize = 1

                    # 65 MiB free would falsely pass `estimatedSize * 2` or `actual_tar_sz * 2`,
                    # but MUST fail against real 48 MiB unpacked + 32 MiB margin = 80 MiB!
                    with patch("os.statvfs", side_effect=lambda _p: Stat65MiB()):
                        with self.assertRaises(OSError) as ctx_repo_low:
                            download_repo(REPO_ROOT, paths, "rime-ice", local_archive=hi_repo_tgz)
                        self.assertEqual(ctx_repo_low.exception.errno, errno.ENOSPC)

                    import shutil as _shutil_mod
                    with patch.object(_shutil_mod, "copy2", side_effect=AssertionError("Must NOT copy2 local_archive!")) as spy_copy2:
                        repo_rec = download_repo(REPO_ROOT, paths, "rime-ice", local_archive=hi_repo_tgz)
                        self.assertEqual(repo_rec["versionRef"], "local")
                        self.assertEqual(spy_copy2.call_count, 0)
                        self.assertTrue((paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").is_file())

        asyncio.run(scenario())


    def test_omp_astra_security_and_transactional_invariants(self) -> None:
        from unittest.mock import AsyncMock, patch
        from keyboard_buddy import rpc_lexicon
        from keyboard_buddy.paths import load_state, save_state
        from keyboard_buddy.repos import assemble_rime_workspace

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                data_dir = Path(tmp) / "kb-omp"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()

                # --- (A) User custom files in rime-user/ (my_custom.custom.yaml + lua/user.lua) survive 100% across assemble & full Rime uninstall ---
                (paths.repos_dir / "rime-ice" / "lua").mkdir(parents=True, exist_ok=True)
                (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                    "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                    encoding="utf-8",
                )
                (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                    "---\nname: rime_ice\nversion: \"1.0\"\n...\n测试\tce shi\t100\n",
                    encoding="utf-8",
                )
                (paths.repos_dir / "rime-ice" / "lua" / "rime_ice_Managed.lua").write_text(
                    "-- plugin managed lua\n",
                    encoding="utf-8",
                )
                paths.repos_state_file.write_text('{"rime-ice":{"installedAt":1,"kind":"schema-pack"}}', encoding="utf-8")
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELFmock")

                # User manually creates my_custom.custom.yaml and lua/user.lua inside rime-user/
                (paths.rime_user_dir / "lua").mkdir(parents=True, exist_ok=True)
                user_custom_yaml = paths.rime_user_dir / "my_custom.custom.yaml"
                user_lua_script = paths.rime_user_dir / "lua" / "user.lua"
                user_custom_yaml.write_text("patch:\n  switches/@0/reset: 1\n", encoding="utf-8")
                user_lua_script.write_text("return function(input) end\n", encoding="utf-8")
                paths.custom_phrase_file.write_text("用户短语\tyhdy\t100000\n", encoding="utf-8")

                save_state(paths, {"enabled": True, "activeRepoId": "rime-ice", "activeSchema": "rime_ice"})
                assemble_rime_workspace(REPO_ROOT, paths)
                (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")

                # Both managed and user files exist right after workspace assembly
                self.assertTrue((paths.rime_user_dir / "lua" / "rime_ice_Managed.lua").is_file())
                self.assertTrue(user_custom_yaml.is_file())
                self.assertTrue(user_lua_script.is_file())

                # Execute full 1-click Rime Core + Repos uninstall
                await plugin.remove_rime_core_assets()
                self.assertFalse(paths.runtime_dir.exists())
                self.assertFalse(paths.repos_dir.exists())
                self.assertFalse((paths.rime_user_dir / "build").exists())
                self.assertFalse((paths.rime_user_dir / "rime_ice.schema.yaml").exists())
                self.assertFalse((paths.rime_user_dir / "default.custom.yaml").exists())
                self.assertFalse((paths.rime_user_dir / "lua" / "rime_ice_Managed.lua").exists())
                # User custom files & custom_phrase.txt MUST survive 100% intact!
                self.assertTrue(user_custom_yaml.is_file(), "my_custom.custom.yaml must survive full Rime uninstall")
                self.assertEqual(user_custom_yaml.read_text(encoding="utf-8"), "patch:\n  switches/@0/reset: 1\n")
                self.assertTrue(user_lua_script.is_file(), "lua/user.lua must survive full Rime uninstall")
                self.assertEqual(user_lua_script.read_text(encoding="utf-8"), "return function(input) end\n")
                self.assertTrue(paths.custom_phrase_file.is_file())

                # --- (B) Path traversal & unknown repo_id security boundary on uninstall_repo ---
                outside_victim = Path(tmp) / "outside-victim"
                outside_victim.mkdir(parents=True, exist_ok=True)
                (outside_victim / "precious.txt").write_text("do-not-delete", encoding="utf-8")
                for malicious_id in (
                    "../outside-victim",
                    "../../etc",
                    "rime-ice/../outside-victim",
                    "unknown-unlisted-repo",
                    ".hidden",
                    "",
                ):
                    with self.assertRaises(ValueError):
                        await plugin.uninstall_repo(malicious_id)
                self.assertTrue((outside_victim / "precious.txt").is_file())

                # Symlink inside repos_dir pointing outside must only unlink the symlink, NEVER delete target contents!
                paths.repos_dir.mkdir(parents=True, exist_ok=True)
                symlink_repo = paths.repos_dir / "zhwiktionary"
                symlink_repo.symlink_to(outside_victim, target_is_directory=True)
                await plugin.uninstall_repo("zhwiktionary")
                self.assertFalse(symlink_repo.exists() or symlink_repo.is_symlink())
                self.assertTrue((outside_victim / "precious.txt").is_file(), "External symlink target must NEVER be deleted")

                # --- (C) remove_runtime_bundle resets activeSchema from Shuangpin back to primary repo's Full-Pinyin defaultSchema ---
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELFmock")
                (paths.repos_dir / "rime-wanxiang").mkdir(parents=True, exist_ok=True)
                save_state(
                    paths,
                    {
                        "enabled": True,
                        "activeRepoId": "rime-wanxiang",
                        "activeSchema": "double_pinyin_flypy",
                        "shuangpin": {"enabled": True, "scheme": "flypy", "keycapHints": True, "keycapHintsPref": True},
                    },
                )
                st_rt_removed = await plugin.remove_runtime_bundle()
                self.assertFalse(st_rt_removed["shuangpin"]["enabled"])
                self.assertEqual(
                    load_state(paths)["activeSchema"],
                    "wanxiang",
                    "Runtime-only removal must reset activeSchema to primary repo's Full-Pinyin defaultSchema",
                )
                self.assertEqual(st_rt_removed["activeSchema"], "wanxiang")

                # --- (D) Transactional rollback when active dict-addon uninstall fails during Rime deploy ---
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELFmock")
                (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                    "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                    encoding="utf-8",
                )
                (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                    "---\nname: rime_ice\nversion: \"1.0\"\n...\n词\tci\t10\n",
                    encoding="utf-8",
                )
                addon_dir = paths.repos_dir / "mw2fcitx-moegirl"
                addon_dir.mkdir(parents=True, exist_ok=True)
                (addon_dir / "moegirl.dict.yaml").write_text(
                    "---\nname: moegirl\nversion: \"1.0\"\n...\n萌娘\tmeng niang\t99\n",
                    encoding="utf-8",
                )
                paths.repos_state_file.write_text(
                    '{"rime-ice":{"installedAt":1,"kind":"schema-pack"},"mw2fcitx-moegirl":{"installedAt":2,"kind":"dict-addon"}}',
                    encoding="utf-8",
                )
                save_state(
                    paths,
                    {
                        "enabled": True,
                        "activeRepoId": "rime-ice",
                        "activeSchema": "rime_ice",
                        "enabledAddons": ["mw2fcitx-moegirl"],
                    },
                )
                assemble_rime_workspace(REPO_ROOT, paths)
                (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: [rime_ice]\n", encoding="utf-8")
                (paths.rime_user_dir / "build" / "rime_ice.table.bin").write_bytes(b"GOOD_COMPILED_TABLE")

                orig_ephemeral = rpc_lexicon.run_ephemeral_worker

                async def failing_deploy_worker(fn, *w_args):
                    if fn.__name__ == "run_rime_deploy_subprocess":
                        raise RuntimeError("Simulated librime deploy crash")
                    return await orig_ephemeral(fn, *w_args)

                with (
                    patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=failing_deploy_worker),
                    patch.object(plugin._host, "reconcile_ibus", new=AsyncMock(return_value=True)) as mock_rollback_reconcile,
                ):
                    with self.assertRaisesRegex(RuntimeError, "Simulated librime deploy crash"):
                        await plugin.uninstall_repo("mw2fcitx-moegirl")
                    self.assertEqual(mock_rollback_reconcile.await_count, 1)

                # Verify 100% atomic rollback: addon repo dir, build/rime_ice.table.bin, enabledAddons, and repos-installed.json are all intact!
                self.assertTrue((addon_dir / "moegirl.dict.yaml").is_file(), "Rolled-back addon repo must still exist")
                self.assertEqual(
                    (paths.rime_user_dir / "build" / "rime_ice.table.bin").read_bytes(),
                    b"GOOD_COMPILED_TABLE",
                    "Previous working build/ artifacts must be restored on deploy failure",
                )
                self.assertEqual(load_state(paths)["enabledAddons"], ["mw2fcitx-moegirl"])
                self.assertIn("mw2fcitx-moegirl", json.loads(paths.repos_state_file.read_text(encoding="utf-8")))

                # --- (E) Removing voice-zh-offline while voice.mode == "online" keeps voice.enabled=True & skips force_restart ---
                vdir = paths.bundles_dir / "voice-zh-offline"
                (vdir / "paraformer").mkdir(parents=True, exist_ok=True)
                for rel in (
                    "libonnxruntime.so",
                    "firered_stream_vad.aicv",
                    "lexicon.aicl",
                    "bert_mlm.aicb",
                    "firered_punc.aicb",
                    "paraformer/model.int8.ort",
                    "paraformer/tokens.txt",
                ):
                    (vdir / rel).write_bytes(b"stub")
                paths.voice_secret_file.write_text('{"apiKey":"sk-online-valid-1234"}', encoding="utf-8")
                save_state(
                    paths,
                    {
                        "enabledBundles": ["voice-zh-offline"],
                        "voice": {"enabled": True, "mode": "online", "provider": "openai_compat"},
                    },
                )
                with patch.object(plugin._host, "reconcile_ibus", new=AsyncMock(return_value=True)) as mock_online_reconcile:
                    st_online_after = await plugin.remove_bundle("voice-zh-offline")
                    mock_online_reconcile.assert_awaited_once_with(paths, force_restart=False)
                self.assertFalse(vdir.exists())
                self.assertTrue(st_online_after["voice"]["enabled"], "Online voice must remain enabled when offline bundle is deleted")
                self.assertEqual(st_online_after["voice"]["mode"], "online")

        asyncio.run(scenario())



    def test_omp_astra_round3_final_p0_p1_p2_and_zero_false_positive_invariants(self) -> None:
        import os
        from unittest.mock import AsyncMock, patch
        from keyboard_buddy import repos as repos_mod, rpc_lexicon
        from keyboard_buddy.paths import atomic_write_json, load_state, save_state
        from keyboard_buddy.repos import MANAGED_RIME_MANIFEST_NAME, assemble_rime_workspace
        from keyboard_buddy.shuangpin import sync_custom_phrase_double

        def _populate_baseline_69442df_workspace(paths: Any) -> None:
            """Construct an authentic baseline 69442df workspace on disk WITHOUT calling v2 assemble_rime_workspace (no .kb-managed-files.json)!"""
            (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
            (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                encoding="utf-8",
            )
            (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                '---\nname: rime_ice\nversion: "1.0"\nimport_tables:\n  - cn_dicts/8105\n...\n词\tci\t10\n',
                encoding="utf-8",
            )
            (paths.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
            (paths.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").write_text(
                '---\nname: moegirl\nversion: "1.0"\n...\n萌娘\tmeng niang\t99\n',
                encoding="utf-8",
            )
            paths.repos_state_file.write_text(
                '{"rime-ice":{"installedAt":1,"kind":"schema-pack"},"mw2fcitx-moegirl":{"installedAt":2,"kind":"dict-addon"}}',
                encoding="utf-8",
            )
            paths.rime_user_dir.mkdir(parents=True, exist_ok=True)
            (paths.rime_user_dir / "rime_ice.schema.yaml").write_text(
                (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            (paths.rime_user_dir / "moegirl.dict.yaml").write_text(
                (paths.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").read_text(encoding="utf-8"),
                encoding="utf-8",
            )
            # Baseline 69442df injected `rime_ice.dict.yaml` containing `moegirl` in `import_tables`:
            (paths.rime_user_dir / "rime_ice.dict.yaml").write_text(
                '---\nname: rime_ice\nversion: "1.0"\nimport_tables:\n  - cn_dicts/8105\n  - moegirl\n...\n词\tci\t10\n',
                encoding="utf-8",
            )
            (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: [rime_ice]\n", encoding="utf-8")
            (paths.rime_user_dir / "build" / "stale_moegirl.table.bin").write_bytes(b"STALE_MOEGIRL_BIN")
            save_state(
                paths,
                {
                    "enabled": True,
                    "activeRepoId": "rime-ice",
                    "activeSchema": "rime_ice",
                    "enabledAddons": ["mw2fcitx-moegirl"],
                },
            )

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                # =====================================================================
                # 1) [P0 · B3-1] Offline addon uninstall when `rime-user/` is a root symlink:
                #    External `build/` MUST remain untouched, operation MUST abort with ValueError,
                #    and repo, repos-installed.json, and state.json MUST remain 100% unchanged!
                # =====================================================================
                d_b31 = Path(tmp) / "kb-b3-1"
                outside_ws = Path(tmp) / "outside-b3-1"
                (outside_ws / "build").mkdir(parents=True, exist_ok=True)
                ext_build_file = outside_ws / "build" / "precious-external.bin"
                ext_build_file.write_bytes(b"EXTERNAL_BUILD_DO_NOT_DELETE")

                p_b31 = Plugin(plugin_dir=REPO_ROOT, data_dir=d_b31)
                paths_b31 = p_b31._host.paths()
                (paths_b31.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths_b31.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
                (paths_b31.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").write_text("name: moegirl\n", encoding="utf-8")
                paths_b31.repos_state_file.write_text(
                    '{"rime-ice":{"installedAt":1,"kind":"schema-pack"},"mw2fcitx-moegirl":{"installedAt":2,"kind":"dict-addon"}}',
                    encoding="utf-8",
                )
                # Note: librime.so is ABSENT (offline path!) and rime-user is a root symlink -> outside_ws
                paths_b31.data_dir.mkdir(parents=True, exist_ok=True)
                paths_b31.rime_user_dir.symlink_to(outside_ws, target_is_directory=True)
                save_state(paths_b31, {"enabled": False, "activeRepoId": "rime-ice", "enabledAddons": ["mw2fcitx-moegirl"]})

                with self.assertRaisesRegex(ValueError, "symbolic link|symlink"):
                    await p_b31.uninstall_repo("mw2fcitx-moegirl")
                self.assertEqual(ext_build_file.read_bytes(), b"EXTERNAL_BUILD_DO_NOT_DELETE", "External build/ must NEVER be deleted")
                self.assertTrue((paths_b31.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").is_file(), "Addon repo must remain intact")
                self.assertIn("mw2fcitx-moegirl", json.loads(paths_b31.repos_state_file.read_text(encoding="utf-8")))
                self.assertEqual(load_state(paths_b31)["enabledAddons"], ["mw2fcitx-moegirl"])

                # =====================================================================
                # 2) [P0 · B3-2] Predictable `.tmp` pre-planted symlinks & unchanged custom_phrase.txt
                #    across atomic_write_json, custom_phrase, shuangpin, assemble_rime_workspace, and rollback!
                # =====================================================================
                d_b32 = Path(tmp) / "kb-b3-2"
                outside_b32 = Path(tmp) / "outside-b3-2"
                outside_b32.mkdir(parents=True, exist_ok=True)
                victim_file = outside_b32 / "victim.txt"
                victim_file.write_text("UNTOUCHED_VICTIM", encoding="utf-8")

                p_b32 = Plugin(plugin_dir=REPO_ROOT, data_dir=d_b32)
                paths_b32 = p_b32._host.paths()
                (paths_b32.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths_b32.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
                paths_b32.rime_user_dir.mkdir(parents=True, exist_ok=True)
                paths_b32.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths_b32.librime_so.write_bytes(b"\x7fELFmock")

                # Pre-plant old predictable PID-based `.tmp` symlinks pointing at victim_file!
                pid = os.getpid()
                for pre_tmp in (
                    paths_b32.data_dir / f".state.json.{pid}.1.tmp",
                    paths_b32.rime_user_dir / f".custom_phrase.txt.{pid}.tmp",
                    paths_b32.rime_user_dir / f".custom_phrase.txt.{pid}.restore.tmp",
                    paths_b32.rime_user_dir / f".custom_phrase_double.txt.{pid}.tmp",
                    paths_b32.rime_user_dir / f".default.custom.yaml.{pid}.tmp",
                ):
                    pre_tmp.parent.mkdir(parents=True, exist_ok=True)
                    pre_tmp.symlink_to(victim_file)

                save_state(paths_b32, {"enabled": True, "activeRepoId": "rime-ice"})
                await p_b32.save_custom_phrase("测试词", "ce shi ci", 100000)
                cp_stat_before = os.lstat(paths_b32.custom_phrase_file)
                assemble_rime_workspace(REPO_ROOT, paths_b32)
                cp_stat_after = os.lstat(paths_b32.custom_phrase_file)
                self.assertEqual(
                    cp_stat_before.st_ino,
                    cp_stat_after.st_ino,
                    "assemble_rime_workspace must NOT rewrite unchanged existing custom_phrase.txt",
                )
                self.assertEqual(victim_file.read_text(encoding="utf-8"), "UNTOUCHED_VICTIM")

                # =====================================================================
                # 3) [P0 · B1-1] User-authored or user-modified `custom_phrase_double.txt`
                #    is NEVER overwritten by save_custom_phrase, remove_custom_phrase, OR set_shuangpin_config,
                #    AND normal plugin updates refresh `.kb-managed-files.json` SHA-256 so full uninstall cleans it!
                # =====================================================================
                # 3a) Normal plugin-managed `custom_phrase_double.txt` refreshes v2 manifest SHA-256 on save/remove/scheme switch
                manifest_before_phrase = json.loads((paths_b32.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).read_text(encoding="utf-8"))
                sha_cp_double_1 = manifest_before_phrase["files"]["custom_phrase_double.txt"]
                await p_b32.save_custom_phrase("双拼联动", "shuang pin lian dong", 100000)
                manifest_after_phrase = json.loads((paths_b32.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).read_text(encoding="utf-8"))
                sha_cp_double_2 = manifest_after_phrase["files"]["custom_phrase_double.txt"]
                self.assertNotEqual(sha_cp_double_1, sha_cp_double_2, "Manifest SHA-256 must update when RPC updates custom_phrase_double.txt")

                # Build fake prebuilt shuangpin files so set_shuangpin_config takes hot-switch path calling sync_custom_phrase_double
                from keyboard_buddy.shuangpin import all_workspace_schema_ids
                bdir_32 = paths_b32.rime_user_dir / "build"
                bdir_32.mkdir(parents=True, exist_ok=True)
                sids_32 = all_workspace_schema_ids("rime_ice")
                (bdir_32 / "default.yaml").write_text("schema_list:\n" + "\n".join(f"- schema: {s}" for s in sids_32) + "\n", encoding="utf-8")
                for s in sids_32:
                    (bdir_32 / f"{s}.prism.bin").write_bytes(b"PRISM")
                    (bdir_32 / f"{s}.schema.yaml").write_text(f"schema:\n  schema_id: {s}\n", encoding="utf-8")

                await p_b32.set_shuangpin_config({"enabled": True, "scheme": "ms"})
                manifest_after_sp = json.loads((paths_b32.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).read_text(encoding="utf-8"))
                import hashlib
                live_double_sha = hashlib.sha256((paths_b32.rime_user_dir / "custom_phrase_double.txt").read_bytes()).hexdigest()
                self.assertEqual(manifest_after_sp["files"]["custom_phrase_double.txt"], live_double_sha)

                # 3b) User manually edits `custom_phrase_double.txt` -> save_custom_phrase, remove_custom_phrase,
                #     set_shuangpin_config, AND remove_rime_core_assets ALL preserve user's edited file untouched!
                user_hand_double = "# User custom double phrase table\n专属双拼\tzssp\t999999\n"
                (paths_b32.rime_user_dir / "custom_phrase_double.txt").write_text(user_hand_double, encoding="utf-8")
                await p_b32.save_custom_phrase("新短语", "xin duan yu", 100000)
                self.assertEqual((paths_b32.rime_user_dir / "custom_phrase_double.txt").read_text(encoding="utf-8"), user_hand_double)
                await p_b32.remove_custom_phrase("新短语", "xin duan yu")
                self.assertEqual((paths_b32.rime_user_dir / "custom_phrase_double.txt").read_text(encoding="utf-8"), user_hand_double)
                await p_b32.set_shuangpin_config({"scheme": "zrm"})
                self.assertEqual((paths_b32.rime_user_dir / "custom_phrase_double.txt").read_text(encoding="utf-8"), user_hand_double)
                await p_b32.remove_rime_core_assets()
                self.assertEqual((paths_b32.rime_user_dir / "custom_phrase_double.txt").read_text(encoding="utf-8"), user_hand_double)

                # =====================================================================
                # 4) [P0 · B1-2 + T4] Distinct test cases for:
                #    (i) Valid v2 manifest STILL PRESENT + user-modified managed file -> preserved!
                #    (ii) Unactivated/unrecorded repo in `repos/` or non-dict file inside addon repo -> NEVER treated as plugin-owned!
                #    (iii) Directory named `.kb-managed-files.json` containing user files -> NEVER recursively deleted!
                # =====================================================================
                # Case 4(i): Valid v2 manifest present on disk + user modified `rime_ice.custom.yaml`
                d_b12a = Path(tmp) / "kb-b12-v2-keep"
                p_b12a = Plugin(plugin_dir=REPO_ROOT, data_dir=d_b12a)
                paths_b12a = p_b12a._host.paths()
                (paths_b12a.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths_b12a.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
                paths_b12a.repos_state_file.write_text('{"rime-ice":{"installedAt":1,"kind":"schema-pack"}}', encoding="utf-8")
                save_state(paths_b12a, {"enabled": False, "activeRepoId": "rime-ice"})
                assemble_rime_workspace(REPO_ROOT, paths_b12a)
                self.assertTrue((paths_b12a.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).is_file())
                edited_v2_yaml = "patch:\n  menu/page_size: 8 # user edited WITH v2 manifest intact!\n"
                (paths_b12a.rime_user_dir / "rime_ice.custom.yaml").write_text(edited_v2_yaml, encoding="utf-8")
                await p_b12a.remove_rime_core_assets()
                self.assertEqual(
                    (paths_b12a.rime_user_dir / "rime_ice.custom.yaml").read_text(encoding="utf-8"),
                    edited_v2_yaml,
                    "v2 manifest SHA-256 mismatch path (with manifest present!) must preserve user-modified file",
                )

                # Case 4(ii) & 4(iii): Legacy workspace without v2 manifest:
                # - Unrecorded/unactivated directory `repos/unactivated-pack/lua/same.lua` with identical content to user's `rime-user/lua/same.lua`
                # - Addon directory `repos/mw2fcitx-moegirl/README.md` with identical content to user's `rime-user/README.md`
                # - Directory `rime-user/.kb-managed-files.json/precious_note.txt`
                d_b12b = Path(tmp) / "kb-b12-legacy-strict"
                p_b12b = Plugin(plugin_dir=REPO_ROOT, data_dir=d_b12b)
                paths_b12b = p_b12b._host.paths()
                (paths_b12b.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths_b12b.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
                (paths_b12b.repos_dir / "unactivated-pack" / "lua").mkdir(parents=True, exist_ok=True)
                (paths_b12b.repos_dir / "unactivated-pack" / "lua" / "same.lua").write_text("-- identical lua", encoding="utf-8")
                (paths_b12b.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
                (paths_b12b.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").write_text("name: moegirl\n", encoding="utf-8")
                (paths_b12b.repos_dir / "mw2fcitx-moegirl" / "README.md").write_text("# identical readme", encoding="utf-8")
                paths_b12b.repos_state_file.write_text(
                    '{"rime-ice":{"installedAt":1,"kind":"schema-pack"},"mw2fcitx-moegirl":{"installedAt":2,"kind":"dict-addon"}}',
                    encoding="utf-8",
                )
                save_state(paths_b12b, {"enabled": False, "activeRepoId": "rime-ice", "enabledAddons": ["mw2fcitx-moegirl"]})

                (paths_b12b.rime_user_dir / "lua").mkdir(parents=True, exist_ok=True)
                (paths_b12b.rime_user_dir / "lua" / "same.lua").write_text("-- identical lua", encoding="utf-8")
                (paths_b12b.rime_user_dir / "README.md").write_text("# identical readme", encoding="utf-8")
                # Directory named `.kb-managed-files.json`!
                weird_mf_dir = paths_b12b.rime_user_dir / MANAGED_RIME_MANIFEST_NAME
                weird_mf_dir.mkdir(parents=True, exist_ok=True)
                (weird_mf_dir / "precious_note.txt").write_text("user note inside dir", encoding="utf-8")

                await p_b12b.remove_rime_core_assets()
                self.assertTrue((paths_b12b.rime_user_dir / "lua" / "same.lua").is_file(), "Unactivated repo file must not match legacy ownership")
                self.assertTrue((paths_b12b.rime_user_dir / "README.md").is_file(), "Non-dict file from addon repo must not match legacy ownership")
                self.assertTrue((weird_mf_dir / "precious_note.txt").is_file(), "Directory named .kb-managed-files.json must NEVER be rmtree-deleted!")

                # =====================================================================
                # 5) [P1 · H04 + T1] Authentic 69442df pre-manifest upgrade (NO v2 manifest,
                #    corrupted manifest, AND v1 list-format manifest) across BOTH:
                #    (a) Online addon uninstall with runtime present
                #    (b) Offline addon uninstall after runtime-only removal -> reinstall runtime -> set_enabled(True)
                #        (without test manually clearing `rimeNeedsRedeploy`!)
                # =====================================================================
                for variant in ("no_manifest", "corrupt_manifest", "v1_list_manifest"):
                    d_up = Path(tmp) / f"kb-upgrade-online-{variant}"
                    p_up = Plugin(plugin_dir=REPO_ROOT, data_dir=d_up)
                    paths_up = p_up._host.paths()
                    _populate_baseline_69442df_workspace(paths_up)
                    paths_up.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths_up.librime_so.write_bytes(b"\x7fELFmock")
                    if variant == "corrupt_manifest":
                        (paths_up.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).write_text("{broken", encoding="utf-8")
                    elif variant == "v1_list_manifest":
                        (paths_up.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).write_text(
                            '{"schemaVersion":1,"files":["rime_ice.schema.yaml","rime_ice.dict.yaml","moegirl.dict.yaml"]}',
                            encoding="utf-8",
                        )

                    def _fake_subprocess_deploy(_pdir: Path, p_arg: Any, timeout: float = 180.0) -> None:
                        bdir = p_arg.rime_user_dir / "build"
                        bdir.mkdir(parents=True, exist_ok=True)
                        (bdir / "default.yaml").write_text("schema_list: [{schema: rime_ice}]\n", encoding="utf-8")
                        from keyboard_buddy.paths import update_state_atomic
                        update_state_atomic(
                            p_arg,
                            lambda cur: {"reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1, "rimeNeedsRedeploy": False},
                        )

                    with patch.object(repos_mod, "run_rime_deploy_subprocess", side_effect=_fake_subprocess_deploy):
                        await p_up.uninstall_repo("mw2fcitx-moegirl")

                    self.assertFalse((paths_up.rime_user_dir / "moegirl.dict.yaml").exists(), f"[{variant}] moegirl.dict.yaml must be removed")
                    self.assertNotIn(
                        "moegirl",
                        (paths_up.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8"),
                        f"[{variant}] moegirl must be stripped from rime_ice.dict.yaml import_tables on first upgrade uninstall!",
                    )

                # 5(b): Authentic 69442df pre-manifest workspace -> remove_runtime_bundle -> offline uninstall_repo("mw2fcitx-moegirl") -> reinstall -> set_enabled(True)
                d_up_off = Path(tmp) / "kb-upgrade-offline"
                p_up_off = Plugin(plugin_dir=REPO_ROOT, data_dir=d_up_off)
                paths_up_off = p_up_off._host.paths()
                _populate_baseline_69442df_workspace(paths_up_off)
                paths_up_off.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths_up_off.librime_so.write_bytes(b"\x7fELFmock")

                await p_up_off.remove_runtime_bundle()
                st_off_rm = await p_up_off.uninstall_repo("mw2fcitx-moegirl")
                self.assertFalse((paths_up_off.rime_user_dir / "build").exists())
                self.assertFalse((paths_up_off.rime_user_dir / "moegirl.dict.yaml").exists())
                self.assertNotIn("moegirl", (paths_up_off.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8"))
                self.assertFalse(st_off_rm["deployed"])
                self.assertTrue(load_state(paths_up_off)["rimeNeedsRedeploy"])

                # Reinstall librime and re-enable via production run_rime_deploy_subprocess state update ( mocking only run_as_target_user! )
                paths_up_off.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths_up_off.librime_so.write_bytes(b"\x7fELFmock")

                class _OkProc:
                    returncode = 0
                    stdout = ""
                    stderr = ""

                def _fake_run_target_user(cmd: list[str], *_a: Any, **_kw: Any) -> Any:
                    bdir = paths_up_off.rime_user_dir / "build"
                    bdir.mkdir(parents=True, exist_ok=True)
                    (bdir / "default.yaml").write_text("schema_list: [{schema: rime_ice}]\n", encoding="utf-8")
                    return _OkProc()

                with patch.object(repos_mod, "run_as_target_user", side_effect=_fake_run_target_user):
                    st_reen = await p_up_off.set_enabled(True)
                self.assertTrue(st_reen["enabled"])
                self.assertFalse(load_state(paths_up_off).get("rimeNeedsRedeploy"), "Production run_rime_deploy_subprocess must clear rimeNeedsRedeploy")

                # =====================================================================
                # 6) [P1 · H02-1 / H02-2 / H02-3 / T3] Real `Path.rename` boundary fault injection
                #    inside `_restore_rime_user_preserving_live_user_files`:
                #    Even when workspace backup rename fails:
                #    - `enabledAddons` in state.json IS STILL RESTORED!
                #    - `repos-installed.json` IS STILL RESTORED!
                #    - Sole `.rime-user-tx-*` backup IS PRESERVED!
                #    - `reconcile_ibus` IS INVOKED and `task.status` EXITS `"running"` to `"error"`!
                # =====================================================================
                d_h02 = Path(tmp) / "kb-h02-real-rename"
                p_h02 = Plugin(plugin_dir=REPO_ROOT, data_dir=d_h02)
                paths_h02 = p_h02._host.paths()
                _populate_baseline_69442df_workspace(paths_h02)
                paths_h02.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths_h02.librime_so.write_bytes(b"\x7fELFmock")

                orig_path_rename = Path.rename

                def _faulty_rename(self_p: Path, target_p: Path) -> Path:
                    # Inject rename failure strictly on the real `backup_dir.rename(rime_user_dir)` boundary!
                    if self_p.name.startswith(".rime-user-tx-") and Path(target_p) == paths_h02.rime_user_dir:
                        raise OSError("Simulated EIO on real backup_dir.rename(rime_user_dir)")
                    return orig_path_rename(self_p, target_p)

                def _fake_ok_deploy(_pdir: Path, p_arg: Any, timeout: float = 180.0) -> None:
                    bdir = p_arg.rime_user_dir / "build"
                    bdir.mkdir(parents=True, exist_ok=True)
                    (bdir / "default.yaml").write_text("schema_list: [{schema: rime_ice}]\n", encoding="utf-8")

                rec_calls = 0

                async def _fail_first_then_recover_reconcile(_p: Any, force_restart: bool = False) -> bool:
                    nonlocal rec_calls
                    rec_calls += 1
                    if rec_calls == 1:
                        # Fail AFTER index_attempted=True & state_attempted=True so ALL 4 resources need rollback!
                        p_h02._host._last_reconcile_error = "Simulated post-index reconcile failure"
                        return False
                    return True

                with (
                    patch.object(repos_mod, "run_rime_deploy_subprocess", side_effect=_fake_ok_deploy),
                    patch.object(Path, "rename", autospec=True, side_effect=_faulty_rename),
                    patch.object(p_h02._host, "reconcile_ibus", side_effect=_fail_first_then_recover_reconcile),
                ):
                    with self.assertRaisesRegex(RuntimeError, "restore rime-user"):
                        await p_h02.uninstall_repo("mw2fcitx-moegirl")

                # Verify H02-1 + T3: despite workspace rename failing, repo, state, index, daemon, and task status ALL recovered!
                self.assertEqual(p_h02._host.task["status"], "error", "Task must exit running status")
                self.assertEqual(rec_calls, 2, "Daemon recovery reconcile must execute after rollback")
                self.assertTrue((paths_h02.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").is_file(), "Staged repo restored")
                self.assertEqual(load_state(paths_h02)["enabledAddons"], ["mw2fcitx-moegirl"], "enabledAddons restored despite workspace rename failure!")
                self.assertIn("mw2fcitx-moegirl", json.loads(paths_h02.repos_state_file.read_text(encoding="utf-8")), "repos-installed.json restored!")
                tx_baks = list(paths_h02.data_dir.glob(".rime-user-tx-*"))
                self.assertEqual(len(tx_baks), 1, "Sole backup directory preserved when rename failed")
                self.assertTrue((tx_baks[0] / "build" / "stale_moegirl.table.bin").is_file())

                # =====================================================================
                # 7) [P1 · H05 + T5] True async barrier concurrency test:
                #    While `uninstall_repo` is suspended mid-deploy:
                #    - Task A calls REAL `p.save_custom_phrase(...)` RPC (contends on `host.lock()`!)
                #    - Task B calls REAL `p.set_appearance_config(...)` RPC
                #    - User also drops a new unmanaged file `rime-user/lua/new_live.lua`
                #    - Deploy then crashes -> rollback preserves new_live.lua, appearance, AND serialized save_custom_phrase succeeds cleanly!
                # =====================================================================
                d_h05 = Path(tmp) / "kb-h05-barrier"
                p_h05 = Plugin(plugin_dir=REPO_ROOT, data_dir=d_h05)
                paths_h05 = p_h05._host.paths()
                _populate_baseline_69442df_workspace(paths_h05)
                paths_h05.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths_h05.librime_so.write_bytes(b"\x7fELFmock")

                deploy_entered = asyncio.Event()
                release_deploy = asyncio.Event()
                orig_worker = rpc_lexicon.run_ephemeral_worker

                async def _barrier_worker(fn: Any, *w_args: Any) -> Any:
                    if fn.__name__ == "run_rime_deploy_subprocess":
                        # User creates a brand-new custom Lua script in rime-user/ AFTER snapshot was taken!
                        (paths_h05.rime_user_dir / "lua").mkdir(parents=True, exist_ok=True)
                        (paths_h05.rime_user_dir / "lua" / "new_live.lua").write_text("-- added mid-deploy\n", encoding="utf-8")
                        deploy_entered.set()
                        await release_deploy.wait()
                        raise RuntimeError("Deploy crashed after barrier")
                    return await orig_worker(fn, *w_args)

                with patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=_barrier_worker):
                    uninstall_task = asyncio.create_task(p_h05.uninstall_repo("mw2fcitx-moegirl"))
                    await asyncio.wait_for(deploy_entered.wait(), timeout=2.0)

                    # During deploy pause window: H03-2 `_deploy_suspended` MUST block concurrent `ensure_core_daemon`!
                    self.assertFalse(
                        await p_h05._host.ensure_core_daemon(paths_h05),
                        "ensure_core_daemon must refuse to spawn core daemon while Rime deploy is suspended!",
                    )

                    # Concurrent real RPCs fired as independent tasks while deploy is in-flight!
                    phrase_rpc_task = asyncio.create_task(p_h05.save_custom_phrase("异步屏障词", "ybzpc", 100000))
                    app_rpc_task = asyncio.create_task(p_h05.set_appearance_config({"themeId": "kb-slate-glass", "bgOpacity": 0.65}))
                    await asyncio.sleep(0.03)
                    self.assertFalse(phrase_rpc_task.done(), "save_custom_phrase RPC must serialize behind host.lock() during deploy")

                    await app_rpc_task
                    release_deploy.set()

                    with self.assertRaisesRegex(RuntimeError, "Deploy crashed after barrier"):
                        await uninstall_task
                    await phrase_rpc_task

                st_h05 = load_state(paths_h05)
                self.assertEqual(st_h05["enabledAddons"], ["mw2fcitx-moegirl"])
                self.assertEqual(st_h05["appearance"]["themeId"], "kb-slate-glass")
                self.assertEqual(st_h05["appearance"]["bgOpacity"], 0.65)
                self.assertTrue((paths_h05.rime_user_dir / "lua" / "new_live.lua").is_file(), "Newly added user Lua file during deploy must survive rollback!")
                self.assertIn("异步屏障词\tybzpc", paths_h05.custom_phrase_file.read_text(encoding="utf-8"))

                # =====================================================================
                # 8) [P1 · H03-1 & H03-2] Strict IPC reload payload checks (missing fields,
                #    empty activeSchema, mandarinSynced=False, englishSynced=False) AND
                #    pause_core_before_rime_deploy aborting when external socket refuses shutdown!
                # =====================================================================
                d_h03 = Path(tmp) / "kb-h03-strict"
                p_h03 = Plugin(plugin_dir=REPO_ROOT, data_dir=d_h03)
                paths_h03 = p_h03._host.paths()
                paths_h03.ibus_socket_file.parent.mkdir(parents=True, exist_ok=True)
                paths_h03.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths_h03.librime_so.write_bytes(b"\x7fELFmock")
                (paths_h03.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths_h03.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
                (paths_h03.bundles_dir / "swipe-en-lexicon").mkdir(parents=True, exist_ok=True)
                (paths_h03.bundles_dir / "swipe-en-lexicon" / "en.json").write_text('{"entries":[]}', encoding="utf-8")
                save_state(
                    paths_h03,
                    {
                        "enabled": True,
                        "activeSchema": "rime_ice",
                        "swipeEnabled": True,
                        "enabledBundles": ["swipe-en-lexicon"],
                    },
                )

                current_reply: dict[str, Any] = {"ok": True}

                async def _stubborn_daemon(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
                    raw = await reader.readline()
                    if raw:
                        writer.write((json.dumps(current_reply) + "\n").encode("utf-8"))
                        await writer.drain()
                    writer.close()
                    await writer.wait_closed()

                srv_h03 = await asyncio.start_unix_server(_stubborn_daemon, path=str(paths_h03.ibus_socket_file))
                try:
                    # 8a) Missing rimeReady field -> rejected!
                    current_reply = {"ok": True, "activeSchema": "rime_ice"}
                    self.assertFalse(await p_h03._host.reconcile_ibus(paths_h03))
                    self.assertIn("rimeReady=None", p_h03._host._last_reconcile_error)

                    # 8b) Empty activeSchema -> rejected!
                    current_reply = {"ok": True, "rimeReady": True, "activeSchema": ""}
                    self.assertFalse(await p_h03._host.reconcile_ibus(paths_h03))
                    self.assertIn("empty/missing activeSchema", p_h03._host._last_reconcile_error)

                    # 8c) mandarinSynced=False while Pinyin swipe is enabled -> rejected!
                    current_reply = {"ok": True, "rimeReady": True, "activeSchema": "rime_ice", "mandarinSynced": False, "englishSynced": True}
                    self.assertFalse(await p_h03._host.reconcile_ibus(paths_h03))
                    self.assertIn("mandarinSynced", p_h03._host._last_reconcile_error)

                    # 8d) englishSynced=False while English swipe is enabled -> rejected!
                    current_reply = {"ok": True, "rimeReady": True, "activeSchema": "rime_ice", "mandarinSynced": True, "englishSynced": False}
                    self.assertFalse(await p_h03._host.reconcile_ibus(paths_h03))
                    self.assertIn("englishSynced", p_h03._host._last_reconcile_error)

                    # 8e) All fields valid -> accepted!
                    current_reply = {"ok": True, "rimeReady": True, "activeSchema": "rime_ice", "mandarinSynced": True, "englishSynced": True}
                    self.assertTrue(await p_h03._host.reconcile_ibus(paths_h03))

                    # 8f) Stubborn socket that stays alive after shutdown -> pause_core_before_rime_deploy MUST raise RuntimeError!
                    current_reply = {"ok": True}
                    with self.assertRaisesRegex(RuntimeError, "仍在运行"):
                        await p_h03._host.pause_core_before_rime_deploy(paths_h03)
                    p_h03._host.release_deploy_suspension()
                finally:
                    srv_h03.close()
                    await srv_h03.wait_closed()
                    paths_h03.ibus_socket_file.unlink(missing_ok=True)

                # =====================================================================
                # 9) [P2 · S3 & Legacy Voice Custom BaseUrl]
                #    - Active PID staging dir `.repo-zhwiktionary-.pid<cur_pid>.xyz` and recovery `.removing-zhwiktionary-123`
                #      are NEVER reported as disposable residue or deleted by remove_repo!
                #    - Dead PID staging dir `.repo-zhwiktionary-.pid99999999.xyz` IS reported and cleaned!
                #    - Legacy voice state without `mode` and without API key, using custom self-hosted `baseUrl`,
                #      resolves identically to `"online"` in BOTH `get_state` (`rpc_voice`) and `remove_bundle` (`rpc_swipe`)!
                # =====================================================================
                d_s3 = Path(tmp) / "kb-s3-ownership"
                p_s3 = Plugin(plugin_dir=REPO_ROOT, data_dir=d_s3)
                paths_s3 = p_s3._host.paths()
                live_stage = paths_s3.repos_dir / f".repo-zhwiktionary-.pid{os.getpid()}.live"
                recovery_copy = paths_s3.repos_dir / ".removing-zhwiktionary-sole-recovery"
                dead_stage = paths_s3.repos_dir / ".repo-zhwiktionary-.pid99999999.dead"
                for d_item in (live_stage, recovery_copy, dead_stage):
                    d_item.mkdir(parents=True, exist_ok=True)
                    (d_item / "data.txt").write_bytes(b"12345")

                st_s3 = await p_s3.get_state()
                zhw_s3 = next(r for r in st_s3["repositories"] if r["id"] == "zhwiktionary")
                self.assertTrue(zhw_s3["hasResidue"])
                self.assertEqual(zhw_s3["diskBytes"], 5, "Only dead-PID orphan staging dir should count toward cleanable residue bytes")

                await p_s3.uninstall_repo("zhwiktionary")
                self.assertFalse(dead_stage.exists(), "Dead-PID orphan staging dir cleaned")
                self.assertTrue(live_stage.is_dir(), "Live-PID staging dir MUST NOT be deleted!")
                self.assertTrue(recovery_copy.is_dir(), ".removing-* recovery copy MUST NOT be deleted by generic remove_repo!")

                # Legacy custom self-hosted ASR baseUrl without explicit mode or API key:
                d_vcustom = Path(tmp) / "kb-voice-custom-url"
                p_vcustom = Plugin(plugin_dir=REPO_ROOT, data_dir=d_vcustom)
                paths_vcustom = p_vcustom._host.paths()
                (paths_vcustom.bundles_dir / "voice-zh-offline").mkdir(parents=True, exist_ok=True)
                (paths_vcustom.bundles_dir / "voice-zh-offline" / "partial.tmp").write_bytes(b"partial")
                save_state(
                    paths_vcustom,
                    {"voice": {"enabled": True, "provider": "openai_compat", "baseUrl": "http://192.168.1.50:8000/v1"}},
                )
                st_vc_before = await p_vcustom.get_state()
                self.assertEqual(st_vc_before["voice"]["mode"], "online")
                st_vc_after = await p_vcustom.remove_bundle("voice-zh-offline")
                self.assertEqual(st_vc_after["voice"]["mode"], "online")
                self.assertTrue(st_vc_after["voice"]["enabled"], "Self-hosted online endpoint must remain enabled across offline residue cleanup")

        asyncio.run(scenario())


    def test_upload_diagnostics_rpc_delegates_sanitized_category_and_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, isolated_kb_env(Path(tmp)) as (_home, data_dir, _sock):
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            fake_reply = {
                "ok": True,
                "code": "KB-8F3K-2A9C",
                "category": "voice",
                "retentionDays": 90,
                "deduped": False,
                "sizeBytes": 4120,
            }
            with patch(
                "keyboard_buddy.rpc_maintenance._run_maintenance_cli",
                new=AsyncMock(return_value=fake_reply),
            ) as mocked_cli:
                res = asyncio.run(
                    plugin.upload_diagnostics(
                        category=" VOICE ",
                        frontend_errors=[{"source": "voice.start", "message": "[KB_ERR] Error:RUNTIME_FAULT", "at": 1}],
                        frontend_probe={"deckyVersion": "3.1.0"},
                    )
                )
            self.assertEqual(res["ok"], True)
            self.assertEqual(res["code"], "KB-8F3K-2A9C")
            mocked_cli.assert_awaited_once()
            _, call_args, call_kwargs = mocked_cli.mock_calls[0]
            self.assertEqual(call_args[1]["action"], "diag_upload")
            self.assertEqual(call_args[1]["category"], "voice")
            self.assertEqual(len(call_args[1]["frontendErrors"]), 1)
            self.assertEqual(call_kwargs["timeout_sec"], 18.0)


if __name__ == "__main__":
    unittest.main()
