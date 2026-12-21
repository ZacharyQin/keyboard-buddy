import collections
import json
import math
import os
import random
import struct
import time
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader, WeightedRandomSampler

DATA_DIR = Path(os.environ.get("KB_SWIPE_DATA_DIR", "./data"))
OUT_DIR = Path(os.environ.get("KB_SWIPE_OUT_DIR", "./checkpoints"))
OUT_DIR.mkdir(parents=True, exist_ok=True)

FEAT_DIM = 70
CONV_DIM = 192
NUM_BLOCKS = 6
DILATIONS = (1, 2, 4, 4, 2, 1)
NUM_CLASSES = 27  # 0..25 = a..z, 26 = blank
BLANK_IDX = 26

_HIGH_FREQ_SYLLABLES = {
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
}
_SINGLE_CHAR_SYLLABLES = {"a", "o", "e"}
_RARE_SYLLABLES = {
    "cen", "ceng", "chua", "chuai", "chuo", "dei", "den", "dia", "diu", "ei", "eng",
    "fo", "fou", "gei", "hei", "kei", "lia", "lo", "nou", "o", "pou", "rua",
    "sen", "seng", "shei", "shua", "shuai", "yo", "zei", "zhei", "zhua", "zhuai",
}
_ALL_MANDARIN_SYLLABLES = """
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

MANDARIN_SYLLABLE_PRIORS = {}
for _s in dict.fromkeys(_ALL_MANDARIN_SYLLABLES):
    if _s in _HIGH_FREQ_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_s] = 0.08
    elif _s in _SINGLE_CHAR_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_s] = 1.55
    elif _s in _RARE_SYLLABLES:
        MANDARIN_SYLLABLE_PRIORS[_s] = 1.15
    else:
        MANDARIN_SYLLABLE_PRIORS[_s] = 0.42
MANDARIN_SYLLABLE_LIST = sorted(MANDARIN_SYLLABLE_PRIORS.keys())


def load_layouts():
    layouts = {}
    for p in sorted((DATA_DIR / "layouts").glob("*.json")):
        obj = json.loads(p.read_text(encoding="utf-8-sig"))
        by_ch = {}
        for k in obj.get("keys", []):
            ch = str(k.get("letter") or "").strip().lower()
            if len(ch) == 1 and "a" <= ch <= "z":
                by_ch[ord(ch) - 97] = (float(k["cx"]), float(k["cy"]), float(k["rx"]), float(k["ry"]))
        if len(by_ch) == 26:
            layouts[p.stem] = np.array([by_ch[i] for i in range(26)], dtype=np.float32)
    return layouts


def _trim_hook_cell(pts_xyt: np.ndarray, raw_len: float) -> np.ndarray:
    n = len(pts_xyt)
    if n < 5 or raw_len < 1.25:
        return pts_xyt
    end_x, end_y, end_t = pts_xyt[-1, 0], pts_xyt[-1, 1], pts_xyt[-1, 2]
    cut_tail = None
    acc_tail = 0.0
    for k in range(n - 2, max(1, n - 5), -1):
        acc_tail += math.hypot(float(pts_xyt[k + 1, 0] - pts_xyt[k, 0]), float(pts_xyt[k + 1, 1] - pts_xyt[k, 1]))
        dt = float(end_t - pts_xyt[k, 2])
        if acc_tail > 0.48 or dt > 42.0:
            break
        if acc_tail < 0.08:
            continue
        ref_idx = max(0, k - 3)
        bx = float(pts_xyt[k, 0] - pts_xyt[ref_idx, 0])
        by = float(pts_xyt[k, 1] - pts_xyt[ref_idx, 1])
        b_len = math.hypot(bx, by)
        tx = float(end_x - pts_xyt[k, 0])
        ty = float(end_y - pts_xyt[k, 1])
        t_len = math.hypot(tx, ty)
        if b_len >= 0.52 and t_len >= 0.08 and (bx * tx + by * ty) / (b_len * t_len) < 0.18:
            cut_tail = k + 1
    if cut_tail is not None and cut_tail >= 3:
        pts_xyt = pts_xyt[:cut_tail]
        n = len(pts_xyt)

    if n >= 5:
        hx0, hy0, ht0 = pts_xyt[0, 0], pts_xyt[0, 1], pts_xyt[0, 2]
        cut_head = None
        acc_head = 0.0
        for k in range(1, min(4, n - 2)):
            acc_head += math.hypot(float(pts_xyt[k, 0] - pts_xyt[k - 1, 0]), float(pts_xyt[k, 1] - pts_xyt[k - 1, 1]))
            dt = float(pts_xyt[k, 2] - ht0)
            if acc_head > 0.38 or dt > 30.0:
                break
            if acc_head < 0.08:
                continue
            ref_idx = min(n - 1, k + 3)
            bx = float(pts_xyt[ref_idx, 0] - pts_xyt[k, 0])
            by = float(pts_xyt[ref_idx, 1] - pts_xyt[k, 1])
            b_len = math.hypot(bx, by)
            hx = float(pts_xyt[k, 0] - hx0)
            hy = float(pts_xyt[k, 1] - hy0)
            h_len = math.hypot(hx, hy)
            if b_len >= 0.55 and h_len >= 0.08 and (hx * bx + hy * by) / (h_len * b_len) < 0.15:
                cut_head = k
        if cut_head is not None and n - cut_head >= 3:
            pts_xyt = pts_xyt[cut_head:]
    return pts_xyt


def normalize_to_cell(pts_xyt_seg: np.ndarray, keys_26x4: np.ndarray):
    ux = max(1e-4, float(np.mean(2.0 * keys_26x4[:, 2])))
    uy = max(1e-4, float(np.mean(2.0 * keys_26x4[:, 3])))
    cx0 = float(np.mean(keys_26x4[:, 0]))
    cy0 = float(np.mean(keys_26x4[:, 1]))
    kx = ((keys_26x4[:, 0] - cx0) / ux).astype(np.float32)
    ky = ((keys_26x4[:, 1] - cy0) / uy).astype(np.float32)
    cell_pts = np.empty_like(pts_xyt_seg, dtype=np.float32)
    cell_pts[:, 0] = (pts_xyt_seg[:, 0] - cx0) / ux
    cell_pts[:, 1] = (pts_xyt_seg[:, 1] - cy0) / uy
    cell_pts[:, 2] = pts_xyt_seg[:, 2]
    cell_pts[:, 3] = pts_xyt_seg[:, 3]
    return cell_pts, kx, ky, (cx0, cy0, ux, uy)


def resample_cell_points(cell_pts: np.ndarray) -> np.ndarray:
    if len(cell_pts) == 0:
        return np.zeros((0, 4), dtype=np.float32)
    groups = []
    cur_seg = None
    last_t = float(cell_pts[0, 2])
    cur_list = []
    for i in range(len(cell_pts)):
        x, y, t = float(cell_pts[i, 0]), float(cell_pts[i, 1]), float(cell_pts[i, 2])
        s = int(round(float(cell_pts[i, 3])))
        if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(t)):
            continue
        if t < last_t:
            t = last_t
        last_t = t
        if cur_seg is None or s != cur_seg:
            if cur_list:
                groups.append(np.array(cur_list, dtype=np.float32))
            cur_seg = s
            cur_list = [(x, y, t)]
        else:
            px, py, pt = cur_list[-1]
            if (x - px) ** 2 + (y - py) ** 2 < 1e-6 and abs(t - pt) < 0.5:
                continue
            cur_list.append((x, y, t))
    if cur_list:
        groups.append(np.array(cur_list, dtype=np.float32))
    if not groups:
        return np.zeros((0, 4), dtype=np.float32)

    proc_groups = []
    total_non_tap_len = 0.0
    for g_idx, grp in enumerate(groups):
        if len(grp) == 1:
            proc_groups.append((g_idx, grp, 0.0, True))
            continue
        diffs = grp[1:, :2] - grp[:-1, :2]
        raw_len = float(np.sum(np.hypot(diffs[:, 0], diffs[:, 1])))
        net_disp = math.hypot(float(grp[-1, 0] - grp[0, 0]), float(grp[-1, 1] - grp[0, 1]))
        if raw_len < 0.42 and net_disp < 0.36:
            proc_groups.append((g_idx, grp, raw_len, True))
        else:
            trimmed = _trim_hook_cell(grp, raw_len)
            tdiffs = trimmed[1:, :2] - trimmed[:-1, :2]
            t_len = float(np.sum(np.hypot(tdiffs[:, 0], tdiffs[:, 1])))
            if t_len <= 1e-6:
                trimmed = grp
                t_len = raw_len
            proc_groups.append((g_idx, trimmed, t_len, False))
            total_non_tap_len += t_len

    ds = 0.30
    if len(proc_groups) == 1 and not proc_groups[0][3] and total_non_tap_len / ds < 12.0:
        ds = max(0.03, total_non_tap_len / 12.0)
    elif total_non_tap_len / ds > 184.0:
        ds = total_non_tap_len / 184.0

    out = []
    for g_idx, grp, _g_len, is_tap in proc_groups:
        if is_tap:
            mx, my = float(np.mean(grp[:, 0])), float(np.mean(grp[:, 1]))
            t0, t1 = float(grp[0, 2]), float(grp[-1, 2])
            out.extend([(mx, my, t0, float(g_idx)), (mx, my, 0.5 * (t0 + t1), float(g_idx)), (mx, my, t1, float(g_idx))])
            continue
        sub_out = [(float(grp[0, 0]), float(grp[0, 1]), float(grp[0, 2]), float(g_idx))]
        carry = 0.0
        last_emit_t = float(grp[0, 2])
        for i in range(1, len(grp)):
            ax, ay, at = float(grp[i - 1, 0]), float(grp[i - 1, 1]), float(grp[i - 1, 2])
            bx, by, bt = float(grp[i, 0]), float(grp[i, 1]), float(grp[i, 2])
            seg_d = math.hypot(bx - ax, by - ay)
            if seg_d <= 1e-6:
                if (bt - last_emit_t) >= 75.0:
                    mt = 0.5 * (last_emit_t + bt)
                    sub_out.append((bx, by, mt, float(g_idx)))
                    last_emit_t = mt
                continue
            pos = ds - carry
            while pos <= seg_d:
                r = pos / seg_d
                ex, ey, et = ax + r * (bx - ax), ay + r * (by - ay), at + r * (bt - at)
                if (et - last_emit_t) >= 95.0:
                    mt = 0.5 * (last_emit_t + et)
                    sub_out.append((0.5 * (sub_out[-1][0] + ex), 0.5 * (sub_out[-1][1] + ey), mt, float(g_idx)))
                sub_out.append((ex, ey, et, float(g_idx)))
                last_emit_t = et
                pos += ds
            carry = seg_d - (pos - ds)
        ex_end, ey_end, et_end = float(grp[-1, 0]), float(grp[-1, 1]), float(grp[-1, 2])
        lx, ly, _, _ = sub_out[-1]
        if math.hypot(ex_end - lx, ey_end - ly) > 0.05 * ds or len(sub_out) == 1:
            sub_out.append((ex_end, ey_end, et_end, float(g_idx)))
        out.extend(sub_out)

    arr = np.array(out, dtype=np.float32)
    if len(arr) > 224:
        idx = np.linspace(0, len(arr) - 1, 224).round().astype(np.int32)
        arr = arr[idx]
    return arr


def extract_features_from_cell(frames: np.ndarray, kx: np.ndarray, ky: np.ndarray) -> np.ndarray:
    """100% translation- & row-stagger-invariant 70-dim key-proximity + kinematic features."""
    T = len(frames)
    feats = np.zeros((T, FEAT_DIM), dtype=np.float32)
    if T == 0:
        return feats

    X = frames[:, 0]
    Y = frames[:, 1]
    TM = frames[:, 2]
    SEG = np.rint(frames[:, 3]).astype(np.int32)

    dx_k = X[:, None] - kx[None, :]  # [T, 26]
    dy_k = Y[:, None] - ky[None, :]  # [T, 26]
    d2 = dx_k * dx_k + dy_k * dy_k
    feats[:, 0:26] = np.exp(-1.60 * d2)
    feats[:, 26:52] = 1.0 / (1.0 + 0.50 * d2)

    # Translation-invariant nearest-key d2 and second-nearest disambiguation margin (replaces raw X, Y!)
    part_d2 = np.partition(d2, 1, axis=1)
    min_d2 = np.clip(part_d2[:, 0], 0.0, 4.0)
    margin_d2 = np.clip(part_d2[:, 1] - part_d2[:, 0], 0.0, 4.0)

    has_prev = np.zeros(T, dtype=bool)
    has_next = np.zeros(T, dtype=bool)
    if T > 1:
        same_adj = (SEG[1:] == SEG[:-1])
        has_prev[1:] = same_adj
        has_next[:-1] = same_adj

    dx_p = np.zeros(T, dtype=np.float32)
    dy_p = np.zeros(T, dtype=np.float32)
    dx_n = np.zeros(T, dtype=np.float32)
    dy_n = np.zeros(T, dtype=np.float32)
    dt_p = np.zeros(T, dtype=np.float32)
    dt_n = np.zeros(T, dtype=np.float32)

    if T > 1:
        dx_p[1:] = np.where(has_prev[1:], np.clip(X[1:] - X[:-1], -3.0, 3.0), 0.0)
        dy_p[1:] = np.where(has_prev[1:], np.clip(Y[1:] - Y[:-1], -3.0, 3.0), 0.0)
        dt_p[1:] = np.where(has_prev[1:], np.clip((TM[1:] - TM[:-1]) / 25.0, 0.04, 8.0), 0.0)
        dx_n[:-1] = np.where(has_next[:-1], np.clip(X[1:] - X[:-1], -3.0, 3.0), 0.0)
        dy_n[:-1] = np.where(has_next[:-1], np.clip(Y[1:] - Y[:-1], -3.0, 3.0), 0.0)
        dt_n[:-1] = np.where(has_next[:-1], np.clip((TM[1:] - TM[:-1]) / 25.0, 0.04, 8.0), 0.0)

    vx = np.zeros(T, dtype=np.float32)
    vy = np.zeros(T, dtype=np.float32)
    both = has_prev & has_next
    only_n = (~has_prev) & has_next
    only_p = has_prev & (~has_next)
    if np.any(both):
        denom = dt_p[both] + dt_n[both]
        vx[both] = np.clip((dx_p[both] + dx_n[both]) / denom, -4.0, 4.0)
        vy[both] = np.clip((dy_p[both] + dy_n[both]) / denom, -4.0, 4.0)
    if np.any(only_n):
        vx[only_n] = np.clip(dx_n[only_n] / dt_n[only_n], -4.0, 4.0)
        vy[only_n] = np.clip(dy_n[only_n] / dt_n[only_n], -4.0, 4.0)
    if np.any(only_p):
        vx[only_p] = np.clip(dx_p[only_p] / dt_p[only_p], -4.0, 4.0)
        vy[only_p] = np.clip(dy_p[only_p] / dt_p[only_p], -4.0, 4.0)

    spd = np.hypot(vx, vy).astype(np.float32)
    mean_spd = float(np.mean(spd))
    rel_spd = np.clip(spd / (mean_spd + 0.15), 0.0, 4.0)

    lp = np.hypot(dx_p, dy_p)
    ln = np.hypot(dx_n, dy_n)
    valid_turn = both & (lp > 1e-4) & (ln > 1e-4)
    cos_turn = np.ones(T, dtype=np.float32)
    sin_turn = np.zeros(T, dtype=np.float32)
    if np.any(valid_turn):
        prod = lp[valid_turn] * ln[valid_turn]
        cos_turn[valid_turn] = np.clip((dx_p[valid_turn] * dx_n[valid_turn] + dy_p[valid_turn] * dy_n[valid_turn]) / prod, -1.0, 1.0)
        sin_turn[valid_turn] = np.clip((dx_p[valid_turn] * dy_n[valid_turn] - dy_p[valid_turn] * dx_n[valid_turn]) / prod, -1.0, 1.0)

    feats[:, 52] = min_d2
    feats[:, 53] = margin_d2
    feats[:, 54] = dx_p
    feats[:, 55] = dy_p
    feats[:, 56] = dx_n
    feats[:, 57] = dy_n
    feats[:, 58] = vx
    feats[:, 59] = vy
    feats[:, 60] = spd
    feats[:, 61] = rel_spd
    feats[:, 62] = cos_turn
    feats[:, 63] = sin_turn
    feats[:, 64] = np.clip(dx_n - dx_p, -3.0, 3.0)
    feats[:, 65] = np.clip(dy_n - dy_p, -3.0, 3.0)
    feats[:, 66] = dt_p
    feats[:, 67] = dt_n
    feats[:, 68] = (~has_prev).astype(np.float32)
    feats[:, 69] = (~has_next).astype(np.float32)
    return feats


def load_cached_splits(layouts: dict):
    layout_names = sorted(layouts.keys())
    kx_table, ky_table = [], []
    for ln in layout_names:
        k = layouts[ln]
        ux = float(np.mean(2.0 * k[:, 2]))
        uy = float(np.mean(2.0 * k[:, 3]))
        cx0 = float(np.mean(k[:, 0]))
        cy0 = float(np.mean(k[:, 1]))
        kx_table.append(((k[:, 0] - cx0) / ux).astype(np.float32))
        ky_table.append(((k[:, 1] - cy0) / uy).astype(np.float32))
    tr = np.load(DATA_DIR / "cache_train_v1.npz", allow_pickle=False)
    dv = np.load(DATA_DIR / "cache_dev_v1.npz", allow_pickle=False)
    return (
        (tr["frames"], tr["offsets"], tr["lay_ids"], tr["words"]),
        (dv["frames"], dv["offsets"], dv["lay_ids"], dv["words"]),
        np.stack(kx_table, axis=0),
        np.stack(ky_table, axis=0),
        layout_names,
    )


def apply_row_stagger_shear(frames: np.ndarray, kx: np.ndarray, ky: np.ndarray, rng: np.random.Generator):
    s0 = 0.0
    s1 = float(rng.uniform(-0.30, 0.18))
    s2 = float(rng.uniform(-0.72, 0.22))
    yp = np.array([-1.0, 0.0, 1.0], dtype=np.float32)
    sp = np.array([s0, s1, s2], dtype=np.float32)
    f_new = frames.copy()
    f_new[:, 0] += np.interp(frames[:, 1], yp, sp).astype(np.float32)
    kx_new = (kx + np.interp(ky, yp, sp)).astype(np.float32)
    return f_new, kx_new, ky


def simulate_fluid_motor_stroke(word: str, kx: np.ndarray, ky: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Flash-Hogan minimum-jerk + corner-rounding fluid human motor trajectory for phonotactic regularization."""
    # Deduplicate consecutive identical letters with optional dwell
    anchors_x, anchors_y, dwells = [], [], []
    for ch in word:
        c = ord(ch) - 97
        jx = float(rng.normal(0.0, 0.16))
        jy = float(rng.normal(0.0, 0.15))
        tx = float(kx[c]) + jx
        ty = float(ky[c]) + jy
        if anchors_x and ch == prev_ch:
            dwells[-1] = True
            continue
        anchors_x.append(tx)
        anchors_y.append(ty)
        dwells.append(False)
        prev_ch = ch

    m = len(anchors_x)
    if m == 1:
        return np.array([(anchors_x[0], anchors_y[0], 0.0, 0.0), (anchors_x[0], anchors_y[0], 80.0, 0.0)], dtype=np.float32)

    ax = np.array(anchors_x, dtype=np.float32)
    ay = np.array(anchors_y, dtype=np.float32)

    # Human corner undershoot / smoothing on interior anchors (collinear keys stay on line; sharp turns undershoot 12~32%)
    round_alpha = float(rng.uniform(0.10, 0.28))
    if m >= 3:
        sx = ax.copy()
        sy = ay.copy()
        sx[1:-1] = (1.0 - round_alpha) * ax[1:-1] + 0.5 * round_alpha * (ax[:-2] + ax[2:])
        sy[1:-1] = (1.0 - round_alpha) * ay[1:-1] + 0.5 * round_alpha * (ay[:-2] + ay[2:])
        ax, ay = sx, sy

    base_spd = float(rng.uniform(0.008, 0.024))  # key-cells / ms (8..24 kw/s)
    raw_pts = [(float(ax[0]), float(ay[0]), 0.0, 0.0)]
    cur_t = 0.0

    for i in range(m - 1):
        p0x, p0y = float(ax[i]), float(ay[i])
        p1x, p1y = float(ax[i + 1]), float(ay[i + 1])
        dx, dy = p1x - p0x, p1y - p0y
        dist = math.hypot(dx, dy)
        # Collinear transit vs sharp turn modulation: humans slow less at collinear pass-throughs!
        collinear_factor = 1.0
        if i + 2 < m:
            d2x, d2y = float(ax[i + 2]) - p1x, float(ay[i + 2]) - p1y
            l2 = math.hypot(d2x, d2y)
            if dist > 0.2 and l2 > 0.2:
                cos_a = (dx * d2x + dy * d2y) / (dist * l2)
                if cos_a > 0.75:
                    collinear_factor = float(rng.uniform(0.68, 0.92))  # faster fluid pass-through!

        seg_dt = max(45.0, (dist / base_spd + float(rng.uniform(25.0, 75.0))) * collinear_factor)
        n_steps = max(4, int(round(seg_dt / 14.0)))
        arc = float(rng.normal(0.0, 0.09)) * min(2.0, dist * 0.22)
        nx = -dy / max(1e-4, dist)
        ny = dx / max(1e-4, dist)

        # Blend minimum-jerk (stopped at corners) with constant-velocity cruise (fluid at collinear keys)
        cruise_blend = 0.65 if collinear_factor < 0.95 else float(rng.uniform(0.15, 0.45))
        for s in range(1, n_steps + 1):
            u = s / float(n_steps)
            mj = u * u * (3.0 - 2.0 * u)
            prog = (1.0 - cruise_blend) * mj + cruise_blend * u
            bell = 4.0 * u * (1.0 - u)
            px = p0x + prog * dx + arc * bell * nx
            py = p0y + prog * dy + arc * bell * ny
            pt = cur_t + u * seg_dt
            raw_pts.append((px, py, pt, 0.0))
        cur_t += seg_dt
        if dwells[i + 1]:
            cur_t += float(rng.uniform(75.0, 145.0))
            raw_pts.append((p1x, p1y, cur_t, 0.0))

    arr = np.array(raw_pts, dtype=np.float32)
    return resample_cell_points(arr)


