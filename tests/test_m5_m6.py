"""M5/M6 & v2.8 coverage for IPC, opt-in bundles, dual-engine component XML, native core swipe RPCs, and voice offline/input-context."""
from __future__ import annotations

import asyncio
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.bundles import (  # noqa: E402
    get_bundle_statuses,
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
from keyboard_buddy.ibus_service import desired_ibus_engines, sync_ibus_assets  # noqa: E402
from keyboard_buddy.paths import KBPaths, load_state, save_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402


def _load_builder():
    spec = importlib.util.spec_from_file_location("swipe_bundle_builder", REPO_ROOT / "scripts" / "build-swipe-en-bundle.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _qwerty_fixture() -> tuple[list[dict[str, float | str]], dict[str, tuple[float, float]]]:
    rows = ("qwertyuiop", "asdfghjkl", "zxcvbnm")
    offsets = (0.0, 25.0, 65.0)
    keys: list[dict[str, float | str]] = []
    centers: dict[str, tuple[float, float]] = {}
    for row_idx, row in enumerate(rows):
        for col_idx, ch in enumerate(row):
            x = offsets[row_idx] + col_idx * 100.0
            y = row_idx * 90.0
            w, h = 92.0, 82.0
            keys.append({"key": ch, "x": x, "y": y, "width": w, "height": h})
            centers[ch] = (x + 0.5 * w, y + 0.5 * h)
    return keys, centers


def _interp_stroke(
    centers: dict[str, tuple[float, float]],
    chars: str,
    t_start: float = 0.0,
    dt_seg: float = 70.0,
    samples_per_seg: int = 8,
) -> list[dict[str, float]]:
    pts: list[dict[str, float]] = []
    for idx in range(len(chars) - 1):
        ax, ay = centers[chars[idx]]
        bx, by = centers[chars[idx + 1]]
        ta = t_start + idx * dt_seg
        for step in range(samples_per_seg):
            u = step / samples_per_seg
            pts.append({"x": ax + u * (bx - ax), "y": ay + u * (by - ay), "t": ta + u * dt_seg})
    lx, ly = centers[chars[-1]]
    pts.append({"x": lx, "y": ly, "t": t_start + (len(chars) - 1) * dt_seg})
    return pts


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
                self.assertNotIn("cursor", state)
                self.assertEqual(paths.bundles_dir, paths.data_dir / "bundles")
                self.assertEqual(paths.ibus_socket_file, Path(td) / "socket-root" / "ibus.sock")
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_ipc_threaded_json_lines_and_permissions(self):
        with tempfile.TemporaryDirectory() as td:
            socket_path = Path(td) / "run" / "ibus.sock"
            server = IbusControlServer(socket_path)
            server.start_threaded(lambda req: {"ok": True, "echo": req.get("action")})
            try:
                self.assertTrue(is_ibus_socket_ready(socket_path))
                mode = stat.S_IMODE(socket_path.stat().st_mode)
                self.assertEqual(mode, 0o600)
                reply = send_ibus_command(socket_path, {"action": "ping"})
                self.assertEqual(reply, {"ok": True, "echo": "ping"})
            finally:
                server.stop()
            self.assertFalse(is_ibus_socket_ready(socket_path))

    def test_ipc_rejects_oversized_payload_without_exception(self):
        with tempfile.TemporaryDirectory() as td:
            socket_path = Path(td) / "run" / "ibus.sock"
            server = IbusControlServer(socket_path)
            server.start_threaded(lambda _req: {"ok": True})
            try:
                reply = send_ibus_command(socket_path, {"action": "huge", "blob": "x" * 300_000})
                self.assertFalse(reply["ok"])
            finally:
                server.stop()

    def test_bundle_builder_is_deterministic_and_installable(self):
        builder = _load_builder()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "src"
            (src / "licenses").mkdir(parents=True)
            (src / "en.json").write_text('{"version":"v1","entries":[["hello",9],["world",8]]}\n', encoding="utf-8")
            (src / "licenses" / "CC-BY-SA-4.0.txt").write_text("Attribution notice\n", encoding="utf-8")
            a1 = root / "a1.tar.gz"
            a2 = root / "a2.tar.gz"
            builder.build_bundle(src, a1)
            builder.build_bundle(src, a2)
            self.assertEqual(a1.read_bytes(), a2.read_bytes())

            digest = hashlib.sha256(a1.read_bytes()).hexdigest()
            paths = KBPaths.resolve(root / "data")
            install_bundle_archive(a1, paths, bundle_id="swipe-en-lexicon", expected_sha256=digest, version="v1")
            self.assertEqual(load_english_swipe_lexicon(paths), ("v1", [["hello", 9], ["world", 8]]))
            licenses = list_installed_bundle_licenses(paths)
            self.assertEqual(licenses[0]["name"], "swipe-en-lexicon/CC-BY-SA-4.0.txt")
            remove_bundle(paths, "swipe-en-lexicon")
            self.assertFalse(paths.bundles_dir.exists() and any(paths.bundles_dir.iterdir()))

    def test_dual_engine_component_xml_generation(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            paths = KBPaths.resolve(root / "data")
            self.assertEqual(desired_ibus_engines(paths), ())
            en_dir = paths.bundles_dir / "swipe-en-lexicon"
            en_dir.mkdir(parents=True)
            (en_dir / "en.json").write_text('{"version":"v1","entries":[["hello",10]]}', encoding="utf-8")
            save_state(paths, {"swipeEnabled": True, "enabled": False, "enabledBundles": ["swipe-en-lexicon"]})
            self.assertEqual(desired_ibus_engines(paths), ("xkb:us::eng",))
            xml_en = sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn("<name>xkb:us::eng</name>", xml_en)
            self.assertNotIn("<name>pinyin</name>", xml_en)

            paths.librime_so.parent.mkdir(parents=True)
            paths.librime_so.write_bytes(b"stub")
            (paths.rime_user_dir / "build").mkdir(parents=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
            save_state(paths, {"enabled": True})
            self.assertEqual(desired_ibus_engines(paths), ("pinyin", "xkb:us::eng"))
            xml_both = sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn("<name>pinyin</name>", xml_both)
            self.assertIn("<name>xkb:us::eng</name>", xml_both)
            self.assertTrue(paths.ibus_core_binary.is_file())

    def test_swipe_ctc_encoder_bundle_validation(self):
        builder = _load_builder()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            paths = KBPaths.resolve(root / "data")
            staging = root / "ctc-src"
            (staging / "licenses").mkdir(parents=True)
            (staging / "libkb_swipe_ctc.so").write_bytes(b"\x7fELF\x02\x01\x01" + b"\x00" * 64)
            (staging / "licenses" / "FUTO-MIT.txt").write_text("MIT notice", encoding="utf-8")
            archive = root / "ctc.tar.gz"
            builder.build_bundle(staging, archive)
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()

            installed = install_bundle_archive(
                archive,
                paths,
                bundle_id="swipe-ctc-encoder",
                expected_sha256=digest,
                version="tcn-ctc-d-v1",
            )
            self.assertEqual(installed["version"], "tcn-ctc-d-v1")
            statuses = {b["id"]: b for b in get_bundle_statuses(REPO_ROOT, paths)}
            self.assertIn("swipe-ctc-encoder", statuses)
            self.assertTrue(statuses["swipe-ctc-encoder"]["installed"])
            lic_names = [x["name"] for x in list_installed_bundle_licenses(paths)]
            self.assertIn("swipe-ctc-encoder/FUTO-MIT.txt", lic_names)

            bad_src = root / "bad-ctc"
            bad_src.mkdir()
            (bad_src / "libkb_swipe_ctc.so").write_bytes(b"not-an-elf-file-at-all")
            bad_tar = root / "bad-ctc.tar.gz"
            builder.build_bundle(bad_src, bad_tar)
            bad_sha = hashlib.sha256(bad_tar.read_bytes()).hexdigest()
            with self.assertRaises(ValueError):
                install_bundle_archive(bad_tar, paths, bundle_id="swipe-ctc-encoder", expected_sha256=bad_sha)

            remove_bundle(paths, "swipe-ctc-encoder")
            statuses_after = {b["id"]: b for b in get_bundle_statuses(REPO_ROOT, paths)}
            self.assertFalse(statuses_after["swipe-ctc-encoder"]["installed"])

    def test_plugin_state_and_native_daemon_decode_rpc_shapes(self):
        async def _run():
            with tempfile.TemporaryDirectory() as td:
                data_dir = Path(td) / "data"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                try:
                    initial = await plugin.get_state()
                    self.assertIn("bundles", initial)
                    self.assertIn("swipe", initial)
                    self.assertIn("cursor", initial)
                    self.assertTrue(initial["cursor"]["spaceCursorEnabled"])
                    self.assertEqual(initial["bundles"][0]["id"], "swipe-en-lexicon")

                    updated = await plugin.set_swipe_config(True, False, True, False, True)
                    self.assertTrue(updated["swipe"]["enabled"])
                    self.assertFalse(updated["swipe"]["touchEnabled"])
                    self.assertTrue(updated["swipe"]["enLexiconEnabled"])

                    en_dir = data_dir / "bundles" / "swipe-en-lexicon"
                    en_dir.mkdir(parents=True)
                    (en_dir / "en.json").write_text('{"version":"v1","entries":[["hello",100],["world",90]]}', encoding="utf-8")
                    keys, centers = _qwerty_fixture()
                    res_en = await plugin.swipe_decode_trace(
                        "en",
                        {"mode": "touch", "points": {"touch": _interp_stroke(centers, "helo")}},
                        keys,  # type: ignore[arg-type]
                    )
                    self.assertTrue(res_en["ok"], res_en)
                    self.assertEqual(res_en["via"], "ipc")
                    self.assertEqual(res_en["word"], "hello")
                finally:
                    await plugin._unload()

        asyncio.run(_run())

    def test_release_check_accepts_bundle_manifest(self):
        node_bin = shutil.which("node") or str(Path.home() / ".local" / "bin" / "node")
        if not Path(node_bin).is_file():
            self.skipTest("node binary not found")
        result = subprocess.run([node_bin, "scripts/check-release.mjs"], cwd=REPO_ROOT, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_voice_offline_bundle_validation_and_dual_mode_state(self):
        import asyncio
        import gzip
        import hashlib
        import io
        import tarfile
        from keyboard_buddy.bundles import (
            download_and_install_bundle,
            get_bundle_statuses,
            install_bundle_archive,
            is_voice_offline_bundle_ready,
            remove_bundle,
        )
        from keyboard_buddy.paths import KBPaths
        from keyboard_buddy.plugin import Plugin

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            plugin_copy = root / "plugin"
            shutil.copytree(REPO_ROOT / "config", plugin_copy / "config")
            shutil.copytree(REPO_ROOT / "ibus", plugin_copy / "ibus")
            paths = KBPaths.resolve(data_dir)

            # Build a minimal valid ELF64 synthetic voice-zh-offline bundle archive
            elf64_stub = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56
            members = {
                "libkb_voice_offline.so": elf64_stub,
                "libsherpa-onnx-c-api.so": elf64_stub,
                "libonnxruntime.so": elf64_stub,
                "firered_stream_vad.aicv": b"AICV\x01\x00\x00\x00",
                "lexicon.aicl": b"AICL\x01\x00\x00\x00",
                "bert_mlm.aicb": b"AICB\x01\x00\x00\x00",
                "firered_punc.aicb": b"AICB\x01\x00\x00\x00",
                "paraformer/model.int8.onnx": b"ONNX",
                "paraformer/tokens.txt": b"<blk> 0\n",
                "THIRD_PARTY_NOTICES.txt": b"Apache-2.0 AND MIT\n",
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

            manifest = json.loads((REPO_ROOT / "config/bundles-manifest.json").read_text(encoding="utf-8"))
            manifest["bundles"]["voice-zh-offline"]["sha256"] = arc_sha
            manifest["bundles"]["voice-zh-offline"]["size"] = len(arc_bytes)
            (plugin_copy / "config/bundles-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            # Stage archive in cache_dir so download_and_install_bundle installs offline without network/CDN
            paths.cache_dir.mkdir(parents=True, exist_ok=True)
            cached_tar = paths.cache_dir / manifest["bundles"]["voice-zh-offline"]["filename"]
            cached_tar.write_bytes(arc_bytes)

            plug = Plugin(plugin_dir=plugin_copy, data_dir=data_dir)
            st0 = asyncio.run(plug.get_state())
            self.assertEqual(st0["voice"]["offlineInstalled"], False)
            self.assertEqual(st0["voice"]["mode"], "local")

            download_and_install_bundle(plugin_copy, paths, "voice-zh-offline")
            self.assertTrue(is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline"))
            statuses = {b["id"]: b for b in get_bundle_statuses(plugin_copy, paths)}
            self.assertTrue(statuses["voice-zh-offline"]["installed"])

            st1 = asyncio.run(plug.set_voice_config({"mode": "online", "provider": "openai_compat"}))
            self.assertEqual(st1["voice"]["mode"], "online")
            self.assertEqual(st1["voice"]["offlineInstalled"], True)

            st2 = asyncio.run(plug.set_voice_config({"mode": "local"}))
            self.assertEqual(st2["voice"]["mode"], "local")

            remove_bundle(paths, "voice-zh-offline")
            self.assertFalse(is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline"))


    def test_voice_start_forwards_and_sanitizes_input_context(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plug = Plugin(plugin_dir=REPO_ROOT, data_dir=root / "data")
            captured: list[dict] = []

            async def fake_ensure(_paths):
                return True

            async def fake_send(_sock, payload, _timeout=2.0):
                captured.append(dict(payload))
                return {"ok": True, "sessionId": 9, "inputContext": payload.get("inputContext")}

            with mock.patch.object(plug, "_ensure_core_daemon", side_effect=fake_ensure), mock.patch(
                "keyboard_buddy.rpc_host.async_send_ibus_command", side_effect=fake_send
            ):
                r1 = asyncio.run(plug.voice_start("osk_touch", False, "search"))
                self.assertTrue(r1["ok"])
                self.assertEqual(captured[-1]["inputContext"], "search")

                r2 = asyncio.run(plug.voice_start("osk_pad_key", False, "BROWSER"))
                self.assertEqual(captured[-1]["inputContext"], "browser")

                r3 = asyncio.run(plug.voice_start("gamepad_chord", False, "invalid_unknown"))
                self.assertEqual(captured[-1]["inputContext"], "prose")


if __name__ == "__main__":
    unittest.main()
