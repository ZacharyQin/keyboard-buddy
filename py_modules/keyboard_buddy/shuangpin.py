"""Canonical 4-scheme Shuangpin (flypy, zrm, ms, sogou) codec, Rime schema assembly, and custom_phrase projection."""
from __future__ import annotations

import re
TYPE_CHECKING = False
if TYPE_CHECKING:
    from typing import Any
    from .paths import KBPaths

VALID_SHUANGPIN_SCHEMES = ("flypy", "zrm", "ms", "sogou")

SHUANGPIN_RIME_SCHEMA_IDS: dict[str, str] = {
    "flypy": "double_pinyin_flypy",
    "zrm": "double_pinyin",
    "ms": "double_pinyin_mspy",
    "sogou": "double_pinyin_sogou",
}

SHUANGPIN_DISPLAY_NAMES: dict[str, str] = {
    "flypy": "小鹤双拼",
    "zrm": "自然码",
    "ms": "微软双拼",
    "sogou": "搜狗双拼",
}

_CANON_SYLLABLES: frozenset[str] = frozenset([
    "a","ai","an","ang","ao",
    "ba","bai","ban","bang","bao","bei","ben","beng","bi","bian","biao","bie","bin","bing","bo","bu",
    "ca","cai","can","cang","cao","ce","cen","ceng","cha","chai","chan","chang","chao","che","chen","cheng","chi","chong","chou","chu","chua","chuai","chuan","chuang","chui","chun","chuo","ci","cong","cou","cu","cuan","cui","cun","cuo",
    "da","dai","dan","dang","dao","de","dei","den","deng","di","dia","dian","diao","die","ding","diu","dong","dou","du","duan","dui","dun","duo",
    "e","ei","en","eng","er",
    "fa","fan","fang","fei","fen","feng","fo","fou","fu",
    "ga","gai","gan","gang","gao","ge","gei","gen","geng","gong","gou","gu","gua","guai","guan","guang","gui","gun","guo",
    "ha","hai","han","hang","hao","he","hei","hen","heng","hong","hou","hu","hua","huai","huan","huang","hui","hun","huo",
    "ji","jia","jian","jiang","jiao","jie","jin","jing","jiong","jiu","ju","juan","jue","jun",
    "ka","kai","kan","kang","kao","ke","kei","ken","keng","kong","kou","ku","kua","kuai","kuan","kuang","kui","kun","kuo",
    "la","lai","lan","lang","lao","le","lei","leng","li","lia","lian","liang","liao","lie","lin","ling","liu","lo","long","lou","lu","luan","lue","lun","luo","lv","lve",
    "ma","mai","man","mang","mao","me","mei","men","meng","mi","mian","miao","mie","min","ming","mo","mou","mu",
    "na","nai","nan","nang","nao","ne","nei","nen","neng","ni","nian","niang","niao","nie","nin","ning","niu","nong","nou","nu","nuan","nue","nuo","nv","nve",
    "o","ou",
    "pa","pai","pan","pang","pao","pei","pen","peng","pi","pian","piao","pie","pin","ping","po","pou","pu",
    "qi","qia","qian","qiang","qiao","qie","qin","qing","qiong","qiu","qu","quan","que","qun",
    "ran","rang","rao","re","ren","reng","ri","rong","rou","ru","rua","ruan","rui","run","ruo",
    "sa","sai","san","sang","sao","se","sen","seng","sha","shai","shan","shang","shao","she","shei","shen","sheng","shi","shou","shu","shua","shuai","shuan","shuang","shui","shun","shuo","si","song","sou","su","suan","sui","sun","suo",
    "ta","tai","tan","tang","tao","te","teng","ti","tian","tiao","tie","ting","tong","tou","tu","tuan","tui","tun","tuo",
    "wa","wai","wan","wang","wei","wen","weng","wo","wu",
    "xi","xia","xian","xiang","xiao","xie","xin","xing","xiong","xiu","xu","xuan","xue","xun",
    "ya","yan","yang","yao","ye","yi","yin","ying","yo","yong","you","yu","yuan","yue","yun",
    "za","zai","zan","zang","zao","ze","zei","zen","zeng","zha","zhai","zhan","zhang","zhao","zhe","zhei","zhen","zheng","zhi","zhong","zhou","zhu","zhua","zhuai","zhuan","zhuang","zhui","zhun","zhuo","zi","zong","zou","zu","zuan","zui","zun","zuo",
])