class SwipeCtcDataset(Dataset):
    def __init__(self, data_tuple, kx_table, ky_table, qwerty_id: int, training: bool = True):
        self.frames, self.offsets, self.lay_ids, self.words = data_tuple
        self.kx_table = kx_table
        self.ky_table = ky_table
        self.qwerty_id = qwerty_id
        self.training = training
        self.qwerty_indices = np.where(self.lay_ids == qwerty_id)[0]

    def __len__(self):
        return len(self.words)

    def _get_single(self, idx: int):
        s = int(self.offsets[idx])
        e = int(self.offsets[idx + 1])
        return self.frames[s:e].copy(), int(self.lay_ids[idx]), str(self.words[idx])

    def build_char_balanced_weights(self) -> np.ndarray:
        counts = np.ones(26, dtype=np.float64)
        for w in self.words:
            for ch in str(w):
                c = ord(ch) - 97
                if 0 <= c < 26:
                    counts[c] += 1.0
        freq = counts / np.sum(counts)
        inv_w = (1.0 / np.maximum(freq, 1e-5)) ** 0.48
        inv_w /= np.mean(inv_w)
        sample_w = np.ones(len(self.words), dtype=np.float64)
        for i, w in enumerate(self.words):
            ws = str(w)
            if ws:
                sample_w[i] = float(np.max([inv_w[ord(ch) - 97] for ch in ws]))
        return sample_w

    def __getitem__(self, idx: int):
        rng = np.random.default_rng() if self.training else None

        # 18% Phonotactic-deconfounding fluid motor trajectories (uniform random 411 Pinyin syllables + uniform 26-char chains)
        if self.training and rng.random() < 0.18:
            kx = self.kx_table[self.qwerty_id].copy()
            ky = self.ky_table[self.qwerty_id].copy()
            if rng.random() < 0.75:
                n_syl = int(rng.choice([1, 2, 2, 3, 3, 4, 4, 5]))
                chosen = [MANDARIN_SYLLABLE_LIST[int(rng.integers(0, len(MANDARIN_SYLLABLE_LIST)))] for _ in range(n_syl)]
                word = "".join(chosen)[:22]
            else:
                L = int(rng.integers(3, 15))
                word = "".join(chr(97 + int(rng.integers(0, 26))) for _ in range(L))
            # Apply random row stagger directly to key centers BEFORE simulating motor stroke!
            s1 = float(rng.uniform(-0.30, 0.18))
            s2 = float(rng.uniform(-0.72, 0.22))
            kx = (kx + np.interp(ky, np.array([-1.0, 0.0, 1.0]), np.array([0.0, s1, s2]))).astype(np.float32)
            fr = simulate_fluid_motor_stroke(word, kx, ky, rng)
            if rng.random() < 0.45:
                fr[:, 0] += rng.normal(0.0, 0.03, size=len(fr)).astype(np.float32)
                fr[:, 1] += rng.normal(0.0, 0.03, size=len(fr)).astype(np.float32)
            feats = extract_features_from_cell(fr, kx, ky)
            targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
            return feats, targets

        fr, lid, word = self._get_single(idx)
        kx = self.kx_table[lid].copy()
        ky = self.ky_table[lid].copy()

        # 30% Fluid Multi-word real-human trajectory splicing (trimming internal stop tails so internal transitions flow!)
        if self.training and lid == self.qwerty_id and len(word) <= 8 and rng.random() < 0.30:
            n_parts = int(rng.choice([2, 2, 3, 4]))
            continuous_bridge = (rng.random() < 0.75)
            # Trim final 1-2 stationary dwell frames on internal prefix
            fr_first = fr[:-1] if (continuous_bridge and len(fr) > 10) else fr
            parts_fr = [fr_first]
            parts_w = [word]
            tot_chars = len(word)
            cur_t = float(fr_first[-1, 2])
            cur_seg = int(fr_first[-1, 3])

            for p_i in range(n_parts - 1):
                j = int(self.qwerty_indices[int(rng.integers(0, len(self.qwerty_indices)))])
                fr2, _, w2 = self._get_single(j)
                if tot_chars + len(w2) > 22 or (int(fr2[-1, 3]) > 0 and continuous_bridge):
                    break
                is_last_part = (p_i == n_parts - 2)
                if continuous_bridge and len(fr2) > 10:
                    fr2 = fr2[1:] if is_last_part else fr2[1:-1]

                p_prev = parts_fr[-1][-1]
                p_next = fr2[0]
                if continuous_bridge:
                    dx = float(p_next[0] - p_prev[0])
                    dy = float(p_next[1] - p_prev[1])
                    dist = math.hypot(dx, dy)
                    n_bridge = max(0, int(round(dist / 0.30)) - 1)
                    cruise_spd = float(rng.uniform(0.011, 0.025))
                    bridge_dt = max(28.0, dist / cruise_spd)
                    if n_bridge > 0 and dist > 0.36:
                        arc = float(rng.normal(0.0, 0.10)) * min(2.0, dist * 0.2)
                        nx = -dy / max(1e-4, dist)
                        ny = dx / max(1e-4, dist)
                        b_rows = []
                        for bi in range(1, n_bridge + 1):
                            u = bi / (n_bridge + 1.0)
                            # Fluid linear + slight ease bridge (no full stop!)
                            s_u = 0.35 * (u * u * (3.0 - 2.0 * u)) + 0.65 * u
                            bell = 4.0 * u * (1.0 - u)
                            b_rows.append((
                                float(p_prev[0]) + s_u * dx + arc * bell * nx,
                                float(p_prev[1]) + s_u * dy + arc * bell * ny,
                                cur_t + u * bridge_dt,
                                float(cur_seg),
                            ))
                        parts_fr.append(np.array(b_rows, dtype=np.float32))
                    fr2_shifted = fr2.copy()
                    fr2_shifted[:, 2] = (fr2[:, 2] - fr2[0, 2]) + cur_t + bridge_dt
                    fr2_shifted[:, 3] = float(cur_seg)
                else:
                    gap_ms = float(rng.uniform(25.0, 140.0))
                    cur_seg += 1
                    fr2_shifted = fr2.copy()
                    fr2_shifted[:, 2] = (fr2[:, 2] - fr2[0, 2]) + cur_t + gap_ms
                    fr2_shifted[:, 3] = fr2[:, 3] + float(cur_seg)
                    cur_seg = int(fr2_shifted[-1, 3])

                cur_t = float(fr2_shifted[-1, 2])
                parts_fr.append(fr2_shifted)
                parts_w.append(w2)
                tot_chars += len(w2)

            fr = np.concatenate(parts_fr, axis=0)
            word = "".join(parts_w)
            if len(fr) > 216:
                idx_sub = np.linspace(0, len(fr) - 1, 216).round().astype(np.int32)
                fr = fr[idx_sub]

        if self.training:
            if lid == self.qwerty_id and rng.random() < 0.72:
                fr, kx, ky = apply_row_stagger_shear(fr, kx, ky, rng)
            if rng.random() < 0.70:
                t_scale = float(math.exp(rng.uniform(-0.75, 0.95)))
                fr[:, 2] = fr[0, 2] + (fr[:, 2] - fr[0, 2]) * t_scale
            if rng.random() < 0.58:
                sx = float(rng.uniform(0.91, 1.07))
                sy = float(rng.uniform(0.88, 1.10))
                ox = float(rng.normal(0.0, 0.16))
                oy = float(rng.normal(0.0, 0.15))
                fr[:, 0] = fr[:, 0] * sx + ox
                fr[:, 1] = fr[:, 1] * sy + oy
            if rng.random() < 0.40:
                fr[:, 0] += rng.normal(0.0, 0.032, size=len(fr)).astype(np.float32)
                fr[:, 1] += rng.normal(0.0, 0.032, size=len(fr)).astype(np.float32)

        feats = extract_features_from_cell(fr, kx, ky)
        targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
        return feats, targets


