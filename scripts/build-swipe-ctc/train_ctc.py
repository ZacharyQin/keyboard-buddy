import collections
import json
import math
import os
import random
import re
import struct
import subprocess
import time
import urllib.request
from pathlib import Path
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader, WeightedRandomSampler

DATA_DIR = Path(os.environ.get("KB_SWIPE_DATA_DIR", "./data"))
OUT_DIR = Path(os.environ.get("KB_SWIPE_OUT_DIR", "./checkpoints"))
OUT_DIR.mkdir(parents=True, exist_ok=True)

HF_BASE = "https://huggingface.co/datasets/futo-org/swipe.futo.org/resolve/main"
LATIN_LAYOUT_NAMES = (
    "azerty", "clearflow", "dvorak", "german", "kasroz",
    "lithuanian_qwerty", "qwerty", "qwertz", "spanish",
)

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
_PURE_ASCII_WORD_RE = re.compile(r"^[a-z]{2,22}$")


def min_ctc_frames_for_word(word: str) -> int:
    repeats = sum(1 for a, b in zip(word, word[1:]) if a == b)
    return len(word) + repeats + 1


def dedup_letters(word: str) -> str:
    out = []
    for ch in word:
        if "a" <= ch <= "z" and (not out or out[-1] != ch):
            out.append(ch)
    return "".join(out)


def _download_file(url: str, dst: Path, byte_range: str | None = None):
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.is_file() and dst.stat().st_size > 0:
        return
    tmp = dst.with_suffix(dst.suffix + ".part")
    curl_bin = "curl.exe" if os.name == "nt" else "curl"
    cmd = [curl_bin, "-fSL", "--retry", "3", "-o", str(tmp)]
    if byte_range:
        cmd.extend(["-r", byte_range])
    cmd.append(url)
    print(f"[Download] {url} (range={byte_range or 'full'}) -> {dst}", flush=True)
    res = subprocess.run(cmd, check=False)
    if res.returncode != 0 or not tmp.is_file() or tmp.stat().st_size == 0:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        if byte_range:
            req.add_header("Range", f"bytes={byte_range}")
        with urllib.request.urlopen(req, timeout=120) as resp, tmp.open("wb") as wf:
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                wf.write(chunk)
    tmp.replace(dst)


def ensure_layouts_and_caches():
    layouts_dir = DATA_DIR / "layouts"
    layouts_dir.mkdir(parents=True, exist_ok=True)
    for ln in LATIN_LAYOUT_NAMES:
        p = layouts_dir / f"{ln}.json"
        if not p.is_file():
            _download_file(f"{HF_BASE}/swipe-5/layouts/{ln}.json", p)

    layouts = load_layouts()
    layout_names = sorted(layouts.keys())
    lay_to_id = {ln: idx for idx, ln in enumerate(layout_names)}

    tr_npz = DATA_DIR / "cache_train_v1.npz"
    dv_npz = DATA_DIR / "cache_dev_v1.npz"
    if tr_npz.is_file() and dv_npz.is_file():
        return layouts

    train_bytes = int(os.environ.get("KB_SWIPE_TRAIN_SLICE_MB", "950")) * 1024 * 1024
    dev_bytes = int(os.environ.get("KB_SWIPE_DEV_SLICE_MB", "75")) * 1024 * 1024

    swipe5_path = DATA_DIR / "raw_swipe5.jsonl"
    train_slice_path = DATA_DIR / "raw_train_slice.jsonl"
    dev_slice_path = DATA_DIR / "raw_dev_slice.jsonl"

    _download_file(f"{HF_BASE}/swipe-5/swipe5.jsonl", swipe5_path)
    _download_file(f"{HF_BASE}/train.jsonl", train_slice_path, byte_range=f"0-{train_bytes}")
    _download_file(f"{HF_BASE}/dev.jsonl", dev_slice_path, byte_range=f"0-{dev_bytes}")

    def parse_jsonl_into_arrays(paths_and_partial: list[tuple[Path, bool]], max_rows: int = 0):
        frames_chunks = []
        offsets = [0]
        lay_ids = []
        words = []
        n_ok = 0
        for p, drop_last_line in paths_and_partial:
            t_start = time.time()
            raw_bytes = p.read_bytes()
            if drop_last_line:
                nl = raw_bytes.rfind(b"\n")
                if nl > 0:
                    raw_bytes = raw_bytes[:nl]
            lines = raw_bytes.decode("utf-8", errors="ignore").splitlines()
            del raw_bytes
            for line in lines:
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                if obj.get("dual_finger", 0):
                    continue
                data = obj.get("data")
                if not isinstance(data, list) or len(data) < 4:
                    continue
                w = str(obj.get("word") or "").strip().lower()
                if not _PURE_ASCII_WORD_RE.match(w):
                    continue
                ln = str(obj.get("layout") or "qwerty").strip().lower()
                if ln not in lay_to_id:
                    continue
                dist = obj.get("distance")
                cw = float(obj.get("canvas_width") or 360.0)
                if dist is not None and float(dist) > max(650.0, 2.2 * cw):
                    continue
                t0 = float(data[0].get("t", 0.0))
                pts = np.empty((len(data), 4), dtype=np.float32)
                valid_pts = True
                for i, pt in enumerate(data):
                    px = float(pt.get("x", 0.0))
                    py = float(pt.get("y", 0.0))
                    ptm = float(pt.get("t", t0)) - t0
                    if not (math.isfinite(px) and math.isfinite(py) and math.isfinite(ptm)):
                        valid_pts = False
                        break
                    pts[i, 0] = px
                    pts[i, 1] = py
                    pts[i, 2] = ptm
                    pts[i, 3] = 0.0
                if not valid_pts:
                    continue
                cell_pts, _, _, _ = normalize_to_cell(pts, layouts[ln])
                fr = resample_cell_points(cell_pts)
                if len(fr) < max(4, min_ctc_frames_for_word(w)):
                    continue
                frames_chunks.append(fr)
                offsets.append(offsets[-1] + len(fr))
                lay_ids.append(lay_to_id[ln])
                words.append(w)
                n_ok += 1
                if max_rows > 0 and n_ok >= max_rows:
                    break
            print(f"[Cache] Parsed {p.name}: total_valid={n_ok} ({time.time() - t_start:.1f}s)", flush=True)
            if max_rows > 0 and n_ok >= max_rows:
                break

        all_frames = np.concatenate(frames_chunks, axis=0).astype(np.float32)
        return (
            all_frames,
            np.array(offsets, dtype=np.int64),
            np.array(lay_ids, dtype=np.int32),
            np.array(words, dtype="<U24"),
        )

    print("[Cache] Building cache_train_v1.npz ...", flush=True)
    tr_frames, tr_off, tr_lay, tr_words = parse_jsonl_into_arrays(
        [(swipe5_path, False), (train_slice_path, True)], max_rows=260000
    )
    np.savez(tr_npz, frames=tr_frames, offsets=tr_off, lay_ids=tr_lay, words=tr_words)

    print("[Cache] Building cache_dev_v1.npz ...", flush=True)
    dv_frames, dv_off, dv_lay, dv_words = parse_jsonl_into_arrays(
        [(dev_slice_path, True)], max_rows=12000
    )
    np.savez(dv_npz, frames=dv_frames, offsets=dv_off, lay_ids=dv_lay, words=dv_words)
    return layouts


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

    dx_k = X[:, None] - kx[None, :]
    dy_k = Y[:, None] - ky[None, :]
    d2 = dx_k * dx_k + dy_k * dy_k
    feats[:, 0:26] = np.exp(-1.60 * d2)
    feats[:, 26:52] = 1.0 / (1.0 + 0.50 * d2)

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


