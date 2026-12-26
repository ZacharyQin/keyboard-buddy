"""M5/M6 & v2.2 coverage for IPC, bundles, reinforced 2-cursor C-scheme, Scheme D slot, bilingual swipe, and zero-Backspace Row_IME."""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import random
import shutil
import stat
import subprocess
import sys
import tempfile
import time
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
sys.path.insert(0, str(REPO_ROOT / "ibus"))

from keyboard_buddy.bundles import (  # noqa: E402
    install_bundle_archive,
    list_installed_bundle_licenses,
    load_english_swipe_lexicon,
    remove_bundle,
)
from keyboard_buddy.ibus_ipc import (  # noqa: E402
    IbusControlServer,
    is_ibus_socket_ready,
    send_ibus_command,
)
from keyboard_buddy.ibus_service import desired_ibus_engines, sync_ibus_assets  # noqa: E402
from keyboard_buddy.paths import KBPaths, load_state, save_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402
from keyboard_buddy.rime_api import CandidateItem, ContextSnapshot  # noqa: E402
from keyboard_buddy.swipe_decoder import (  # noqa: E402
    DecodedCandidate,
    MANDARIN_SYLLABLES,
    OptionalNativeSoCtcEncoder,
    SwipeDecoder,
)
from keyboard_buddy.swipe_lexicon import (  # noqa: E402
    get_pinyin_phrase_skeletons,
    get_pinyin_swipe_entries,
    get_rime_embedded_english_entries,
)
import engine as ibus_engine  # noqa: E402


