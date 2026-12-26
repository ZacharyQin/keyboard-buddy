from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
import sys
import tempfile
import unittest
import urllib.request

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
sys.path.insert(0, str(REPO_ROOT / "scripts" / "bench-swipe"))

from keyboard_buddy.paths import KBPaths, load_state, save_state
from keyboard_buddy.plugin import Plugin
from tps_warp import steam_deck_osk_keys


_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC"
)


def _make_word_trace(centers: dict[str, tuple[float, float]], word: str) -> dict:
    pts = []
    t = 500.0
    for i in range(len(word) - 1):
        ax, ay = centers[word[i]]
        bx, by = centers[word[i + 1]]
        for s in range(8):
            r = s / 8.0
            pts.append({"x": ax + r * (bx - ax), "y": ay + r * (by - ay), "t": t, "seg": 0})
            t += 15.0
    ex, ey = centers[word[-1]]
    pts.append({"x": ex, "y": ey, "t": t, "seg": 0})
    return {"mode": "touch", "points": {"touch": pts}}


class TestAppearanceAndScaleInvariance(unittest.TestCase):
    def test_wallpaper_import_validation_and_rpc_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=tmp_path / "kb")

            st0 = asyncio.run(plugin.get_state())
            self.assertIn("appearance", st0)
            self.assertFalse(st0["appearance"]["floating"])
            self.assertEqual(st0["appearance"]["themeId"], "native-compat")

            st1 = asyncio.run(
                plugin.set_appearance_config(
                    {
                        "floating": True,
                        "scale": 0.70,
                        "anchor": "upper-right",
                        "themeId": "custom",
                        "customAccentColor": "#44ccff",
                        "backdropBlurPx": 99,
                        "keyGapPx": 6,
                    }
                )
            )
            app = st1["appearance"]
            self.assertTrue(app["floating"])
            self.assertAlmostEqual(app["scale"], 0.70)
            self.assertEqual(app["anchor"], "upper-right")
            self.assertEqual(app["themeId"], "custom")
            self.assertEqual(app["customAccentColor"], "#44ccff")
            self.assertEqual(app["backdropBlurPx"], 28)
            self.assertEqual(app["keyGapPx"], 6)

            bad_file = tmp_path / "fake.png"
            bad_file.write_bytes(b"not-a-real-image-header-1234567890")
            with self.assertRaises(ValueError):
                asyncio.run(plugin.import_keyboard_wallpaper(str(bad_file)))

            good_png = tmp_path / "deck-bg.png"
            good_png.write_bytes(_TINY_PNG)
            st2 = asyncio.run(plugin.import_keyboard_wallpaper(str(good_png)))
            wid = st2["appearance"]["wallpaperId"]
            self.assertTrue(wid.startswith("wp-") and wid.endswith(".png"))
            self.assertEqual(len(st2["appearance"]["wallpapers"]), 1)

            payload = asyncio.run(plugin.get_keyboard_wallpaper_data(wid))
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["mime"], "image/png")
            self.assertEqual(base64.b64decode(payload["base64"]), _TINY_PNG)

            bad_payload = asyncio.run(plugin.get_keyboard_wallpaper_data("../state.json"))
            self.assertFalse(bad_payload["ok"])

            st3 = asyncio.run(plugin.remove_keyboard_wallpaper(wid))
            self.assertEqual(st3["appearance"]["wallpaperId"], "")
            self.assertEqual(len(st3["appearance"]["wallpapers"]), 0)

    def test_native_core_swipe_scale_translation_and_preview_non_recording(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp) / "kb"
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=tmp_path)
            try:
                paths = KBPaths.resolve(tmp_path)
                save_state(paths, {"swipeTraceRecordingEnabled": True, "enabledBundles": ["swipe-en-lexicon"]})
                en_dir = paths.bundles_dir / "swipe-en-lexicon"
                en_dir.mkdir(parents=True, exist_ok=True)
                (en_dir / "en.json").write_text(
                    json.dumps(
                        {
                            "version": "v1",
                            "entries": [
                                ["floating", 980],
                                ["keyboard", 1000],
                                ["wallpaper", 920],
                                ["hello", 1000],
                            ],
                        }
                    ),
                    encoding="utf-8",
                )
                base_keys, centers = steam_deck_osk_keys()
                en_base_trace = _make_word_trace(centers, "floating")

                for sx, sy, tx, ty, gap in (
                    (1.0, 1.0, 0.0, 0.0, 0.0),
                    (0.55, 0.55, 220.0, -190.0, 0.0),
                    (0.68, 0.94, 150.0, -120.0, 10.0),
                ):
                    t_keys = []
                    for k in base_keys:
                        cx = (k["x"] + 0.5 * k["width"]) * sx + tx
                        cy = (k["y"] + 0.5 * k["height"]) * sy + ty
                        kw = max(8.0, k["width"] * sx - gap)
                        kh = max(8.0, k["height"] * sy - gap)
                        t_keys.append({"key": k["key"], "x": cx - 0.5 * kw, "y": cy - 0.5 * kh, "width": kw, "height": kh})
                    warped_trace = {
                        "mode": "touch",
                        "points": {
                            "touch": [
                                {"x": p["x"] * sx + tx, "y": p["y"] * sy + ty, "t": p["t"], "seg": p["seg"]}
                                for p in en_base_trace["points"]["touch"]
                            ]
                        },
                    }
                    res = asyncio.run(plugin.preview_swipe_decode("en", warped_trace, t_keys))
                    self.assertTrue(res["ok"], res)
                    self.assertEqual(res["via"], "ipc")
                    self.assertEqual(res["word"], "floating")

                # preview_swipe_decode never writes to swipe_traces_file
                self.assertFalse(paths.swipe_traces_file.exists())
            finally:
                asyncio.run(plugin._unload())

    def test_cursor_domain_promotion_and_legacy_voice_key_migration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb"
            paths = KBPaths.resolve(data_dir)
            # Simulate legacy pre-v2.8 state.json where spaceCursorEnabled lived inside voice
            save_state(paths, {"voice": {"enabled": True, "spaceCursorEnabled": False}})
            raw0 = json.loads(paths.state_file.read_text(encoding="utf-8"))
            raw0.pop("cursor", None)
            paths.state_file.write_text(json.dumps(raw0), encoding="utf-8")

            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            st0 = asyncio.run(plugin.get_state())
            self.assertFalse(st0["cursor"]["spaceCursorEnabled"])
            self.assertNotIn("spaceCursorEnabled", st0["voice"])

            st1 = asyncio.run(plugin.set_cursor_config({"spaceCursorEnabled": True}))
            self.assertTrue(st1["cursor"]["spaceCursorEnabled"])
            persisted = load_state(paths)
            self.assertEqual(persisted["cursor"], {"spaceCursorEnabled": True})
            self.assertNotIn("spaceCursorEnabled", persisted.get("voice", {}))

    def test_lan_input_qr_session_rpc_and_live_http_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb"
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            try:
                st0 = asyncio.run(plugin.lan_input_status())
                self.assertFalse(st0["active"])

                st1 = asyncio.run(plugin.lan_input_start(180, "zh-cn", True))
                self.assertTrue(st1["ok"], st1)
                self.assertTrue(st1["active"])
                url = st1["url"]
                self.assertTrue(url.startswith("http://127.0.0.1:"))

                html = urllib.request.urlopen(url, timeout=3).read().decode("utf-8")
                self.assertIn("Steam Deck 协同输入", html)
                self.assertIn('data-rkey="Enter"', html)

                act_req = urllib.request.Request(
                    url + "/act",
                    data=json.dumps({"op": "delta", "bs": 0, "text": "测试", "sensitive": False}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                act_res = json.loads(urllib.request.urlopen(act_req, timeout=3).read().decode("utf-8"))
                self.assertTrue(act_res["ok"])

                st2 = asyncio.run(plugin.lan_input_status())
                self.assertTrue(st2["peerConnected"])
                self.assertEqual(st2["opsCount"], 1)

                st3 = asyncio.run(plugin.lan_input_stop())
                self.assertFalse(st3["active"])
            finally:
                asyncio.run(plugin._unload())

    def test_trackpad_direct_config_persistence_and_clamping(self) -> None:
        from keyboard_buddy.appearance import normalize_appearance_config

        cfg_default = normalize_appearance_config({})
        self.assertTrue(cfg_default["trackpadDirectEnabled"])
        self.assertAlmostEqual(cfg_default["trackpadScaleX"], 1.65, places=2)
        self.assertAlmostEqual(cfg_default["trackpadScaleY"], 1.55, places=2)
        self.assertAlmostEqual(cfg_default["trackpadThumbBias"], 0.06, places=2)

        cfg_clamped = normalize_appearance_config(
            {
                "trackpadDirectEnabled": True,
                "trackpadScaleX": 9.9,
                "trackpadScaleY": 0.2,
                "trackpadThumbBias": -0.9,
            }
        )
        self.assertTrue(cfg_clamped["trackpadDirectEnabled"])
        self.assertAlmostEqual(cfg_clamped["trackpadScaleX"], 2.40, places=2)
        self.assertAlmostEqual(cfg_clamped["trackpadScaleY"], 1.00, places=2)
        self.assertAlmostEqual(cfg_clamped["trackpadThumbBias"], -0.18, places=2)

    def test_neptune_trigger_hid_parser_and_schmitt_half_pull_hysteresis(self) -> None:
        import struct
        from keyboard_buddy.appearance import normalize_appearance_config
        from keyboard_buddy.trigger_monitor import TriggerSchmittState, parse_neptune_triggers

        cfg = normalize_appearance_config({"trackpadTriggerSoftPullPct": 5})
        self.assertEqual(cfg["trackpadTriggerSoftPullPct"], 15)
        cfg_def = normalize_appearance_config({})
        self.assertEqual(cfg_def["trackpadTriggerSoftPullPct"], 35)

        pkt = bytearray(64)
        pkt[0] = 0x01
        pkt[2] = 0x09
        pkt[3] = 0x40
        struct.pack_into("<HH", pkt, 44, 4200, 12100)
        parsed = parse_neptune_triggers(bytes(pkt))
        self.assertEqual(parsed, (4200, 12100))

        bad_pkt = bytearray(pkt)
        bad_pkt[2] = 0x04
        self.assertIsNone(parse_neptune_triggers(bytes(bad_pkt)))

        schmitt = TriggerSchmittState(35)
        self.assertEqual(schmitt.update(0, 9000), [])
        self.assertEqual(schmitt.update(0, 11600), [("right", True)])
        self.assertEqual(schmitt.update(0, 8200), [])
        self.assertEqual(schmitt.update(0, 7400), [("right", False)])

        self.assertEqual(schmitt.update(13000, 0), [("left", True)])
        self.assertEqual(schmitt.set_threshold_pct(95), [("left", False)])
        self.assertFalse(schmitt.enabled)


if __name__ == "__main__":
    unittest.main()
