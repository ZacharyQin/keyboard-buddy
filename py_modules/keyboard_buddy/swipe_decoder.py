"""Pure-Python C-Scheme reinforced kinematic/shape & 2-cursor swipe decoder with D-Scheme .so slot.

Steam Deck Dual-Trackpad Principle:
- Left trackpad covers 0%~55% and Right trackpad covers 45%~100% of ONE shared QWERTY keyboard.
- Both thumbs collaborate (via simultaneous overlap, alternating cross-hand ping-pong, or
  1-key tap on one pad + multi-key glide on the other, including multiple lift-and-reland
  sub-strokes `seg` on the same pad) to spell ONE single word or ONE single Mandarin phrase.

v2.2 C-Scheme 4-Part Error-Tolerance Reinforcement:
1. Rime real phrase Pinyin skeleton Prefix-Trie + syllable Bigram transition priors;
2. Start/end contact bounce & lift-off J-hook trimming;
3. Softer Huber-anisotropic key Gaussians (sigma_x > sigma_y);
4. SHARK2 local direction-cosine shape channel (translation & scale tolerant).

Scheme D Reserved Slot (`OptionalNativeSoCtcEncoder`):
- Zero-framework C ABI (`kb_swipe_ctc_version` + `kb_swipe_ctc_score_stream`) loaded via `ctypes`
  when an opt-in precompiled Linux `.so` (trained offline on `zachstation`) is present; blends
  frame-level log-posteriors directly into the 1-cursor & 2-cursor Prefix-Trie beam search.
"""
from __future__ import annotations

import array
import ctypes
from dataclasses import dataclass
import math
from pathlib import Path
import re
from typing import Any, Protocol, Sequence
import weakref

from .paths import KBPaths
from .swipe_lexicon import _BASELINE_PHRASE_SKELETONS, get_pinyin_phrase_skeletons, list_mandarin_dict_files_and_sig


_HIGH_FREQ_SYLLABLES: tuple[str, ...] = (
    "de", "shi", "yi", "bu", "you", "zhi", "le", "zai", "ren", "wo", "ta", "zhe",
    "ge", "shang", "men", "lai", "dao", "shuo", "guo", "wei", "zi", "zhong", "ni",
    "hao", "xian", "xi", "an", "gong", "neng", "jing", "hua", "xue", "sheng", "dian",
    "nao", "jian", "pan", "shu", "ru", "fa", "kai", "guan", "she", "yong", "hu",
    "jin", "tian", "ming", "peng", "zuo", "jia", "xiao", "da", "duo", "shao", "hen",
    "hai", "mei", "dou", "hui", "ke", "yao", "qu", "kan", "xiang", "zhao", "cheng",
    "zhang", "wang", "li", "liu", "chen", "yang", "huang", "wu", "zhou", "xu", "sun",
    "ma", "zhu", "lin", "he", "gao", "luo", "zheng", "liang", "xie", "song", "tang",
    "han", "feng", "yu", "dong", "wan", "qian", "bai", "ling", "san", "si", "qi",
    "ba", "jiu", "nian", "yue", "ri", "fen", "miao", "xin", "wen", "zhen", "chang",
    "kuai", "man", "di", "duan", "fang", "bian", "ti", "jie", "yuan", "yin", "zen",
    "me", "na", "shen", "bei", "nan", "wai", "nei", "hou", "suo", "er",
)

_ALL_MANDARIN_SYLLABLES_RAW = """
a ai an ang ao
ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu
ca cai can cang cao ce cen ceng cha chai chan chang chao che chen cheng chi chong chou chu chua chuai chuan chuang chui chun chuo ci cong cou cu cuan cui cun cuo
da dai dan dang dao de dei den deng di dia dian diao die ding diu dong dou du duan dui dun duo
e ei en eng er
fa fan fang fei fen feng fo fou fu
ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan guang gui gun guo
ha hai han hang hao he hei hen heng hong hou hu hua huai huan huang hui hun huo
ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue jun
ka kai kan kang kao ke kei ken keng kong kou ku kua kuai kuan kuang kui kun kuo
la lai lan lang lao le lei leng li lia lian liang liao lie lin ling liu lo long lou lu luan lue lun luo lv lve
ma mai man mang mao me mei men meng mi mian miao mie min ming mo mou mu
na nai nan nang nao ne nei nen neng ni nian niang niao nie nin ning niu nong nou nu nuan nue nuo nv nve
o ou
pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pou pu
qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun
ran rang rao re ren reng ri rong rou ru rua ruan rui run ruo
sa sai san sang sao se sen seng sha shai shan shang shao she shei shen sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo
ta tai tan tang tao te teng ti tian tiao tie ting tong tou tu tuan tui tun tuo
wa wai wan wang wei wen weng wo wu
xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun
ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun
za zai zan zang zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhei zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun zhuo zi zong zou zu zuan zui zun zuo
""".split()

_ASCII_SYLLABLE_RE = re.compile(r"^[a-z]{1,6}$")
_HIGH_FREQ_SET = {s for s in _HIGH_FREQ_SYLLABLES if _ASCII_SYLLABLE_RE.fullmatch(s)}
_SINGLE_CHAR_SYLLABLES = {"a", "o", "e"}
_RARE_SYLLABLES = {
    "cen", "ceng", "chua", "chuai", "chuo", "dei", "den", "dia", "diu", "ei", "eng",
    "fo", "fou", "gei", "hei", "kei", "lia", "lo", "nou", "o", "pou", "rua",
    "sen", "seng", "shei", "shua", "shuai", "yo", "zei", "zhei", "zhua", "zhuai",
}

MANDARIN_SYLLABLE_PRIORS: dict[str, float] = {}
for _syl in dict.fromkeys(_ALL_MANDARIN_SYLLABLES_RAW):
    if not _ASCII_SYLLABLE_RE.fullmatch(_syl):
        continue
    if _syl in _HIGH_FREQ_SET:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 0.08
    elif _syl in _SINGLE_CHAR_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 1.55
    elif _syl in _RARE_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 1.15
    else:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 0.42

MANDARIN_SYLLABLES: tuple[str, ...] = tuple(sorted(MANDARIN_SYLLABLE_PRIORS))
_MANDARIN_SYLLABLE_SET = set(MANDARIN_SYLLABLES)



_CANONICAL_SD_REF_UNIT = 60.5729
_CANONICAL_SD_MEAN_ADJ_RATIO = (9.0 + (9.865 - 1.884) + (8.534 - 2.531)) / 23.0
_CANONICAL_SD_ROW_ASPECT = 0.7755
_CANONICAL_SD_KEY_HEIGHT_RATIO = 0.7760
_CANONICAL_SD_CENTROID_X = 5.8390
_CANONICAL_SD_CENTROID_Y = 6.7700

_QWERTY_ADJ_PAIRS: tuple[tuple[int, int], ...] = tuple(
    (ord(row[i]) - 97, ord(row[i + 1]) - 97)
    for row in ("qwertyuiop", "asdfghjkl", "zxcvbnm")
    for i in range(len(row) - 1)
)


def canonicalize_trace_and_keys(
    trace: dict[str, Any],
    keys: Sequence[dict[str, Any]],
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, float] | None]:
    """Project live (floating, scaled, stretched, or re-gapped) OSK trace & keys into canonical Steam Deck frame.

    Derives true horizontal column pitch `pitch_x` and vertical row pitch `pitch_y` from the 26 live
    key centers rather than CSS keycap box widths, making both neural TCN-CTC (`libkb_swipe_ctc.so`)
    and kinematic decoding 100% invariant to floating translation, uniform/anisotropic scaling, and key gaps.
    """
    if not isinstance(trace, dict) or not isinstance(keys, Sequence):
        return trace, list(keys) if isinstance(keys, Sequence) else [], None

    by_char: dict[int, tuple[float, float, float, float]] = {}
    for item in keys:
        if not isinstance(item, dict):
            continue
        raw_k = str(item.get("key") or "").strip().lower()
        if len(raw_k) != 1 or not ("a" <= raw_k <= "z"):
            continue
        try:
            x = float(item["x"])
            y = float(item["y"])
            w = float(item["width"])
            h = float(item["height"])
        except (KeyError, TypeError, ValueError):
            continue
        if not (math.isfinite(x) and math.isfinite(y) and w > 0 and h > 0):
            continue
        by_char[ord(raw_k) - 97] = (x, y, w, h)

    if len(by_char) != 26:
        return trace, list(keys), None

    cx = [by_char[idx][0] + 0.5 * by_char[idx][2] for idx in range(26)]
    cy = [by_char[idx][1] + 0.5 * by_char[idx][3] for idx in range(26)]

    span_x = max(1e-3, (max(cx) - min(cx)) / 9.0)
    adj_steps = [
        cx[v] - cx[u]
        for u, v in _QWERTY_ADJ_PAIRS
        if 0.25 * span_x <= (cx[v] - cx[u]) <= 2.5 * span_x
    ]
    if len(adj_steps) >= 8:
        adj_steps.sort()
        q1 = len(adj_steps) // 4
        q3 = max(q1 + 1, len(adj_steps) - q1)
        core = adj_steps[q1:q3] if len(adj_steps) < 23 else adj_steps
        pitch_x = max(1e-3, sum(core) / float(len(core)))
    else:
        pitch_x = span_x

    cy_sorted = sorted(cy)
    y_top = sum(cy_sorted[:10]) / 10.0
    y_bot = sum(cy_sorted[19:]) / 7.0
    raw_pitch_y = (y_bot - y_top) / 2.0
    pitch_y = raw_pitch_y if raw_pitch_y > 0.15 * pitch_x else (_CANONICAL_SD_ROW_ASPECT * pitch_x)

    mx = sum(cx) / 26.0
    my = sum(cy) / 26.0

    ref_u = _CANONICAL_SD_REF_UNIT
    ref_pitch_x = _CANONICAL_SD_MEAN_ADJ_RATIO * ref_u
    ref_pitch_y = _CANONICAL_SD_ROW_ASPECT * ref_u
    ref_cx0 = _CANONICAL_SD_CENTROID_X * ref_u
    ref_cy0 = _CANONICAL_SD_CENTROID_Y * ref_u
    inv_sx = ref_pitch_x / pitch_x
    inv_sy = ref_pitch_y / pitch_y
    ref_w = ref_u
    ref_h = _CANONICAL_SD_KEY_HEIGHT_RATIO * ref_u

    canon_keys: list[dict[str, Any]] = []
    for idx in range(26):
        ncx = ref_cx0 + (cx[idx] - mx) * inv_sx
        ncy = ref_cy0 + (cy[idx] - my) * inv_sy
        canon_keys.append(
            {
                "key": chr(97 + idx),
                "x": round(ncx - 0.5 * ref_w, 4),
                "y": round(ncy - 0.5 * ref_h, 4),
                "width": round(ref_w, 4),
                "height": round(ref_h, 4),
            }
        )

    points_obj = trace.get("points")
    if isinstance(points_obj, dict):
        new_points: dict[str, Any] = {}
        for hand, pts in points_obj.items():
            if not isinstance(pts, list):
                new_points[hand] = pts
                continue
            mapped_list: list[dict[str, Any]] = []
            for pt in pts:
                if not isinstance(pt, dict):
                    continue
                try:
                    px = float(pt["x"])
                    py = float(pt["y"])
                except (KeyError, TypeError, ValueError):
                    mapped_list.append(pt)
                    continue
                if not (math.isfinite(px) and math.isfinite(py)):
                    mapped_list.append(pt)
                    continue
                item_copy = dict(pt)
                item_copy["x"] = round(ref_cx0 + (px - mx) * inv_sx, 4)
                item_copy["y"] = round(ref_cy0 + (py - my) * inv_sy, 4)
                mapped_list.append(item_copy)
            new_points[hand] = mapped_list
        canon_trace = {**trace, "points": new_points}
    else:
        canon_trace = trace

    meta = {
        "pitchX": pitch_x,
        "pitchY": pitch_y,
        "scaleX": pitch_x / ref_pitch_x,
        "scaleY": pitch_y / ref_pitch_y,
    }
    return canon_trace, canon_keys, meta


