from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
sys.path.insert(0, str(REPO_ROOT / "scripts" / "bench-swipe"))

from keyboard_buddy.paths import KBPaths, save_state
from keyboard_buddy.plugin import Plugin
from keyboard_buddy.swipe_decoder import SwipeDecoder, canonicalize_trace_and_keys
from keyboard_buddy.swipe_trace_recorder import record_swipe_trace
from tps_warp import steam_deck_osk_keys


_TINY_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC"
)


class TestAppearanceAndScaleInvariance(unittest.TestCase):
    def test_wallpaper_import_validation_and_rpc_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=tmp_path / "kb")

            st0 = asyncio.run(plugin.get_state())
            self.assertIn("appearance", st0)
            self.assertFalse(st0["appearance"]["floating"])
            self.assertEqual(st0["appearance"]["themeId"], "native-compat")

            # Patch floating, scale, anchor, custom hex, clamping out-of-range values safely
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

            # Reject disguised non-image file
            bad_file = tmp_path / "fake.png"
            bad_file.write_bytes(b"not-a-real-image-header-1234567890")
            with self.assertRaises(ValueError):
                asyncio.run(plugin.import_keyboard_wallpaper(str(bad_file)))

            # Import valid PNG wallpaper
            good_png = tmp_path / "deck-bg.png"
            good_png.write_bytes(_TINY_PNG)
            st2 = asyncio.run(plugin.import_keyboard_wallpaper(str(good_png)))
            wid = st2["appearance"]["wallpaperId"]
            self.assertTrue(wid.startswith("wp-") and wid.endswith(".png"))
            self.assertEqual(len(st2["appearance"]["wallpapers"]), 1)

            # Read wallpaper bytes via RPC and reject path traversal
            payload = asyncio.run(plugin.get_keyboard_wallpaper_data(wid))
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["mime"], "image/png")
            self.assertEqual(base64.b64decode(payload["base64"]), _TINY_PNG)

            bad_payload = asyncio.run(plugin.get_keyboard_wallpaper_data("../state.json"))
            self.assertFalse(bad_payload["ok"])

            # Remove wallpaper clears active wallpaperId cleanly
            st3 = asyncio.run(plugin.remove_keyboard_wallpaper(wid))
            self.assertEqual(st3["appearance"]["wallpaperId"], "")
            self.assertEqual(len(st3["appearance"]["wallpapers"]), 0)

    def test_swipe_scale_translation_anisotropic_and_gap_invariance(self) -> None:
        dec = SwipeDecoder()
        dec.set_english_lexicon(
            "v1",
            [("floating", 980), ("keyboard", 1000), ("wallpaper", 920), ("steam", 960)],
        )
        base_keys, centers = steam_deck_osk_keys()

        # Build Mandarin "nihao" trajectory + English "floating" trajectory
        def make_word_trace(word: str) -> dict:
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

        en_base_trace = make_word_trace("floating")
        zh_base_trace = make_word_trace("nihao")

        en_ref = dec.decode_english(en_base_trace, base_keys, top_k=4)
        zh_ref = dec.decode_pinyin(zh_base_trace, base_keys, top_k=4)
        self.assertEqual(en_ref[0].text, "floating")
        self.assertEqual(zh_ref[0].text.replace("'", ""), "nihao")

        transforms = [
            (0.55, 0.55, 220.0, -190.0, 0.0),
            (0.75, 0.75, 40.0, 42.0, 8.0),
            (1.15, 1.15, -24.0, 12.0, 4.0),
            (0.68, 0.94, 150.0, -120.0, 12.0),
        ]
        for sx, sy, tx, ty, gap in transforms:
            t_keys = []
            for k in base_keys:
                cx = (k["x"] + 0.5 * k["width"]) * sx + tx
                cy = (k["y"] + 0.5 * k["height"]) * sy + ty
                kw = max(8.0, k["width"] * sx - gap)
                kh = max(8.0, k["height"] * sy - gap)
                t_keys.append({"key": k["key"], "x": cx - 0.5 * kw, "y": cy - 0.5 * kh, "width": kw, "height": kh})

            def warp_trace(tr: dict) -> dict:
                return {
                    "mode": "touch",
                    "points": {
                        "touch": [
                            {"x": p["x"] * sx + tx, "y": p["y"] * sy + ty, "t": p["t"], "seg": p["seg"]}
                            for p in tr["points"]["touch"]
                        ]
                    },
                }

            en_out = dec.decode_english(warp_trace(en_base_trace), t_keys, top_k=4)
            zh_out = dec.decode_pinyin(warp_trace(zh_base_trace), t_keys, top_k=4)
            self.assertEqual(en_out[0].text, "floating")
            self.assertAlmostEqual(en_out[0].cost, en_ref[0].cost, places=3)
            self.assertEqual(zh_out[0].text, zh_ref[0].text)
            self.assertAlmostEqual(zh_out[0].cost, zh_ref[0].cost, places=3)

    def test_trace_recorder_normalizes_resized_floating_keyboard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = KBPaths.resolve(Path(tmp) / "kb")
            save_state(paths, {"swipeTraceRecordingEnabled": True})
            base_keys, centers = steam_deck_osk_keys()
            qx, qy = centers["q"]
            wx, wy = centers["w"]
            sx, sy, tx, ty = 0.65, 0.65, 160.0, 48.0
            scaled_keys = [
                {
                    "key": k["key"],
                    "x": (k["x"] * sx) + tx + 3.0,
                    "y": (k["y"] * sy) + ty + 3.0,
                    "width": k["width"] * sx - 6.0,
                    "height": k["height"] * sy - 6.0,
                }
                for k in base_keys
            ]
            scaled_trace = {
                "mode": "touch",
                "points": {
                    "touch": [
                        {"x": qx * sx + tx, "y": qy * sy + ty, "t": 100, "seg": 0},
                        {"x": wx * sx + tx, "y": wy * sy + ty, "t": 160, "seg": 0},
                    ]
                },
            }
            tid = record_swipe_trace(paths, language="pinyin", trace=scaled_trace, keys=scaled_keys, candidates=["去玩"])
            self.assertIsNotNone(tid)
            rec = json.loads(paths.swipe_traces_file.read_text(encoding="utf-8").splitlines()[0])
            self.assertAlmostEqual(rec["live_scale_xy"][0], 0.65, places=2)
            # Recorded points[0] and points[1] remain separated by exact 1.0 canonical key pitch!
            dx_norm = rec["points"][1]["x"] - rec["points"][0]["x"]
            self.assertAlmostEqual(dx_norm, 1.0, places=3)

    def test_preview_swipe_decode_returns_words_without_recording_trace(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp) / "kb"
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=tmp_path)
            paths = KBPaths.resolve(tmp_path)
            save_state(paths, {"swipeTraceRecordingEnabled": True, "enabledBundles": ["swipe-en-lexicon"]})
            en_dir = paths.bundles_dir / "swipe-en-lexicon"
            en_dir.mkdir(parents=True, exist_ok=True)
            (en_dir / "en.json").write_text(
                json.dumps({"version": "v1", "entries": [["hello", 1000], ["steam", 980], ["keyboard", 960]]}),
                encoding="utf-8",
            )
            base_keys, centers = steam_deck_osk_keys()
            pts = []
            t = 100.0
            word = "hello"
            for i in range(len(word) - 1):
                ax, ay = centers[word[i]]
                bx, by = centers[word[i + 1]]
                for s in range(10):
                    r = s / 10.0
                    pts.append({"x": ax + r * (bx - ax), "y": ay + r * (by - ay), "t": t, "seg": 0})
                    t += 12.0
            ex, ey = centers[word[-1]]
            pts.append({"x": ex, "y": ey, "t": t, "seg": 0})
            res = asyncio.run(
                plugin.preview_swipe_decode(
                    "en",
                    {"mode": "touch", "sensitive": True, "points": {"touch": pts}},
                    base_keys,
                )
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["word"], "hello")
            self.assertEqual(res["candidates"][0], "hello")
            self.assertFalse(paths.swipe_traces_file.exists())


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

        # Reject non-0x09 packets
        bad_pkt = bytearray(pkt)
        bad_pkt[2] = 0x04
        self.assertIsNone(parse_neptune_triggers(bytes(bad_pkt)))

        schmitt = TriggerSchmittState(35)  # ON >= 11468 (35%), OFF <= 7536 (23%)
        self.assertEqual(schmitt.update(0, 9000), [])  # 27% < 35%: not engaged yet
        self.assertEqual(schmitt.update(0, 11600), [("right", True)])  # 35.4% half-pull engages!
        self.assertEqual(schmitt.update(0, 8200), [])  # 25% > 23% hysteresis holds steady without bounce!
        self.assertEqual(schmitt.update(0, 7400), [("right", False)])  # 22.5% <= 23% cleanly releases!

        # Raising threshold >= 92% while held disables soft-pull and emits clean release edge
        self.assertEqual(schmitt.update(13000, 0), [("left", True)])
        self.assertEqual(schmitt.set_threshold_pct(95), [("left", False)])
        self.assertFalse(schmitt.enabled)

if __name__ == "__main__":
    unittest.main()
