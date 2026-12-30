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


    def test_download_repo_sha256_shortcircuit_and_atomic_update(self) -> None:
        import os
        from keyboard_buddy import repos
        from keyboard_buddy.paths import KBPaths

        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "data")

            # 1. Built-in addon (`deck-tech-gaming`): initial install -> unchanged=False, installSeq=1
            r_builtin_1 = repos.download_repo(REPO_ROOT, paths, "deck-tech-gaming")
            self.assertFalse(r_builtin_1["unchanged"])
            self.assertEqual(r_builtin_1["installSeq"], 1)
            self.assertTrue(bool(r_builtin_1["contentSha256"]))
            builtin_yaml = paths.repos_dir / "deck-tech-gaming" / "deck_tech_gaming.dict.yaml"
            ino_before = os.lstat(builtin_yaml).st_ino
            state_mtime_before = os.lstat(paths.repos_state_file).st_mtime_ns

            # Re-downloading identical built-in addon -> unchanged=True, installSeq unchanged, target_dir untouched
            r_builtin_2 = repos.download_repo(REPO_ROOT, paths, "deck-tech-gaming")
            self.assertTrue(r_builtin_2["unchanged"])
            self.assertEqual(r_builtin_2["installSeq"], 1)
            self.assertEqual(r_builtin_2["installedAtNs"], r_builtin_1["installedAtNs"])
            self.assertEqual(r_builtin_2["contentSha256"], r_builtin_1["contentSha256"])
            self.assertEqual(os.lstat(builtin_yaml).st_ino, ino_before, "target_dir must not be rewritten when unchanged")
            self.assertEqual(os.lstat(paths.repos_state_file).st_mtime_ns, state_mtime_before)

            # 2. Local archive addon (`zhwiki-web-slang`): same content vs legacy backfill vs updated content
            src_v1 = Path(td) / "slang_v1.dict.yaml"
            src_v1.write_text(
                "---\nname: slang\nversion: 1.0\n...\n掌机玩家\tzhang ji wan jia\t180\n",
                encoding="utf-8",
            )
            r_v1 = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang", local_archive=src_v1)
            self.assertFalse(r_v1["unchanged"])
            self.assertEqual(r_v1["installSeq"], 1)

            r_v1_repeat = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang", local_archive=src_v1)
            self.assertTrue(r_v1_repeat["unchanged"])
            self.assertEqual(r_v1_repeat["installSeq"], 1)

            # Legacy record missing contentSha256 -> backfills contentSha256 without bumping installSeq
            inst_map = repos.load_installed_repos(paths)
            inst_map["zhwiki-web-slang"] = {
                "installedAt": 1700000123,
                "installedAtNs": 1700000123000000000,
                "installSeq": 5,
                "versionRef": "local",
                "kind": "dict-addon",
            }
            repos.save_installed_repos(paths, inst_map)
            r_backfill = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang", local_archive=src_v1)
            self.assertTrue(r_backfill["unchanged"])
            self.assertEqual(r_backfill["installSeq"], 5)
            self.assertEqual(r_backfill["installedAt"], 1700000123)
            self.assertEqual(r_backfill["contentSha256"], r_v1["contentSha256"])

            # Content changed -> atomic swap via .old-* backup, unchanged=False, installSeq + 1
            src_v2 = Path(td) / "slang_v2.dict.yaml"
            src_v2.write_text(
                "---\nname: slang\nversion: 1.1\n...\n掌机玩家\tzhang ji wan jia\t180\n帧率拉满\tzhen lv la man\t220\n",
                encoding="utf-8",
            )
            r_v2 = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang", local_archive=src_v2)
            self.assertFalse(r_v2["unchanged"])
            self.assertEqual(r_v2["installSeq"], 6)
            self.assertNotEqual(r_v2["contentSha256"], r_v1["contentSha256"])
            leftover = [p.name for p in paths.repos_dir.iterdir() if p.name.startswith(".")]
            self.assertEqual(leftover, [], "No .repo-* or .old-* temporary directories may remain")

    def test_update_repo_sha256_shortcircuit_and_workspace_repair(self) -> None:
        import shutil
        from unittest.mock import patch
        from keyboard_buddy import repos, rpc_lexicon
        from keyboard_buddy.paths import KBPaths, load_state, save_state

        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "data")
            paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
            paths.librime_so.write_bytes(b"ELF")
            (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
            (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)

            # Stage real deck-tech-gaming addon in repos/deck-tech-gaming
            dl_initial = repos.download_repo(REPO_ROOT, paths, "deck-tech-gaming")
            self.assertFalse(dl_initial["unchanged"])
            addon_src_yaml = paths.repos_dir / "deck-tech-gaming" / "deck_tech_gaming.dict.yaml"
            addon_ws_yaml = paths.rime_user_dir / "deck_tech_gaming.dict.yaml"
            shutil.copy2(addon_src_yaml, addon_ws_yaml)

            save_state(
                paths,
                {
                    "enabled": True,
                    "activeRepoId": "rime-ice",
                    "activeSchema": "rime_ice",
                    "enabledAddons": ["deck-tech-gaming"],
                    "rimeNeedsRedeploy": False,
                },
            )

            calls: list[str] = []

            class DummyLock:
                async def __aenter__(self):
                    return None

                async def __aexit__(self, *a):
                    return False

            class DummyHost:
                plugin_dir = REPO_ROOT

                def __init__(self) -> None:
                    self.task: dict[str, object] = {}

                def lock(self):
                    return DummyLock()

                def paths(self):
                    return paths

                def set_task(self, status: str, phase: str, message: str, progress: int) -> None:
                    self.task = {"status": status, "phase": phase, "message": message, "progress": progress}

                async def pause_core_before_rime_deploy(self, p):
                    calls.append("pause")

                async def reconcile_ibus(self, p, force_restart=False):
                    calls.append("reconcile")

            next_dl_result: dict[str, object] = {"unchanged": True, "contentSha256": dl_initial["contentSha256"]}
            fail_deploy = False

            async def fake_worker(fn, *args):
                calls.append(fn.__name__)
                if fn.__name__ == "download_repo":
                    return dict(next_dl_result)
                if fn.__name__ == "run_rime_deploy_subprocess" and fail_deploy:
                    raise RuntimeError("mock deploy failure")
                return {}

            host = DummyHost()
            with patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=fake_worker):
                # 1. Enabled addon synced in rime-user + build/default.yaml + unchanged=True -> 0 deploy/reconcile calls & phase="up_to_date"
                asyncio.run(rpc_lexicon.update_repo(host, "deck-tech-gaming"))
                self.assertEqual(calls, ["download_repo"])
                self.assertEqual(host.task.get("phase"), "up_to_date")
                self.assertEqual(host.task.get("status"), "idle")

                # 2. Missing .dict.yaml in rime-user -> repairs workspace via full redeploy even when unchanged=True
                calls.clear()
                addon_ws_yaml.unlink()
                asyncio.run(rpc_lexicon.update_repo(host, "deck-tech-gaming"))
                self.assertEqual(
                    calls,
                    ["download_repo", "pause", "assemble_rime_workspace", "run_rime_deploy_subprocess", "reconcile"],
                )
                self.assertEqual(host.task.get("phase"), "done")

                # 3. rimeNeedsRedeploy == True -> triggers full redeploy and clears rimeNeedsRedeploy even when unchanged=True
                shutil.copy2(addon_src_yaml, addon_ws_yaml)
                save_state(paths, {"rimeNeedsRedeploy": True})
                calls.clear()
                asyncio.run(rpc_lexicon.update_repo(host, "deck-tech-gaming"))
                self.assertEqual(
                    calls,
                    ["download_repo", "pause", "assemble_rime_workspace", "run_rime_deploy_subprocess", "reconcile"],
                )
                self.assertFalse(bool(load_state(paths).get("rimeNeedsRedeploy")))
                self.assertEqual(host.task.get("phase"), "done")

                # 4. Content updated (unchanged=False) -> full redeploy & phase="done"
                next_dl_result = {"unchanged": False, "contentSha256": "f" * 64}
                calls.clear()
                asyncio.run(rpc_lexicon.update_repo(host, "deck-tech-gaming"))
                self.assertEqual(
                    calls,
                    ["download_repo", "pause", "assemble_rime_workspace", "run_rime_deploy_subprocess", "reconcile"],
                )
                self.assertEqual(host.task.get("phase"), "done")

                # 5. Deploy failure after pause -> safely recovers IBus/daemon so service does not stay paused
                fail_deploy = True
                calls.clear()
                with self.assertRaisesRegex(RuntimeError, "mock deploy failure"):
                    asyncio.run(rpc_lexicon.update_repo(host, "deck-tech-gaming"))
                self.assertEqual(
                    calls,
                    ["download_repo", "pause", "assemble_rime_workspace", "run_rime_deploy_subprocess", "reconcile"],
                )
                self.assertEqual(host.task.get("status"), "error")


    def test_schema_pack_upstream_routing_rime_ice_update_trap_wanxiang_cnb_and_frost_master(self) -> None:
        import os
        import stat
        import tarfile
        import zipfile
        from unittest.mock import patch
        from keyboard_buddy import cdn_fetch, repos

        catalog = {r["id"]: r for r in repos.load_recommended_repos(REPO_ROOT)}
        for rid in ("rime-ice", "rime-wanxiang", "rime-frost"):
            self.assertIsNone(catalog[rid].get("cdnArchive"), f"{rid} must not have cdnArchive self-hosted snapshot")
        for rid, rmeta in catalog.items():
            self.assertIsNone(rmeta.get("cdnArchive"), f"{rid} must not declare cdnArchive")

        self.assertEqual(catalog["rime-ice"].get("defaultBranch"), "main")
        self.assertEqual(
            catalog["rime-ice"].get("cnUpstreamArchiveUrl"),
            "https://mirror.nju.edu.cn/github-release/iDvel/rime-ice/LatestRelease/full.zip",
        )
        self.assertIs(catalog["rime-ice"].get("cnUpstreamIsRelease"), True)
        self.assertEqual(
            catalog["rime-ice"].get("upstreamReleaseArchiveUrl"),
            "https://github.com/iDvel/rime-ice/releases/latest/download/full.zip",
        )
        self.assertEqual(catalog["rime-wanxiang"].get("defaultBranch"), "wanxiang")
        self.assertEqual(
            catalog["rime-wanxiang"].get("cnUpstreamArchiveUrl"),
            "https://cnb.cool/amzxyz/rime-wanxiang/-/git/archive/wanxiang.tar.gz",
        )
        self.assertEqual(catalog["rime-frost"].get("defaultBranch"), "master")

        def _build_schema_tar_gz(
            tmp_root: Path,
            name: str,
            schema_id: str,
            *,
            include_cnb_meta: bool = False,
            marker: str = "1.0",
        ) -> bytes:
            tree = tmp_root / f"src-{name}-{marker}"
            tree.mkdir(parents=True, exist_ok=True)
            (tree / f"{schema_id}.schema.yaml").write_text(
                f"schema:\n  schema_id: {schema_id} # {marker}\n",
                encoding="utf-8",
            )
            (tree / f"{schema_id}.dict.yaml").write_text(
                f'---\nname: {schema_id}\nversion: "{marker}"\n...\n# '
                + os.urandom(2048).hex()
                + "\n测试词条\tce shi ci tiao\t100\n",
                encoding="utf-8",
            )
            if include_cnb_meta:
                (tree / ".cnb.yml").write_text("main:\n  push: []\n", encoding="utf-8")
                (tree / ".cnb").mkdir(exist_ok=True)
                (tree / ".cnb" / "settings.yml").write_text("ci: true\n", encoding="utf-8")
                (tree / ".github").mkdir(exist_ok=True)
                (tree / ".github" / "ci.yml").write_text("name: ci\n", encoding="utf-8")
            out_tar = tmp_root / f"{name}-{marker}.tar.gz"
            with tarfile.open(out_tar, "w:gz") as tf:
                tf.add(tree, arcname=f"{name}-branch")
            data = out_tar.read_bytes()
            self.assertGreater(len(data), 1024)
            return data

        def _build_rime_ice_zip(tmp_root: Path, marker: str = "nju-release") -> bytes:
            out_zip = tmp_root / f"rime-ice-{marker}.zip"
            schema_body = f"schema:\n  schema_id: rime_ice # {marker}\n"
            dict_body = (
                f'---\nname: rime_ice\nversion: "{marker}"\n...\n# '
                + os.urandom(2048).hex()
                + "\n雾凇拼音\twu song pin yin\t200\n"
            )
            with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_STORED) as zf:
                zf.writestr("cn_dicts/", b"")
                zf.writestr("rime_ice.schema.yaml", schema_body.encode("utf-8"))
                zf.writestr("rime_ice.dict.yaml", dict_body.encode("utf-8"))
                zf.writestr("cn_dicts/base.dict.yaml", b"---\nname: base\n...\n\xe6\x8d\x8c\xe6\x9c\xba\tzhang ji\t120\n")
            data = out_zip.read_bytes()
            self.assertGreater(len(data), 1024)
            return data

        nju_url = "https://mirror.nju.edu.cn/github-release/iDvel/rime-ice/LatestRelease/full.zip"
        gh_rel_url = "https://github.com/iDvel/rime-ice/releases/latest/download/full.zip"
        codeload_main_url = "https://codeload.github.com/iDvel/rime-ice/tar.gz/refs/heads/main"
        codeload_master_url = "https://codeload.github.com/iDvel/rime-ice/tar.gz/refs/heads/master"

        with tempfile.TemporaryDirectory() as td:
            troot = Path(td)
            ice_zip_bytes = _build_rime_ice_zip(troot, marker="nju-v1")
            ice_zip_v2_bytes = _build_rime_ice_zip(troot, marker="nju-v2")
            ice_codeload_bytes = _build_schema_tar_gz(troot, "rime-ice", "rime_ice", marker="codeload-main")
            wx_bytes = _build_schema_tar_gz(troot, "rime-wanxiang", "wanxiang", include_cnb_meta=True)
            frost_bytes = _build_schema_tar_gz(troot, "rime-frost", "rime_frost")

            # 0) Safe .zip inspection & extraction security gates (reject path traversal, symlinks, special files, forbidden roots)
            for bad_name in ("../evil.yaml", "/etc/evil.yaml", "sub/../../evil.yaml", "..\\evil.yaml"):
                bad_zip = troot / f"bad-path-{abs(hash(bad_name))}.zip"
                with zipfile.ZipFile(bad_zip, "w") as zf:
                    zf.writestr("rime_ice.schema.yaml", b"schema:\n  schema_id: rime_ice\n")
                    zf.writestr(bad_name, b"pwned\n")
                with self.assertRaisesRegex(ValueError, "Unsafe zip path traversal"):
                    cdn_fetch.inspect_tar_archive_summary(bad_zip)
                with self.assertRaisesRegex(ValueError, "Unsafe zip path traversal"):
                    cdn_fetch.extract_tar_any(bad_zip, troot / f"ext-bad-{abs(hash(bad_name))}")

            for bad_mode, label in ((stat.S_IFLNK | 0o777, "symlink"), (stat.S_IFIFO | 0o644, "fifo")):
                special_zip = troot / f"bad-{label}.zip"
                with zipfile.ZipFile(special_zip, "w") as zf:
                    zf.writestr("rime_ice.schema.yaml", b"schema:\n  schema_id: rime_ice\n")
                    zi = zipfile.ZipInfo("evil_special")
                    zi.external_attr = bad_mode << 16
                    zf.writestr(zi, b"/etc/passwd")
                with self.assertRaisesRegex(ValueError, "Unsupported special or symlink zip entry"):
                    cdn_fetch.inspect_tar_archive_summary(special_zip)
                with self.assertRaisesRegex(ValueError, "Unsupported special or symlink zip entry"):
                    cdn_fetch.extract_tar_any(special_zip, troot / f"ext-{label}")

            forbidden_zip = troot / "forbidden-root.zip"
            with zipfile.ZipFile(forbidden_zip, "w") as zf:
                zf.writestr(".bundle.json", b"{}")
                zf.writestr("rime_ice.schema.yaml", b"schema:\n  schema_id: rime_ice\n")
            with self.assertRaisesRegex(ValueError, "reserved installer metadata entry"):
                cdn_fetch.inspect_tar_archive_summary(
                    forbidden_zip,
                    forbidden_root_entries=frozenset({".bundle.json"}),
                )

            import gc
            import shutil as _shutil
            import subprocess as _subp
            import warnings

            zstd_cli = _shutil.which("zstd")
            if zstd_cli:
                zst_plain_tar = troot / "pipe-check.tar"
                with tarfile.open(zst_plain_tar, "w") as tf:
                    src_f = troot / "pipe-member.yaml"
                    src_f.write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
                    tf.add(src_f, arcname="rime_ice.schema.yaml")
                zst_arc = troot / "pipe-check.tar.zst"
                _subp.run([zstd_cli, "-f", "-q", "-1", str(zst_plain_tar), "-o", str(zst_arc)], check=True)
                with (
                    warnings.catch_warnings(),
                    patch.dict(sys.modules, {"compression": None, "compression.zstd": None}),
                ):
                    warnings.simplefilter("error", ResourceWarning)
                    sz = cdn_fetch.inspect_tar_archive_summary(
                        zst_arc,
                        required_member_basenames=frozenset({"rime_ice.schema.yaml"}),
                    )
                    self.assertGreater(sz, 0)
                    zst_dest = troot / "pipe-extracted"
                    cdn_fetch.extract_tar_any(zst_arc, zst_dest)
                    self.assertTrue((zst_dest / "rime_ice.schema.yaml").is_file())
                    gc.collect()

            # 1a) rime-ice initial install (prefer_upstream=False) in CN tries NJU LatestRelease/full.zip FIRST and extracts real .zip
            paths_ice_cn = KBPaths.resolve(troot / "data-ice-cn")
            save_state(paths_ice_cn, {"downloadRegion": "cn"})
            cn_install_urls: list[str] = []

            def _dl_ice_cn_install(url: str, dest: Path, **_kw: object) -> None:
                cn_install_urls.append(url)
                dest.write_bytes(ice_zip_bytes)

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                patch("keyboard_buddy.repos._download_file", side_effect=_dl_ice_cn_install),
            ):
                res_cn_inst = repos.download_repo(REPO_ROOT, paths_ice_cn, "rime-ice", prefer_upstream=False)
            self.assertFalse(res_cn_inst["unchanged"])
            self.assertEqual(cn_install_urls, [nju_url])
            ice_cn_dir = paths_ice_cn.repos_dir / "rime-ice"
            self.assertTrue((ice_cn_dir / "rime_ice.schema.yaml").is_file())
            self.assertTrue((ice_cn_dir / "rime_ice.dict.yaml").is_file())
            self.assertTrue((ice_cn_dir / "cn_dicts" / "base.dict.yaml").is_file())
            self.assertEqual(stat.S_IMODE((ice_cn_dir / "rime_ice.schema.yaml").stat().st_mode), 0o644)

            # 1b) rime-ice initial install (prefer_upstream=False) in Global tries GitHub releases/latest/download/full.zip first
            paths_ice_gl = KBPaths.resolve(troot / "data-ice-gl")
            save_state(paths_ice_gl, {"downloadRegion": "global"})
            gl_install_urls: list[str] = []

            def _dl_ice_gl_install(url: str, dest: Path, **_kw: object) -> None:
                gl_install_urls.append(url)
                dest.write_bytes(ice_zip_bytes)

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                patch("keyboard_buddy.repos._download_file", side_effect=_dl_ice_gl_install),
            ):
                res_gl_inst = repos.download_repo(REPO_ROOT, paths_ice_gl, "rime-ice", prefer_upstream=False)
            self.assertFalse(res_gl_inst["unchanged"])
            self.assertEqual(gl_install_urls, [gh_rel_url])

            # 1c) rime-ice update (prefer_upstream=True) in CN:
            #     - ignores KB_LOCAL_CDN_DIR rime-ice-snapshot.tar.zst
            #     - tries live GitHub main codeload first (with fast 5.0s connect timeout)
            #     - falls back cleanly to NJU LatestRelease/full.zip when codeload fails!
            sim_cdn = troot / "sim-cdn"
            sim_cdn.mkdir()
            (sim_cdn / "rime-ice-snapshot.tar.zst").write_bytes(ice_codeload_bytes)

            cn_upd_calls: list[tuple[str, float]] = []

            def _dl_ice_cn_update_fallback(url: str, dest: Path, **kw: object) -> None:
                cn_upd_calls.append((url, float(kw.get("connect_timeout_sec", 10.0))))  # type: ignore[arg-type]
                if "codeload.github.com" in url:
                    raise OSError("codeload blocked in CN")
                dest.write_bytes(ice_zip_v2_bytes)

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": str(sim_cdn)}, clear=False),
                patch("keyboard_buddy.repos._download_file", side_effect=_dl_ice_cn_update_fallback),
            ):
                res_cn_upd = repos.download_repo(REPO_ROOT, paths_ice_cn, "rime-ice", prefer_upstream=True)
            self.assertFalse(res_cn_upd["unchanged"])
            self.assertEqual(
                cn_upd_calls,
                [
                    (codeload_main_url, 5.0),
                    (nju_url, 5.0),
                ],
            )
            self.assertIn(
                "nju-v2",
                (ice_cn_dir / "rime_ice.schema.yaml").read_text(encoding="utf-8"),
            )

            # 1d) rime-ice update (prefer_upstream=True) in CN WITH mirrorPrefix:
            #     mirror-wrapped main codeload -> NJU LatestRelease/full.zip -> raw codeload
            paths_ice_cn_proxy = KBPaths.resolve(troot / "data-ice-cn-proxy")
            save_state(paths_ice_cn_proxy, {"downloadRegion": "cn", "mirrorPrefix": "https://gh-proxy.com"})
            cn_proxy_urls: list[str] = []

            def _dl_ice_cn_proxy_fallback(url: str, dest: Path, **_kw: object) -> None:
                cn_proxy_urls.append(url)
                if url != nju_url:
                    raise OSError("proxy down")
                dest.write_bytes(ice_zip_v2_bytes)

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": str(sim_cdn)}, clear=False),
                patch("keyboard_buddy.repos._download_file", side_effect=_dl_ice_cn_proxy_fallback),
            ):
                repos.download_repo(REPO_ROOT, paths_ice_cn_proxy, "rime-ice", prefer_upstream=True)
            self.assertEqual(
                cn_proxy_urls,
                [
                    f"https://gh-proxy.com/{codeload_main_url}",
                    nju_url,
                ],
            )

            # 1e) rime-ice update (prefer_upstream=True) in Global when ALL sources fail:
            #     tries codeload (main, master) -> GitHub release full.zip -> NJU full.zip, NEVER local-sim-cdn!
            update_fail_urls: list[str] = []

            def _dl_ice_update_fail(url: str, _dest: Path, **_kw: object) -> None:
                update_fail_urls.append(url)
                raise OSError("upstream unreachable")

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": str(sim_cdn)}, clear=False),
                patch("keyboard_buddy.repos._download_file", side_effect=_dl_ice_update_fail),
            ):
                with self.assertRaisesRegex(RuntimeError, "无法下载词库方案 iDvel/rime-ice"):
                    repos.download_repo(REPO_ROOT, paths_ice_gl, "rime-ice", prefer_upstream=True)

            self.assertEqual(
                update_fail_urls,
                [
                    codeload_main_url,
                    codeload_master_url,
                    gh_rel_url,
                    nju_url,
                ],
            )

            # 2) rime-wanxiang: CN region tries cnb.cool first for BOTH install & update and strips .cnb / .cnb.yml;
            #    Global region tries GitHub wanxiang codeload first with cnb.cool tail fallback.
            for prefer_up in (False, True):
                paths_wx_cn = KBPaths.resolve(troot / f"data-wx-cn-{prefer_up}")
                save_state(paths_wx_cn, {"downloadRegion": "cn", "mirrorPrefix": "https://gh-proxy.com"})
                wx_cn_urls: list[str] = []

                def _dl_wx_cn(url: str, dest: Path, **_kw: object) -> None:
                    wx_cn_urls.append(url)
                    dest.write_bytes(wx_bytes)

                with (
                    patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                    patch("keyboard_buddy.repos._download_file", side_effect=_dl_wx_cn),
                ):
                    repos.download_repo(REPO_ROOT, paths_wx_cn, "rime-wanxiang", prefer_upstream=prefer_up)
                self.assertEqual(
                    wx_cn_urls,
                    ["https://cnb.cool/amzxyz/rime-wanxiang/-/git/archive/wanxiang.tar.gz"],
                )
                wx_repo_dir = paths_wx_cn.repos_dir / "rime-wanxiang"
                self.assertTrue((wx_repo_dir / "wanxiang.schema.yaml").is_file())
                self.assertFalse((wx_repo_dir / ".cnb").exists(), ".cnb directory must be stripped on extraction")
                self.assertFalse((wx_repo_dir / ".cnb.yml").exists(), ".cnb.yml file must be stripped on extraction")
                self.assertFalse((wx_repo_dir / ".github").exists())

            paths_wx_gl = KBPaths.resolve(troot / "data-wx-gl")
            save_state(paths_wx_gl, {"downloadRegion": "global"})
            wx_gl_urls: list[str] = []

            def _dl_wx_gl_fallback_to_cnb(url: str, dest: Path, **_kw: object) -> None:
                wx_gl_urls.append(url)
                if "codeload.github.com" in url:
                    raise OSError("github 503")
                dest.write_bytes(wx_bytes)

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                patch("keyboard_buddy.repos._download_file", side_effect=_dl_wx_gl_fallback_to_cnb),
            ):
                repos.download_repo(REPO_ROOT, paths_wx_gl, "rime-wanxiang", prefer_upstream=False)
            self.assertEqual(
                wx_gl_urls[0],
                "https://codeload.github.com/amzxyz/rime-wanxiang/tar.gz/refs/heads/wanxiang",
            )
            self.assertEqual(
                wx_gl_urls[-1],
                "https://cnb.cool/amzxyz/rime-wanxiang/-/git/archive/wanxiang.tar.gz",
            )

            # 3) rime-frost: tries master branch directly first without cdnArchive or wasted main 404!
            for prefer_up in (False, True):
                paths_frost = KBPaths.resolve(troot / f"data-frost-{prefer_up}")
                save_state(paths_frost, {"downloadRegion": "global"})
                frost_urls: list[str] = []

                def _dl_frost(url: str, dest: Path, **_kw: object) -> None:
                    frost_urls.append(url)
                    dest.write_bytes(frost_bytes)

                with (
                    patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                    patch("keyboard_buddy.repos._download_file", side_effect=_dl_frost),
                ):
                    repos.download_repo(REPO_ROOT, paths_frost, "rime-frost", prefer_upstream=prefer_up)
                self.assertEqual(
                    frost_urls,
                    ["https://codeload.github.com/gaboolic/rime-frost/tar.gz/refs/heads/master"],
                )

    def test_repo_update_head_etag_zero_byte_shortcircuit_legacy_backfill_and_405_fallback(self) -> None:
        import io
        import os
        import tempfile
        import zipfile
        from unittest.mock import patch
        from keyboard_buddy import repos
        from keyboard_buddy.paths import KBPaths, save_state

        def _make_ice_zip(tag_marker: str) -> bytes:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
                zf.writestr(
                    "rime_ice.schema.yaml",
                    f"schema:\n  schema_id: rime_ice\n  version: '{tag_marker}'\n" + ("# pad\n" * 300),
                )
                zf.writestr("rime_ice.dict.yaml", f"---\nname: rime_ice\nversion: '{tag_marker}'\n...\n你好\tni hao\t100\n")
            return buf.getvalue()

        v1_zip = _make_ice_zip("2026-12-01")
        v2_zip = _make_ice_zip("2026-12-30")

        class _MockHttpResp:
            def __init__(self, body: bytes, etag: str, status: int = 200) -> None:
                self._buf = io.BytesIO(body)
                self.status = status
                self.headers = {"ETag": etag, "Content-Length": str(len(body))} if etag else {"Content-Length": str(len(body))}

            def getcode(self) -> int:
                return self.status

            def read(self, n: int = -1) -> bytes:
                return self._buf.read(n)

            def __enter__(self) -> "_MockHttpResp":
                return self

            def __exit__(self, *_a: object) -> None:
                return None

        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "data-head-etag")
            save_state(paths, {"downloadRegion": "global"})

            current_etag = '"etag-ice-v1"'
            current_payload = v1_zip
            head_Return405 = False
            req_log: list[tuple[str, str]] = []

            def _fake_urlopen(req, timeout=10, context=None):  # noqa: ANN001
                import urllib.error
                method = req.get_method()
                url = req.full_url
                req_log.append((method, url))
                if method == "HEAD":
                    if head_Return405:
                        raise urllib.error.HTTPError(url, 405, "Method Not Allowed", {}, None)
                    return _MockHttpResp(b"", current_etag, status=200)
                return _MockHttpResp(current_payload, current_etag, status=200)

            with (
                patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                patch("urllib.request.urlopen", side_effect=_fake_urlopen),
            ):
                # Step 1: initial install records sourceValidators; simulate legacy v0.0.1 state by stripping sourceValidators
                r_inst = repos.download_repo(REPO_ROOT, paths, "rime-ice", prefer_upstream=False)
                self.assertFalse(r_inst["unchanged"])
                inst_map = repos.load_installed_repos(paths)
                self.assertTrue(inst_map["rime-ice"].get("sourceValidators"))
                inst_map["rime-ice"].pop("sourceValidators", None)
                repos.save_installed_repos(paths, inst_map)

                # Step 2: first update on legacy entry has no validator for codeload URL -> performs 1 GET and backfills sourceValidators
                req_log.clear()
                r_upd1 = repos.download_repo(REPO_ROOT, paths, "rime-ice", prefer_upstream=True)
                self.assertTrue(r_upd1["unchanged"])
                self.assertEqual([m for m, _u in req_log], ["GET"])
                self.assertIn(
                    "https://codeload.github.com/iDvel/rime-ice/tar.gz/refs/heads/main",
                    repos.load_installed_repos(paths)["rime-ice"].get("sourceValidators", {}),
                )

                # Step 3: second update sees matching ETag via HEAD -> 0 GET requests, prechecked=True!
                req_log.clear()
                r_upd2 = repos.download_repo(REPO_ROOT, paths, "rime-ice", prefer_upstream=True)
                self.assertTrue(r_upd2["unchanged"])
                self.assertTrue(r_upd2.get("prechecked"))
                self.assertEqual([m for m, _u in req_log], ["HEAD"])

                # Step 4: upstream ETag rotates -> HEAD sees mismatch, falls through to GET and updates content!
                current_etag = '"etag-ice-v2"'
                current_payload = v2_zip
                req_log.clear()
                r_upd3 = repos.download_repo(REPO_ROOT, paths, "rime-ice", prefer_upstream=True)
                self.assertFalse(r_upd3["unchanged"])
                self.assertEqual([m for m, _u in req_log], ["HEAD", "GET"])
                self.assertIn("2026-12-30", (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").read_text(encoding="utf-8"))

                # Step 5: mirror returns 405 on HEAD -> gracefully falls through to GET without error
                head_Return405 = True
                req_log.clear()
                r_upd4 = repos.download_repo(REPO_ROOT, paths, "rime-ice", prefer_upstream=True)
                self.assertTrue(r_upd4["unchanged"])
                self.assertEqual([m for m, _u in req_log], ["HEAD", "GET"])


    def test_formal_conformance_mid_deploy_snapshot_isolation_and_enable_postconditions(self) -> None:
        """[TLA+ NoTornMidDeployVisibility & EnableActionEstablishesActive] Verify 0 torn '已停用' mid-deploy reads, rollback, and enable-verb postconditions."""
        import io
        import os
        import zipfile
        from unittest.mock import patch
        from keyboard_buddy import rpc_lexicon

        def _make_schema_zip(schema_id: str) -> bytes:
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_STORED) as zf:
                zf.writestr(
                    f"{schema_id}.schema.yaml",
                    f"schema:\n  schema_id: {schema_id}\n" + ("# pad\n" * 260),
                )
                zf.writestr(f"{schema_id}.dict.yaml", f"---\nname: {schema_id}\nversion: '1'\n...\n你好\tni hao\t100\n")
            return buf.getvalue()

        ice_zip = _make_schema_zip("rime_ice")
        frost_zip = _make_schema_zip("rime_frost")

        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as td:
                data_dir = Path(td) / "kb-mid-deploy"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELF\x02mock")

                async def _noop_reconcile(_p, force_restart: bool = False):
                    if not bool(load_state(_p).get("enabled", False)) or not bool(load_state(_p).get("swipeEnabled", False)):
                        from keyboard_buddy.rpc_host import purge_compiled_swipe_caches
                        purge_compiled_swipe_caches(_p)
                    return {"ok": True}

                plugin._host.reconcile_ibus = _noop_reconcile  # type: ignore[method-assign]

                def _fake_dl_file(url: str, dest: Path, **_kw: object) -> str:
                    dest.write_bytes(frost_zip if "frost" in url else ice_zip)
                    return 'etag:"v1"'

                mid_deploy_snapshots: list[dict[str, object]] = []
                fail_next_deploy = False

                def _fake_deploy_subproc(_pdir: Path, p: KBPaths, *_a: object, **_kw: object) -> None:
                    # Simulate rime_deployer writing build/default.yaml 1s into a 12s build!
                    bdir = p.rime_user_dir / "build"
                    bdir.mkdir(parents=True, exist_ok=True)
                    (bdir / "default.yaml").write_text("schema_list:\n  - schema: rime_ice\n", encoding="utf-8")
                    if fail_next_deploy:
                        raise RuntimeError("simulated rime_deployer failure after early default.yaml")

                orig_worker = rpc_lexicon.run_ephemeral_worker

                async def _intercepting_worker(fn, *args):
                    res = await orig_worker(fn, *args)
                    if getattr(fn, "side_effect", None) is _fake_deploy_subproc or getattr(fn, "__name__", "") == "run_rime_deploy_subprocess":
                        # Poll real plugin.get_state() AT THE EXACT MOMENT rime_deployer wrote build/default.yaml
                        # BEFORE bootstrap_core_engine / install_and_activate_repo commits state.json!
                        snap = await plugin.get_state()
                        mid_deploy_snapshots.append(
                            {
                                "deployed": snap["deployed"],
                                "activeRepoId": snap["activeRepoId"],
                                "enabled": snap["enabled"],
                            }
                        )
                    return res

                try:
                    with (
                        patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                        patch("keyboard_buddy.repos._download_file", side_effect=_fake_dl_file),
                        patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=_fake_deploy_subproc),
                        patch.object(rpc_lexicon, "run_ephemeral_worker", side_effect=_intercepting_worker),
                    ):
                        # Step 1: Initial bootstrap -> enabled=True, deployed=True
                        st1 = await plugin.bootstrap_core_engine("rime-ice")
                        self.assertTrue(st1["enabled"])
                        self.assertTrue(st1["deployed"])
                        self.assertEqual(st1["activeRepoId"], "rime-ice")
                        self.assertEqual(mid_deploy_snapshots[-1], {"deployed": False, "activeRepoId": None, "enabled": False})

                        # Step 2 & 3: User's exact sequence: turn OFF -> delete rime-ice (keeping librime.so)
                        st2 = await plugin.set_enabled(False)
                        self.assertFalse(st2["enabled"])
                        st3 = await plugin.uninstall_repo("rime-ice")
                        self.assertIsNone(st3["activeRepoId"])
                        self.assertFalse(st3["enabled"])
                        self.assertTrue(st3["runtime"]["installed"])

                        # Step 3b: Verify mid-deploy failure rolls back cleanly without leaving partial build/default.yaml
                        fail_next_deploy = True
                        with self.assertRaisesRegex(RuntimeError, "simulated rime_deployer failure"):
                            await plugin.bootstrap_core_engine("rime-ice")
                        st_err = await plugin.get_state()
                        self.assertFalse(st_err["deployed"])
                        self.assertIsNone(st_err["activeRepoId"])
                        self.assertFalse((paths.rime_user_dir / "build" / "default.yaml").exists())
                        fail_next_deploy = False

                        # Step 4: One-click re-bootstrap ("一键下载并启用") -> mid-deploy MUST stay deployed=False & activeRepoId=None
                        # (never flashing "已停用"), and post-commit MUST be enabled=True!
                        mid_deploy_snapshots.clear()
                        st4 = await plugin.bootstrap_core_engine("rime-ice")
                        self.assertEqual(
                            mid_deploy_snapshots,
                            [{"deployed": False, "activeRepoId": None, "enabled": False}],
                            "Mid-deploy poll MUST NOT expose early default.yaml as deployed=True or flash 已停用!",
                        )
                        self.assertTrue(st4["enabled"])
                        self.assertTrue(st4["deployed"])
                        self.assertEqual(st4["activeRepoId"], "rime-ice")

                        # Step 5: While Rime is temporarily OFF, clicking "下载并启用" (install_and_activate_repo) on rime-frost
                        # MUST commit enabled=True (never leaving rime-frost in "已停用")!
                        await plugin.set_enabled(False)
                        st5 = await plugin.install_and_activate_repo("rime-frost")
                        self.assertEqual(st5["activeRepoId"], "rime-frost")
                        self.assertTrue(st5["enabled"], "下载并启用 must establish enabled=True even when another repo existed while disabled")

                        # Step 6: While Rime is temporarily OFF, clicking "切换启用" (activate_repo(..., True)) on rime-ice
                        # MUST commit enabled=True!
                        await plugin.set_enabled(False)
                        st6 = await plugin.activate_repo("rime-ice", True)
                        self.assertEqual(st6["activeRepoId"], "rime-ice")
                        self.assertTrue(st6["enabled"], "切换启用 must establish enabled=True")
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

    def test_formal_conformance_swipe_cache_and_dependency_delete_lands_disabled(self) -> None:
        """[TLA+ SwipeCacheMatchesActiveNeed & NoDormantSwipeOnDependencyRestore] Deleting Swipe dependencies purges 50MB cache & keeps Swipe OFF on restore."""
        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as td:
                data_dir = Path(td) / "kb-swipe-cascade"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELF\x02mock")
                (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
                (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list:\n  - schema: rime_ice\n", encoding="utf-8")
                save_state(paths, {"activeRepoId": "rime-ice", "activeSchema": "rime_ice", "enabled": True})

                # Seed simulated 50MB Mandarin PTrie + embedded EN cache and turn Swipe ON
                paths.cache_dir.mkdir(parents=True, exist_ok=True)
                paths.ptrie_cache_file.write_bytes(b"KBPT_MOCK_50MB")
                (paths.cache_dir / "rime-embedded-en-v1.json").write_text("{}", encoding="utf-8")

                try:
                    st_sw_on = await plugin.set_swipe_config(True, True, False, True, False)
                    self.assertTrue(st_sw_on["swipe"]["enabled"])
                    self.assertTrue(paths.ptrie_cache_file.is_file())

                    # 1) Uninstall primary schema rime-ice while Swipe is ON -> MUST delete Mandarin swipe cache AND reset swipeEnabled=False!
                    st_after_rm = await plugin.uninstall_repo("rime-ice")
                    self.assertFalse(paths.ptrie_cache_file.exists(), "Deleting Rime dependency must purge pinyin-ptrie-v5.bin")
                    self.assertFalse((paths.cache_dir / "rime-embedded-en-v1.json").exists(), "Deleting Rime dependency must purge rime-embedded-en-v1.json")
                    self.assertFalse(bool(load_state(paths).get("swipeEnabled")), "Stored swipeEnabled must reset to False when last dependency is deleted")
                    self.assertFalse(st_after_rm["swipe"]["enabled"])

                    # Re-restore Rime -> Swipe MUST land cleanly in OFF state (0 B cache, no zombie re-activation)!
                    (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
                    (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                    (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list:\n  - schema: rime_ice\n", encoding="utf-8")
                    save_state(paths, {"activeRepoId": "rime-ice", "activeSchema": "rime_ice"})
                    st_reenabled = await plugin.set_enabled(True)
                    self.assertTrue(st_reenabled["enabled"])
                    self.assertFalse(st_reenabled["swipe"]["enabled"], "Re-enabling Rime after deletion MUST keep Swipe in OFF state!")

                    # 2) Both Rime + English Swipe active, Swipe ON -> deleting Rime MUST STILL purge 50MB Mandarin PTrie cache!
                    en_dir = paths.bundles_dir / "swipe-en-lexicon"
                    en_dir.mkdir(parents=True, exist_ok=True)
                    (en_dir / "en.json").write_text('{"version":"v1","entries":[["deck",10]]}', encoding="utf-8")
                    await plugin.set_swipe_config(True, True, False, True, True)
                    paths.ptrie_cache_file.write_bytes(b"KBPT_MOCK_50MB_2")
                    await plugin.set_enabled(False)
                    self.assertFalse(paths.ptrie_cache_file.exists(), "Disabling Rime while English Swipe remains on must still purge Mandarin PTrie cache")
                    self.assertTrue(bool(load_state(paths).get("swipeEnabled")), "English Swipe keeps swipeEnabled on while active")

                    # 3) Now delete English Swipe bundle (last remaining dependency!) -> swipeEnabled resets to False & stays False when Rime turns back ON!
                    await plugin.remove_bundle("swipe-en-lexicon")
                    self.assertFalse(bool(load_state(paths).get("swipeEnabled")), "Removing English Swipe when Rime is off must reset swipeEnabled to False")
                    st_rime_back = await plugin.set_enabled(True)
                    self.assertFalse(st_rime_back["swipe"]["enabled"], "Re-enabling Rime after English Swipe deletion must land with Swipe OFF")
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())


if __name__ == "__main__":
    unittest.main()