@dataclass(frozen=True)
class KeyLayout:
    """Normalized 26-key QWERTY layout in key-width units."""

    centers: tuple[tuple[float, float], ...]
    radii: tuple[tuple[float, float], ...]
    key_unit: float

    @classmethod
    def from_payload(cls, keys: Sequence[dict[str, Any]]) -> "KeyLayout | None":
        by_char: dict[int, tuple[float, float, float, float]] = {}
        widths: list[float] = []
        for item in keys:
            if not isinstance(item, dict):
                continue
            raw_k = str(item.get("key") or "").strip().lower()
            if len(raw_k) != 1 or not ("a" <= raw_k <= "z"):
                continue
            try:
                x = float(item["x"])
                y = float(item["y"])
                w = float(item["width"])
                h = float(item["height"])
            except (KeyError, TypeError, ValueError):
                continue
            if not (math.isfinite(x) and math.isfinite(y) and w > 0 and h > 0):
                continue
            idx = ord(raw_k) - 97
            if idx not in by_char:
                widths.append(w)
            by_char[idx] = (x, y, w, h)
        if len(by_char) != 26 or not widths:
            return None
        widths.sort()
        unit = max(1e-3, widths[len(widths) // 2])
        centers: list[tuple[float, float]] = []
        radii: list[tuple[float, float]] = []
        for idx in range(26):
            x, y, w, h = by_char[idx]
            centers.append(((x + 0.5 * w) / unit, (y + 0.5 * h) / unit))
            radii.append((0.5 * w / unit, 0.5 * h / unit))
        return cls(centers=tuple(centers), radii=tuple(radii), key_unit=unit)


@dataclass(frozen=True)
class Waypoint:
    """Normalized kinematic trajectory waypoint with sub-stroke `seg` ID and tap flag."""

    x: float
    y: float
    t: float
    weight: float
    dwell: bool = False
    seg: int = 0
    seg_is_tap: bool = False


@dataclass(frozen=True)
class EncodedStream:
    """Encoded feature representation for one touch or trackpad stream (1+ sub-strokes)."""

    hand: str
    points: tuple[Waypoint, ...]
    is_tap: bool
    is_long_rest: bool
    num_segments: int
    path_length: float
    duration_ms: float
    key_posteriors: tuple[tuple[float, ...], ...] | None = None


@dataclass(frozen=True)
class DecodedCandidate:
    """Ranked candidate word or apostrophe-delimited Pinyin syllable path."""

    text: str
    cost: float
    spatial_cost: float
    prior_cost: float


class StrokeEncoder(Protocol):
    """Pluggable trajectory feature encoder (Scheme C kinematic or Scheme D .so CTC)."""

    name: str

    def encode_stream(
        self,
        hand: str,
        raw_points: Sequence[dict[str, Any]],
        layout: KeyLayout,
    ) -> EncodedStream | None: ...


def _dist_sq(ax: float, ay: float, bx: float, by: float) -> float:
    dx = ax - bx
    dy = ay - by
    return dx * dx + dy * dy


def _huber_soften(u2: float, huber_u2: float) -> float:
    if u2 <= huber_u2:
        return u2
    root_h = math.sqrt(huber_u2)
    return huber_u2 + 2.0 * root_h * (math.sqrt(u2) - root_h)


# Anisotropic inverse variances (QWERTY horizontal spread > vertical spread)
_INV_2SX2_ANCHOR = 1.0 / (2.0 * (0.90 ** 2))
_INV_2SY2_ANCHOR = 1.0 / (2.0 * (0.74 ** 2))
_HUBER_U2_ANCHOR = 1.30

_INV_2SX2_NODE = 1.0 / (2.0 * (0.80 ** 2))
_INV_2SY2_NODE = 1.0 / (2.0 * (0.68 ** 2))
_HUBER_U2_NODE = 1.65

_INV_2SX2_SEG = 1.0 / (2.0 * (0.68 ** 2))
_INV_2SY2_SEG = 1.0 / (2.0 * (0.58 ** 2))
_HUBER_U2_SEG = 1.85

_SHAPE_CHANNEL_WEIGHT = 0.90
_TEMPORAL_GRACE_MS = 28.0
_TEMPORAL_SCALE_MS = 42.0
_LOOP_BOUNDARY_COST = 0.62
_PHRASE_LOOP_BOUNDARY_COST = 0.48
_UNSEEN_BIGRAM_COST = 0.92


def _aniso_anchor_cost(px: float, py: float, kx: float, ky: float) -> float:
    dx = px - kx
    dy = py - ky
    return _huber_soften(dx * dx * _INV_2SX2_ANCHOR + dy * dy * _INV_2SY2_ANCHOR, _HUBER_U2_ANCHOR)


def _aniso_node_cost(px: float, py: float, kx: float, ky: float) -> float:
    dx = px - kx
    dy = py - ky
    return _huber_soften(dx * dx * _INV_2SX2_NODE + dy * dy * _INV_2SY2_NODE, _HUBER_U2_NODE)


def _point_to_seg_aniso_cost(
    px: float,
    py: float,
    ax: float,
    ay: float,
    bx: float,
    by: float,
) -> float:
    vx = bx - ax
    vy = by - ay
    seg_len_sq = vx * vx + vy * vy
    if seg_len_sq <= 1e-9:
        cx, cy = ax, ay
    else:
        proj = ((px - ax) * vx + (py - ay) * vy) / seg_len_sq
        if proj <= 0.0:
            cx, cy = ax, ay
        elif proj >= 1.0:
            cx, cy = bx, by
        else:
            cx = ax + proj * vx
            cy = ay + proj * vy
    dx = px - cx
    dy = py - cy
    return _huber_soften(dx * dx * _INV_2SX2_SEG + dy * dy * _INV_2SY2_SEG, _HUBER_U2_SEG)


def _trim_hook_artifacts(
    parsed: list[tuple[float, float, float]],
    total_len: float,
) -> list[tuple[float, float, float]]:
    """Trim micro contact-down bounce and thumb lift-off J-hook flicks without cutting real keys."""
    if len(parsed) < 5 or total_len < 1.25:
        return parsed

    pts = list(parsed)

    # 1. Tail J-hook trim (final <= 46ms and <= 0.56 key-widths reversing sharply against body)
    end_x, end_y, end_t = pts[-1]
    cut_tail: int | None = None
    acc_tail = 0.0
    for k in range(len(pts) - 2, max(1, len(pts) - 5), -1):
        acc_tail += math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1])
        dt = end_t - pts[k][2]
        if acc_tail > 0.56 or dt > 46.0:
            break
        if acc_tail < 0.08:
            continue
        ref_idx = max(0, k - 3)
        bx = pts[k][0] - pts[ref_idx][0]
        by = pts[k][1] - pts[ref_idx][1]
        b_len = math.hypot(bx, by)
        tx = end_x - pts[k][0]
        ty = end_y - pts[k][1]
        t_len = math.hypot(tx, ty)
        if b_len >= 0.52 and t_len >= 0.08:
            cos_a = (bx * tx + by * ty) / (b_len * t_len)
            if cos_a < 0.22:
                cut_tail = k + 1
    if cut_tail is not None and cut_tail >= 3:
        pts = pts[:cut_tail]

    # 2. Head contact-bounce trim (initial <= 34ms and <= 0.44 key-widths reversing sharply)
    if len(pts) >= 5:
        head_x, head_y, head_t = pts[0]
        cut_head: int | None = None
        acc_head = 0.0
        for k in range(1, min(4, len(pts) - 2)):
            acc_head += math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1])
            dt = pts[k][2] - head_t
            if acc_head > 0.44 or dt > 34.0:
                break
            if acc_head < 0.08:
                continue
            ref_idx = min(len(pts) - 1, k + 3)
            bx = pts[ref_idx][0] - pts[k][0]
            by = pts[ref_idx][1] - pts[k][1]
            b_len = math.hypot(bx, by)
            hx = pts[k][0] - head_x
            hy = pts[k][1] - head_y
            h_len = math.hypot(hx, hy)
            if b_len >= 0.55 and h_len >= 0.08:
                cos_a = (hx * bx + hy * by) / (h_len * b_len)
                if cos_a < 0.18:
                    cut_head = k
        if cut_head is not None and len(pts) - cut_head >= 3:
            pts = pts[cut_head:]

    return pts


