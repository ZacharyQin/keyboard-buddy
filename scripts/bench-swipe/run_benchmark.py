#!/usr/bin/env python3
"""
Evaluate Keyboard Buddy swipe decoders on the 4-Track Steam Deck Real-Human TPS-Warped
& Ergonomic-Calibrated Swipe Benchmark Suite (`sd_swipe_bench_v1`).
"""

from __future__ import annotations

import argparse
import collections
import json
from pathlib import Path
import sys
import tempfile
import time
from typing import Any

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
sys.path.insert(0, str(REPO_ROOT / "ibus"))

import engine as ibus_engine
from keyboard_buddy.bundles import load_english_swipe_lexicon
from keyboard_buddy.paths import KBPaths
from keyboard_buddy.rime_api import RimeLibrary
from keyboard_buddy.swipe_decoder import KinematicStrokeEncoder, OptionalNativeSoCtcEncoder, SwipeDecoder
from keyboard_buddy.swipe_lexicon import get_pinyin_phrase_skeletons


def _percentile(vals: list[float], q: float) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, max(0, int(round(q * (len(s) - 1)))))
    return s[idx]


def _load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def build_decoder(paths: KBPaths, mode: str) -> SwipeDecoder:
    if mode == "kinematic":
        dec = SwipeDecoder(encoder=KinematicStrokeEncoder())
    else:
        so_p = paths.bundles_dir / "swipe-ctc-encoder" / "libkb_swipe_ctc.so"
        if not so_p.is_file():
            so_p = REPO_ROOT / "dist-runtime" / "swipe-ctc-encoder" / "libkb_swipe_ctc.so"
        enc = OptionalNativeSoCtcEncoder(so_p, fallback=KinematicStrokeEncoder())
        if not enc.available:
            raise RuntimeError(f"Native CTC shared library not available at {so_p}")
        dec = SwipeDecoder(encoder=enc)

    ver_en, entries_en = load_english_swipe_lexicon(paths)
    if entries_en:
        dec.set_english_lexicon(ver_en or "v1", entries_en)

    if not (dec.has_native_ptrie and dec.set_mandarin_dict_sources(paths)):
        ver_zh, phrases_zh, bigrams_zh = get_pinyin_phrase_skeletons(paths)
        dec.set_mandarin_lexicon(ver_zh, phrases_zh, bigrams_zh)
    return dec


def evaluate_english_track(
    dec: SwipeDecoder,
    rows: list[dict[str, Any]],
    sd_keys: list[dict[str, Any]],
    pts_field: str,
) -> dict[str, Any]:
    top1, page0, top8, tot = 0, 0, 0, 0
    by_bucket: dict[str, list[int]] = collections.defaultdict(lambda: [0, 0])
    lats: list[float] = []

    for r in rows:
        pts = r.get(pts_field)
        if not pts:
            continue
        target = str(r["word"]).lower()
        t0 = time.perf_counter()
        cands = dec.decode_english({"mode": "touch", "points": {"touch": pts}}, sd_keys, top_k=8)
        lats.append((time.perf_counter() - t0) * 1000.0)
        words = [c.text.lower() for c in cands]
        hit1 = int(bool(words and words[0] == target))
        hit5 = int(target in words[:5])
        hit8 = int(target in words[:8])
        top1 += hit1
        page0 += hit5
        top8 += hit8
        tot += 1
        b = r.get("length_bucket")
        if b:
            by_bucket[b][0] += hit5
            by_bucket[b][1] += 1

    denom = max(1, tot)
    return {
        "count": tot,
        "top1Pct": round(100.0 * top1 / denom, 2),
        "page0Top5Pct": round(100.0 * page0 / denom, 2),
        "top8Pct": round(100.0 * top8 / denom, 2),
        "top1": top1,
        "page0Top5": page0,
        "byLengthPage0Pct": {
            k: round(100.0 * v[0] / max(1, v[1]), 1) for k, v in sorted(by_bucket.items())
        },
        "avgMs": round(sum(lats) / max(1, len(lats)), 2),
        "p95Ms": round(_percentile(lats, 0.95), 2),
    }


