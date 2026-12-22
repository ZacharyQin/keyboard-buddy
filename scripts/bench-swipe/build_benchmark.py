#!/usr/bin/env python3
"""
Build the 4-Track Steam Deck Real-Human TPS-Warped & Ergonomic-Calibrated Swipe Benchmark Suite
under `dist-runtime/benchmarks/sd_swipe_bench_v1/`.
"""

from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path
import random
import re
import sys
import tarfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from tps_warp import (
    RealHumanSubstrokePool,
    STEAM_DECK_KEY_UNIT,
    ThinPlateSpline2D,
    apply_ergonomic_regime,
    align_stroke_to_letters,
    dedup_word_letters,
    futo_qwerty_centers,
    hws_source_centers,
    steam_deck_osk_keys,
    warp_trajectory_to_steam_deck,
)

_ASCII_WORD_RE = re.compile(r"^[a-z]{3,14}$")

# 200 Balanced Mandarin Chinese Benchmark Phrases (4 domains x 50 phrases, 2~8 chars)
ZH_BENCHMARK_200: list[tuple[str, str, str]] = [
    # --- Domain 1: games_acg (50) ---
    ("games_acg", "原神", "yuan'shen"),
    ("games_acg", "只狼", "zhi'lang"),
    ("games_acg", "鬼谷八荒", "gui'gu'ba'huang"),
    ("games_acg", "戴森球计划", "dai'sen'qiu'ji'hua"),
    ("games_acg", "黑神话悟空", "hei'shen'hua'wu'kong"),
    ("games_acg", "艾尔登法环", "ai'er'deng'fa'huan"),
    ("games_acg", "赛博朋克", "sai'bo'peng'ke"),
    ("games_acg", "博德之门", "bo'de'zhi'men"),
    ("games_acg", "星露谷物语", "xing'lu'gu'wu'yu"),
    ("games_acg", "空洞骑士", "kong'dong'qi'shi"),
    ("games_acg", "死亡搁浅", "si'wang'ge'qian"),
    ("games_acg", "巫师三狂猎", "wu'shi'san'kuang'lie"),
    ("games_acg", "荒野大镖客", "huang'ye'da'biao'ke"),
    ("games_acg", "女神异闻录", "nv'shen'yi'wen'lu"),
    ("games_acg", "生化危机", "sheng'hua'wei'ji"),
    ("games_acg", "街头霸王", "jie'tou'ba'wang"),
    ("games_acg", "鬼泣五", "gui'qi'wu"),
    ("games_acg", "黑暗之魂", "hei'an'zhi'hun"),
    ("games_acg", "血源诅咒", "xue'yuan'zu'zhou"),
    ("games_acg", "装甲核心", "zhuang'jia'he'xin"),
    ("games_acg", "八方旅人", "ba'fang'lv'ren"),
    ("games_acg", "异度神剑", "yi'du'shen'jian"),
    ("games_acg", "火焰纹章", "huo'yan'wen'zhang"),
    ("games_acg", "动物森友会", "dong'wu'sen'you'hui"),
    ("games_acg", "喷射战士", "pen'she'zhan'shi"),
    ("games_acg", "星之卡比", "xing'zhi'ka'bi"),
    ("games_acg", "最终幻想", "zui'zhong'huan'xiang"),
    ("games_acg", "勇者斗恶龙", "yong'zhe'dou'e'long"),
    ("games_acg", "如龙维新", "ru'long'wei'xin"),
    ("games_acg", "逆转裁判", "ni'zhuan'cai'pan"),
    ("games_acg", "幽灵诡计", "you'ling'gui'ji"),
    ("games_acg", "极乐迪斯科", "ji'le'di'si'ke"),
    ("games_acg", "哈迪斯", "ha'di'si"),
    ("games_acg", "杀戮尖塔", "sha'lu'jian'ta"),
    ("games_acg", "以撒的结合", "yi'sa'de'jie'he"),
    ("games_acg", "泰拉瑞亚", "tai'la'rui'ya"),
    ("games_acg", "饥荒联机版", "ji'huang'lian'ji'ban"),
    ("games_acg", "缺氧", "que'yang"),
    ("games_acg", "环世界", "huan'shi'jie"),
    ("games_acg", "文明六", "wen'ming'liu"),
    ("games_acg", "群星", "qun'xing"),
    ("games_acg", "欧陆风云", "ou'lu'feng'yun"),
    ("games_acg", "钢铁雄心", "gang'tie'xiong'xin"),
    ("games_acg", "都市天际线", "du'shi'tian'ji'xian"),
    ("games_acg", "双人成行", "shuang'ren'cheng'xing"),
    ("games_acg", "猛兽派对", "meng'shou'pai'dui"),
    ("games_acg", "绝地求生", "jue'di'qiu'sheng"),
    ("games_acg", "永劫无间", "yong'jie'wu'jian"),
    ("games_acg", "守望先锋", "shou'wang'xian'feng"),
    ("games_acg", "怪物猎人", "guai'wu'lie'ren"),
    # --- Domain 2: steam_chat (50) ---
    ("steam_chat", "联机吗", "lian'ji'ma"),
    ("steam_chat", "等我一下", "deng'wo'yi'xia"),
    ("steam_chat", "帧率稳定", "zhen'lv'wen'ding"),
    ("steam_chat", "掉线了", "diao'xian'le"),
    ("steam_chat", "存档点", "cun'dang'dian"),
    ("steam_chat", "手柄震动", "shou'bing'zhen'dong"),
    ("steam_chat", "云存档", "yun'cun'dang"),
    ("steam_chat", "创意工坊", "chuang'yi'gong'fang"),
    ("steam_chat", "打折入手", "da'zhe'ru'shou"),
    ("steam_chat", "全成就", "quan'cheng'jiu"),
    ("steam_chat", "画面设置", "hua'mian'she'zhi"),
    ("steam_chat", "开启光追", "kai'qi'guang'zhui"),
    ("steam_chat", "续航时间", "xu'hang'shi'jian"),
    ("steam_chat", "风扇噪音", "feng'shan'zao'yin"),
    ("steam_chat", "功耗限制", "gong'hao'xian'zhi"),
    ("steam_chat", "触控板", "chu'kong'ban"),
    ("steam_chat", "陀螺仪", "tuo'luo'yi"),
    ("steam_chat", "背键映射", "bei'jian'ying'she"),
    ("steam_chat", "快捷菜单", "kuai'jie'cai'dan"),
    ("steam_chat", "离线模式", "li'xian'mo'shi"),
    ("steam_chat", "下载速度", "xia'zai'su'du"),
    ("steam_chat", "更新补丁", "geng'xin'bu'ding"),
    ("steam_chat", "好友列表", "hao'you'lie'biao"),
    ("steam_chat", "语音聊天", "yu'yin'liao'tian"),
    ("steam_chat", "组队副本", "zu'dui'fu'ben"),
    ("steam_chat", "复活币", "fu'huo'bi"),
    ("steam_chat", "技能冷却", "ji'neng'leng'que"),
    ("steam_chat", "暴击伤害", "bao'ji'shang'hai"),
    ("steam_chat", "装备强化", "zhuang'bei'qiang'hua"),
    ("steam_chat", "主线任务", "zhu'xian'ren'wu"),
    ("steam_chat", "支线剧情", "zhi'xian'ju'qing"),
    ("steam_chat", "隐藏关卡", "yin'cang'guan'qia"),
    ("steam_chat", "通关攻略", "tong'guan'gong'lve"),
    ("steam_chat", "难度太高", "nan'du'tai'gao"),
    ("steam_chat", "卡关了", "ka'guan'le"),
    ("steam_chat", "再来一局", "zai'lai'yi'ju"),
    ("steam_chat", "准备好了", "zhun'bei'hao'le"),
    ("steam_chat", "集合进攻", "ji'he'jin'gong"),
    ("steam_chat", "小心背后", "xiao'xin'bei'hou"),
    ("steam_chat", "没子弹了", "mei'zi'dan'le"),
    ("steam_chat", "回血药水", "hui'xue'yao'shui"),
    ("steam_chat", "传送门", "chuan'song'men"),
    ("steam_chat", "世界地图", "shi'jie'di'tu"),
    ("steam_chat", "背包满了", "bei'bao'man'le"),
    ("steam_chat", "自动保存", "zi'dong'bao'cun"),
    ("steam_chat", "窗口全屏", "chuang'kou'quan'ping"),
    ("steam_chat", "垂直同步", "chui'zhi'tong'bu"),
    ("steam_chat", "分辨率", "fen'bian'lv"),
    ("steam_chat", "掌机模式", "zhang'ji'mo'shi"),
    ("steam_chat", "桌面模式", "zhuo'mian'mo'shi"),
    # --- Domain 3: daily_dialogue (50) ---
    ("daily_dialogue", "你好啊", "ni'hao'a"),
    ("daily_dialogue", "现在可以", "xian'zai'ke'yi"),
    ("daily_dialogue", "没问题", "mei'wen'ti"),
    ("daily_dialogue", "什么意思", "shen'me'yi'si"),
    ("daily_dialogue", "不好意思", "bu'hao'yi'si"),
    ("daily_dialogue", "我觉得可以", "wo'jue'de'ke'yi"),
    ("daily_dialogue", "稍微等一下", "shao'wei'deng'yi'xia"),
    ("daily_dialogue", "明天见", "ming'tian'jian"),
    ("daily_dialogue", "周末愉快", "zhou'mo'yu'kuai"),
    ("daily_dialogue", "辛苦了", "xin'ku'le"),
    ("daily_dialogue", "早点休息", "zao'dian'xiu'xi"),
    ("daily_dialogue", "晚上吃什么", "wan'shang'chi'shen'me"),
    ("daily_dialogue", "已经到了", "yi'jing'dao'le"),
    ("daily_dialogue", "正在路上", "zheng'zai'lu'shang"),
    ("daily_dialogue", "不用着急", "bu'yong'zhao'ji"),
    ("daily_dialogue", "非常感谢", "fei'chang'gan'xie"),
    ("daily_dialogue", "怎么回事", "zen'me'hui'shi"),
    ("daily_dialogue", "真的假的", "zhen'de'jia'de"),
    ("daily_dialogue", "太厉害了", "tai'li'hai'le"),
    ("daily_dialogue", "完全正确", "wan'quan'zheng'que"),
    ("daily_dialogue", "顺便问一下", "shun'bian'wen'yi'xia"),
    ("daily_dialogue", "发给我看看", "fa'gei'wo'kan'kan"),
    ("daily_dialogue", "天气不错", "tian'qi'bu'cuo"),
    ("daily_dialogue", "出去走走", "chu'qu'zou'zou"),
    ("daily_dialogue", "喝杯咖啡", "he'bei'ka'fei"),
    ("daily_dialogue", "今天很忙", "jin'tian'hen'mang"),
    ("daily_dialogue", "差不多了", "cha'bu'duo'le"),
    ("daily_dialogue", "保持联系", "bao'chi'lian'xi"),
    ("daily_dialogue", "注意安全", "zhu'yi'an'quan"),
    ("daily_dialogue", "生日快乐", "sheng'ri'kuai'le"),
    ("daily_dialogue", "新年快乐", "xin'nian'kuai'le"),
    ("daily_dialogue", "一路顺风", "yi'lu'shun'feng"),
    ("daily_dialogue", "欢迎光临", "huan'ying'guang'lin"),
    ("daily_dialogue", "好久不见", "hao'jiu'bu'jian"),
    ("daily_dialogue", "下次再聊", "xia'ci'zai'liao"),
    ("daily_dialogue", "帮个小忙", "bang'ge'xiao'mang"),
    ("daily_dialogue", "记不清楚", "ji'bu'qing'chu"),
    ("daily_dialogue", "没听说过", "mei'ting'shuo'guo"),
    ("daily_dialogue", "很有道理", "hen'you'dao'li"),
    ("daily_dialogue", "确实如此", "que'shi'ru'ci"),
    ("daily_dialogue", "原来如此", "yuan'lai'ru'ci"),
    ("daily_dialogue", "随便看看", "sui'bian'kan'kan"),
    ("daily_dialogue", "考虑一下", "kao'lv'yi'xia"),
    ("daily_dialogue", "决定好了", "jue'ding'hao'le"),
    ("daily_dialogue", "马上开始", "ma'shang'kai'shi"),
    ("daily_dialogue", "结束了", "jie'shu'le"),
    ("daily_dialogue", "搞定了", "gao'ding'le"),
    ("daily_dialogue", "试一试", "shi'yi'shi"),
    ("daily_dialogue", "看一看", "kan'yi'kan"),
    ("daily_dialogue", "想一想", "xiang'yi'xiang"),
    # --- Domain 4: phonetic_tech (50: nu/nv, lu/lv, uo/ou, j/q/x glides, tech & idioms) ---
    ("phonetic_tech", "人工智能", "ren'gong'zhi'neng"),
    ("phonetic_tech", "机器学习", "ji'qi'xue'xi"),
    ("phonetic_tech", "神经网络", "shen'jing'wang'luo"),
    ("phonetic_tech", "操作系统", "cao'zuo'xi'tong"),
    ("phonetic_tech", "无线网络", "wu'xian'wang'luo"),
    ("phonetic_tech", "蓝牙连接", "lan'ya'lian'jie"),
    ("phonetic_tech", "滑动输入", "hua'dong'shu'ru"),
    ("phonetic_tech", "屏幕键盘", "ping'mu'jian'pan"),
    ("phonetic_tech", "语音识别", "yu'yin'shi'bie"),
    ("phonetic_tech", "开源软件", "kai'yuan'ruan'jian"),
    ("phonetic_tech", "火影忍者", "huo'ying'ren'zhe"),
    ("phonetic_tech", "猎天使魔女", "lie'tian'shi'mo'nv"),
    ("phonetic_tech", "弹丸论破", "dan'wan'lun'po"),
    ("phonetic_tech", "使命召唤", "shi'ming'zhao'huan"),
    ("phonetic_tech", "狗不理包子", "gou'bu'li'bao'zi"),
    ("phonetic_tech", "疾风传", "ji'feng'zhuan"),
    ("phonetic_tech", "努力工作", "nu'li'gong'zuo"),
    ("phonetic_tech", "女巫森林", "nv'wu'sen'lin"),
    ("phonetic_tech", "绿色植物", "lv'se'zhi'wu"),
    ("phonetic_tech", "路途遥远", "lu'tu'yao'yuan"),
    ("phonetic_tech", "攻略指南", "gong'lve'zhi'nan"),
    ("phonetic_tech", "虐心剧情", "nve'xin'ju'qing"),
    ("phonetic_tech", "西安旅游", "xi'an'lv'you"),
    ("phonetic_tech", "现在出发", "xian'zai'chu'fa"),
    ("phonetic_tech", "方案设计", "fang'an'she'ji"),
    ("phonetic_tech", "反感态度", "fan'gan'tai'du"),
    ("phonetic_tech", "双管齐下", "shuang'guan'qi'xia"),
    ("phonetic_tech", "庄严肃穆", "zhuang'yan'su'mu"),
    ("phonetic_tech", "川流不息", "chuan'liu'bu'xi"),
    ("phonetic_tech", "欢天喜地", "huan'tian'xi'di"),
    ("phonetic_tech", "光明正大", "guang'ming'zheng'da"),
    ("phonetic_tech", "千军万马", "qian'jun'wan'ma"),
    ("phonetic_tech", "想方设法", "xiang'fang'she'fa"),
    ("phonetic_tech", "交头接耳", "jiao'tou'jie'er"),
    ("phonetic_tech", "巧妙绝伦", "qiao'miao'jue'lun"),
    ("phonetic_tech", "小心翼翼", "xiao'xin'yi'yi"),
    ("phonetic_tech", "水落石出", "shui'luo'shi'chu"),
    ("phonetic_tech", "硕果累累", "shuo'guo'lei'lei"),
    ("phonetic_tech", "左右逢源", "zuo'you'feng'yuan"),
    ("phonetic_tech", "茁壮成长", "zhuo'zhuang'cheng'zhang"),
    ("phonetic_tech", "错综复杂", "cuo'zong'fu'za"),
    ("phonetic_tech", "绰绰有余", "chuo'chuo'you'yu"),
    ("phonetic_tech", "脱颖而出", "tuo'ying'er'chu"),
    ("phonetic_tech", "咄咄逼人", "duo'duo'bi'ren"),
    ("phonetic_tech", "络绎不绝", "luo'yi'bu'jue"),
    ("phonetic_tech", "诺言兑现", "nuo'yan'dui'xian"),
    ("phonetic_tech", "扩音设备", "kuo'yin'she'bei"),
    ("phonetic_tech", "豁然开朗", "huo'ran'kai'lang"),
    ("phonetic_tech", "弱肉强食", "ruo'rou'qiang'shi"),
    ("phonetic_tech", "塞尔达传说", "sai'er'da'chuan'shuo"),
]