_FINALS_TABLE: dict[str, dict[str, str]] = {
    "flypy": {
        "a": "a", "e": "e", "i": "i", "o": "o", "u": "u", "v": "v",
        "iu": "q", "ei": "w", "uan": "r", "van": "r", "ue": "t", "ve": "t",
        "un": "y", "vn": "y", "uo": "o", "ie": "p", "ong": "s", "iong": "s",
        "ai": "d", "en": "f", "eng": "g", "ang": "h", "an": "j",
        "ing": "k", "uai": "k", "iang": "l", "uang": "l", "ian": "m",
        "ou": "z", "ia": "x", "ua": "x", "iao": "n", "ao": "c",
        "ui": "v", "in": "b",
    },
    "zrm": {
        "a": "a", "e": "e", "i": "i", "o": "o", "u": "u", "v": "v",
        "iu": "q", "ia": "w", "ua": "w", "uan": "r", "van": "r", "ue": "t", "ve": "t",
        "ing": "y", "uai": "y", "uo": "o", "un": "p", "vn": "p",
        "ong": "s", "iong": "s", "iang": "d", "uang": "d", "en": "f", "eng": "g",
        "ang": "h", "an": "j", "ao": "k", "ai": "l", "ian": "m",
        "ei": "z", "ie": "x", "iao": "c", "ui": "v", "ou": "b", "in": "n",
    },
    "ms": {
        "a": "a", "e": "e", "i": "i", "o": "o", "u": "u", "v": "y",
        "iu": "q", "ia": "w", "ua": "w", "uan": "r", "van": "r", "ue": "t", "ve": "t",
        "uai": "y", "uo": "o", "un": "p", "vn": "p",
        "ong": "s", "iong": "s", "iang": "d", "uang": "d", "en": "f", "eng": "g",
        "ang": "h", "an": "j", "ao": "k", "ai": "l", "ian": "m",
        "ei": "z", "ie": "x", "iao": "c", "ui": "v", "ou": "b", "in": "n",
        "ing": ";",
    },
    "sogou": {
        "a": "a", "e": "e", "i": "i", "o": "o", "u": "u", "v": "y",
        "iu": "q", "ia": "w", "ua": "w", "uan": "r", "van": "r", "ue": "t", "ve": "t",
        "uai": "y", "uo": "o", "un": "p", "vn": "p",
        "ong": "s", "iong": "s", "iang": "d", "uang": "d", "en": "f", "eng": "g",
        "ang": "h", "an": "j", "ao": "k", "ai": "l", "ian": "m",
        "ei": "z", "ie": "x", "iao": "c", "ui": "v", "ou": "b", "in": "n",
        "ing": ";",
    },
}

_ZERO_INITIALS: dict[str, dict[str, str]] = {
    "flypy": {
        "a": "aa", "ai": "ad", "an": "aj", "ang": "ah", "ao": "ac",
        "e": "ee", "ei": "ew", "en": "ef", "eng": "eg", "er": "er",
        "o": "oo", "ou": "oz",
    },
    "zrm": {
        "a": "aa", "ai": "al", "an": "aj", "ang": "ah", "ao": "ak",
        "e": "ee", "ei": "ez", "en": "ef", "eng": "eg", "er": "er",
        "o": "oo", "ou": "ob",
    },
    "ms": {
        "a": "oa", "ai": "ol", "an": "oj", "ang": "oh", "ao": "ok",
        "e": "oe", "ei": "oz", "en": "of", "eng": "og", "er": "or",
        "o": "oo", "ou": "ob",
    },
    "sogou": {
        "a": "oa", "ai": "ol", "an": "oj", "ang": "oh", "ao": "ok",
        "e": "oe", "ei": "oz", "en": "of", "eng": "og", "er": "or",
        "o": "oo", "ou": "ob",
    },
}

