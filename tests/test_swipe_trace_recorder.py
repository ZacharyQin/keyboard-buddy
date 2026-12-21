"""Unit tests for opt-in local swipe trajectory recorder, label backfill, privacy fuse, and storage cap."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
sys.path.insert(0, str(REPO_ROOT / "ibus"))

from engine import (  # noqa: E402
    PinyinRerankResult,
    is_ibus_content_sensitive,
    merge_bilingual_pinyin_candidates,
    resolve_accepted_skeleton,
)
from keyboard_buddy.ibus_service import sync_ibus_assets  # noqa: E402
from keyboard_buddy.paths import KBPaths, load_state, save_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402
from keyboard_buddy.swipe_decoder import DecodedCandidate  # noqa: E402
from keyboard_buddy.swipe_trace_recorder import (  # noqa: E402
    clear_recorded_traces,
    get_trace_recording_stats,
    record_swipe_trace,
    update_trace_outcome,
)


def make_qwerty_keys() -> list[dict[str, float | str]]:
    rows = [
        ("qwertyuiop", 0.0, 0.0),
        ("asdfghjkl", 45.0, 96.0),
        ("zxcvbnm", 135.0, 192.0),
    ]
    keys: list[dict[str, float | str]] = []
    for letters, x_off, y in rows:
        for idx, ch in enumerate(letters):
            keys.append(
                {
                    "key": ch,
                    "x": 100.0 + x_off + idx * 100.0,
                    "y": 400.0 + y,
                    "width": 94.0,
                    "height": 88.0,
                }
            )
    return keys


class TestSwipeTraceRecorder(unittest.TestCase):
    def test_default_off_never_writes_traces(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = KBPaths.resolve(Path(tmp) / "kb")
            st = load_state(paths)
            self.assertFalse(st["swipeTraceRecordingEnabled"])

            tid = record_swipe_trace(
                paths,
                language="en",
                trace={"mode": "touch", "points": {"touch": [{"x": 250, "y": 430, "t": 10, "seg": 0}]}},
                keys=make_qwerty_keys(),
                candidates=["hello", "geek"],
            )
            self.assertIsNone(tid)
            self.assertFalse(paths.traces_dir.exists())
            self.assertFalse(paths.swipe_traces_file.exists())

    def test_record_touch_and_dual_pad_multiseg_and_backfill_outcomes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = KBPaths.resolve(Path(tmp) / "kb")
            save_state(paths, {"swipeTraceRecordingEnabled": True})
            keys = make_qwerty_keys()

            # 1) Dual-trackpad multi-segment bilingual trace
            pad_trace = {
                "mode": "pads",
                "sensitive": False,
                "points": {
                    "touch": [],
                    "left": [
                        {"x": 240.0, "y": 440.0, "t": 1000, "seg": 0},
                        {"x": 330.0, "y": 440.0, "t": 1045, "seg": 0},
                        {"x": 340.0, "y": 530.0, "t": 1160, "seg": 1},
                    ],
                    "right": [
                        {"x": 790.0, "y": 440.0, "t": 1090, "seg": 0},
                        {"x": 750.0, "y": 620.0, "t": 1220, "seg": 1},
                    ],
                },
            }
            tid1 = record_swipe_trace(
                paths,
                language="pinyin",
                trace=pad_trace,
                keys=keys,
                candidates=["我们", "women", "我门"],
                decoded_pinyin="wo'men",
                decoded_paths=["wo'men", "wo'nen"],
            )
            self.assertIsNotNone(tid1)
            self.assertTrue(paths.swipe_traces_file.is_file())
            mode_bits = stat.S_IMODE(paths.swipe_traces_file.stat().st_mode)
            self.assertEqual(mode_bits, 0o600)

            # Check bilingual skeleton resolution & outcome backfill for Slot 2 ("women")
            reranked = PinyinRerankResult(
                best_pinyin="wo'men",
                override_page0=["我们", "我门"],
                candidates=["我们", "我门"],
                word_skeletons={"我们": "wo'men", "我门": "wo'men"},
            )
            fused = merge_bilingual_pinyin_candidates(
                reranked,
                [DecodedCandidate("wo'men", 1.1, 0.9, 0.2)],
                [DecodedCandidate("women", 1.05, 0.85, 0.2)],
            )
            assert fused is not None
            self.assertEqual(resolve_accepted_skeleton("我们", fused.word_skeletons, fused.best_pinyin), "wo'men")
            self.assertEqual(resolve_accepted_skeleton("women", fused.word_skeletons, fused.best_pinyin), "women")

            ok = update_trace_outcome(
                paths,
                tid1,
                accepted_word="women",
                accepted_skeleton=resolve_accepted_skeleton("women", fused.word_skeletons, fused.best_pinyin),
                accepted_slot=1,
                accept_via="slot",
            )
            self.assertTrue(ok)

            # 2) Touch trace that gets committed then immediately undone via post-commit Backspace
            touch_trace = {
                "mode": "touch",
                "points": {
                    "touch": [
                        {"x": 680.0, "y": 530.0, "t": 2000, "seg": 0},
                        {"x": 350.0, "y": 430.0, "t": 2060, "seg": 0},
                        {"x": 950.0, "y": 530.0, "t": 2140, "seg": 0},
                    ]
                },
            }
            tid2 = record_swipe_trace(
                paths,
                language="en",
                trace=touch_trace,
                keys=keys,
                candidates=["hello", "geek"],
            )
            self.assertIsNotNone(tid2)
            self.assertTrue(
                update_trace_outcome(
                    paths,
                    tid2,
                    accepted_word="geek",
                    accepted_skeleton="geek",
                    accepted_slot=1,
                    accept_via="slot",
                )
            )
            # Immediate post-commit Backspace marks rejected=True while preserving what wrong word was committed
            self.assertTrue(update_trace_outcome(paths, tid2, rejected=True))

            rows = [json.loads(ln) for ln in paths.swipe_traces_file.read_text(encoding="utf-8").splitlines() if ln.strip()]
            self.assertEqual(len(rows), 2)

            r1, r2 = rows
            self.assertEqual(r1["schema_version"], 1)
            self.assertEqual(r1["source"], "dual_trackpad")
            self.assertEqual(r1["engine_lang"], "zh")
            self.assertEqual(len(r1["key_cxcyrxry"]), 26)
            self.assertTrue(all(len(k) == 4 for k in r1["key_cxcyrxry"]))
            self.assertEqual([p["t"] for p in r1["points"]], [0, 45, 90, 160, 220])
            self.assertEqual(len({p["seg"] for p in r1["points"]}), 4)
            self.assertEqual(r1["accepted_word"], "women")
            self.assertEqual(r1["accepted_skeleton"], "women")
            self.assertEqual(r1["accepted_slot"], 1)
            self.assertFalse(r1["rejected"])

            self.assertEqual(r2["source"], "touch")
            self.assertEqual(r2["engine_lang"], "en")
            self.assertEqual(r2["accepted_word"], "geek")
            self.assertEqual(r2["accepted_skeleton"], "geek")
            self.assertTrue(r2["rejected"])

    def test_sensitive_context_fuses_both_frontend_and_ibus(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = KBPaths.resolve(Path(tmp) / "kb")
            save_state(paths, {"swipeTraceRecordingEnabled": True})
            keys = make_qwerty_keys()
            sample = {"mode": "touch", "points": {"touch": [{"x": 200, "y": 430, "t": 1, "seg": 0}]}}

            # Frontend password/DOM fuse
            self.assertIsNone(
                record_swipe_trace(
                    paths,
                    language="en",
                    trace={**sample, "sensitive": True},
                    keys=keys,
                    candidates=["secret"],
                )
            )
            # Backend IBus InputPurpose / InputHints fuse
            class FakePurpose:
                FREE_FORM = 0
                PASSWORD = 8
                PIN = 9

            class FakeHints:
                NONE = 0
                HIDDEN_TEXT = 128
                PRIVATE = 512

            self.assertFalse(is_ibus_content_sensitive(0, 0, FakePurpose, FakeHints))
            self.assertTrue(is_ibus_content_sensitive(8, 0, FakePurpose, FakeHints))
            self.assertTrue(is_ibus_content_sensitive(9, 0, FakePurpose, FakeHints))
            self.assertTrue(is_ibus_content_sensitive(0, 128, FakePurpose, FakeHints))
            self.assertTrue(is_ibus_content_sensitive(0, 512, FakePurpose, FakeHints))

            self.assertIsNone(
                record_swipe_trace(
                    paths,
                    language="en",
                    trace=sample,
                    keys=keys,
                    candidates=["secret"],
                    ibus_sensitive=True,
                )
            )
            self.assertEqual(get_trace_recording_stats(paths)["count"], 0)

    def test_storage_cap_and_plugin_rpc_and_ibus_asset_sync(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb"
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            paths = KBPaths.resolve(data_dir)
            keys = make_qwerty_keys()
            sample = {"mode": "touch", "points": {"touch": [{"x": 200, "y": 430, "t": 1, "seg": 0}]}}

            st0 = asyncio.run(plugin.get_state())
            self.assertFalse(st0["swipe"]["traceRecordingEnabled"])
            self.assertEqual(st0["swipe"]["traceCount"], 0)
            self.assertEqual(st0["swipe"]["traceMaxCount"], 5000)

            st1 = asyncio.run(plugin.set_swipe_trace_recording(True))
            self.assertTrue(st1["swipe"]["traceRecordingEnabled"])

            # Verify record cap enforcement
            for _ in range(3):
                self.assertIsNotNone(
                    record_swipe_trace(paths, language="en", trace=sample, keys=keys, candidates=["hi"], max_records=3)
                )
            self.assertIsNone(
                record_swipe_trace(paths, language="en", trace=sample, keys=keys, candidates=["hi"], max_records=3)
            )

            st2 = asyncio.run(plugin.get_state())
            self.assertEqual(st2["swipe"]["traceCount"], 3)
            self.assertGreater(st2["swipe"]["traceBytes"], 0)

            # set_swipe_config without trace_recording_enabled preserves current recording toggle
            st3 = asyncio.run(plugin.set_swipe_config(True, True, True, True, True))
            self.assertTrue(st3["swipe"]["traceRecordingEnabled"])

            # clear_swipe_traces deletes JSONL and resets count to 0
            st4 = asyncio.run(plugin.clear_swipe_traces())
            self.assertEqual(st4["swipe"]["traceCount"], 0)
            self.assertFalse(paths.swipe_traces_file.exists())

            # sync_ibus_assets copies swipe_trace_recorder.py into user-space ibus package
            sync_ibus_assets(REPO_ROOT, paths, engine_names=("pinyin",))
            self.assertTrue((paths.ibus_dir / "py_modules" / "keyboard_buddy" / "swipe_trace_recorder.py").is_file())


    def test_large_ipc_payload_and_unmatched_trace_persistence(self) -> None:
        from keyboard_buddy.ibus_ipc import IbusControlServer, send_ibus_command

        with tempfile.TemporaryDirectory() as tmp:
            sock_path = Path(tmp) / "ibus.sock"
            srv = IbusControlServer(sock_path)
            srv.start_threaded(lambda req: {"ok": True, "pts": len(req["trace"]["points"]["touch"])})
            try:
                # 520 touch points + 26 keys (~26 KiB > legacy 16 KiB limit)
                keys = make_qwerty_keys()
                big_pts = [{"x": 120.5 + (i % 40) * 8.2, "y": 360.25, "t": i * 10, "seg": 0} for i in range(520)]
                res = send_ibus_command(
                    sock_path,
                    {"action": "decode_swipe", "language": "pinyin", "trace": {"mode": "touch", "points": {"touch": big_pts}}, "keys": keys},
                )
                self.assertTrue(res.get("ok"), res)
                self.assertEqual(res.get("pts"), 520)
            finally:
                srv.stop()

            # Unmatched trace still lands on disk with accept_via="unmatched" when recording is enabled
            data_dir = Path(tmp) / "kb"
            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            asyncio.run(plugin.set_swipe_trace_recording(True))
            en_dir = data_dir / "bundles" / "swipe-en-lexicon"
            en_dir.mkdir(parents=True)
            (en_dir / "en.json").write_text('{"version":"v1","entries":[["zebra",100]]}', encoding="utf-8")
            # Far-off coordinates around 'p' that cannot match "zebra"
            miss_res = plugin._local_decode_fallback(
                KBPaths.resolve(data_dir),
                "en",
                {"mode": "touch", "points": {"touch": [{"x": 620.0, "y": 350.0, "t": 0, "seg": 0}, {"x": 580.0, "y": 350.0, "t": 80, "seg": 0}]}},
                keys,
            )
            self.assertFalse(miss_res["ok"])
            lines = KBPaths.resolve(data_dir).swipe_traces_file.read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(lines), 1)
            rec = json.loads(lines[0])
            self.assertEqual(rec["accept_via"], "unmatched")
            self.assertEqual(rec["candidates"], [])

    def test_unannotated_monster_hunter_lexicon_decode_and_nihao_rerank_cohesion(self) -> None:
        from engine import rerank_pinyin_paths_with_rime
        from keyboard_buddy.rime_api import CandidateItem, ContextSnapshot
        from keyboard_buddy.swipe_decoder import DecodedCandidate, SwipeDecoder
        from keyboard_buddy.swipe_lexicon import get_pinyin_phrase_skeletons

        with tempfile.TemporaryDirectory() as tmp:
            data_dir = Path(tmp) / "kb"
            paths = KBPaths.resolve(data_dir)
            cn_dir = paths.rime_user_dir / "cn_dicts"
            cn_dir.mkdir(parents=True)

            (cn_dir / "8105.dict.yaml").write_text(
                "---\nname: 8105\n...\n怪\tguai\t1200\n物\twu\t4500\n猎\tlie\t1400\n人\tren\t9800\n",
                encoding="utf-8",
            )
            (cn_dir / "base.dict.yaml").write_text(
                "---\nname: base\n...\n怪物\tguai wu\t230980\n猎人\tlie ren\t100715\n你好\tni hao\t332885\n",
                encoding="utf-8",
            )
            (cn_dir / "tencent.dict.yaml").write_text(
                "---\nname: tencent\ncolumns:\n  - text\n  - weight\n...\n怪物猎人\t100\n",
                encoding="utf-8",
            )

            ver, phrases, bigrams = get_pinyin_phrase_skeletons(paths)
            phrase_map = dict(phrases)
            self.assertIn("guai'wu'lie'ren", phrase_map)
            self.assertGreater(phrase_map["guai'wu'lie'ren"], 1000)

            # Decode a 440-point continuous 12-letter touch swipe for "guaiwulieren" ("怪物猎人")
            dec = SwipeDecoder()
            dec.set_mandarin_lexicon(ver, phrases, bigrams)
            keys = make_qwerty_keys()
            centers = {
                item["key"]: (item["x"] + 0.5 * item["width"], item["y"] + 0.5 * item["height"])
                for item in keys
            }
            target_seq = "guaiwulieren"
            pts = []
            t_ms = 0
            for idx in range(len(target_seq) - 1):
                ax, ay = centers[target_seq[idx]]
                bx, by = centers[target_seq[idx + 1]]
                for step in range(40):
                    r = step / 40.0
                    pts.append({"x": ax + (bx - ax) * r, "y": ay + (by - ay) * r, "t": t_ms, "seg": 0})
                    t_ms += 9
            ex, ey = centers[target_seq[-1]]
            pts.append({"x": ex, "y": ey, "t": t_ms + 25, "seg": 0})

            decoded = dec.decode_pinyin({"mode": "touch", "points": {"touch": pts}}, keys, top_k=6)
            self.assertTrue(decoded, "12-letter 440-point swipe must not be pruned by spatial ceiling")
            self.assertEqual(decoded[0].text, "guai'wu'lie'ren")

            # Rime rerank cohesion regression: ni'hao (with emoji 👋 & single chars on Page 0) must beat niao ("鸟") and ji'hao ("记号")!
            class FakeRimeForCohesion:
                def __init__(self) -> None:
                    self.code = ""

                def clear_composition(self, _sid: int) -> None:
                    self.code = ""

                def set_input(self, _sid: int, code: str) -> bool:
                    self.code = code
                    return True

                def get_context_snapshot(self, _sid: int) -> ContextSnapshot:
                    table = {
                        "ni'hao": ["你好", "👋", "拟好", "你", "尼"],
                        "niao": ["鸟", "尿", "袅", "茑", "脲"],
                        "ji'hao": ["记号", "极好", "系好", "机号", "几号"],
                    }
                    words = table.get(self.code, ["?"])
                    return ContextSnapshot(
                        is_composing=True,
                        preedit=self.code,
                        cursor_pos=len(self.code),
                        page_size=5,
                        page_no=0,
                        is_last_page=True,
                        highlighted_index=0,
                        candidates=[CandidateItem(text=w, comment='') for w in words],
                    )

            fake_rime = FakeRimeForCohesion()
            # Case A: Trace #0 real scores (ni'hao=0.5598 vs niao=0.9416)
            res_a = rerank_pinyin_paths_with_rime(
                fake_rime,  # type: ignore[arg-type]
                1,
                [
                    DecodedCandidate(text="ni'hao", cost=0.5598, spatial_cost=0.2344, prior_cost=0.3255),
                    DecodedCandidate(text="niao", cost=0.9416, spatial_cost=0.5216, prior_cost=0.4200),
                ],
            )
            self.assertIsNotNone(res_a)
            self.assertEqual(res_a.best_pinyin, "ni'hao")
            self.assertEqual(res_a.override_page0[0], "你好")

            # Case B: Trace #1 real scores (ni'hao=1.2830 vs ji'hao=1.8285)
            res_b = rerank_pinyin_paths_with_rime(
                fake_rime,  # type: ignore[arg-type]
                1,
                [
                    DecodedCandidate(text="ni'hao", cost=1.2830, spatial_cost=0.9575, prior_cost=0.3255),
                    DecodedCandidate(text="ji'hao", cost=1.8285, spatial_cost=1.3060, prior_cost=0.5225),
                ],
            )
            self.assertIsNotNone(res_b)
            self.assertEqual(res_b.best_pinyin, "ni'hao")
            self.assertEqual(res_b.override_page0[0], "你好")

if __name__ == "__main__":
    unittest.main()