def _load_builder():
    spec = importlib.util.spec_from_file_location("swipe_bundle_builder", REPO_ROOT / "scripts" / "build-swipe-en-bundle.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _qwerty_fixture() -> tuple[list[dict[str, float | str]], dict[str, tuple[float, float]]]:
    rows = ("qwertyuiop", "asdfghjkl", "zxcvbnm")
    offsets = (0.0, 25.0, 65.0)
    keys: list[dict[str, float | str]] = []
    centers: dict[str, tuple[float, float]] = {}
    for row_idx, row in enumerate(rows):
        for col_idx, ch in enumerate(row):
            x = offsets[row_idx] + col_idx * 100.0
            y = row_idx * 90.0
            w, h = 92.0, 82.0
            keys.append({"key": ch, "x": x, "y": y, "width": w, "height": h})
            centers[ch] = (x + 0.5 * w, y + 0.5 * h)
    return keys, centers


def _interp_stroke(
    centers: dict[str, tuple[float, float]],
    chars: str,
    t_start: float = 0.0,
    dt_seg: float = 70.0,
    samples_per_seg: int = 8,
) -> list[dict[str, float]]:
    if len(chars) == 1:
        cx, cy = centers[chars[0]]
        return [
            {"x": cx, "y": cy, "t": t_start},
            {"x": cx + 1.5, "y": cy + 1.0, "t": t_start + 35.0},
        ]
    pts: list[dict[str, float]] = []
    for idx in range(len(chars) - 1):
        ax, ay = centers[chars[idx]]
        bx, by = centers[chars[idx + 1]]
        ta = t_start + idx * dt_seg
        for step in range(samples_per_seg):
            u = step / samples_per_seg
            pts.append({"x": ax + u * (bx - ax), "y": ay + u * (by - ay), "t": ta + u * dt_seg})
    lx, ly = centers[chars[-1]]
    pts.append({"x": lx, "y": ly, "t": t_start + (len(chars) - 1) * dt_seg})
    return pts


def _interp_xy_points(
    pts_xy: list[tuple[float, float]],
    dt_seg: float = 65.0,
    samples_per_seg: int = 8,
) -> list[dict[str, float]]:
    pts: list[dict[str, float]] = []
    for idx in range(len(pts_xy) - 1):
        ax, ay = pts_xy[idx]
        bx, by = pts_xy[idx + 1]
        ta = idx * dt_seg
        for step in range(samples_per_seg):
            u = step / samples_per_seg
            pts.append({"x": ax + u * (bx - ax), "y": ay + u * (by - ay), "t": ta + u * dt_seg})
    pts.append({"x": pts_xy[-1][0], "y": pts_xy[-1][1], "t": (len(pts_xy) - 1) * dt_seg})
    return pts


class _FakeRimeForRerank:
    """Deterministic fake RimeLibrary verifying lexical cohesion reranking & runner-up merge."""

    def __init__(self, table: dict[str, list[str]]):
        self.table = table
        self._current = ""

    def clear_composition(self, _sid: int) -> None:
        self._current = ""

    def set_input(self, _sid: int, code: str) -> bool:
        self._current = code
        return code in self.table

    def get_context_snapshot(self, _sid: int) -> ContextSnapshot:
        words = self.table.get(self._current, [])
        return ContextSnapshot(
            is_composing=bool(words),
            preedit=self._current,
            cursor_pos=len(self._current),
            page_size=5,
            page_no=0,
            is_last_page=True,
            highlighted_index=0,
            candidates=[CandidateItem(w) for w in words],
        )


class TestM5M6(unittest.TestCase):
    def test_paths_state_and_socket_override(self):
        with tempfile.TemporaryDirectory() as td:
            old = os.environ.get("KB_RUNTIME_SOCK_DIR")
            os.environ["KB_RUNTIME_SOCK_DIR"] = str(Path(td) / "socket-root")
            try:
                paths = KBPaths.resolve(Path(td) / "data")
                state = load_state(paths)
                self.assertFalse(state["swipeEnabled"])
                self.assertEqual(state["enabledBundles"], ["swipe-en-lexicon"])
                self.assertEqual(paths.bundles_dir, paths.data_dir / "bundles")
                self.assertEqual(paths.pinyin_swipe_cache_file, paths.cache_dir / "pinyin-swipe-lexicon.json")
                self.assertEqual(paths.ibus_socket_file, Path(td) / "socket-root" / "ibus.sock")
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_ipc_threaded_json_lines_and_permissions(self):
        with tempfile.TemporaryDirectory() as td:
            socket_path = Path(td) / "run" / "ibus.sock"
            try:
                server = IbusControlServer(socket_path)
            except PermissionError as exc:
                self.skipTest(f"Unix socket bind unavailable: {exc}")
            server.start_threaded(lambda request: {"ok": True, "action": request.get("action")})
            try:
                deadline = time.time() + 1.0
                while not is_ibus_socket_ready(socket_path) and time.time() < deadline:
                    time.sleep(0.01)
                self.assertTrue(is_ibus_socket_ready(socket_path))
                self.assertEqual(stat.S_IMODE(socket_path.stat().st_mode), 0o600)
                self.assertEqual(stat.S_IMODE(socket_path.parent.stat().st_mode), 0o700)
                self.assertEqual(send_ibus_command(socket_path, {"action": "ping"}), {"ok": True, "action": "ping"})
            finally:
                server.stop()
            self.assertFalse(socket_path.exists())
            self.assertFalse(send_ibus_command(socket_path, {"action": "ping"})["ok"])

    def test_ipc_rejects_oversized_payload_without_exception(self):
        with tempfile.TemporaryDirectory() as td:
            socket_path = Path(td) / "ibus.sock"
            try:
                server = IbusControlServer(socket_path)
            except PermissionError as exc:
                self.skipTest(f"Unix socket bind unavailable: {exc}")
            server.start_threaded(lambda _request: {"ok": True})
            try:
                response = send_ibus_command(socket_path, {"text": "x" * (256 * 1024)})
                self.assertFalse(response["ok"])
                self.assertIn("256 KiB", response["error"])
            finally:
                server.stop()

    def test_bundle_builder_is_deterministic_and_installable(self):
        builder = _load_builder()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            source = root / "source"
            source.mkdir()
            (source / "en.json").write_text(json.dumps({"version": "v1", "entries": [["hello", 9], ["world", 8]]}), encoding="utf-8")
            (source / "licenses").mkdir()
            (source / "licenses" / "CC-BY-SA-4.0.txt").write_text("notice", encoding="utf-8")
            archive = root / "swipe.tar.gz"
            builder.build_bundle(source, archive)
            first = hashlib.sha256(archive.read_bytes()).hexdigest()
            builder.build_bundle(source, archive)
            self.assertEqual(first, hashlib.sha256(archive.read_bytes()).hexdigest())

            paths = KBPaths.resolve(root / "data")
            result = install_bundle_archive(archive, paths, expected_sha256=first, version="v1")
            self.assertEqual(result["wordCount"], 2)
            self.assertEqual(load_english_swipe_lexicon(paths), ("v1", [["hello", 9], ["world", 8]]))
            licenses = list_installed_bundle_licenses(paths)
            self.assertEqual(licenses[0]["name"], "swipe-en-lexicon/CC-BY-SA-4.0.txt")
            remove_bundle(paths, "swipe-en-lexicon")
            self.assertFalse(paths.bundles_dir.exists() and any(paths.bundles_dir.iterdir()))

    def test_pinyin_lexicon_skeletons_bigrams_and_embedded_english(self):
        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "data")
            paths.rime_user_dir.mkdir(parents=True)
            (paths.rime_user_dir / "demo.dict.yaml").write_text(
                "---\nname: demo\n...\n人工智能\tren gong zhi neng\t200\nhello\thello\t9999\n错误\tbad-code\t999\n",
                encoding="utf-8",
            )
            en_dir = paths.rime_user_dir / "en_dicts"
            en_dir.mkdir()
            (en_dir / "en.dict.yaml").write_text(
                "---\nname: en\n...\nsteamdeck\tsteamdeck\t4200\n",
                encoding="utf-8",
            )
            paths.custom_phrase_file.write_text("我的短语\two de\t1\n", encoding="utf-8")

            version, entries = get_pinyin_swipe_entries(paths)
            values = dict(entries)
            self.assertEqual(version, "pinyin-swipe-r1")
            self.assertGreaterEqual(values["rengongzhineng"], 200)
            self.assertNotIn("hello", values)
            self.assertGreaterEqual(values["wode"], 500000)

            _sk_ver, phrases, bigrams = get_pinyin_phrase_skeletons(paths)
            phrase_map = dict(phrases)
            self.assertIn("ren'gong'zhi'neng", phrase_map)
            self.assertGreaterEqual(phrase_map["wo'de"], 500000)
            self.assertIn("gong", dict(bigrams.get("ren", [])))

            _en_ver, en_entries = get_rime_embedded_english_entries(paths)
            en_map = dict(en_entries)
            self.assertIn("steamdeck", en_map)
            self.assertIn("keyboard", en_map)

    def test_swipe_decoder_single_bimanual_and_sloppy_tolerance(self):
        keys, centers = _qwerty_fixture()
        lexicon = [
            ["from", 500000],
            ["you", 450000],
            ["power", 200000],
            ["world", 180000],
            ["form", 120000],
            ["hello", 310000],
            ["help", 105000],
            ["hero", 60000],
            ["grip", 95000],
            ["group", 280000],
            ["steam", 55000],
            ["stream", 50000],
            ["powder", 18000],
            ["sport", 25000],
        ]
        dec = SwipeDecoder()
        dec.set_english_lexicon("v1", lexicon)

        # 1. Single-finger touch with repeated letter ("hello" from h->e->l->o)
        c_touch = dec.decode_english({"mode": "touch", "points": {"touch": _interp_stroke(centers, "helo")}}, keys, 5)
        self.assertEqual(c_touch[0].text, "hello")

        # 2. Sloppy translated stroke (-0.85 key-width shift onto G/W/K/I) + lift-off tail J-hook flick
        shifted_hello = _interp_xy_points([
            (centers["h"][0] - 78.0, centers["h"][1]),
            (centers["e"][0] - 74.0, centers["e"][1]),
            (centers["l"][0] - 78.0, centers["l"][1]),
            (centers["o"][0] - 74.0, centers["o"][1]),
        ])
        shifted_hello.append({"x": shifted_hello[-1]["x"] - 26.0, "y": shifted_hello[-1]["y"] + 38.0, "t": shifted_hello[-1]["t"] + 18.0})
        c_sloppy = dec.decode_english({"mode": "touch", "points": {"touch": shifted_hello}}, keys, 5)
        self.assertEqual(c_sloppy[0].text, "hello")

        # 3. Sloppy 14-key Chinese phrase "rengongzhineng" with +/-0.75 key-width drift on all 14 keys
        rng = random.Random(42)
        noisy_rgzn = _interp_xy_points([
            (centers[ch][0] + rng.uniform(-69.0, 69.0), centers[ch][1] + rng.uniform(-55.0, 55.0))
            for ch in "rengongzhineng"
        ])
        c_rgzn = dec.decode_pinyin({"mode": "touch", "points": {"touch": noisy_rgzn}}, keys, 5)
        self.assertEqual(c_rgzn[0].text, "ren'gong'zhi'neng")

        # 4. Simultaneous overlapping dual-trackpad ("power": R p->o @ 0..65ms, L w->e->r @ 35..175ms)
        c_power = dec.decode_english(
            {
                "mode": "pads",
                "points": {
                    "left": _interp_stroke(centers, "wer", t_start=35.0, dt_seg=70.0),
                    "right": _interp_stroke(centers, "po", t_start=0.0, dt_seg=65.0),
                },
            },
            keys,
            5,
        )
        self.assertEqual(c_power[0].text, "power")

        # 5. 1-key tap on Left ('e') + multi-key swipe on Right ('h'->'l'->'o') -> "hello"
        c_tap_mix = dec.decode_english(
            {
                "mode": "pads",
                "points": {
                    "left": _interp_stroke(centers, "e", t_start=45.0),
                    "right": _interp_stroke(centers, "hlo", t_start=0.0, dt_seg=95.0),
                },
            },
            keys,
            5,
        )
        self.assertEqual(c_tap_mix[0].text, "hello")

        # 6. Cross-hand temporal phase ordering ("form" vs "from")
        c_form = dec.decode_english(
            {
                "mode": "pads",
                "points": {
                    "left": _interp_stroke(centers, "fr", t_start=0.0, dt_seg=150.0),
                    "right": _interp_stroke(centers, "om", t_start=75.0, dt_seg=150.0),
                },
            },
            keys,
            5,
        )
        c_from = dec.decode_english(
            {
                "mode": "pads",
                "points": {
                    "left": _interp_stroke(centers, "fr", t_start=0.0, dt_seg=60.0),
                    "right": _interp_stroke(centers, "om", t_start=140.0, dt_seg=60.0),
                },
            },
            keys,
            5,
        )
        self.assertEqual(c_form[0].text, "form")
        self.assertEqual(c_from[0].text, "from")

        # 7. Resting thumb noise on Left ('a' held 650ms) while Right swipes "you"
        ax, ay = centers["a"]
        c_rest = dec.decode_english(
            {
                "mode": "pads",
                "points": {
                    "left": [{"x": ax, "y": ay, "t": 0.0}, {"x": ax + 1.0, "y": ay, "t": 650.0}],
                    "right": _interp_stroke(centers, "you", t_start=80.0, dt_seg=70.0),
                },
            },
            keys,
            5,
        )
        self.assertEqual(c_rest[0].text, "you")

    def test_mandarin_phrase_trie_rime_reranking_and_bilingual_merge(self):
        self.assertGreaterEqual(len(MANDARIN_SYLLABLES), 405)
        self.assertNotIn("hello", MANDARIN_SYLLABLES)
        keys, centers = _qwerty_fixture()
        dec = SwipeDecoder()

        xian_paths = [
            c.text
            for c in dec.decode_pinyin({"mode": "touch", "points": {"touch": _interp_stroke(centers, "xian")}}, keys, 6)
        ]
        self.assertIn("xian", xian_paths)
        self.assertIn("xi'an", xian_paths)

        # Close runner-up Top-1 interleaving (xian + xi'an -> ["先", "西安", ...])
        reranked_xian = ibus_engine.rerank_pinyin_paths_with_rime(
            _FakeRimeForRerank(
                {
                    "xian": ["先", "现", "线", "显", "县"],
                    "xi'an": ["西安", "西岸", "锡安"],
                }
            ),  # type: ignore[arg-type]
            1,
            [
                DecodedCandidate("xian", 0.10, 0.10, 0.0),
                DecodedCandidate("xi'an", 0.55, 0.10, 0.0),
            ],
        )
        assert reranked_xian is not None
        self.assertEqual(reranked_xian.override_page0[:2], ["先", "西安"])

        # Bilingual Merge 1: Exact homograph ("women" = 我们 at Slot 1 + "women" at Slot 2)
        zh_women = ibus_engine.PinyinRerankResult(
            best_pinyin="wo'men",
            override_page0=["我们", "我门", "沃门"],
            candidates=["我们", "我门", "沃门"],
        )
        fused_women = ibus_engine.merge_bilingual_pinyin_candidates(
            zh_women,
            [DecodedCandidate("wo'men", 0.35, 0.15, 0.20)],
            [DecodedCandidate("women", 0.42, 0.15, 0.27)],
        )
        assert fused_women is not None
        self.assertEqual(fused_women.override_page0[:2], ["我们", "women"])

        # Bilingual Merge 2: Pure English geometry ("keyboard" beats forced fragmented Chinese -> Slot 1)
        zh_kb = ibus_engine.PinyinRerankResult(
            best_pinyin="ke'yi'bo'a",
            override_page0=["可以", "刻意"],
            candidates=["可以", "刻意"],
        )
        fused_kb = ibus_engine.merge_bilingual_pinyin_candidates(
            zh_kb,
            [DecodedCandidate("ke'yi'bo'a", 4.80, 3.10, 1.70)],
            [DecodedCandidate("keyboard", 0.55, 0.22, 0.33)],
        )
        assert fused_kb is not None
        self.assertEqual(fused_kb.override_page0[0], "keyboard")
        self.assertEqual(fused_kb.override_page0[1], "可以")

        # Bilingual Merge 3: Words starting with 'v' ("valve") where no Mandarin syllable path exists
        fused_valve = ibus_engine.merge_bilingual_pinyin_candidates(
            None,
            [],
            [DecodedCandidate("valve", 0.48, 0.20, 0.28), DecodedCandidate("value", 0.95, 0.55, 0.40)],
        )
        assert fused_valve is not None
        self.assertEqual(fused_valve.best_pinyin, "")
        self.assertEqual(fused_valve.override_page0[:2], ["valve", "value"])

    def test_english_swipe_session_zero_backspace_preselect_lifecycle(self):
        sess = ibus_engine.EnglishSwipeSession()
        # 1. Initial swipe stages in Row_IME without blindly committing into the input box
        auto1, entries1, cursor1 = sess.begin_swipe(["hello", "help", "hero", "held", "hell", "helm"])
        self.assertEqual(auto1, "")
        self.assertEqual(entries1[:5], ["hello", "help", "hero", "held", "hell"])
        self.assertEqual(cursor1, 0)
        self.assertEqual(sess.pending_word, "hello")

        # 2. Selecting Slot 1 ("help") commits directly with zero Backspaces
        self.assertEqual(sess.select_slot_on_page(1), "help")
        self.assertFalse(sess.has_menu)
        self.assertTrue(sess.after_committed_word)

        # 3. Continuous swiping: swipe "world", then immediately swipe "now" -> " world" auto-commits!
        auto2, entries2, _ = sess.begin_swipe(["world", "words", "works"])
        self.assertEqual(auto2, "")
        self.assertEqual(entries2[0], "world")
        auto3, entries3, _ = sess.begin_swipe(["now", "not", "new"])
        self.assertEqual(auto3, " world")
        self.assertEqual(entries3[0], "now")

        # 4. Pressing Space commits highlighted pending word with trailing space (" now ")
        self.assertEqual(sess.commit_on_space(), " now ")
        self.assertFalse(sess.after_committed_word)

        # 5. Swipe "thanks" then type punctuation '!' -> flushes "thanks" before passthrough
        sess.begin_swipe(["thanks", "thank"])
        self.assertEqual(sess.flush_before_passthrough_key(), "thanks")

        # 6. Swipe mistaken word then press Backspace -> cancels Row_IME without touching input text
        sess.begin_swipe(["mistake"])
        self.assertTrue(sess.cancel_pending())
        self.assertFalse(sess.has_menu)
        self.assertFalse(sess.cancel_pending())

    def test_dual_engine_component_xml_and_optional_ctc_c_abi_slot(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            paths = KBPaths.resolve(root / "data")
            # 1. Fallback when optional .so does not exist
            opt_enc = OptionalNativeSoCtcEncoder(root / "nonexistent.so")
            self.assertFalse(opt_enc.available)

            # 2. Verify Scheme D C ABI callback wiring into 2-cursor SwipeDecoder
            def _mock_c_abi_scorer(_pts_ptr, n_pts, _keys_ptr, n_keys, out_ptr):
                self.assertEqual(n_keys, 26)
                # Boost 'h','e','r','o' posteriors so neural CTC promotes "hero" over "hello"
                boosted = {ord(ch) - 97 for ch in "hero"}
                for i in range(n_pts):
                    for k in range(27):
                        out_ptr[27 * i + k] = -0.05 if k in boosted else -4.50
                return 0

            ctc_enc = OptionalNativeSoCtcEncoder(root / "mock.so", score_fn=_mock_c_abi_scorer)
            self.assertTrue(ctc_enc.available)
            keys, centers = _qwerty_fixture()
            neural_dec = SwipeDecoder(encoder=ctc_enc)
            neural_dec.set_english_lexicon("v1", [["hello", 100000], ["hero", 100000]])
            scored = neural_dec.decode_english(
                {"mode": "touch", "points": {"touch": _interp_stroke(centers, "helo")}},
                keys,
                2,
            )
            self.assertEqual(scored[0].text, "hero")

            # 3. Dual-engine component XML generation
            self.assertEqual(desired_ibus_engines(paths), ())
            en_dir = paths.bundles_dir / "swipe-en-lexicon"
            en_dir.mkdir(parents=True)
            (en_dir / "en.json").write_text('{"version":"v1","entries":[["hello",10]]}', encoding="utf-8")
            save_state(paths, {"swipeEnabled": True, "enabled": False, "enabledBundles": ["swipe-en-lexicon"]})
            self.assertEqual(desired_ibus_engines(paths), ("xkb:us::eng",))
            xml_en = sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn("<name>xkb:us::eng</name>", xml_en)
            self.assertNotIn("<name>pinyin</name>", xml_en)

            paths.librime_so.parent.mkdir(parents=True)
            paths.librime_so.write_bytes(b"stub")
            (paths.rime_user_dir / "build").mkdir(parents=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
            save_state(paths, {"enabled": True})
            self.assertEqual(desired_ibus_engines(paths), ("pinyin", "xkb:us::eng"))
            xml_both = sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn("<name>pinyin</name>", xml_both)
            self.assertIn("<name>xkb:us::eng</name>", xml_both)
            self.assertTrue((paths.ibus_dir / "py_modules" / "keyboard_buddy" / "swipe_lexicon.py").is_file())
            iso_check = subprocess.run(
                [sys.executable, "-c", "import engine",],
                cwd=paths.ibus_dir,
                env={"PATH": os.environ.get("PATH", ""), "HOME": str(root)},
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(iso_check.returncode, 0, iso_check.stderr)

    def test_swipe_ctc_encoder_bundle_validation_and_native_fastpath(self):
        from keyboard_buddy.bundles import get_bundle_statuses

        builder = _load_builder()
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            paths = KBPaths.resolve(root / "data")
            staging = root / "ctc-src"
            (staging / "licenses").mkdir(parents=True)
            (staging / "libkb_swipe_ctc.so").write_bytes(b"\x7fELF\x02\x01\x01" + b"\x00" * 64)
            (staging / "licenses" / "FUTO-MIT.txt").write_text("MIT notice", encoding="utf-8")
            archive = root / "ctc.tar.gz"
            builder.build_bundle(staging, archive)
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()

            installed = install_bundle_archive(
                archive,
                paths,
                bundle_id="swipe-ctc-encoder",
                expected_sha256=digest,
                version="tcn-ctc-d-v1",
            )
            self.assertEqual(installed["version"], "tcn-ctc-d-v1")
            statuses = {b["id"]: b for b in get_bundle_statuses(REPO_ROOT, paths)}
            self.assertIn("swipe-ctc-encoder", statuses)
            self.assertTrue(statuses["swipe-ctc-encoder"]["installed"])
            lic_names = [x["name"] for x in list_installed_bundle_licenses(paths)]
            self.assertIn("swipe-ctc-encoder/FUTO-MIT.txt", lic_names)

            bad_src = root / "bad-ctc"
            bad_src.mkdir()
            (bad_src / "libkb_swipe_ctc.so").write_bytes(b"not-an-elf-file-at-all")
            bad_tar = root / "bad-ctc.tar.gz"
            builder.build_bundle(bad_src, bad_tar)
            bad_sha = hashlib.sha256(bad_tar.read_bytes()).hexdigest()
            with self.assertRaises(ValueError):
                install_bundle_archive(bad_tar, paths, bundle_id="swipe-ctc-encoder", expected_sha256=bad_sha)

            remove_bundle(paths, "swipe-ctc-encoder")
            statuses_after = {b["id"]: b for b in get_bundle_statuses(REPO_ROOT, paths)}
            self.assertFalse(statuses_after["swipe-ctc-encoder"]["installed"])

            real_so = REPO_ROOT / "dist-runtime" / "swipe-ctc-encoder" / "libkb_swipe_ctc.so"
            if real_so.is_file():
                enc = OptionalNativeSoCtcEncoder(real_so)
                self.assertTrue(enc.available)
                self.assertTrue(enc.has_native_trie_decoder)
                dec = SwipeDecoder(encoder=enc)
                keys, centers = _qwerty_fixture()
                dec.set_english_lexicon("v1", [["hello", 300000], ["world", 250000], ["power", 200000]])
                en_out = dec.decode_english({"mode": "touch", "points": {"touch": _interp_stroke(centers, "helo")}}, keys, 3)
                self.assertEqual(en_out[0].text, "hello")
                zh_out = dec.decode_pinyin({"mode": "touch", "points": {"touch": _interp_stroke(centers, "nihao")}}, keys, 3)
                self.assertEqual(zh_out[0].text, "ni'hao")
                tap_out = dec.decode_english({"mode": "touch", "points": {"touch": _interp_stroke(centers, "h")}}, keys, 3)
                self.assertEqual(tap_out, [])

    def test_plugin_state_and_swipe_config_shapes(self):
        with tempfile.TemporaryDirectory() as td:
            sock_dir = Path(td) / "sock"
            old = os.environ.get("KB_RUNTIME_SOCK_DIR")
            os.environ["KB_RUNTIME_SOCK_DIR"] = str(sock_dir)
            try:
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=Path(td) / "data")
                initial = asyncio.run(plugin.get_state())
                self.assertIn("bundles", initial)
                self.assertIn("swipe", initial)
                self.assertEqual(initial["bundles"][0]["id"], "swipe-en-lexicon")
                updated = asyncio.run(plugin.set_swipe_config(True, False, True, False, False))
                self.assertTrue(updated["swipe"]["enabled"])
                self.assertFalse(updated["swipe"]["touchEnabled"])
                self.assertFalse(updated["swipe"]["enLexiconEnabled"])
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_plugin_lexicon_and_offline_decode_rpc_shapes(self):
        with tempfile.TemporaryDirectory() as td:
            old = os.environ.get("KB_RUNTIME_SOCK_DIR")
            os.environ["KB_RUNTIME_SOCK_DIR"] = str(Path(td) / "sock")
            try:
                data_dir = Path(td) / "data"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                pinyin = asyncio.run(plugin.get_swipe_lexicon("pinyin"))
                self.assertEqual(pinyin["language"], "pinyin")
                self.assertTrue(pinyin["ready"])
                self.assertGreater(len(pinyin["entries"]), 100)

                en_dir = data_dir / "bundles" / "swipe-en-lexicon"
                en_dir.mkdir(parents=True)
                (en_dir / "en.json").write_text('{"version":"v1","entries":[["hello",100],["world",90]]}', encoding="utf-8")
                keys, centers = _qwerty_fixture()
                res_en = asyncio.run(
                    plugin.swipe_decode_trace(
                        "en",
                        {"mode": "touch", "points": {"touch": _interp_stroke(centers, "helo")}},
                        keys,  # type: ignore[arg-type]
                    )
                )
                self.assertTrue(res_en["ok"])
                self.assertEqual(res_en["word"], "hello")

                injected = asyncio.run(plugin.swipe_inject_pinyin("nihao"))
                self.assertFalse(injected["ok"])
                self.assertEqual(injected["via"], "none")
                committed = asyncio.run(plugin.ibus_commit_text("hello"))
                self.assertFalse(committed["ok"])
                cleared = asyncio.run(plugin.ibus_clear_composition())
                self.assertFalse(cleared["ok"])
            finally:
                if old is None:
                    os.environ.pop("KB_RUNTIME_SOCK_DIR", None)
                else:
                    os.environ["KB_RUNTIME_SOCK_DIR"] = old

    def test_stratified_lexicon_and_native_ptrie_generalization(self):
        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td))
            cn_dir = paths.rime_user_dir / "cn_dicts"
            cn_dir.mkdir(parents=True)
            (cn_dir / "8105.dict.yaml").write_text(
                "---\nname: 8105\nversion: '1'\n...\n"
                "弹\tdan\t800\n丸\twan\t600\n论\tlun\t900\n破\tpo\t950\n"
                "猎\tlie\t700\n天\ttian\t2000\n使\tshi\t1500\n魔\tmo\t900\n女\tnv\t1800\n"
                "黑\thei\t1600\n手\tshou\t2200\n党\tdang\t1100\n"
                "再\tzai\t3000\n见\tjian\t2800\n了\tle\t4000\n"
                "人\tren\t5000\n工\tgong\t3200\n智\tzhi\t2100\n能\tneng\t3500\n",
                encoding="utf-8",
            )
            (cn_dir / "base.dict.yaml").write_text(
                "---\nname: base\nversion: '1'\n...\n"
                "弹丸\tdan wan\t1200\n论破\tlun po\t400\n"
                "天使\ttian shi\t9500\n魔女\tmo nv\t4800\n"
                "黑手\thei shou\t2400\n黑手党\thei shou dang\t5200\n"
                "再见了\tzai jian le\t8200\n人工智能\tren gong zhi neng\t6400\n",
                encoding="utf-8",
            )
            (cn_dir / "tencent.dict.yaml").write_text(
                "---\nname: tencent\nversion: '1'\ncolumns:\n  - text\n  - weight\n...\n"
                "弹丸论破\t102\n猎天使魔女\t105\n",
                encoding="utf-8",
            )
            # Shape reverse-lookup dict must never pollute Pinyin char readings or phrases
            (paths.rime_user_dir / "liangfen.dict.yaml").write_text(
                "---\nname: liangfen\nversion: '1'\n...\n女\thengpie\t999999\n",
                encoding="utf-8",
            )

            ver, phrases, bigrams = get_pinyin_phrase_skeletons(paths, max_phrases=2048)
            self.assertTrue(ver.startswith("pinyin-skeletons-v7:"))
            phrase_keys = {row[0] for row in phrases}
            self.assertIn("hei'shou'dang", phrase_keys)
            self.assertIn("dan'wan'lun'po", phrase_keys)
            self.assertIn("lie'tian'shi'mo'nv", phrase_keys)
            self.assertNotIn("heng'pie", phrase_keys)
            self.assertIn("nv", dict(bigrams.get("mo", [])))

            # Strict nu vs nv separation (swiping monv hits mo'nv; swiping monu stays distinct)
            py_dec = SwipeDecoder()
            py_dec.set_mandarin_lexicon(ver, phrases, bigrams)
            keys, centers = _qwerty_fixture()
            py_monv = py_dec.decode_pinyin(
                {"mode": "touch", "points": {"touch": _interp_stroke(centers, "monv")}},
                keys,
                top_k=5,
            )
            self.assertEqual(py_monv[0].text, "mo'nv")

            # Native C11 full-dictionary P-Trie + KBPT cache + strict nv + known_phrase check
            real_so = REPO_ROOT / "dist-runtime" / "swipe-ctc-encoder" / "libkb_swipe_ctc.so"
            if real_so.is_file():
                bdir = paths.bundles_dir / "swipe-ctc-encoder"
                bdir.mkdir(parents=True)
                shutil.copy2(real_so, bdir / "libkb_swipe_ctc.so")
                c_dec = SwipeDecoder.for_paths(paths)
                self.assertTrue(c_dec.has_native_ptrie)
                self.assertTrue((paths.cache_dir / "pinyin-ptrie-v4.bin").is_file())
                self.assertTrue(c_dec.is_known_phrase("dan'wan'lun'po"))
                self.assertTrue(c_dec.is_known_phrase("lie'tian'shi'mo'nv"))
                self.assertTrue(c_dec.is_known_phrase("hei'shou'dang"))
                self.assertFalse(c_dec.is_known_phrase("shou'wang'xia'neng"))
                c_monv = c_dec.decode_pinyin(
                    {"mode": "touch", "points": {"touch": _interp_stroke(centers, "monv")}},
                    keys,
                    top_k=5,
                )
                self.assertEqual(c_monv[0].text, "mo'nv")
                c_monu = c_dec.decode_pinyin(
                    {"mode": "touch", "points": {"touch": _interp_stroke(centers, "monu")}},
                    keys,
                    top_k=5,
                )
                self.assertEqual(c_monu[0].text, "mo'nu")
                # Strict u != v rule: elastic arcs must NEVER conflate mo'nu into mo'nv
                self.assertNotIn("mo'nv", [x.text for x in c_monu[:3]])

                # Direction 2A: 3+-syllable P-Trie-constrained medial-glide elision (virtual 'jan'->'jian' & 'tan'->'tian')
                c_elided = c_dec.decode_pinyin(
                    {"mode": "touch", "points": {"touch": _interp_stroke(centers, "zaijanle")}},
                    keys,
                    top_k=5,
                )
                self.assertIn("zai'jian'le", [x.text for x in c_elided])
                c_elided_game = c_dec.decode_pinyin(
                    {"mode": "touch", "points": {"touch": _interp_stroke(centers, "lietanshimonv")}},
                    keys,
                    top_k=5,
                )
                self.assertEqual(c_elided_game[0].text, "lie'tian'shi'mo'nv")

                # Direction 2B: Dual-pass SHARK2 radial elastic expansion recovers 0.66x shrunk wide-screen phrase
                raw_rgzn = _interp_stroke(centers, "rengongzhineng")
                mx = sum(p["x"] for p in raw_rgzn) / len(raw_rgzn)
                my = sum(p["y"] for p in raw_rgzn) / len(raw_rgzn)
                shrunk_rgzn = [
                    {"x": mx + 0.66 * (p["x"] - mx), "y": my + 0.68 * (p["y"] - my), "t": p["t"]}
                    for p in raw_rgzn
                ]
                c_shrunk = c_dec.decode_pinyin(
                    {"mode": "touch", "points": {"touch": shrunk_rgzn}},
                    keys,
                    top_k=6,
                )
                self.assertIn("ren'gong'zhi'neng", [x.text for x in c_shrunk])

            # Verify rerank_pinyin_paths_with_rime uses known_phrase_fn instead of penalizing prefix-sharing words
            class _PrefixWordRime:
                def __init__(self) -> None:
                    self.code = ""
                def clear_composition(self, _sid: int) -> None:
                    self.code = ""
                def set_input(self, _sid: int, code: str) -> bool:
                    self.code = code
                    return True
                def get_context_snapshot(self, _sid: int):
                    from keyboard_buddy.rime_api import CandidateItem, ContextSnapshot
                    mapping = {
                        "dan'wan'lun'po": ["弹丸论破", "弹丸", "但愿"],
                        "da'nan'lu'mo": ["大南路摸", "大南", "大男"],
                    }
                    cands = [CandidateItem(text=w, comment="") for w in mapping.get(self.code, [])]
                    return ContextSnapshot(True, self.code, len(self.code), 5, 0, True, 0, cands)

            known = {"dan'wan'lun'po"}
            rr = ibus_engine.rerank_pinyin_paths_with_rime(
                _PrefixWordRime(),  # type: ignore[arg-type]
                1,
                [
                    ibus_engine.DecodedCandidate("da'nan'lu'mo", cost=3.50, spatial_cost=2.50, prior_cost=1.00),
                    ibus_engine.DecodedCandidate("dan'wan'lun'po", cost=3.95, spatial_cost=2.95, prior_cost=1.00),
                ],
                known_phrase_fn=lambda sk: sk in known,
            )
            self.assertIsNotNone(rr)
            self.assertEqual(rr.best_pinyin, "dan'wan'lun'po")
            self.assertEqual(rr.override_page0[0], "弹丸论破")

    def test_release_check_accepts_bundle_manifest(self):
        node_bin = shutil.which("node") or str(Path.home() / ".local" / "bin" / "node")
        if not Path(node_bin).is_file():
            self.skipTest("node binary not found")
        result = subprocess.run([node_bin, "scripts/check-release.mjs"], cwd=REPO_ROOT, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


    def test_voice_offline_bundle_validation_and_dual_mode_state(self):
        import asyncio
        import gzip
        import hashlib
        import io
        import tarfile
        from keyboard_buddy.bundles import (
            download_and_install_bundle,
            get_bundle_statuses,
            install_bundle_archive,
            is_voice_offline_bundle_ready,
            remove_bundle,
        )
        from keyboard_buddy.paths import KBPaths
        from keyboard_buddy.plugin import Plugin

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            data_dir = root / "data"
            plugin_copy = root / "plugin"
            shutil.copytree(REPO_ROOT / "config", plugin_copy / "config")
            shutil.copytree(REPO_ROOT / "ibus", plugin_copy / "ibus")
            paths = KBPaths.resolve(data_dir)

            # Build a minimal valid ELF64 synthetic voice-zh-offline bundle archive
            elf64_stub = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56
            members = {
                "libkb_voice_offline.so": elf64_stub,
                "libsherpa-onnx-c-api.so": elf64_stub,
                "libonnxruntime.so": elf64_stub,
                "firered_stream_vad.aicv": b"AICV\x01\x00\x00\x00",
                "lexicon.aicl": b"AICL\x01\x00\x00\x00",
                "bert_mlm.aicb": b"AICB\x01\x00\x00\x00",
                "firered_punc.aicb": b"AICB\x01\x00\x00\x00",
                "paraformer/model.int8.onnx": b"ONNX",
                "paraformer/tokens.txt": b"<blk> 0\n",
                "THIRD_PARTY_NOTICES.txt": b"Apache-2.0 AND MIT\n",
            }
            arc_buf = io.BytesIO()
            with gzip.GzipFile(filename="", mode="wb", fileobj=arc_buf, mtime=0) as gz:
                with tarfile.open(mode="w", fileobj=gz) as tf:
                    for rel, body in members.items():
                        ti = tarfile.TarInfo(name=rel)
                        ti.size = len(body)
                        ti.mode = 0o755 if rel.endswith(".so") else 0o644
                        tf.addfile(ti, io.BytesIO(body))
            arc_bytes = arc_buf.getvalue()
            arc_sha = hashlib.sha256(arc_bytes).hexdigest()

            manifest = json.loads((REPO_ROOT / "config/bundles-manifest.json").read_text(encoding="utf-8"))
            manifest["bundles"]["voice-zh-offline"]["sha256"] = arc_sha
            manifest["bundles"]["voice-zh-offline"]["size"] = len(arc_bytes)
            (plugin_copy / "config/bundles-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

            # Stage archive in cache_dir so download_and_install_bundle installs offline without network/CDN
            paths.cache_dir.mkdir(parents=True, exist_ok=True)
            cached_tar = paths.cache_dir / manifest["bundles"]["voice-zh-offline"]["filename"]
            cached_tar.write_bytes(arc_bytes)

            plug = Plugin(plugin_dir=plugin_copy, data_dir=data_dir)
            st0 = asyncio.run(plug.get_state())
            self.assertEqual(st0["voice"]["offlineInstalled"], False)
            self.assertEqual(st0["voice"]["mode"], "local")

            download_and_install_bundle(plugin_copy, paths, "voice-zh-offline")
            self.assertTrue(is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline"))
            statuses = {b["id"]: b for b in get_bundle_statuses(plugin_copy, paths)}
            self.assertTrue(statuses["voice-zh-offline"]["installed"])

            st1 = asyncio.run(plug.set_voice_config({"mode": "online", "provider": "openai_compat"}))
            self.assertEqual(st1["voice"]["mode"], "online")
            self.assertEqual(st1["voice"]["offlineInstalled"], True)

            st2 = asyncio.run(plug.set_voice_config({"mode": "local"}))
            self.assertEqual(st2["voice"]["mode"], "local")

            remove_bundle(paths, "voice-zh-offline")
            self.assertFalse(is_voice_offline_bundle_ready(paths.bundles_dir / "voice-zh-offline"))


    def test_voice_start_forwards_and_sanitizes_input_context(self) -> None:
        from unittest import mock

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            plug = Plugin(plugin_dir=REPO_ROOT, data_dir=root / "data")
            captured: list[dict] = []

            async def fake_ensure(_paths):
                return True

            async def fake_send(_sock, payload, _timeout=2.0):
                captured.append(dict(payload))
                return {"ok": True, "sessionId": 9, "inputContext": payload.get("inputContext")}

            with mock.patch.object(plug, "_ensure_core_daemon", side_effect=fake_ensure), mock.patch(
                "keyboard_buddy.rpc_host.async_send_ibus_command", side_effect=fake_send
            ):
                r1 = asyncio.run(plug.voice_start("osk_touch", False, "search"))
                self.assertTrue(r1["ok"])
                self.assertEqual(captured[-1]["inputContext"], "search")

                r2 = asyncio.run(plug.voice_start("osk_pad_key", False, "BROWSER"))
                self.assertEqual(captured[-1]["inputContext"], "browser")

                r3 = asyncio.run(plug.voice_start("gamepad_chord", False, "invalid_unknown"))
                self.assertEqual(captured[-1]["inputContext"], "prose")


if __name__ == "__main__":
    unittest.main()