def align_cell_stroke_to_letters(
    fr: np.ndarray,
    dedup: str,
    kx: np.ndarray,
    ky: np.ndarray,
    max_miss: float = 0.68,
) -> list[int] | None:
    """
    Detour-guarded monotone DP alignment in normalized key-cell units.
    Rejects repeated-letter loops (arc_seg <= 1.42 * chord + 0.72, dt <= 420 + 62 * chord).
    """
    m = len(dedup)
    n = len(fr)
    if m < 2 or n < m + 2 or int(round(float(fr[-1, 3]))) != 0:
        return None

    X = fr[:, 0]
    Y = fr[:, 1]
    TM = fr[:, 2]
    diffs = np.hypot(X[1:] - X[:-1], Y[1:] - Y[:-1])
    cum_len = np.empty(n, dtype=np.float32)
    cum_len[0] = 0.0
    np.cumsum(diffs, out=cum_len[1:])

    miss_sq = max_miss * max_miss
    inf = 1e12
    dp = [[inf] * n for _ in range(m)]
    back = [[-1] * n for _ in range(m)]

    c0 = ord(dedup[0]) - 97
    c0x, c0y = float(kx[c0]), float(ky[c0])
    has_start = False
    for t0 in range(min(3, n - m + 1)):
        d0_sq = (float(X[t0]) - c0x) ** 2 + (float(Y[t0]) - c0y) ** 2
        if d0_sq <= miss_sq and float(cum_len[t0]) <= 0.65:
            dp[0][t0] = d0_sq
            has_start = True
    if not has_start:
        return None

    for j in range(1, m):
        cp = ord(dedup[j - 1]) - 97
        cc = ord(dedup[j]) - 97
        px_c, py_c = float(kx[cp]), float(ky[cp])
        cx, cy = float(kx[cc]), float(ky[cc])
        chord = math.hypot(cx - px_c, cy - py_c)
        max_arc = 1.42 * chord + 0.72
        max_dt = 420.0 + 62.0 * chord

        t_min = j
        t_max = n - (m - j)
        valid_prev = [u for u in range(j - 1, t_max) if dp[j - 1][u] < inf * 0.5]
        if not valid_prev:
            return None

        for t in range(t_min, t_max + 1):
            d2 = (float(X[t]) - cx) ** 2 + (float(Y[t]) - cy) ** 2
            if d2 > miss_sq:
                continue
            cur_arc = float(cum_len[t])
            cur_tm = float(TM[t])
            best_val = inf
            best_u = -1
            for u in valid_prev:
                if u >= t:
                    break
                arc_seg = cur_arc - float(cum_len[u])
                if arc_seg > max_arc:
                    continue
                if (cur_tm - float(TM[u])) > max_dt:
                    continue
                detour_pen = 0.25 * max(0.0, arc_seg - chord) ** 2
                cand = dp[j - 1][u] + d2 + detour_pen
                if cand < best_val:
                    best_val = cand
                    best_u = u
            if best_u >= 0:
                dp[j][t] = best_val
                back[j][t] = best_u

    tot_len = float(cum_len[-1])
    end_cands = [
        t for t in range(max(m - 1, n - 4), n)
        if dp[m - 1][t] < inf * 0.5 and (tot_len - float(cum_len[t])) <= 0.65
    ]
    if not end_cands:
        return None
    end_t = min(end_cands, key=lambda t: dp[m - 1][t])

    idxs = [0] * m
    cur = end_t
    for j in range(m - 1, -1, -1):
        idxs[j] = cur
        cur = back[j][cur]
    return idxs


