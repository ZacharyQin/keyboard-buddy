"""Regression tests for deterministic and safe release archives."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
import zipfile

REPO_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO_ROOT / "scripts"))
from package_files import archive_content_manifest, package  # noqa: E402


class TestPackaging(unittest.TestCase):
    def fixture(self):
        temp = tempfile.TemporaryDirectory()
        root = Path(temp.name) / "project"
        shutil.copytree(REPO_ROOT, root, ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc", "dist", "dist-runtime", "node_modules", "target"))
        (root / "dist").mkdir()
        (root / "dist" / "index.js").write_text("console.log('keyboard-buddy');\n", encoding="utf-8")
        (root / "dist" / "notices.json").write_text("{\"entries\": []}\n", encoding="utf-8")
        (root / "bin").mkdir(exist_ok=True)
        (root / "bin" / "keyboard-buddy-core").write_bytes(b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56)
        (root / "bin" / "backend.json").write_text("{\"version\": \"0.1.0\", \"protocol\": 1}\n", encoding="utf-8")
        return temp, root

    def test_runtime_allowlist_and_packageignore(self):
        temp, root = self.fixture()
        with temp:
            (root / "tests" / "fixture-only.txt").write_text("test", encoding="utf-8")
            (root / "scripts" / "fixture-only.mjs").write_text("test", encoding="utf-8")
            runtime, source = package(root)
            with zipfile.ZipFile(runtime) as archive:
                names = set(archive.namelist())
            self.assertTrue(names)
            self.assertTrue(all(name.startswith("keyboard-buddy/") for name in names))
            self.assertNotIn("keyboard-buddy/tests/fixture-only.txt", names)
            self.assertNotIn("keyboard-buddy/scripts/fixture-only.mjs", names)
            self.assertIn("keyboard-buddy/py_modules/keyboard_buddy/version.py", names)
            self.assertIn("keyboard-buddy/bin/keyboard-buddy-core", names)
            self.assertIn("keyboard-buddy/bin/backend.json", names)
            with zipfile.ZipFile(source) as archive:
                self.assertIn("tests/fixture-only.txt", archive.namelist())
                self.assertIn("backend-rs/Cargo.toml", archive.namelist())
                self.assertNotIn("bin/keyboard-buddy-core", archive.namelist())

    def test_rejects_so_and_elf_payloads(self):
        temp, root = self.fixture()
        with temp:
            bad = root / "config" / "bad.so"
            bad.write_bytes(b"not an ELF")
            with self.assertRaises(ValueError):
                package(root)
            bad.unlink()
            bad = root / "config" / "bad.bin"
            bad.write_bytes(b"\x7fELF\x02\x01")
            with self.assertRaises(ValueError):
                package(root)

    def test_tag_mismatch_does_not_overwrite_existing_archive(self):
        temp, root = self.fixture()
        with temp:
            output = root / "dist" / "old.zip"
            output.write_bytes(b"old package")
            with self.assertRaises(ValueError):
                package(root, output, "refs/tags/v9.9.9")
            self.assertEqual(output.read_bytes(), b"old package")

    def test_member_hashes_are_deterministic(self):
        temp, root = self.fixture()
        with temp:
            runtime, source = package(root)
            first_runtime = runtime.read_bytes()
            first_source = source.read_bytes()
            first_manifest = archive_content_manifest(runtime)
            package(root)
            self.assertEqual(first_runtime, runtime.read_bytes())
            self.assertEqual(first_source, source.read_bytes())
            self.assertEqual(first_manifest, archive_content_manifest(runtime))
            self.assertEqual(hashlib.sha256(first_runtime).hexdigest(), hashlib.sha256(runtime.read_bytes()).hexdigest())

    def test_manifest_has_valid_sha256_and_size(self):
        manifest = json.loads((REPO_ROOT / "config" / "runtime-manifest.json").read_text(encoding="utf-8"))
        for artifact in manifest["artifacts"].values():
            self.assertRegex(artifact["sha256"], r"^[0-9a-f]{64}$")
            self.assertGreater(artifact["size"], 0)


if __name__ == "__main__":
    unittest.main()