RIME_ALGEBRA_LINES: dict[str, list[str]] = {
    "flypy": [
        "erase/^xx$/",
        "derive/^([jqxy])u$/$1v/",
        "derive/^([aoe])([ioun])$/$1$1$2/",
        "xform/^([aoe])(ng)?$/$1$1$2/",
        "xform/iu$/Ⓠ/",
        "xform/(.)ei$/$1Ⓦ/",
        "xform/uan$/Ⓡ/",
        "xform/[uv]e$/Ⓣ/",
        "xform/un$/Ⓨ/",
        "xform/^sh/Ⓤ/",
        "xform/^ch/Ⓘ/",
        "xform/^zh/Ⓥ/",
        "xform/uo$/Ⓞ/",
        "xform/ie$/Ⓟ/",
        "xform/(.)i?ong$/$1Ⓢ/",
        "xform/ing$|uai$/Ⓚ/",
        "xform/(.)ai$/$1Ⓓ/",
        "xform/(.)en$/$1Ⓕ/",
        "xform/(.)eng$/$1Ⓖ/",
        "xform/[iu]ang$/Ⓛ/",
        "xform/(.)ang$/$1Ⓗ/",
        "xform/ian$/Ⓜ/",
        "xform/(.)an$/$1Ⓙ/",
        "xform/(.)ou$/$1Ⓩ/",
        "xform/[iu]a$/Ⓧ/",
        "xform/iao$/Ⓝ/",
        "xform/(.)ao$/$1Ⓒ/",
        "xform/ui$/Ⓥ/",
        "xform/in$/Ⓑ/",
        "xlit/ⓆⓌⓇⓉⓎⓊⒾⓄⓅⓈⒹⒻⒼⒽⒿⓀⓁⓏⓍⒸⓋⒷⓃⓂ/qwrtyuiopsdfghjklzxcvbnm/",
    ],
    "zrm": [
        "erase/^xx$/",
        "derive/^([jqxy])u$/$1v/",
        "derive/^([aoe])([ioun])$/$1$1$2/",
        "xform/^([aoe])(ng)?$/$1$1$2/",
        "xform/iu$/Ⓠ/",
        "xform/[iu]a$/Ⓦ/",
        "xform/[uv]an$/Ⓡ/",
        "xform/[uv]e$/Ⓣ/",
        "xform/ing$|uai$/Ⓨ/",
        "xform/^sh/Ⓤ/",
        "xform/^ch/Ⓘ/",
        "xform/^zh/Ⓥ/",
        "xform/uo$/Ⓞ/",
        "xform/[uv]n$/Ⓟ/",
        "xform/(.)i?ong$/$1Ⓢ/",
        "xform/[iu]ang$/Ⓓ/",
        "xform/(.)en$/$1Ⓕ/",
        "xform/(.)eng$/$1Ⓖ/",
        "xform/(.)ang$/$1Ⓗ/",
        "xform/ian$/Ⓜ/",
        "xform/(.)an$/$1Ⓙ/",
        "xform/iao$/Ⓒ/",
        "xform/(.)ao$/$1Ⓚ/",
        "xform/(.)ai$/$1Ⓛ/",
        "xform/(.)ei$/$1Ⓩ/",
        "xform/ie$/Ⓧ/",
        "xform/ui$/Ⓥ/",
        "xform/(.)ou$/$1Ⓑ/",
        "xform/in$/Ⓝ/",
        "xlit/ⓆⓌⓇⓉⓎⓊⒾⓄⓅⓈⒹⒻⒼⒽⓂⒿⒸⓀⓁⓏⓍⓋⒷⓃ/qwrtyuiopsdfghmjcklzxvbn/",
    ],
    "ms": [
        "erase/^xx$/",
        "derive/^([jqxy])u$/$1v/",
        "derive/^([aoe].*)$/o$1/",
        "xform/^([ae])(.*)$/$1$1$2/",
        "xform/iu$/Ⓠ/",
        "xform/[iu]a$/Ⓦ/",
        "xform/er$|[uv]an$/Ⓡ/",
        "xform/[uv]e$/Ⓣ/",
        "xform/v$|uai$/Ⓨ/",
        "xform/^sh/Ⓤ/",
        "xform/^ch/Ⓘ/",
        "xform/^zh/Ⓥ/",
        "xform/uo$/Ⓞ/",
        "xform/[uv]n$/Ⓟ/",
        "xform/(.)i?ong$/$1Ⓢ/",
        "xform/[iu]ang$/Ⓓ/",
        "xform/(.)en$/$1Ⓕ/",
        "xform/(.)eng$/$1Ⓖ/",
        "xform/(.)ang$/$1Ⓗ/",
        "xform/ian$/Ⓜ/",
        "xform/(.)an$/$1Ⓙ/",
        "xform/iao$/Ⓒ/",
        "xform/(.)ao$/$1Ⓚ/",
        "xform/(.)ai$/$1Ⓛ/",
        "xform/(.)ei$/$1Ⓩ/",
        "xform/ie$/Ⓧ/",
        "xform/ui$/Ⓥ/",
        "derive/Ⓣ$/Ⓥ/",
        "xform/(.)ou$/$1Ⓑ/",
        "xform/in$/Ⓝ/",
        "xform/ing$/;/",
        "xlit/ⓆⓌⓇⓉⓎⓊⒾⓄⓅⓈⒹⒻⒼⒽⓂⒿⒸⓀⓁⓏⓍⓋⒷⓃ/qwrtyuiopsdfghmjcklzxvbn/",
    ],
    "sogou": [
        "erase/^xx$/",
        "derive/^([jqxy])u$/$1v/",
        "derive/^([aoe].*)$/o$1/",
        "xform/^([ae])(.*)$/$1$1$2/",
        "xform/iu$/Ⓠ/",
        "xform/[iu]a$/Ⓦ/",
        "xform/er$|[uv]an$/Ⓡ/",
        "xform/[uv]e$/Ⓣ/",
        "xform/v$|uai$/Ⓨ/",
        "xform/^sh/Ⓤ/",
        "xform/^ch/Ⓘ/",
        "xform/^zh/Ⓥ/",
        "xform/uo$/Ⓞ/",
        "xform/[uv]n$/Ⓟ/",
        "xform/(.)i?ong$/$1Ⓢ/",
        "xform/[iu]ang$/Ⓓ/",
        "xform/(.)en$/$1Ⓕ/",
        "xform/(.)eng$/$1Ⓖ/",
        "xform/(.)ang$/$1Ⓗ/",
        "xform/ian$/Ⓜ/",
        "xform/(.)an$/$1Ⓙ/",
        "xform/iao$/Ⓒ/",
        "xform/(.)ao$/$1Ⓚ/",
        "xform/(.)ai$/$1Ⓛ/",
        "xform/(.)ei$/$1Ⓩ/",
        "xform/ie$/Ⓧ/",
        "xform/ui$/Ⓥ/",
        "xform/(.)ou$/$1Ⓑ/",
        "xform/in$/Ⓝ/",
        "xform/ing$/;/",
        "xlit/ⓆⓌⓇⓉⓎⓊⒾⓄⓅⓈⒹⒻⒼⒽⓂⒿⒸⓀⓁⓏⓍⓋⒷⓃ/qwrtyuiopsdfghmjcklzxvbn/",
    ],
}