class RealHumanCellSubstrokePool:
    """
    Compact CSR-backed pool of real-human 2..4-letter sub-trajectories (x, y, rel_t in normalized
    QWERTY cell units) for fast multiprocessing pickling on Windows & Linux.
    """

    def __init__(self, seg_pts: np.ndarray, seg_offsets: np.ndarray, ngram_map: dict[str, np.ndarray]):
        self.seg_pts = seg_pts
        self.seg_offsets = seg_offsets
        self.ngram_map = ngram_map

    @classmethod
    def build_or_load(
        cls,
        cache_npz_path: Path,
        data_tuple,
        qwerty_id: int,
        kx_q: np.ndarray,
        ky_q: np.ndarray,
        max_strokes: int = 85000,
        max_per_ngram: int = 32,
    ) -> "RealHumanCellSubstrokePool":
        if cache_npz_path.is_file():
            z = np.load(cache_npz_path, allow_pickle=False)
            seg_pts = z["seg_pts"]
            seg_offsets = z["seg_offsets"]
            keys = z["ngram_keys"]
            id_flat = z["ngram_id_flat"]
            id_off = z["ngram_id_off"]
            ngram_map = {
                str(keys[i]): id_flat[int(id_off[i]) : int(id_off[i + 1])]
                for i in range(len(keys))
            }
            print(f"[SubstrokePool] Loaded {len(ngram_map):,} human n-grams from {cache_npz_path.name}", flush=True)
            return cls(seg_pts, seg_offsets, ngram_map)

        t0 = time.time()
        frames, offsets, lay_ids, words = data_tuple
        q_idxs = np.where(lay_ids == qwerty_id)[0]
        if len(q_idxs) > max_strokes:
            rng_sub = np.random.default_rng(20261223)
            q_idxs = rng_sub.choice(q_idxs, size=max_strokes, replace=False)
            q_idxs.sort()

        chunks: list[np.ndarray] = []
        seg_off = [0]
        buckets: dict[str, list[int]] = {}
        n_aligned = 0

        for idx in q_idxs:
            s = int(offsets[idx])
            e = int(offsets[idx + 1])
            T = e - s
            if T < 6 or T > 96:
                continue
            w = str(words[idx])
            dedup = dedup_letters(w)
            if len(dedup) < 3 or len(dedup) > 13:
                continue
            fr = frames[s:e]
            aligned = align_cell_stroke_to_letters(fr, dedup, kx_q, ky_q, max_miss=0.68)
            if aligned is None:
                continue
            n_aligned += 1
            m = len(dedup)
            for slen in (4, 3, 2):
                for a in range(0, m - slen + 1):
                    b = a + slen - 1
                    ng = dedup[a : b + 1]
                    b_list = buckets.get(ng)
                    if b_list is not None and len(b_list) >= max_per_ngram:
                        continue
                    f0, f1 = aligned[a], aligned[b]
                    if f1 - f0 < slen:
                        continue
                    sub = fr[f0 : f1 + 1, :3].copy()
                    sub[:, 2] = np.maximum(0.0, sub[:, 2] - sub[0, 2])
                    seg_id = len(seg_off) - 1
                    chunks.append(sub)
                    seg_off.append(seg_off[-1] + len(sub))
                    if b_list is None:
                        buckets[ng] = [seg_id]
                    else:
                        b_list.append(seg_id)

        seg_pts = np.concatenate(chunks, axis=0).astype(np.float32) if chunks else np.zeros((0, 3), dtype=np.float32)
        seg_offsets = np.array(seg_off, dtype=np.int32)
        sorted_keys = sorted(buckets.keys())
        id_lists = [np.array(buckets[k], dtype=np.int32) for k in sorted_keys]
        id_off = np.zeros(len(sorted_keys) + 1, dtype=np.int32)
        for i, arr in enumerate(id_lists):
            id_off[i + 1] = id_off[i] + len(arr)
        id_flat = np.concatenate(id_lists, axis=0).astype(np.int32) if id_lists else np.zeros(0, dtype=np.int32)
        np.savez(
            cache_npz_path,
            seg_pts=seg_pts,
            seg_offsets=seg_offsets,
            ngram_keys=np.array(sorted_keys, dtype="<U8"),
            ngram_id_flat=id_flat,
            ngram_id_off=id_off,
        )
        ngram_map = {sorted_keys[i]: id_lists[i] for i in range(len(sorted_keys))}
        print(
            f"[SubstrokePool] Indexed {n_aligned:,}/{len(q_idxs):,} aligned human swipes -> "
            f"{len(ngram_map):,} unique n-grams ({len(seg_offsets)-1:,} segments) in {time.time()-t0:.1f}s",
            flush=True,
        )
        return cls(seg_pts, seg_offsets, ngram_map)

    def _fallback_bigram(self, c0: str, c1: str, kx: np.ndarray, ky: np.ndarray, rng: np.random.Generator) -> np.ndarray:
        i0, i1 = ord(c0) - 97, ord(c1) - 97
        x0 = float(kx[i0]) + float(rng.normal(0.0, 0.11))
        y0 = float(ky[i0]) + float(rng.normal(0.0, 0.10))
        x1 = float(kx[i1]) + float(rng.normal(0.0, 0.11))
        y1 = float(ky[i1]) + float(rng.normal(0.0, 0.10))
        dx, dy = x1 - x0, y1 - y0
        dist = math.hypot(dx, dy)
        dt = max(46.0, dist * 54.0 + float(rng.uniform(14.0, 38.0)))
        steps = max(4, int(round(dt / 15.0)))
        out = np.empty((steps + 1, 3), dtype=np.float32)
        out[0] = (x0, y0, 0.0)
        for s in range(1, steps + 1):
            u = s / float(steps)
            prog = 0.55 * (u * u * (3.0 - 2.0 * u)) + 0.45 * u
            out[s] = (x0 + prog * dx, y0 + prog * dy, u * dt)
        return out

    def splice_word(
        self,
        raw_word: str,
        kx: np.ndarray,
        ky: np.ndarray,
        rng: np.random.Generator,
        fitts_alpha: float = 0.14,
    ) -> np.ndarray:
        """
        Splice a continuous swipe trajectory for `raw_word` using real-human 2..4-letter substrokes
        with C1 raised-cosine endpoint offset decay + Fitts's Law wide-screen temporal scaling.
        """
        dedup = dedup_letters(raw_word)
        if len(dedup) < 2:
            c0 = ord(dedup[0]) - 97 if dedup else 0
            x0, y0 = float(kx[c0]), float(ky[c0])
            return np.array([(x0, y0, 0.0, 0.0), (x0, y0, 80.0, 0.0)], dtype=np.float32)

        pos = 0
        m = len(dedup)
        pieces: list[np.ndarray] = []
        while pos < m - 1:
            matched = None
            step_adv = 1
            for slen in (4, 3, 2):
                if pos + slen <= m:
                    ng = dedup[pos : pos + slen]
                    ids = self.ngram_map.get(ng)
                    if ids is not None and len(ids) > 0:
                        sid = int(ids[int(rng.integers(0, len(ids)))])
                        s0 = int(self.seg_offsets[sid])
                        s1 = int(self.seg_offsets[sid + 1])
                        matched = self.seg_pts[s0:s1].copy()
                        step_adv = slen - 1
                        break
            if matched is None:
                matched = self._fallback_bigram(dedup[pos], dedup[pos + 1], kx, ky, rng)
                step_adv = 1
            pieces.append(matched)
            pos += step_adv

        first = pieces[0]
        out_rows = [(float(first[k, 0]), float(first[k, 1]), float(first[k, 2])) for k in range(len(first))]
        cur_t = out_rows[-1][2]

        for piece in pieces[1:]:
            prev_x, prev_y, _ = out_rows[-1]
            off_x = prev_x - float(piece[0, 0])
            off_y = prev_y - float(piece[0, 1])
            n_p = len(piece)
            blend_len = max(2, min(n_p - 1, 7))
            for k in range(1, n_p):
                dt = max(6.0, float(piece[k, 2]) - float(piece[k - 1, 2]))
                cur_t += dt
                w = 0.5 * (1.0 + math.cos(math.pi * (k / float(blend_len)))) if k <= blend_len else 0.0
                out_rows.append((float(piece[k, 0]) + w * off_x, float(piece[k, 1]) + w * off_y, cur_t))

        n_tot = len(out_rows)
        arr = np.empty((n_tot, 4), dtype=np.float32)
        arr[0] = (out_rows[0][0], out_rows[0][1], 0.0, 0.0)
        t_acc = 0.0
        for i in range(1, n_tot):
            px, py, pt = out_rows[i - 1]
            cx, cy, ct = out_rows[i]
            dt = max(0.0, ct - pt)
            dk = math.hypot(cx - px, cy - py)
            scale_t = 1.0 + fitts_alpha * math.log1p(2.5 * dk) if fitts_alpha > 0.0 else 1.0
            t_acc += dt * scale_t
            arr[i] = (cx, cy, t_acc, 0.0)
        return arr


def load_rime_training_skeletons() -> tuple[list[str], np.ndarray, set[str]]:
    """Load non-overlapping Rime Pinyin phrase skeletons + explicit benchmark ban set."""
    banned: set[str] = set()
    ban_path = os.environ.get("KB_SWIPE_BANNED_CONCAT", "").strip()
    if ban_path and Path(ban_path).is_file():
        for line in Path(ban_path).read_text(encoding="utf-8").splitlines():
            w = line.strip().lower().replace("'", "")
            if w:
                banned.add(w)

    tsv_path = os.environ.get("KB_SWIPE_RIME_SKELETONS", "").strip()
    words: list[str] = []
    weights: list[float] = []
    if tsv_path and Path(tsv_path).is_file():
        for line in Path(tsv_path).read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            parts = line.split("\t")
            sk = parts[0].strip().lower().strip("'")
            cost = float(parts[1]) if len(parts) > 1 else 1.0
            concat = sk.replace("'", "")
            if concat in banned or not (4 <= len(concat) <= 20):
                continue
            nsyl = sk.count("'") + 1
            len_boost = 1.45 if nsyl >= 3 else 1.0
            w = math.exp(-0.22 * max(0.0, min(12.0, cost))) * len_boost
            words.append(concat)
            weights.append(w)

    if not words:
        return [], np.zeros(0, dtype=np.float64), banned
    probs = np.array(weights, dtype=np.float64)
    probs /= np.sum(probs)
    print(f"[RimeSkeletons] Loaded {len(words):,} zero-leakage Mandarin phrase skeletons (banned={len(banned)})", flush=True)
    return words, probs, banned