class KinematicStrokeEncoder:
    """Scheme C zero-dependency kinematic & J-hook-trimmed feature extractor."""

    name = "kinematic-c-v2.2"

    def __init__(self, max_waypoints: int = 40, resample_step: float = 0.28):
        self.max_waypoints = max(8, int(max_waypoints))
        self.resample_step = max(0.12, float(resample_step))

    def _encode_contiguous_substroke(
        self,
        seg_id: int,
        parsed: list[tuple[float, float, float]],
        budget: int,
    ) -> tuple[list[Waypoint], float, bool, float]:
        t0 = parsed[0][2]
        dur = max(0.0, parsed[-1][2] - t0)
        raw_len = 0.0
        for idx in range(1, len(parsed)):
            raw_len += math.hypot(parsed[idx][0] - parsed[idx - 1][0], parsed[idx][1] - parsed[idx - 1][1])
        net_disp = math.hypot(parsed[-1][0] - parsed[0][0], parsed[-1][1] - parsed[0][1])

        if len(parsed) == 1 or (raw_len < 0.58 and net_disp < 0.48):
            mx = sum(p[0] for p in parsed) / len(parsed)
            my = sum(p[1] for p in parsed) / len(parsed)
            mt = parsed[len(parsed) // 2][2]
            return (
                [Waypoint(x=mx, y=my, t=mt, weight=1.35, dwell=True, seg=seg_id, seg_is_tap=True)],
                raw_len,
                True,
                dur,
            )

        trimmed = _trim_hook_artifacts(parsed, raw_len)
        path_len = 0.0
        for idx in range(1, len(trimmed)):
            path_len += math.hypot(trimmed[idx][0] - trimmed[idx - 1][0], trimmed[idx][1] - trimmed[idx - 1][1])
        if path_len <= 1e-6:
            trimmed = parsed
            path_len = raw_len

        step = max(self.resample_step, path_len / 128.0)
        resampled: list[tuple[float, float, float]] = [trimmed[0]]
        carry = 0.0
        for idx in range(1, len(trimmed)):
            ax, ay, at = trimmed[idx - 1]
            bx, by, bt = trimmed[idx]
            seg = math.hypot(bx - ax, by - ay)
            if seg <= 1e-7:
                continue
            pos = step - carry
            while pos <= seg:
                ratio = pos / seg
                resampled.append((ax + ratio * (bx - ax), ay + ratio * (by - ay), at + ratio * (bt - at)))
                pos += step
            carry = seg - (pos - step)
        if _dist_sq(resampled[-1][0], resampled[-1][1], trimmed[-1][0], trimmed[-1][1]) > 1e-5:
            resampled.append(trimmed[-1])

        n_pts = len(resampled)
        if n_pts >= 4:
            smoothed = [resampled[0]]
            for idx in range(1, n_pts - 1):
                px, py, _ = resampled[idx - 1]
                cx, cy, ct = resampled[idx]
                nx, ny, _ = resampled[idx + 1]
                v1x, v1y = cx - px, cy - py
                v2x, v2y = nx - cx, ny - cy
                l1, l2 = math.hypot(v1x, v1y), math.hypot(v2x, v2y)
                cos_a = (v1x * v2x + v1y * v2y) / (l1 * l2) if (l1 > 1e-6 and l2 > 1e-6) else 1.0
                if cos_a < 0.78:
                    smoothed.append((cx, cy, ct))
                else:
                    smoothed.append((0.15 * px + 0.70 * cx + 0.15 * nx, 0.15 * py + 0.70 * cy + 0.15 * ny, ct))
            smoothed.append(resampled[-1])
        else:
            smoothed = resampled

        m = len(smoothed)
        angles = [0.0] * m
        speeds = [0.0] * m
        positive_speeds: list[float] = []
        for idx in range(1, m - 1):
            ax, ay, at = smoothed[idx - 1]
            bx, by, _bt = smoothed[idx]
            cx, cy, ct = smoothed[idx + 1]
            v1x, v1y = bx - ax, by - ay
            v2x, v2y = cx - bx, cy - by
            n1 = math.hypot(v1x, v1y)
            n2 = math.hypot(v2x, v2y)
            if n1 > 1e-6 and n2 > 1e-6:
                cos_t = max(-1.0, min(1.0, (v1x * v2x + v1y * v2y) / (n1 * n2)))
                angles[idx] = math.acos(cos_t)
            dt = max(1.0, ct - at)
            spd = (n1 + n2) / dt
            speeds[idx] = spd
            if spd > 0:
                positive_speeds.append(spd)

        median_speed = sorted(positive_speeds)[len(positive_speeds) // 2] if positive_speeds else 1.0
        # Softened start/end anchor weight (1.18 vs 1.65) tolerates 0.7~1.0 key-width endpoint drift
        selected: list[tuple[int, float, bool]] = [(0, 1.18, False)]
        last_kept_x, last_kept_y, _ = smoothed[0]
        for idx in range(1, m - 1):
            ang = angles[idx]
            is_corner_peak = ang >= 0.36 and ang >= angles[idx - 1] and ang >= angles[idx + 1]
            is_dwell = (
                median_speed > 1e-6
                and 0.0 < speeds[idx] < 0.52 * median_speed
                and speeds[idx] <= speeds[idx - 1]
                and speeds[idx] <= speeds[idx + 1]
            )
            dist_since = math.hypot(smoothed[idx][0] - last_kept_x, smoothed[idx][1] - last_kept_y)
            if is_corner_peak:
                w = min(1.40, 0.78 + 0.80 * (ang / math.pi))
                selected.append((idx, w, is_dwell))
                last_kept_x, last_kept_y, _ = smoothed[idx]
            elif is_dwell and dist_since >= 0.42:
                selected.append((idx, 0.72, True))
                last_kept_x, last_kept_y, _ = smoothed[idx]
            elif dist_since >= 0.90:
                selected.append((idx, 0.26, False))
                last_kept_x, last_kept_y, _ = smoothed[idx]

        selected.append((m - 1, 1.18, False))
        cap = max(2, max(budget, min(48, int(20 + 0.65 * path_len))) if budget >= self.max_waypoints else budget)
        if len(selected) > cap:
            interior = selected[1:-1]
            interior.sort(key=lambda item: item[1], reverse=True)
            kept_interior = sorted(interior[: max(0, cap - 2)], key=lambda item: item[0])
            selected = [selected[0], *kept_interior, selected[-1]]

        wps = [
            Waypoint(
                x=smoothed[i][0],
                y=smoothed[i][1],
                t=smoothed[i][2],
                weight=w,
                dwell=dw,
                seg=seg_id,
                seg_is_tap=False,
            )
            for i, w, dw in selected
        ]
        return wps, path_len, False, dur

    def encode_stream(
        self,
        hand: str,
        raw_points: Sequence[dict[str, Any]],
        layout: KeyLayout,
    ) -> EncodedStream | None:
        unit = layout.key_unit
        groups: list[list[tuple[float, float, float]]] = []
        current_seg_key: int | None = None
        last_t = 0.0

        for item in raw_points:
            if not isinstance(item, dict):
                continue
            try:
                x = float(item["x"]) / unit
                y = float(item["y"]) / unit
                t = float(item.get("t", item.get("time", last_t)))
                raw_seg = int(item.get("seg", 0))
            except (KeyError, TypeError, ValueError):
                continue
            if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(t)):
                continue
            if t < last_t:
                t = last_t
            last_t = t

            if current_seg_key is None or raw_seg != current_seg_key:
                current_seg_key = raw_seg
                groups.append([(x, y, t)])
                continue

            cur_grp = groups[-1]
            if _dist_sq(x, y, cur_grp[-1][0], cur_grp[-1][1]) < 1e-6 and abs(t - cur_grp[-1][2]) < 0.5:
                continue
            cur_grp.append((x, y, t))

        if not groups:
            return None

        per_seg_budget = max(4, self.max_waypoints // max(1, len(groups)))
        all_waypoints: list[Waypoint] = []
        total_len = 0.0
        all_taps = True
        first_t = groups[0][0][2]
        final_t = groups[-1][-1][2]

        for norm_seg_id, grp in enumerate(groups):
            wps, s_len, s_tap, _s_dur = self._encode_contiguous_substroke(norm_seg_id, grp, per_seg_budget)
            all_waypoints.extend(wps)
            total_len += s_len
            if not s_tap:
                all_taps = False

        duration_ms = max(0.0, final_t - first_t)
        is_single_tap = len(groups) == 1 and all_taps
        return EncodedStream(
            hand=hand,
            points=tuple(all_waypoints),
            is_tap=is_single_tap,
            is_long_rest=(is_single_tap and duration_ms > 360.0),
            num_segments=len(groups),
            path_length=total_len,
            duration_ms=duration_ms,
        )


class OptionalNativeSoCtcEncoder:
    """Scheme D native C11 neural TCN-CTC encoder & frame-synchronous Prefix-Trie beam decoder."""

    name = "native-so-ctc-d-v1"
    ABI_VERSION = 1

    def __init__(
        self,
        module_path: Path,
        fallback: KinematicStrokeEncoder | None = None,
        score_fn: Any = None,
    ):
        self.module_path = Path(module_path)
        self._fallback = fallback or KinematicStrokeEncoder()
        self._lib: ctypes.CDLL | None = None
        self._score_fn = score_fn
        self._resample_fn: Any = None
        self._trie_create_fn: Any = None
        self._trie_destroy_fn: Any = None
        self._decode_trie_fn: Any = None
        self._ptrie_create_fn: Any = None
        self._ptrie_destroy_fn: Any = None
        self._ptrie_has_phrase_fn: Any = None
        self._decode_ptrie_fn: Any = None
        self._ptrie_handle: int = 0
        self._ptrie_sig: str = ""
        self._ptrie_finalizer: Any = None

        if self._score_fn is None and self.module_path.is_file() and not self.module_path.is_symlink():
            try:
                cdll = ctypes.CDLL(str(self.module_path))
                if hasattr(cdll, "kb_swipe_ctc_version"):
                    ver_fn = cdll.kb_swipe_ctc_version
                    ver_fn.argtypes = []
                    ver_fn.restype = ctypes.c_int
                    if int(ver_fn()) == self.ABI_VERSION:
                        self._lib = cdll
                        if hasattr(cdll, "kb_swipe_ctc_score_stream"):
                            fn = cdll.kb_swipe_ctc_score_stream
                            fn.argtypes = [
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_float),
                            ]
                            fn.restype = ctypes.c_int
                            self._score_fn = fn
                        if hasattr(cdll, "kb_swipe_ctc_resample"):
                            rfn = cdll.kb_swipe_ctc_resample
                            rfn.argtypes = [
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_int),
                                ctypes.POINTER(ctypes.c_float),
                            ]
                            rfn.restype = ctypes.c_int
                            self._resample_fn = rfn
                        if (
                            hasattr(cdll, "kb_swipe_ctc_trie_create")
                            and hasattr(cdll, "kb_swipe_ctc_trie_destroy")
                            and hasattr(cdll, "kb_swipe_ctc_decode_trie")
                        ):
                            cfn = cdll.kb_swipe_ctc_trie_create
                            cfn.argtypes = [
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_int32),
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.POINTER(ctypes.c_int32),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_int32),
                                ctypes.c_int,
                                ctypes.c_char_p,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.POINTER(ctypes.c_int32),
                                ctypes.POINTER(ctypes.c_int32),
                                ctypes.POINTER(ctypes.c_int32),
                                ctypes.POINTER(ctypes.c_uint8),
                                ctypes.c_int,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.POINTER(ctypes.c_float),
                            ]
                            cfn.restype = ctypes.c_void_p
                            dfn = cdll.kb_swipe_ctc_trie_destroy
                            dfn.argtypes = [ctypes.c_void_p]
                            dfn.restype = None
                            dec_fn = cdll.kb_swipe_ctc_decode_trie
                            dec_fn.argtypes = [
                                ctypes.c_void_p,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.c_int,
                                ctypes.c_int,
                                ctypes.c_int,
                                ctypes.c_float,
                                ctypes.c_float,
                                ctypes.c_int,
                                ctypes.c_char_p,
                                ctypes.POINTER(ctypes.c_float),
                            ]
                            dec_fn.restype = ctypes.c_int
                            self._trie_create_fn = cfn
                            self._trie_destroy_fn = dfn
                            self._decode_trie_fn = dec_fn
                        if (
                            hasattr(cdll, "kb_swipe_ctc_ptrie_create")
                            and hasattr(cdll, "kb_swipe_ctc_ptrie_destroy")
                            and hasattr(cdll, "kb_swipe_ctc_ptrie_has_phrase")
                            and hasattr(cdll, "kb_swipe_ctc_decode_ptrie")
                        ):
                            pcfn = cdll.kb_swipe_ctc_ptrie_create
                            pcfn.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_char_p]
                            pcfn.restype = ctypes.c_void_p
                            pdfn = cdll.kb_swipe_ctc_ptrie_destroy
                            pdfn.argtypes = [ctypes.c_void_p]
                            pdfn.restype = None
                            phfn = cdll.kb_swipe_ctc_ptrie_has_phrase
                            phfn.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
                            phfn.restype = ctypes.c_int
                            pdec_fn = cdll.kb_swipe_ctc_decode_ptrie
                            pdec_fn.argtypes = [
                                ctypes.c_void_p,
                                ctypes.POINTER(ctypes.c_float),
                                ctypes.c_int,
                                ctypes.c_int,
                                ctypes.c_int,
                                ctypes.c_float,
                                ctypes.c_float,
                                ctypes.c_int,
                                ctypes.c_char_p,
                                ctypes.POINTER(ctypes.c_float),
                            ]
                            pdec_fn.restype = ctypes.c_int
                            self._ptrie_create_fn = pcfn
                            self._ptrie_destroy_fn = pdfn
                            self._ptrie_has_phrase_fn = phfn
                            self._decode_ptrie_fn = pdec_fn
            except OSError:
                self._lib = None
                self._score_fn = None

    @property
    def available(self) -> bool:
        return self._lib is not None or self._score_fn is not None

    @property
    def has_native_trie_decoder(self) -> bool:
        return (
            self._lib is not None
            and self._score_fn is not None
            and self._resample_fn is not None
            and self._trie_create_fn is not None
            and self._trie_destroy_fn is not None
            and self._decode_trie_fn is not None
        )

    @property
    def has_native_ptrie(self) -> bool:
        return (
            self._lib is not None
            and self._score_fn is not None
            and self._resample_fn is not None
            and self._ptrie_create_fn is not None
            and self._ptrie_destroy_fn is not None
            and self._ptrie_has_phrase_fn is not None
            and self._decode_ptrie_fn is not None
        )

    def configure_mandarin_ptrie(
        self,
        dict_files: Sequence[str],
        cache_bin_path: Path | str | None = None,
        cache_sig: str = "baseline",
    ) -> bool:
        if not self.has_native_ptrie:
            return False
        if self._ptrie_handle and self._ptrie_sig == cache_sig:
            return True
        files_b = "\n".join(str(p) for p in dict_files if p).encode("utf-8")
        cache_b = str(cache_bin_path).encode("utf-8") if cache_bin_path else None
        sig_b = str(cache_sig).encode("utf-8") if cache_sig else None
        try:
            new_handle = self._ptrie_create_fn(files_b, cache_b, sig_b)
        except Exception:
            return False
        if not new_handle:
            return False
        if self._ptrie_finalizer is not None:
            self._ptrie_finalizer()
            self._ptrie_finalizer = None
        handle_int = int(new_handle)
        destroy_fn = self._ptrie_destroy_fn
        lib_ref = self._lib

        def _cleanup_ptrie(ptr_val: int, _keep_lib: Any = lib_ref) -> None:
            destroy_fn(ctypes.c_void_p(ptr_val))

        self._ptrie_handle = handle_int
        self._ptrie_sig = cache_sig
        self._ptrie_finalizer = weakref.finalize(self, _cleanup_ptrie, handle_int)
        return True

    def has_mandarin_phrase(self, skeleton: str) -> bool:
        if not self.has_native_ptrie:
            return False
        if not self._ptrie_handle and not self.configure_mandarin_ptrie((), None, "baseline"):
            return False
        sk = str(skeleton or "").strip().lower().strip("'")
        if not sk:
            return False
        try:
            return bool(self._ptrie_has_phrase_fn(ctypes.c_void_p(self._ptrie_handle), sk.encode("utf-8")))
        except Exception:
            return False

    def decode_mandarin_ptrie(
        self,
        raw_points: Sequence[dict[str, Any]],
        layout: KeyLayout,
        beam_width: int = 144,
        top_k: int = 6,
        max_syllables: int = 10,
    ) -> list[DecodedCandidate] | None:
        if not self.has_native_ptrie:
            return None
        if not self._ptrie_handle and not self.configure_mandarin_ptrie((), None, "baseline"):
            return None
        raw_arr, n_raw = self._pack_raw_points(raw_points, layout)
        if n_raw < 2:
            return []
        keys_buf = self._make_keys_buf(layout)
        raw_buf = (ctypes.c_float * len(raw_arr)).from_buffer(raw_arr)
        frames_buf = (ctypes.c_float * (4 * 224))()
        is_tap = ctypes.c_int(0)
        path_len = ctypes.c_float(0.0)
        try:
            t_frames = int(
                self._resample_fn(
                    raw_buf,
                    n_raw,
                    keys_buf,
                    26,
                    frames_buf,
                    224,
                    ctypes.byref(is_tap),
                    ctypes.byref(path_len),
                )
            )
        except Exception:
            return None
        if t_frames <= 0 or is_tap.value != 0:
            return []

        k_cap = max(1, int(top_k))

        def _score_and_decode(
            f_buf: ctypes.Array[ctypes.c_float],
            n_f: int,
            bw: int,
            deform_penalty: float = 0.0,
        ) -> list[DecodedCandidate] | None:
            lp_local = (ctypes.c_float * (27 * n_f))()
            try:
                rc_local = int(self._score_fn(f_buf, n_f, keys_buf, 26, lp_local))
            except Exception:
                return None
            if rc_local != 0:
                return None
            out_txt_local = ctypes.create_string_buffer(k_cap * 128)
            out_costs_local = (ctypes.c_float * (k_cap * 3))()
            try:
                n_local = int(
                    self._decode_ptrie_fn(
                        ctypes.c_void_p(self._ptrie_handle),
                        lp_local,
                        n_f,
                        max(16, int(bw)),
                        max(1, int(max_syllables)),
                        0.55,
                        0.75,
                        k_cap,
                        out_txt_local,
                        out_costs_local,
                    )
                )
            except Exception:
                return None
            if n_local < 0:
                return None
            cands_local: list[DecodedCandidate] = []
            raw_b = out_txt_local.raw
            for idx in range(n_local):
                txt_b = raw_b[idx * 128 : (idx + 1) * 128].split(b"\x00", 1)[0]
                text = txt_b.decode("utf-8", errors="replace")
                if not text:
                    continue
                tot = float(out_costs_local[3 * idx]) + deform_penalty
                sp = float(out_costs_local[3 * idx + 1]) + deform_penalty
                pr = float(out_costs_local[3 * idx + 2])
                cands_local.append(
                    DecodedCandidate(
                        text=text,
                        cost=round(tot, 4),
                        spatial_cost=round(sp, 4),
                        prior_cost=round(pr, 4),
                    )
                )
            return cands_local

        pass0 = _score_and_decode(frames_buf, t_frames, beam_width, deform_penalty=0.0)
        if pass0 is None:
            return None

        best_by_text: dict[str, DecodedCandidate] = {c.text: c for c in pass0}

        # Direction 2B: SHARK2-inspired dual-pass elastic radial expansion around trajectory centroid
        # Triggered ONLY on genuinely horizontally compressed multi-syllable gestures (never on y_span alone,
        # so 2-row words like di'lou stay untouched), and re-resampled via _resample_fn at exact ds=0.30!
        if t_frames >= 20:
            xs = [float(frames_buf[4 * i]) for i in range(t_frames)]
            ys = [float(frames_buf[4 * i + 1]) for i in range(t_frames)]
            kx_vals = [float(layout.centers[k][0]) for k in range(26)]
            ky_vals = [float(layout.centers[k][1]) for k in range(26)]
            kx_min, kx_max = min(kx_vals), max(kx_vals)
            ky_min, ky_max = min(ky_vals), max(ky_vals)
            kb_w = max(1.0, kx_max - kx_min)
            kb_h = max(0.5, ky_max - ky_min)
            x_span = max(xs) - min(xs)
            y_span = max(ys) - min(ys)
            plen = float(path_len.value)

            if x_span < 0.70 * kb_w and plen >= 1.85 * max(1.2, x_span):
                mx_r = sum(float(raw_arr[4 * i]) for i in range(n_raw)) / float(n_raw)
                my_r = sum(float(raw_arr[4 * i + 1]) for i in range(n_raw)) / float(n_raw)
                sx = min(1.38, max(1.18, (0.86 * kb_w) / max(2.0, x_span)))
                sy = min(1.32, 1.0 + 0.72 * (sx - 1.0)) if y_span < 0.72 * kb_h else 1.04
                exp_raw_arr = array.array("f", raw_arr)
                x_lo, x_hi = kx_min - 0.30, kx_max + 0.30
                y_lo, y_hi = ky_min - 0.30, ky_max + 0.30
                for i in range(n_raw):
                    base = 4 * i
                    ex = mx_r + (float(raw_arr[base]) - mx_r) * sx
                    ey = my_r + (float(raw_arr[base + 1]) - my_r) * sy
                    exp_raw_arr[base] = x_lo if ex < x_lo else (x_hi if ex > x_hi else ex)
                    exp_raw_arr[base + 1] = y_lo if ey < y_lo else (y_hi if ey > y_hi else ey)
                exp_raw_buf = (ctypes.c_float * len(exp_raw_arr)).from_buffer(exp_raw_arr)
                exp_frames_buf = (ctypes.c_float * (4 * 224))()
                exp_tap = ctypes.c_int(0)
                exp_plen = ctypes.c_float(0.0)
                try:
                    t_exp = int(
                        self._resample_fn(
                            exp_raw_buf,
                            n_raw,
                            keys_buf,
                            26,
                            exp_frames_buf,
                            224,
                            ctypes.byref(exp_tap),
                            ctypes.byref(exp_plen),
                        )
                    )
                except Exception:
                    t_exp = 0
                if t_exp > 0 and exp_tap.value == 0:
                    deform_pen = 1.12 + 1.25 * (max(0.0, sx - 1.0) + 0.4 * max(0.0, sy - 1.0))
                    pass1 = _score_and_decode(
                        exp_frames_buf,
                        t_exp,
                        max(32, int(beam_width * 0.80)),
                        deform_penalty=deform_pen,
                    )
                    if pass1:
                        for cand in pass1:
                            prev_c = best_by_text.get(cand.text)
                            if prev_c is None or cand.cost < prev_c.cost:
                                best_by_text[cand.text] = cand

        merged = sorted(best_by_text.values(), key=lambda c: (c.cost, c.text))
        return merged[:k_cap]

    @staticmethod
    def _make_keys_buf(layout: KeyLayout) -> ctypes.Array[ctypes.c_float]:
        keys_buf = (ctypes.c_float * (4 * 26))()
        for k in range(26):
            off = 4 * k
            keys_buf[off] = layout.centers[k][0]
            keys_buf[off + 1] = layout.centers[k][1]
            keys_buf[off + 2] = layout.radii[k][0]
            keys_buf[off + 3] = layout.radii[k][1]
        return keys_buf

    @staticmethod
    def _pack_raw_points(raw_points: Sequence[dict[str, Any]], layout: KeyLayout) -> tuple[array.array[float], int]:
        unit = layout.key_unit
        raw_arr = array.array("f")
        last_t = 0.0
        has_pt = False
        n_pts = 0
        for item in raw_points:
            if not isinstance(item, dict):
                continue
            try:
                x = float(item["x"]) / unit
                y = float(item["y"]) / unit
                t = float(item.get("t", item.get("time", last_t)))
                seg = float(int(item.get("seg", 0)))
            except (KeyError, TypeError, ValueError):
                continue
            if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(t)):
                continue
            if not has_pt:
                last_t = t
                has_pt = True
            elif t < last_t:
                t = last_t
            else:
                last_t = t
            raw_arr.extend((x, y, t, seg))
            n_pts += 1
        return raw_arr, n_pts

    def _get_or_create_c_trie(self, trie: "_PrefixTrie") -> int | None:
        if not self.has_native_trie_decoder or self._lib is None:
            return None
        lib_id = id(self._lib)
        cached = trie._c_handles.get(lib_id)
        if cached is not None:
            return cached[0]

        n_nodes = len(trie.children)
        if n_nodes <= 0:
            return None
        ch_arr = array.array("i", [-1]) * (n_nodes * 26)
        for u, cmap in enumerate(trie.children):
            base = u * 26
            for k, v in cmap.items():
                ch_arr[base + k] = v

        min_sub = array.array("f", [99.0]) * n_nodes
        for u in range(n_nodes - 1, -1, -1):
            best = min((c.prior_cost for c in trie.completions_at[u]), default=99.0)
            for v in trie.children[u].values():
                if min_sub[v] < best:
                    best = min_sub[v]
            min_sub[u] = 0.0 if best > 50.0 else best

        comp_off = array.array("i", [0])
        all_comps: list[_TrieCompletion] = []
        for u in range(n_nodes):
            all_comps.extend(trie.completions_at[u])
            comp_off.append(len(all_comps))
        n_comps = len(all_comps)
        if n_comps <= 0:
            return None

        has_bg = bool(trie.bigram_costs)
        if has_bg:
            syl_set = set(trie.bigram_costs.keys())
            for c in all_comps:
                if c.first_syl:
                    syl_set.add(c.first_syl)
                if c.last_syl:
                    syl_set.add(c.last_syl)
            syl_list = sorted(syl_set)
            syl_to_id = {s: i for i, s in enumerate(syl_list)}
            n_syls = len(syl_list)
            bg1 = array.array("f", [0.0]) * (n_syls * n_syls)
            bg2 = array.array("f", [0.0]) * (n_syls * n_syls)
            for i, ps in enumerate(syl_list):
                row = trie.bigram_costs.get(ps) or {}
                base = i * n_syls
                for j, ns in enumerate(syl_list):
                    bc = row.get(ns)
                    bg1[base + j] = (_LOOP_BOUNDARY_COST + bc) if bc is not None else (_LOOP_BOUNDARY_COST + _UNSEEN_BIGRAM_COST)
                    bg2[base + j] = (_PHRASE_LOOP_BOUNDARY_COST + bc) if bc is not None else (_PHRASE_LOOP_BOUNDARY_COST + 0.85)
        else:
            syl_to_id = {}
            n_syls = 0
            bg1 = array.array("f", [0.0])
            bg2 = array.array("f", [0.0])

        str_off = array.array("i", [0])
        c_prior = array.array("f")
        c_fs = array.array("i")
        c_ls = array.array("i")
        c_ns = array.array("i")
        c_loop = array.array("B")
        chunks: list[bytes] = []
        pos = 0
        for c in all_comps:
            eb = c.text.encode("utf-8")
            chunks.append(eb)
            pos += len(eb)
            str_off.append(pos)
            c_prior.append(c.prior_cost)
            c_fs.append(syl_to_id.get(c.first_syl, -1) if has_bg else -1)
            c_ls.append(syl_to_id.get(c.last_syl, -1) if has_bg else -1)
            c_ns.append(c.n_syl)
            c_loop.append(1 if c.can_loop else 0)
        pool = b"".join(chunks) or b"\x00"

        ptr_i = lambda a: (ctypes.c_int32 * len(a)).from_buffer(a)
        ptr_f = lambda a: (ctypes.c_float * len(a)).from_buffer(a)
        ptr_b = lambda a: (ctypes.c_uint8 * len(a)).from_buffer(a)

        handle = self._trie_create_fn(
            n_nodes,
            ptr_i(ch_arr),
            ptr_f(min_sub),
            ptr_i(comp_off),
            n_comps,
            ptr_i(str_off),
            len(pool),
            pool,
            ptr_f(c_prior),
            ptr_i(c_fs),
            ptr_i(c_ls),
            ptr_i(c_ns),
            ptr_b(c_loop),
            n_syls,
            ptr_f(bg1) if n_syls > 0 else None,
            ptr_f(bg2) if n_syls > 0 else None,
        )
        if not handle:
            return None
        destroy_fn = self._trie_destroy_fn
        lib_ref = self._lib

        def _cleanup(ptr_val: int, _keep_lib: Any = lib_ref) -> None:
            destroy_fn(ctypes.c_void_p(ptr_val))

        fin = weakref.finalize(trie, _cleanup, int(handle))
        trie._c_handles[lib_id] = (int(handle), fin)
        return int(handle)

    def decode_single_native(
        self,
        raw_points: Sequence[dict[str, Any]],
        layout: KeyLayout,
        trie: "_PrefixTrie",
        loop_syllables: bool,
        beam_width: int,
        top_k: int,
        max_syllables: int = 10,
    ) -> list[DecodedCandidate] | None:
        if not self.has_native_trie_decoder:
            return None
        raw_arr, n_raw = self._pack_raw_points(raw_points, layout)
        if n_raw < 2:
            return []
        keys_buf = self._make_keys_buf(layout)
        raw_buf = (ctypes.c_float * len(raw_arr)).from_buffer(raw_arr)
        frames_buf = (ctypes.c_float * (4 * 224))()
        is_tap = ctypes.c_int(0)
        path_len = ctypes.c_float(0.0)
        try:
            t_frames = int(
                self._resample_fn(
                    raw_buf,
                    n_raw,
                    keys_buf,
                    26,
                    frames_buf,
                    224,
                    ctypes.byref(is_tap),
                    ctypes.byref(path_len),
                )
            )
        except Exception:
            return None
        if t_frames <= 0 or is_tap.value != 0:
            return []

        lp_buf = (ctypes.c_float * (27 * t_frames))()
        try:
            rc = int(self._score_fn(frames_buf, t_frames, keys_buf, 26, lp_buf))
        except Exception:
            return None
        if rc != 0:
            return None

        c_trie = self._get_or_create_c_trie(trie)
        if not c_trie:
            return None

        k_cap = max(1, int(top_k))
        out_txt = ctypes.create_string_buffer(k_cap * 128)
        out_costs = (ctypes.c_float * (k_cap * 3))()
        ac_scale = 0.55
        pr_scale = 0.75 if loop_syllables else 0.45
        try:
            n_out = int(
                self._decode_trie_fn(
                    ctypes.c_void_p(c_trie),
                    lp_buf,
                    t_frames,
                    1 if loop_syllables else 0,
                    max(16, int(beam_width)),
                    max(1, int(max_syllables)),
                    ac_scale,
                    pr_scale,
                    k_cap,
                    out_txt,
                    out_costs,
                )
            )
        except Exception:
            return None
        if n_out < 0:
            return None

        out: list[DecodedCandidate] = []
        raw_bytes = out_txt.raw
        for idx in range(n_out):
            txt_b = raw_bytes[idx * 128 : (idx + 1) * 128].split(b"\x00", 1)[0]
            text = txt_b.decode("utf-8", errors="replace")
            if not text:
                continue
            tot = float(out_costs[3 * idx])
            sp = float(out_costs[3 * idx + 1])
            pr = float(out_costs[3 * idx + 2])
            out.append(
                DecodedCandidate(
                    text=text,
                    cost=round(tot, 4),
                    spatial_cost=round(sp, 4),
                    prior_cost=round(pr, 4),
                )
            )
        return out

    def encode_stream(
        self,
        hand: str,
        raw_points: Sequence[dict[str, Any]],
        layout: KeyLayout,
    ) -> EncodedStream | None:
        base = self._fallback.encode_stream(hand, raw_points, layout)
        if base is None or self._score_fn is None or not base.points:
            return base

        keys_buf = self._make_keys_buf(layout)

        # When backed by the real C .so resampler, score dense uniform frames first so dilated
        # TCN receptive fields stay calibrated on 2-cursor dual-trackpad streams too.
        if self._resample_fn is not None:
            raw_arr, n_raw = self._pack_raw_points(raw_points, layout)
            if n_raw >= 1:
                raw_buf = (ctypes.c_float * len(raw_arr)).from_buffer(raw_arr)
                frames_buf = (ctypes.c_float * (4 * 224))()
                is_tap = ctypes.c_int(0)
                plen = ctypes.c_float(0.0)
                try:
                    t_frames = int(
                        self._resample_fn(
                            raw_buf,
                            n_raw,
                            keys_buf,
                            26,
                            frames_buf,
                            224,
                            ctypes.byref(is_tap),
                            ctypes.byref(plen),
                        )
                    )
                    if t_frames > 0:
                        lp_dense = (ctypes.c_float * (27 * t_frames))()
                        if int(self._score_fn(frames_buf, t_frames, keys_buf, 26, lp_dense)) == 0:
                            dense_pts = [
                                (
                                    float(frames_buf[4 * t]),
                                    float(frames_buf[4 * t + 1]),
                                    float(frames_buf[4 * t + 2]),
                                    int(round(float(frames_buf[4 * t + 3]))),
                                )
                                for t in range(t_frames)
                            ]
                            dense_rows = [
                                tuple(float(lp_dense[27 * t + c]) for c in range(27))
                                for t in range(t_frames)
                            ]
                            wp_rows: list[tuple[float, ...]] = []
                            for wp in base.points:
                                best_t = min(
                                    range(t_frames),
                                    key=lambda ti: (
                                        (0.0 if dense_pts[ti][3] == wp.seg else 25.0)
                                        + _dist_sq(wp.x, wp.y, dense_pts[ti][0], dense_pts[ti][1])
                                        + 1e-5 * abs(wp.t - dense_pts[ti][2])
                                    ),
                                )
                                wp_rows.append(dense_rows[best_t])
                            return EncodedStream(
                                hand=base.hand,
                                points=base.points,
                                is_tap=base.is_tap,
                                is_long_rest=base.is_long_rest,
                                num_segments=base.num_segments,
                                path_length=base.path_length,
                                duration_ms=base.duration_ms,
                                key_posteriors=tuple(wp_rows),
                            )
                except Exception:
                    return base

        m = len(base.points)
        pts_buf = (ctypes.c_float * (4 * m))()
        for i, wp in enumerate(base.points):
            off = 4 * i
            pts_buf[off] = wp.x
            pts_buf[off + 1] = wp.y
            pts_buf[off + 2] = wp.t
            pts_buf[off + 3] = float(wp.seg)

        out_buf = (ctypes.c_float * (27 * m))()
        try:
            rc = int(self._score_fn(pts_buf, m, keys_buf, 26, out_buf))
        except Exception:
            return base
        if rc != 0:
            return base

        rows = [tuple(float(out_buf[27 * i + c]) for c in range(27)) for i in range(m)]
        return EncodedStream(
            hand=base.hand,
            points=base.points,
            is_tap=base.is_tap,
            is_long_rest=base.is_long_rest,
            num_segments=base.num_segments,
            path_length=base.path_length,
            duration_ms=base.duration_ms,
            key_posteriors=tuple(rows),
        )