def normalize_shuangpin_state(state: dict[str, Any]) -> dict[str, Any]:
    raw = state.get("shuangpin")
    sp = raw if isinstance(raw, dict) else {}
    scheme = str(sp.get("scheme") or "flypy").strip().lower()
    if scheme not in VALID_SHUANGPIN_SCHEMES:
        scheme = "flypy"
    enabled = bool(sp.get("enabled", False))
    return {
        "enabled": enabled,
        "scheme": scheme,
        "keycapHints": bool(sp.get("keycapHints", True)) if enabled else False,
    }


def resolve_effective_rime_schema(base_default_schema: str, state: dict[str, Any]) -> str:
    sp = normalize_shuangpin_state(state)
    if sp["enabled"]:
        return SHUANGPIN_RIME_SCHEMA_IDS[sp["scheme"]]
    return (base_default_schema or "rime_ice").strip() or "rime_ice"


def syllable_to_shuangpin(syl: str, scheme: str, compact_26key: bool = False) -> str | None:
    s = syl.strip().lower().replace("ü", "v")
    if s not in _CANON_SYLLABLES:
        return None
    sc = scheme if scheme in VALID_SHUANGPIN_SCHEMES else "flypy"
    if s in _ZERO_INITIALS[sc]:
        return _ZERO_INITIALS[sc][s]
    if s.startswith("zh"):
        ini, fin = "v", s[2:]
    elif s.startswith("ch"):
        ini, fin = "i", s[2:]
    elif s.startswith("sh"):
        ini, fin = "u", s[2:]
    else:
        ini, fin = s[0], s[1:]
    fch = _FINALS_TABLE[sc].get(fin)
    if not fch:
        return None
    if fch == ";" and compact_26key:
        fch = "y"
    return ini + fch


