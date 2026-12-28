"""Regression tests for Option A v2 voice bundle URLs, Ed25519 release manifest builder, and maintenance RPCs."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.bundles import is_voice_offline_bundle_ready, load_bundles_manifest
from keyboard_buddy.cdn_fetch import build_asset_candidate_urls
from keyboard_buddy.plugin import Plugin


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
        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=Path(tmp))
                lic = await plugin.get_licenses()
                self.assertIn("sourceArchive", lic)
                self.assertTrue(lic["sourceArchive"]["url"].endswith("-sources.zip"))

                core_bin = plugin._host.core_binary_path()
                if core_bin.is_file():
                    upd = await plugin.get_update_status()
                    self.assertIn("currentVersion", upd)

                    cp = plugin._host.paths().custom_phrase_file
                    cp.parent.mkdir(parents=True, exist_ok=True)
                    cp.write_text("绝密短语测试\tjuemi\t99999\n", encoding="utf-8")
                    await plugin.set_voice_config({"apiKey": "sk-UNITTEST-SECRET-7777", "baseUrl": "https://10.0.0.9:8443/v1"})
                    diag = await plugin.export_diagnostics([{"at": 1, "source": "ui", "message": "err sk-ERR-999 /home/deck/foo"}])
                    self.assertTrue(diag.get("ok"), f"diag={diag}")
                    blob = json.dumps(diag, ensure_ascii=False)
                    self.assertNotIn("绝密短语测试", blob)
                    self.assertNotIn("sk-UNITTEST-SECRET", blob)
                    self.assertNotIn("sk-ERR-999", blob)
                    self.assertNotIn("10.0.0.9", blob)

                    st = await plugin.get_storage_usage()
                    self.assertTrue(st.get("ok"), f"storage={st}")
                    cleared = await plugin.clear_storage_category("allSafe")
                    self.assertTrue(cleared.get("ok"))

        asyncio.run(scenario())


    def test_settings_asset_uninstaller_cascades_and_preserves_custom_phrases(self) -> None:
        from unittest.mock import AsyncMock, patch
        from keyboard_buddy.paths import load_state, save_state

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                data_dir = Path(tmp) / "kb-data"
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
                    # 5a) Uninstalling an INACTIVE dict-addon removes files without unnecessary Rime redeploy
                    await plugin.uninstall_repo("zhwiktionary")
                    self.assertEqual(worker_calls, ["remove_repo"])
                    self.assertEqual(mock_pause.await_count, 0)

                    # 5b) Uninstalling an ACTIVE dict-addon stages removal, runs Rime workspace redeploy, purges staged dir on commit, and reconciles IBus!
                    worker_calls.clear()
                    await plugin.uninstall_repo("mw2fcitx-moegirl")
                    self.assertIn("assemble_rime_workspace", worker_calls)
                    self.assertIn("run_rime_deploy_subprocess", worker_calls)
                    self.assertIn("_purge_path", worker_calls)
                    self.assertFalse((paths.repos_dir / "mw2fcitx-moegirl").exists())
                    self.assertEqual(mock_pause.await_count, 1)
                    self.assertEqual(mock_reconcile.await_count, 1)
                    self.assertEqual(load_state(paths)["enabledAddons"], [])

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


if __name__ == "__main__":
    unittest.main()
