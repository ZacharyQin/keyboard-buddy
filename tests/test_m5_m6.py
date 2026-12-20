"""M5/M6 backend coverage for IPC, bundles, swipe lexicons and plugin state."""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.bundles import (  # noqa: E402
    install_bundle_archive,
    list_installed_bundle_licenses,
    load_english_swipe_lexicon,
    remove_bundle,
)
from keyboard_buddy.ibus_ipc import (  # noqa: E402
    IbusControlServer,
    is_ibus_socket_ready,
    send_ibus_command,
)
from keyboard_buddy.paths import KBPaths, load_state, save_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402
from keyboard_buddy.swipe_lexicon import get_pinyin_swipe_entries  # noqa: E402


def _load_builder():
    spec = importlib.util.spec_from_file_location("swipe_bundle_builder", REPO_ROOT / "scripts" / "build-swipe-en-bundle.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class TestM5M6(unittest.TestCase):
    def test_paths_state_and_socket_override(self):
        with tempfile.TemporaryDirectory() as td:
            old = os.environ.get("KB_RUNTIME_SOCK_DIR")
            os.environ["KB_RUNTIME_SOCK_DIR"] = str(Path(td) / "socket-root")
            try:
                paths = KBPaths.resolve(Path(td) / "data")
                state = load_state(paths)
                self.assertFalse(state["swipeEnabled"])
                self.assertEqual(state["enabledBundles"], ["swipe-en-lexicon"])
                self.assertEqual(paths.bundles_dir, paths.data_dir / "bundles")
                self.assertEqual(paths.pinyin_swipe_cache_file, paths.cache_dir / "pinyin-swipe-lexicon.json")
                self.assertEqual(paths.ibus_socket_file, Path(td) / "socket-root" / "ibus.sock")
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_ipc_threaded_json_lines_and_permissions(self):
        with tempfile.TemporaryDirectory() as td:
            socket_path = Path(td) / "run" / "ibus.sock"
            try:
                server = IbusControlServer(socket_path)
            except PermissionError as exc:
                self.skipTest(f"Unix socket bind unavailable: {exc}")
            server.start_threaded(lambda request: {"ok": True, "action": request.get("action")})
            try:
                deadline = time.time() + 1.0
                while not is_ibus_socket_ready(socket_path) and time.time() < deadline:
                    time.sleep(0.01)
                self.assertTrue(is_ibus_socket_ready(socket_path))
                self.assertEqual(stat.S_IMODE(socket_path.stat().st_mode), 0o600)
                self.assertEqual(stat.S_IMODE(socket_path.parent.stat().st_mode), 0o700)
                self.assertEqual(send_ibus_command(socket_path, {"action": "ping"}), {"ok": True, "action": "ping"})
            finally:
                server.stop()
            self.assertFalse(socket_path.exists())
            self.assertFalse(send_ibus_command(socket_path, {"action": "ping"})["ok"])

    def test_ipc_rejects_oversized_payload_without_exception(self):
        with tempfile.TemporaryDirectory() as td:
            socket_path = Path(td) / "ibus.sock"
            try:
                server = IbusControlServer(socket_path)
            except PermissionError as exc:
                self.skipTest(f"Unix socket bind unavailable: {exc}")
            server.start_threaded(lambda _request: {"ok": True})
            try:
                response = send_ibus_command(socket_path, {"text": "x" * (16 * 1024)})
                self.assertFalse(response["ok"])
                self.assertIn("16 KiB", response["error"])
            finally:
                server.stop()

    def test_bundle_builder_is_deterministic_and_installable(self):
        builder = _load_builder()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "source"
            source.mkdir()
            (source / "en.json").write_text(json.dumps({"version": "v1", "entries": [["hello", 9], ["world", 8]]}), encoding="utf-8")
            (source / "licenses").mkdir()
            (source / "licenses" / "CC-BY-SA-4.0.txt").write_text("notice", encoding="utf-8")
            archive = root / "swipe.tar.gz"
            builder.build_bundle(source, archive)
            first = hashlib.sha256(archive.read_bytes()).hexdigest()
            builder.build_bundle(source, archive)
            self.assertEqual(first, hashlib.sha256(archive.read_bytes()).hexdigest())

            paths = KBPaths.resolve(root / "data")
            result = install_bundle_archive(archive, paths, expected_sha256=first, version="v1")
            self.assertEqual(result["wordCount"], 2)
            self.assertEqual(load_english_swipe_lexicon(paths), ("v1", [["hello", 9], ["world", 8]]))
            licenses = list_installed_bundle_licenses(paths)
            self.assertEqual(licenses[0]["name"], "swipe-en-lexicon/CC-BY-SA-4.0.txt")
            remove_bundle(paths, "swipe-en-lexicon")
            self.assertFalse(paths.bundles_dir.exists() and any(paths.bundles_dir.iterdir()))

    def test_pinyin_lexicon_extracts_custom_and_dictionary_codes(self):
        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "data")
            paths.rime_user_dir.mkdir(parents=True)
            (paths.rime_user_dir / "demo.dict.yaml").write_text(
                "---\nname: demo\n...\n人工智能\tren gong zhi neng\t200\n错误\tbad-code\t999\n",
                encoding="utf-8",
            )
            paths.custom_phrase_file.write_text("我的短语\two de\t1\n", encoding="utf-8")
            version, entries = get_pinyin_swipe_entries(paths)
            values = dict(entries)
            self.assertEqual(version, "pinyin-swipe-r1")
            self.assertEqual(values["rengongzhineng"], 200)
            self.assertGreaterEqual(values["wode"], 500000)
            cache_mtime = paths.pinyin_swipe_cache_file.stat().st_mtime_ns
            self.assertEqual(get_pinyin_swipe_entries(paths), (version, entries))
            self.assertEqual(cache_mtime, paths.pinyin_swipe_cache_file.stat().st_mtime_ns)

    def test_plugin_state_and_swipe_config_shapes(self):
        with tempfile.TemporaryDirectory() as td:
            sock_dir = Path(td) / "sock"
            old = os.environ.get("KB_RUNTIME_SOCK_DIR")
            os.environ["KB_RUNTIME_SOCK_DIR"] = str(sock_dir)
            try:
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=Path(td) / "data")
                initial = asyncio.run(plugin.get_state())
                self.assertIn("bundles", initial)
                self.assertIn("swipe", initial)
                self.assertEqual(initial["bundles"][0]["id"], "swipe-en-lexicon")
                updated = asyncio.run(plugin.set_swipe_config(True, False, True, False, False))
                self.assertTrue(updated["swipe"]["enabled"])
                self.assertFalse(updated["swipe"]["touchEnabled"])
                self.assertFalse(updated["swipe"]["enLexiconEnabled"])
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_plugin_lexicon_and_offline_ipc_rpc_shapes(self):
        with tempfile.TemporaryDirectory() as td:
            old = os.environ.get("KB_RUNTIME_SOCK_DIR")
            os.environ["KB_RUNTIME_SOCK_DIR"] = str(Path(td) / "sock")
            try:
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=Path(td) / "data")
                pinyin = asyncio.run(plugin.get_swipe_lexicon("pinyin"))
                self.assertEqual(pinyin["language"], "pinyin")
                self.assertTrue(pinyin["ready"])
                self.assertGreater(pinyin["entries"].__len__(), 100)
                injected = asyncio.run(plugin.swipe_inject_pinyin("nihao"))
                self.assertFalse(injected["ok"])
                self.assertEqual(injected["via"], "none")
                committed = asyncio.run(plugin.ibus_commit_text("hello"))
                self.assertFalse(committed["ok"])
                cleared = asyncio.run(plugin.ibus_clear_composition())
                self.assertFalse(cleared["ok"])
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_release_check_accepts_bundle_manifest(self):
        result = subprocess.run(["node", "scripts/check-release.mjs"], cwd=REPO_ROOT, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