def _segment_full_pinyin(code: str) -> list[str] | None:
    s = code.strip().lower().replace("ü", "v")
    if not s:
        return None
    if " " in s or "'" in s:
        parts = [p for p in re.split(r"[\s']+", s) if p]
        return parts if parts and all(p in _CANON_SYLLABLES for p in parts) else None
    memo: dict[int, list[str] | None] = {}

    def _dfs(idx: int) -> list[str] | None:
        if idx == len(s):
            return []
        if idx in memo:
            return memo[idx]
        for ln in range(min(6, len(s) - idx), 0, -1):
            piece = s[idx : idx + ln]
            if piece in _CANON_SYLLABLES:
                rest = _dfs(idx + ln)
                if rest is not None:
                    memo[idx] = [piece, *rest]
                    return memo[idx]
        memo[idx] = None
        return None

    res = _dfs(0)
    return res if res and len(res) >= 1 else None


_UPSTREAM_FULL_PINYIN_DEMO_PAIRS: frozenset[tuple[str, str]] = frozenset([
    ("噷", "hm"), ("呣", "m"), ("呒", "m"),
    ("有", "u"), ("又", "u"), ("由", "u"),
    ("一", "i"), ("以", "i"), ("已", "i"), ("亦", "i"),
    ("一个", "ig"), ("有个", "ug"), ("是一个", "sig"),
    ("有一个", "uig"), ("有一个", "uyig"), ("有一个", "uyige"),
    ("有没有", "umu"), ("有没有", "umeiu"),
    ("又有", "uu"), ("又又又", "uuu"), ("又双叒叕", "uuuu"),
    ("go", "go"), ("Golang", "golang"), ("Hugo", "hugo"), ("goto", "goto"),
    ("domain", "domain"), ("TODO", "todo"), ("Dota", "dota"), ("main", "main"),
    ("Amazon", "amazon"), ("NASA", "nasa"), ("gone", "gone"), ("Go程", "gocheng"),
    ("code", "code"), ("SOHO", "soho"),
])