def collate_ctc(batch):
    T_max = max(len(x[0]) for x in batch)
    L_sum = sum(len(x[1]) for x in batch)
    B = len(batch)
    feats = torch.zeros((B, T_max, FEAT_DIM), dtype=torch.float32)
    in_lens = torch.empty(B, dtype=torch.int32)
    tgts = torch.empty(L_sum, dtype=torch.int32)
    tgt_lens = torch.empty(B, dtype=torch.int32)
    pos = 0
    for i, (f, t) in enumerate(batch):
        tf, tl = len(f), len(t)
        feats[i, :tf] = torch.from_numpy(f)
        in_lens[i] = tf
        tgts[pos : pos + tl] = torch.from_numpy(t)
        tgt_lens[i] = tl
        pos += tl
    return feats, tgts, in_lens, tgt_lens


class ResDilatedConvBlock(nn.Module):
    def __init__(self, dim: int, dilation: int, dropout: float = 0.06):
        super().__init__()
        self.norm = nn.LayerNorm(dim, eps=1e-5)
        self.conv = nn.Conv1d(dim, dim, kernel_size=3, padding=dilation, dilation=dilation, bias=True)
        self.pw = nn.Linear(dim, dim, bias=True)
        self.drop = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        h = self.norm(x) * mask
        h = self.conv(h.transpose(1, 2)).transpose(1, 2)
        h = F.silu(h)
        h = self.drop(self.pw(h)) * mask
        return x + h


