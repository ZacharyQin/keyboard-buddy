"""Build and cache a compact pinyin swipe spelling lexicon."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
from typing import Any

from .paths import KBPaths, atomic_write_json, load_state


_CODE_RE = re.compile(r"^[a-z]{2,24}$")

# A small offline fallback keeps swipe input useful before a full Rime dictionary
# is installed.  Weights are intentionally modest so user dictionaries win.
_BASELINE_WORDS = (
    "a ai an ang ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu ca cai can cang cao ce cen ceng cha chai chan chang chao che chen cheng chi chong chou chu chua chuai chuan chuang chui chun chuo ci cong cou cu cuan cui cun cuo da dai dan dang dao de dei deng di dia dian diao die ding diu dong dou du duan dui dun duo e en er fa fan fang fei fen feng fo fou fu ga gai gan gang gao ge gei gen geng gong gou gu gua guai guan guang gui gun guo ha hai han hang hao he hei hen heng hong hou hu hua huai huan huang hui hun huo ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue jun ka kai kan kang kao ke ken keng kong kou ku kua kuai kuan kuang kui kun kuo la lai lan lang lao le lei leng li lia lian liang liao lie lin ling liu long lou lu lü lue ma mai man mang mao me mei men meng mi mian miao mie min ming mo mou mu na nai nan nang nao ne nei nen neng ni nian niang niao nie nin ning ni niu nong nou nu nü nuo o ou pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pou pu qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun ran rang rao re ren reng ri rong rou ru rua ruan rui run ruo sa sai san sang sao se sen seng sha shai shan shang shao she shei shen sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo ta tai tan tang tao te teng ti tian tiao tie ting tong tou tu tuan tui tun tuo wa wai wan wang wei wen weng wo wu xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun za zai zan zang zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhen zheng zhi zhong zhou zhu zhua zhuai zhuan zhuang zhui zhun zhuo zi zong zou zu zuan zui zun zuo"
    .split()
)
_BASELINE_PHRASES = (
    "你好 谢谢 再见 中国 中文 中文输入法 键盘 手机 电脑 游戏 Steam 用户 设置 开始 取消 确定 返回 搜索 输入 输出 选择 删除 保存 完成 现在 今天 明天 昨天 时间 日期 天气 朋友 家人 工作 学习 生活 世界 人民 国家 北京 上海 深圳 香港 广州 成都 杭州 重庆 西安 武汉 南京 重要 问题 方法 结果 原因 需要 可以 不能 已经 还有 这个 那个 什么 为什么 怎么 哪里 多少 真的 不是 是的 我们 你们 他们 自己 一起 继续 重新 进入 退出 打开 关闭 上下 左右 快速 慢慢 方便 简单 复杂 好的 明白 知道 喜欢 需要帮助 赛博 对账 机器学习 人工智能"
    .split()
)


def _baseline() -> dict[str, int]:
    entries: dict[str, int] = {}
    for index, spelling in enumerate(_BASELINE_WORDS):
        if _CODE_RE.fullmatch(spelling):
            entries[spelling] = max(entries.get(spelling, 0), 1000 - min(index, 900))
    # Baseline phrases use their common pinyin spellings.  A few conventional
    # spellings are enough to make the fallback useful without shipping a large
    # dictionary in the plugin archive.
    phrases = {
        "你好": ("nihao", 2400), "谢谢": ("xiexie", 2350), "再见": ("zaijian", 2300),
        "中国": ("zhongguo", 2200), "中文": ("zhongwen", 2180), "输入法": ("shurufa", 2160),
        "键盘": ("jianpan", 2100), "电脑": ("diannao", 2050), "游戏": ("youxi", 2000),
        "用户": ("yonghu", 1950), "设置": ("shezhi", 1900), "开始": ("kaishi", 1850),
        "取消": ("quxiao", 1800), "确定": ("queding", 1750), "搜索": ("sousuo", 1700),
        "今天": ("jintian", 1650), "明天": ("mingtian", 1600), "朋友": ("pengyou", 1550),
        "工作": ("gongzuo", 1500), "学习": ("xuexi", 1450), "生活": ("shenghuo", 1400),
        "人工智能": ("rengongzhineng", 100), "机器学习": ("jiqixuexi", 100),
    }
    for spelling, weight in phrases.values():
        entries[spelling] = max(entries.get(spelling, 0), weight)
    return entries


def _safe_files(paths: KBPaths) -> list[Path]:
    roots = [paths.rime_user_dir, paths.repos_dir]
    result: list[Path] = []
    seen: set[Path] = set()
    for root in roots:
        if not root.is_dir() or root.is_symlink():
            continue
        base = root.resolve()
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
                    result.append(resolved)
    return sorted(result, key=lambda path: path.as_posix())


def _parse_file(path: Path, entries: dict[str, int]) -> None:
    is_custom = path.name == "custom_phrase.txt"
    yaml_body = is_custom
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return
    for raw in lines:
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
        code = parts[1].strip().lower().replace(" ", "").replace("'", "")
        if not _CODE_RE.fullmatch(code):
            continue
        try:
            weight = int(parts[2].strip()) if len(parts) >= 3 else 1000
        except ValueError:
            weight = 1000
        if is_custom:
            weight = max(weight, 500000)
        entries[code] = max(entries.get(code, 0), weight)


def _custom_phrase_mtime(paths: KBPaths) -> int:
    try:
        return paths.custom_phrase_file.stat().st_mtime_ns
    except OSError:
        return 0


def get_pinyin_swipe_entries(paths: KBPaths, max_entries: int = 12000) -> tuple[str, list[list[Any]]]:
    """Return `(version, entries)` and use a state-aware on-disk cache."""
    state = load_state(paths)
    key = {
        "activeRepoId": state.get("activeRepoId"),
        "enabledAddons": sorted(str(item) for item in (state.get("enabledAddons") or [])),
        "reloadEpoch": int(state.get("reloadEpoch") or 0),
        "customPhraseMtimeNs": _custom_phrase_mtime(paths),
    }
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
    for path in _safe_files(paths):
        _parse_file(path, merged)
    ordered = sorted(merged.items(), key=lambda item: (-item[1], item[0]))[:limit]
    entries: list[list[Any]] = [[spelling, int(weight)] for spelling, weight in ordered]
    version = "pinyin-swipe-r1"
    try:
        atomic_write_json(cache, {"key": key, "version": version, "entries": entries}, paths.user)
    except OSError:
        pass
    return version, entries


__all__ = ["get_pinyin_swipe_entries"]