@dataclass(frozen=True)
class _TrieCompletion:
    """One word or segmented Mandarin phrase skeleton terminating at a letter-Trie node."""

    text: str
    prior_cost: float
    first_syl: str
    last_syl: str
    n_syl: int
    can_loop: bool


class _PrefixTrie:
    """Compact flat-array Prefix-Trie supporting multiple homographic Mandarin segmentations."""

    __slots__ = ("children", "completions_at", "bigram_costs", "version", "_c_handles", "__weakref__")

    def __init__(self, version: str = ""):
        self.version = version
        self.children: list[dict[int, int]] = [{}]
        self.completions_at: list[tuple[_TrieCompletion, ...]] = [()]
        self.bigram_costs: dict[str, dict[str, float]] = {}
        self._c_handles: dict[int, tuple[int, Any]] = {}

    def insert(
        self,
        raw_letters: str,
        completion: _TrieCompletion,
        max_per_node: int = 2,
    ) -> None:
        node = 0
        children = self.children
        for ch in raw_letters:
            code = ord(ch) - 97
            if not (0 <= code < 26):
                return
            nxt = children[node].get(code)
            if nxt is None:
                nxt = len(children)
                children[node][code] = nxt
                children.append({})
                self.completions_at.append(())
            node = nxt

        existing = list(self.completions_at[node])
        replaced = False
        for idx, item in enumerate(existing):
            if item.text == completion.text:
                if completion.prior_cost < item.prior_cost or (completion.can_loop and not item.can_loop):
                    existing[idx] = _TrieCompletion(
                        text=completion.text,
                        prior_cost=min(item.prior_cost, completion.prior_cost),
                        first_syl=completion.first_syl,
                        last_syl=completion.last_syl,
                        n_syl=completion.n_syl,
                        can_loop=item.can_loop or completion.can_loop,
                    )
                replaced = True
                break
        if not replaced:
            existing.append(completion)
        existing.sort(key=lambda c: (c.prior_cost, c.n_syl, c.text))
        self.completions_at[node] = tuple(existing[:max_per_node])

    def transition_cost(self, prev_last_syl: str, next_first_syl: str, next_n_syl: int = 1) -> float:
        if not prev_last_syl:
            return 0.0
        base_loop = _PHRASE_LOOP_BOUNDARY_COST if next_n_syl >= 2 else _LOOP_BOUNDARY_COST
        row = self.bigram_costs.get(prev_last_syl)
        if row is not None:
            bc = row.get(next_first_syl)
            if bc is not None:
                return base_loop + bc
        return base_loop + (0.85 if next_n_syl >= 2 else _UNSEEN_BIGRAM_COST)