class SwipeCtcTcnNet(nn.Module):
    """Language-agnostic 6-Block Dilated Residual TCN Acoustic Swipe Encoder (29-frame = 8.7-key local receptive field)."""

    def __init__(self, feat_dim: int = FEAT_DIM, conv_dim: int = CONV_DIM, num_classes: int = NUM_CLASSES):
        super().__init__()
        self.in_linear = nn.Linear(feat_dim, conv_dim, bias=True)
        self.in_norm = nn.LayerNorm(conv_dim, eps=1e-5)
        self.blocks = nn.ModuleList([ResDilatedConvBlock(conv_dim, dilation=d, dropout=0.06) for d in DILATIONS])
        self.head_norm = nn.LayerNorm(conv_dim, eps=1e-5)
        self.head = nn.Linear(conv_dim, num_classes, bias=True)

    def forward(self, x: torch.Tensor, lengths: torch.Tensor) -> torch.Tensor:
        B, T, _ = x.shape
        ar = torch.arange(T, device=x.device)[None, :]
        mask = (ar < lengths[:, None]).unsqueeze(-1).to(x.dtype)
        h = F.silu(self.in_norm(self.in_linear(x))) * mask
        for blk in self.blocks:
            h = blk(h, mask)
        logits = self.head(self.head_norm(h))
        return F.log_softmax(logits, dim=-1)