def apply_row_stagger_shear(
    frames: np.ndarray,
    kx: np.ndarray,
    ky: np.ndarray,
    rng: np.random.Generator,
    steam_deck_focus: bool = False,
):
    """Smooth quadratic 3-row stagger diffeomorphism (matching Steam Deck OSK -0.18 Row 1, -0.52 Row 2)."""
    if steam_deck_focus:
        s1 = float(np.clip(rng.normal(-0.18, 0.08), -0.34, 0.06))
        s2 = float(np.clip(rng.normal(-0.52, 0.12), -0.76, -0.18))
    else:
        s1 = float(rng.uniform(-0.30, 0.18))
        s2 = float(rng.uniform(-0.72, 0.22))

    h = max(0.55, float(np.max(ky) - np.min(ky)) * 0.5)
    a = (0.5 * s2 - s1) / (h * h)
    b = (0.5 * s2) / h
    c = s1

    f_new = frames.copy()
    fy = np.clip(frames[:, 1], -1.35 * h, 1.35 * h)
    f_new[:, 0] += (a * fy * fy + b * fy + c).astype(np.float32)
    ky_c = np.clip(ky, -1.35 * h, 1.35 * h)
    kx_new = (kx + (a * ky_c * ky_c + b * ky_c + c)).astype(np.float32)
    return f_new, kx_new, ky