def build_english_trie(version: str, entries: Sequence[Sequence[Any]]) -> _PrefixTrie:
    trie = _PrefixTrie(version=version)
    valid: list[tuple[str, float]] = []
    max_log = 1.0
    for row in entries:
        if len(row) < 2:
            continue
        word = str(row[0]).strip().lower()
        if len(word) < 2 or not word.isalpha() or not word.isascii():
            continue
        try:
            freq = max(1.0, float(row[1]))
        except (TypeError, ValueError):
            freq = 1.0
        lf = math.log1p(freq)
        if lf > max_log:
            max_log = lf
        valid.append((word, lf))
    for word, lf in valid:
        prior_cost = 2.35 * (1.0 - (lf / max_log))
        trie.insert(
            word,
            _TrieCompletion(
                text=word,
                prior_cost=prior_cost,
                first_syl=word,
                last_syl=word,
                n_syl=1,
                can_loop=False,
            ),
            max_per_node=1,
        )
    return trie


def build_mandarin_syllable_trie(
    version: str = "mandarin-phrase-v2.2",
    phrase_entries: Sequence[Sequence[Any]] | None = None,
    bigram_table: dict[str, list[list[Any]]] | None = None,
) -> _PrefixTrie:
    """Build hybrid Mandarin Phrase-Skeleton + Bigram-Loop Trie."""
    trie = _PrefixTrie(version=version)

    # 1. Insert all 411 closed Mandarin syllables (all eligible for open-sentence looping)
    for syl, prior_cost in MANDARIN_SYLLABLE_PRIORS.items():
        trie.insert(
            syl,
            _TrieCompletion(
                text=syl,
                prior_cost=prior_cost,
                first_syl=syl,
                last_syl=syl,
                n_syl=1,
                can_loop=True,
            ),
            max_per_node=3,
        )

    # 2. Insert real Rime multi-syllable phrase skeletons
    source_phrases: Sequence[Sequence[Any]] = (
        phrase_entries if phrase_entries is not None else _BASELINE_PHRASE_SKELETONS
    )
    parsed_phrases: list[tuple[str, str, list[str], float, int]] = []
    max_log_by_len: dict[int, float] = {}
    derived_bigrams: dict[str, dict[str, float]] = {}

    for rank_idx, row in enumerate(source_phrases):
        if len(row) < 2:
            continue
        skeleton = str(row[0]).strip().lower().strip("'")
        if not skeleton:
            continue
        syls = [part for part in skeleton.split("'") if part]
        if not (1 <= len(syls) <= 8):
            continue
        if not all(s in _MANDARIN_SYLLABLE_SET for s in syls):
            continue
        raw_letters = "".join(syls)
        if len(raw_letters) < 2:
            continue
        try:
            wt = max(1.0, float(row[1]))
        except (TypeError, ValueError):
            wt = 1.0
        lf = math.log1p(wt)
        b_len = min(4, len(syls))
        if lf > max_log_by_len.get(b_len, 1.0):
            max_log_by_len[b_len] = lf
        parsed_phrases.append((raw_letters, "'".join(syls), syls, lf, rank_idx))
        if bigram_table is None and len(syls) >= 2:
            for i in range(len(syls) - 1):
                rmap = derived_bigrams.setdefault(syls[i], {})
                rmap[syls[i + 1]] = rmap.get(syls[i + 1], 0.0) + wt

    two_syl_rank = 0
    for raw_letters, skeleton, syls, lf, _rank_idx in parsed_phrases:
        n_syl = len(syls)
        m_log = max_log_by_len.get(min(4, n_syl), 1.0)
        if n_syl == 1:
            prior_cost = min(MANDARIN_SYLLABLE_PRIORS.get(skeleton, 0.42), 1.50 * (1.0 - lf / m_log))
            can_loop = True
        else:
            if n_syl == 2:
                two_syl_rank += 1
            prior_cost = 1.45 * (1.0 - (lf / m_log))
            can_loop = (n_syl == 2)
        trie.insert(
            raw_letters,
            _TrieCompletion(
                text=skeleton,
                prior_cost=prior_cost,
                first_syl=syls[0],
                last_syl=syls[-1],
                n_syl=n_syl,
                can_loop=can_loop,
            ),
            max_per_node=3,
        )

    # 3. Populate syllable Bigram transition cost table
    bg_costs: dict[str, dict[str, float]] = {}
    if bigram_table is not None:
        for prev_syl, pairs in bigram_table.items():
            if not pairs:
                continue
            max_bg_log = max(math.log1p(max(1.0, float(p[1]))) for p in pairs if len(p) >= 2) if pairs else 1.0
            max_bg_log = max(1.0, max_bg_log)
            dest: dict[str, float] = {}
            for pair in pairs:
                if len(pair) < 2:
                    continue
                nxt = str(pair[0])
                cnt_log = math.log1p(max(1.0, float(pair[1])))
                dest[nxt] = 0.08 + 0.52 * (1.0 - cnt_log / max_bg_log)
            if dest:
                bg_costs[prev_syl] = dest
    else:
        for prev_syl, next_map in derived_bigrams.items():
            max_bg_log = max(1.0, max(math.log1p(v) for v in next_map.values()))
            bg_costs[prev_syl] = {
                nxt: 0.08 + 0.52 * (1.0 - math.log1p(cnt) / max_bg_log)
                for nxt, cnt in next_map.items()
            }
    trie.bigram_costs = bg_costs
    return trie


