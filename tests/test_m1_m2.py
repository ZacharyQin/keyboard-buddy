"""Unit tests for M1 (librime runtime + ctypes) and M2 (IBus launcher fallback + Steam OSK paging)."""
from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))
sys.path.insert(0, str(REPO_ROOT / "ibus"))

from keyboard_buddy.ibus_service import render_dropin_content, sync_ibus_assets
from keyboard_buddy.paths import KBPaths, clean_subprocess_env, save_state
from keyboard_buddy.rime_api import CandidateItem, RimeLibrary
from keyboard_buddy.version import __version__
import engine as ibus_engine


class TestM1M2(unittest.TestCase):
    def test_version_source_is_used_by_ibus_assets(self):
        self.assertEqual(__version__, "0.1.0")
        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "kb-data")
            sync_ibus_assets(REPO_ROOT, paths)
            self.assertIn(f"<version>{__version__}</version>", paths.ibus_component_xml.read_text(encoding="utf-8"))
            self.assertTrue((paths.ibus_dir / "py_modules" / "keyboard_buddy" / "version.py").is_file())

    def test_clean_subprocess_env_strips_pyinstaller_mei(self):
        old = os.environ.get("LD_LIBRARY_PATH")
        try:
            os.environ["LD_LIBRARY_PATH"] = "/tmp/_MEI12345:/usr/local/lib"
            cleaned = clean_subprocess_env()
            self.assertEqual(cleaned.get("LD_LIBRARY_PATH"), "/usr/local/lib")
            os.environ["LD_LIBRARY_PATH"] = "/tmp/_MEI12345"
            cleaned2 = clean_subprocess_env()
            self.assertNotIn("LD_LIBRARY_PATH", cleaned2)
        finally:
            if old is None:
                os.environ.pop("LD_LIBRARY_PATH", None)
            else:
                os.environ["LD_LIBRARY_PATH"] = old

    def test_steam_osk_lookup_window_paging_math(self):
        cands = [CandidateItem(w) for w in ["一", "二", "三", "四", "五"]]
        # Page 0, has next page
        entries, cursor = ibus_engine.compute_steam_lookup_window(cands, page_no=0, is_last_page=False, highlighted_index=0)
        self.assertEqual(entries, ["一", "二", "三", "四", "五"])
        self.assertEqual(cursor, 0)
        # Page 1, highlighted slot 2 -> cursor_pos=7 so Steam OSK enables LeftBumper (cursor >= 5) and slices [5:10]
        entries2, cursor2 = ibus_engine.compute_steam_lookup_window(cands, page_no=1, is_last_page=False, highlighted_index=2)
        self.assertEqual(entries2[:5], ["", "", "", "", ""])
        self.assertEqual(entries2[5:10], ["一", "二", "三", "四", "五"])
        self.assertEqual(cursor2, 7)
        # Last page with 3 items -> len - P = 3 < 5 so Steam OSK hides RightBumper
        last_cands = [CandidateItem(w) for w in ["甲", "乙", "丙"]]
        entries3, cursor3 = ibus_engine.compute_steam_lookup_window(last_cands, page_no=2, is_last_page=True, highlighted_index=0)
        self.assertEqual(len(entries3), 13)
        self.assertEqual(entries3[10:], ["甲", "乙", "丙"])
        self.assertEqual(cursor3, 10)

    def test_launcher_execs_native_fallback_when_disabled_or_missing_runtime(self):
        with tempfile.TemporaryDirectory() as td:
            tpath = Path(td)
            fake_native = tpath / "fake_native.sh"
            fake_native.write_text("#!/usr/bin/env bash\necho FALLBACK_OK:$*\n", encoding="utf-8")
            fake_native.chmod(0o755)

            paths = KBPaths.resolve(tpath / "kb-data")
            sync_ibus_assets(REPO_ROOT, paths, version="0.1.0")
            self.assertIn("ExecStartPre=-/usr/bin/rm -f %h/.cache/ibus/bus/registry", render_dropin_content(paths.ibus_component_dir))

            env = dict(os.environ)
            env["KB_DATA_DIR"] = str(paths.data_dir)
            env["KB_NATIVE_ENGINE"] = str(fake_native)

            # 1. Missing state.json -> fallback
            r1 = subprocess.run([sys.executable, str(paths.ibus_launcher), "--ibus"], env=env, capture_output=True, text=True, check=True)
            self.assertEqual(r1.stdout.strip(), "FALLBACK_OK:--ibus")

            # 2. Enabled=True, but missing librime.so -> fallback
            save_state(paths, {"enabled": True})
            r2 = subprocess.run([sys.executable, str(paths.ibus_launcher), "--ibus"], env=env, capture_output=True, text=True, check=True)
            self.assertEqual(r2.stdout.strip(), "FALLBACK_OK:--ibus")

    def test_librime_runtime_artifact_deploy_and_decode(self):
        extracted_so = REPO_ROOT / "dist-runtime" / "extracted" / "lib" / "librime.so"
        if not extracted_so.is_file():
            self.skipTest("dist-runtime not built locally")
        shared_dir = REPO_ROOT / "dist-runtime" / "extracted" / "share" / "rime-data"
        with tempfile.TemporaryDirectory() as td:
            user_dir = Path(td) / "rime-user"
            user_dir.mkdir(parents=True)
            # Minimal test schema to verify full deploy +简拼/词组 decoding + traditionalization
            (user_dir / "default.custom.yaml").write_text(
                "patch:\n  schema_list:\n    - schema: kb_mini\n  menu/page_size: 5\n",
                encoding="utf-8",
            )
            (user_dir / "kb_mini.schema.yaml").write_text(
                """schema:
  schema_id: kb_mini
  name: KB Mini
switches:
  - name: traditionalization
    reset: 0
engine:
  processors:
    - speller
    - selector
    - navigator
    - express_editor
  segmentors:
    - abc_segmentor
  translators:
    - script_translator
  filters:
    - simplifier@traditionalize
    - uniquifier
speller:
  alphabet: zyxwvutsrqponmlkjihgfedcba
  delimiter: " '"
  algebra:
    - abbrev/^([a-z]).+$/$1/
translator:
  dictionary: kb_mini
traditionalize:
  option_name: traditionalization
  opencc_config: s2t.json
  tips: none
""",
                encoding="utf-8",
            )
            (user_dir / "kb_mini.dict.yaml").write_text(
                """---
name: kb_mini
version: "1"
sort: by_weight
...
黑神话悟空	hei shen hua wu kong	1000
丝之歌	si zhi ge	900
赛博对账	sai bo dui zhang	800
""",
                encoding="utf-8",
            )
            lib = RimeLibrary(extracted_so)
            self.assertEqual(lib.version(), "1.19.0")
            self.assertTrue(lib.has_module("lua"))
            self.assertTrue(lib.has_module("octagram"))
            self.assertTrue(lib.deploy(shared_dir, user_dir))

            lib.initialize(shared_dir, user_dir)
            try:
                sid = lib.create_session("kb_mini")
                for ch in "hshwk":
                    self.assertTrue(lib.process_key(sid, ord(ch), 0))
                snap = lib.get_context_snapshot(sid)
                self.assertTrue(snap.is_composing)
                self.assertEqual(snap.candidates[0].text, "黑神话悟空")

                # Test OpenCC Simplified -> Traditional switch!
                lib.set_simplified(sid, False)
                snap_trad = lib.get_context_snapshot(sid)
                self.assertEqual(snap_trad.candidates[0].text, "黑神話悟空")

                lib.set_simplified(sid, True)
                self.assertTrue(lib.select_candidate_on_page(sid, 0))
                self.assertEqual(lib.poll_commit(sid), "黑神话悟空")
                lib.destroy_session(sid)
            finally:
                lib.finalize()


if __name__ == "__main__":
    unittest.main()
