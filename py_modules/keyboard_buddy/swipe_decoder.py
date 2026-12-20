"""Pure-Python C-Scheme kinematic & 2-cursor bimanual swipe decoder with D-Scheme .so slot.

Steam Deck Dual-Trackpad Principle:
- Left trackpad covers 0%~55% and Right trackpad covers 45%~100% of ONE shared QWERTY keyboard.
- Both thumbs collaborate (via simultaneous overlap, alternating cross-hand ping-pong, or
  1-key tap on one pad + multi-key glide on the other, including multiple lift-and-reland
  sub-strokes `seg` on the same pad) to spell ONE single word or ONE single Mandarin phrase.
"""
from __future__ import annotations

import ctypes
from dataclasses import dataclass
import math
from pathlib import Path
import re
from typing import Any, Protocol, Sequence

from .paths import KBPaths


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
        MANDARIN_SYLLABLE_PRIORS[_syl] = 0.0
    elif _syl in _SINGLE_CHAR_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 1.45
    elif _syl in _RARE_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 1.10
    else:
        MANDARIN_SYLLABLE_PRIORS[_syl] = 0.35

MANDARIN_SYLLABLES: tuple[str, ...] = tuple(sorted(MANDARIN_SYLLABLE_PRIORS))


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


def _point_to_seg_sq(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    vx = bx - ax
    vy = by - ay
    seg_len_sq = vx * vx + vy * vy
    if seg_len_sq <= 1e-9:
        return _dist_sq(px, py, ax, ay)
    proj = ((px - ax) * vx + (py - ay) * vy) / seg_len_sq
    if proj <= 0.0:
        return _dist_sq(px, py, ax, ay)
    if proj >= 1.0:
        return _dist_sq(px, py, bx, by)
    cx = ax + proj * vx
    cy = ay + proj * vy
    return _dist_sq(px, py, cx, cy)


class KinematicStrokeEncoder:
    """Scheme C zero-dependency kinematic feature extractor supporting multi-substroke `seg`s."""

    name = "kinematic-c-v2.1"

    def __init__(self, max_waypoints: int = 28, resample_step: float = 0.30):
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
        path_len = 0.0
        for idx in range(1, len(parsed)):
            path_len += math.hypot(parsed[idx][0] - parsed[idx - 1][0], parsed[idx][1] - parsed[idx - 1][1])
        net_disp = math.hypot(parsed[-1][0] - parsed[0][0], parsed[-1][1] - parsed[0][1])

        if len(parsed) == 1 or (path_len < 0.58 and net_disp < 0.48):
            mx = sum(p[0] for p in parsed) / len(parsed)
            my = sum(p[1] for p in parsed) / len(parsed)
            mt = parsed[len(parsed) // 2][2]
            return (
                [Waypoint(x=mx, y=my, t=mt, weight=1.45, dwell=True, seg=seg_id, seg_is_tap=True)],
                path_len,
                True,
                dur,
            )

        step = max(self.resample_step, path_len / 56.0)
        resampled: list[tuple[float, float, float]] = [parsed[0]]
        carry = 0.0
        for idx in range(1, len(parsed)):
            ax, ay, at = parsed[idx - 1]
            bx, by, bt = parsed[idx]
            seg = math.hypot(bx - ax, by - ay)
            if seg <= 1e-7:
                continue
            pos = step - carry
            while pos <= seg:
                ratio = pos / seg
                resampled.append((ax + ratio * (bx - ax), ay + ratio * (by - ay), at + ratio * (bt - at)))
                pos += step
            carry = seg - (pos - step)
        if _dist_sq(resampled[-1][0], resampled[-1][1], parsed[-1][0], parsed[-1][1]) > 1e-5:
            resampled.append(parsed[-1])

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
        selected: list[tuple[int, float, bool]] = [(0, 1.65, False)]
        last_kept_x, last_kept_y, _ = smoothed[0]
        for idx in range(1, m - 1):
            ang = angles[idx]
            is_corner_peak = ang >= 0.40 and ang >= angles[idx - 1] and ang >= angles[idx + 1]
            is_dwell = (
                median_speed > 1e-6
                and 0.0 < speeds[idx] < 0.50 * median_speed
                and speeds[idx] <= speeds[idx - 1]
                and speeds[idx] <= speeds[idx + 1]
            )
            dist_since = math.hypot(smoothed[idx][0] - last_kept_x, smoothed[idx][1] - last_kept_y)
            if is_corner_peak:
                w = min(1.45, 0.80 + 0.80 * (ang / math.pi))
                selected.append((idx, w, is_dwell))
                last_kept_x, last_kept_y, _ = smoothed[idx]
            elif is_dwell and dist_since >= 0.45:
                selected.append((idx, 0.72, True))
                last_kept_x, last_kept_y, _ = smoothed[idx]
            elif dist_since >= 0.92:
                selected.append((idx, 0.28, False))
                last_kept_x, last_kept_y, _ = smoothed[idx]

        selected.append((m - 1, 1.65, False))
        cap = max(2, budget)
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
    """Scheme D reserved slot: loads a self-contained precompiled Linux C ABI module via ctypes."""

    name = "native-so-ctc-d-v1"

    def __init__(self, module_path: Path, fallback: KinematicStrokeEncoder | None = None):
        self.module_path = Path(module_path)
        self._fallback = fallback or KinematicStrokeEncoder()
        self._lib: ctypes.CDLL | None = None
        if self.module_path.is_file() and not self.module_path.is_symlink():
            try:
                cdll = ctypes.CDLL(str(self.module_path))
                if hasattr(cdll, "kb_swipe_ctc_version"):
                    self._lib = cdll
            except OSError:
                self._lib = None

    @property
    def available(self) -> bool:
        return self._lib is not None

    def encode_stream(
        self,
        hand: str,
        raw_points: Sequence[dict[str, Any]],
        layout: KeyLayout,
    ) -> EncodedStream | None:
        return self._fallback.encode_stream(hand, raw_points, layout)


class _PrefixTrie:
    """Compact flat-array Prefix-Trie for fast pure-Python beam search."""

    __slots__ = ("children", "word_at", "prior_cost_at", "version")

    def __init__(self, version: str = ""):
        self.version = version
        self.children: list[dict[int, int]] = [{}]
        self.word_at: list[str | None] = [None]
        self.prior_cost_at: list[float] = [0.0]

    def insert(self, word: str, prior_cost: float) -> None:
        node = 0
        children = self.children
        for ch in word:
            code = ord(ch) - 97
            if not (0 <= code < 26):
                return
            nxt = children[node].get(code)
            if nxt is None:
                nxt = len(children)
                children[node][code] = nxt
                children.append({})
                self.word_at.append(None)
                self.prior_cost_at.append(0.0)
            node = nxt
        if self.word_at[node] is None or prior_cost < self.prior_cost_at[node]:
            self.word_at[node] = word
            self.prior_cost_at[node] = prior_cost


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
        trie.insert(word, prior_cost)
    return trie


def build_mandarin_syllable_trie() -> _PrefixTrie:
    trie = _PrefixTrie(version="mandarin-closed-v2.1")
    for syl, prior_cost in MANDARIN_SYLLABLE_PRIORS.items():
        trie.insert(syl, prior_cost)
    return trie


_MANDARIN_TRIE = build_mandarin_syllable_trie()

_SIGMA_START_SQ_2 = 2.0 * (0.66 ** 2)
_SIGMA_NODE_SQ_2 = 2.0 * (0.72 ** 2)
_SIGMA_SEG_SQ_2 = 2.0 * (0.58 ** 2)
_TEMPORAL_GRACE_MS = 28.0
_TEMPORAL_SCALE_MS = 42.0
_SYLLABLE_BOUNDARY_COST = 0.52


class _StreamCostTable:
    """Lazy-memoized segment & multi-substroke air-jump alignment costs for one stream."""

    __slots__ = ("stream", "centers", "m", "_start_cache", "_step_cache", "_tail_cache")

    def __init__(self, stream: EncodedStream, layout: KeyLayout):
        self.stream = stream
        self.centers = layout.centers
        self.m = len(stream.points)
        self._start_cache: dict[tuple[int, int], float] = {}
        self._step_cache: dict[tuple[int, int, int, int], float] = {}
        self._tail_cache: dict[tuple[int, int], float] = {}

    def start_cost(self, key_idx: int, target_idx: int = 0) -> float:
        ck = (key_idx, target_idx)
        cached = self._start_cache.get(ck)
        if cached is not None:
            return cached
        pts = self.stream.points
        kx, ky = self.centers[key_idx]
        p = pts[target_idx]
        cost = p.weight * _dist_sq(p.x, p.y, kx, ky) / _SIGMA_START_SQ_2
        if target_idx > 0:
            for m_idx in range(target_idx):
                pm = pts[m_idx]
                cost += 0.55 * pm.weight * _dist_sq(pm.x, pm.y, kx, ky) / _SIGMA_NODE_SQ_2
        self._start_cache[ck] = cost
        return cost

    def step_cost(self, prev_key: int, next_key: int, i_from: int, i_to: int) -> float:
        ck = (prev_key, next_key, i_from, i_to)
        cached = self._step_cache.get(ck)
        if cached is not None:
            return cached
        pts = self.stream.points
        nx, ny = self.centers[next_key]
        p_from = pts[i_from]
        p_to = pts[i_to]

        if prev_key == next_key:
            base = 0.08 if p_to.dwell else 0.28
            cost = base + 0.30 * _dist_sq(p_to.x, p_to.y, nx, ny) / _SIGMA_NODE_SQ_2
            if i_to > i_from:
                for m_idx in range(i_from + 1, i_to):
                    pm = pts[m_idx]
                    cost += 0.45 * pm.weight * _dist_sq(pm.x, pm.y, nx, ny) / _SIGMA_NODE_SQ_2
            self._step_cache[ck] = cost
            return cost

        if i_to == i_from:
            d_pt = _dist_sq(p_to.x, p_to.y, nx, ny)
            cost = 0.55 + 1.15 * d_pt / _SIGMA_NODE_SQ_2
            self._step_cache[ck] = cost
            return cost

        px, py = self.centers[prev_key]

        # Air-jump across lift-and-reland sub-strokes on the same trackpad (`seg` changed):
        # Do NOT charge a surface drag corridor line across mid-air! Instead verify the prior
        # sub-stroke finished near prev_key and the new sub-stroke landed near next_key.
        if p_to.seg != p_from.seg:
            cost = p_to.weight * _dist_sq(p_to.x, p_to.y, nx, ny) / _SIGMA_START_SQ_2
            for m_idx in range(i_from + 1, i_to):
                pm = pts[m_idx]
                if pm.seg == p_from.seg:
                    cost += pm.weight * _dist_sq(pm.x, pm.y, px, py) / _SIGMA_NODE_SQ_2
                elif pm.seg == p_to.seg:
                    cost += 0.65 * pm.weight * _dist_sq(pm.x, pm.y, nx, ny) / _SIGMA_NODE_SQ_2
                else:
                    # Skipped an entire intermediate touch sub-stroke on this pad
                    cost += 2.60 + 0.5 * pm.weight * min(
                        _dist_sq(pm.x, pm.y, px, py),
                        _dist_sq(pm.x, pm.y, nx, ny),
                    ) / _SIGMA_NODE_SQ_2
            self._step_cache[ck] = cost
            return cost

        # Same continuous surface sub-stroke: ideal piecewise-linear corridor alignment
        is_seg_end = (i_to == self.m - 1) or (pts[i_to + 1].seg != p_to.seg)
        w_end = p_to.weight if is_seg_end else max(0.55, min(1.20, p_to.weight))
        cost = w_end * _dist_sq(p_to.x, p_to.y, nx, ny) / _SIGMA_NODE_SQ_2
        for m_idx in range(i_from + 1, i_to):
            pm = pts[m_idx]
            cost += pm.weight * _point_to_seg_sq(pm.x, pm.y, px, py, nx, ny) / _SIGMA_SEG_SQ_2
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
        cur_seg = pts[idx].seg
        cost = 0.0
        for m_idx in range(idx + 1, self.m):
            pm = pts[m_idx]
            if pm.seg != cur_seg:
                # Leaving an entire subsequent sub-stroke unconsumed is strongly penalized
                cost += 2.20 + pm.weight * _dist_sq(pm.x, pm.y, kx, ky) / _SIGMA_NODE_SQ_2
            else:
                cost += pm.weight * _dist_sq(pm.x, pm.y, kx, ky) / _SIGMA_NODE_SQ_2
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
    max_syllables: int = 8,
) -> list[DecodedCandidate]:
    """1-Cursor segment-aligned beam search over Prefix-Trie or Mandarin Loop-Trie."""
    m = table.m
    pts = table.stream.points
    children = trie.children
    word_at = trie.word_at
    prior_at = trie.prior_cost_at

    beam: dict[tuple[int, int, str], tuple[float, float, int, int]] = {}
    max_start_idx = 1 if (m >= 3 and not pts[0].seg_is_tap and pts[1].seg == pts[0].seg) else 0
    for key_idx, child_node in children[0].items():
        for s_idx in range(max_start_idx + 1):
            sc = table.start_cost(key_idx, s_idx)
            if sc > 9.5:
                continue
            st = (child_node, s_idx, "")
            prev = beam.get(st)
            if prev is None or sc < prev[0]:
                beam[st] = (sc, 0.0, key_idx, 0)
            if loop_syllables and word_at[child_node] is not None:
                syl_text = word_at[child_node]
                assert syl_text is not None
                pc = prior_at[child_node]
                loop_st = (0, s_idx, syl_text)
                prev_l = beam.get(loop_st)
                if prev_l is None or sc + pc < prev_l[0] + prev_l[1]:
                    beam[loop_st] = (sc, pc, key_idx, 1)

    results: dict[str, tuple[float, float, float]] = {}

    def _harvest(states: dict[tuple[int, int, str], tuple[float, float, int, int]]) -> None:
        for (node, idx, prefix), (sc, pc, last_k, syl_n) in states.items():
            if loop_syllables:
                if node != 0 or not prefix:
                    continue
                tail = table.tail_cost(last_k, idx)
                total_sc = sc + tail
                total = total_sc + pc + max(0, syl_n - 1) * _SYLLABLE_BOUNDARY_COST
                old = results.get(prefix)
                if old is None or total < old[0]:
                    results[prefix] = (total, total_sc, pc)
            else:
                w = word_at[node]
                if w is None:
                    continue
                tail = table.tail_cost(last_k, idx)
                total_sc = sc + tail
                total = total_sc + pc + prior_at[node]
                old = results.get(w)
                if old is None or total < old[0]:
                    results[w] = (total, total_sc, prior_at[node])

    if len(beam) > beam_width:
        beam = dict(sorted(beam.items(), key=lambda kv: kv[1][0] + kv[1][1])[:beam_width])
    _harvest(beam)

    max_jump = max(4, min(8, (m // 2) + 2))
    for _depth in range(2, max_depth + 1):
        if not beam:
            break
        nxt_beam: dict[tuple[int, int, str], tuple[float, float, int, int]] = {}
        for (node, idx, prefix), (sc, pc, last_k, syl_n) in beam.items():
            node_children = children[node]
            if not node_children:
                continue
            hi = min(m - 1, idx + max_jump)
            for key_idx, child_node in node_children.items():
                kx, ky = table.centers[key_idx]
                min_d2 = min(_dist_sq(pts[j].x, pts[j].y, kx, ky) for j in range(idx, hi + 1))
                if key_idx != last_k and min_d2 > 6.25:
                    continue

                j_candidates = (idx, min(m - 1, idx + 1)) if key_idx == last_k else range(idx, hi + 1)
                for j in j_candidates:
                    if pts[idx].seg_is_tap and j == idx and key_idx != last_k:
                        continue
                    step = table.step_cost(last_k, key_idx, idx, j)
                    new_sc = sc + step
                    if new_sc > 24.0:
                        continue
                    st = (child_node, j, prefix)
                    prev = nxt_beam.get(st)
                    if prev is None or new_sc + pc < prev[0] + prev[1]:
                        nxt_beam[st] = (new_sc, pc, key_idx, syl_n)

                    if loop_syllables and syl_n < max_syllables and word_at[child_node] is not None:
                        syl = word_at[child_node]
                        assert syl is not None
                        joined = f"{prefix}'{syl}" if prefix else syl
                        new_pc = pc + prior_at[child_node]
                        bnd = syl_n * _SYLLABLE_BOUNDARY_COST
                        lst = (0, j, joined)
                        prev_l = nxt_beam.get(lst)
                        if prev_l is None or (new_sc + new_pc + bnd) < (
                            prev_l[0] + prev_l[1] + max(0, prev_l[3] - 1) * _SYLLABLE_BOUNDARY_COST
                        ):
                            nxt_beam[lst] = (new_sc, new_pc, key_idx, syl_n + 1)

        if not nxt_beam:
            break
        if len(nxt_beam) > beam_width:
            nxt_beam = dict(
                sorted(
                    nxt_beam.items(),
                    key=lambda kv: kv[1][0] + kv[1][1] + max(0, kv[1][3] - 1) * _SYLLABLE_BOUNDARY_COST,
                )[:beam_width]
            )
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
    max_syllables: int = 8,
) -> list[DecodedCandidate]:
    """2-Cursor `(idx_L, idx_R)` shared-Trie beam search synthesizing ONE word/phrase."""
    m_l = left_table.m
    m_r = right_table.m
    pts_l = left_table.stream.points
    pts_r = right_table.stream.points
    children = trie.children
    word_at = trie.word_at
    prior_at = trie.prior_cost_at

    def _unused_stream_cost(tbl: _StreamCostTable) -> float:
        s = tbl.stream
        if s.is_tap:
            return 0.65 if s.is_long_rest else 2.60
        return 4.5 + 1.8 * s.path_length + 1.5 * max(0, s.num_segments - 1)

    unused_l_penalty = _unused_stream_cost(left_table)
    unused_r_penalty = _unused_stream_cost(right_table)

    StateKey = tuple[int, int, int, str]
    StateVal = tuple[float, float, int, int, float, int]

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
        sn: int,
    ) -> None:
        sk = (node, il, ir, prefix)
        old = target.get(sk)
        bnd = max(0, sn - 1) * _SYLLABLE_BOUNDARY_COST
        if old is None or (sc + pc + bnd) < (old[0] + old[1] + max(0, old[5] - 1) * _SYLLABLE_BOUNDARY_COST):
            target[sk] = (sc, pc, kl, kr, lt, sn)
        if loop_syllables and sn < max_syllables and word_at[node] is not None:
            syl = word_at[node]
            assert syl is not None
            joined = f"{prefix}'{syl}" if prefix else syl
            npc = pc + prior_at[node]
            lsk = (0, il, ir, joined)
            old_l = target.get(lsk)
            lbnd = sn * _SYLLABLE_BOUNDARY_COST
            if old_l is None or (sc + npc + lbnd) < (old_l[0] + old_l[1] + max(0, old_l[5] - 1) * _SYLLABLE_BOUNDARY_COST):
                target[lsk] = (sc, npc, kl, kr, lt, sn + 1)

    for key_idx, child_node in children[0].items():
        sc_l = left_table.start_cost(key_idx, 0)
        if sc_l <= 9.5:
            _put(beam, child_node, 0, -1, "", sc_l, 0.0, key_idx, -1, pts_l[0].t, 0)
        sc_r = right_table.start_cost(key_idx, 0)
        if sc_r <= 9.5:
            _put(beam, child_node, -1, 0, "", sc_r, 0.0, -1, key_idx, pts_r[0].t, 0)

    results: dict[str, tuple[float, float, float]] = {}

    def _harvest(states: dict[StateKey, StateVal]) -> None:
        for (node, il, ir, prefix), (sc, pc, kl, kr, _lt, sn) in states.items():
            if loop_syllables:
                if node != 0 or not prefix:
                    continue
                word_prior = pc
                bnd = max(0, sn - 1) * _SYLLABLE_BOUNDARY_COST
                out_text = prefix
            else:
                w = word_at[node]
                if w is None:
                    continue
                word_prior = prior_at[node]
                bnd = 0.0
                out_text = w

            tail_l = unused_l_penalty if il < 0 else left_table.tail_cost(kl, il)
            tail_r = unused_r_penalty if ir < 0 else right_table.tail_cost(kr, ir)
            total_sc = sc + tail_l + tail_r
            total = total_sc + word_prior + bnd
            old = results.get(out_text)
            if old is None or total < old[0]:
                results[out_text] = (total, total_sc, word_prior)

    if len(beam) > beam_width:
        beam = dict(
            sorted(beam.items(), key=lambda kv: kv[1][0] + kv[1][1] + max(0, kv[1][5] - 1) * _SYLLABLE_BOUNDARY_COST)[
                :beam_width
            ]
        )
    _harvest(beam)

    jump_l = max(3, min(7, (m_l // 2) + 2))
    jump_r = max(3, min(7, (m_r // 2) + 2))

    for _depth in range(2, max_depth + 1):
        if not beam:
            break
        nxt_beam: dict[StateKey, StateVal] = {}
        for (node, il, ir, prefix), (sc, pc, kl, kr, lt, sn) in beam.items():
            node_children = children[node]
            if not node_children:
                continue
            for key_idx, child_node in node_children.items():
                kx, ky = left_table.centers[key_idx]
                if il < 0:
                    step_l = left_table.start_cost(key_idx, 0)
                    if step_l <= 9.0:
                        t_l = pts_l[0].t
                        new_sc = sc + step_l + _temporal_order_penalty(lt, t_l)
                        if new_sc <= 28.0:
                            _put(nxt_beam, child_node, 0, ir, prefix, new_sc, pc, key_idx, kr, t_l, sn)
                else:
                    hi_l = min(m_l - 1, il + jump_l)
                    min_dl = min(_dist_sq(pts_l[j].x, pts_l[j].y, kx, ky) for j in range(il, hi_l + 1))
                    if key_idx == kl or min_dl <= 6.25:
                        j_iter = (il, min(m_l - 1, il + 1)) if (key_idx == kl and il + 1 < m_l) else (
                            (il,) if key_idx == kl else range(il, hi_l + 1)
                        )
                        for jl in j_iter:
                            if pts_l[il].seg_is_tap and jl == il and key_idx != kl:
                                continue
                            step_l = left_table.step_cost(kl, key_idx, il, jl)
                            t_l = pts_l[jl].t
                            new_sc = sc + step_l + _temporal_order_penalty(lt, t_l)
                            if new_sc <= 28.0:
                                _put(nxt_beam, child_node, jl, ir, prefix, new_sc, pc, key_idx, kr, t_l, sn)

                if ir < 0:
                    step_r = right_table.start_cost(key_idx, 0)
                    if step_r <= 9.0:
                        t_r = pts_r[0].t
                        new_sc = sc + step_r + _temporal_order_penalty(lt, t_r)
                        if new_sc <= 28.0:
                            _put(nxt_beam, child_node, il, 0, prefix, new_sc, pc, kl, key_idx, t_r, sn)
                else:
                    hi_r = min(m_r - 1, ir + jump_r)
                    min_dr = min(_dist_sq(pts_r[j].x, pts_r[j].y, kx, ky) for j in range(ir, hi_r + 1))
                    if key_idx == kr or min_dr <= 6.25:
                        j_iter_r = (ir, min(m_r - 1, ir + 1)) if (key_idx == kr and ir + 1 < m_r) else (
                            (ir,) if key_idx == kr else range(ir, hi_r + 1)
                        )
                        for jr in j_iter_r:
                            if pts_r[ir].seg_is_tap and jr == ir and key_idx != kr:
                                continue
                            step_r = right_table.step_cost(kr, key_idx, ir, jr)
                            t_r = pts_r[jr].t
                            new_sc = sc + step_r + _temporal_order_penalty(lt, t_r)
                            if new_sc <= 28.0:
                                _put(nxt_beam, child_node, il, jr, prefix, new_sc, pc, kl, key_idx, t_r, sn)

        if not nxt_beam:
            break
        if len(nxt_beam) > beam_width:
            nxt_beam = dict(
                sorted(
                    nxt_beam.items(),
                    key=lambda kv: kv[1][0] + kv[1][1] + max(0, kv[1][5] - 1) * _SYLLABLE_BOUNDARY_COST,
                )[:beam_width]
            )
        beam = nxt_beam
        _harvest(beam)

    ranked = sorted(results.items(), key=lambda kv: (kv[1][0], kv[0]))[:top_k]
    return [
        DecodedCandidate(text=txt, cost=round(tot, 4), spatial_cost=round(sc, 4), prior_cost=round(pc, 4))
        for txt, (tot, sc, pc) in ranked
    ]


class SwipeDecoder:
    """Stateful SwipeDecoder caching the Opt-in English Trie and closed Mandarin Loop-Trie."""

    def __init__(self, encoder: StrokeEncoder | None = None):
        self.encoder: StrokeEncoder = encoder or KinematicStrokeEncoder()
        self._en_trie: _PrefixTrie | None = None
        self._en_cache_key: tuple[str, int] = ("", 0)

    @classmethod
    def for_paths(cls, paths: KBPaths) -> "SwipeDecoder":
        kinematic = KinematicStrokeEncoder()
        opt_so = paths.bundles_dir / "swipe-ctc-encoder" / ("libkb_swipe_ctc" + ".so")
        if opt_so.is_file():
            ctc = OptionalNativeSoCtcEncoder(opt_so, fallback=kinematic)
            if ctc.available:
                return cls(encoder=ctc)
        return cls(encoder=kinematic)

    def set_english_lexicon(self, version: str, entries: Sequence[Sequence[Any]]) -> None:
        key = (str(version), len(entries))
        if self._en_trie is not None and self._en_cache_key == key:
            return
        self._en_trie = build_english_trie(version, entries) if entries else None
        self._en_cache_key = key

    def clear_english_lexicon(self) -> None:
        self._en_trie = None
        self._en_cache_key = ("", 0)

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

    def decode_english(
        self,
        trace: dict[str, Any],
        keys: Sequence[dict[str, Any]],
        top_k: int = 8,
    ) -> list[DecodedCandidate]:
        if self._en_trie is None:
            return []
        layout = KeyLayout.from_payload(keys)
        if layout is None:
            return []
        _mode, streams = self._encode_trace_streams(trace, layout)
        if not streams:
            return []
        if len(streams) == 1:
            return _decode_single_stream_trie(
                _StreamCostTable(streams[0], layout),
                self._en_trie,
                loop_syllables=False,
                beam_width=36,
                top_k=top_k,
                max_depth=18,
            )
        return _decode_dual_stream_trie(
            _StreamCostTable(streams[0], layout),
            _StreamCostTable(streams[1], layout),
            self._en_trie,
            loop_syllables=False,
            beam_width=48,
            top_k=top_k,
            max_depth=18,
        )

    def decode_pinyin(
        self,
        trace: dict[str, Any],
        keys: Sequence[dict[str, Any]],
        top_k: int = 6,
    ) -> list[DecodedCandidate]:
        layout = KeyLayout.from_payload(keys)
        if layout is None:
            return []
        _mode, streams = self._encode_trace_streams(trace, layout)
        if not streams:
            return []
        if len(streams) == 1:
            return _decode_single_stream_trie(
                _StreamCostTable(streams[0], layout),
                _MANDARIN_TRIE,
                loop_syllables=True,
                beam_width=40,
                top_k=top_k,
                max_depth=24,
                max_syllables=8,
            )
        return _decode_dual_stream_trie(
            _StreamCostTable(streams[0], layout),
            _StreamCostTable(streams[1], layout),
            _MANDARIN_TRIE,
            loop_syllables=True,
            beam_width=52,
            top_k=top_k,
            max_depth=24,
            max_syllables=8,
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
]
