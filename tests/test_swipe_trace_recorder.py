"""Unit tests for native keyboard-buddy-core swipe trace recording, privacy fuse, RPC stats, and legacy fallback retirement."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.ibus_ipc import IbusControlServer, send_ibus_command  # noqa: E402
from keyboard_buddy.ibus_service import sync_ibus_assets  # noqa: E402
from keyboard_buddy.paths import KBPaths, load_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402


def make_qwerty_keys() -> list[dict[str, float | str]]:
    rows = [
        ("qwertyuiop", 0.0, 0.0),
        ("asdfghjkl", 45.0, 96.0),
        ("zxcvbnm", 135.0, 192.0),
    ]
    keys: list[dict[str, float | str]] = []
    for letters, x_off, y in rows:
        for idx, ch in enumerate(letters):
            keys.append(
                {
                    "key": ch,
                    "x": 100.0 + x_off + idx * 100.0,
                    "y": 400.0 + y,
                    "width": 94.0,
                    "height": 88.0,
                }
            )
    return keys


class TestSwipeTraceRecorder(unittest.TestCase):
    def test_retired_legacy_python_swipe_modules_stay_absent(self) -> None:
        for rel in (
            "py_modules/keyboard_buddy/swipe_decoder.py",
            "py_modules/keyboard_buddy/swipe_lexicon.py",
            "py_modules/keyboard_buddy/swipe_trace_recorder.py",
            "ibus/engine.py",
        ):
            self.assertFalse((REPO_ROOT / rel).exists(), f"Retired legacy file must not exist: {rel}")

    def test_default_off_and_sensitive_fuse_and_clear_rpc_via_native_core(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb"
            paths = KBPaths.resolve(data_dir)
            self.assertFalse(load_state(paths)["swipeTraceRecordingEnabled"])

            en_dir = paths.bundles_dir / "swipe-en-lexicon"
            en_dir.mkdir(parents=True)
            (en_dir / "en.json").write_text('{"version":"v1","entries":[["hello",1000],["world",900]]}', encoding="utf-8")

            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            try:
                keys = make_qwerty_keys()
                centers = {str(k["key"]): (float(k["x"]) + 47.0, float(k["y"]) + 44.0) for k in keys}
                pts = []
                t = 0.0
                for a, b in zip("hello", "ello"):
                    ax, ay = centers[a]
                    bx, by = centers[b]
                    for s in range(6):
                        u = s / 6.0
                        pts.append({"x": ax + u * (bx - ax), "y": ay + u * (by - ay), "t": t, "seg": 0})
                        t += 14.0
                pts.append({"x": centers["o"][0], "y": centers["o"][1], "t": t, "seg": 0})

                # 1. Default recording OFF -> swipe_decode_trace decodes via IPC without writing traces
                res0 = asyncio.run(plugin.swipe_decode_trace("en", {"mode": "touch", "points": {"touch": pts}}, keys))
                self.assertTrue(res0["ok"], res0)
                self.assertEqual(res0["via"], "ipc")
                self.assertEqual(res0["word"], "hello")
                self.assertFalse(paths.swipe_traces_file.exists())

                # 2. Turn recording ON -> sensitive=True still fuses and writes 0 traces
                st1 = asyncio.run(plugin.set_swipe_trace_recording(True))
                self.assertTrue(st1["swipe"]["traceRecordingEnabled"])
                res_sens = asyncio.run(
                    plugin.swipe_decode_trace(
                        "en",
                        {"mode": "touch", "sensitive": True, "points": {"touch": pts}},
                        keys,
                    )
                )
                self.assertTrue(res_sens["ok"])
                self.assertFalse(paths.swipe_traces_file.exists())

                # 3. Non-sensitive decode records JSONL trace and updates get_state stats; clear_swipe_traces wipes it
                res_rec = asyncio.run(plugin.swipe_decode_trace("en", {"mode": "touch", "points": {"touch": pts}}, keys))
                self.assertTrue(res_rec["ok"])
                # Give async trace recorder worker a moment to flush
                for _ in range(20):
                    if paths.swipe_traces_file.is_file() and paths.swipe_traces_file.stat().st_size > 0:
                        break
                    import time
                    time.sleep(0.02)
                st2 = asyncio.run(plugin.get_state())
                self.assertEqual(st2["swipe"]["traceCount"], 1)
                self.assertGreater(st2["swipe"]["traceBytes"], 0)

                st3 = asyncio.run(plugin.clear_swipe_traces())
                self.assertEqual(st3["swipe"]["traceCount"], 0)
                self.assertFalse(paths.swipe_traces_file.exists())

                # 4. sync_ibus_assets prunes stale legacy engine.py / py_modules from user data dir
                stale_eng = paths.ibus_dir / "engine.py"
                stale_pkg = paths.ibus_dir / "py_modules" / "keyboard_buddy"
                stale_pkg.mkdir(parents=True, exist_ok=True)
                stale_eng.write_text("# stale", encoding="utf-8")
                (stale_pkg / "swipe_decoder.py").write_text("# stale", encoding="utf-8")
                sync_ibus_assets(REPO_ROOT, paths, engine_names=("pinyin",))
                self.assertFalse(stale_eng.exists())
                self.assertFalse((paths.ibus_dir / "py_modules").exists())
                self.assertTrue(paths.ibus_core_binary.is_file())
            finally:
                asyncio.run(plugin._unload())

    def test_large_ipc_payload_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            sock_path = Path(tmp) / "ibus.sock"
            srv = IbusControlServer(sock_path)
            srv.start_threaded(lambda req: {"ok": True, "pts": len(req["trace"]["points"]["touch"])})
            try:
                keys = make_qwerty_keys()
                big_pts = [{"x": 120.5 + (i % 40) * 8.2, "y": 360.25, "t": i * 10, "seg": 0} for i in range(520)]
                res = send_ibus_command(
                    sock_path,
                    {"action": "decode_swipe", "language": "pinyin", "trace": {"mode": "touch", "points": {"touch": big_pts}}, "keys": keys},
                )
                self.assertTrue(res.get("ok"), res)
                self.assertEqual(res.get("pts"), 520)
            finally:
                srv.stop()


if __name__ == "__main__":
    unittest.main()