def greedy_decode_batch(log_probs: np.ndarray, lengths: np.ndarray) -> list[str]:
    preds = np.argmax(log_probs, axis=-1)
    res = []
    for i, L in enumerate(lengths):
        seq = preds[i, : int(L)]
        chars = []
        prev = -1
        for c in seq:
            if c != prev and c != BLANK_IDX:
                chars.append(chr(97 + int(c)))
            prev = c
        res.append("".join(chars))
    return res


def logaddexp(a: float, b: float) -> float:
    if a <= -1e15:
        return b
    if b <= -1e15:
        return a
    return (a + math.log1p(math.exp(b - a))) if a > b else (b + math.log1p(math.exp(a - b)))


def build_eval_zh_trie(zh_json_path: Path, remove_phrases: set[str] | None = None):
    raw = json.loads(zh_json_path.read_text(encoding="utf-8-sig"))
    phrases = raw["phrases"]
    bigrams = raw["bigrams"]

    children = [{}]
    completions = [[]]
    node_char = [-1]

    def insert(letters: str, text: str, prior: float, fs: str, ls: str, ns: int, can_loop: bool):
        u = 0
        for ch in letters:
            c = ord(ch) - 97
            nxt = children[u].get(c)
            if nxt is None:
                nxt = len(children)
                children[u][c] = nxt
                children.append({})
                completions.append([])
                node_char.append(c)
            u = nxt
        for idx, ex in enumerate(completions[u]):
            if ex[0] == text:
                completions[u][idx] = (text, min(ex[1], prior), fs, ls, ns, ex[5] or can_loop)
                completions[u].sort(key=lambda x: x[1])
                completions[u] = completions[u][:3]
                return
        completions[u].append((text, prior, fs, ls, ns, can_loop))
        completions[u].sort(key=lambda x: x[1])
        completions[u] = completions[u][:3]

    for s, p in MANDARIN_SYLLABLE_PRIORS.items():
        insert(s, s, p, s, s, 1, True)

    max_log = {1: 1.0, 2: 1.0, 3: 1.0, 4: 1.0}
    parsed = []
    for sk, wt in phrases:
        sk = str(sk).strip().lower().strip("'")
        if remove_phrases and sk in remove_phrases:
            continue
        syls = [x for x in sk.split("'") if x]
        if not (1 <= len(syls) <= 8) or not all(s in MANDARIN_SYLLABLE_PRIORS for s in syls):
            continue
        lf = math.log1p(max(1.0, float(wt)))
        bl = min(4, len(syls))
        if lf > max_log[bl]:
            max_log[bl] = lf
        parsed.append(("".join(syls), "'".join(syls), syls, lf))

    for letters, sk, syls, lf in parsed:
        ns = len(syls)
        ml = max_log[min(4, ns)]
        if ns == 1:
            prior = min(MANDARIN_SYLLABLE_PRIORS.get(sk, 0.42), 1.50 * (1.0 - lf / ml))
        else:
            prior = 1.45 * (1.0 - lf / ml)
        insert(letters, sk, prior, syls[0], syls[-1], ns, ns <= 2)

    bg_costs = {}
    for ps, pairs in bigrams.items():
        if not pairs:
            continue
        mbl = max(1.0, max(math.log1p(max(1.0, float(p[1]))) for p in pairs))
        bg_costs[ps] = {str(p[0]): 0.08 + 0.52 * (1.0 - math.log1p(max(1.0, float(p[1]))) / mbl) for p in pairs}

    min_sub = [0.0] * len(children)
    for u in range(len(children) - 1, -1, -1):
        best = min((c[1] for c in completions[u]), default=99.0)
        for ch_u in children[u].values():
            if min_sub[ch_u] < best:
                best = min_sub[ch_u]
        min_sub[u] = 0.0 if best > 50.0 else best

    return children, completions, node_char, bg_costs, min_sub


