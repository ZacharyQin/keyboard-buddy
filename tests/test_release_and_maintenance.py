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

        cands = build_asset_candidate_urls(
            voice["filename"],
            expected_size=voice["size"],
            direct_urls=urls,
            skip_default_cdn=True,
            mirror_prefix="https://gh-proxy.com",
        )
        cand_urls = [u for _, u in cands]
        self.assertEqual(cand_urls[0], urls[0])
        self.assertEqual(cand_urls[1], urls[1])
        self.assertEqual(cand_urls[2], f"https://gh-proxy.com/{urls[2]}")
        self.assertEqual(cand_urls[3], urls[2])
        for u in cand_urls:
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
        from keyboard_buddy.paths import load_state

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                with isolated_kb_env(Path(tmp)) as (_fake_home, data_dir, _sock_dir):
                    plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                    paths = plugin._host.paths()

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
                    self.assertTrue(st_en_rime_on["swipe"]["enabled"])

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
                    self.assertFalse(st_en_rime_off["swipe"]["enabled"])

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
                    self.assertEqual(st_after_rime["phraseCount"], 1)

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

                    from keyboard_buddy import rpc_lexicon

                    paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                    paths.librime_so.write_bytes(b"\x7fELFmock")
                    (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                    (paths.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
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
                    worker_calls: list[str] = []
                    orig_worker = rpc_lexicon.run_ephemeral_worker

                    async def spy_worker(fn, *w_args):
                        worker_calls.append(fn.__name__)
                        if fn.__name__ in ("assemble_rime_workspace", "run_rime_deploy_subprocess"):
                            return {}
                        return await orig_worker(fn, *w_args)

                    with (
                        patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=spy_worker),
                        patch.object(plugin._host, "pause_core_before_rime_deploy", new=AsyncMock()) as mock_pause,
                        patch.object(plugin._host, "reconcile_ibus", new=AsyncMock()) as mock_reconcile,
                    ):
                        await plugin.uninstall_repo("zhwiktionary")
                        self.assertEqual(worker_calls, ["remove_repo"])
                        self.assertEqual(mock_pause.await_count, 0)

                        worker_calls.clear()
                        await plugin.uninstall_repo("mw2fcitx-moegirl")
                        self.assertEqual(
                            worker_calls,
                            ["remove_repo", "assemble_rime_workspace", "run_rime_deploy_subprocess"],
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

                        # Mapped stop_diagnostic_share & get_diagnostic_share_status with real hung server
                        real_status_to = await asyncio.wait_for(plugin.get_diagnostic_share_status(), timeout=3.0)
                        self.assertFalse(real_status_to["ok"])
                        self.assertEqual(real_status_to["status"], "timeout")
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
                                expected_version="0.1.0",
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_ver = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version="0.1.0",
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_ver["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 2)

                        # 3b) Same version "0.1.0", different buildFingerprint
                        server_state["version"] = "0.1.0"
                        server_state["buildFingerprint"] = "123:deadbeef"
                        self.assertFalse(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version="0.1.0",
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_fp = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version="0.1.0",
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_fp["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 4)

                        # 3c) Same version "0.1.0", EMPTY/missing buildFingerprint (H-02)
                        server_state["buildFingerprint"] = ""
                        self.assertFalse(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version="0.1.0",
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_empty_fp = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version="0.1.0",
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
                                expected_version="0.1.0",
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_proto = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version="0.1.0",
                            expected_fingerprint=real_fp,
                        )
                        self.assertEqual(p_proto["status"], "mismatch")
                        self.assertEqual(server_state["pingCount"], 8)

                        # 3e) Matching version + fingerprint + protocolVersion
                        server_state["protocolVersion"] = PROTOCOL_VERSION
                        self.assertTrue(
                            is_ibus_socket_ready(
                                paths.ibus_socket_file,
                                expected_version="0.1.0",
                                expected_fingerprint=real_fp,
                            )
                        )
                        p_ok = await async_probe_core_daemon(
                            paths.ibus_socket_file,
                            expected_version="0.1.0",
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
                                expected_version="0.1.0",
                                expected_fingerprint=real_fp,
                            )
                        )
                    finally:
                        ctrl_srv.stop()
                        await host.unload()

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

                    # Case D: missing core binary -> reconcile_ibus MUST report ok=False
                    empty_plug = Path(tmp) / "empty-plugin"
                    import shutil as _shutil
                    _shutil.copytree(REPO_ROOT / "ibus", empty_plug / "ibus")
                    missing_host = HostContext(plugin_dir=empty_plug, data_dir_override=None)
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

                    # 2) H-06: Unified pre-download & pre-extraction peak disk budget for voice-zh-offline
                    #    (size = 385,382,813 B, unpackedSize = 488,626,535 B, margin = 33,554,432 B)
                    voice_manifest = load_bundles_manifest(REPO_ROOT)["bundles"]["voice-zh-offline"]
                    arch_sz = int(voice_manifest["size"])
                    unpacked_sz = int(voice_manifest["unpackedSize"])
                    self.assertEqual(
                        compute_install_space_needed(arch_sz, unpacked_sz, archive_already_on_disk=False),
                        907_563_780,
                    )
                    self.assertEqual(
                        compute_install_space_needed(arch_sz, unpacked_sz, archive_already_on_disk=True),
                        522_180_967,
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
                    arc_buf = io.BytesIO()
                    with gzip.GzipFile(filename="", mode="wb", fileobj=arc_buf, mtime=0) as gz:
                        with tarfile.open(mode="w", fileobj=gz) as tf:
                            for rel, body in members.items():
                                ti = tarfile.TarInfo(name=rel)
                                ti.size = len(body)
                                ti.mode = 0o755 if rel.endswith(".so") else 0o644
                                tf.addfile(ti, io.BytesIO(body))
                    arc_bytes = arc_buf.getvalue()
                    arc_sha = hashlib.sha256(arc_bytes).hexdigest()

                    m_copy = load_bundles_manifest(REPO_ROOT)
                    m_copy["bundles"]["voice-zh-offline"]["sha256"] = arc_sha
                    # Keep the real 385,382,813 size & 488,626,535 unpackedSize in manifest to test the real 1 GiB budget!
                    (plugin_copy / "config/bundles-manifest.json").write_text(json.dumps(m_copy), encoding="utf-8")

                    free_bytes_state = [1024 * 1024 * 1024]  # 1.0 GiB before download

                    class DynamicStatVfs:
                        f_frsize = 1

                        @property
                        def f_bavail(self) -> int:
                            return free_bytes_state[0]

                    def fake_fetch_writing_368mib(**kwargs):
                        # Simulate writing the 385,382,813-byte archive to disk, reducing free space to 656.5 MiB!
                        free_bytes_state[0] -= arch_sz
                        dl_dest = paths.data_dir / ".dl-simulated-voice.tar.gz"
                        dl_dest.parent.mkdir(parents=True, exist_ok=True)
                        dl_dest.write_bytes(arc_bytes)
                        return dl_dest

                    with (
                        patch("os.statvfs", side_effect=lambda _p: DynamicStatVfs()),
                        patch("keyboard_buddy.cdn_fetch.fetch_verified_asset", side_effect=fake_fetch_writing_368mib) as spy_ok,
                    ):
                        installed_info = download_and_install_bundle(plugin_copy, paths, "voice-zh-offline")
                        self.assertEqual(spy_ok.call_count, 1)
                        self.assertEqual(installed_info["sha256"], arc_sha)
                        self.assertTrue(is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline"))

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
