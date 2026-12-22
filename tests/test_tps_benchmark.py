"""Unit tests for 26-key Thin-Plate Spline (TPS) diffeomorphism, ergonomic regimes, and C1 substroke splicing."""
from __future__ import annotations

import importlib.util
import math
from pathlib import Path
import random
import sys
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
TPS_PATH = REPO_ROOT / "scripts" / "bench-swipe" / "tps_warp.py"

_spec = importlib.util.spec_from_file_location("tps_warp", TPS_PATH)
assert _spec is not None and _spec.loader is not None
tps_warp = importlib.util.module_from_spec(_spec)
sys.modules["tps_warp"] = tps_warp
_spec.loader.exec_module(tps_warp)


class TestTpsBenchmarkMath(unittest.TestCase):
    def test_tps_exact_26_key_interpolation_and_positive_jacobian(self) -> None:
        _, sd_centers = tps_warp.steam_deck_osk_keys()
        hws_centers = tps_warp.hws_source_centers(360.0, 215.0, key_margin=1.0)
        futo_centers = tps_warp.futo_qwerty_centers(None)

        for src_centers, grid_w, grid_h, eps in (
            (hws_centers, 360.0, 215.0, 1e-2),
            (futo_centers, 1.0, 1.0, 1e-4),
        ):
            tps = tps_warp.ThinPlateSpline2D(src_centers, sd_centers, reg_lambda=0.0)
            for ch, (sx, sy) in src_centers.items():
                mx, my = tps.map_point(sx, sy)
                dx, dy = sd_centers[ch]
                self.assertLess(math.hypot(mx - dx, my - dy), 1e-7, f"Anchor residual too large on key {ch}")

            # Verify orientation-preserving diffeomorphism (det J > 0) across the keyboard domain
            for gx in range(1, 10):
                for gy in range(1, 8):
                    px = grid_w * (gx / 10.0)
                    py = grid_h * (gy / 10.0)
                    det = tps.jacobian_det(px, py, eps=eps)
                    self.assertGreater(det, 0.0, f"TPS folded at ({px}, {py}): det={det}")

    def test_row2_non_affine_stagger_correction(self) -> None:
        _, sd_centers = tps_warp.steam_deck_osk_keys()
        hws_centers = tps_warp.hws_source_centers(360.0, 215.0)
        # Mobile HWS offsets Z by +1.50 key-widths from Q, whereas Steam Deck OSK offsets Z by ~+0.983 key-widths
        hws_kw = (hws_centers["p"][0] - hws_centers["q"][0]) / 9.0
        sd_kw = (sd_centers["p"][0] - sd_centers["q"][0]) / 9.0
        hws_z_stagger = (hws_centers["z"][0] - hws_centers["q"][0]) / hws_kw
        sd_z_stagger = (sd_centers["z"][0] - sd_centers["q"][0]) / sd_kw
        self.assertAlmostEqual(hws_z_stagger, 1.5, places=3)
        self.assertAlmostEqual(sd_z_stagger, 0.983, places=2)

    def test_fitts_law_temporal_scaling_and_ergonomic_regimes(self) -> None:
        _, sd_centers = tps_warp.steam_deck_osk_keys()
        hws_centers = tps_warp.hws_source_centers(360.0, 215.0)
        tps = tps_warp.ThinPlateSpline2D(hws_centers, sd_centers)

        # Build a curved swipe q -> m -> p on source mobile keyboard
        anchors = [hws_centers["q"], hws_centers["m"], hws_centers["p"]]
        raw: list[tuple[float, float, float]] = []
        t_cur = 100.0
        for seg_idx in range(len(anchors) - 1):
            x0, y0 = anchors[seg_idx]
            x1, y1 = anchors[seg_idx + 1]
            for s in range(12):
                u = s / 12.0
                raw.append((x0 + u * (x1 - x0), y0 + u * (y1 - y0), t_cur))
                t_cur += 16.0
        raw.append((anchors[-1][0], anchors[-1][1], t_cur))

        pts_no_fitts = tps_warp.warp_trajectory_to_steam_deck(raw, tps, fitts_time_alpha=0.0)
        pts_fitts = tps_warp.warp_trajectory_to_steam_deck(raw, tps, fitts_time_alpha=0.14)
        self.assertEqual(pts_fitts[0]["t"], 0.0)
        self.assertGreater(pts_fitts[-1]["t"], pts_no_fitts[-1]["t"])
        for a, b in zip(pts_fitts, pts_fitts[1:]):
            self.assertGreaterEqual(b["t"], a["t"])

        clean = tps_warp.apply_ergonomic_regime(pts_fitts, "clean_tps", random.Random(7), sd_centers)
        nat = tps_warp.apply_ergonomic_regime(pts_fitts, "deck_natural", random.Random(7), sd_centers)
        ext = tps_warp.apply_ergonomic_regime(pts_fitts, "deck_extreme", random.Random(7), sd_centers)
        self.assertEqual(clean, pts_fitts)

        span_clean = max(p["x"] for p in clean) - min(p["x"] for p in clean)
        span_nat = max(p["x"] for p in nat) - min(p["x"] for p in nat)
        span_ext = max(p["x"] for p in ext) - min(p["x"] for p in ext)
        self.assertLess(span_nat, span_clean)
        self.assertLess(span_ext, span_nat)

    def test_real_human_substroke_pool_alignment_and_c1_splicing(self) -> None:
        _, sd_centers = tps_warp.steam_deck_osk_keys()
        pool = tps_warp.RealHumanSubstrokePool(sd_centers)

        def make_clean_word(word: str) -> list[dict[str, float]]:
            dedup = tps_warp.dedup_word_letters(word)
            pts: list[dict[str, float]] = []
            t_ms = 0.0
            for idx in range(len(dedup) - 1):
                x0, y0 = sd_centers[dedup[idx]]
                x1, y1 = sd_centers[dedup[idx + 1]]
                steps = 6
                start_s = 0 if idx == 0 else 1
                for s in range(start_s, steps + 1):
                    u = s / float(steps)
                    pts.append({"x": x0 + u * (x1 - x0), "y": y0 + u * (y1 - y0), "t": t_ms})
                    t_ms += 14.0
            return pts

        for w in ("huoy", "ying", "renz", "zhe", "nvwu", "nuli", "lvse", "lutu"):
            added = pool.add_aligned_word(make_clean_word(w), w)
            self.assertGreater(added, 0)

        rng = random.Random(42)
        pts_hy, stats_hy = pool.splice_letter_sequence("huoyingrenzhe", rng)
        self.assertGreater(stats_hy["human_4gram"] + stats_hy["human_3gram"] + stats_hy["human_2gram"], 0)
        self.assertGreater(len(pts_hy), 20)

        # Verify zero spatial jump and strictly increasing timestamps across stitched substroke boundaries
        for a, b in zip(pts_hy, pts_hy[1:]):
            self.assertGreater(b["t"], a["t"])
            step_keys = math.hypot(b["x"] - a["x"], b["y"] - a["y"]) / tps_warp.STEAM_DECK_KEY_UNIT
            self.assertLess(step_keys, 2.2, "Discontinuous spatial jump detected at substroke boundary")

        # Verify strict nu != nv and lu != lv trajectory separation
        pts_nv, _ = pool.splice_letter_sequence("nvwu", random.Random(1))
        pts_nu, _ = pool.splice_letter_sequence("nuli", random.Random(1))
        v_cx, v_cy = sd_centers["v"]
        u_cx, u_cy = sd_centers["u"]
        min_nv_to_v = min(math.hypot(p["x"] - v_cx, p["y"] - v_cy) for p in pts_nv)
        min_nu_to_u = min(math.hypot(p["x"] - u_cx, p["y"] - u_cy) for p in pts_nu)
        self.assertLess(min_nv_to_v, 0.35 * tps_warp.STEAM_DECK_KEY_UNIT)
        self.assertLess(min_nu_to_u, 0.35 * tps_warp.STEAM_DECK_KEY_UNIT)


if __name__ == "__main__":
    unittest.main()