def ctc_decode_zh_trie(log_probs: np.ndarray, trie_pack, beam_width: int = 96, acoustic_scale: float = 0.65, prior_scale: float = 0.85):
    children, completions, _node_char, bg_costs, min_sub = trie_pack
    T = len(log_probs)

    def trans_cost(prev_s: str, next_s: str, ns: int) -> float:
        if not prev_s:
            return 0.0
        base = 0.48 if ns >= 2 else 1.12
        row = bg_costs.get(prev_s)
        if row is not None and next_s in row:
            return base + row[next_s]
        return base + (0.85 if ns >= 2 else 1.25)

    NEG_INF = -1e18
    beam = {(0, ""): [0.0, NEG_INF, 0.0, -1, "", 0]}

    for t in range(T):
        lp = log_probs[t]
        lp_blank = float(lp[BLANK_IDX])
        nxt_beam = {}

        def acc_state(key, add_pb, add_pnb, pc, lch, psyl, nsyl):
            cur = nxt_beam.get(key)
            if cur is None:
                nxt_beam[key] = [add_pb, add_pnb, pc, lch, psyl, nsyl]
            else:
                cur[0] = logaddexp(cur[0], add_pb)
                cur[1] = logaddexp(cur[1], add_pnb)
                if pc < cur[2]:
                    cur[2] = pc
                    cur[4] = psyl
                    cur[5] = nsyl

        for (u, pref), (pb, pnb, pc, lch, psyl, nsyl) in beam.items():
            ptot = logaddexp(pb, pnb)
            acc_state((u, pref), ptot + lp_blank, NEG_INF, pc, lch, psyl, nsyl)
            if lch >= 0 and pnb > -1e15:
                acc_state((u, pref), NEG_INF, pnb + float(lp[lch]), pc, lch, psyl, nsyl)
            for c, v in children[u].items():
                src = pb if (c == lch) else ptot
                if src <= -1e15:
                    continue
                ext_pnb = src + float(lp[c])
                acc_state((v, pref), NEG_INF, ext_pnb, pc, c, psyl, nsyl)
                for txt, c_prior, fs, ls, c_ns, can_loop in completions[v]:
                    if can_loop and (nsyl + c_ns) <= 8:
                        npc = pc + c_prior + trans_cost(psyl, fs, c_ns)
                        jpref = f"{pref}'{txt}" if pref else txt
                        acc_state((0, jpref), NEG_INF, ext_pnb, npc, c, ls, nsyl + c_ns)

        if len(nxt_beam) > beam_width:
            scored = []
            for k, v in nxt_beam.items():
                u = k[0]
                ac_nll = -logaddexp(v[0], v[1])
                est_pc = v[2] + (min_sub[u] if u > 0 else 0.0)
                scored.append((acoustic_scale * ac_nll + prior_scale * est_pc, k, v))
            scored.sort(key=lambda x: x[0])
            beam = {k: v for _, k, v in scored[:beam_width]}
        else:
            beam = nxt_beam

    results = {}
    for (u, pref), (pb, pnb, pc, _lch, psyl, nsyl) in beam.items():
        sp = acoustic_scale * (-logaddexp(pb, pnb))
        if u == 0 and pref:
            pr = prior_scale * pc
            tot = sp + pr
            if pref not in results or tot < results[pref][0]:
                results[pref] = (tot, sp, pr)
        for txt, c_prior, fs, _ls, c_ns, _can_loop in completions[u]:
            if (nsyl + c_ns) > 8:
                continue
            pr = prior_scale * (pc + c_prior + trans_cost(psyl, fs, c_ns))
            out_txt = f"{pref}'{txt}" if pref else txt
            tot = sp + pr
            if out_txt not in results or tot < results[out_txt][0]:
                results[out_txt] = (tot, sp, pr)

    ranked = sorted(results.items(), key=lambda kv: kv[1][0])[:6]
    return [(k, round(v[0], 3), round(v[1], 3), round(v[2], 3)) for k, v in ranked]


