"""M5/M6 & v2.1 coverage for IPC, bundles, 2-cursor swipe decoding, and dual-engine IBus."""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
from pathlib import Path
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
from keyboard_buddy.swipe_lexicon import get_pinyin_swipe_entries  # noqa: E402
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
                response = send_ibus_command(socket_path, {"text": "x" * (16 * 1024)})
                self.assertFalse(response["ok"])
                self.assertIn("16 KiB", response["error"])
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

    def test_pinyin_lexicon_extracts_custom_and_skips_ascii_english_dict_entries(self):
        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "data")
            paths.rime_user_dir.mkdir(parents=True)
            (paths.rime_user_dir / "demo.dict.yaml").write_text(
                "---\nname: demo\n...\n人工智能\tren gong zhi neng\t200\nhello\thello\t9999\n错误\tbad-code\t999\n",
                encoding="utf-8",
            )
            paths.custom_phrase_file.write_text("我的短语\two de\t1\n", encoding="utf-8")
            version, entries = get_pinyin_swipe_entries(paths)
            values = dict(entries)
            self.assertEqual(version, "pinyin-swipe-r1")
            self.assertEqual(values["rengongzhineng"], 200)
            self.assertNotIn("hello", values)
            self.assertGreaterEqual(values["wode"], 500000)
            cache_mtime = paths.pinyin_swipe_cache_file.stat().st_mtime_ns
            self.assertEqual(get_pinyin_swipe_entries(paths), (version, entries))
            self.assertEqual(cache_mtime, paths.pinyin_swipe_cache_file.stat().st_mtime_ns)

    def test_swipe_decoder_single_and_bimanual_english(self):
        keys, centers = _qwerty_fixture()
        lexicon = [
            ["from", 500000],
            ["you", 450000],
            ["power", 200000],
            ["world", 180000],
            ["form", 120000],
            ["hello", 110000],
            ["help", 105000],
            ["hero", 60000],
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

        # 2. Simultaneous overlapping dual-trackpad ("power": R p->o @ 0..65ms, L w->e->r @ 35..175ms)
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

        # 3. 1-key tap on Left ('e') + multi-key swipe on Right ('h'->'l'->'o') -> "hello"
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

        # 4. Cross-hand temporal phase ordering ("form" vs "from")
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

        # 5. Resting thumb noise on Left ('a' held 650ms) while Right swipes "you"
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

    def test_mandarin_loop_trie_and_rime_reranking(self):
        self.assertGreaterEqual(len(MANDARIN_SYLLABLES), 405)
        self.assertNotIn("hello", MANDARIN_SYLLABLES)
        keys, centers = _qwerty_fixture()
        dec = SwipeDecoder()

        # Both 'xian' and "xi'an" appear in Top-6 syllable paths
        xian_paths = [
            c.text
            for c in dec.decode_pinyin({"mode": "touch", "points": {"touch": _interp_stroke(centers, "xian")}}, keys, 6)
        ]
        self.assertIn("xian", xian_paths)
        self.assertIn("xi'an", xian_paths)

        # Lexical cohesion reranking promotes full 4-char dictionary phrase "人工智能" over fragmented "人工自能"
        rgzn_paths = dec.decode_pinyin(
            {"mode": "touch", "points": {"touch": _interp_stroke(centers, "rengongzhineng")}},
            keys,
            6,
        )
        self.assertIn("ren'gong'zhi'neng", [c.text for c in rgzn_paths])
        fake_rime = _FakeRimeForRerank(
            {
                "ren'gong'zi'neng": ["人工自能", "任公子", "人工", "人", "任"],
                "ren'gong'zhi'neng": ["人工智能", "人工智能编程", "人工智能大模型", "人工智能行业", "人工智能技术"],
            }
        )
        reranked = ibus_engine.rerank_pinyin_paths_with_rime(fake_rime, 1, rgzn_paths)  # type: ignore[arg-type]
        assert reranked is not None
        self.assertEqual(reranked.best_pinyin, "ren'gong'zhi'neng")
        self.assertEqual(reranked.override_page0[0], "人工智能")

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

    def test_english_swipe_session_quickpath_lifecycle(self):
        sess = ibus_engine.EnglishSwipeSession()
        commit1, entries1, cursor1 = sess.begin_swipe(["hello", "help", "hero", "held", "hell", "helm"])
        self.assertEqual(commit1, "hello")
        self.assertEqual(entries1[:5], ["hello", "help", "hero", "held", "hell"])
        self.assertEqual(cursor1, 0)

        # Replace "hello" with slot 1 ("help")
        self.assertEqual(sess.select_slot_on_page(1), (5, "help"))
        self.assertFalse(sess.has_menu)
        self.assertTrue(sess.after_swipe_word)

        # Consecutive swipe prepends smart leading space (" world")
        commit2, _entries2, _cursor2 = sess.begin_swipe(["world", "words", "works"])
        self.assertEqual(commit2, " world")

        # One-tap Backspace deletes the entire just-swiped word including leading space (" world" -> 6 chars)
        self.assertEqual(sess.handle_backspace(), 6)
        self.assertIsNone(sess.handle_backspace())

    def test_dual_engine_component_xml_and_optional_ctc_slot(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            paths = KBPaths.resolve(root / "data")
            # Fallback when optional .so does not exist
            opt_enc = OptionalNativeSoCtcEncoder(root / "nonexistent.so")
            self.assertFalse(opt_enc.available)

            # 1. Neither ready -> desired_ibus_engines is empty
            self.assertEqual(desired_ibus_engines(paths), ())

            # 2. English bundle installed + swipeEnabled -> xkb:us::eng only (works without librime.so)
            en_dir = paths.bundles_dir / "swipe-en-lexicon"
            en_dir.mkdir(parents=True)
            (en_dir / "en.json").write_text('{"version":"v1","entries":[["hello",10]]}', encoding="utf-8")
            save_state(paths, {"swipeEnabled": True, "enabled": False, "enabledBundles": ["swipe-en-lexicon"]})
            self.assertEqual(desired_ibus_engines(paths), ("xkb:us::eng",))
            xml_en = sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn("<name>xkb:us::eng</name>", xml_en)
            self.assertNotIn("<name>pinyin</name>", xml_en)

            # 3. Both Rime and English swipe ready -> both pinyin and xkb:us::eng registered
            paths.librime_so.parent.mkdir(parents=True)
            paths.librime_so.write_bytes(b"stub")
            (paths.rime_user_dir / "build").mkdir(parents=True)
            (paths.rime_user_dir / "build" / "default.yaml").write_text("schema_list: []\n", encoding="utf-8")
            save_state(paths, {"enabled": True})
            self.assertEqual(desired_ibus_engines(paths), ("pinyin", "xkb:us::eng"))
            xml_both = sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn("<name>pinyin</name>", xml_both)
            self.assertIn("<name>xkb:us::eng</name>", xml_both)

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

                # Local fallback decode works when English lexicon is installed and ibus.sock is offline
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

    def test_release_check_accepts_bundle_manifest(self):
        node_bin = shutil.which("node") or str(Path.home() / ".local" / "bin" / "node")
        if not Path(node_bin).is_file():
            self.skipTest("node binary not found")
        result = subprocess.run([node_bin, "scripts/check-release.mjs"], cwd=REPO_ROOT, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
