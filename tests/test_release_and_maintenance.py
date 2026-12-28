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



    def test_omp_astra_round2_sha256_manifest_symlink_tx_and_daemon_sync_invariants(self) -> None:
        from unittest.mock import AsyncMock, patch
        from keyboard_buddy import rpc_lexicon
        from keyboard_buddy.paths import load_state, save_state
        from keyboard_buddy.repos import MANAGED_RIME_MANIFEST_NAME, assemble_rime_workspace

        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                # =====================================================================
                # 1) [B1 / S4] Missing OR corrupted .kb-managed-files.json + user-authored
                #    default.custom.yaml & double_pinyin_flypy.custom.yaml MUST NOT be deleted
                #    during remove_rime_core_assets OR overwritten during assemble_rime_workspace!
                # =====================================================================
                d1 = Path(tmp) / "kb-b1"
                p1 = Plugin(plugin_dir=REPO_ROOT, data_dir=d1)
                paths1 = p1._host.paths()
                (paths1.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths1.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                    "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                    encoding="utf-8",
                )
                (paths1.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                    '---\nname: rime_ice\nversion: "1.0"\n...\n词\tci\t10\n',
                    encoding="utf-8",
                )
                paths1.repos_state_file.write_text('{"rime-ice":{"installedAt":1,"kind":"schema-pack"}}', encoding="utf-8")
                paths1.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths1.librime_so.write_bytes(b"\x7fELFmock")
                paths1.rime_user_dir.mkdir(parents=True, exist_ok=True)

                user_def_custom = "patch:\n  menu/page_size: 9  # hand-authored by user!\n"
                user_sp_custom = "patch:\n  speller/delimiter: \"'\"  # user flypy override\n"
                (paths1.rime_user_dir / "default.custom.yaml").write_text(user_def_custom, encoding="utf-8")
                (paths1.rime_user_dir / "double_pinyin_flypy.custom.yaml").write_text(user_sp_custom, encoding="utf-8")
                # Corrupt manifest file on disk
                (paths1.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).write_text("{corrupt-json!!", encoding="utf-8")
                save_state(paths1, {"enabled": True, "activeRepoId": "rime-ice", "activeSchema": "rime_ice"})

                # 1a) assemble_rime_workspace must NOT overwrite unmanaged user default.custom.yaml or double_pinyin_flypy.custom.yaml!
                assemble_rime_workspace(REPO_ROOT, paths1)
                self.assertEqual((paths1.rime_user_dir / "default.custom.yaml").read_text(encoding="utf-8"), user_def_custom)
                self.assertEqual(
                    (paths1.rime_user_dir / "double_pinyin_flypy.custom.yaml").read_text(encoding="utf-8"),
                    user_sp_custom,
                )
                manifest_v2 = json.loads((paths1.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).read_text(encoding="utf-8"))
                self.assertEqual(manifest_v2["schemaVersion"], 2)
                self.assertIsInstance(manifest_v2["files"], dict)
                self.assertNotIn("default.custom.yaml", manifest_v2["files"])
                self.assertNotIn("double_pinyin_flypy.custom.yaml", manifest_v2["files"])
                self.assertIn("rime_ice.custom.yaml", manifest_v2["files"])

                # 1b) If user later edits a previously plugin-generated file (rime_ice.custom.yaml), SHA-256 mismatch protects it!
                user_edited_rime_ice_custom = "patch:\n  menu/page_size: 7  # user edited after install\n"
                (paths1.rime_user_dir / "rime_ice.custom.yaml").write_text(user_edited_rime_ice_custom, encoding="utf-8")

                # 1c) Delete manifest completely to also test missing-manifest legacy cleanup
                (paths1.rime_user_dir / MANAGED_RIME_MANIFEST_NAME).unlink()
                await p1.remove_rime_core_assets()
                self.assertFalse((paths1.rime_user_dir / "rime_ice.schema.yaml").exists(), "Exact-SHA repo copy must be cleaned")
                self.assertFalse((paths1.rime_user_dir / "double_pinyin_zrm.custom.yaml").exists(), "Unmodified plugin patch must be cleaned")
                self.assertEqual((paths1.rime_user_dir / "default.custom.yaml").read_text(encoding="utf-8"), user_def_custom)
                self.assertEqual(
                    (paths1.rime_user_dir / "double_pinyin_flypy.custom.yaml").read_text(encoding="utf-8"),
                    user_sp_custom,
                )
                self.assertEqual(
                    (paths1.rime_user_dir / "rime_ice.custom.yaml").read_text(encoding="utf-8"),
                    user_edited_rime_ice_custom,
                )

                # =====================================================================
                # 2) [B3] Symlink escape inside rime-user/ (symlinked subdir `lua/` and
                #    symlinked `default.custom.yaml`) MUST fail closed without touching outside target!
                # =====================================================================
                d2 = Path(tmp) / "kb-b3"
                outside_dir = Path(tmp) / "outside-b3"
                outside_dir.mkdir(parents=True, exist_ok=True)
                outside_lua = outside_dir / "victim.lua"
                outside_lua.write_text("-- outside original", encoding="utf-8")
                outside_def = outside_dir / "outside_default.yaml"
                outside_def.write_text("outside: true\n", encoding="utf-8")

                p2 = Plugin(plugin_dir=REPO_ROOT, data_dir=d2)
                paths2 = p2._host.paths()
                (paths2.repos_dir / "rime-ice" / "lua").mkdir(parents=True, exist_ok=True)
                (paths2.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                    "schema:\n  schema_id: rime_ice\n",
                    encoding="utf-8",
                )
                (paths2.repos_dir / "rime-ice" / "lua" / "victim.lua").write_text("-- overwritten!", encoding="utf-8")
                save_state(paths2, {"enabled": True, "activeRepoId": "rime-ice"})

                # 2a) Symlinked directory `rime-user/lua -> outside_dir` rejected!
                paths2.rime_user_dir.mkdir(parents=True, exist_ok=True)
                (paths2.rime_user_dir / "lua").symlink_to(outside_dir, target_is_directory=True)
                with self.assertRaisesRegex(ValueError, "symlink"):
                    assemble_rime_workspace(REPO_ROOT, paths2)
                self.assertEqual(outside_lua.read_text(encoding="utf-8"), "-- outside original")
                (paths2.rime_user_dir / "lua").unlink()

                # 2b) Symlinked file `rime-user/default.custom.yaml -> outside_def` rejected!
                (paths2.rime_user_dir / "default.custom.yaml").symlink_to(outside_def)
                with self.assertRaisesRegex(ValueError, "symlink"):
                    assemble_rime_workspace(REPO_ROOT, paths2)
                self.assertEqual(outside_def.read_text(encoding="utf-8"), "outside: true\n")

                # 2c) Leading/trailing whitespace in repo_id rejected strictly!
                for ws_id in (" rime-ice", "rime-ice ", "\trime-ice", "rime-ice\n"):
                    with self.assertRaises(ValueError):
                        await p2.uninstall_repo(ws_id)

                # =====================================================================
                # 3) [H02 + H05] ENOSPC during snapshot & rollback-rename failure preserve
                #    sole backup + restore daemon; concurrent appearance & custom_phrase edits survive rollback!
                # =====================================================================
                d3 = Path(tmp) / "kb-h02-h05"
                p3 = Plugin(plugin_dir=REPO_ROOT, data_dir=d3)
                paths3 = p3._host.paths()
                paths3.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths3.librime_so.write_bytes(b"\x7fELFmock")
                (paths3.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths3.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                    "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                    encoding="utf-8",
                )
                (paths3.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                    '---\nname: rime_ice\nversion: "1.0"\n...\n词\tci\t10\n',
                    encoding="utf-8",
                )
                (paths3.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
                (paths3.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").write_text(
                    '---\nname: moegirl\nversion: "1.0"\n...\n萌娘\tmeng niang\t99\n',
                    encoding="utf-8",
                )
                paths3.repos_state_file.write_text(
                    '{"rime-ice":{"installedAt":1,"kind":"schema-pack"},"mw2fcitx-moegirl":{"installedAt":2,"kind":"dict-addon"}}',
                    encoding="utf-8",
                )
                save_state(
                    paths3,
                    {
                        "enabled": True,
                        "activeRepoId": "rime-ice",
                        "activeSchema": "rime_ice",
                        "enabledAddons": ["mw2fcitx-moegirl"],
                        "appearance": {"themeId": "native-compat", "floating": False},
                    },
                )
                assemble_rime_workspace(REPO_ROOT, paths3)
                (paths3.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths3.rime_user_dir / "build" / "default.yaml").write_text("schema_list: [rime_ice]\n", encoding="utf-8")

                # 3a) ENOSPC during _snapshot_tree BEFORE try-body in old code: must NOT leave task="running", must keep addon & restart daemon!
                orig_ephemeral = rpc_lexicon.run_ephemeral_worker

                async def enospc_snapshot_worker(fn, *w_args):
                    if fn.__name__ == "_snapshot_tree":
                        raise OSError(28, "No space left on device")
                    return await orig_ephemeral(fn, *w_args)

                with (
                    patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=enospc_snapshot_worker),
                    patch.object(p3._host, "reconcile_ibus", new=AsyncMock(return_value=True)) as mock_enospc_rec,
                ):
                    with self.assertRaises(OSError):
                        await p3.uninstall_repo("mw2fcitx-moegirl")
                    self.assertEqual(mock_enospc_rec.await_count, 1, "Daemon must be reconciled even if snapshot fails with ENOSPC")
                self.assertEqual(p3._host.task["status"], "error", "Task must never remain stuck in running after ENOSPC")
                self.assertTrue((paths3.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").is_file())
                self.assertEqual(load_state(paths3)["enabledAddons"], ["mw2fcitx-moegirl"])

                # 3b) Concurrent set_appearance_config AND custom_phrase edit while deploy is running, followed by deploy crash:
                #     Lexicon fields roll back, while concurrent appearance & custom_phrase edits MUST be preserved!
                async def concurrent_edit_then_fail_worker(fn, *w_args):
                    if fn.__name__ == "run_rime_deploy_subprocess":
                        await p3.set_appearance_config({"themeId": "kb-slate-glass", "floating": True})
                        from keyboard_buddy.custom_phrase import upsert_phrase
                        upsert_phrase(paths3, "并发新词", "bfxc", 100000)
                        raise RuntimeError("Deploy failed after concurrent edits")
                    return await orig_ephemeral(fn, *w_args)

                with (
                    patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=concurrent_edit_then_fail_worker),
                    patch.object(p3._host, "reconcile_ibus", new=AsyncMock(return_value=True)),
                ):
                    with self.assertRaisesRegex(RuntimeError, "Deploy failed after concurrent edits"):
                        await p3.uninstall_repo("mw2fcitx-moegirl")

                st_after_rb = load_state(paths3)
                self.assertEqual(st_after_rb["enabledAddons"], ["mw2fcitx-moegirl"], "Lexicon enabledAddons rolled back")
                self.assertEqual(
                    st_after_rb["appearance"]["themeId"],
                    "kb-slate-glass",
                    "Concurrent appearance save MUST NOT be clobbered by lexicon state rollback",
                )
                self.assertTrue(st_after_rb["appearance"]["floating"])
                self.assertIn(
                    "并发新词\tbfxc",
                    paths3.custom_phrase_file.read_text(encoding="utf-8"),
                    "Concurrent custom_phrase.txt edit MUST NOT be clobbered by workspace directory rollback",
                )

                # 3c) If workspace restore fails during rollback, sole backup directory `.rime-user-tx-*` MUST NOT be purged!
                async def fail_deploy_and_restore_worker(fn, *w_args):
                    if fn.__name__ == "run_rime_deploy_subprocess":
                        raise RuntimeError("Primary deploy failure")
                    if fn.__name__ == "_restore_rime_user_preserving_live_custom_phrases":
                        raise OSError("Simulated rename failure during rollback")
                    return await orig_ephemeral(fn, *w_args)

                with (
                    patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=fail_deploy_and_restore_worker),
                    patch.object(p3._host, "reconcile_ibus", new=AsyncMock(return_value=True)),
                ):
                    with self.assertRaises(OSError):
                        await p3.uninstall_repo("mw2fcitx-moegirl")

                tx_backups = list(paths3.data_dir.glob(".rime-user-tx-*"))
                self.assertEqual(len(tx_backups), 1, "Sole backup directory MUST be preserved when workspace rollback fails!")
                self.assertTrue((tx_backups[0] / "build" / "default.yaml").is_file())

                # =====================================================================
                # 4) [H03 / S10] Daemon / IBus reconcile failure MUST raise RuntimeError
                #    instead of reporting false success!
                # =====================================================================
                d4 = Path(tmp) / "kb-h03"
                p4 = Plugin(plugin_dir=REPO_ROOT, data_dir=d4)
                paths4 = p4._host.paths()
                (paths4.bundles_dir / "swipe-ctc-encoder").mkdir(parents=True, exist_ok=True)
                (paths4.bundles_dir / "swipe-ctc-encoder" / "libkb_swipe_ctc.so").write_bytes(b"ctc")
                save_state(paths4, {"enabledBundles": ["swipe-ctc-encoder"]})

                with patch.object(p4._host, "reconcile_ibus", new=AsyncMock(return_value=False)):
                    p4._host._last_reconcile_error = "ibus-gamescope.service failed to restart"
                    with self.assertRaisesRegex(RuntimeError, "ibus-gamescope.service failed to restart"):
                        await p4.remove_bundle("swipe-ctc-encoder")

                # Real Unix domain socket test for notify_core_reload_detail detecting rimeReady=False and activeSchema mismatch!
                sock_dir = Path(tmp) / "sock"
                sock_dir.mkdir(parents=True, exist_ok=True)
                paths4.ibus_socket_file.parent.mkdir(parents=True, exist_ok=True)
                save_state(paths4, {"enabled": True, "activeSchema": "double_pinyin_flypy"})
                paths4.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths4.librime_so.write_bytes(b"\x7fELFmock")
                (paths4.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths4.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")

                reply_payload = {"ok": True, "rimeReady": False, "activeSchema": "rime_ice"}

                async def _mock_daemon_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
                    await reader.readline()
                    writer.write((json.dumps(reply_payload) + "\n").encode("utf-8"))
                    await writer.drain()
                    writer.close()
                    await writer.wait_closed()

                srv = await asyncio.start_unix_server(_mock_daemon_client, path=str(paths4.ibus_socket_file))
                try:
                    # rimeReady=False when pinyin engine is desired -> reconcile_ibus returns False and raises via require_reconcile_ibus!
                    ok1 = await p4._host.reconcile_ibus(paths4, force_restart=False)
                    self.assertFalse(ok1)
                    self.assertIn("rimeReady=False", p4._host._last_reconcile_error)

                    # activeSchema mismatch -> reconcile_ibus returns False!
                    reply_payload = {"ok": True, "rimeReady": True, "activeSchema": "rime_ice"}
                    ok2 = await p4._host.reconcile_ibus(paths4, force_restart=False)
                    self.assertFalse(ok2)
                    self.assertIn("activeSchema mismatch", p4._host._last_reconcile_error)

                    # Exact match -> reconcile_ibus succeeds!
                    reply_payload = {"ok": True, "rimeReady": True, "activeSchema": "double_pinyin_flypy"}
                    ok3 = await p4._host.reconcile_ibus(paths4, force_restart=False)
                    self.assertTrue(ok3)
                finally:
                    srv.close()
                    await srv.wait_closed()
                    paths4.ibus_socket_file.unlink(missing_ok=True)

                # =====================================================================
                # 5) [H04] Uninstalling previously-enabled addon while librime runtime is
                #    absent invalidates stale build/ and prevents addon resurrection!
                # =====================================================================
                d5 = Path(tmp) / "kb-h04"
                p5 = Plugin(plugin_dir=REPO_ROOT, data_dir=d5)
                paths5 = p5._host.paths()
                paths5.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths5.librime_so.write_bytes(b"\x7fELFmock")
                (paths5.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths5.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                    "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                    encoding="utf-8",
                )
                (paths5.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                    '---\nname: rime_ice\nversion: "1.0"\n...\n词\tci\t10\n',
                    encoding="utf-8",
                )
                (paths5.repos_dir / "mw2fcitx-moegirl").mkdir(parents=True, exist_ok=True)
                (paths5.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").write_text(
                    '---\nname: moegirl\nversion: "1.0"\n...\n萌娘\tmeng niang\t99\n',
                    encoding="utf-8",
                )
                paths5.repos_state_file.write_text(
                    '{"rime-ice":{"installedAt":1,"kind":"schema-pack"},"mw2fcitx-moegirl":{"installedAt":2,"kind":"dict-addon"}}',
                    encoding="utf-8",
                )
                save_state(paths5, {"enabled": True, "activeRepoId": "rime-ice", "enabledAddons": ["mw2fcitx-moegirl"]})
                assemble_rime_workspace(REPO_ROOT, paths5)
                (paths5.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths5.rime_user_dir / "build" / "default.yaml").write_text("schema_list: [rime_ice]\n", encoding="utf-8")
                (paths5.rime_user_dir / "build" / "stale_moegirl.table.bin").write_bytes(b"STALE_MOEGIRL")

                # Step 5a: Remove runtime ONLY (keeps repos & build/)
                await p5.remove_runtime_bundle()
                self.assertFalse(paths5.librime_so.exists())

                # Step 5b: While runtime is missing, uninstall mw2fcitx-moegirl -> stale build/ MUST be invalidated immediately!
                st_h04 = await p5.uninstall_repo("mw2fcitx-moegirl")
                self.assertFalse((paths5.rime_user_dir / "build").exists(), "Stale build/ must be purged when enabled addon is removed without runtime")
                self.assertFalse(st_h04["deployed"])
                self.assertTrue(load_state(paths5)["rimeNeedsRedeploy"])
                self.assertNotIn("moegirl", (paths5.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8"))

                # Step 5c: Reinstall runtime and call set_enabled(True) -> triggers automatic clean redeploy without resurrected addon!
                paths5.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths5.librime_so.write_bytes(b"\x7fELFmock")
                redeployed_clean = False

                async def verify_clean_redeploy_worker(fn, *w_args):
                    nonlocal redeployed_clean
                    if fn.__name__ == "run_rime_deploy_subprocess":
                        redeployed_clean = True
                        self.assertNotIn("moegirl", (paths5.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8"))
                        bdir = paths5.rime_user_dir / "build"
                        bdir.mkdir(parents=True, exist_ok=True)
                        (bdir / "default.yaml").write_text("schema_list: [rime_ice]\n", encoding="utf-8")
                        save_state(paths5, {"rimeNeedsRedeploy": False})
                        return None
                    return await orig_ephemeral(fn, *w_args)

                with patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=verify_clean_redeploy_worker):
                    st_reenabled = await p5.set_enabled(True)
                self.assertTrue(redeployed_clean, "set_enabled(True) must rebuild Rime workspace when rimeNeedsRedeploy is set")
                self.assertTrue(st_reenabled["enabled"])
                self.assertFalse(load_state(paths5).get("rimeNeedsRedeploy"))
                self.assertFalse((paths5.rime_user_dir / "build" / "stale_moegirl.table.bin").exists())

                # =====================================================================
                # 6) [S3] Orphaned `.bundle.stage-*`, `.runtime-stage-*`, and `.repo-<id>-*`
                #    staging residues are surfaced as hasResidue=True and cleaned cleanly!
                # =====================================================================
                d6 = Path(tmp) / "kb-s3"
                p6 = Plugin(plugin_dir=REPO_ROOT, data_dir=d6)
                paths6 = p6._host.paths()
                (paths6.bundles_dir / ".swipe-en-lexicon.stage-999").mkdir(parents=True, exist_ok=True)
                (paths6.bundles_dir / ".swipe-en-lexicon.stage-999" / "part.tmp").write_bytes(b"1234")
                (paths6.data_dir / ".runtime-stage-888").mkdir(parents=True, exist_ok=True)
                (paths6.data_dir / ".runtime-stage-888" / "rt.tmp").write_bytes(b"5678")
                (paths6.repos_dir / ".repo-zhwiktionary-abc").mkdir(parents=True, exist_ok=True)
                (paths6.repos_dir / ".repo-zhwiktionary-abc" / "dl.tmp").write_bytes(b"90")

                st6 = await p6.get_state()
                en_b6 = next(b for b in st6["bundles"] if b["id"] == "swipe-en-lexicon")
                self.assertTrue(en_b6["hasResidue"])
                self.assertEqual(en_b6["diskBytes"], 4)
                self.assertTrue(st6["runtime"]["hasResidue"])
                self.assertEqual(st6["runtime"]["diskBytes"], 4)
                zhw_r6 = next(r for r in st6["repositories"] if r["id"] == "zhwiktionary")
                self.assertTrue(zhw_r6["hasResidue"])
                self.assertEqual(zhw_r6["diskBytes"], 2)

                await p6.remove_bundle("swipe-en-lexicon")
                await p6.remove_runtime_bundle()
                await p6.uninstall_repo("zhwiktionary")
                st6_clean = await p6.get_state()
                self.assertFalse(next(b for b in st6_clean["bundles"] if b["id"] == "swipe-en-lexicon")["hasResidue"])
                self.assertFalse(st6_clean["runtime"]["hasResidue"])
                self.assertFalse(next(r for r in st6_clean["repositories"] if r["id"] == "zhwiktionary")["hasResidue"])

                # =====================================================================
                # 7) Legacy voice state without explicit `voice.mode`:
                #    - When online API key is configured and NO offline bundle is ready (only partial residue),
                #      inferred mode is "online" -> cleaning residue keeps voice.enabled=True & skips restart!
                #    - When offline bundle WAS ready (default local mode), removing it sets mode="local", enabled=False & restarts!
                # =====================================================================
                d7 = Path(tmp) / "kb-voice-legacy"
                p7 = Plugin(plugin_dir=REPO_ROOT, data_dir=d7)
                paths7 = p7._host.paths()
                paths7.voice_secret_file.parent.mkdir(parents=True, exist_ok=True)
                paths7.voice_secret_file.write_text('{"apiKey":"sk-legacy-online-9999"}', encoding="utf-8")
                (paths7.bundles_dir / "voice-zh-offline").mkdir(parents=True, exist_ok=True)
                (paths7.bundles_dir / "voice-zh-offline" / "partial.tmp").write_bytes(b"incomplete")
                save_state(paths7, {"voice": {"enabled": True, "provider": "openai_compat"}})

                with patch.object(p7._host, "reconcile_ibus", new=AsyncMock(return_value=True)) as mock_v7_rec:
                    st7 = await p7.remove_bundle("voice-zh-offline")
                    mock_v7_rec.assert_awaited_once_with(paths7, force_restart=False)
                self.assertTrue(st7["voice"]["enabled"], "Legacy online-configured voice without explicit mode must stay enabled")
                self.assertEqual(st7["voice"]["mode"], "online")

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main()