def eval_sd_traces(model: nn.Module, device: torch.device, trie_full, trie_ablated):
    trace_file = Path(os.environ.get("KB_SWIPE_EVAL_TRACES", "./sd_eval_traces.jsonl"))
    if not trace_file.is_file():
        return
    rows = [json.loads(line) for line in trace_file.read_text(encoding="utf-8-sig").splitlines() if line.strip()]
    targets = [
        (0, "ni'hao (Trace#0 +200px fix)", +200.0 / 60.5729),
        (1, "ni'hao (Trace#1)", 0.0),
        (3, "ni'hao (Trace#3)", 0.0),
        (4, "shou'wang'xian'feng (Trace#4)", 0.0),
        (5, "guai'wu'lie'ren (Trace#5)", 0.0),
    ]
    model.eval()
    print("  --- Zero-Shot Steam Deck Real User Traces ---", flush=True)
    with torch.no_grad():
        for idx, label, dy_fix in targets:
            r = rows[idx]
            keys = np.array(r["key_cxcyrxry"], dtype=np.float32)
            pts = np.array(
                [(float(p["x"]), float(p["y"]) + dy_fix, float(p["t"]), float(p.get("seg", 0))) for p in r["points"]],
                dtype=np.float32,
            )
            cell_pts, kx, ky, _ = normalize_to_cell(pts, keys)
            fr = resample_cell_points(cell_pts)
            feats = extract_features_from_cell(fr, kx, ky)
            xt = torch.from_numpy(feats[None, :, :]).to(device)
            lt = torch.tensor([len(feats)], dtype=torch.int32, device=device)
            lp = model(xt, lt)[0].cpu().numpy()
            greedy = greedy_decode_batch(lp[None, :, :], np.array([len(feats)]))[0]
            top_full = ctc_decode_zh_trie(lp, trie_full, beam_width=96)
            if idx in (4, 5):
                top_no4 = ctc_decode_zh_trie(lp, trie_ablated, beam_width=96)
                print(
                    f"  [{label}] T={len(feats)} greedy='{greedy}'\n"
                    f"     full_trie : {[x[0] for x in top_full[:4]]} (cost={top_full[0][1] if top_full else None})\n"
                    f"     NO-4CHAR  : {[x[0] for x in top_no4[:4]]} (cost={top_no4[0][1] if top_no4 else None})",
                    flush=True,
                )
            else:
                print(f"  [{label}] T={len(feats)} greedy='{greedy}' -> {[x[0] for x in top_full[:4]]}", flush=True)