def evaluate_chinese_track(
    dec: SwipeDecoder,
    rime: RimeLibrary | None,
    sid: int,
    rows: list[dict[str, Any]],
    default_keys: list[dict[str, Any]],
    pts_field: str,
) -> dict[str, Any]:
    py_top1, py_top6, hz_slot1, hz_page0, tot = 0, 0, 0, 0, 0
    by_group: dict[str, list[int]] = collections.defaultdict(lambda: [0, 0, 0])  # [slot1, page0, total]
    lats: list[float] = []

    for r in rows:
        pts = r.get(pts_field)
        if not pts:
            continue
        keys = r.get("keys") or default_keys
        target_hz = str(r["word"])
        target_py = str(r["pinyin"]).lower().strip("'")
        grp = str(r.get("domain") or r.get("subset") or "all")

        t0 = time.perf_counter()
        py_paths = dec.decode_pinyin({"mode": "touch", "points": {"touch": pts}}, keys, top_k=6)
        cands_hz: list[str] = []
        if rime is not None and py_paths:
            rr = ibus_engine.rerank_pinyin_paths_with_rime(
                rime, sid, py_paths, known_phrase_fn=dec.is_known_phrase
            )
            if rr is not None:
                cands_hz = list(rr.override_page0[:5])
        lats.append((time.perf_counter() - t0) * 1000.0)

        py_texts = [p.text.lower().strip("'") for p in py_paths]
        if py_texts and py_texts[0] == target_py:
            py_top1 += 1
        if target_py in py_texts:
            py_top6 += 1

        s1 = int(bool(cands_hz and cands_hz[0] == target_hz))
        p0 = int(target_hz in cands_hz[:5])
        hz_slot1 += s1
        hz_page0 += p0
        tot += 1
        by_group[grp][0] += s1
        by_group[grp][1] += p0
        by_group[grp][2] += 1

    denom = max(1, tot)
    return {
        "count": tot,
        "pinyinTop1Pct": round(100.0 * py_top1 / denom, 2),
        "pinyinTop6Pct": round(100.0 * py_top6 / denom, 2),
        "slot1Pct": round(100.0 * hz_slot1 / denom, 2) if rime is not None else None,
        "page0Top5Pct": round(100.0 * hz_page0 / denom, 2) if rime is not None else None,
        "slot1": hz_slot1 if rime is not None else None,
        "page0Top5": hz_page0 if rime is not None else None,
        "byGroup": {
            k: {
                "count": v[2],
                "slot1Pct": round(100.0 * v[0] / max(1, v[2]), 1),
                "page0Top5Pct": round(100.0 * v[1] / max(1, v[2]), 1),
            }
            for k, v in sorted(by_group.items())
        },
        "avgMs": round(sum(lats) / max(1, len(lats)), 2),
        "p95Ms": round(_percentile(lats, 0.95), 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--bench-dir",
        type=Path,
        default=REPO_ROOT / "dist-runtime" / "benchmarks" / "sd_swipe_bench_v1",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=REPO_ROOT / "dist-runtime" / "benchmarks" / "kb_data_env",
        help="KBPaths data_dir containing runtime/librime.so, rime-user/, and bundles/",
    )
    parser.add_argument(
        "--compare-kinematic",
        action="store_true",
        help="Also run pure-Python Scheme C KinematicStrokeEncoder side-by-side",
    )
    args = parser.parse_args()

    bench_dir: Path = args.bench_dir
    manifest = json.loads((bench_dir / "manifest.json").read_text(encoding="utf-8"))
    sd_keys = manifest["steamDeckKeys"]

    data_dir = args.data_dir if args.data_dir.is_dir() else None
    paths = KBPaths.resolve(data_dir)

    rime: RimeLibrary | None = None
    sid = 0
    tmp_rime_obj = None
    if paths.librime_so.is_file() and paths.rime_user_dir.is_dir():
        tmp_rime_obj = tempfile.TemporaryDirectory(prefix="kb_bench_rime_")
        tmp_user_dir = Path(tmp_rime_obj.name)
        for item in paths.rime_user_dir.iterdir():
            if item.name.endswith(".userdb") or item.name in ("installation.yaml", "user.yaml"):
                continue
            (tmp_user_dir / item.name).symlink_to(item)
        rime = RimeLibrary(paths.librime_so)
        rime.initialize(shared_data_dir=paths.shared_data_dir, user_data_dir=tmp_user_dir)
        sid = rime.create_session()
        rime.select_schema(sid, "rime_ice")

    en_hws = _load_jsonl(bench_dir / "en_hws_real_500.jsonl")
    en_futo = _load_jsonl(bench_dir / "en_futo_heldout_300.jsonl")
    zh_spliced = _load_jsonl(bench_dir / "zh_hws_spliced_200.jsonl")
    zh_hw = _load_jsonl(bench_dir / "zh_sd_hardware_golden_24.jsonl")

    modes = ["ctc_v4"] + (["kinematic"] if args.compare_kinematic else [])
    report: dict[str, Any] = {
        "benchmarkVersion": manifest["benchmarkVersion"],
        "zhSubstrokeProvenance": manifest["zhSubstrokeProvenance"],
        "results": {},
    }

    for mode in modes:
        print(f"\n================ Decoder: {mode} ================", flush=True)
        dec = build_decoder(paths, mode)
        m_res: dict[str, Any] = {}

        for reg_name, field in (
            ("clean_tps", "points_clean_tps"),
            ("deck_natural", "points_deck_natural"),
            ("deck_extreme", "points_deck_extreme"),
        ):
            r_en = evaluate_english_track(dec, en_hws, sd_keys, field)
            m_res[f"en_hws_500_{reg_name}"] = r_en
            print(
                f"  [EN How-We-Swipe 500 | {reg_name:12s}] "
                f"Top-1={r_en['top1Pct']:5.1f}% | Page-0(Top5)={r_en['page0Top5Pct']:5.1f}% | "
                f"Top-8={r_en['top8Pct']:5.1f}% | avg={r_en['avgMs']:.1f}ms p95={r_en['p95Ms']:.1f}ms",
                flush=True,
            )

        for reg_name, field in (("clean_tps", "points_clean_tps"), ("deck_natural", "points_deck_natural")):
            r_ft = evaluate_english_track(dec, en_futo, sd_keys, field)
            m_res[f"en_futo_300_{reg_name}"] = r_ft
            print(
                f"  [EN FUTO-Test 300    | {reg_name:12s}] "
                f"Top-1={r_ft['top1Pct']:5.1f}% | Page-0(Top5)={r_ft['page0Top5Pct']:5.1f}% | "
                f"avg={r_ft['avgMs']:.1f}ms p95={r_ft['p95Ms']:.1f}ms",
                flush=True,
            )

        for reg_name, field in (
            ("clean_tps", "points_clean_tps"),
            ("deck_natural", "points_deck_natural"),
            ("deck_extreme", "points_deck_extreme"),
        ):
            r_zh = evaluate_chinese_track(dec, rime, sid, zh_spliced, sd_keys, field)
            m_res[f"zh_hws_spliced_200_{reg_name}"] = r_zh
            print(
                f"  [ZH Human-Spliced 200| {reg_name:12s}] "
                f"PinyinTop6={r_zh['pinyinTop6Pct']:5.1f}% | Slot-1={r_zh['slot1Pct']:5.1f}% | "
                f"Page-0(Top5)={r_zh['page0Top5Pct']:5.1f}% | avg={r_zh['avgMs']:.1f}ms p95={r_zh['p95Ms']:.1f}ms",
                flush=True,
            )
            if reg_name == "deck_natural":
                for dom, dv in r_zh["byGroup"].items():
                    print(f"      domain={dom:15s}: Slot-1={dv['slot1Pct']:5.1f}% | Page-0={dv['page0Top5Pct']:5.1f}% (n={dv['count']})", flush=True)

        if zh_hw:
            r_hw = evaluate_chinese_track(dec, rime, sid, zh_hw, sd_keys, "points")
            m_res["zh_sd_hardware_golden_24"] = r_hw
            print(
                f"  [ZH SD-Hardware 24   | real_device ] "
                f"PinyinTop6={r_hw['pinyinTop6Pct']:5.1f}% | Slot-1={r_hw['slot1Pct']:5.1f}% | "
                f"Page-0(Top5)={r_hw['page0Top5Pct']:5.1f}% | avg={r_hw['avgMs']:.1f}ms",
                flush=True,
            )
            for sub, sv in r_hw["byGroup"].items():
                print(f"      subset={sub:15s}: Slot-1={sv['slot1Pct']:5.1f}% | Page-0={sv['page0Top5Pct']:5.1f}% (n={sv['count']})", flush=True)

        report["results"][mode] = m_res

    if rime is not None:
        rime.destroy_session(sid)
        rime.finalize()
    if tmp_rime_obj is not None:
        tmp_rime_obj.cleanup()

    out_rep = bench_dir / "latest_report.json"
    out_rep.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"\n[Saved] {out_rep}", flush=True)


if __name__ == "__main__":
    main()