def _collect_upstream_demo_phrase_pairs(paths: KBPaths) -> set[tuple[str, str]]:
    pairs: set[tuple[str, str]] = set(_UPSTREAM_FULL_PINYIN_DEMO_PAIRS)
    if paths.repos_dir.is_dir():
        for repo_cp in paths.repos_dir.glob("*/custom_phrase.txt"):
            try:
                for raw in repo_cp.read_text(encoding="utf-8", errors="replace").splitlines():
                    s = raw.strip()
                    if not s or s.startswith("#"):
                        continue
                    cols = raw.split("\t")
                    if len(cols) >= 2 and cols[0].strip() and cols[1].strip():
                        pairs.add((cols[0].strip(), cols[1].strip().lower()))
            except OSError:
                pass
    return pairs


def render_custom_phrase_double_text(paths: KBPaths, scheme: str) -> str:
    """Pure deterministic renderer for `custom_phrase_double.txt` shared by live sync & legacy SHA-256 provenance."""
    from .custom_phrase import HEADER as CUSTOM_PHRASE_HEADER

    double_hdr = CUSTOM_PHRASE_HEADER.replace("custom_phrase.txt", "custom_phrase_double.txt")
    if not paths.custom_phrase_file.is_file() or paths.custom_phrase_file.is_symlink():
        return double_hdr

    upstream_demos = _collect_upstream_demo_phrase_pairs(paths)
    try:
        src_lines = paths.custom_phrase_file.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return double_hdr

    out_lines: list[str] = [double_hdr.rstrip("\n")]
    seen_pairs: set[tuple[str, str]] = set()
    in_yaml_frontmatter = False
    for raw in src_lines:
        stripped = raw.strip()
        if stripped == "---" and len(out_lines) <= 1:
            in_yaml_frontmatter = True
            continue
        if in_yaml_frontmatter:
            if stripped == "...":
                in_yaml_frontmatter = False
            continue
        if not stripped or stripped.startswith("#"):
            continue
        parts = raw.split("\t")
        if len(parts) < 2:
            continue
        word, code = parts[0].strip(), parts[1].strip().lower()
        weight = parts[2].strip() if len(parts) >= 3 and parts[2].strip() else ""
        if not word or not code or (word, code) in upstream_demos:
            continue

        syls = _segment_full_pinyin(code)
        if syls:
            sp_codes_std = [syllable_to_shuangpin(sy, scheme, False) for sy in syls]
            if all(sp_codes_std):
                proj_std = "".join(c for c in sp_codes_std if c)
                if proj_std and (word, proj_std) not in seen_pairs:
                    seen_pairs.add((word, proj_std))
                    out_lines.append(f"{word}\t{proj_std}\t{weight}".rstrip("\t"))
        else:
            if (word, code) not in seen_pairs:
                seen_pairs.add((word, code))
                out_lines.append(f"{word}\t{code}\t{weight}".rstrip("\t"))

    return "\n".join(out_lines) + "\n"


