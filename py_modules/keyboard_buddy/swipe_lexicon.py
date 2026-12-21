"""Build and cache compact Pinyin swipe phrase skeletons, syllable bigrams, and fallback English words."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
from typing import Any

from .paths import KBPaths, atomic_write_json, load_state


_CODE_RE = re.compile(r"^[a-z]{2,24}$")
_SYL_TOKEN_RE = re.compile(r"^[a-z]{1,6}$")
_EN_WORD_RE = re.compile(r"^[a-z]{3,20}$")
_NON_PINYIN_DICT_SUBSTRINGS = (
    "radical",
    "stroke",
    "melt_eng",
    "liangfen",
    "cangjie",
    "wubi",
    "zhengma",
    "double_pinyin",
)
_SKIP_CN_DICT_PREFIXES = (*_NON_PINYIN_DICT_SUBSTRINGS, "tencent", "ext")

# Offline fallback keeps swipe input accurate even before a full Rime dictionary is installed.
_BASELINE_WORDS = (
    "a ai an ang ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu ca cai can cang cao ce cen ceng cha chai chan chang chao che chen cheng chi chong chou chu chua chuai chuan chuang chui chun chuo ci cong cou cu cuan cui cun cuo da dai dan dang dao de dei deng di dia dian diao die ding diu dong dou du duan dui dun duo e en er fa fan fang fei fen feng fo fou fu ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan guang gui gun guo ha hai han hang hao he hei hen heng hong hou hu hua huai huan huang hui hun huo ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue jun ka kai kan kang kao ke ken keng kong kou ku kua kuai kuan kuang kui kun kuo la lai lan lang lao le lei leng li lia lian liang liao lie lin ling liu long lou lu lv lue ma mai man mang mao me mei men meng mi mian miao mie min ming mo mou mu na nai nan nang nao ne nei nen neng ni nian niang niao nie nin ning niu nong nou nu nv nuo o ou pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pou pu qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun ran rang rao re ren reng ri rong rou ru rua ruan rui run ruo sa sai san sang sao se sen seng sha shai shan shang shao she shei shen sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo ta tai tan tang tao te teng ti tian tiao tie ting tong tou tu tuan tui tun tuo wa wai wan wang wei wen weng wo wu xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun za zai zan zang zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun zhuo zi zong zou zu zuan zui zun zuo"
    .split()
)

_BASELINE_PHRASE_SKELETONS: tuple[tuple[str, int], ...] = (
    ("ni'hao", 28000), ("xie'xie", 26000), ("zai'jian", 24000), ("zhong'guo", 36000),
    ("zhong'wen", 25000), ("shu'ru'fa", 22000), ("jian'pan", 22000), ("dian'nao", 23000),
    ("you'xi", 30000), ("yong'hu", 20000), ("she'zhi", 24000), ("kai'shi", 28000),
    ("qu'xiao", 19000), ("que'ding", 21000), ("sou'suo", 18000), ("jin'tian", 28000),
    ("ming'tian", 24000), ("zuo'tian", 21000), ("peng'you", 24000), ("gong'zuo", 27000),
    ("xue'xi", 23000), ("sheng'huo", 24000), ("ren'gong'zhi'neng", 31450),
    ("ji'qi'xue'xi", 18500), ("wo'men", 65000), ("ni'men", 32000), ("ta'men", 48000),
    ("shen'me", 58000), ("wei'shen'me", 34000), ("zen'me", 42000), ("zen'me'yang", 24000),
    ("zhe'ge", 52000), ("na'ge", 44000), ("ke'yi", 54000), ("bu'neng", 31000),
    ("yi'jing", 41000), ("xian'zai", 45000), ("shi'jian", 35000), ("wen'ti", 39000),
    ("fang'fa", 26000), ("jie'guo", 27000), ("yuan'yin", 22000), ("xu'yao", 36000),
    ("zhi'dao", 43000), ("ming'bai", 22000), ("xi'huan", 33000), ("yi'qi", 29000),
    ("ji'xu", 23000), ("da'kai", 25000), ("guan'bi", 21000), ("xuan'ze", 26000),
    ("shan'chu", 19000), ("bao'cun", 21000), ("wan'cheng", 25000), ("fan'hui", 22000),
    ("shu'ru", 24000), ("shu'chu", 16000), ("shi'jie", 31000), ("bei'jing", 32000),
    ("shang'hai", 30000), ("shen'zhen", 25000), ("guang'zhou", 22000), ("cheng'du", 21000),
    ("hang'zhou", 21000), ("xi'an", 20000), ("chu'kong'ban", 15000), ("shou'bing", 18000),
    ("hou'xuan", 15000), ("ying'wen", 20000), ("han'zi", 17000), ("pin'yin", 18000),
    ("wang'luo", 24000), ("xia'zai", 23000), ("geng'xin", 22000), ("an'zhuang", 22000),
    ("cheng'gong", 26000), ("shi'bai", 19000), ("zhen'de", 34000), ("bu'shi", 46000),
    ("mei'you", 55000), ("hai'you", 32000), ("suo'yi", 38000), ("yin'wei", 36000),
    ("dan'shi", 41000), ("ru'guo", 37000), ("huo'zhe", 23000), ("er'qie", 25000),
)

_BASELINE_EMBEDDED_ENGLISH: tuple[tuple[str, int], ...] = (
    ("the", 900000), ("and", 820000), ("you", 780000), ("for", 700000), ("are", 620000),
    ("with", 590000), ("this", 560000), ("that", 550000), ("have", 520000), ("from", 500000),
    ("not", 490000), ("but", 450000), ("what", 430000), ("all", 420000), ("can", 410000),
    ("hello", 360000), ("world", 340000), ("steam", 330000), ("deck", 310000), ("game", 350000),
    ("games", 300000), ("linux", 290000), ("keyboard", 280000), ("input", 250000), ("valve", 245000),
    ("video", 260000), ("audio", 220000), ("voice", 215000), ("music", 240000), ("player", 250000),
    ("online", 245000), ("server", 235000), ("system", 270000), ("update", 255000), ("install", 230000),
    ("config", 190000), ("screen", 225000), ("touch", 210000), ("button", 205000), ("switch", 215000),
    ("women", 230000), ("time", 390000), ("good", 340000), ("nice", 240000), ("thanks", 265000),
    ("please", 275000), ("sorry", 245000), ("help", 285000), ("start", 270000), ("stop", 220000),
    ("open", 245000), ("close", 225000), ("test", 235000), ("work", 310000), ("play", 305000),
    ("discord", 210000), ("github", 205000), ("google", 240000), ("python", 215000), ("power", 260000),
    ("form", 210000), ("user", 235000), ("mode", 210000), ("menu", 195000), ("save", 215000),
)


def _baseline() -> dict[str, int]:
    entries: dict[str, int] = {}
    for index, spelling in enumerate(_BASELINE_WORDS):
        norm = spelling.replace("ü", "v")
        if _CODE_RE.fullmatch(norm):
            entries[norm] = max(entries.get(norm, 0), 1000 - min(index, 900))
    for skeleton, weight in _BASELINE_PHRASE_SKELETONS:
        flat = skeleton.replace("'", "")
        if _CODE_RE.fullmatch(flat):
            entries[flat] = max(entries.get(flat, 0), min(weight, 3500))
    return entries


def _safe_files(paths: KBPaths, prefer_active_workspace: bool = False) -> list[Path]:
    roots = [paths.rime_user_dir, paths.repos_dir]
    result: list[Path] = []
    seen: set[Path] = set()
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        base = root.resolve()
        root_files: list[Path] = []
        for dirpath, dirnames, filenames in os.walk(root, topdown=True, followlinks=False):
            current = Path(dirpath)
            kept: list[str] = []
            for dirname in dirnames:
                candidate = current / dirname
                try:
                    resolved = candidate.resolve()
                except OSError:
                    continue
                if candidate.is_symlink() or (resolved != base and base not in resolved.parents):
                    continue
                kept.append(dirname)
            dirnames[:] = kept
            for filename in filenames:
                if not (filename.endswith(".dict.yaml") or filename == "custom_phrase.txt"):
                    continue
                candidate = current / filename
                try:
                    resolved = candidate.resolve()
                except OSError:
                    continue
                if resolved != base and base not in resolved.parents:
                    continue
                if resolved not in seen and resolved.is_file():
                    seen.add(resolved)
                    root_files.append(resolved)
        result.extend(root_files)
        if prefer_active_workspace and any(p.name.endswith(".dict.yaml") for p in root_files):
            break
    return sorted(result, key=lambda path: path.as_posix())


def _is_cn_pinyin_dict(path: Path) -> bool:
    if path.name == "custom_phrase.txt":
        return True
    if "en_dicts" in path.parts:
        return False
    lower = path.name.lower()
    if any(sub in lower for sub in _SKIP_CN_DICT_PREFIXES):
        return False
    return lower.endswith(".dict.yaml")


def _is_cn_phrase_dict(path: Path) -> bool:
    if path.name == "custom_phrase.txt":
        return True
    if "en_dicts" in path.parts:
        return False
    lower = path.name.lower()
    if any(sub in lower for sub in _NON_PINYIN_DICT_SUBSTRINGS):
        return False
    return lower.endswith(".dict.yaml")


def list_mandarin_dict_files_and_sig(paths: KBPaths) -> tuple[list[str], str]:
    """Return active Mandarin dictionary file paths and a deterministic cache signature."""
    key = _cache_state_key(paths)
    files = [p for p in _safe_files(paths, prefer_active_workspace=True) if _is_cn_phrase_dict(p)]
    h = hashlib.sha256()
    h.update(json.dumps(key, sort_keys=True).encode("utf-8"))
    out_paths: list[str] = []
    for p in files:
        try:
            st = p.stat()
        except OSError:
            continue
        p_str = p.as_posix()
        out_paths.append(p_str)
        h.update(f"{p_str}:{st.st_size}:{st.st_mtime_ns}\n".encode("utf-8"))
    return out_paths, f"ptrie-v4:{h.hexdigest()[:24]}"


def _parse_file(path: Path, entries: dict[str, int]) -> None:
    if not _is_cn_pinyin_dict(path):
        return
    is_custom = path.name == "custom_phrase.txt"
    is_huge_supplement = path.name.lower() in ("tencent.dict.yaml", "ext.dict.yaml")
    yaml_body = is_custom
    try:
        fh = path.open("r", encoding="utf-8", errors="replace")
    except OSError:
        return
    with fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if not is_custom and line == "...":
                yaml_body = True
                continue
            if not yaml_body or line.startswith("---"):
                continue
            parts = line.split("\t")
            if len(parts) < 2:
                continue
            word_surface = parts[0].strip()
            if not is_custom and word_surface.isascii():
                continue
            code = parts[1].strip().lower().replace("ü", "v").replace(" ", "").replace("'", "")
            if not _CODE_RE.fullmatch(code):
                continue
            try:
                weight = int(parts[2].strip()) if len(parts) >= 3 else 100
            except ValueError:
                weight = 100
            if is_huge_supplement and weight < 150:
                continue
            if is_custom:
                weight = max(weight, 500000)
            if weight > entries.get(code, 0):
                entries[code] = weight


def _parse_annotated_phrases_and_chars(
    path: Path,
    tier_phrases: dict[int, dict[str, int]],
    bigrams: dict[str, dict[str, int]],
    char_readings: dict[str, tuple[str, int]],
    surface_weights: dict[str, int],
    unannotated_files: list[Path],
) -> None:
    if not _is_cn_phrase_dict(path):
        return
    lower_name = path.name.lower()
    is_custom = path.name == "custom_phrase.txt"
    is_char_dict = lower_name in ("8105.dict.yaml", "41448.dict.yaml")
    is_supplement = lower_name in ("ext.dict.yaml", "others.dict.yaml")
    tier = 1 if is_supplement else 0
    dest_phrases = tier_phrases[tier]

    yaml_body = is_custom
    saw_unannotated = False
    in_columns = False
    header_cols: list[str] = []
    try:
        fh = path.open("r", encoding="utf-8", errors="replace")
    except OSError:
        return
    with fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if not yaml_body and not is_custom:
                if line == "...":
                    yaml_body = True
                    if header_cols and "code" not in header_cols:
                        unannotated_files.append(path)
                        return
                    continue
                if line.startswith("columns:"):
                    in_columns = True
                elif in_columns:
                    if line.startswith("-"):
                        header_cols.append(line.lstrip("-").strip().lower())
                    else:
                        in_columns = False
                continue
            if line.startswith("---"):
                continue
            parts = line.split("\t")
            if len(parts) < 2:
                continue
            word_surface = parts[0].strip()
            if not word_surface or (not is_custom and word_surface.isascii()):
                continue

            col1 = parts[1].strip()
            if not is_custom and len(parts) == 2 and col1.isdigit():
                if 2 <= len(word_surface) <= 6:
                    saw_unannotated = True
                continue

            if is_custom:
                weight = 500000
                if len(parts) >= 3:
                    try:
                        weight = max(500000, int(parts[2]))
                    except ValueError:
                        pass
            else:
                if len(parts) >= 3:
                    try:
                        weight = int(parts[2])
                    except ValueError:
                        continue
                else:
                    weight = 100

            raw_code = col1.lower()
            if "ü" in raw_code:
                raw_code = raw_code.replace("ü", "v")
            if "'" in raw_code:
                raw_code = raw_code.replace("'", " ")
            syls = raw_code.split()
            n_syl = len(syls)
            if n_syl == 1 and len(word_surface) == 1:
                s0 = syls[0]
                if s0.isascii() and s0.isalpha() and len(s0) <= 6:
                    eff_cw = (weight + 50) if is_char_dict else weight
                    prev = char_readings.get(word_surface)
                    if prev is None or eff_cw >= prev[1]:
                        char_readings[word_surface] = (s0, eff_cw)
                continue

            if is_char_dict or weight < 80 or not (2 <= n_syl <= 8):
                continue
            if not is_custom and not (n_syl <= len(word_surface) <= n_syl + 1):
                continue
            if not all(tok.isascii() and tok.isalpha() and len(tok) <= 6 for tok in syls):
                continue
            total_chars = sum(len(tok) for tok in syls)
            if not (2 <= total_chars <= 36):
                continue

            if tier == 0 and 2 <= len(word_surface) <= 3 and weight > surface_weights.get(word_surface, 0):
                surface_weights[word_surface] = weight

            skeleton = "'".join(syls)
            if weight > dest_phrases.get(skeleton, 0):
                dest_phrases[skeleton] = weight

            if n_syl >= 2 and weight >= 60:
                bg_add = 120 if is_supplement else min(weight, 50000)
                for idx in range(n_syl - 1):
                    a, b = syls[idx], syls[idx + 1]
                    row = bigrams.get(a)
                    if row is None:
                        bigrams[a] = {b: bg_add}
                    else:
                        row[b] = row.get(b, 0) + bg_add

    if saw_unannotated:
        unannotated_files.append(path)


def _infer_unannotated_phrases(
    path: Path,
    unannotated_phrases: dict[str, int],
    bigrams: dict[str, dict[str, int]],
    char_readings: dict[str, tuple[str, int]],
    surface_weights: dict[str, int],
) -> None:
    if not char_readings:
        return
    yaml_body = False
    try:
        fh = path.open("r", encoding="utf-8", errors="replace")
    except OSError:
        return
    with fh:
        for raw in fh:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line == "...":
                yaml_body = True
                continue
            if not yaml_body or line.startswith("---"):
                continue
            parts = line.split("\t")
            if len(parts) != 2:
                continue
            word = parts[0].strip()
            wlen = len(word)
            if not (2 <= wlen <= 6) or word.isascii() or word[0] == "〇":
                continue
            col1 = parts[1].strip()
            if not col1.isdigit():
                continue
            raw_wt = int(col1)
            if raw_wt < 80:
                continue

            syls: list[str] = []
            char_wts: list[int] = []
            ok = True
            for ch in word:
                cr = char_readings.get(ch)
                if cr is None or cr[1] < 5:
                    ok = False
                    break
                syls.append(cr[0])
                char_wts.append(cr[1])
            if not ok:
                continue

            sub2_hits = 0
            best_sub = 0
            for idx in range(wlen - 1):
                sw2 = surface_weights.get(word[idx : idx + 2], 0)
                if sw2 > 0:
                    sub2_hits += 1
                    if sw2 > best_sub:
                        best_sub = sw2
            for idx in range(wlen - 2):
                sw3 = surface_weights.get(word[idx : idx + 3], 0)
                if sw3 > best_sub:
                    best_sub = sw3

            min_cw = min(char_wts)
            mean_log = sum(math.log1p(cw) for cw in char_wts) / float(wlen)
            if wlen == 2:
                if min_cw < 500:
                    continue
                eff_wt = max(raw_wt, 120 + int(0.015 * math.sqrt(float(char_wts[0]) * float(char_wts[1]))))
            else:
                if sub2_hits == 0 and min_cw < 180:
                    continue
                eff_wt = int(raw_wt + 60.0 * mean_log + 220.0 * sub2_hits + 0.06 * min(best_sub, 12000))

            if eff_wt < 140:
                continue

            skeleton = "'".join(syls)
            if eff_wt > unannotated_phrases.get(skeleton, 0):
                unannotated_phrases[skeleton] = eff_wt

            if eff_wt >= 320 and wlen <= 4:
                bg_add = min(eff_wt // 4, 400)
                for idx in range(wlen - 1):
                    a, b = syls[idx], syls[idx + 1]
                    row = bigrams.get(a)
                    if row is None:
                        bigrams[a] = {b: bg_add}
                    else:
                        row[b] = row.get(b, 0) + bg_add


def _custom_phrase_mtime(paths: KBPaths) -> int:
    try:
        return paths.custom_phrase_file.stat().st_mtime_ns
    except OSError:
        return 0


def _cache_state_key(paths: KBPaths) -> dict[str, Any]:
    state = load_state(paths)
    return {
        "activeRepoId": state.get("activeRepoId"),
        "enabledAddons": sorted(str(item) for item in (state.get("enabledAddons") or [])),
        "reloadEpoch": int(state.get("reloadEpoch") or 0),
        "customPhraseMtimeNs": _custom_phrase_mtime(paths),
    }


def get_pinyin_swipe_entries(paths: KBPaths, max_entries: int = 12000) -> tuple[str, list[list[Any]]]:
    """Return (version, entries) and use a state-aware on-disk cache."""
    key = _cache_state_key(paths)
    limit = max(1, int(max_entries))
    cache = paths.pinyin_swipe_cache_file
    if cache.is_file():
        try:
            payload = json.loads(cache.read_text(encoding="utf-8"))
            if payload.get("key") == key and isinstance(payload.get("entries"), list):
                clean = [row for row in payload["entries"] if isinstance(row, list) and len(row) >= 2]
                return str(payload.get("version") or "pinyin-swipe-r1"), clean[:limit]
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    merged = _baseline()
    for path in _safe_files(paths, prefer_active_workspace=True):
        _parse_file(path, merged)
    ordered = sorted(merged.items(), key=lambda item: (-item[1], item[0]))[:limit]
    entries: list[list[Any]] = [[spelling, int(weight)] for spelling, weight in ordered]
    version = "pinyin-swipe-r1"
    try:
        atomic_write_json(cache, {"key": key, "version": version, "entries": entries}, paths.user)
    except OSError:
        pass
    return version, entries


def get_pinyin_phrase_skeletons(
    paths: KBPaths,
    max_phrases: int = 64000,
    max_bigrams_per_syl: int = 420,
) -> tuple[str, list[list[Any]], dict[str, list[list[Any]]]]:
    """Return (version, phrase_skeleton_entries, syllable_bigram_table) with stratified multi-tier quotas."""
    key = _cache_state_key(paths)
    limit = max(256, int(max_phrases))
    cache = paths.cache_dir / "pinyin-swipe-skeletons-v7.json"
    if cache.is_file():
        try:
            payload = json.loads(cache.read_text(encoding="utf-8"))
            if (
                payload.get("key") == key
                and isinstance(payload.get("phrases"), list)
                and isinstance(payload.get("bigrams"), dict)
            ):
                phrases_clean = [row for row in payload["phrases"] if isinstance(row, list) and len(row) >= 2]
                bigrams_clean: dict[str, list[list[Any]]] = {}
                for k, v in payload["bigrams"].items():
                    if isinstance(k, str) and isinstance(v, list):
                        bigrams_clean[k] = [item for item in v if isinstance(item, list) and len(item) >= 2]
                return str(payload.get("version") or "pinyin-skeletons-v7"), phrases_clean[:limit], bigrams_clean
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    tier_phrases: dict[int, dict[str, int]] = {
        0: {sk: wt for sk, wt in _BASELINE_PHRASE_SKELETONS},
        1: {},
        2: {},
    }
    bigrams: dict[str, dict[str, int]] = {}
    for sk, wt in _BASELINE_PHRASE_SKELETONS:
        syls = sk.split("'")
        for idx in range(len(syls) - 1):
            row = bigrams.setdefault(syls[idx], {})
            row[syls[idx + 1]] = row.get(syls[idx + 1], 0) + wt

    char_readings: dict[str, tuple[str, int]] = {}
    surface_weights: dict[str, int] = {}
    unannotated_files: list[Path] = []
    for path in _safe_files(paths, prefer_active_workspace=True):
        _parse_annotated_phrases_and_chars(
            path,
            tier_phrases,
            bigrams,
            char_readings,
            surface_weights,
            unannotated_files,
        )
    for path in unannotated_files:
        _infer_unannotated_phrases(path, tier_phrases[2], bigrams, char_readings, surface_weights)

    pinned_keys = {sk for sk, _wt in _BASELINE_PHRASE_SKELETONS}
    bucket_quotas = {
        2: max(128, int(limit * 0.42)),
        3: max(64, int(limit * 0.22)),
        4: max(64, int(limit * 0.26)),
    }
    bucket_quotas[5] = max(32, limit - bucket_quotas[2] - bucket_quotas[3] - bucket_quotas[4])

    # Normalize weights within each tier so supplement/unannotated synthetic scores never outrank core base phrases
    chosen_map: dict[str, int] = {}
    for b in (2, 3, 4, 5):
        bq = bucket_quotas[b]
        t0_rows: list[tuple[str, int]] = []
        t1_rows: list[tuple[str, int]] = []
        t2_rows: list[tuple[str, int]] = []
        for sk, wt in tier_phrases[0].items():
            ns = sk.count("'") + 1
            if (ns == b) or (b == 5 and ns >= 5):
                eff = max(int(wt), 250000) if sk in pinned_keys else int(wt)
                t0_rows.append((sk, eff))
        for sk, wt in tier_phrases[1].items():
            if sk in tier_phrases[0]:
                continue
            ns = sk.count("'") + 1
            if (ns == b) or (b == 5 and ns >= 5):
                t1_rows.append((sk, min(1800, max(120, int(wt)))))
        for sk, wt in tier_phrases[2].items():
            if sk in tier_phrases[0] or sk in tier_phrases[1]:
                continue
            ns = sk.count("'") + 1
            if (ns == b) or (b == 5 and ns >= 5):
                # Rescale synthetic unannotated score into gentle supplement band [110..1400]
                scaled = min(2800, max(200, 350 + int(240.0 * math.log1p(max(1, wt)))))
                t2_rows.append((sk, scaled))

        t0_rows.sort(key=lambda item: (-item[1], item[0]))
        t1_rows.sort(key=lambda item: (-item[1], item[0]))
        t2_rows.sort(key=lambda item: (-item[1], item[0]))

        q_t0 = int(bq * 0.62)
        q_t1 = int(bq * 0.18)
        picked_0 = t0_rows[:q_t0]
        rem_after_0 = bq - len(picked_0)
        picked_1 = t1_rows[: max(q_t1, rem_after_0 // 2)]
        rem_after_1 = bq - len(picked_0) - len(picked_1)
        picked_2 = t2_rows[: max(0, rem_after_1)]
        still_rem = bq - len(picked_0) - len(picked_1) - len(picked_2)
        if still_rem > 0 and len(t0_rows) > len(picked_0):
            picked_0.extend(t0_rows[len(picked_0) : len(picked_0) + still_rem])

        for sk, wt in (*picked_0, *picked_1, *picked_2):
            if wt > chosen_map.get(sk, 0):
                chosen_map[sk] = wt

    selected_phrases = sorted(chosen_map.items(), key=lambda item: (-item[1], item[0]))
    phrase_entries: list[list[Any]] = [[sk, wt] for sk, wt in selected_phrases[:limit]]

    compact_bigrams: dict[str, list[list[Any]]] = {}
    cap_bg = max(4, int(max_bigrams_per_syl))
    for prev_syl, next_map in sorted(bigrams.items()):
        top_next = sorted(next_map.items(), key=lambda item: (-item[1], item[0]))[:cap_bg]
        if top_next:
            compact_bigrams[prev_syl] = [[nxt, int(cnt)] for nxt, cnt in top_next]

    version = f"pinyin-skeletons-v7:{key.get('reloadEpoch', 0)}:{len(phrase_entries)}"
    try:
        atomic_write_json(
            cache,
            {"key": key, "version": version, "phrases": phrase_entries, "bigrams": compact_bigrams},
            paths.user,
        )
    except OSError:
        pass
    return version, phrase_entries, compact_bigrams


def get_rime_embedded_english_entries(paths: KBPaths, max_entries: int = 8000) -> tuple[str, list[list[Any]]]:
    """Extract fallback English swipe vocabulary from active Rime en_dicts/*.dict.yaml + core baseline."""
    key = _cache_state_key(paths)
    limit = max(64, int(max_entries))
    cache = paths.cache_dir / "rime-embedded-en-v1.json"
    if cache.is_file():
        try:
            payload = json.loads(cache.read_text(encoding="utf-8"))
            if payload.get("key") == key and isinstance(payload.get("entries"), list):
                clean = [row for row in payload["entries"] if isinstance(row, list) and len(row) >= 2]
                return str(payload.get("version") or "rime-en-v1"), clean[:limit]
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    merged: dict[str, int] = {w: wt for w, wt in _BASELINE_EMBEDDED_ENGLISH}
    for path in _safe_files(paths, prefer_active_workspace=True):
        if "en_dicts" not in path.parts and not path.name.lower().startswith("melt_eng"):
            continue
        yaml_body = False
        try:
            fh = path.open("r", encoding="utf-8", errors="replace")
        except OSError:
            continue
        with fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line == "...":
                    yaml_body = True
                    continue
                if not yaml_body or line.startswith("---"):
                    continue
                parts = line.split("\t")
                surface = parts[0].strip()
                word = surface.lower()
                if not _EN_WORD_RE.fullmatch(word):
                    continue
                try:
                    wt = int(parts[2].strip()) if len(parts) >= 3 else 1200
                except ValueError:
                    wt = 1200
                if surface.isupper():
                    continue
                if surface[0].isupper() and wt <= 1200:
                    wt = 700
                if wt > merged.get(word, 0):
                    merged[word] = wt

    ordered = sorted(merged.items(), key=lambda item: (-item[1], item[0]))[:limit]
    entries: list[list[Any]] = [[w, int(wt)] for w, wt in ordered]
    version = f"rime-en-v1:{key.get('reloadEpoch', 0)}:{len(entries)}"
    try:
        atomic_write_json(cache, {"key": key, "version": version, "entries": entries}, paths.user)
    except OSError:
        pass
    return version, entries


__all__ = [
    "get_pinyin_phrase_skeletons",
    "get_pinyin_swipe_entries",
    "get_rime_embedded_english_entries",
    "list_mandarin_dict_files_and_sig",
]
