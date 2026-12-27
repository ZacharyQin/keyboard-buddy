"""End-to-end compliance & regression tests for Topic A license remediation."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))
if str(REPO_ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "scripts"))

import backend_build  # noqa: E402
from keyboard_buddy.addon_dicts import normalize_addon_dict_yaml  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402


class TestLicenseCompliance(unittest.TestCase):
    def test_obsolete_headers_removed_and_c_bsd_headers_and_rebuild_complete(self) -> None:
        self.assertFalse((REPO_ROOT / "licenses/Decky-API-MIT.txt").exists())
        self.assertFalse((REPO_ROOT / "backend-rs/csrc/c-api.h").exists())
        self.assertFalse((REPO_ROOT / "scripts/build-voice-offline/csrc/c-api.h").exists())
        self.assertNotIn("c-api.h", (REPO_ROOT / "backend-rs/build.rs").read_text(encoding="utf-8"))
        self.assertNotIn("c-api.h", (REPO_ROOT / "scripts/build-voice-offline/build.rs").read_text(encoding="utf-8"))

        for rel in (
            "backend-rs/csrc/para_shim.c",
            "scripts/build-voice-offline/csrc/para_shim.c",
            "backend-rs/csrc/kb_ptrie.c",
            "scripts/build-swipe-ctc/kb_ptrie.c",
        ):
            head = (REPO_ROOT / rel).read_text(encoding="utf-8")[:500]
            self.assertIn("SPDX-License-Identifier: BSD-3-Clause", head, rel)

        rebuild = (REPO_ROOT / "licenses/REBUILD.txt").read_text(encoding="utf-8")
        for needle in (
            "Node.js 22+",
            "pnpm 9+",
            "Python 3.12+",
            "Rust 1.89.0",
            "ziglang==0.14.1",
            "requirements-build.txt",
            "bin/keyboard-buddy-core",
            "AFL-2.1",
            "https://crates.io/api/v1/crates/libdbus-sys/0.2.7/download",
            "third-party/decky-api/tsconfig.json",
            "pnpm link ./third-party/decky-api",
        ):
            self.assertIn(needle, rebuild)

    def test_backend_build_has_no_private_paths_or_stdlib_degradation_and_rust_notices_are_complete(self) -> None:
        bb_src = (REPO_ROOT / "scripts/backend_build.py").read_text(encoding="utf-8")
        self.assertNotIn("/home/builder", bb_src)
        self.assertNotIn("(2, 38)", bb_src)

        # Verify standard_notice refuses missing or truncated COPYRIGHT-library.html (Omission D)
        with tempfile.TemporaryDirectory() as tmp:
            fake_sysroot = Path(tmp) / "sysroot"
            doc_dir = fake_sysroot / "share/doc/rust"
            doc_dir.mkdir(parents=True)
            fake_rustc = Path(tmp) / "fake-rustc"
            fake_rustc.write_text(f"#!/usr/bin/env bash\necho {fake_sysroot}\n", encoding="utf-8")
            fake_rustc.chmod(0o755)
            with self.assertRaises(RuntimeError):
                backend_build.standard_notice({"RUSTC": str(fake_rustc)}, "1.89.0")
            (doc_dir / "COPYRIGHT-library.html").write_text(
                "<h1>Copyright notices for The Rust Standard Library</h1><p>Too short</p>",
                encoding="utf-8",
            )
            with self.assertRaises(ValueError):
                backend_build.standard_notice({"RUSTC": str(fake_rustc)}, "1.89.0")

        rust_notices_file = REPO_ROOT / "bin/rust-notices.json"
        if rust_notices_file.is_file():
            entries = {e["id"]: e for e in json.loads(rust_notices_file.read_text(encoding="utf-8"))["entries"]}
            dbus_sys = entries["rust:libdbus-sys:0.2.7"]
            self.assertEqual(dbus_sys["license"], "Apache-2.0 OR MIT AND AFL-2.1")
            titles = {d["title"]: d["text"] for d in dbus_sys["documents"]}
            self.assertIn("Bundled libdbus COPYING (AFL-2.1 selected)", titles)
            self.assertIn("Bundled libdbus retained source notices", titles)
            self.assertGreater(len(titles["Bundled libdbus retained source notices"]), 100_000)

            for crate_prefix in ("rust:libc:", "rust:itoa:", "rust:serde_core:", "rust:serde_json:", "rust:zmij:"):
                matched = [e for k, e in entries.items() if k.startswith(crate_prefix)]
                self.assertTrue(matched, f"Missing {crate_prefix}")
                self.assertTrue(matched[0]["attribution"].strip(), f"Empty attribution on {crate_prefix}")

            stdlib = entries["rust-standard-library"]
            self.assertGreaterEqual(len(stdlib["documents"][0]["text"]), 100_000)

    def test_dict_headers_and_normalize_addon_dict_yaml_attribution(self) -> None:
        hanzi_head = "\n".join((REPO_ROOT / "config/dicts/hanzi_pinyin_base.tsv").read_text(encoding="utf-8").splitlines()[:8])
        self.assertIn("https://zh.wiktionary.org/", hanzi_head)
        self.assertIn("CC-BY-SA-4.0", hanzi_head)
        self.assertIn("BSD-3-Clause", hanzi_head)

        for rel in ("config/dicts/deck_tech_gaming.dict.yaml", "config/dicts/deck_tech_gaming_en.tsv"):
            self.assertIn("BSD-3-Clause", (REPO_ROOT / rel).read_text(encoding="utf-8")[:300])

        with tempfile.TemporaryDirectory() as tmp:
            raw = Path(tmp) / "raw.dict.yaml"
            dst = Path(tmp) / "out.dict.yaml"
            raw.write_text("# Copyright (c) 2026 Upstream Author\n---\nname: demo\nversion: 2.0\n...\n测试词\tce shi ci\t88\n", encoding="utf-8")
            ver, kept = normalize_addon_dict_yaml(
                raw,
                dst,
                "demo_dict",
                source_url="https://example.org/demo.dict.yaml",
                license_id="CC-BY-SA-4.0",
            )
            self.assertEqual((ver, kept), ("2.0", 1))
            out_txt = dst.read_text(encoding="utf-8")
            self.assertTrue(out_txt.startswith("# Source: https://example.org/demo.dict.yaml | License: CC-BY-SA-4.0\n"))
            self.assertIn("# Copyright (c) 2026 Upstream Author", out_txt)

            # Re-normalizing without explicit args preserves the existing `# Source: ... | License: ...` comment
            dst2 = Path(tmp) / "out2.dict.yaml"
            normalize_addon_dict_yaml(dst, dst2, "demo_dict")
            self.assertTrue(
                dst2.read_text(encoding="utf-8").startswith(
                    "# Source: https://example.org/demo.dict.yaml | License: CC-BY-SA-4.0\n"
                )
            )

    def test_paginated_offline_license_reader_and_strict_whitelist_security(self) -> None:
        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                data_dir = Path(tmp) / "kb-data"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()

                # Stage simulated installed runtime (including a 2.2 MB Boost file!), repo Credits.md, and bundle licenses
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELF\x02mock")
                paths.licenses_dir.mkdir(parents=True, exist_ok=True)
                big_boost = ("Boost Software License - Version 1.0 - August 17th, 2003\n" * 40000) + "BOOST_FINAL_TAIL_MARKER"
                (paths.licenses_dir / "libboost1.83-copyright.txt").write_text(big_boost, encoding="utf-8")

                rime_ice_dir = paths.repos_dir / "rime-ice"
                (rime_ice_dir / "others/docs").mkdir(parents=True, exist_ok=True)
                (rime_ice_dir / "LICENSE").write_text("GNU GENERAL PUBLIC LICENSE Version 3\n" * 50, encoding="utf-8")
                (rime_ice_dir / "others/docs/Credits.md").write_text("# Credits\n- THUOCL (MIT)\n- Tencent AI Lab (CC-BY-3.0)\n", encoding="utf-8")

                vdir = paths.bundles_dir / "voice-zh-offline"
                (vdir / "licenses").mkdir(parents=True, exist_ok=True)
                (vdir / "THIRD_PARTY_NOTICES.txt").write_text("FunASR paraformer-zh MODEL_LICENSE v1.1\n", encoding="utf-8")
                (vdir / "licenses/FunASR-MODEL_LICENSE.txt").write_text("Copyright (C) 2023 Alibaba Group.\n", encoding="utf-8")

                # Secret file outside license directories that must NEVER be readable
                secret_file = data_dir / "voice-secret.json"
                secret_file.write_text('{"apiKey":"sk-TOP-SECRET"}', encoding="utf-8")
                os.symlink(secret_file, paths.licenses_dir / "evil-symlink.txt")

                catalog = await plugin.get_licenses()
                serialized = json.dumps(catalog, ensure_ascii=False)
                # Catalog RPC must stay compact (< 250 KB) even with 2.2 MB Boost + 346 KB Rust stdlib installed!
                self.assertLess(len(serialized), 250_000)
                self.assertNotIn("BOOST_FINAL_TAIL_MARKER", serialized)
                self.assertNotIn("sk-TOP-SECRET", serialized)
                self.assertFalse(any("evil-symlink" in f["name"] for f in catalog["runtimeFiles"]))

                # Optional assets include uninstalled & installed static metadata
                opt_ids = {a["id"] for a in catalog["optionalAssets"]}
                self.assertTrue({"librime-runtime", "swipe-en-lexicon", "swipe-ctc-encoder", "voice-zh-offline"}.issubset(opt_ids))

                # Installed repo exposes both LICENSE and others/docs/Credits.md
                rice = next(r for r in catalog["repositories"] if r["id"] == "rime-ice")
                self.assertTrue(rice["installed"])
                doc_names = {d["name"]: d["docId"] for d in rice["documents"]}
                self.assertIn("LICENSE", doc_names)
                self.assertIn("others/docs/Credits.md", doc_names)
                credits_page = await plugin.get_license_document(doc_names["others/docs/Credits.md"], 0, 32768)
                self.assertIn("Tencent AI Lab", credits_page["content"])

                # Paginate through the entire 2.2 MB Boost document in 32,768-char pages and prove 100% lossless reconstruction
                boost_entry = next(f for f in catalog["runtimeFiles"] if f["name"] == "libboost1.83-copyright.txt")
                self.assertEqual(boost_entry["totalChars"], len(big_boost))
                reconstructed: list[str] = []
                offset = 0
                pages = 0
                while True:
                    page = await plugin.get_license_document(boost_entry["docId"], offset, 32768)
                    reconstructed.append(page["content"])
                    pages += 1
                    if not page["hasMore"]:
                        break
                    offset = page["nextOffset"]
                self.assertGreater(pages, 60)
                self.assertEqual("".join(reconstructed), big_boost)

                # If dist/notices.json is built, also verify full LGPL-2.1, libdbus AFL-2.1, and 346 KB Rust stdlib paging
                notice_ids = {n["id"]: n for n in catalog["pluginNotices"]}
                if "@decky/api" in notice_ids:
                    lgpl_doc = await plugin.get_license_document(notice_ids["@decky/api"]["docId"], 0, 65536)
                    self.assertIn("GNU LESSER GENERAL PUBLIC LICENSE", lgpl_doc["content"])
                if "rust:libdbus-sys:0.2.7" in notice_ids:
                    dbus_item = notice_ids["rust:libdbus-sys:0.2.7"]
                    afl_sub = next(sd for sd in dbus_item["documents"] if "AFL-2.1" in sd["title"])
                    afl_page = await plugin.get_license_document(afl_sub["docId"], 0, 65536)
                    self.assertIn("Academic Free License", afl_page["content"])
                if "rust-standard-library" in notice_ids:
                    std_item = notice_ids["rust-standard-library"]
                    self.assertGreaterEqual(std_item["totalChars"], 100_000)
                    p1 = await plugin.get_license_document(std_item["docId"], 0, 32768)
                    self.assertTrue(p1["hasMore"])
                    p_last = await plugin.get_license_document(std_item["docId"], std_item["totalChars"] - 1024, 32768)
                    self.assertFalse(p_last["hasMore"])
                    self.assertEqual(len(p_last["content"]), 1024)

                # Strict whitelist security checks
                for bad_id in (
                    "",
                    "/etc/passwd",
                    "../voice-secret.json",
                    "runtime:../voice-secret.json",
                    "runtime:evil-symlink.txt",
                    "repo:../../etc:passwd",
                    "bundle:voice-zh-offline:../../voice-secret.json",
                    "notice:nonexistent-package",
                ):
                    with self.assertRaises(ValueError, msg=f"Expected ValueError for {bad_id!r}"):
                        await plugin.get_license_document(bad_id, 0, 1024)
                with self.assertRaises(ValueError):
                    await plugin.get_license_document(boost_entry["docId"], -1, 1024)
                with self.assertRaises(ValueError):
                    await plugin.get_license_document(boost_entry["docId"], 0, 0)

        asyncio.run(scenario())

    def test_repackaged_on_demand_archives_match_manifests_and_notices(self) -> None:
        cdn_dir = Path("/tmp/keyboard-buddy-cdn-artifacts")
        voice_dir = Path("/tmp/kb-voice-offline-out")
        bundles = json.loads((REPO_ROOT / "config/bundles-manifest.json").read_text(encoding="utf-8"))["bundles"]
        rt_art = json.loads((REPO_ROOT / "config/runtime-manifest.json").read_text(encoding="utf-8"))["artifacts"]["linux-x86_64"]

        self.assertIn("FunASR", bundles["voice-zh-offline"]["license"])
        self.assertFalse((cdn_dir / "moegirl.dict.yaml").exists(), "moegirl.dict.yaml must not remain in CDN directory")

        def read_zst_members(arc: Path) -> dict[str, bytes]:
            out: dict[str, bytes] = {}
            proc = subprocess.Popen(["zstd", "-dc", str(arc)], stdout=subprocess.PIPE)
            assert proc.stdout is not None
            with tarfile.open(fileobj=proc.stdout, mode="r|*") as tf:
                for m in tf:
                    if m.isfile():
                        key = m.name.lstrip("./")
                        if m.size <= 4 * 1024 * 1024:
                            f = tf.extractfile(m)
                            out[key] = f.read() if f else b""
                        else:
                            out[key] = f"<LARGE:{m.size}>".encode("utf-8")
            proc.stdout.close()
            proc.wait()
            return out

        if (cdn_dir / "swipe-en-lexicon-v1.tar.zst").is_file():
            arc = cdn_dir / "swipe-en-lexicon-v1.tar.zst"
            self.assertEqual(hashlib.sha256(arc.read_bytes()).hexdigest(), bundles["swipe-en-lexicon"]["sha256"])
            self.assertEqual(arc.stat().st_size, bundles["swipe-en-lexicon"]["size"])
            members = read_zst_members(arc)
            notice = members["licenses/FrequencyWords-NOTICE.md"].decode("utf-8")
            self.assertNotIn("Swift" + "Input", notice)
            self.assertIn("bundles/swipe-en-lexicon/en.json", notice)

        if (cdn_dir / "swipe-ctc-encoder-linux-x86_64-v1.tar.zst").is_file():
            arc = cdn_dir / "swipe-ctc-encoder-linux-x86_64-v1.tar.zst"
            self.assertEqual(hashlib.sha256(arc.read_bytes()).hexdigest(), bundles["swipe-ctc-encoder"]["sha256"])
            self.assertEqual(arc.stat().st_size, bundles["swipe-ctc-encoder"]["size"])
            members = read_zst_members(arc)
            futo = members["licenses/FUTO-Swipe-Dataset-MIT.txt"].decode("utf-8")
            self.assertIn("Copyright (c) 2025 FUTO", futo)
            self.assertIn("OUT OF OR IN CONNECTION WITH THE SOFTWARE", futo)
            self.assertIn("training data", futo)

        if (cdn_dir / "librime-runtime-linux-x86_64.tar.zst").is_file():
            arc = cdn_dir / "librime-runtime-linux-x86_64.tar.zst"
            self.assertEqual(hashlib.sha256(arc.read_bytes()).hexdigest(), rt_art["sha256"])
            self.assertEqual(arc.stat().st_size, rt_art["size"])
            members = read_zst_members(arc)
            self.assertIn("LICENSES/librime-octagram-BSD-3-Clause.txt", members)
            self.assertNotIn("LICENSES/librime-octagram-GPL-3.0.txt", members)
            self.assertIn("LICENSES/Apache-2.0.txt", members)
            self.assertIn("LICENSES/GPL-3.0.txt", members)
            boost_keys = [k for k in members if "boost" in k.lower()]
            self.assertEqual(boost_keys, ["LICENSES/libboost1.83-copyright.txt"])

        if (voice_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst").is_file():
            arc = voice_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst"
            h = hashlib.sha256()
            with arc.open("rb") as fh:
                while buf := fh.read(4 * 1024 * 1024):
                    h.update(buf)
            self.assertEqual(h.hexdigest(), bundles["voice-zh-offline"]["sha256"])
            self.assertEqual(arc.stat().st_size, bundles["voice-zh-offline"]["size"])
            members = read_zst_members(arc)
            for req in (
                "THIRD_PARTY_NOTICES.txt",
                "licenses/FunASR-MODEL_LICENSE.txt",
                "licenses/Apache-2.0.txt",
                "licenses/ONNXRuntime-MIT.txt",
                "licenses/ONNXRuntime-ThirdPartyNotices.txt",
                "licenses/Jieba-MIT.txt",
                "paraformer/model.int8.ort",
                "libonnxruntime.so",
                "bert_mlm.aicb",
                "firered_punc.aicb",
                "firered_stream_vad.aicv",
                "lexicon.aicl",
            ):
                self.assertIn(req, members)
            tpn = members["THIRD_PARTY_NOTICES.txt"].decode("utf-8")
            self.assertIn("FunASR Model Open Source License Agreement", tpn)
            self.assertIn("1.28.2", tpn)
            self.assertIn("hfl/chinese-macbert-base", tpn)
            self.assertNotIn("google-bert/bert-base-chinese", tpn)


if __name__ == "__main__":
    unittest.main()