_DEFAULT_MANDARIN_TRIE = build_mandarin_syllable_trie()


class _StreamCostTable:
    """Lazy-memoized anisotropic spatial + SHARK2 direction-shape + optional CTC posterior costs."""

    __slots__ = ("stream", "centers", "m", "posteriors", "_start_cache", "_step_cache", "_tail_cache")

    def __init__(self, stream: EncodedStream, layout: KeyLayout):
        self.stream = stream
        self.centers = layout.centers
        self.m = len(stream.points)
        self.posteriors = stream.key_posteriors
        self._start_cache: dict[tuple[int, int], float] = {}
        self._step_cache: dict[tuple[int, int, int, int], float] = {}
        self._tail_cache: dict[tuple[int, int], float] = {}

    def _ctc_nll(self, pt_idx: int, key_idx: int) -> float:
        if self.posteriors is None:
            return 0.0
        lp = self.posteriors[pt_idx][key_idx]
        return max(0.0, min(6.5, -lp))

    def start_cost(self, key_idx: int, target_idx: int = 0) -> float:
        ck = (key_idx, target_idx)
        cached = self._start_cache.get(ck)
        if cached is not None:
            return cached
        pts = self.stream.points
        kx, ky = self.centers[key_idx]
        p = pts[target_idx]
        geom = p.weight * _aniso_anchor_cost(p.x, p.y, kx, ky)
        if target_idx > 0:
            for s in range(target_idx):
                geom += 0.42 * pts[s].weight * _aniso_anchor_cost(pts[s].x, pts[s].y, kx, ky)
        if self.posteriors is not None:
            cost = 0.38 * geom + 0.62 * self._ctc_nll(target_idx, key_idx)
        else:
            cost = geom
        self._start_cache[ck] = cost
        return cost

    def step_cost(self, prev_key: int, next_key: int, i_from: int, i_to: int) -> float:
        ck = (prev_key, next_key, i_from, i_to)
        cached = self._step_cache.get(ck)
        if cached is not None:
            return cached

        pts = self.stream.points
        nx, ny = self.centers[next_key]
        if prev_key == next_key:
            p = pts[i_to]
            dwell_bonus = -0.20 if p.dwell else 0.36
            geom = max(0.05, 0.32 * _aniso_node_cost(p.x, p.y, nx, ny) + dwell_bonus)
            cost = (0.40 * geom + 0.60 * self._ctc_nll(i_to, next_key)) if self.posteriors is not None else geom
            self._step_cache[ck] = cost
            return cost

        px, py = self.centers[prev_key]
        p_from = pts[i_from]
        p_to = pts[i_to]

        # Lift-and-reland across distinct sub-strokes on the same pad: no fake mid-air corridor
        if p_from.seg != p_to.seg:
            geom = max(0.75, p_to.weight) * _aniso_anchor_cost(p_to.x, p_to.y, nx, ny)
            for m_idx in range(i_from + 1, i_to):
                pm = pts[m_idx]
                if pm.seg == p_from.seg:
                    geom += 0.85 * pm.weight * _aniso_node_cost(pm.x, pm.y, px, py)
                elif pm.seg == p_to.seg:
                    geom += 0.60 * pm.weight * _aniso_node_cost(pm.x, pm.y, nx, ny)
                else:
                    geom += 2.50 + 0.5 * pm.weight * min(
                        _aniso_node_cost(pm.x, pm.y, px, py),
                        _aniso_node_cost(pm.x, pm.y, nx, ny),
                    )
            cost = (0.42 * geom + 0.58 * self._ctc_nll(i_to, next_key)) if self.posteriors is not None else geom
            self._step_cache[ck] = cost
            return cost

        # Same continuous surface sub-stroke: anisotropic node + corridor + SHARK2 direction cosine
        is_seg_end = (i_to == self.m - 1) or (pts[i_to + 1].seg != p_to.seg)
        if is_seg_end:
            node_term = p_to.weight * _aniso_anchor_cost(p_to.x, p_to.y, nx, ny)
        else:
            w_mid = max(0.52, min(1.15, p_to.weight))
            node_term = w_mid * _aniso_node_cost(p_to.x, p_to.y, nx, ny)

        corridor_term = 0.0
        seg_d2 = _dist_sq(px, py, nx, ny)
        sub_arc_len = 0.0
        prev_wx, prev_wy = p_from.x, p_from.y
        for m_idx in range(i_from + 1, i_to):
            pm = pts[m_idx]
            sub_arc_len += math.hypot(pm.x - prev_wx, pm.y - prev_wy)
            prev_wx, prev_wy = pm.x, pm.y
            corridor_term += pm.weight * _point_to_seg_aniso_cost(pm.x, pm.y, px, py, nx, ny)
            if (pm.dwell or pm.weight >= 0.88) and seg_d2 >= 4.0:
                if _dist_sq(pm.x, pm.y, px, py) > 1.30 and _dist_sq(pm.x, pm.y, nx, ny) > 1.30:
                    corridor_term += 0.34 * pm.weight
        if i_to > i_from + 1:
            sub_arc_len += math.hypot(p_to.x - prev_wx, p_to.y - prev_wy)
            chord_len = math.hypot(p_to.x - p_from.x, p_to.y - p_from.y)
            ref_span = max(chord_len, math.sqrt(seg_d2))
            folded_excess = sub_arc_len - ref_span - 0.38
            if folded_excess > 0.0:
                corridor_term += 1.15 * min(4.0, folded_excess)

        # SHARK2 translation- & scale-invariant direction cosine shape channel
        shape_term = 0.0
        if i_to > i_from:
            kvx = nx - px
            kvy = ny - py
            k_len = math.hypot(kvx, kvy)
            tvx = p_to.x - p_from.x
            tvy = p_to.y - p_from.y
            t_len = math.hypot(tvx, tvy)
            if k_len >= 0.45 and t_len >= 0.26:
                cos_dir = max(-1.0, min(1.0, (kvx * tvx + kvy * tvy) / (k_len * t_len)))
                shape_term = _SHAPE_CHANNEL_WEIGHT * (1.0 - cos_dir)
            elif k_len >= 1.35 and t_len < 0.22:
                shape_term = 0.52
        else:
            # Mapping two distinct keys onto the exact same waypoint (corner undershoot slack)
            k_len = math.hypot(nx - px, ny - py)
            shape_term = 0.32 * min(2.5, k_len)

        geom = node_term + corridor_term + shape_term
        cost = (0.40 * geom + 0.60 * self._ctc_nll(i_to, next_key)) if self.posteriors is not None else geom
        self._step_cache[ck] = cost
        return cost

    def tail_cost(self, last_key: int, idx: int) -> float:
        if idx >= self.m - 1:
            return 0.0
        ck = (last_key, idx)
        cached = self._tail_cache.get(ck)
        if cached is not None:
            return cached
        pts = self.stream.points
        kx, ky = self.centers[last_key]
        p_cur = pts[idx]
        cur_seg = p_cur.seg
        cost = 0.0
        prev_x, prev_y = p_cur.x, p_cur.y
        for m_idx in range(idx + 1, self.m):
            pm = pts[m_idx]
            if pm.seg != cur_seg:
                cost += 2.20 + pm.weight * _aniso_node_cost(pm.x, pm.y, kx, ky)
            else:
                hop = math.hypot(pm.x - prev_x, pm.y - prev_y)
                if m_idx == self.m - 1 and idx == self.m - 2 and hop < 0.55:
                    w_tail = 0.55 * pm.weight
                    extra_travel = 0.0
                else:
                    w_tail = pm.weight
                    extra_travel = 1.25 * max(0.0, hop - 0.65)
                cost += w_tail * _aniso_anchor_cost(pm.x, pm.y, kx, ky) + extra_travel
                prev_x, prev_y = pm.x, pm.y
        self._tail_cache[ck] = cost
        return cost


def _temporal_order_penalty(prev_t: float, next_t: float) -> float:
    if prev_t <= 0.0 or next_t <= 0.0:
        return 0.0
    reversal = prev_t - next_t - _TEMPORAL_GRACE_MS
    if reversal <= 0.0:
        return 0.0
    norm = reversal / _TEMPORAL_SCALE_MS
    return 1.25 * norm * norm