SD_REAL_CLEAN_14 = [
    (1, "你好", "ni'hao"),
    (3, "你好", "ni'hao"),
    (5, "怪物猎人", "guai'wu'lie'ren"),
    (6, "你好啊", "ni'hao'a"),
    (14, "猎天使魔女", "lie'tian'shi'mo'nv"),
    (19, "守望先锋", "shou'wang'xian'feng"),
    (20, "你好啊", "ni'hao'a"),
    (24, "狗不理包子", "gou'bu'li'bao'zi"),
    (25, "使命召唤", "shi'ming'zhao'huan"),
    (27, "火影忍者", "huo'ying'ren'zhe"),
    (28, "疾风传", "ji'feng'zhuan"),
    (33, "第六", "di'liu"),
    (34, "地漏", "di'lou"),
    (36, "怪物猎人", "guai'wu'lie'ren"),
]

SD_REAL_SLOPPY_10 = [
    (4, "守望先锋", "shou'wang'xian'feng"),
    (10, "弹丸论破", "dan'wan'lun'po"),
    (11, "弹丸论破", "dan'wan'lun'po"),
    (12, "弹丸论破", "dan'wan'lun'po"),
    (15, "黑手党", "hei'shou'dang"),
    (26, "火影忍者", "huo'ying'ren'zhe"),
    (29, "火影", "huo'ying"),
    (31, "火影", "huo'ying"),
    (32, "火影", "huo'ying"),
    (35, "怪物猎人", "guai'wu'lie'ren"),
]


