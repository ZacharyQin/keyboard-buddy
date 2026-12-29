"""Enhancement dictionary normalization, built-in tech/gaming pack staging,
and zero-network local Steam game library lexicon extraction.

NOTE: Keep heavy stdlib imports (shutil, struct) lazy inside worker functions
so Decky forkserver hot-path RPCs remain single-threaded and zero-overhead.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any, Callable
    from .paths import KBPaths

_VALID_CODE_RE = re.compile(r"^[a-z]+(?: [a-z]+)*$")
_HAN_RUN_RE = re.compile(r"[\u4e00-\u9fff]{2,10}")
_EN_TOKEN_RE = re.compile(r"\b[A-Za-z]{4,16}\b")
_COLLOQUIAL_SYLS = frozenset({"zhei", "nei", "shei", "kei", "nou"})

_CHAR_TIE_PREF: dict[str, str] = {
    "这": "zhe",
    "那": "na",
    "谁": "shui",
    "行": "xing",
    "长": "chang",
    "着": "zhe",
    "得": "de",
    "地": "di",
    "了": "le",
    "还": "hai",
    "都": "dou",
    "只": "zhi",
    "重": "zhong",
    "传": "chuan",
    "乐": "le",
    "奇": "qi",
    "恶": "e",
    "调": "tiao",
    "弹": "dan",
    "藏": "cang",
    "血": "xue",
}

_GAMING_POLYPHONE_WORDS: dict[str, str] = {
    "双人成行": "shuang ren cheng xing",
    "吸血鬼": "xi xue gui",
    "吸血": "xi xue",
    "血源": "xue yuan",
    "热血": "re xue",
    "重制版": "chong zhi ban",
    "重生": "chong sheng",
    "重启": "chong qi",
    "重装": "chong zhuang",
    "外传": "wai zhuan",
    "前传": "qian zhuan",
    "正传": "zheng zhuan",
    "后传": "hou zhuan",
    "列传": "lie zhuan",
    "群侠传": "qun xia zhuan",
    "侠客行": "xia ke xing",
    "只狼": "zhi lang",
    "恶魔城": "e mo cheng",
    "勇者斗恶龙": "yong zhe dou e long",
    "女神异闻录": "nv shen yi wen lu",
    "八方旅人": "ba fang lv ren",
    "歧路旅人": "qi lu lv ren",
    "宝藏": "bao zang",
    "秘藏": "mi zang",
    "弹丸": "dan wan",
    "弹幕": "dan mu",
    "子弹": "zi dan",
    "炮弹": "pao dan",
    "炸弹": "zha dan",
    "反弹": "fan tan",
    "弹反": "tan fan",
    "音乐": "yin yue",
    "交响乐": "jiao xiang yue",
    "大镖客": "da biao ke",
    "无主之地": "wu zhu zhi di",
    "古剑奇谭": "gu jian qi tan",
    "仙剑奇侠传": "xian jian qi xia zhuan",
    "轩辕剑外传": "xuan yuan jian wai zhuan",
    "真三国无双": "zhen san guo wu shuang",
    "大航海时代": "da hang hai shi dai",
    "同行": "tong xing",
    "潜行": "qian xing",
    "潜行者": "qian xing zhe",
    "远行": "yuan xing",
    "旅行": "lv xing",
    "飞行": "fei xing",
    "行动": "xing dong",
    "行星": "xing xing",
}

_RUNTIME_SKIP_SUBSTRINGS = (
    "steam linux runtime",
    "proton ",
    "proton-",
    "steamworks common redistributables",
    "steam controller configs",
    "steamvr",
    "dedicated server",
    "soundtrack",
    "sdk",
)

_GENERIC_EN_STOPWORDS = frozenset({
    "about", "action", "adventure", "adventures", "after", "again", "against", "age", "alone",
    "alpha", "among", "ancient", "angel", "angels", "another", "arena", "armed", "army",
    "around", "assault", "attack", "awakening", "back", "battle", "beyond", "black", "blade",
    "blood", "blue", "bonus", "book", "born", "bound", "break", "bright", "broken", "brother",
    "brothers", "build", "call", "castle", "casual", "chapter", "children", "chronicles",
    "city", "classic", "cloud", "club", "code", "collection", "collectors", "combat", "command",
    "common", "company", "complete", "conquer", "content", "control", "core", "corps", "craft",
    "cross", "crown", "curse", "cyber", "dark", "darkness", "dawn", "days", "dead", "deadly",
    "death", "deep", "defense", "definitive", "deluxe", "demo", "demon", "desert", "destiny",
    "digital", "director", "directors", "dive", "divine", "dragon", "dragons", "dream", "dreams",
    "drive", "dungeon", "dusk", "duty", "earth", "echo", "edge", "edition", "empire", "empires",
    "endless", "enemy", "engine", "enhanced", "episode", "escape", "eternal", "europe", "evil",
    "evolution", "exile", "expansion", "express", "extreme", "fable", "fall", "fallen", "family",
    "fantasy", "fate", "fear", "field", "fight", "fighter", "final", "fire", "first", "fishing",
    "flame", "flight", "force", "forces", "forest", "forever", "forge", "forgotten", "fortress",
    "free", "front", "frontier", "frozen", "full", "fury", "future", "galaxy", "game", "games",
    "garden", "gate", "gear", "generation", "ghost", "giant", "girl", "girls", "global", "glory",
    "gold", "golden", "good", "grand", "great", "green", "grid", "ground", "guard", "guardian",
    "guild", "hard", "heart", "hearts", "heavy", "hell", "hero", "heroes", "hidden", "high",
    "history", "home", "honor", "horizon", "horror", "house", "human", "hunt", "hunter",
    "hunters", "hyper", "immortal", "impact", "imperial", "infinite", "infinity", "inside",
    "into", "iron", "island", "islands", "journey", "justice", "keep", "killer", "king",
    "kingdom", "kingdoms", "knight", "knights", "land", "lands", "last", "league", "legacy",
    "legend", "legends", "life", "light", "line", "little", "live", "living", "lord", "lords",
    "lost", "love", "machine", "magic", "maker", "master", "masters", "mech", "mega", "memory",
    "metal", "might", "mind", "mini", "mission", "mobile", "mode", "modern", "monster",
    "monsters", "moon", "Mortal", "mortal", "mountain", "music", "mystery", "myth", "nation",
    "neon", "never", "next", "nice", "night", "ninja", "north", "nova", "ocean", "omega",
    "once", "online", "open", "operation", "order", "origin", "origins", "other", "outer",
    "over", "pack", "paint", "palace", "paradise", "park", "party", "pass", "path", "peace",
    "phantom", "pixel", "planet", "play", "player", "plus", "pocket", "point", "police",
    "power", "prime", "prince", "princess", "prison", "project", "prologue", "pulse", "puzzle",
    "queen", "quest", "race", "racing", "rage", "raid", "rain", "rangers", "real", "realm",
    "realms", "reborn", "redemption", "redux", "reign", "remake", "remastered", "rescue",
    "resistance", "return", "returns", "revenge", "revolution", "ride", "rider", "ring",
    "rise", "rising", "river", "road", "robot", "rock", "rogue", "royal", "ruin", "ruins",
    "rush", "sacred", "saga", "saint", "saints", "sand", "sands", "save", "school", "science",
    "season", "second", "secret", "secrets", "seed", "seven", "shadow", "shadows", "shield",
    "ship", "shooter", "siege", "silent", "silver", "simulator", "sins", "sister", "sisters",
    "skies", "skull", "slayer", "sleep", "small", "snow", "solar", "soldier", "soldiers",
    "solo", "song", "soul", "souls", "sound", "south", "space", "special", "speed", "spell",
    "spirit", "spirits", "squad", "standard", "star", "stars", "state", "steel", "stone",
    "storm", "story", "strange", "street", "strike", "studio", "summer", "super", "survival",
    "survivor", "survivors", "sweet", "sword", "swords", "system", "tactics", "takes", "tale",
    "tales", "tank", "team", "temple", "terra", "terror", "test", "that", "their", "them",
    "there", "these", "they", "this", "three", "throne", "through", "thunder", "time", "times",
    "titan", "titans", "together", "tokyo", "tomb", "total", "tower", "town", "train", "trial",
    "trials", "tribe", "true", "truth", "turbo", "twin", "ultimate", "ultra", "under", "union",
    "unit", "united", "universe", "unknown", "until", "urban", "valley", "Vampire", "vampire",
    "version", "versus", "victory", "village", "virtual", "vision", "void", "voice", "walk",
    "wall", "wanderer", "want", "warfare", "warm", "warrior", "warriors", "wars", "watch",
    "water", "wave", "west", "what", "when", "where", "white", "wild", "wind", "wings",
    "winter", "witch", "with", "within", "without", "wizard", "wolf", "woman", "wonder",
    "wood", "word", "words", "work", "world", "worlds", "wrath", "year", "years", "yellow",
    "young", "zero", "zone",
})


def _has_cjk(text: str) -> bool:
    return any("\u4e00" <= ch <= "\u9fff" for ch in text)


def _split_builder_and_data_license(license_id: str) -> tuple[str, str]:
    """Split recommended-repos catalog composite license strings such as
    `Unlicense (builder) / CC-BY-SA-4.0 (Wikimedia data)` or `MIT (mw2fcitx tool) / CC-BY-NC-SA-3.0 (Moegirlpedia data)`
    into `(builder_license, data_license)`. Returns `("", license_id)` when undivided.
    """
    raw = str(license_id or "").strip()
    if "/" not in raw:
        return "", raw
    parts = [p.strip() for p in raw.split("/") if p.strip()]
    if len(parts) == 2 and any(
        tok in parts[0].lower() for tok in ("builder", "converter", "generator", "tool")
    ):
        return parts[0], parts[1]
    return "", raw


def _is_valid_attr_token(val: str, *, is_source: bool = False) -> bool:
    v = val.strip().lower()
    if not v or v in ("unknown", "unspecified", "none"):
        return False
    if is_source and (v == "local" or v.startswith("local:")):
        return False
    return True


def normalize_addon_dict_yaml(
    raw_path: Path,
    dest_path: Path,
    dict_name: str,
    *,
    default_weight: int = 60,
    source_url: str = "",
    license_id: str = "",
    prefer_existing_attribution: bool = False,
) -> tuple[str, int]:
    """Sanitize a Rime .dict.yaml file while preserving every distinct upstream source & license pair:
    - Preserve ALL distinct `# Source: <url> | License: <license>` pairs in multi-source dictionaries
    - Separate `# Download-URL`, `# Data-License`, and `# Converter-License` cleanly without overwriting
      explicit upstream file license declarations
    - Force `name: <dict_name>` matching `<dict_name>.dict.yaml` and `use_preset_vocabulary: false`
    - Idempotent under repeated re-normalization
    """
    version = ""
    in_header = False
    saw_header_end = False
    raw_text = raw_path.read_text(encoding="utf-8", errors="replace")
    raw_lines = raw_text.splitlines()

    parsed_pairs: list[tuple[str, str]] = []
    standalone_sources: list[str] = []
    standalone_licenses: list[str] = []
    existing_download_url = ""
    existing_data_lic = ""
    existing_conv_lic = ""
    retained_comments: list[str] = []

    has_frontmatter = any(ln.strip() == "..." for ln in raw_lines[:120])
    body_start = 0
    scan_limit = 140 if has_frontmatter else min(len(raw_lines), 40)
    for idx, raw_ln in enumerate(raw_lines[:scan_limit]):
        s = raw_ln.strip()
        if s.startswith("#"):
            m_sl = re.match(r"^#\s*Source:\s*(.+?)\s*\|\s*License:\s*(.+)$", s, re.I)
            if m_sl:
                pair = (m_sl.group(1).strip(), m_sl.group(2).strip())
                if pair not in parsed_pairs:
                    parsed_pairs.append(pair)
            else:
                m_dl = re.match(r"^#\s*Download-URL\s*:\s*(.+)$", s, re.I)
                m_dlic = re.match(r"^#\s*Data-License\s*:\s*(.+)$", s, re.I)
                m_clic = re.match(r"^#\s*Converter-License\s*:\s*(.+)$", s, re.I)
                m_src_only = re.match(r"^#\s*(?:Source|Upstream|Original-Source)\s*:\s*(.+)$", s, re.I)
                m_lic_only = re.match(r"^#\s*(?:SPDX-License-Identifier|License)\s*:\s*(.+)$", s, re.I)
                if m_dl:
                    if not existing_download_url:
                        existing_download_url = m_dl.group(1).strip()
                elif m_dlic:
                    if not existing_data_lic:
                        existing_data_lic = m_dlic.group(1).strip()
                elif m_clic:
                    if not existing_conv_lic:
                        existing_conv_lic = m_clic.group(1).strip()
                elif m_src_only:
                    sv = m_src_only.group(1).strip()
                    if sv and sv not in standalone_sources:
                        standalone_sources.append(sv)
                elif m_lic_only:
                    lv = m_lic_only.group(1).strip()
                    if lv and lv not in standalone_licenses:
                        standalone_licenses.append(lv)
                elif re.match(
                    r"^#\s*(?:Copyright|Author|Maintainer|Attribution|Notice)\b",
                    s,
                    re.I,
                ):
                    if s not in retained_comments:
                        retained_comments.append(s)
            if not has_frontmatter:
                body_start = idx + 1
            continue
        if not has_frontmatter:
            break
        if s == "---":
            in_header = True
            continue
        if s == "...":
            saw_header_end = True
            body_start = idx + 1
            break
        if in_header or not saw_header_end:
            m_ver = re.match(r'^version:\s*["\']?([^"\'#\s]+)["\']?', s)
            if m_ver:
                version = m_ver.group(1).strip()

    # Pair standalone `# Source:` and `# License:` lines if no combined `# Source: ... | License: ...` pairs existed
    if not parsed_pairs and (standalone_sources or standalone_licenses):
        if len(standalone_sources) == len(standalone_licenses):
            for sv, lv in zip(standalone_sources, standalone_licenses):
                if (sv, lv) not in parsed_pairs:
                    parsed_pairs.append((sv, lv))
        elif len(standalone_licenses) == 1 and standalone_sources:
            for sv in standalone_sources:
                if (sv, standalone_licenses[0]) not in parsed_pairs:
                    parsed_pairs.append((sv, standalone_licenses[0]))
        elif len(standalone_sources) == 1 and standalone_licenses:
            comb_lic = " ; ".join(standalone_licenses)
            parsed_pairs.append((standalone_sources[0], comb_lic))
        else:
            for sv in standalone_sources:
                parsed_pairs.append((sv, ""))
            for lv in standalone_licenses:
                parsed_pairs.append(("", lv))
    else:
        paired_srcs = {p[0] for p in parsed_pairs}
        paired_lics = {p[1] for p in parsed_pairs}
        for sv in standalone_sources:
            if sv not in paired_srcs:
                orig_ln = f"# Original-Source: {sv}"
                if orig_ln not in retained_comments:
                    retained_comments.append(orig_ln)
        for lv in standalone_licenses:
            if lv not in paired_lics:
                lic_ln = f"# License: {lv}"
                if lic_ln not in retained_comments:
                    retained_comments.append(lic_ln)

    builder_lic, catalog_data_lic = _split_builder_and_data_license(license_id)
    fallback_lic = (license_id or catalog_data_lic or "Unspecified").strip()
    clean_source_url = source_url.strip()

    valid_existing_pairs: list[tuple[str, str]] = []
    for sv, lv in parsed_pairs:
        has_s = _is_valid_attr_token(sv, is_source=True)
        has_l = _is_valid_attr_token(lv, is_source=False)
        if has_s or has_l:
            eff_s = sv if has_s else (clean_source_url or sv or "local")
            eff_l = lv if has_l else fallback_lic
            if (eff_s, eff_l) not in valid_existing_pairs:
                valid_existing_pairs.append((eff_s, eff_l))

    header_comments: list[str] = []
    if valid_existing_pairs:
        # Preserve EVERY distinct upstream (Source, License) pair verbatim!
        for sv, lv in valid_existing_pairs:
            line = f"# Source: {sv} | License: {lv}"
            if line not in header_comments:
                header_comments.append(line)
        # On remote/network downloads (or re-normalizations), record actual Download-URL separately
        # when it differs from the upstream Source entries, without overwriting the upstream License!
        dl_target = clean_source_url if (not prefer_existing_attribution and _is_valid_attr_token(clean_source_url, is_source=True)) else existing_download_url
        if dl_target and dl_target not in {sv for sv, _ in valid_existing_pairs}:
            header_comments.append(f"# Download-URL: {dl_target}")
    else:
        eff_src = clean_source_url or "local"
        header_comments.append(f"# Source: {eff_src} | License: {fallback_lic}")
        if not prefer_existing_attribution and _is_valid_attr_token(clean_source_url, is_source=True):
            header_comments.append(f"# Download-URL: {clean_source_url}")

    # Record distinct Data-License and Converter-License lines so data vs tooling licenses stay explicit
    eff_data_lic = catalog_data_lic if (catalog_data_lic and not prefer_existing_attribution) else (existing_data_lic or catalog_data_lic)
    eff_conv_lic = builder_lic if (builder_lic and not prefer_existing_attribution) else (existing_conv_lic or builder_lic)
    if eff_data_lic and (eff_conv_lic or existing_data_lic):
        d_line = f"# Data-License: {eff_data_lic}"
        if d_line not in header_comments:
            header_comments.append(d_line)
    if eff_conv_lic:
        c_line = f"# Converter-License: {eff_conv_lic}"
        if c_line not in header_comments:
            header_comments.append(c_line)

    for c in retained_comments:
        if c not in header_comments:
            header_comments.append(c)

    eff_ver = version or "1.0"
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    kept = 0
    with dest_path.open("w", encoding="utf-8") as out:
        for c in header_comments:
            out.write(f"{c}\n")
        out.write(
            f"---\nname: {dict_name}\nversion: \"{eff_ver}\"\nsort: by_weight\nuse_preset_vocabulary: false\n...\n"
        )
        for raw_ln in raw_lines[body_start:]:
            ln = raw_ln.strip()
            if not ln or ln.startswith("#") or ln in ("---", "..."):
                continue
            parts = ln.split("\t")
            if len(parts) < 2:
                continue
            word = parts[0].strip()
            if not word or len(word) > 16 or not _has_cjk(word):
                continue
            if any(ord(c) < 32 for c in word):
                continue
            raw_code = parts[1].strip().lower().replace("ü", "v")
            code = " ".join(raw_code.split())
            if not _VALID_CODE_RE.fullmatch(code):
                continue
            wt = default_weight
            if len(parts) >= 3:
                w_str = parts[2].strip().rstrip("%")
                if w_str.isdigit():
                    wt = max(1, int(w_str))
            out.write(f"{word}\t{code}\t{wt}\n")
            kept += 1

    return eff_ver, kept


def stage_builtin_dict_addon(
    plugin_dir: Path,
    meta: dict[str, Any],
    stage_dir: Path,
    on_progress: Callable[[int, int], None] | None = None,
) -> str:
    import shutil

    rel_src = str(meta.get("builtinSource") or "").strip()
    src_path = plugin_dir / rel_src
    if not src_path.is_file():
        raise FileNotFoundError(f"内置词库文件不存在：{rel_src}")
    dict_name = str(meta.get("targetDictName") or meta["id"]).strip()
    dest_yaml = stage_dir / f"{dict_name}.dict.yaml"
    ver, _count = normalize_addon_dict_yaml(
        src_path,
        dest_yaml,
        dict_name,
        default_weight=280,
        source_url=str(meta.get("url") or "").strip(),
        license_id=str(meta.get("license") or "").strip(),
    )

    rel_en = str(meta.get("builtinEnTerms") or "").strip()
    if rel_en:
        en_src = plugin_dir / rel_en
        if en_src.is_file():
            shutil.copy2(en_src, stage_dir / "en_terms.tsv")

    if on_progress:
        sz = dest_yaml.stat().st_size
        on_progress(sz, sz)
    return f"builtin-{ver}"


def _load_offline_pinyin_tables(
    plugin_dir: Path,
    paths: KBPaths,
) -> tuple[dict[str, str], dict[str, str]]:
    """Build (char -> syllable, word -> space_syllables) from bundled base + installed Rime dicts."""
    char_best: dict[str, tuple[int, str]] = {}
    word_best: dict[str, tuple[int, str]] = {}

    fallback_tsv = plugin_dir / "config" / "dicts" / "hanzi_pinyin_base.tsv"
    if fallback_tsv.is_file():
        for raw_ln in fallback_tsv.read_text(encoding="utf-8", errors="replace").splitlines():
            ln = raw_ln.strip()
            if not ln or ln.startswith("#"):
                continue
            parts = ln.split("\t")
            if len(parts) == 2 and re.fullmatch(r"[a-z]+", parts[0]):
                py = parts[0]
                for ch in parts[1]:
                    if "\u4e00" <= ch <= "\u9fff":
                        char_best[ch] = (1, py)

    # Layer active/installed Rime schema 8105/zi & base dictionaries on top when present
    cand_files: list[Path] = []
    if paths.repos_dir.is_dir():
        for sub in sorted(paths.repos_dir.iterdir()):
            if not sub.is_dir():
                continue
            for rel in (
                "cn_dicts/8105.dict.yaml",
                "dicts/zi.dict.yaml",
                "cn_dicts/base.dict.yaml",
                "dicts/base.dict.yaml",
                "rime_ice.dict.yaml",
            ):
                p = sub / rel
                if p.is_file() and p.stat().st_size <= 25_000_000:
                    cand_files.append(p)

    for df in cand_files:
        try:
            with df.open("r", encoding="utf-8", errors="replace") as fh:
                for raw_ln in fh:
                    if not raw_ln or raw_ln[0] in ("#", "-", ".", " "):
                        continue
                    parts = raw_ln.rstrip("\r\n").split("\t")
                    if len(parts) < 2:
                        continue
                    w = parts[0]
                    wlen = len(w)
                    if wlen == 1 and "\u4e00" <= w <= "\u9fff":
                        py = parts[1].strip().lower().replace("ü", "v")
                        if not py.isalpha() or not py.isascii():
                            continue
                        wt = int(parts[2]) if (len(parts) >= 3 and parts[2].isdigit()) else 10
                        adj = wt * 10 - (5 if py in _COLLOQUIAL_SYLS else 0) + (8 if _CHAR_TIE_PREF.get(w) == py else 0)
                        prev = char_best.get(w)
                        if prev is None or adj > prev[0]:
                            char_best[w] = (adj, py)
                    elif 2 <= wlen <= 6 and all("\u4e00" <= c <= "\u9fff" for c in w):
                        py = " ".join(parts[1].strip().lower().replace("ü", "v").split())
                        syls = py.split(" ")
                        if len(syls) != wlen or not _VALID_CODE_RE.fullmatch(py):
                            continue
                        wt = int(parts[2]) if (len(parts) >= 3 and parts[2].isdigit()) else 10
                        prev_w = word_best.get(w)
                        if prev_w is None or wt > prev_w[0]:
                            word_best[w] = (wt, py)
        except OSError:
            continue

    char_map = {k: v[1] for k, v in char_best.items()}
    word_map = {k: v[1] for k, v in word_best.items()}
    word_map.update(_GAMING_POLYPHONE_WORDS)
    return char_map, word_map


def _annotate_hanzi_phrase(
    phrase: str,
    char_map: dict[str, str],
    word_map: dict[str, str],
) -> str | None:
    if phrase in word_map:
        return word_map[phrase]
    out: list[str] = []
    i = 0
    n = len(phrase)
    while i < n:
        matched = False
        for span in (6, 5, 4, 3, 2):
            if i + span <= n:
                sub = phrase[i : i + span]
                hit = word_map.get(sub)
                if hit:
                    out.append(hit)
                    i += span
                    matched = True
                    break
        if not matched:
            ch = phrase[i]
            py = char_map.get(ch)
            if not py:
                return None
            out.append(py)
            i += 1
    return " ".join(out)


def _parse_bvdf_strtab(
    buf: bytes,
    pos: int,
    end_pos: int,
    strings: list[str],
) -> tuple[dict[str, Any], int]:
    import struct

    out: dict[str, Any] = {}
    while pos < end_pos:
        t = buf[pos]
        pos += 1
        if t == 0x08:
            break
        if pos + 4 > end_pos:
            break
        key_idx = struct.unpack_from("<I", buf, pos)[0]
        pos += 4
        key = strings[key_idx] if key_idx < len(strings) else str(key_idx)
        if t == 0x00:
            sub, pos = _parse_bvdf_strtab(buf, pos, end_pos, strings)
            out[key] = sub
        elif t == 0x01:
            nul = buf.find(b"\x00", pos, end_pos)
            if nul == -1:
                break
            out[key] = buf[pos:nul].decode("utf-8", errors="replace")
            pos = nul + 1
        elif t in (0x02, 0x03, 0x04, 0x07):
            if pos + 4 > end_pos:
                break
            out[key] = struct.unpack_from("<I", buf, pos)[0]
            pos += 4
        elif t in (0x06, 0x0A):
            if pos + 8 > end_pos:
                break
            out[key] = struct.unpack_from("<Q", buf, pos)[0]
            pos += 8
        elif t == 0x05:
            nul = buf.find(b"\x00\x00", pos, end_pos)
            pos = (nul + 2) if nul != -1 else end_pos
        else:
            break
    return out, pos


def _discover_steam_roots(paths: KBPaths) -> list[Path]:
    env_override = str(os.environ.get("KB_STEAM_ROOT") or "").strip()
    if env_override:
        p = Path(env_override)
        return [p] if p.is_dir() else []

    candidates = [
        paths.user.home / ".local" / "share" / "Steam",
        paths.user.home / ".steam" / "steam",
        paths.user.home / ".var" / "app" / "com.valvesoftware.Steam" / ".local" / "share" / "Steam",
    ]
    roots: list[Path] = []
    seen: set[Path] = set()
    for c in candidates:
        try:
            if c.exists() and c.is_dir():
                rp = c.resolve()
                if rp not in seen:
                    seen.add(rp)
                    roots.append(rp)
        except OSError:
            continue
    return roots


def _is_non_game_runtime_title(title: str) -> bool:
    low = title.strip().lower()
    if not low:
        return True
    return any(sub in low for sub in _RUNTIME_SKIP_SUBSTRINGS)


def build_steam_local_library_addon(
    plugin_dir: Path,
    paths: KBPaths,
    stage_dir: Path,
    *,
    dict_name: str = "steam_local_library",
    on_progress: Callable[[int, int], None] | None = None,
) -> str:
    """Scan local Steam installation (`appmanifest_*.acf` + `appcache/appinfo/appinfo_*.vdf`)
    to synthesize an offline Rime/Swipe/Voice dictionary + Stage-3 English proper-noun list.
    """
    import struct

    roots = _discover_steam_roots(paths)
    installed_apps: dict[int, str] = {}
    cached_games: list[tuple[int, str, str]] = []

    # 1. Scan installed appmanifest_*.acf across internal SSD & microSD libraryfolders.vdf
    steamapps_dirs: list[Path] = []
    seen_sa: set[Path] = set()
    for r in roots:
        sa = r / "steamapps"
        if sa.is_dir() and not sa.is_symlink():
            rp = sa.resolve()
            if rp not in seen_sa:
                seen_sa.add(rp)
                steamapps_dirs.append(rp)
            lf = sa / "libraryfolders.vdf"
            if lf.is_file() and not lf.is_symlink():
                try:
                    lf_txt = lf.read_text(encoding="utf-8", errors="replace")
                    for m in re.finditer(r'"path"\s+"([^"]+)"', lf_txt):
                        ext_sa = Path(m.group(1).replace("\\\\", "/")) / "steamapps"
                        if ext_sa.is_dir() and not ext_sa.is_symlink():
                            erp = ext_sa.resolve()
                            if erp not in seen_sa:
                                seen_sa.add(erp)
                                steamapps_dirs.append(erp)
                except OSError:
                    pass

    for sa_dir in steamapps_dirs:
        for acf in sorted(sa_dir.glob("appmanifest_*.acf")):
            if acf.is_symlink() or not acf.is_file():
                continue
            try:
                txt = acf.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            m_id = re.search(r'"appid"\s+"(\d+)"', txt)
            m_nm = re.search(r'"name"\s+"([^"]+)"', txt)
            if not m_id or not m_nm:
                continue
            aid = int(m_id.group(1))
            nm = m_nm.group(1).strip()
            if not _is_non_game_runtime_title(nm):
                installed_apps[aid] = nm

    # 2. Scan sharded binary VDF v42 `appcache/appinfo/appinfo_*.vdf` (0x0756442A)
    appinfo_shards: list[Path] = []
    for r in roots:
        ai_dir = r / "appcache" / "appinfo"
        if ai_dir.is_dir() and not ai_dir.is_symlink():
            appinfo_shards.extend(sorted(ai_dir.glob("appinfo_*.vdf")))

    total_shards = max(1, len(appinfo_shards))
    for idx, shard in enumerate(appinfo_shards):
        if on_progress and (idx % 32 == 0 or idx + 1 == total_shards):
            on_progress(idx + 1, total_shards)
        if shard.is_symlink() or not shard.is_file():
            continue
        try:
            raw = shard.read_bytes()
        except OSError:
            continue
        if len(raw) < 44:
            continue
        magic, _uni, _bidx, _nbuck, n_apps, dir_bytes, n_strs, str_bytes, _dbytes = struct.unpack_from(
            "<9I", raw, 0
        )
        if magic != 0x0756442A:
            continue
        str_start = 44 + dir_bytes
        data_start = str_start + str_bytes
        if data_start > len(raw) or n_apps > 20000:
            continue
        strings = [
            s.decode("utf-8", errors="replace")
            for s in raw[str_start:data_start].split(b"\x00")[:n_strs]
        ]
        for i in range(n_apps):
            eoff = 44 + i * 80
            if eoff + 12 > str_start:
                break
            appid, doff, dlen = struct.unpack_from("<III", raw, eoff)
            blob_start = data_start + doff + 20
            blob_end = data_start + doff + dlen
            if dlen <= 20 or blob_end > len(raw):
                continue
            tree, _ = _parse_bvdf_strtab(raw, blob_start, blob_end, strings)
            appinfo = tree.get("appinfo")
            common = appinfo.get("common") if isinstance(appinfo, dict) else None
            if not isinstance(common, dict):
                continue
            atype = str(common.get("type") or "").strip().lower()
            if atype not in ("game", "demo", "beta"):
                continue
            en_name = str(common.get("name") or "").strip()
            if _is_non_game_runtime_title(en_name):
                continue
            loc = common.get("name_localized")
            zh_name = ""
            if isinstance(loc, dict):
                zh_name = str(loc.get("schinese") or loc.get("sc_schinese") or "").strip()
            cached_games.append((int(appid), en_name, zh_name))

    seen_cached_ids = {aid for aid, _, _ in cached_games}
    for aid, nm in installed_apps.items():
        if aid not in seen_cached_ids:
            cached_games.append((aid, nm, ""))

    # 3. Extract Chinese phrases & distinctive English proper nouns
    char_map, word_map = _load_offline_pinyin_tables(plugin_dir, paths)
    zh_weights: dict[str, int] = {}
    en_proper: dict[str, tuple[int, str]] = {}

    for aid, en_name, zh_name in cached_games:
        is_inst = aid in installed_apps
        wt = 800 if is_inst else 320
        for raw_title in (zh_name, en_name):
            if not raw_title:
                continue
            for m_han in _HAN_RUN_RE.finditer(raw_title):
                phrase = m_han.group(0)
                if 2 <= len(phrase) <= 10:
                    prev_wt = zh_weights.get(phrase, 0)
                    if wt > prev_wt:
                        zh_weights[phrase] = wt

        # Extract distinctive capitalized English proper-noun tokens (prioritizing installed games)
        en_cand_src = installed_apps.get(aid) or en_name
        if en_cand_src:
            tokens = _EN_TOKEN_RE.findall(en_cand_src)
            # Single-word titles or distinctive tokens not in generic English game words
            for tok in tokens:
                low = tok.lower()
                if low in _GENERIC_EN_STOPWORDS:
                    continue
                if not (tok[0].isupper() or tok.isupper()):
                    continue
                # Require either installed game OR single-word game title to keep Stage-3 ultra-clean
                if not is_inst and len(tokens) > 2:
                    continue
                canon = tok if not (len(tok) >= 5 and tok.isupper()) else tok.capitalize()
                prio = 2 if is_inst else 1
                prev_en = en_proper.get(low)
                if prev_en is None or prio > prev_en[0]:
                    en_proper[low] = (prio, canon)

    annotated_rows: list[tuple[str, str, int]] = []
    for phrase, wt in sorted(zh_weights.items(), key=lambda kv: (-kv[1], kv[0])):
        py = _annotate_hanzi_phrase(phrase, char_map, word_map)
        if py and _VALID_CODE_RE.fullmatch(py):
            annotated_rows.append((phrase, py, wt))

    stage_dir.mkdir(parents=True, exist_ok=True)
    dest_yaml = stage_dir / f"{dict_name}.dict.yaml"
    ver_tag = f"local-{len(annotated_rows)}zh-{len(en_proper)}en"
    with dest_yaml.open("w", encoding="utf-8") as out:
        out.write(
            f"---\nname: {dict_name}\nversion: \"{ver_tag}\"\nsort: by_weight\nuse_preset_vocabulary: false\n...\n"
        )
        for phrase, py, wt in annotated_rows:
            out.write(f"{phrase}\t{py}\t{wt}\n")

    if en_proper:
        en_tsv = stage_dir / "en_terms.tsv"
        with en_tsv.open("w", encoding="utf-8") as out:
            out.write("# lowercase_key\tcanonical\n")
            for low in sorted(en_proper):
                out.write(f"{low}\t{en_proper[low][1]}\n")

    if on_progress:
        on_progress(total_shards, total_shards)
    return ver_tag