def _decode_single_stream_trie(
    table: _StreamCostTable,
    trie: _PrefixTrie,
    loop_syllables: bool,
    beam_width: int,
    top_k: int,
    max_depth: int,
    max_syllables: int = 10,
) -> list[DecodedCandidate]:
    """1-Cursor beam search over English Prefix-Trie or Mandarin Phrase-Skeleton + Bigram Trie."""
    m = table.m
    pts = table.stream.points
    children = trie.children
    completions_at = trie.completions_at

    # StateKey: (node, wp_idx, committed_prefix)
    # StateVal: (spatial_cost, prior_cost, last_key_idx, prev_last_syl, syl_count)
    StateKey = tuple[int, int, str]
    StateVal = tuple[float, float, int, str, int]

    beam: dict[StateKey, StateVal] = {}
    max_start_idx = 1 if (m >= 3 and not pts[0].seg_is_tap and pts[1].seg == pts[0].seg) else 0

    def _expand_loops(
        target: dict[StateKey, StateVal],
        node: int,
        wp_idx: int,
        prefix: str,
        sc: float,
        pc: float,
        key_idx: int,
        prev_syl: str,
        sn: int,
    ) -> None:
        st = (node, wp_idx, prefix)
        prev = target.get(st)
        if prev is None or (sc + pc) < (prev[0] + prev[1]):
            target[st] = (sc, pc, key_idx, prev_syl, sn)
        if not loop_syllables:
            return
        for comp in completions_at[node]:
            if not comp.can_loop or (sn + comp.n_syl) > max_syllables:
                continue
            trans = trie.transition_cost(prev_syl, comp.first_syl, comp.n_syl)
            new_pc = pc + comp.prior_cost + trans
            joined = f"{prefix}'{comp.text}" if prefix else comp.text
            lst = (0, wp_idx, joined)
            prev_l = target.get(lst)
            if prev_l is None or (sc + new_pc) < (prev_l[0] + prev_l[1]):
                target[lst] = (sc, new_pc, key_idx, comp.last_syl, sn + comp.n_syl)

    for key_idx, child_node in children[0].items():
        for s_idx in range(max_start_idx + 1):
            sc = table.start_cost(key_idx, s_idx)
            if sc > 13.0:
                continue
            _expand_loops(beam, child_node, s_idx, "", sc, 0.0, key_idx, "", 0)

    results: dict[str, tuple[float, float, float]] = {}

    def _harvest(states: dict[StateKey, StateVal]) -> None:
        for (node, idx, prefix), (sc, pc, last_k, prev_syl, sn) in states.items():
            if loop_syllables and node == 0 and prefix:
                tail = table.tail_cost(last_k, idx)
                total_sc = sc + tail
                total = total_sc + pc
                old = results.get(prefix)
                if old is None or total < old[0]:
                    results[prefix] = (total, total_sc, pc)
                continue

            comps = completions_at[node]
            if not comps:
                continue
            tail = table.tail_cost(last_k, idx)
            total_sc = sc + tail
            for comp in comps:
                if loop_syllables:
                    if (sn + comp.n_syl) > max_syllables:
                        continue
                    trans = trie.transition_cost(prev_syl, comp.first_syl, comp.n_syl)
                    full_pc = pc + comp.prior_cost + trans
                    out_txt = f"{prefix}'{comp.text}" if prefix else comp.text
                else:
                    full_pc = pc + comp.prior_cost
                    out_txt = comp.text
                total = total_sc + full_pc
                old = results.get(out_txt)
                if old is None or total < old[0]:
                    results[out_txt] = (total, total_sc, full_pc)

    if len(beam) > beam_width:
        beam = dict(sorted(beam.items(), key=lambda kv: kv[1][0] + kv[1][1])[:beam_width])
    _harvest(beam)

    max_jump = max(4, min(11, (m // 3) + 3))
    max_spatial_cost = max(32.0, 18.0 + 1.45 * table.stream.path_length)
    for _depth in range(2, max_depth + 1):
        if not beam:
            break
        nxt_beam: dict[StateKey, StateVal] = {}
        for (node, idx, prefix), (sc, pc, last_k, prev_syl, sn) in beam.items():
            node_children = children[node]
            if not node_children:
                continue
            hi = min(m - 1, idx + max_jump)
            for key_idx, child_node in node_children.items():
                kx, ky = table.centers[key_idx]
                min_d2 = min(_dist_sq(pts[j].x, pts[j].y, kx, ky) for j in range(idx, hi + 1))
                if key_idx != last_k and min_d2 > 9.6:
                    continue

                j_candidates = (idx, min(m - 1, idx + 1)) if key_idx == last_k else range(idx, hi + 1)
                for j in j_candidates:
                    if pts[idx].seg_is_tap and j == idx and key_idx != last_k:
                        continue
                    step = table.step_cost(last_k, key_idx, idx, j)
                    new_sc = sc + step
                    if new_sc > max_spatial_cost:
                        continue
                    _expand_loops(nxt_beam, child_node, j, prefix, new_sc, pc, key_idx, prev_syl, sn)

        if not nxt_beam:
            break
        if len(nxt_beam) > beam_width:
            ordered = sorted(nxt_beam.items(), key=lambda kv: kv[1][0] + kv[1][1])
            pruned: dict[StateKey, StateVal] = {}
            per_prefix: dict[tuple[int, str], int] = {}
            for sk, sv in ordered:
                pk = (sk[0], sk[2])
                cnt = per_prefix.get(pk, 0)
                if cnt >= 2:
                    continue
                per_prefix[pk] = cnt + 1
                pruned[sk] = sv
                if len(pruned) >= beam_width:
                    break
            nxt_beam = pruned
        beam = nxt_beam
        _harvest(beam)

    ranked = sorted(results.items(), key=lambda kv: (kv[1][0], kv[0]))[:top_k]
    return [
        DecodedCandidate(text=txt, cost=round(tot, 4), spatial_cost=round(sc, 4), prior_cost=round(pc, 4))
        for txt, (tot, sc, pc) in ranked
    ]


def _decode_dual_stream_trie(
    left_table: _StreamCostTable,
    right_table: _StreamCostTable,
    trie: _PrefixTrie,
    loop_syllables: bool,
    beam_width: int,
    top_k: int,
    max_depth: int,
    max_syllables: int = 10,
) -> list[DecodedCandidate]:
    """2-Cursor `(idx_L, idx_R)` shared-Trie beam search synthesizing ONE word/phrase."""
    m_l = left_table.m
    m_r = right_table.m
    pts_l = left_table.stream.points
    pts_r = right_table.stream.points
    children = trie.children
    completions_at = trie.completions_at

    def _unused_stream_cost(tbl: _StreamCostTable) -> float:
        s = tbl.stream
        if s.is_tap:
            return 0.65 if s.is_long_rest else 2.60
        return 4.5 + 1.8 * s.path_length + 1.5 * max(0, s.num_segments - 1)

    unused_l_penalty = _unused_stream_cost(left_table)
    unused_r_penalty = _unused_stream_cost(right_table)

    StateKey = tuple[int, int, int, str]
    StateVal = tuple[float, float, int, int, float, str, int]

    beam: dict[StateKey, StateVal] = {}

    def _put(
        target: dict[StateKey, StateVal],
        node: int,
        il: int,
        ir: int,
        prefix: str,
        sc: float,
        pc: float,
        kl: int,
        kr: int,
        lt: float,
        prev_syl: str,
        sn: int,
    ) -> None:
        sk = (node, il, ir, prefix)
        old = target.get(sk)
        if old is None or (sc + pc) < (old[0] + old[1]):
            target[sk] = (sc, pc, kl, kr, lt, prev_syl, sn)
        if not loop_syllables:
            return
        for comp in completions_at[node]:
            if not comp.can_loop or (sn + comp.n_syl) > max_syllables:
                continue
            trans = trie.transition_cost(prev_syl, comp.first_syl, comp.n_syl)
            npc = pc + comp.prior_cost + trans
            joined = f"{prefix}'{comp.text}" if prefix else comp.text
            lsk = (0, il, ir, joined)
            old_l = target.get(lsk)
            if old_l is None or (sc + npc) < (old_l[0] + old_l[1]):
                target[lsk] = (sc, npc, kl, kr, lt, comp.last_syl, sn + comp.n_syl)

    for key_idx, child_node in children[0].items():
        sc_l = left_table.start_cost(key_idx, 0)
        if sc_l <= 13.0:
            _put(beam, child_node, 0, -1, "", sc_l, 0.0, key_idx, -1, pts_l[0].t, "", 0)
        sc_r = right_table.start_cost(key_idx, 0)
        if sc_r <= 13.0:
            _put(beam, child_node, -1, 0, "", sc_r, 0.0, -1, key_idx, pts_r[0].t, "", 0)

    results: dict[str, tuple[float, float, float]] = {}

    def _harvest(states: dict[StateKey, StateVal]) -> None:
        for (node, il, ir, prefix), (sc, pc, kl, kr, _lt, prev_syl, sn) in states.items():
            tail_l = unused_l_penalty if il < 0 else left_table.tail_cost(kl, il)
            tail_r = unused_r_penalty if ir < 0 else right_table.tail_cost(kr, ir)
            total_sc = sc + tail_l + tail_r

            if loop_syllables and node == 0 and prefix:
                total = total_sc + pc
                old = results.get(prefix)
                if old is None or total < old[0]:
                    results[prefix] = (total, total_sc, pc)
                continue

            comps = completions_at[node]
            if not comps:
                continue
            for comp in comps:
                if loop_syllables:
                    if (sn + comp.n_syl) > max_syllables:
                        continue
                    trans = trie.transition_cost(prev_syl, comp.first_syl, comp.n_syl)
                    full_pc = pc + comp.prior_cost + trans
                    out_text = f"{prefix}'{comp.text}" if prefix else comp.text
                else:
                    full_pc = pc + comp.prior_cost
                    out_text = comp.text
                total = total_sc + full_pc
                old = results.get(out_text)
                if old is None or total < old[0]:
                    results[out_text] = (total, total_sc, full_pc)

    if len(beam) > beam_width:
        beam = dict(sorted(beam.items(), key=lambda kv: kv[1][0] + kv[1][1])[:beam_width])
    _harvest(beam)

    jump_l = max(3, min(10, (m_l // 3) + 3))
    jump_r = max(3, min(10, (m_r // 3) + 3))
    max_dual_sc = max(36.0, 20.0 + 1.45 * (left_table.stream.path_length + right_table.stream.path_length))

    for _depth in range(2, max_depth + 1):
        if not beam:
            break
        nxt_beam: dict[StateKey, StateVal] = {}
        for (node, il, ir, prefix), (sc, pc, kl, kr, lt, prev_syl, sn) in beam.items():
            node_children = children[node]
            if not node_children:
                continue
            for key_idx, child_node in node_children.items():
                kx, ky = left_table.centers[key_idx]
                if il < 0:
                    step_l = left_table.start_cost(key_idx, 0)
                    if step_l <= 12.5:
                        t_l = pts_l[0].t
                        new_sc = sc + step_l + _temporal_order_penalty(lt, t_l)
                        if new_sc <= max_dual_sc:
                            _put(nxt_beam, child_node, 0, ir, prefix, new_sc, pc, key_idx, kr, t_l, prev_syl, sn)
                else:
                    hi_l = min(m_l - 1, il + jump_l)
                    min_dl = min(_dist_sq(pts_l[j].x, pts_l[j].y, kx, ky) for j in range(il, hi_l + 1))
                    if key_idx == kl or min_dl <= 9.6:
                        j_iter = (il, min(m_l - 1, il + 1)) if (key_idx == kl and il + 1 < m_l) else (
                            (il,) if key_idx == kl else range(il, hi_l + 1)
                        )
                        for jl in j_iter:
                            if pts_l[il].seg_is_tap and jl == il and key_idx != kl:
                                continue
                            step_l = left_table.step_cost(kl, key_idx, il, jl)
                            t_l = pts_l[jl].t
                            new_sc = sc + step_l + _temporal_order_penalty(lt, t_l)
                            if new_sc <= max_dual_sc:
                                _put(nxt_beam, child_node, jl, ir, prefix, new_sc, pc, key_idx, kr, t_l, prev_syl, sn)

                if ir < 0:
                    step_r = right_table.start_cost(key_idx, 0)
                    if step_r <= 12.5:
                        t_r = pts_r[0].t
                        new_sc = sc + step_r + _temporal_order_penalty(lt, t_r)
                        if new_sc <= max_dual_sc:
                            _put(nxt_beam, child_node, il, 0, prefix, new_sc, pc, kl, key_idx, t_r, prev_syl, sn)
                else:
                    hi_r = min(m_r - 1, ir + jump_r)
                    min_dr = min(_dist_sq(pts_r[j].x, pts_r[j].y, kx, ky) for j in range(ir, hi_r + 1))
                    if key_idx == kr or min_dr <= 9.6:
                        j_iter_r = (ir, min(m_r - 1, ir + 1)) if (key_idx == kr and ir + 1 < m_r) else (
                            (ir,) if key_idx == kr else range(ir, hi_r + 1)
                        )
                        for jr in j_iter_r:
                            if pts_r[ir].seg_is_tap and jr == ir and key_idx != kr:
                                continue
                            step_r = right_table.step_cost(kr, key_idx, ir, jr)
                            t_r = pts_r[jr].t
                            new_sc = sc + step_r + _temporal_order_penalty(lt, t_r)
                            if new_sc <= max_dual_sc:
                                _put(nxt_beam, child_node, il, jr, prefix, new_sc, pc, kl, key_idx, t_r, prev_syl, sn)

        if not nxt_beam:
            break
        if len(nxt_beam) > beam_width:
            ordered2 = sorted(nxt_beam.items(), key=lambda kv: kv[1][0] + kv[1][1])
            pruned2: dict[StateKey, StateVal] = {}
            per_prefix2: dict[tuple[int, str], int] = {}
            for sk, sv in ordered2:
                pk = (sk[0], sk[3])
                cnt = per_prefix2.get(pk, 0)
                if cnt >= 2:
                    continue
                per_prefix2[pk] = cnt + 1
                pruned2[sk] = sv
                if len(pruned2) >= beam_width:
                    break
            nxt_beam = pruned2
        beam = nxt_beam
        _harvest(beam)

    ranked = sorted(results.items(), key=lambda kv: (kv[1][0], kv[0]))[:top_k]
    return [
        DecodedCandidate(text=txt, cost=round(tot, 4), spatial_cost=round(sc, 4), prior_cost=round(pc, 4))
        for txt, (tot, sc, pc) in ranked
    ]


class SwipeDecoder:
    """Stateful SwipeDecoder caching the Opt-in English Trie and Rime Phrase-Skeleton + Bigram Trie."""

    def __init__(self, encoder: StrokeEncoder | None = None):
        self.encoder: StrokeEncoder = encoder or KinematicStrokeEncoder()
        self._en_trie: _PrefixTrie | None = None
        self._en_cache_key: tuple[str, int] = ("", 0)
        self._zh_trie: _PrefixTrie = _DEFAULT_MANDARIN_TRIE
        self._zh_cache_key: tuple[str, int] = ("default", 0)
        self._zh_known_phrases: set[str] = {sk for sk, _wt in _BASELINE_PHRASE_SKELETONS}
        self._use_native_ptrie: bool = isinstance(self.encoder, OptionalNativeSoCtcEncoder) and self.encoder.has_native_ptrie
        self._lazy_zh_paths: KBPaths | None = None

    @classmethod
    def for_paths(cls, paths: KBPaths, preload_mandarin: bool = True) -> "SwipeDecoder":
        kinematic = KinematicStrokeEncoder()
        opt_so = paths.bundles_dir / "swipe-ctc-encoder" / ("libkb_swipe_ctc" + ".so")
        ctc_enabled = True
        if paths.state_file.is_file():
            from .paths import load_state

            st = load_state(paths)
            if isinstance(st.get("enabledBundles"), list):
                ctc_enabled = "swipe-ctc-encoder" in st["enabledBundles"]
        dec = cls(encoder=kinematic)
        if opt_so.is_file() and ctc_enabled:
            ctc = OptionalNativeSoCtcEncoder(opt_so, fallback=kinematic)
            if ctc.available:
                dec = cls(encoder=ctc)
        dec._lazy_zh_paths = paths
        if preload_mandarin:
            try:
                if dec.has_native_ptrie and dec.set_mandarin_dict_sources(paths):
                    return dec
                ver, phrases, bigrams = get_pinyin_phrase_skeletons(paths)
                dec.set_mandarin_lexicon(ver, phrases, bigrams)
            except Exception:
                pass
        return dec

    @property
    def has_native_ptrie(self) -> bool:
        return isinstance(self.encoder, OptionalNativeSoCtcEncoder) and self.encoder.has_native_ptrie

    @property
    def has_english_lexicon(self) -> bool:
        return self._en_trie is not None

    def set_english_lexicon(self, version: str, entries: Sequence[Sequence[Any]]) -> None:
        key = (str(version), len(entries))
        if self._en_trie is not None and self._en_cache_key == key:
            return
        self._en_trie = build_english_trie(version, entries) if entries else None
        self._en_cache_key = key

    def clear_english_lexicon(self) -> None:
        self._en_trie = None
        self._en_cache_key = ("", 0)

    def set_mandarin_dict_sources(self, paths: KBPaths) -> bool:
        self._lazy_zh_paths = paths
        if not isinstance(self.encoder, OptionalNativeSoCtcEncoder) or not self.encoder.has_native_ptrie:
            return False
        dict_files, sig = list_mandarin_dict_files_and_sig(paths)
        try:
            paths.cache_dir.mkdir(parents=True, exist_ok=True)
            cache_bin: Path | None = paths.cache_dir / "pinyin-ptrie-v4.bin"
        except OSError:
            cache_bin = None
        ok = self.encoder.configure_mandarin_ptrie(dict_files, cache_bin, sig)
        if ok:
            self._use_native_ptrie = True
        return ok

    def set_mandarin_lexicon(
        self,
        version: str,
        phrase_entries: Sequence[Sequence[Any]],
        bigram_table: dict[str, list[list[Any]]] | None = None,
    ) -> None:
        self._use_native_ptrie = False
        key = (str(version), len(phrase_entries))
        if self._zh_cache_key == key:
            return
        self._zh_trie = build_mandarin_syllable_trie(version, phrase_entries, bigram_table)
        self._zh_known_phrases = {
            str(row[0]).strip().lower().strip("'")
            for row in phrase_entries
            if len(row) >= 2 and str(row[0]).strip()
        }
        self._zh_cache_key = key

    def _ensure_python_zh_trie(self) -> None:
        if self._zh_cache_key != ("default", 0) or self._lazy_zh_paths is None:
            return
        try:
            ver, phrases, bigrams = get_pinyin_phrase_skeletons(self._lazy_zh_paths)
            keep_native = self._use_native_ptrie
            self.set_mandarin_lexicon(ver, phrases, bigrams)
            self._use_native_ptrie = keep_native
        except Exception:
            pass

    def is_known_phrase(self, skeleton: str) -> bool:
        sk = str(skeleton or "").strip().lower().strip("'")
        if not sk or "'" not in sk:
            return False
        if isinstance(self.encoder, OptionalNativeSoCtcEncoder) and self.encoder.has_native_ptrie and self._use_native_ptrie:
            return self.encoder.has_mandarin_phrase(sk)
        return sk in self._zh_known_phrases

    def _encode_trace_streams(
        self,
        trace: dict[str, Any],
        layout: KeyLayout,
    ) -> tuple[str, list[EncodedStream]]:
        mode = str(trace.get("mode") or "touch").strip().lower()
        points_obj = trace.get("points")
        if not isinstance(points_obj, dict):
            return mode, []
        if mode == "touch":
            raw_touch = points_obj.get("touch")
            s = self.encoder.encode_stream("touch", raw_touch, layout) if isinstance(raw_touch, list) else None
            if s is None or s.is_tap:
                return "touch", []
            return "touch", [s]

        raw_l = points_obj.get("left")
        raw_r = points_obj.get("right")
        s_l = self.encoder.encode_stream("left", raw_l, layout) if isinstance(raw_l, list) else None
        s_r = self.encoder.encode_stream("right", raw_r, layout) if isinstance(raw_r, list) else None
        streams = [s for s in (s_l, s_r) if s is not None]
        if not streams:
            return "pads", []
        if len(streams) == 1 and streams[0].is_tap:
            return "pads", []
        return "pads", streams

    @staticmethod
    def _extract_single_raw_stream(trace: dict[str, Any]) -> list[dict[str, Any]] | None:
        mode = str(trace.get("mode") or "touch").strip().lower()
        points_obj = trace.get("points")
        if not isinstance(points_obj, dict):
            return []
        if mode == "touch":
            raw_touch = points_obj.get("touch")
            return raw_touch if isinstance(raw_touch, list) else []
        raw_l = points_obj.get("left")
        raw_r = points_obj.get("right")
        has_l = isinstance(raw_l, list) and len(raw_l) > 0
        has_r = isinstance(raw_r, list) and len(raw_r) > 0
        if has_l and has_r:
            return None
        if has_l:
            return raw_l
        if has_r:
            return raw_r
        return []

    def decode_english(
        self,
        trace: dict[str, Any],
        keys: Sequence[dict[str, Any]],
        top_k: int = 8,
    ) -> list[DecodedCandidate]:
        if self._en_trie is None:
            return []
        trace, keys, _ = canonicalize_trace_and_keys(trace, keys)
        layout = KeyLayout.from_payload(keys)
        if layout is None:
            return []
        if isinstance(self.encoder, OptionalNativeSoCtcEncoder) and self.encoder.has_native_trie_decoder:
            single_raw = self._extract_single_raw_stream(trace)
            if single_raw is not None:
                if not single_raw:
                    return []
                native_res = self.encoder.decode_single_native(
                    single_raw,
                    layout,
                    self._en_trie,
                    loop_syllables=False,
                    beam_width=48,
                    top_k=top_k,
                    max_syllables=1,
                )
                if native_res is not None:
                    return native_res
        _mode, streams = self._encode_trace_streams(trace, layout)
        if not streams:
            return []
        if len(streams) == 1:
            return _decode_single_stream_trie(
                _StreamCostTable(streams[0], layout),
                self._en_trie,
                loop_syllables=False,
                beam_width=44,
                top_k=top_k,
                max_depth=18,
            )
        return _decode_dual_stream_trie(
            _StreamCostTable(streams[0], layout),
            _StreamCostTable(streams[1], layout),
            self._en_trie,
            loop_syllables=False,
            beam_width=56,
            top_k=top_k,
            max_depth=18,
        )

    def decode_pinyin(
        self,
        trace: dict[str, Any],
        keys: Sequence[dict[str, Any]],
        top_k: int = 6,
    ) -> list[DecodedCandidate]:
        trace, keys, _ = canonicalize_trace_and_keys(trace, keys)
        layout = KeyLayout.from_payload(keys)
        if layout is None:
            return []
        if isinstance(self.encoder, OptionalNativeSoCtcEncoder):
            single_raw = self._extract_single_raw_stream(trace)
            if single_raw is not None:
                if not single_raw:
                    return []
                if self._use_native_ptrie and self.encoder.has_native_ptrie:
                    ptrie_res = self.encoder.decode_mandarin_ptrie(
                        single_raw,
                        layout,
                        beam_width=128,
                        top_k=top_k,
                        max_syllables=12,
                    )
                    if ptrie_res is not None:
                        return ptrie_res
                if self.encoder.has_native_trie_decoder:
                    native_res = self.encoder.decode_single_native(
                        single_raw,
                        layout,
                        self._zh_trie,
                        loop_syllables=True,
                        beam_width=96,
                        top_k=top_k,
                        max_syllables=10,
                    )
                    if native_res is not None:
                        return native_res
        self._ensure_python_zh_trie()
        _mode, streams = self._encode_trace_streams(trace, layout)
        if not streams:
            return []
        total_path = sum(s.path_length for s in streams)
        long_phrase = total_path >= 24.0
        if len(streams) == 1:
            return _decode_single_stream_trie(
                _StreamCostTable(streams[0], layout),
                self._zh_trie,
                loop_syllables=True,
                beam_width=88 if long_phrase else 64,
                top_k=top_k,
                max_depth=32 if long_phrase else 26,
                max_syllables=10,
            )
        return _decode_dual_stream_trie(
            _StreamCostTable(streams[0], layout),
            _StreamCostTable(streams[1], layout),
            self._zh_trie,
            loop_syllables=True,
            beam_width=80 if long_phrase else 60,
            top_k=top_k,
            max_depth=32 if long_phrase else 26,
            max_syllables=10,
        )


__all__ = [
    "DecodedCandidate",
    "EncodedStream",
    "KeyLayout",
    "KinematicStrokeEncoder",
    "MANDARIN_SYLLABLES",
    "OptionalNativeSoCtcEncoder",
    "StrokeEncoder",
    "SwipeDecoder",
    "Waypoint",
    "build_english_trie",
    "build_mandarin_syllable_trie",
    "canonicalize_trace_and_keys",
]