def load_en_lexicon_words(repo_root: Path) -> set[str]:
    tar_p = repo_root / "dist-runtime" / "swipe-en-lexicon-v1.tar.gz"
    words: set[str] = set()
    if not tar_p.is_file():
        return words
    with tarfile.open(tar_p, "r:gz") as tf:
        for member in tf.getmembers():
            if member.isfile() and (member.name.endswith(".txt") or member.name.endswith(".tsv") or member.name.endswith(".json")):
                f = tf.extractfile(member)
                if f is None:
                    continue
                text = f.read().decode("utf-8", errors="ignore")
                if member.name.endswith(".json"):
                    try:
                        obj = json.loads(text)
                        entries = obj.get("words") or obj.get("entries") or []
                        for item in entries:
                            w = str(item[0] if isinstance(item, list) else item.get("word", "")).strip().lower()
                            if w.isalpha():
                                words.add(w)
                    except Exception:
                        pass
                else:
                    for ln in text.splitlines():
                        parts = ln.strip().split()
                        if parts and parts[0].isalpha():
                            words.add(parts[0].lower())
    return words


def load_hws_metadata(meta_tsv: Path) -> dict[str, dict[str, str]]:
    if not meta_tsv.is_file():
        return {}
    out: dict[str, dict[str, str]] = {}
    with meta_tsv.open("r", encoding="utf-8", errors="replace") as f:
        reader = csv.DictReader(f, delimiter="\t")
        for row in reader:
            uid = str(row.get("uid") or "").strip()
            if uid:
                out[uid] = row
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--bench-root",
        type=Path,
        default=REPO_ROOT / "dist-runtime" / "benchmarks",
        help="Root directory containing raw_hws/, raw_futo_test/, and output sd_swipe_bench_v1/",
    )
    parser.add_argument("--seed", type=int, default=20261223)
    args = parser.parse_args()

    t_start = time.time()
    rng = random.Random(args.seed)
    bench_root: Path = args.bench_root
    out_dir = bench_root / "sd_swipe_bench_v1"
    out_dir.mkdir(parents=True, exist_ok=True)

    sd_keys, sd_centers = steam_deck_osk_keys(STEAM_DECK_KEY_UNIT)
    en_vocab = load_en_lexicon_words(REPO_ROOT)
    print(f"[Init] Steam Deck 26-key OSK ready (unit={STEAM_DECK_KEY_UNIT}px); English 10k lexicon words={len(en_vocab)}", flush=True)

    # 1. Parse How We Swipe (MobileHCI 2021) swipelogs.zip -> build Track 1 (500 stratified EN swipes) + SubstrokePool
    hws_zip = bench_root / "raw_hws" / "swipelogs.zip"
    hws_meta = load_hws_metadata(bench_root / "raw_hws" / "metadata.tsv")
    tps_cache: dict[tuple[float, float], ThinPlateSpline2D] = {}

    def get_hws_tps(kw: float, kh: float) -> ThinPlateSpline2D:
        key = (round(kw, 1), round(kh, 1))
        cached = tps_cache.get(key)
        if cached is None:
            cached = ThinPlateSpline2D(hws_source_centers(kw, kh), sd_centers)
            tps_cache[key] = cached
        return cached

    pool = RealHumanSubstrokePool(sd_centers, STEAM_DECK_KEY_UNIT)
    hws_buckets: dict[str, list[dict]] = {"short": [], "medium": [], "long": []}
    n_hws_parsed = 0
    n_pool_aligned = 0

    if not hws_zip.is_file():
        raise FileNotFoundError(f"Missing How We Swipe archive at {hws_zip}")

    with zipfile.ZipFile(hws_zip) as zf:
        log_names = sorted(n for n in zf.namelist() if n.endswith(".log"))
        rng.shuffle(log_names)
        for log_name in log_names:
            uid = Path(log_name).stem
            u_meta = hws_meta.get(uid, {})
            lines = zf.read(log_name).decode("utf-8", errors="ignore").splitlines()[1:]
            cur: list[list[str]] = []
            per_user_kept = 0
            for ln in lines:
                parts = ln.split()
                if len(parts) < 12:
                    continue
                ev = parts[4]
                if ev == "touchstart":
                    cur = [parts]
                elif ev == "touchmove" and cur:
                    cur.append(parts)
                elif ev == "touchend" and cur:
                    cur.append(parts)
                    word = cur[0][10].strip().lower()
                    is_err = cur[0][11]
                    try:
                        kw = float(cur[0][2])
                        kh = float(cur[0][3])
                    except ValueError:
                        cur = []
                        continue
                    if (
                        is_err == "0"
                        and len(cur) >= 6
                        and _ASCII_WORD_RE.match(word)
                        and kw >= 160.0
                        and kh >= 90.0
                    ):
                        raw_xyt = []
                        ok_pts = True
                        for p in cur:
                            try:
                                px, py, pt = float(p[5]), float(p[6]), float(p[1])
                            except ValueError:
                                ok_pts = False
                                break
                            if not (-0.1 * kw <= px <= 1.1 * kw and -0.1 * kh <= py <= 1.1 * kh):
                                ok_pts = False
                                break
                            raw_xyt.append((px, py, pt))
                        if ok_pts and (raw_xyt[-1][2] - raw_xyt[0][2]) >= 40.0:
                            tps = get_hws_tps(kw, kh)
                            warped = warp_trajectory_to_steam_deck(raw_xyt, tps)
                            if len(warped) >= 5:
                                n_hws_parsed += 1
                                if n_pool_aligned < 18000:
                                    added = pool.add_aligned_word(warped, word, max_per_ngram=32, max_miss_keys=0.92)
                                    if added > 0:
                                        n_pool_aligned += 1
                                # Collect clean candidate for English Track 1 (in 10k lexicon, endpoint sanity <= 1.25 keys)
                                if (not en_vocab or word in en_vocab) and per_user_kept < 3:
                                    dedup = dedup_word_letters(word)
                                    if align_stroke_to_letters(warped, dedup, sd_centers, 1.18 * STEAM_DECK_KEY_UNIT) is not None:
                                        b_name = "short" if len(word) <= 4 else ("medium" if len(word) <= 6 else "long")
                                        if len(hws_buckets[b_name]) < 400:
                                            hws_buckets[b_name].append({
                                                "word": word,
                                                "uid": uid,
                                                "src_keyb": [kw, kh],
                                                "swipe_finger": u_meta.get("swipe_finger", "unknown"),
                                                "swipe_hand": u_meta.get("swipe_hand", "unknown"),
                                                "familiarity": u_meta.get("familiarity", "unknown"),
                                                "points_clean_tps": warped,
                                            })
                                            per_user_kept += 1
                    cur = []
            if (
                n_pool_aligned >= 16000
                and len(hws_buckets["short"]) >= 220
                and len(hws_buckets["medium"]) >= 220
                and len(hws_buckets["long"]) >= 160
            ):
                break

    print(
        f"[HWS] Parsed={n_hws_parsed:,} aligned_for_pool={n_pool_aligned:,} "
        f"unique_ngrams={len(pool.by_ngram):,} ({time.time() - t_start:.1f}s)",
        flush=True,
    )

    # Sample exact 500 stratified HWS English swipes (170 short, 190 medium, 140 long)
    en_hws_500: list[dict] = []
    for b_name, quota in (("short", 170), ("medium", 190), ("long", 140)):
        cand_list = hws_buckets[b_name]
        rng.shuffle(cand_list)
        for item in cand_list[:quota]:
            pts_clean = item["points_clean_tps"]
            en_hws_500.append({
                "id": f"hws_en_{len(en_hws_500):04d}",
                "track": "en_hws_real_500",
                "language": "en",
                "length_bucket": b_name,
                "word": item["word"],
                "uid": item["uid"],
                "src_keyb": item["src_keyb"],
                "swipe_finger": item["swipe_finger"],
                "swipe_hand": item["swipe_hand"],
                "familiarity": item["familiarity"],
                "points_clean_tps": pts_clean,
                "points_deck_natural": apply_ergonomic_regime(pts_clean, "deck_natural", rng, sd_centers),
                "points_deck_extreme": apply_ergonomic_regime(pts_clean, "deck_extreme", rng, sd_centers),
            })

    (out_dir / "en_hws_real_500.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in en_hws_500) + "\n",
        encoding="utf-8",
    )

    # 2. Build Track 2: 300 Held-Out FUTO test.jsonl swipes mapped via 26-key TPS
    futo_test_p = bench_root / "raw_futo_test" / "test_12mb.jsonl"
    futo_qwerty_p = bench_root / "raw_futo_test" / "qwerty.json"
    en_futo_300: list[dict] = []
    if futo_test_p.is_file():
        futo_tps = ThinPlateSpline2D(futo_qwerty_centers(futo_qwerty_p), sd_centers)
        raw_bytes = futo_test_p.read_bytes()
        nl = raw_bytes.rfind(b"\n")
        if nl > 0:
            raw_bytes = raw_bytes[:nl]
        f_lines = raw_bytes.decode("utf-8", errors="ignore").splitlines()
        rng.shuffle(f_lines)
        for ln in f_lines:
            if len(en_futo_300) >= 300:
                break
            try:
                obj = json.loads(ln)
            except Exception:
                continue
            w = str(obj.get("word") or "").strip().lower()
            data = obj.get("data")
            if not _ASCII_WORD_RE.match(w) or (en_vocab and w not in en_vocab):
                continue
            if not isinstance(data, list) or len(data) < 6:
                continue
            raw_xyt = [(float(pt["x"]), float(pt["y"]), float(pt["t"])) for pt in data]
            warped = warp_trajectory_to_steam_deck(raw_xyt, futo_tps)
            dedup = dedup_word_letters(w)
            if align_stroke_to_letters(warped, dedup, sd_centers, 1.15 * STEAM_DECK_KEY_UNIT) is None:
                continue
            en_futo_300.append({
                "id": f"futo_test_en_{len(en_futo_300):04d}",
                "track": "en_futo_heldout_300",
                "language": "en",
                "word": w,
                "src_canvas": [obj.get("canvas_width"), obj.get("canvas_height")],
                "orientation": obj.get("orientation", ""),
                "points_clean_tps": warped,
                "points_deck_natural": apply_ergonomic_regime(warped, "deck_natural", rng, sd_centers),
            })

    (out_dir / "en_futo_heldout_300.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in en_futo_300) + "\n",
        encoding="utf-8",
    )

    # 3. Build Track 3: 200 Balanced Chinese Phrases spliced from Real-Human How-We-Swipe Substrokes
    assert len(ZH_BENCHMARK_200) == 200, f"Expected 200 Chinese phrases, got {len(ZH_BENCHMARK_200)}"
    zh_spliced_200: list[dict] = []
    agg_prov = {"human_4gram": 0, "human_3gram": 0, "human_2gram": 0, "fallback_2gram": 0}

    for idx, (domain, hanzi, skeleton) in enumerate(ZH_BENCHMARK_200):
        letters = skeleton.replace("'", "")
        pts_clean, prov = pool.splice_letter_sequence(letters, rng)
        for k_p, v_p in prov.items():
            if k_p in agg_prov:
                agg_prov[k_p] += v_p
        zh_spliced_200.append({
            "id": f"zh_hws_spliced_{idx:04d}",
            "track": "zh_hws_spliced_200",
            "language": "pinyin",
            "domain": domain,
            "word": hanzi,
            "pinyin": skeleton,
            "n_syllables": len([x for x in skeleton.split("'") if x]),
            "substroke_provenance": prov,
            "points_clean_tps": pts_clean,
            "points_deck_natural": apply_ergonomic_regime(pts_clean, "deck_natural", rng, sd_centers),
            "points_deck_extreme": apply_ergonomic_regime(pts_clean, "deck_extreme", rng, sd_centers),
        })

    (out_dir / "zh_hws_spliced_200.jsonl").write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in zh_spliced_200) + "\n",
        encoding="utf-8",
    )

    # 4. Build Track 4 (Optional local golden set): 24 Real Steam Deck Hardware Traces
    sd_raw_p = bench_root / "raw_sd_golden" / "swipe-traces-v1.jsonl"
    n_sd_golden = 0
    if sd_raw_p.is_file():
        raw_rows = [json.loads(x) for x in sd_raw_p.read_text(encoding="utf-8").splitlines() if x.strip()]
        sd_golden: list[dict] = []
        for subset_name, pairs in (("clean_14", SD_REAL_CLEAN_14), ("sloppy_10", SD_REAL_SLOPPY_10)):
            for tr_idx, hanzi, sk in pairs:
                if tr_idx >= len(raw_rows):
                    continue
                r = raw_rows[tr_idx]
                unit = float(r.get("key_unit") or STEAM_DECK_KEY_UNIT)
                kc = r["key_cxcyrxry"]
                row_keys = [
                    {
                        "key": chr(97 + i),
                        "x": round((float(kc[i][0]) - float(kc[i][2])) * unit, 4),
                        "y": round((float(kc[i][1]) - float(kc[i][3])) * unit, 4),
                        "width": round(2.0 * float(kc[i][2]) * unit, 4),
                        "height": round(2.0 * float(kc[i][3]) * unit, 4),
                    }
                    for i in range(26)
                ]
                pts = [
                    {
                        "x": round(float(pt["x"]) * unit, 3),
                        "y": round(float(pt["y"]) * unit, 3),
                        "t": float(pt["t"]),
                        "seg": int(pt.get("seg", 0)),
                    }
                    for pt in r["points"]
                ]
                sd_golden.append({
                    "id": f"sd_hw_{subset_name}_{tr_idx:02d}",
                    "track": "zh_sd_hardware_golden_24",
                    "subset": subset_name,
                    "trace_index": tr_idx,
                    "language": "pinyin",
                    "word": hanzi,
                    "pinyin": sk,
                    "keys": row_keys,
                    "points": pts,
                })
        n_sd_golden = len(sd_golden)
        (out_dir / "zh_sd_hardware_golden_24.jsonl").write_text(
            "\n".join(json.dumps(r, ensure_ascii=False) for r in sd_golden) + "\n",
            encoding="utf-8",
        )

    tot_transitions = (
        3 * agg_prov["human_4gram"]
        + 2 * agg_prov["human_3gram"]
        + 1 * agg_prov["human_2gram"]
        + 1 * agg_prov["fallback_2gram"]
    )
    real_human_cov = 100.0 * (tot_transitions - agg_prov["fallback_2gram"]) / max(1, tot_transitions)

    manifest = {
        "benchmarkVersion": "sd-swipe-bench-v1",
        "seed": args.seed,
        "steamDeckKeyUnitPx": STEAM_DECK_KEY_UNIT,
        "steamDeckKeys": sd_keys,
        "sources": {
            "how_we_swipe": "Leiva et al., MobileHCI 2021 (https://osf.io/sj67f/) — 100% unseen in SwipeCtcTcnNet training",
            "futo_swipe_test": "futo-org/swipe.futo.org held-out test.jsonl (MIT License)",
            "sd_hardware_golden": "Local Steam Deck native OSK recorded user traces (git-ignored)",
        },
        "tracks": {
            "en_hws_real_500": len(en_hws_500),
            "en_futo_heldout_300": len(en_futo_300),
            "zh_hws_spliced_200": len(zh_spliced_200),
            "zh_sd_hardware_golden_24": n_sd_golden,
        },
        "zhSubstrokeProvenance": {
            "counts": agg_prov,
            "realHumanLetterTransitionCoveragePct": round(real_human_cov, 2),
            "uniqueRealHumanNgramsIndexed": len(pool.by_ngram),
        },
    }
    (out_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[Done] Built sd_swipe_bench_v1 in {time.time() - t_start:.1f}s -> {out_dir}", flush=True)
    print(json.dumps(manifest["tracks"], indent=2), flush=True)
    print(json.dumps(manifest["zhSubstrokeProvenance"], indent=2), flush=True)


if __name__ == "__main__":
    main()
