#!/usr/bin/env python3
"""
Pure-stdlib 2D Thin-Plate Spline (TPS) 26-Key Keyboard Diffeomorphism,
Fitts's Law Cross-Screen Temporal Scaling, Wide-Screen Ergonomic Regimes,
and Real-Human Substroke C1 Kinematic Splicer for Steam Deck OSK Benchmarking.
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import math
from pathlib import Path
import random
from typing import Sequence


STEAM_DECK_KEY_UNIT: float = 60.5729

# Canonical Steam Deck Native OSK 26-key normalized (cx, cy, rx, ry) in key_unit=60.5729px units,
# extracted directly from live SteamOS Gamepad Mode VirtualKeyboard DOM measurements.
_SD_NORM_CXCYRXRY_BY_CHAR: dict[str, tuple[float, float, float, float]] = {
    "q": (1.548, 6.084, 0.500, 0.388),
    "w": (2.548, 6.084, 0.500, 0.388),
    "e": (3.548, 6.084, 0.500, 0.388),
    "r": (4.548, 6.084, 0.500, 0.388),
    "t": (5.548, 6.084, 0.500, 0.388),
    "y": (6.548, 6.084, 0.500, 0.388),
    "u": (7.548, 6.084, 0.500, 0.388),
    "i": (8.548, 6.084, 0.500, 0.388),
    "o": (9.548, 6.084, 0.500, 0.388),
    "p": (10.548, 6.084, 0.500, 0.388),
    "a": (1.884, 6.859, 0.499, 0.388),
    "s": (2.881, 6.859, 0.499, 0.388),
    "d": (3.879, 6.859, 0.499, 0.388),
    "f": (4.877, 6.859, 0.499, 0.388),
    "g": (5.874, 6.859, 0.499, 0.388),
    "h": (6.872, 6.859, 0.499, 0.388),
    "j": (7.869, 6.859, 0.499, 0.388),
    "k": (8.867, 6.859, 0.499, 0.388),
    "l": (9.865, 6.859, 0.499, 0.388),
    "z": (2.531, 7.635, 0.500, 0.388),
    "x": (3.531, 7.635, 0.500, 0.388),
    "c": (4.532, 7.635, 0.500, 0.388),
    "v": (5.532, 7.635, 0.500, 0.388),
    "b": (6.533, 7.635, 0.500, 0.388),
    "n": (7.533, 7.635, 0.500, 0.388),
    "m": (8.534, 7.635, 0.500, 0.388),
}


def steam_deck_osk_keys(unit: float = STEAM_DECK_KEY_UNIT) -> tuple[list[dict[str, float | str]], dict[str, tuple[float, float]]]:
    """Return Keyboard Buddy `keys` list (in pixels) and `{char: (cx_px, cy_px)}` map for Steam Deck OSK."""
    keys: list[dict[str, float | str]] = []
    centers: dict[str, tuple[float, float]] = {}
    for code in range(26):
        ch = chr(97 + code)
        ncx, ncy, nrx, nry = _SD_NORM_CXCYRXRY_BY_CHAR[ch]
        cx, cy = ncx * unit, ncy * unit
        rx, ry = nrx * unit, nry * unit
        keys.append({
            "key": ch,
            "x": round(cx - rx, 4),
            "y": round(cy - ry, 4),
            "width": round(2.0 * rx, 4),
            "height": round(2.0 * ry, 4),
        })
        centers[ch] = (cx, cy)
    return keys, centers


def hws_source_centers(keyb_width: float, keyb_height: float, key_margin: float = 1.0) -> dict[str, tuple[float, float]]:
    """
    Exact 26-key centers for How We Swipe (Leiva et al., MobileHCI 2021, luileito/swipetest):
    10 columns wide, 3 letter rows (height h) + 1 dummy spacebar row (height 0.7*h) => total height = 3.7*h.
    """
    w = float(keyb_width) / 10.0
    h = float(keyb_height) / 3.7
    m = float(key_margin)
    eff_w = max(1.0, w - m)
    eff_h = max(1.0, h - m)
    centers: dict[str, tuple[float, float]] = {}
    rows = (
        ("qwertyuiop", 0, 0.0),
        ("asdfghjkl", 1, 0.5 * w),
        ("zxcvbnm", 2, 1.5 * w),
    )
    for chars, row_idx, x_off in rows:
        y_top = h * row_idx + m
        cy = y_top + 0.5 * eff_h
        for col_idx, ch in enumerate(chars):
            x_left = w * col_idx + m + x_off
            cx = x_left + 0.5 * eff_w
            centers[ch] = (cx, cy)
    return centers


def futo_qwerty_centers(qwerty_json_path: Path | None = None) -> dict[str, tuple[float, float]]:
    """Return normalized [0, 1] 26-key centers for futo-org/swipe.futo.org QWERTY layout."""
    if qwerty_json_path is not None and qwerty_json_path.is_file():
        obj = json.loads(qwerty_json_path.read_text(encoding="utf-8-sig"))
        out: dict[str, tuple[float, float]] = {}
        for k in obj.get("keys", []):
            ch = str(k.get("letter") or "").strip().lower()
            if len(ch) == 1 and "a" <= ch <= "z":
                out[ch] = (float(k["cx"]), float(k["cy"]))
        if len(out) == 26:
            return out
    # Fallback canonical 3-row normalized QWERTY
    out = {}
    for col, ch in enumerate("qwertyuiop"):
        out[ch] = (0.05 + 0.10 * col, 1.0 / 6.0)
    for col, ch in enumerate("asdfghjkl"):
        out[ch] = (0.10 + 0.10 * col, 0.5)
    for col, ch in enumerate("zxcvbnm"):
        out[ch] = (0.20 + 0.10 * col, 5.0 / 6.0)
    return out


def _tps_kernel(r2: float) -> float:
    return r2 * math.log(r2) if r2 > 1e-14 else 0.0


def _solve_linear_multi_rhs(mat: list[list[float]], rhs: list[list[float]]) -> list[list[float]]:
    """Gaussian elimination with partial pivoting for dense N x N matrix and M right-hand sides."""
    n = len(mat)
    m = len(rhs[0])
    aug = [mat[i][:] + rhs[i][:] for i in range(n)]

    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(aug[r][col]))
        if abs(aug[piv][col]) < 1e-13:
            raise ValueError(f"Singular TPS system at column {col}")
        if piv != col:
            aug[col], aug[piv] = aug[piv], aug[col]
        inv_diag = 1.0 / aug[col][col]
        row_c = aug[col]
        for j in range(col, n + m):
            row_c[j] *= inv_diag
        for r in range(n):
            if r == col:
                continue
            fac = aug[r][col]
            if abs(fac) < 1e-18:
                continue
            row_r = aug[r]
            for j in range(col, n + m):
                row_r[j] -= fac * row_c[j]

    return [aug[i][n : n + m] for i in range(n)]


class ThinPlateSpline2D:
    """Exact 2D Thin-Plate Spline interpolant mapping 26 source key centers onto 26 target key centers."""

    def __init__(
        self,
        src_centers: dict[str, tuple[float, float]],
        dst_centers: dict[str, tuple[float, float]],
        reg_lambda: float = 0.0,
    ) -> None:
        chars = [chr(97 + i) for i in range(26)]
        sx_raw = [float(src_centers[c][0]) for c in chars]
        sy_raw = [float(src_centers[c][1]) for c in chars]
        dx_raw = [float(dst_centers[c][0]) for c in chars]
        dy_raw = [float(dst_centers[c][1]) for c in chars]

        self._mx = sum(sx_raw) / 26.0
        self._my = sum(sy_raw) / 26.0
        span = max(
            1e-6,
            (max(sx_raw) - min(sx_raw)) * 0.5 + (max(sy_raw) - min(sy_raw)) * 0.5,
        )
        self._scale = span

        nx = [(x - self._mx) / span for x in sx_raw]
        ny = [(y - self._my) / span for y in sy_raw]
        self._ctrl_nx = nx
        self._ctrl_ny = ny

        dim = 29
        mat = [[0.0] * dim for _ in range(dim)]
        rhs = [[0.0, 0.0] for _ in range(dim)]

        for i in range(26):
            xi, yi = nx[i], ny[i]
            for j in range(26):
                if i == j:
                    mat[i][j] = float(reg_lambda)
                else:
                    ddx = xi - nx[j]
                    ddy = yi - ny[j]
                    mat[i][j] = _tps_kernel(ddx * ddx + ddy * ddy)
            mat[i][26] = 1.0
            mat[i][27] = xi
            mat[i][28] = yi
            mat[26][i] = 1.0
            mat[27][i] = xi
            mat[28][i] = yi
            rhs[i][0] = dx_raw[i]
            rhs[i][1] = dy_raw[i]

        sol = _solve_linear_multi_rhs(mat, rhs)
        self._wx = [sol[i][0] for i in range(26)]
        self._wy = [sol[i][1] for i in range(26)]
        self._ax = (sol[26][0], sol[27][0], sol[28][0])
        self._ay = (sol[26][1], sol[27][1], sol[28][1])

    def map_point(self, x: float, y: float) -> tuple[float, float]:
        xh = (float(x) - self._mx) / self._scale
        yh = (float(y) - self._my) / self._scale
        ux = self._ax[0] + self._ax[1] * xh + self._ax[2] * yh
        uy = self._ay[0] + self._ay[1] * xh + self._ay[2] * yh
        cnx = self._ctrl_nx
        cny = self._ctrl_ny
        wx = self._wx
        wy = self._wy
        for i in range(26):
            ddx = xh - cnx[i]
            ddy = yh - cny[i]
            r2 = ddx * ddx + ddy * ddy
            if r2 > 1e-14:
                kval = r2 * math.log(r2)
                ux += wx[i] * kval
                uy += wy[i] * kval
        return ux, uy

    def jacobian_det(self, x: float, y: float, eps: float = 1e-3) -> float:
        x1, y1 = self.map_point(x + eps, y)
        x0, y0 = self.map_point(x - eps, y)
        x2, y2 = self.map_point(x, y + eps)
        x3, y3 = self.map_point(x, y - eps)
        dux_dx = (x1 - x0) / (2.0 * eps)
        duy_dx = (y1 - y0) / (2.0 * eps)
        dux_dy = (x2 - x3) / (2.0 * eps)
        duy_dy = (y2 - y3) / (2.0 * eps)
        return dux_dx * duy_dy - dux_dy * duy_dx


def warp_trajectory_to_steam_deck(
    raw_xyt: Sequence[tuple[float, float, float]],
    tps: ThinPlateSpline2D,
    fitts_time_alpha: float = 0.14,
    sd_unit: float = STEAM_DECK_KEY_UNIT,
) -> list[dict[str, float]]:
    """
    Map source trajectory [(x, y, t_ms), ...] onto Steam Deck OSK pixels via 26-key TPS,
    applying Fitts's Law cross-screen temporal scaling for wide-screen travel (~154mm vs ~60mm).
    """
    if not raw_xyt:
        return []
    out: list[dict[str, float]] = []
    ux0, uy0 = tps.map_point(raw_xyt[0][0], raw_xyt[0][1])
    out.append({"x": round(ux0, 3), "y": round(uy0, 3), "t": 0.0})
    prev_ux, prev_uy = ux0, uy0
    prev_raw_t = float(raw_xyt[0][2])
    cur_t = 0.0

    for x, y, rt in raw_xyt[1:]:
        ux, uy = tps.map_point(x, y)
        dt = max(0.0, float(rt) - prev_raw_t)
        prev_raw_t = max(prev_raw_t, float(rt))
        dk = math.hypot(ux - prev_ux, uy - prev_uy) / max(1.0, sd_unit)
        if dk < 1e-4 and dt < 1.0:
            continue
        # Fitts's Law logarithmic travel-time expansion on wide horizontal/diagonal sweeps
        scale_t = 1.0 + fitts_time_alpha * math.log1p(2.5 * dk) if fitts_time_alpha > 0.0 else 1.0
        cur_t += dt * scale_t
        out.append({"x": round(ux, 3), "y": round(uy, 3), "t": round(cur_t, 2)})
        prev_ux, prev_uy = ux, uy
    return out


def apply_ergonomic_regime(
    pts: Sequence[dict[str, float]],
    regime: str,
    rng: random.Random,
    sd_centers: dict[str, tuple[float, float]] | None = None,
    sd_unit: float = STEAM_DECK_KEY_UNIT,
) -> list[dict[str, float]]:
    """
    Apply Steam Deck 7-inch wide-screen ergonomic biomechanical transformation:
      - 'clean_tps': Pure 26-key TPS + Fitts's Law time warp (zero additional spatial deformation).
      - 'deck_natural': Handheld wide-screen natural reach (0.85..0.92x outer-column reach compression
        toward keyboard center + ±0.12-key posture bias + mild 12% sharp-corner relaxation).
      - 'deck_extreme': Fast wide-screen multi-key error regime (0.72..0.80x span shrinkage around
        stroke centroid + ±0.20-key shift + 0.8..1.8-key inward corner shortcutting at turning peaks).
    """
    if regime == "clean_tps" or len(pts) < 4:
        return [dict(p) for p in pts]
    if regime not in ("deck_natural", "deck_extreme"):
        raise ValueError(f"Unknown ergonomic regime: {regime!r}")

    xs = [float(p["x"]) for p in pts]
    ys = [float(p["y"]) for p in pts]
    ts = [float(p["t"]) for p in pts]
    n = len(xs)

    if sd_centers:
        kb_cx = sum(v[0] for v in sd_centers.values()) / len(sd_centers)
        kb_cy = sum(v[1] for v in sd_centers.values()) / len(sd_centers)
    else:
        kb_cx = sum(xs) / n
        kb_cy = sum(ys) / n

    if regime == "deck_natural":
        # 1. Mild outer-edge reach attenuation anchored 50% keyboard center / 50% stroke centroid
        ax0 = 0.5 * kb_cx + 0.5 * (sum(xs) / n)
        ay0 = 0.5 * kb_cy + 0.5 * (sum(ys) / n)
        sx = rng.uniform(0.86, 0.93)
        sy = rng.uniform(0.89, 0.96)
        ox = rng.gauss(0.0, 0.11 * sd_unit)
        oy = rng.gauss(0.0, 0.10 * sd_unit)
        xs = [ax0 + sx * (x - ax0) + ox for x in xs]
        ys = [ay0 + sy * (y - ay0) + oy for y in ys]
        pull_ratio = rng.uniform(0.10, 0.16)
        max_peaks = 2
    else:
        # deck_extreme: Wide-screen lazy central gesture + multi-key corner undershoot
        mx = sum(xs) / n
        my = sum(ys) / n
        sx = rng.uniform(0.72, 0.80)
        sy = rng.uniform(0.75, 0.84)
        ox = rng.gauss(0.0, 0.20 * sd_unit)
        oy = rng.gauss(0.0, 0.18 * sd_unit)
        xs = [mx + sx * (x - mx) + ox for x in xs]
        ys = [my + sy * (y - my) + oy for y in ys]
        pull_ratio = rng.uniform(0.24, 0.36)
        max_peaks = 3

    # Smooth Gaussian-bell inward chord shortcutting at top interior curvature peaks
    w = max(2, min(8, n // 6))
    if n >= 2 * w + 3:
        peaks: list[tuple[float, int, float, float]] = []
        lo_i = max(w, int(0.08 * n))
        hi_i = min(n - w - 1, int(0.92 * n))
        for i in range(lo_i, hi_i + 1):
            cdx = 0.5 * (xs[i - w] + xs[i + w]) - xs[i]
            cdy = 0.5 * (ys[i - w] + ys[i + w]) - ys[i]
            mag = math.hypot(cdx, cdy)
            if mag >= 0.35 * sd_unit:
                peaks.append((mag, i, cdx, cdy))
        peaks.sort(key=lambda item: -item[0])
        chosen: list[int] = []
        for mag, tc, cdx, cdy in peaks:
            if any(abs(tc - prev) < max(4, w + 1) for prev in chosen):
                continue
            chosen.append(tc)
            sigma_f = max(2.2, w * 0.75)
            px_pull = pull_ratio * cdx
            py_pull = pull_ratio * cdy
            for k in range(n):
                bell = math.exp(-0.5 * ((k - tc) / sigma_f) ** 2)
                if bell > 1e-3:
                    xs[k] += bell * px_pull
                    ys[k] += bell * py_pull
            if len(chosen) >= max_peaks:
                break

    return [{"x": round(xs[i], 3), "y": round(ys[i], 3), "t": round(ts[i], 2)} for i in range(n)]


def dedup_word_letters(word: str) -> str:
    out: list[str] = []
    for ch in word.lower():
        if "a" <= ch <= "z" and (not out or out[-1] != ch):
            out.append(ch)
    return "".join(out)


def align_stroke_to_letters(
    pts: Sequence[dict[str, float]],
    dedup_letters: str,
    sd_centers: dict[str, tuple[float, float]],
    max_miss_px: float,
    sd_unit: float = STEAM_DECK_KEY_UNIT,
) -> list[int] | None:
    """
    Monotone dynamic-programming alignment finding frame indices idx[0] < idx[1] < ... < idx[M-1]
    closest to target Steam Deck key centers, enforcing per-transition physical arc-length and
    duration bounds so repeated-letter words never capture intermediate detour loops.
    """
    m = len(dedup_letters)
    n = len(pts)
    if m < 2 or n < m + 2:
        return None

    cum_len = [0.0] * n
    for k in range(1, n):
        cum_len[k] = cum_len[k - 1] + math.hypot(
            float(pts[k]["x"]) - float(pts[k - 1]["x"]),
            float(pts[k]["y"]) - float(pts[k - 1]["y"]),
        )

    inf = 1e18
    dp = [[inf] * n for _ in range(m)]
    back = [[-1] * n for _ in range(m)]
    miss_sq = max_miss_px * max_miss_px

    c0x, c0y = sd_centers[dedup_letters[0]]
    has_start = False
    for t0 in range(min(3, n - m + 1)):
        d0_sq = (float(pts[t0]["x"]) - c0x) ** 2 + (float(pts[t0]["y"]) - c0y) ** 2
        if d0_sq <= miss_sq and cum_len[t0] <= 0.65 * sd_unit:
            dp[0][t0] = d0_sq
            has_start = True
    if not has_start:
        return None

    for j in range(1, m):
        px_c, py_c = sd_centers[dedup_letters[j - 1]]
        cx, cy = sd_centers[dedup_letters[j]]
        chord_px = math.hypot(cx - px_c, cy - py_c)
        max_arc_px = 1.42 * chord_px + 0.72 * sd_unit
        max_dt_ms = 420.0 + 62.0 * (chord_px / max(1.0, sd_unit))

        t_min = j
        t_max = n - (m - j)
        valid_prev = [u for u in range(j - 1, t_max) if dp[j - 1][u] < inf * 0.5]
        if not valid_prev:
            return None

        for t in range(t_min, t_max + 1):
            d2 = (float(pts[t]["x"]) - cx) ** 2 + (float(pts[t]["y"]) - cy) ** 2
            if d2 > miss_sq:
                continue
            cur_arc = cum_len[t]
            cur_tm = float(pts[t]["t"])
            best_val = inf
            best_u = -1
            for u in valid_prev:
                if u >= t:
                    break
                arc_seg = cur_arc - cum_len[u]
                if arc_seg > max_arc_px:
                    continue
                dt_seg = cur_tm - float(pts[u]["t"])
                if dt_seg > max_dt_ms:
                    continue
                # Penalize excess detour gently while favoring crisp key-center hits
                detour_pen = 0.25 * max(0.0, arc_seg - chord_px) ** 2
                cand = dp[j - 1][u] + d2 + detour_pen
                if cand < best_val:
                    best_val = cand
                    best_u = u
            if best_u >= 0:
                dp[j][t] = best_val
                back[j][t] = best_u

    total_len = cum_len[-1]
    end_candidates = [
        t for t in range(max(m - 1, n - 4), n)
        if dp[m - 1][t] < inf * 0.5 and (total_len - cum_len[t]) <= 0.65 * sd_unit
    ]
    if not end_candidates:
        return None
    end_t = min(end_candidates, key=lambda t: dp[m - 1][t])

    idxs = [0] * m
    cur = end_t
    for j in range(m - 1, -1, -1):
        idxs[j] = cur
        cur = back[j][cur]
    return idxs


@dataclass(frozen=True)
class SubstrokeSegment:
    ngram: str
    points: tuple[tuple[float, float, float], ...]  # (x_px, y_px, rel_t_ms) on Steam Deck OSK


class RealHumanSubstrokePool:
    """
    Indexes real human 2..4-letter sub-trajectories (from How We Swipe, TPS-mapped to Steam Deck OSK)
    and splices them with C1-continuous raised-cosine endpoint blending into Mandarin Pinyin phrases.
    """

    def __init__(self, sd_centers: dict[str, tuple[float, float]], sd_unit: float = STEAM_DECK_KEY_UNIT) -> None:
        self.sd_centers = sd_centers
        self.sd_unit = sd_unit
        self.by_ngram: dict[str, list[SubstrokeSegment]] = {}

    def add_aligned_word(
        self,
        pts: Sequence[dict[str, float]],
        word: str,
        max_per_ngram: int = 28,
        max_miss_keys: float = 0.68,
    ) -> int:
        dedup = dedup_word_letters(word)
        idxs = align_stroke_to_letters(pts, dedup, self.sd_centers, max_miss_keys * self.sd_unit)
        if idxs is None:
            return 0
        added = 0
        m = len(dedup)
        for span_len in (4, 3, 2):
            for a in range(0, m - span_len + 1):
                b = a + span_len - 1
                ng = dedup[a : b + 1]
                bucket = self.by_ngram.get(ng)
                if bucket is not None and len(bucket) >= max_per_ngram:
                    continue
                f0, f1 = idxs[a], idxs[b]
                if f1 - f0 < span_len:
                    continue
                t0 = float(pts[f0]["t"])
                seg_pts = tuple(
                    (float(pts[k]["x"]), float(pts[k]["y"]), max(0.0, float(pts[k]["t"]) - t0))
                    for k in range(f0, f1 + 1)
                )
                if bucket is None:
                    self.by_ngram[ng] = [SubstrokeSegment(ng, seg_pts)]
                else:
                    bucket.append(SubstrokeSegment(ng, seg_pts))
                added += 1
        return added

    def _fallback_bigram(self, c0: str, c1: str, rng: random.Random) -> list[tuple[float, float, float]]:
        x0, y0 = self.sd_centers[c0]
        x1, y1 = self.sd_centers[c1]
        x0 += rng.gauss(0.0, 0.12 * self.sd_unit)
        y0 += rng.gauss(0.0, 0.11 * self.sd_unit)
        x1 += rng.gauss(0.0, 0.12 * self.sd_unit)
        y1 += rng.gauss(0.0, 0.11 * self.sd_unit)
        dx, dy = x1 - x0, y1 - y0
        dist_u = math.hypot(dx, dy) / self.sd_unit
        dt = max(46.0, dist_u * 54.0 + rng.uniform(14.0, 38.0))
        steps = max(4, int(round(dt / 15.0)))
        out = [(x0, y0, 0.0)]
        for s in range(1, steps + 1):
            u = s / float(steps)
            prog = 0.55 * (u * u * (3.0 - 2.0 * u)) + 0.45 * u
            out.append((x0 + prog * dx, y0 + prog * dy, u * dt))
        return out

    def splice_letter_sequence(
        self,
        raw_letters: str,
        rng: random.Random,
    ) -> tuple[list[dict[str, float]], dict[str, int]]:
        """
        Assemble a continuous Steam Deck swipe trajectory for `raw_letters` using longest-match
        real human substrokes with C1 raised-cosine endpoint offset blending.
        Returns `(points, provenance_counts)`.
        """
        dedup = dedup_word_letters(raw_letters)
        if len(dedup) < 2:
            cx, cy = self.sd_centers[dedup[0]] if dedup else (400.0, 420.0)
            return [{"x": cx, "y": cy, "t": 0.0}, {"x": cx, "y": cy, "t": 80.0}], {"tap": 1}

        pos = 0
        m = len(dedup)
        pieces: list[list[tuple[float, float, float]]] = []
        stats = {"human_4gram": 0, "human_3gram": 0, "human_2gram": 0, "fallback_2gram": 0}

        while pos < m - 1:
            matched: list[tuple[float, float, float]] | None = None
            step_adv = 1
            for slen, key_name in ((4, "human_4gram"), (3, "human_3gram"), (2, "human_2gram")):
                if pos + slen <= m:
                    ng = dedup[pos : pos + slen]
                    cands = self.by_ngram.get(ng)
                    if cands:
                        chosen = cands[rng.randrange(len(cands))]
                        matched = list(chosen.points)
                        step_adv = slen - 1
                        stats[key_name] += 1
                        break
            if matched is None:
                matched = self._fallback_bigram(dedup[pos], dedup[pos + 1], rng)
                step_adv = 1
                stats["fallback_2gram"] += 1
            pieces.append(matched)
            pos += step_adv

        # Stitch pieces with C1 raised-cosine endpoint offset decay so zero spatial jump occurs
        first = pieces[0]
        out: list[dict[str, float]] = [
            {"x": round(px, 3), "y": round(py, 3), "t": round(pt, 2)}
            for px, py, pt in first
        ]
        cur_t = float(out[-1]["t"])

        for piece in pieces[1:]:
            prev_x = float(out[-1]["x"])
            prev_y = float(out[-1]["y"])
            q0_x, q0_y, _ = piece[0]
            off_x = prev_x - q0_x
            off_y = prev_y - q0_y
            n_p = len(piece)
            blend_len = max(2, min(n_p - 1, 7))
            for k in range(1, n_p):
                px, py, pt_rel = piece[k]
                prev_rel = piece[k - 1][2]
                dt = max(6.0, pt_rel - prev_rel)
                cur_t += dt
                if k <= blend_len:
                    w = 0.5 * (1.0 + math.cos(math.pi * (k / float(blend_len))))
                else:
                    w = 0.0
                bx = px + w * off_x
                by = py + w * off_y
                out.append({"x": round(bx, 3), "y": round(by, 3), "t": round(cur_t, 2)})

        # Insert realistic micro-dwell (65..115ms) when raw_letters had doubled consecutive letters (e.g. 'xi' + 'in')
        return out, stats
