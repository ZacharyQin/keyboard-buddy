"""Unit & integration tests for M3 (runtime SHA-256 install, repo workspace assembly, custom_phrase, Plugin RPC)."""
from __future__ import annotations

import asyncio
import hashlib
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "py_modules"))

from keyboard_buddy.custom_phrase import delete_phrase, list_phrases, upsert_phrase
from keyboard_buddy.paths import KBPaths, save_state
from keyboard_buddy.plugin import Plugin
from keyboard_buddy.repos import assemble_rime_workspace, detect_base_dictionary, download_repo
from keyboard_buddy.runtime import current_arch_key, download_and_install_runtime, get_runtime_status, install_runtime_archive


class TestM3(unittest.TestCase):
    def test_custom_url_requires_and_checks_sha256(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            plugin_dir = root / "plugin"
            (plugin_dir / "config").mkdir(parents=True)
            archive = root / "runtime.tar.gz"
            payload = b"synthetic librime payload"
            with tarfile.open(archive, "w:gz") as tf:
                info = tarfile.TarInfo("lib/librime.so")
                info.size = len(payload)
                tf.addfile(info, fileobj=__import__("io").BytesIO(payload))
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            (plugin_dir / "config" / "runtime-manifest.json").write_text(
                json.dumps({"artifacts": {current_arch_key(): {
                    "version": "synthetic", "filename": archive.name,
                    "sha256": digest, "size": archive.stat().st_size,
                }}}),
                encoding="utf-8",
            )

            paths = KBPaths.resolve(root / "data")
            with self.assertRaises(ValueError):
                download_and_install_runtime(plugin_dir, paths, archive.as_uri(), custom_sha256="bad")
            self.assertFalse(paths.runtime_dir.exists())

            result = download_and_install_runtime(plugin_dir, paths, archive.as_uri(), custom_sha256=digest)
            self.assertEqual(result["sha256"], digest)
            self.assertTrue(paths.librime_so.is_file())

            paths2 = KBPaths.resolve(root / "data-with-manifest-fallback")
            result2 = download_and_install_runtime(plugin_dir, paths2, archive.as_uri())
            self.assertEqual(result2["sha256"], digest)
            self.assertTrue(paths2.librime_so.is_file())

    def test_custom_phrase_crud_and_validation(self):
        with tempfile.TemporaryDirectory() as td:
            paths = KBPaths.resolve(Path(td) / "kb")
            items = upsert_phrase(paths, "黑神话悟空", "hshwk", 200000)
            self.assertEqual(len(items), 1)
            self.assertEqual(items[0]["word"], "黑神话悟空")
            # Update weight
            items2 = upsert_phrase(paths, "黑神话悟空", "hshwk", 500000)
            self.assertEqual(len(items2), 1)
            self.assertEqual(items2[0]["weight"], 500000)
            # Invalid code rejected
            with self.assertRaises(ValueError):
                upsert_phrase(paths, "测试", "INVALID_123!")
            # Delete
            items3 = delete_phrase(paths, "黑神话悟空", "hshwk")
            self.assertEqual(items3, [])
            self.assertEqual(list_phrases(paths), [])

    def test_runtime_sha256_verification_and_plugin_preview(self):
        tar_path = REPO_ROOT / "dist-runtime" / "librime-runtime-linux-x86_64.tar.gz"
        rime_ice_tar = Path("/tmp/kb-rime-ice.tar.gz")
        if not tar_path.is_file() or not rime_ice_tar.is_file():
            self.skipTest("Runtime or rime-ice archive not cached locally")

        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td) / "kb-data"
            paths = KBPaths.resolve(data_dir)

            # Wrong SHA-256 must fail without polluting runtime_dir
            with self.assertRaises(ValueError):
                install_runtime_archive(tar_path, paths, expected_sha256="0" * 64)
            self.assertFalse(paths.runtime_dir.exists())

            plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
            st0 = asyncio.run(plugin.import_local_runtime(str(tar_path)))
            self.assertTrue(st0["runtime"]["installed"])
            self.assertEqual(st0["runtime"]["librimeVersion"], "1.19.0")

            # Local archive import of rime-ice + custom phrase + deploy + preview
            download_repo(REPO_ROOT, paths, "rime-ice", local_archive=rime_ice_tar)
            save_state(paths, {"activeRepoId": "rime-ice", "activeSchema": "rime_ice"})
            asyncio.run(plugin.save_custom_phrase("赛博对账测试词", "sbdz", 999999))
            st1 = asyncio.run(plugin.redeploy_rime())
            self.assertTrue(st1["deployed"])

            base_dict = detect_base_dictionary(paths.rime_user_dir / "rime_ice.schema.yaml", "rime_ice")
            self.assertEqual(base_dict, "rime_ice")

            prev = asyncio.run(plugin.preview_candidates("sbdz"))
            self.assertEqual(prev["candidates"][0], "赛博对账测试词")

            prev_trad = asyncio.run(plugin.preview_candidates("guojihua", traditional=True))
            self.assertEqual(prev_trad["candidates"][0], "國際化")


if __name__ == "__main__":
    unittest.main()