def export_c_weights(model: SwipeCtcTcnNet, out_bin: Path):
    """Export deterministic FP16 TCN weight blob with header magic 'KBTN' v1 for C99 loader."""
    sd = model.state_dict()
    ordered_keys = [
        "in_linear.weight", "in_linear.bias",
        "in_norm.weight", "in_norm.bias",
    ]
    for b in range(NUM_BLOCKS):
        ordered_keys.extend([
            f"blocks.{b}.norm.weight", f"blocks.{b}.norm.bias",
            f"blocks.{b}.conv.weight", f"blocks.{b}.conv.bias",
            f"blocks.{b}.pw.weight", f"blocks.{b}.pw.bias",
        ])
    ordered_keys.extend([
        "head_norm.weight", "head_norm.bias",
        "head.weight", "head.bias",
    ])
    with out_bin.open("wb") as f:
        f.write(struct.pack("<4sIIIIII", b"KBTN", 1, FEAT_DIM, CONV_DIM, NUM_BLOCKS, NUM_CLASSES, len(ordered_keys)))
        tot_params = 0
        for k in ordered_keys:
            arr = sd[k].detach().cpu().numpy().astype(np.float16).ravel()
            tot_params += arr.size
            f.write(struct.pack("<I", arr.size))
            f.write(arr.tobytes())
    print(f"[Export] Wrote {tot_params} FP16 params ({out_bin.stat().st_size / 1024:.1f} KiB) -> {out_bin}", flush=True)


def main():
    torch.manual_seed(42)
    np.random.seed(42)
    random.seed(42)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[Init] Device: {device} ({torch.cuda.get_device_name(0) if device.type == 'cuda' else 'cpu'})", flush=True)

    layouts = load_layouts()
    tr_data, dv_data, kx_table, ky_table, layout_names = load_cached_splits(layouts)
    qwerty_id = layout_names.index("qwerty")

    zh_json = Path(os.environ.get("KB_SWIPE_ZH_LEXICON", "./zh_lexicon.json"))
    trie_full = build_eval_zh_trie(zh_json)
    trie_ablated = build_eval_zh_trie(zh_json, remove_phrases={"shou'wang'xian'feng", "guai'wu'lie'ren"})

    train_ds = SwipeCtcDataset(tr_data, kx_table, ky_table, qwerty_id=qwerty_id, training=True)
    sample_weights = train_ds.build_char_balanced_weights()
    sampler = WeightedRandomSampler(torch.from_numpy(sample_weights), num_samples=len(train_ds), replacement=True)

    dv_sub = (dv_data[0], dv_data[1][:8001], dv_data[2][:8000], dv_data[3][:8000])
    dev_ds = SwipeCtcDataset(dv_sub, kx_table, ky_table, qwerty_id=qwerty_id, training=False)

    train_loader = DataLoader(train_ds, batch_size=384, sampler=sampler, num_workers=6, pin_memory=True, collate_fn=collate_ctc, persistent_workers=True)
    dev_loader = DataLoader(dev_ds, batch_size=384, shuffle=False, num_workers=2, pin_memory=True, collate_fn=collate_ctc)

    model = SwipeCtcTcnNet().to(device)
    print(f"[Model] SwipeCtcTcnNet parameters: {sum(p.numel() for p in model.parameters()):,}", flush=True)

    epochs = 8
    optimizer = torch.optim.AdamW(model.parameters(), lr=2.8e-3, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.OneCycleLR(
        optimizer, max_lr=2.8e-3, epochs=epochs, steps_per_epoch=len(train_loader), pct_start=0.12
    )
    ctc_loss = nn.CTCLoss(blank=BLANK_IDX, zero_infinity=True)
    scaler = torch.amp.GradScaler("cuda", enabled=(device.type == "cuda"))

    best_val_loss = 1e9
    for ep in range(1, epochs + 1):
        t0 = time.time()
        model.train()
        loss_sum, n_batches = 0.0, 0
        for feats, tgts, in_lens, tgt_lens in train_loader:
            feats = feats.to(device, non_blocking=True)
            tgts = tgts.to(device, non_blocking=True)
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=(device.type == "cuda")):
                log_p = model(feats, in_lens.to(device, non_blocking=True))
                loss = ctc_loss(log_p.transpose(0, 1).float(), tgts, in_lens, tgt_lens)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            old_sc = scaler.get_scale()
            scaler.step(optimizer)
            scaler.update()
            if scaler.get_scale() >= old_sc:
                scheduler.step()
            loss_sum += float(loss.item())
            n_batches += 1

        model.eval()
        exact, tot, val_loss, vb = 0, 0, 0.0, 0
        with torch.no_grad():
            for feats, tgts, in_lens, tgt_lens in dev_loader:
                feats_d = feats.to(device, non_blocking=True)
                log_p = model(feats_d, in_lens.to(device, non_blocking=True))
                vl = ctc_loss(log_p.transpose(0, 1).float(), tgts.to(device), in_lens, tgt_lens)
                val_loss += float(vl.item())
                vb += 1
                preds = greedy_decode_batch(log_p.cpu().numpy(), in_lens.numpy())
                pos = 0
                t_np = tgts.numpy()
                for i, tl in enumerate(tgt_lens.numpy()):
                    gt = "".join(chr(97 + int(c)) for c in t_np[pos : pos + tl])
                    pos += tl
                    if preds[i] == gt:
                        exact += 1
                    tot += 1

        v_loss = val_loss / max(1, vb)
        greedy_acc = 100.0 * exact / max(1, tot)
        dt = time.time() - t0
        print(
            f"[Epoch {ep:02d}/{epochs}] train_loss={loss_sum/max(1,n_batches):.4f} "
            f"val_loss={v_loss:.4f} en_dev_greedy_exact={greedy_acc:.2f}% ({dt:.1f}s)",
            flush=True,
        )
        if v_loss < best_val_loss:
            best_val_loss = v_loss
            torch.save(model.state_dict(), OUT_DIR / "best_swipe_tcn.pt")
            export_c_weights(model, OUT_DIR / "kb_swipe_ctc_weights_fp16.bin")

        try:
            eval_sd_traces(model, device, trie_full, trie_ablated)
        except Exception as exc:
            print(f"  [Warn] eval_sd_traces error: {exc}", flush=True)


if __name__ == "__main__":
    main()
