from __future__ import annotations

import asyncio
import json
from pathlib import Path
import tempfile
import unittest
import urllib.request

REPO_ROOT = Path(__file__).resolve().parents[1]
import sys

if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.feature_gates import (  # noqa: E402
    can_configure_swipe_ctc,
    can_enable_swipe_input,
    is_core_assets_configurable,
    is_core_engine_ready,
    is_core_lexicon_active,
    is_en_swipe_lexicon_active,
    is_swipe_effectively_active,
    is_voice_engine_ready,
)
from keyboard_buddy.paths import KBPaths, load_state, save_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402


class FeatureGateStateMachineTests(unittest.TestCase):
    def test_backend_rpc_enforces_preinit_locks_and_preserves_postinit_offline_schema_switch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb-data"
            paths = KBPaths.resolve(data_dir)
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            try:
                # 1. Fresh uninitialized state: addon install/activate, custom phrase, CTC encoder, and voice enable must reject
                self.assertFalse(is_core_assets_configurable(paths, load_state(paths)))
                with self.assertRaisesRegex(ValueError, "初始化核心词库"):
                    asyncio.run(plugin.install_and_activate_repo("mw2fcitx-moegirl"))
                with self.assertRaisesRegex(ValueError, "初始化核心词库"):
                    asyncio.run(plugin.activate_repo("mw2fcitx-moegirl", True))
                with self.assertRaisesRegex(ValueError, "初始化核心词库"):
                    asyncio.run(plugin.save_custom_phrase("测试词", "csc", 100000))
                with self.assertRaisesRegex(ValueError, "词库与滑动输入"):
                    asyncio.run(plugin.install_bundle("swipe-ctc-encoder"))
                with self.assertRaisesRegex(ValueError, "词库与滑动输入"):
                    asyncio.run(plugin.set_bundle_enabled("swipe-ctc-encoder", True))
                with self.assertRaisesRegex(ValueError, "离线语音包或配置在线识别"):
                    asyncio.run(plugin.set_voice_config({"enabled": True}))

                # 2. Simulate initialized core engine, then user turns master Lexicon switch OFF (enabled=False)
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELF\x02mock")
                (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list:\n  - schema: rime_ice\n", encoding="utf-8")
                save_state(paths, {"activeRepoId": "rime-ice", "activeSchema": "rime_ice", "enabled": False})

                st_paused = load_state(paths)
                self.assertTrue(is_core_engine_ready(paths, st_paused))
                self.assertTrue(is_core_assets_configurable(paths, st_paused))
                self.assertFalse(is_core_lexicon_active(paths, st_paused))

                # Custom phrase editing MUST remain allowed while paused (enabled=False)!
                phrases = asyncio.run(plugin.save_custom_phrase("离线预配短语", "lxypsy", 200000))
                self.assertEqual(len(phrases), 1)
                self.assertEqual(phrases[0]["word"], "离线预配短语")
                self.assertFalse(load_state(paths)["enabled"])

                # CTC encoder still requires BOTH Chinese Lexicon ON and Swipe ON
                self.assertFalse(can_configure_swipe_ctc(paths, load_state(paths)))
                with self.assertRaisesRegex(ValueError, "词库与滑动输入"):
                    asyncio.run(plugin.set_bundle_enabled("swipe-ctc-encoder", True))

                # Turn both Chinese Lexicon and Swipe ON -> CTC gate unlocks!
                save_state(paths, {"enabled": True, "swipeEnabled": True})
                st_active = load_state(paths)
                self.assertTrue(is_core_lexicon_active(paths, st_active))
                self.assertTrue(can_enable_swipe_input(paths, st_active))
                self.assertTrue(is_swipe_effectively_active(paths, st_active))
                self.assertTrue(can_configure_swipe_ctc(paths, st_active))
                asyncio.run(plugin.set_bundle_enabled("swipe-ctc-encoder", True))
                self.assertIn("swipe-ctc-encoder", load_state(paths)["enabledBundles"])

                # English lexicon alone unlocks Swipe, but NOT Chinese-only CTC
                save_state(paths, {"enabled": False, "swipeEnabled": True, "enabledBundles": ["swipe-en-lexicon"]})
                en_dir = paths.bundles_dir / "swipe-en-lexicon"
                en_dir.mkdir(parents=True, exist_ok=True)
                (en_dir / "en.json").write_text("{\"version\":\"v1\",\"entries\":[[\"deck\",10]]}", encoding="utf-8")
                st_en = load_state(paths)
                self.assertTrue(is_en_swipe_lexicon_active(paths, st_en))
                self.assertTrue(can_enable_swipe_input(paths, st_en))
                self.assertFalse(can_configure_swipe_ctc(paths, st_en))

                # Voice readiness matrix
                self.assertFalse(is_voice_engine_ready("local", False, False, "https://api.openai.com/v1"))
                self.assertTrue(is_voice_engine_ready("local", True, False, "https://api.openai.com/v1"))
                self.assertFalse(is_voice_engine_ready("online", False, False, "https://api.openai.com/v1"))
                self.assertFalse(is_voice_engine_ready("online", False, False, "https://api.elevenlabs.io/v1"))
                self.assertTrue(is_voice_engine_ready("online", False, True, "https://api.openai.com/v1"))
                self.assertTrue(is_voice_engine_ready("online", False, False, "http://192.168.1.50:8000/v1"))
            finally:
                asyncio.run(plugin._unload())

    def test_remote_tuner_http_enforces_swipe_and_voice_can_enable_gates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb-lan"
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            try:
                sess = asyncio.run(plugin.lan_input_start(120, "zh-cn", True))
                self.assertTrue(sess["ok"], sess)
                url = sess["url"]

                cfg0 = json.loads(urllib.request.urlopen(url + "/config", timeout=3).read().decode("utf-8"))
                self.assertTrue(cfg0["ok"])
                p0 = cfg0["config"]["pillars"]
                self.assertFalse(p0["swipeCanEnable"])
                self.assertFalse(p0["swipeEnabled"])
                self.assertFalse(p0["voiceCanEnable"])
                self.assertFalse(p0["voiceEnabled"])

                # Attempt to force swipeEnabled=True and voiceEnabled=True via POST /config while unready
                req = urllib.request.Request(
                    url + "/config",
                    data=json.dumps({"pillars": {"swipeEnabled": True, "voiceEnabled": True, "spaceCursorEnabled": False}}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                cfg1 = json.loads(urllib.request.urlopen(req, timeout=3).read().decode("utf-8"))
                p1 = cfg1["config"]["pillars"]
                self.assertFalse(p1["swipeEnabled"], "Remote Tuner must block swipeEnabled=True when swipeCanEnable is False")
                self.assertFalse(p1["voiceEnabled"], "Remote Tuner must block voiceEnabled=True when voiceCanEnable is False")
                self.assertFalse(p1["spaceCursorEnabled"], "Space cursor remains independently toggleable")
            finally:
                asyncio.run(plugin._unload())


    def test_update_repo_preserves_active_selection_and_redeploys_only_active(self) -> None:
        import asyncio
        from unittest.mock import patch
        from keyboard_buddy import rpc_lexicon
        from keyboard_buddy.paths import KBPaths, save_state
        import tempfile

        with tempfile.TemporaryDirectory() as td:
            root_d = Path(td)
            paths = KBPaths.resolve(root_d / "data")
            paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
            paths.librime_so.write_bytes(b"ELF")
            (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
            (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
            (paths.repos_dir / "rime-frost").mkdir(parents=True, exist_ok=True)
            save_state(paths, {"enabled": True, "activeRepoId": "rime-ice", "activeSchema": "rime_ice", "enabledAddons": []})

            calls: list[str] = []

            class DummyLock:
                async def __aenter__(self): return None
                async def __aexit__(self, *a): return False

            class DummyHost:
                plugin_dir = Path(__file__).resolve().parents[1]
                def lock(self): return DummyLock()
                def paths(self): return paths
                def set_task(self, *a): pass
                async def pause_core_before_rime_deploy(self, p): calls.append("pause")
                async def reconcile_ibus(self, p, force_restart=False): calls.append("reconcile")

            async def fake_worker(fn, *args):
                calls.append(fn.__name__)
                if fn.__name__ == "download_repo":
                    self.assertTrue(args[-1], "update_repo must pass prefer_upstream=True")
                return {}

            with patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=fake_worker):
                # 1. Updating inactive schema does NOT hijack activeRepoId and skips unnecessary redeploy
                asyncio.run(rpc_lexicon.update_repo(DummyHost(), "rime-frost"))
                self.assertEqual(calls, ["download_repo"])
                # 2. Updating active schema triggers full redeploy & reconcile while preserving activeRepoId
                calls.clear()
                asyncio.run(rpc_lexicon.update_repo(DummyHost(), "rime-ice"))
                self.assertEqual(calls, ["download_repo", "pause", "assemble_rime_workspace", "run_rime_deploy_subprocess", "reconcile"])


    def test_shuangpin_gate_schema_switch_and_phrase_projection(self) -> None:
        import asyncio
        from unittest.mock import patch
        from keyboard_buddy import rpc_lexicon
        from keyboard_buddy.custom_phrase import upsert_phrase
        from keyboard_buddy.feature_gates import can_configure_shuangpin, is_shuangpin_effectively_active
        from keyboard_buddy.paths import KBPaths, load_state, save_state
        from keyboard_buddy.shuangpin import sync_custom_phrase_double
        import tempfile

        with tempfile.TemporaryDirectory() as td:
            root_d = Path(td)
            paths = KBPaths.resolve(root_d / "data")
            st0 = {"enabled": False, "activeRepoId": None, "shuangpin": {"enabled": True, "scheme": "flypy"}}
            self.assertFalse(can_configure_shuangpin(paths, st0))
            self.assertFalse(is_shuangpin_effectively_active(paths, st0))

            paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
            paths.librime_so.write_bytes(b"ELF")
            (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
            (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
            save_state(paths, {"enabled": True, "activeRepoId": "rime-ice", "activeSchema": "rime_ice", "enabledAddons": []})

            self.assertTrue(can_configure_shuangpin(paths, load_state(paths)))
            self.assertFalse(is_shuangpin_effectively_active(paths, load_state(paths)))

            upsert_phrase(paths, "双拼", "shuangpin", 120000)
            upsert_phrase(paths, "北京", "beijing", 110000)
            upsert_phrase(paths, "SteamDeck", "steam", 100000)
            # Simulate upstream rime-ice full-pinyin demo shortcuts mixed into custom_phrase.txt
            upsert_phrase(paths, "又有", "uu", 100000)
            upsert_phrase(paths, "有个", "ug", 100000)
            upsert_phrase(paths, "code", "code", 100000)
            sync_custom_phrase_double(paths, "flypy")
            cp_fly = (paths.rime_user_dir / "custom_phrase_double.txt").read_text(encoding="utf-8")
            self.assertIn("双拼\tulpb\t120000", cp_fly)
            self.assertNotIn("双拼\tshuangpin", cp_fly)
            self.assertIn("SteamDeck\tsteam\t100000", cp_fly)
            self.assertNotIn("又有\tuu", cp_fly)
            self.assertNotIn("有个\tug", cp_fly)
            self.assertNotIn("code\tcode", cp_fly)

            sync_custom_phrase_double(paths, "ms")
            cp_ms = (paths.rime_user_dir / "custom_phrase_double.txt").read_text(encoding="utf-8")
            self.assertIn("北京\tbzj;\t110000", cp_ms)
            self.assertNotIn("北京\tbzjy", cp_ms)

            calls: list[str] = []

            class DummyLock:
                async def __aenter__(self): return None
                async def __aexit__(self, *a): return False

            class DummyHost:
                plugin_dir = Path(__file__).resolve().parents[1]
                def lock(self): return DummyLock()
                def paths(self): return paths
                def set_task(self, *a): pass
                async def pause_core_before_rime_deploy(self, p): calls.append("pause")
                async def reconcile_ibus(self, p, force_restart=False): calls.append("reconcile")
                async def notify_core_reload(self, p): calls.append("reload_only")

            async def fake_worker(fn, *args):
                calls.append(fn.__name__)
                return {}

            from keyboard_buddy.shuangpin import all_workspace_schema_ids, are_all_shuangpin_schemas_prebuilt

            async def fake_worker_with_prebuild(fn, *args):
                calls.append(fn.__name__)
                if fn.__name__ == "run_rime_deploy_subprocess":
                    # Simulate librime writing all 5 .prism.bin & .schema.yaml artifacts into rime-user/build/
                    bdir = paths.rime_user_dir / "build"
                    bdir.mkdir(parents=True, exist_ok=True)
                    sids = all_workspace_schema_ids("rime_ice")
                    (bdir / "default.yaml").write_text(
                        "schema_list:\n" + "\n".join(f"- schema: {s}" for s in sids) + "\n",
                        encoding="utf-8",
                    )
                    for s in sids:
                        (bdir / f"{s}.prism.bin").write_bytes(b"PRISM")
                        (bdir / f"{s}.schema.yaml").write_text(f"schema:\n  schema_id: {s}\n", encoding="utf-8")
                return {}

            with patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=fake_worker_with_prebuild):
                # 1. First switch on un-prebuilt workspace performs ONE-TIME 5-schema prebuild
                self.assertFalse(are_all_shuangpin_schemas_prebuilt(paths, "rime_ice"))
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"enabled": True, "scheme": "flypy"}))
                st1 = load_state(paths)
                self.assertEqual(st1["activeSchema"], "double_pinyin_flypy")
                self.assertTrue(is_shuangpin_effectively_active(paths, st1))
                self.assertEqual(calls, ["pause", "assemble_rime_workspace", "run_rime_deploy_subprocess", "reconcile"])
                self.assertTrue(are_all_shuangpin_schemas_prebuilt(paths, "rime_ice"))
                epoch_after_prebuild = int(st1.get("reloadEpoch") or 0)

                # 2. Switching scheme (flypy -> ms) now takes the ZERO-REDEPLOY in-memory select_schema fast path!
                calls.clear()
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"scheme": "ms"}))
                st_ms = load_state(paths)
                self.assertEqual(st_ms["activeSchema"], "double_pinyin_mspy")
                self.assertEqual(int(st_ms.get("reloadEpoch") or 0), epoch_after_prebuild)
                self.assertEqual(calls, ["reload_only"])

                # 3. Legacy swipeFollow keys are stripped, swipe stays unified on Full-Pinyin, and keycapHints toggles without Rime reload
                self.assertNotIn("swipeFollow", st_ms["shuangpin"])
                self.assertTrue(st_ms["shuangpin"]["keycapHints"])
                calls.clear()
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"keycapHints": False}))
                st_no_hints = load_state(paths)
                self.assertFalse(st_no_hints["shuangpin"]["keycapHints"])
                self.assertEqual(calls, [], "Toggling keycapHints alone must skip core reload & Rime deploy")
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"keycapHints": True}))
                self.assertTrue(load_state(paths)["shuangpin"]["keycapHints"])

                # 4. Turning OFF Shuangpin -> closes keycapHints together with Shuangpin & restores Full Pinyin instantly!
                calls.clear()
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"enabled": False}))
                st3 = load_state(paths)
                self.assertEqual(st3["activeSchema"], "rime_ice")
                self.assertFalse(st3["shuangpin"]["enabled"])
                self.assertFalse(st3["shuangpin"]["keycapHints"], "keycapHints must turn off when Shuangpin is turned off")
                self.assertFalse(is_shuangpin_effectively_active(paths, st3))
                self.assertEqual(int(st3.get("reloadEpoch") or 0), epoch_after_prebuild)
                self.assertEqual(calls, ["reload_only"])

                # While Shuangpin is OFF, keycapHints cannot be forced ON
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"keycapHints": True}))
                self.assertFalse(load_state(paths)["shuangpin"]["keycapHints"])

                # 5. Turning ON Shuangpin again -> instant reload_only (< 20 ms), and explicit keycapHints=False is respected across cycles
                calls.clear()
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"enabled": True}))
                st4 = load_state(paths)
                self.assertEqual(st4["activeSchema"], "double_pinyin_mspy")
                self.assertTrue(st4["shuangpin"]["keycapHints"])
                self.assertEqual(calls, ["reload_only"])

                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"keycapHints": False}))
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"enabled": False}))
                self.assertFalse(load_state(paths)["shuangpin"]["keycapHints"])
                asyncio.run(rpc_lexicon.set_shuangpin_config(DummyHost(), {"enabled": True}))
                self.assertFalse(load_state(paths)["shuangpin"]["keycapHints"])


if __name__ == "__main__":
    unittest.main()