def sync_custom_phrase_double(
    paths: KBPaths,
    scheme: str,
    allow_unmanaged_check: Any = None,
    update_manifest: bool = True,
) -> bool:
    """Project user-saved custom_phrase.txt into custom_phrase_double.txt while enforcing SHA-256 ownership across ALL callers.

    - Never overwrites a user-authored or user-modified `custom_phrase_double.txt`.
    - Uses exclusive O_CREAT|O_EXCL|O_NOFOLLOW atomic writing.
    - Refreshes `.kb-managed-files.json` SHA-256 whenever updated outside full workspace assembly.
    """
    from .paths import _get_state_mutation_lock, atomic_write_text_no_follow, ensure_real_directory_chain
    from .repos import is_managed_rime_user_file, record_managed_rime_user_file

    with _get_state_mutation_lock():
        if paths.data_dir.is_symlink():
            raise ValueError("Unsafe data_dir: symbolic links are not allowed")
        ensure_real_directory_chain(paths.data_dir, paths.rime_user_dir, create=True)
        dst = paths.rime_user_dir / "custom_phrase_double.txt"
        if dst.is_symlink():
            raise ValueError("Unsafe custom_phrase_double.txt: symbolic links are not allowed")
        if dst.exists():
            if dst.is_dir():
                raise ValueError("Expected file for custom_phrase_double.txt, found directory")
            if callable(allow_unmanaged_check):
                if not allow_unmanaged_check("custom_phrase_double.txt", dst):
                    return False
            elif not is_managed_rime_user_file(paths, "custom_phrase_double.txt"):
                return False

        rendered = render_custom_phrase_double_text(paths, scheme)
        atomic_write_text_no_follow(
            dst,
            rendered,
            user=paths.user,
            anchor_root=paths.rime_user_dir,
            skip_if_unchanged=True,
        )
        if update_manifest:
            record_managed_rime_user_file(paths, "custom_phrase_double.txt")
        return True


def synthesize_fallback_shuangpin_schema(
    base_schema_yaml: str,
    base_schema_id: str,
    target_schema_id: str,
    scheme: str,
) -> str:
    """Synthesizes a standalone Shuangpin schema YAML when an upstream repo (e.g. wanxiang) lacks double_pinyin_*.schema.yaml."""
    sc = scheme if scheme in VALID_SHUANGPIN_SCHEMES else "flypy"
    disp = SHUANGPIN_DISPLAY_NAMES[sc]
    text = re.sub(
        rf"(^\s*schema_id:\s*){re.escape(base_schema_id)}\b",
        rf"\g<1>{target_schema_id}",
        base_schema_yaml,
        count=1,
        flags=re.MULTILINE,
    )
    text = re.sub(
        r"(^\s*name:\s*).*$",
        rf"\g<1>{disp}",
        text,
        count=1,
        flags=re.MULTILINE,
    )
    text = re.sub(r"^\s*-\s*lua_filter@\*v_filter.*$\n?", "", text, flags=re.MULTILINE)
    text = re.sub(
        r"(^\s*user_dict:\s*)custom_phrase\b",
        r"\g<1>custom_phrase_double",
        text,
        flags=re.MULTILINE,
    )
    return text


def all_workspace_schema_ids(base_default_schema: str, active_schema_id: str | None = None) -> list[str]:
    """Ordered deduplicated list of all 5 workspace schemas (active first, then base + 4 Shuangpin schemas)."""
    base = (base_default_schema or "rime_ice").strip() or "rime_ice"
    ordered: list[str] = []
    for candidate in (
        (active_schema_id or "").strip(),
        base,
        *SHUANGPIN_RIME_SCHEMA_IDS.values(),
    ):
        if candidate and candidate not in ordered:
            ordered.append(candidate)
    return ordered


def are_all_shuangpin_schemas_prebuilt(paths: KBPaths, base_default_schema: str) -> bool:
    """True iff rime-user/build already contains compiled .prism.bin & .schema.yaml for base + all 4 Shuangpin schemas."""
    build_dir = paths.rime_user_dir / "build"
    default_yaml = build_dir / "default.yaml"
    if not default_yaml.is_file():
        return False
    try:
        default_text = default_yaml.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    for sid in all_workspace_schema_ids(base_default_schema):
        if sid not in default_text:
            return False
        if not (build_dir / f"{sid}.prism.bin").is_file():
            return False
        if not (build_dir / f"{sid}.schema.yaml").is_file():
            return False
    for ms_sogou_custom in ("double_pinyin_mspy.custom.yaml", "double_pinyin_sogou.custom.yaml"):
        cf = paths.rime_user_dir / ms_sogou_custom
        if cf.is_file():
            try:
                if "derive/ing$/" in cf.read_text(encoding="utf-8", errors="replace"):
                    return False
            except OSError:
                pass
    return True