def apply_deck_natural_ergonomics(
    frames: np.ndarray,
    word: str,
    kx: np.ndarray,
    ky: np.ndarray,
    rng: np.random.Generator,
) -> np.ndarray:
    """Steam Deck handheld natural wide-screen reach attenuation + mild turning-corner relaxation."""
    T = len(frames)
    if T < 6:
        return frames
    fr = frames.copy()
    X = fr[:, 0].copy()
    Y = fr[:, 1].copy()

    ax0 = 0.5 * float(np.mean(kx)) + 0.5 * float(np.mean(X))
    ay0 = 0.5 * float(np.mean(ky)) + 0.5 * float(np.mean(Y))
    sx = float(rng.uniform(0.84, 0.94))
    sy = float(rng.uniform(0.87, 0.97))
    ox = float(rng.normal(0.0, 0.12))
    oy = float(rng.normal(0.0, 0.11))
    X = ax0 + sx * (X - ax0) + ox
    Y = ay0 + sy * (Y - ay0) + oy

    w = max(2, min(7, T // 6))
    if T >= 2 * w + 4:
        chord_dx = 0.5 * (X[:-2 * w] + X[2 * w:]) - X[w:-w]
        chord_dy = 0.5 * (Y[:-2 * w] + Y[2 * w:]) - Y[w:-w]
        chord_mag = np.hypot(chord_dx, chord_dy)
        order = np.argsort(-chord_mag)
        pull_ratio = float(rng.uniform(0.10, 0.18))
        idx_arr = np.arange(T, dtype=np.float32)
        chosen = []
        for cand_rel in order:
            tc = int(cand_rel) + w
            if tc < max(2, int(0.08 * T)) or tc > min(T - 3, int(0.92 * T)):
                continue
            if any(abs(tc - prev) < max(4, w + 1) for prev in chosen):
                continue
            if float(chord_mag[cand_rel]) < 0.32:
                break
            chosen.append(tc)
            sigma_f = max(2.2, w * 0.75)
            bell = np.exp(-0.5 * ((idx_arr - float(tc)) / sigma_f) ** 2).astype(np.float32)
            X = X + bell * (pull_ratio * float(chord_dx[cand_rel]))
            Y = Y + bell * (pull_ratio * float(chord_dy[cand_rel]))
            if len(chosen) >= 2:
                break

    fr[:, 0] = X
    fr[:, 1] = Y
    fr_res = resample_cell_points(fr)
    if len(fr_res) >= max(4, min_ctc_frames_for_word(word)):
        return fr_res
    return fr


def apply_widescreen_handheld_degradation(
    frames: np.ndarray,
    word: str,
    rng: np.random.Generator,
    force_severe: bool = False,
) -> np.ndarray:
    """Wide-screen fast multi-key error regime (span shrinkage + deep corner shortcutting + OU drift)."""
    T = len(frames)
    if T < 6:
        return frames
    fr = frames.copy()
    X = fr[:, 0].copy()
    Y = fr[:, 1].copy()

    if force_severe or rng.random() < 0.75:
        sx = float(rng.uniform(0.64, 0.84) if force_severe else rng.uniform(0.60, 0.90))
        sy = float(rng.uniform(0.68, 0.88) if force_severe else rng.uniform(0.64, 0.92))
        anchor_w = float(rng.uniform(0.0, 0.30))
        cx = anchor_w * float(X[0]) + (1.0 - anchor_w) * float(np.mean(X))
        cy = anchor_w * float(Y[0]) + (1.0 - anchor_w) * float(np.mean(Y))
        ox = float(rng.normal(0.0, 0.24 if force_severe else 0.22))
        oy = float(rng.normal(0.0, 0.22 if force_severe else 0.20))
        X = cx + sx * (X - cx) + ox
        Y = cy + sy * (Y - cy) + oy

    if T >= 10 and (force_severe or rng.random() < 0.75):
        w = max(2, min(7, T // 5))
        idx_arr = np.arange(T, dtype=np.float32)
        chord_dx = 0.5 * (X[:-2 * w] + X[2 * w:]) - X[w:-w]
        chord_dy = 0.5 * (Y[:-2 * w] + Y[2 * w:]) - Y[w:-w]
        chord_mag = np.hypot(chord_dx, chord_dy)
        n_exc = int(rng.choice([1, 2, 3])) if T >= 18 else 1
        used_centers = []
        order = np.argsort(-chord_mag)
        for cand_rel in order:
            tc = int(cand_rel) + w
            if tc < max(2, int(0.08 * T)) or tc > min(T - 3, int(0.92 * T)):
                continue
            if any(abs(tc - prev_tc) < max(4, w + 1) for prev_tc in used_centers):
                continue
            mag = float(chord_mag[cand_rel])
            if mag < 0.22 and not force_severe:
                break
            used_centers.append(tc)
            sigma_t = float(rng.uniform(2.2, 5.2))
            bell = np.exp(-0.5 * ((idx_arr - float(tc)) / sigma_t) ** 2).astype(np.float32)
            if mag >= 0.22:
                target_pull = float(rng.uniform(0.95, 2.05) if force_severe else rng.uniform(0.70, 2.05))
                pull = min(target_pull, mag * float(rng.uniform(0.50, 0.88)))
                ux_dir = float(chord_dx[cand_rel]) / max(1e-4, mag)
                uy_dir = float(chord_dy[cand_rel]) / max(1e-4, mag)
                perp_jit = float(rng.normal(0.0, 0.20))
                X = X + bell * (pull * ux_dir - perp_jit * uy_dir)
                Y = Y + bell * (pull * uy_dir + perp_jit * ux_dir)
            else:
                ang = float(rng.uniform(0.0, 2.0 * math.pi))
                amp = float(rng.uniform(0.60, 1.35))
                X = X + bell * (amp * math.cos(ang))
                Y = Y + bell * (amp * math.sin(ang))
            if len(used_centers) >= n_exc:
                break

    if force_severe or rng.random() < 0.60:
        rho = float(rng.uniform(0.88, 0.96))
        step_scale = math.sqrt(max(1e-4, 1.0 - rho * rho))
        sigma_ou = float(rng.uniform(0.16, 0.28) if force_severe else rng.uniform(0.11, 0.28))
        eps_x = rng.normal(0.0, 1.0, size=T).astype(np.float32)
        eps_y = rng.normal(0.0, 1.0, size=T).astype(np.float32)
        ou_x = np.empty(T, dtype=np.float32)
        ou_y = np.empty(T, dtype=np.float32)
        ou_x[0] = sigma_ou * eps_x[0] * 0.5
        ou_y[0] = sigma_ou * eps_y[0] * 0.5
        for t_i in range(1, T):
            ou_x[t_i] = rho * ou_x[t_i - 1] + step_scale * sigma_ou * eps_x[t_i]
            ou_y[t_i] = rho * ou_y[t_i - 1] + step_scale * sigma_ou * eps_y[t_i]
        X = X + ou_x
        Y = Y + ou_y

    fr[:, 0] = X
    fr[:, 1] = Y

    if force_severe or rng.random() < 0.85:
        min_req = min_ctc_frames_for_word(word)
        fr_res = resample_cell_points(fr)
        if len(fr_res) >= max(4, min_req):
            return fr_res
    return fr


def apply_sharp_proximity_dropout(feats: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    T = len(feats)
    if T == 0:
        return feats
    r = rng.random()
    if r < 0.22:
        scale = float(rng.uniform(0.0, 0.24))
        feats[:, 0:26] *= scale
    elif r < 0.42 and T >= 8:
        span = int(rng.integers(4, max(5, min(26, T // 2 + 2))))
        s0 = int(rng.integers(0, max(1, T - span)))
        feats[s0 : s0 + span, 0:26] *= float(rng.uniform(0.0, 0.12))
    return feats


def simulate_fluid_motor_stroke(
    word: str,
    kx: np.ndarray,
    ky: np.ndarray,
    rng: np.random.Generator,
    widescreen_sloppy: bool = False,
) -> np.ndarray:
    anchors_x, anchors_y, dwells = [], [], []
    prev_ch = ""
    jit_sd = float(rng.uniform(0.22, 0.36)) if widescreen_sloppy else 0.15
    for idx_ch, ch in enumerate(word):
        c = ord(ch) - 97
        edge_scale = 0.72 if (widescreen_sloppy and (idx_ch == 0 or idx_ch == len(word) - 1)) else 1.0
        tx = float(kx[c]) + float(rng.normal(0.0, jit_sd * edge_scale))
        ty = float(ky[c]) + float(rng.normal(0.0, jit_sd * 0.94 * edge_scale))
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
    round_alpha = float(rng.uniform(0.26, 0.50)) if widescreen_sloppy else float(rng.uniform(0.10, 0.26))
    if m >= 3:
        sx = ax.copy()
        sy = ay.copy()
        sx[1:-1] = (1.0 - round_alpha) * ax[1:-1] + 0.5 * round_alpha * (ax[:-2] + ax[2:])
        sy[1:-1] = (1.0 - round_alpha) * ay[1:-1] + 0.5 * round_alpha * (ay[:-2] + ay[2:])
        ax, ay = sx, sy

    if widescreen_sloppy:
        cx_m, cy_m = float(np.mean(ax)), float(np.mean(ay))
        ax = cx_m + float(rng.uniform(0.66, 0.89)) * (ax - cx_m) + float(rng.normal(0.0, 0.20))
        ay = cy_m + float(rng.uniform(0.70, 0.91)) * (ay - cy_m) + float(rng.normal(0.0, 0.18))

    base_spd = float(rng.uniform(0.009, 0.025))
    raw_pts = [(float(ax[0]), float(ay[0]), 0.0, 0.0)]
    cur_t = 0.0

    for i in range(m - 1):
        p0x, p0y = float(ax[i]), float(ay[i])
        p1x, p1y = float(ax[i + 1]), float(ay[i + 1])
        dx, dy = p1x - p0x, p1y - p0y
        dist = math.hypot(dx, dy)
        seg_dt = max(42.0, dist / base_spd + float(rng.uniform(22.0, 68.0)))
        n_steps = max(4, int(round(seg_dt / 14.0)))
        arc_sd = 0.13 if widescreen_sloppy else 0.08
        arc = float(rng.normal(0.0, arc_sd)) * min(2.0, dist * 0.22)
        nx = -dy / max(1e-4, dist)
        ny = dx / max(1e-4, dist)
        cruise_blend = float(rng.uniform(0.18, 0.48))
        for s in range(1, n_steps + 1):
            u = s / float(n_steps)
            mj = u * u * (3.0 - 2.0 * u)
            prog = (1.0 - cruise_blend) * mj + cruise_blend * u
            bell = 4.0 * u * (1.0 - u)
            raw_pts.append((p0x + prog * dx + arc * bell * nx, p0y + prog * dy + arc * bell * ny, cur_t + u * seg_dt, 0.0))
        cur_t += seg_dt
        if dwells[i + 1]:
            cur_t += float(rng.uniform(75.0, 140.0))
            raw_pts.append((p1x, p1y, cur_t, 0.0))

    res = resample_cell_points(np.array(raw_pts, dtype=np.float32))
    if len(res) < min_ctc_frames_for_word(word) and widescreen_sloppy:
        return simulate_fluid_motor_stroke(word, kx, ky, rng, widescreen_sloppy=False)
    return res


class SwipeCtcDataset(Dataset):
    def __init__(
        self,
        data_tuple,
        kx_table,
        ky_table,
        qwerty_id: int,
        training: bool = True,
        eval_widescreen_degraded: bool = False,
        human_pool: RealHumanCellSubstrokePool | None = None,
        rime_words: list[str] | None = None,
        rime_cdf: np.ndarray | None = None,
        banned_concat: set[str] | None = None,
    ):
        self.frames, self.offsets, self.lay_ids, self.words = data_tuple
        self.kx_table = kx_table
        self.ky_table = ky_table
        self.qwerty_id = qwerty_id
        self.training = training
        self.eval_widescreen_degraded = eval_widescreen_degraded
        self.qwerty_indices = np.where(self.lay_ids == qwerty_id)[0]
        self.human_pool = human_pool
        self.rime_words = rime_words or []
        self.rime_cdf = rime_cdf
        self.banned_concat = banned_concat or set()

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

    def _sample_mandarin_target(self, rng: np.random.Generator) -> str:
        for _ in range(8):
            if self.rime_words and self.rime_cdf is not None and rng.random() < 0.74:
                pos = int(np.searchsorted(self.rime_cdf, rng.random(), side="right"))
                pos = min(len(self.rime_words) - 1, max(0, pos))
                w = self.rime_words[pos]
            else:
                n_syl = int(rng.choice([2, 2, 3, 3, 4, 4, 4, 5]))
                chosen = [MANDARIN_SYLLABLE_LIST[int(rng.integers(0, len(MANDARIN_SYLLABLE_LIST)))] for _ in range(n_syl)]
                w = "".join(chosen)[:20]
            if w not in self.banned_concat and len(w) >= 3:
                return w
        return "rengongzhineng"

    def __getitem__(self, idx: int):
        if not self.training:
            fr, lid, word = self._get_single(idx)
            kx = self.kx_table[lid]
            ky = self.ky_table[lid]
            if self.eval_widescreen_degraded:
                det_rng = np.random.default_rng(100003 + idx * 7919)
                fr = apply_widescreen_handheld_degradation(fr, word, det_rng, force_severe=True)
            feats = extract_features_from_cell(fr, kx, ky)
            targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
            return feats, targets

        rng = np.random.default_rng()
        draw = rng.random()

        # Branch A (35%): Real-Human C1-Spliced Mandarin Pinyin Phrases on Steam Deck TPS + 3 Ergonomic Regimes
        if self.human_pool is not None and draw < 0.35:
            kx = self.kx_table[self.qwerty_id].copy()
            ky = self.ky_table[self.qwerty_id].copy()
            word = self._sample_mandarin_target(rng)
            fitts_a = float(rng.uniform(0.05, 0.22))
            raw_spliced = self.human_pool.splice_word(word, kx, ky, rng, fitts_alpha=fitts_a)
            fr = resample_cell_points(raw_spliced)
            if len(fr) >= max(4, min_ctc_frames_for_word(word)):
                sd_focus = (rng.random() < 0.68)
                fr, kx, ky = apply_row_stagger_shear(fr, kx, ky, rng, steam_deck_focus=sd_focus)
                reg_r = rng.random()
                is_degraded = False
                if reg_r < 0.28:
                    if rng.random() < 0.50:
                        fr[:, 0] += rng.normal(0.0, 0.025, size=len(fr)).astype(np.float32)
                        fr[:, 1] += rng.normal(0.0, 0.025, size=len(fr)).astype(np.float32)
                elif reg_r < 0.70:
                    fr = apply_deck_natural_ergonomics(fr, word, kx, ky, rng)
                    is_degraded = True
                else:
                    fr = apply_widescreen_handheld_degradation(fr, word, rng, force_severe=False)
                    is_degraded = True
                feats = extract_features_from_cell(fr, kx, ky)
                if is_degraded and rng.random() < 0.45:
                    feats = apply_sharp_proximity_dropout(feats, rng)
                targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
                return feats, targets

        # Branch B (8%): Synthetic Fluid Motor Mandarin / Random-Letter Phonotactic Regularization
        if draw < 0.43:
            kx = self.kx_table[self.qwerty_id].copy()
            ky = self.ky_table[self.qwerty_id].copy()
            if rng.random() < 0.82:
                word = self._sample_mandarin_target(rng)
            else:
                L = int(rng.integers(3, 15))
                word = "".join(chr(97 + int(rng.integers(0, 26))) for _ in range(L))
                if word in self.banned_concat:
                    word = "zyxwvut"
            _, kx, ky = apply_row_stagger_shear(np.zeros((1, 4), dtype=np.float32), kx, ky, rng, steam_deck_focus=(rng.random() < 0.65))
            is_sloppy = (rng.random() < 0.55)
            fr = simulate_fluid_motor_stroke(word, kx, ky, rng, widescreen_sloppy=is_sloppy)
            if is_sloppy and rng.random() < 0.48:
                fr = apply_widescreen_handheld_degradation(fr, word, rng, force_severe=False)
            feats = extract_features_from_cell(fr, kx, ky)
            if is_sloppy:
                feats = apply_sharp_proximity_dropout(feats, rng)
            targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
            return feats, targets

        # Branch C (57%): Real-Human FUTO English & Multi-Layout Swipes (+ Multi-Word Splicing + Wide-Screen Regimes)
        fr, lid, word = self._get_single(idx)
        kx = self.kx_table[lid].copy()
        ky = self.ky_table[lid].copy()

        if lid == self.qwerty_id and len(word) <= 8 and rng.random() < 0.24:
            n_parts = int(rng.choice([2, 2, 3]))
            continuous_bridge = (rng.random() < 0.78)
            fr_first = fr[:-1] if (continuous_bridge and len(fr) > 10) else fr
            parts_fr = [fr_first]
            parts_w = [word]
            tot_chars = len(word)
            cur_t = float(fr_first[-1, 2])
            cur_seg = int(fr_first[-1, 3])

            for p_i in range(n_parts - 1):
                j = int(self.qwerty_indices[int(rng.integers(0, len(self.qwerty_indices)))])
                fr2, _, w2 = self._get_single(j)
                if tot_chars + len(w2) > 21 or (int(fr2[-1, 3]) > 0 and continuous_bridge):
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
                    bridge_dt = max(28.0, dist / float(rng.uniform(0.011, 0.025)))
                    if n_bridge > 0 and dist > 0.36:
                        arc = float(rng.normal(0.0, 0.10)) * min(2.0, dist * 0.2)
                        nx = -dy / max(1e-4, dist)
                        ny = dx / max(1e-4, dist)
                        b_rows = []
                        for bi in range(1, n_bridge + 1):
                            u = bi / (n_bridge + 1.0)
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

            fr_cat = np.concatenate(parts_fr, axis=0)
            w_cat = "".join(parts_w)
            if len(fr_cat) > 216:
                idx_sub = np.linspace(0, len(fr_cat) - 1, 216).round().astype(np.int32)
                fr_cat = fr_cat[idx_sub]
            if len(fr_cat) >= min_ctc_frames_for_word(w_cat):
                fr = fr_cat
                word = w_cat

        if lid == self.qwerty_id and rng.random() < 0.74:
            fr, kx, ky = apply_row_stagger_shear(fr, kx, ky, rng, steam_deck_focus=(rng.random() < 0.55))
        if rng.random() < 0.65:
            t_scale = float(math.exp(rng.uniform(-0.70, 0.90)))
            fr[:, 2] = fr[0, 2] + (fr[:, 2] - fr[0, 2]) * t_scale

        wide_applied = False
        r_erg = rng.random()
        if r_erg < 0.24:
            fr = apply_deck_natural_ergonomics(fr, word, kx, ky, rng)
            wide_applied = True
        elif r_erg < 0.56:
            fr = apply_widescreen_handheld_degradation(fr, word, rng, force_severe=False)
            wide_applied = True
        elif rng.random() < 0.55:
            sx = float(rng.uniform(0.90, 1.07))
            sy = float(rng.uniform(0.88, 1.10))
            fr[:, 0] = fr[:, 0] * sx + float(rng.normal(0.0, 0.14))
            fr[:, 1] = fr[:, 1] * sy + float(rng.normal(0.0, 0.13))

        if rng.random() < 0.35:
            fr[:, 0] += rng.normal(0.0, 0.030, size=len(fr)).astype(np.float32)
            fr[:, 1] += rng.normal(0.0, 0.030, size=len(fr)).astype(np.float32)

        feats = extract_features_from_cell(fr, kx, ky)
        if wide_applied and rng.random() < 0.45:
            feats = apply_sharp_proximity_dropout(feats, rng)
        targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
        return feats, targets


class MandarinHumanSplicedWideEvalDataset(Dataset):
    """
    Deterministic 800-phrase 3..5-syllable Mandarin Pinyin validation benchmark spliced EXCLUSIVELY
    from `dev.jsonl` real-human substrokes across Steam Deck `clean_tps`, `deck_natural`, and `deck_extreme`.
    """

    def __init__(
        self,
        dev_pool: RealHumanCellSubstrokePool,
        kx_qwerty: np.ndarray,
        ky_qwerty: np.ndarray,
        rime_words: list[str],
        banned_concat: set[str],
        n_samples: int = 800,
    ):
        self.samples = []
        rng = np.random.default_rng(20261224)
        high_pool = sorted(_HIGH_FREQ_SYLLABLES)
        for i in range(n_samples):
            if rime_words and i % 4 != 3:
                word = rime_words[(i * 7919) % len(rime_words)]
            else:
                n_syl = 3 if (i % 3 == 0) else (4 if (i % 3 == 1) else 5)
                syls = []
                for _ in range(n_syl):
                    pool = high_pool if rng.random() < 0.70 else MANDARIN_SYLLABLE_LIST
                    syls.append(pool[int(rng.integers(0, len(pool)))])
                word = "".join(syls)[:20]
                if word in banned_concat:
                    word = "rengongzhineng"

            raw_sp = dev_pool.splice_word(word, kx_qwerty, ky_qwerty, rng, fitts_alpha=0.14)
            fr = resample_cell_points(raw_sp)
            if len(fr) < max(4, min_ctc_frames_for_word(word)):
                fr = simulate_fluid_motor_stroke(word, kx_qwerty, ky_qwerty, rng, widescreen_sloppy=False)

            fr, kx_sd, ky_sd = apply_row_stagger_shear(fr, kx_qwerty.copy(), ky_qwerty.copy(), rng, steam_deck_focus=True)
            tier = i % 3
            if tier == 1:
                fr = apply_deck_natural_ergonomics(fr, word, kx_sd, ky_sd, rng)
            elif tier == 2:
                fr = apply_widescreen_handheld_degradation(fr, word, rng, force_severe=True)

            feats = extract_features_from_cell(fr, kx_sd, ky_sd)
            targets = np.array([ord(c) - 97 for c in word], dtype=np.int32)
            self.samples.append((feats, targets))

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx: int):
        return self.samples[idx]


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


def _ordered_weight_keys() -> list[str]:
    keys = [
        "in_linear.weight", "in_linear.bias",
        "in_norm.weight", "in_norm.bias",
    ]
    for b in range(NUM_BLOCKS):
        keys.extend([
            f"blocks.{b}.norm.weight", f"blocks.{b}.norm.bias",
            f"blocks.{b}.conv.weight", f"blocks.{b}.conv.bias",
            f"blocks.{b}.pw.weight", f"blocks.{b}.pw.bias",
        ])
    keys.extend([
        "head_norm.weight", "head_norm.bias",
        "head.weight", "head.bias",
    ])
    return keys


def load_c_weights(model: SwipeCtcTcnNet, in_bin: Path):
    raw = in_bin.read_bytes()
    magic, ver, fd, cd, nb, nc, n_tensors = struct.unpack_from("<4sIIIIII", raw, 0)
    if magic != b"KBTN" or ver != 1 or fd != FEAT_DIM or cd != CONV_DIM or nb != NUM_BLOCKS or nc != NUM_CLASSES:
        raise ValueError(f"Incompatible KBTN header: {(magic, ver, fd, cd, nb, nc, n_tensors)}")
    ordered_keys = _ordered_weight_keys()
    if n_tensors != len(ordered_keys):
        raise ValueError(f"Tensor count mismatch: {n_tensors} != {len(ordered_keys)}")
    sd = model.state_dict()
    off = 28
    for k in ordered_keys:
        (cnt,) = struct.unpack_from("<I", raw, off)
        off += 4
        arr = np.frombuffer(raw, dtype=np.float16, count=cnt, offset=off).astype(np.float32)
        off += cnt * 2
        sd[k] = torch.from_numpy(arr.reshape(sd[k].shape))
    model.load_state_dict(sd)
    print(f"[WarmStart] Loaded KBTN weights from {in_bin}", flush=True)


def export_c_weights(model: SwipeCtcTcnNet, out_bin: Path):
    sd = model.state_dict()
    ordered_keys = _ordered_weight_keys()
    with out_bin.open("wb") as f:
        f.write(struct.pack("<4sIIIIII", b"KBTN", 1, FEAT_DIM, CONV_DIM, NUM_BLOCKS, NUM_CLASSES, len(ordered_keys)))
        tot_params = 0
        for k in ordered_keys:
            arr = sd[k].detach().cpu().numpy().astype(np.float16).ravel()
            tot_params += arr.size
            f.write(struct.pack("<I", arr.size))
            f.write(arr.tobytes())
    print(f"[Export] Wrote {tot_params} FP16 params ({out_bin.stat().st_size / 1024:.1f} KiB) -> {out_bin}", flush=True)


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


def _edit_distance(a: str, b: str) -> int:
    if a == b:
        return 0
    la, lb = len(a), len(b)
    dp = list(range(lb + 1))
    for i in range(1, la + 1):
        prev = dp[0]
        dp[0] = i
        ca = a[i - 1]
        for j in range(1, lb + 1):
            tmp = dp[j]
            dp[j] = prev if ca == b[j - 1] else 1 + min(prev, dp[j], dp[j - 1])
            prev = tmp
    return dp[lb]


def evaluate_loader(model: nn.Module, loader: DataLoader, ctc_loss: nn.CTCLoss, device: torch.device):
    model.eval()
    exact, tot, loss_acc, n_b = 0, 0, 0.0, 0
    ed_sum, ch_sum = 0, 0
    with torch.no_grad():
        for feats, tgts, in_lens, tgt_lens in loader:
            feats_d = feats.to(device, non_blocking=True)
            log_p = model(feats_d, in_lens.to(device, non_blocking=True))
            vl = ctc_loss(log_p.transpose(0, 1).float(), tgts.to(device), in_lens, tgt_lens)
            if math.isfinite(float(vl.item())):
                loss_acc += float(vl.item())
                n_b += 1
            preds = greedy_decode_batch(log_p.cpu().numpy(), in_lens.numpy())
            pos = 0
            t_np = tgts.numpy()
            for i, tl in enumerate(tgt_lens.numpy()):
                gt = "".join(chr(97 + int(c)) for c in t_np[pos : pos + tl])
                pos += tl
                if preds[i] == gt:
                    exact += 1
                ed_sum += _edit_distance(preds[i], gt)
                ch_sum += max(1, len(gt))
                tot += 1
    mean_loss = loss_acc / max(1, n_b)
    exact_pct = 100.0 * exact / max(1, tot)
    char_acc_pct = max(0.0, 100.0 * (1.0 - ed_sum / max(1, ch_sum)))
    return mean_loss, exact_pct, char_acc_pct


def main():
    torch.manual_seed(42)
    np.random.seed(42)
    random.seed(42)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[Init] Device: {device} ({torch.cuda.get_device_name(0) if device.type == 'cuda' else 'cpu'})", flush=True)

    layouts = ensure_layouts_and_caches()
    tr_data, dv_data, kx_table, ky_table, layout_names = load_cached_splits(layouts)
    qwerty_id = layout_names.index("qwerty")
    print(f"[Data] train_swipes={len(tr_data[3]):,} dev_swipes={len(dv_data[3]):,} layouts={layout_names}", flush=True)

    train_pool = RealHumanCellSubstrokePool.build_or_load(
        DATA_DIR / "substroke_pool_train_v2.npz",
        tr_data,
        qwerty_id=qwerty_id,
        kx_q=kx_table[qwerty_id],
        ky_q=ky_table[qwerty_id],
        max_strokes=85000,
        max_per_ngram=32,
    )
    dev_pool = RealHumanCellSubstrokePool.build_or_load(
        DATA_DIR / "substroke_pool_dev_v2.npz",
        dv_data,
        qwerty_id=qwerty_id,
        kx_q=kx_table[qwerty_id],
        ky_q=ky_table[qwerty_id],
        max_strokes=12000,
        max_per_ngram=16,
    )
    rime_words, rime_probs, banned_concat = load_rime_training_skeletons()
    rime_cdf = np.cumsum(rime_probs) if len(rime_probs) > 0 else None

    train_ds = SwipeCtcDataset(
        tr_data,
        kx_table,
        ky_table,
        qwerty_id=qwerty_id,
        training=True,
        human_pool=train_pool,
        rime_words=rime_words,
        rime_cdf=rime_cdf,
        banned_concat=banned_concat,
    )
    sample_weights = train_ds.build_char_balanced_weights()
    steps_samples = min(len(train_ds), int(os.environ.get("KB_SWIPE_EPOCH_SAMPLES", "240000")))
    sampler = WeightedRandomSampler(torch.from_numpy(sample_weights), num_samples=steps_samples, replacement=True)

    n_dev = min(8000, len(dv_data[3]))
    dv_sub = (dv_data[0], dv_data[1][: n_dev + 1], dv_data[2][:n_dev], dv_data[3][:n_dev])
    dev_clean_ds = SwipeCtcDataset(dv_sub, kx_table, ky_table, qwerty_id=qwerty_id, training=False, eval_widescreen_degraded=False)
    dev_wide_ds = SwipeCtcDataset(dv_sub, kx_table, ky_table, qwerty_id=qwerty_id, training=False, eval_widescreen_degraded=True)
    zh_wide_ds = MandarinHumanSplicedWideEvalDataset(
        dev_pool,
        kx_table[qwerty_id],
        ky_table[qwerty_id],
        rime_words=rime_words,
        banned_concat=banned_concat,
        n_samples=800,
    )

    n_workers = int(os.environ.get("KB_SWIPE_WORKERS", "4" if os.name == "nt" else "6"))
    train_loader = DataLoader(
        train_ds,
        batch_size=384,
        sampler=sampler,
        num_workers=n_workers,
        pin_memory=(device.type == "cuda"),
        collate_fn=collate_ctc,
        persistent_workers=(n_workers > 0),
    )
    dev_clean_loader = DataLoader(dev_clean_ds, batch_size=384, shuffle=False, num_workers=0, pin_memory=(device.type == "cuda"), collate_fn=collate_ctc)
    dev_wide_loader = DataLoader(dev_wide_ds, batch_size=384, shuffle=False, num_workers=0, pin_memory=(device.type == "cuda"), collate_fn=collate_ctc)
    zh_wide_loader = DataLoader(zh_wide_ds, batch_size=200, shuffle=False, num_workers=0, pin_memory=(device.type == "cuda"), collate_fn=collate_ctc)

    model = SwipeCtcTcnNet().to(device)
    print(f"[Model] SwipeCtcTcnNet parameters: {sum(p.numel() for p in model.parameters()):,}", flush=True)

    ctc_loss = nn.CTCLoss(blank=BLANK_IDX, zero_infinity=True)
    warm_bin = os.environ.get("KB_SWIPE_INIT_WEIGHTS", "").strip()
    if warm_bin and Path(warm_bin).is_file():
        load_c_weights(model, Path(warm_bin))
        c_loss0, c_ex0, c_ca0 = evaluate_loader(model, dev_clean_loader, ctc_loss, device)
        w_loss0, w_ex0, w_ca0 = evaluate_loader(model, dev_wide_loader, ctc_loss, device)
        z_loss0, z_ex0, z_ca0 = evaluate_loader(model, zh_wide_loader, ctc_loss, device)
        print(
            f"[Epoch 00 (Init Baseline)] "
            f"clean={c_loss0:.4f} (ex={c_ex0:.2f}%, ch={c_ca0:.2f}%) | "
            f"wide={w_loss0:.4f} (ex={w_ex0:.2f}%, ch={w_ca0:.2f}%) | "
            f"zh_human_spliced={z_loss0:.4f} (ex={z_ex0:.2f}%, ch={z_ca0:.2f}%)",
            flush=True,
        )

    epochs = int(os.environ.get("KB_SWIPE_EPOCHS", "10"))
    max_lr = float(os.environ.get("KB_SWIPE_MAX_LR", "1.15e-3" if (warm_bin and Path(warm_bin).is_file()) else "2.8e-3"))
    optimizer = torch.optim.AdamW(model.parameters(), lr=max_lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.OneCycleLR(
        optimizer, max_lr=max_lr, epochs=epochs, steps_per_epoch=len(train_loader), pct_start=0.15
    )
    scaler = torch.amp.GradScaler("cuda", enabled=(device.type == "cuda"))

    best_composite = 1e9
    for ep in range(1, epochs + 1):
        t0 = time.time()
        model.train()
        loss_sum, n_batches = 0.0, 0
        for feats, tgts, in_lens, tgt_lens in train_loader:
            feats = feats.to(device, non_blocking=True)
            tgts = tgts.to(device, non_blocking=True)
            in_lens_d = in_lens.to(device, non_blocking=True)
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=(device.type == "cuda")):
                log_p = model(feats, in_lens_d)
                raw_ctc = ctc_loss(log_p.transpose(0, 1).float(), tgts, in_lens, tgt_lens)
                ar = torch.arange(log_p.shape[1], device=device)[None, :]
                fmask = (ar < in_lens_d[:, None]).unsqueeze(-1).float()
                smooth_reg = -(log_p.float() * fmask).sum() / torch.clamp(fmask.sum() * NUM_CLASSES, min=1.0)
                loss = raw_ctc + 0.012 * smooth_reg
            if not math.isfinite(float(loss.item())):
                continue
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            old_sc = scaler.get_scale()
            scaler.step(optimizer)
            scaler.update()
            if scaler.get_scale() >= old_sc:
                scheduler.step()
            loss_sum += float(raw_ctc.item())
            n_batches += 1

        c_loss, c_ex, c_ca = evaluate_loader(model, dev_clean_loader, ctc_loss, device)
        w_loss, w_ex, w_ca = evaluate_loader(model, dev_wide_loader, ctc_loss, device)
        z_loss, z_ex, z_ca = evaluate_loader(model, zh_wide_loader, ctc_loss, device)
        composite = 0.34 * c_loss + 0.28 * w_loss + 0.38 * z_loss
        dt = time.time() - t0
        print(
            f"[Epoch {ep:02d}/{epochs}] train_ctc={loss_sum/max(1,n_batches):.4f} | "
            f"clean={c_loss:.4f} (ex={c_ex:.2f}%, ch={c_ca:.2f}%) | "
            f"wide={w_loss:.4f} (ex={w_ex:.2f}%, ch={w_ca:.2f}%) | "
            f"zh_spliced={z_loss:.4f} (ex={z_ex:.2f}%, ch={z_ca:.2f}%) | comp={composite:.4f} ({dt:.1f}s)",
            flush=True,
        )
        if composite < best_composite:
            best_composite = composite
            torch.save(model.state_dict(), OUT_DIR / "best_swipe_tcn.pt")
            export_c_weights(model, OUT_DIR / "kb_swipe_ctc_weights_fp16.bin")

    wise_alpha_s = os.environ.get("KB_SWIPE_WISE_ALPHA", "0.38").strip()
    if warm_bin and Path(warm_bin).is_file() and (OUT_DIR / "best_swipe_tcn.pt").is_file() and wise_alpha_s:
        alpha = float(wise_alpha_s)
        if 0.0 < alpha < 1.0:
            init_m = SwipeCtcTcnNet().to("cpu")
            load_c_weights(init_m, Path(warm_bin))
            best_sd = torch.load(OUT_DIR / "best_swipe_tcn.pt", map_location="cpu", weights_only=True)
            init_sd = init_m.state_dict()
            wise_sd = {k: (1.0 - alpha) * init_sd[k].float() + alpha * best_sd[k].float() for k in init_sd}
            init_m.load_state_dict(wise_sd)
            export_c_weights(init_m, OUT_DIR / "kb_swipe_ctc_weights_fp16.bin")
            print(f"[WiSE-FT] Exported weight-space interpolation (alpha={alpha:.2f}) -> kb_swipe_ctc_weights_fp16.bin", flush=True)


if __name__ == "__main__":
    main()
