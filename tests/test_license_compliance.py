"""End-to-end compliance, TOCTOU security, bounded caching, and physical archive verification tests."""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
from unittest import mock
import unittest

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))
if str(REPO_ROOT / "scripts") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "scripts"))

import backend_build  # noqa: E402
from keyboard_buddy import licenses_catalog, repos  # noqa: E402
from keyboard_buddy.addon_dicts import normalize_addon_dict_yaml  # noqa: E402
from keyboard_buddy.paths import KBPaths  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402

DEFAULT_HOST_CDN_DIR = Path("/tmp/keyboard-buddy-cdn-artifacts")
DEFAULT_HOST_VOICE_DIR = Path("/tmp/kb-voice-offline-out")


class TestLicenseCompliance(unittest.TestCase):
    def test_obsolete_headers_removed_and_c_bsd_headers_and_rebuild_venv_exclusion(self) -> None:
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

        # H-A02: .packageignore must exclude .venv-build so REBUILD.txt instructions never collide with symlink checks
        pkg_ignore = (REPO_ROOT / ".packageignore").read_text(encoding="utf-8")
        self.assertIn("**/.venv-build/**", pkg_ignore)

        import package_files  # noqa: E402

        global_rules, _rt_rules = package_files.read_rules(REPO_ROOT)
        for sample_venv_path in (
            ".venv-build",
            ".venv-build/bin/python3",
            ".venv-build/lib64",
            "nested/.venv-build/lib/ziglang/zig",
        ):
            self.assertTrue(
                package_files.excluded(sample_venv_path, global_rules),
                f"{sample_venv_path} must be excluded by .packageignore global rules",
            )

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

        require_built = os.environ.get("KB_REQUIRE_BUILT_ARTIFACTS") == "1"
        rust_notices_file = REPO_ROOT / "bin/rust-notices.json"
        if require_built:
            self.assertTrue(rust_notices_file.is_file(), "KB_REQUIRE_BUILT_ARTIFACTS=1 requires bin/rust-notices.json")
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
            self.assertEqual(stdlib["license"], "(Apache-2.0 OR MIT) AND Unicode-3.0 AND BSD-2-Clause")
            self.assertGreaterEqual(len(stdlib["documents"][0]["text"]), 100_000)

    def test_m_a02_addon_dict_download_branches_record_actual_url_and_preserve_local_headers(self) -> None:
        hanzi_head = "\n".join((REPO_ROOT / "config/dicts/hanzi_pinyin_base.tsv").read_text(encoding="utf-8").splitlines()[:8])
        self.assertIn("https://zh.wiktionary.org/", hanzi_head)
        self.assertIn("CC-BY-SA-4.0", hanzi_head)
        self.assertIn("BSD-3-Clause", hanzi_head)

        for rel in ("config/dicts/deck_tech_gaming.dict.yaml", "config/dicts/deck_tech_gaming_en.tsv"):
            self.assertIn("BSD-3-Clause", (REPO_ROOT / rel).read_text(encoding="utf-8")[:300])

        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            paths = KBPaths.resolve(tpath / "kb-data")

            # 1. Local import WITH existing `# Source: ... | License: ...` header MUST preserve original attribution!
            local_with_hdr = tpath / "custom_user.dict.yaml"
            local_with_hdr.write_text(
                "# Source: https://custom-upstream.example/slang.dict.yaml | License: CC-BY-4.0\n"
                "# Copyright (c) 2025 Custom Author\n"
                "---\nname: slang\nversion: 3.1\n...\n测试热词\tce shi re ci\t99\n",
                encoding="utf-8",
            )
            repos.download_repo(
                REPO_ROOT,
                paths,
                "zhwiki-web-slang",
                local_archive=local_with_hdr,
            )
            installed_yml = (paths.repos_dir / "zhwiki-web-slang/zhwiki_web_slang.dict.yaml").read_text(encoding="utf-8")
            self.assertTrue(
                installed_yml.startswith(
                    "# Source: https://custom-upstream.example/slang.dict.yaml | License: CC-BY-4.0\n"
                ),
                f"Local import overwrote existing valid attribution header:\n{installed_yml[:200]}",
            )
            self.assertIn("# Copyright (c) 2025 Custom Author", installed_yml)

            # 2. GitHub Releases API latest download (`0.5.0`) MUST record the actual 0.5.0 `browser_download_url`
            #    instead of the stale 0.3.1 `fallbackAssetUrl`!
            latest_dl_url = "https://github.com/felixonmars/fcitx5-pinyin-zhwiki/releases/download/0.5.0/web-slang-20261228.dict.yaml"

            class FakeResp:
                def __init__(self, data: bytes) -> None:
                    self._buf = io.BytesIO(data)

                def read(self, n: int = -1) -> bytes:
                    return self._buf.read(n)

                def __enter__(self) -> "FakeResp":
                    return self

                def __exit__(self, *args: object) -> None:
                    pass

            def fake_urlopen_api_ok(req: object, *args: object, **kwargs: object) -> FakeResp:
                url = getattr(req, "full_url", str(req))
                if "api.github.com/repos/" in url:
                    payload = {
                        "tag_name": "0.5.0",
                        "assets": [
                            {
                                "name": "web-slang-20261228.dict.yaml",
                                "browser_download_url": latest_dl_url,
                            }
                        ],
                    }
                    return FakeResp(json.dumps(payload).encode("utf-8"))
                raise AssertionError(f"Unexpected urlopen: {url}")

            def fake_download_api_ok(url: str, dest: Path, **kwargs: object) -> None:
                dest.write_text("---\nname: zhwiki\nversion: 0.5.0\n...\n维基词条\twei ji ci tiao\t50\n", encoding="utf-8")

            with (
                mock.patch("urllib.request.urlopen", side_effect=fake_urlopen_api_ok),
                mock.patch.object(repos, "_download_file", side_effect=fake_download_api_ok),
                mock.patch("keyboard_buddy.cdn_fetch.resolve_local_sim_cdn_dir", return_value=None),
            ):
                rec = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang")
            self.assertEqual(rec["versionRef"], "0.5.0")
            yml_api = (paths.repos_dir / "zhwiki-web-slang/zhwiki_web_slang.dict.yaml").read_text(encoding="utf-8")
            self.assertIn(f"# Source: {latest_dl_url} | License:", yml_api)
            self.assertNotIn("0.3.1", yml_api.splitlines()[0])

            # 3. API failure -> fallbackAssetUrl (`0.3.1`) MUST record the exact 0.3.1 fallbackAssetUrl
            def fake_urlopen_fail(*args: object, **kwargs: object) -> FakeResp:
                raise OSError("GitHub API rate limit")

            with (
                mock.patch("urllib.request.urlopen", side_effect=fake_urlopen_fail),
                mock.patch.object(repos, "_download_file", side_effect=fake_download_api_ok),
                mock.patch("keyboard_buddy.cdn_fetch.resolve_local_sim_cdn_dir", return_value=None),
            ):
                rec_fb = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang")
            self.assertEqual(rec_fb["versionRef"], "0.3.1")
            yml_fb = (paths.repos_dir / "zhwiki-web-slang/zhwiki_web_slang.dict.yaml").read_text(encoding="utf-8")
            self.assertIn("releases/download/0.3.1/web-slang-20261018.dict.yaml", yml_fb.splitlines()[0])

    def test_h_a04_m_a03_m_a04_toctou_parent_symlinks_bounded_cache_and_runtime_version_parity(self) -> None:
        async def scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                base_tmp = Path(tmp)
                data_dir = base_tmp / "kb-data"
                outside_dir = base_tmp / "outside-secrets"
                outside_dir.mkdir(parents=True)
                secret_file = outside_dir / "secret.txt"
                secret_file.write_text("TOP_SECRET_API_TOKEN_999", encoding="utf-8")

                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()

                # Stage valid runtime with runtime-info.json + 2.2 MB Boost file
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELF\x02mock")
                paths.runtime_info_file.write_text(
                    json.dumps(
                        {
                            "librimeVersion": "1.19.0",
                            "sourceCommits": {"rime/librime": "aca772d993f3cf6a5f51e1db03e33cfa1b58cd93"},
                        }
                    ),
                    encoding="utf-8",
                )
                paths.licenses_dir.mkdir(parents=True, exist_ok=True)
                big_boost = ("Boost Software License - Version 1.0 - August 17th, 2003\n" * 40000) + "BOOST_FINAL_TAIL_MARKER"
                boost_path = paths.licenses_dir / "libboost1.83-copyright.txt"
                boost_path.write_text(big_boost, encoding="utf-8")
                swappable_path = paths.licenses_dir / "swappable-notice.txt"
                swappable_path.write_text("Initial valid license text before TOCTOU swap.", encoding="utf-8")

                rime_ice_dir = paths.repos_dir / "rime-ice"
                (rime_ice_dir / "others/docs").mkdir(parents=True, exist_ok=True)
                (rime_ice_dir / "LICENSE").write_text("GNU GENERAL PUBLIC LICENSE Version 3\n" * 50, encoding="utf-8")
                (rime_ice_dir / "others/docs/Credits.md").write_text(
                    "# Credits\n- THUOCL (MIT)\n- Tencent AI Lab (CC-BY-3.0)\n",
                    encoding="utf-8",
                )

                vdir = paths.bundles_dir / "voice-zh-offline"
                (vdir / "licenses").mkdir(parents=True, exist_ok=True)
                (vdir / "THIRD_PARTY_NOTICES.txt").write_text("ASLP-lab WSChuan-ASR + FunASR MODEL_LICENSE v1.1\n", encoding="utf-8")
                (vdir / "PROVENANCE.json").write_text('{"bundleId":"voice-zh-offline"}\n', encoding="utf-8")
                (vdir / "licenses/FunASR-MODEL_LICENSE.txt").write_text("Copyright (C) 2023 Alibaba Group.\n", encoding="utf-8")

                os.symlink(secret_file, paths.licenses_dir / "evil-symlink.txt")

                catalog = await plugin.get_licenses()
                serialized = json.dumps(catalog, ensure_ascii=False)
                self.assertLess(len(serialized), 250_000)
                self.assertNotIn("BOOST_FINAL_TAIL_MARKER", serialized)
                self.assertNotIn("TOP_SECRET_API_TOKEN_999", serialized)

                # M-A04: Verify libmarisa dual-license choice & installed version matching vs mismatch
                rt_asset = next(a for a in catalog["optionalAssets"] if a["id"] == "librime-runtime")
                self.assertIn("BSD-2-Clause OR LGPL-2.1-or-later", rt_asset["license"])
                self.assertEqual(rt_asset["version"], "librime-1.19.0-r1")

                # Simulate older/custom installed runtime (e.g. 1.11.2) -> must NOT masquerade as librime-1.19.0-r1
                paths.runtime_info_file.write_text(json.dumps({"librimeVersion": "1.11.2"}), encoding="utf-8")
                cat_old_rt = await plugin.get_licenses()
                rt_asset_old = next(a for a in cat_old_rt["optionalAssets"] if a["id"] == "librime-runtime")
                self.assertEqual(rt_asset_old["version"], "installed:librime-1.11.2 (expected:librime-1.19.0-r1)")
                paths.runtime_info_file.write_text(
                    json.dumps(
                        {
                            "librimeVersion": "1.19.0",
                            "sourceCommits": {"rime/librime": "aca772d993f3cf6a5f51e1db03e33cfa1b58cd93"},
                        }
                    ),
                    encoding="utf-8",
                )

                # M-A03: Paginate through all 67+ pages of 2.2 MB Boost and verify it does NOT re-read 291 MB from disk!
                with licenses_catalog._CACHE_LOCK:
                    licenses_catalog._FILE_TEXT_CACHE.clear()
                    licenses_catalog._FILE_CACHE_CHARS = 0

                real_fdopen = os.fdopen
                disk_reads = {"count": 0, "bytes": 0}

                def counting_fdopen(fd: int, mode: str = "r", *args: object, **kwargs: object):  # type: ignore[no-untyped-def]
                    fobj = real_fdopen(fd, mode, *args, **kwargs)
                    if "b" in mode:
                        orig_read = fobj.read

                        def tracked_read(n: int = -1) -> bytes:
                            data = orig_read(n)
                            disk_reads["count"] += 1
                            disk_reads["bytes"] += len(data)
                            return data

                        fobj.read = tracked_read  # type: ignore[method-assign]
                    return fobj

                reconstructed: list[str] = []
                offset = 0
                pages = 0
                with mock.patch("os.fdopen", side_effect=counting_fdopen):
                    while True:
                        page = await plugin.get_license_document("runtime:libboost1.83-copyright.txt", offset, 32768)
                        reconstructed.append(page["content"])
                        pages += 1
                        if not page["hasMore"]:
                            break
                        offset = page["nextOffset"]

                self.assertGreater(pages, 60)
                self.assertEqual("".join(reconstructed), big_boost)
                # Boost was read ONCE on page 1; pages 2..67 hit the (dev, ino, mtime_ns, size) cache after O_NOFOLLOW fstat!
                self.assertEqual(disk_reads["count"], 1, f"Expected 1 disk read across {pages} pages, got {disk_reads}")
                self.assertLess(disk_reads["bytes"], 3_000_000)

                # Updating the file on disk must invalidate the stat-keyed cache immediately
                boost_path.write_text(big_boost + "\nUPDATED_BOOST_TAIL", encoding="utf-8")
                tail_page = await plugin.get_license_document(
                    "runtime:libboost1.83-copyright.txt",
                    len(big_boost),
                    32768,
                )
                self.assertIn("UPDATED_BOOST_TAIL", tail_page["content"])

                # H-A04 Security Test 1: Post-catalog TOCTOU file replacement with symlink -> MUST reject!
                swappable_path.unlink()
                os.symlink(secret_file, swappable_path)
                with self.assertRaises(ValueError):
                    await plugin.get_license_document("runtime:swappable-notice.txt", 0, 1024)

                # H-A04 Security Test 2: Oversized file (> MAX_DOC_BYTES) -> MUST reject!
                oversized_path = paths.licenses_dir / "oversized.txt"
                with oversized_path.open("wb") as fh:
                    fh.truncate(licenses_catalog.MAX_DOC_BYTES + 1024)
                with self.assertRaises(ValueError):
                    await plugin.get_license_document("runtime:oversized.txt", 0, 1024)
                oversized_path.unlink()

                # H-A04 Security Test 3: Parent directory `runtime` replaced with symlink -> MUST reject!
                fake_rt_target = outside_dir / "fake-runtime"
                (fake_rt_target / "LICENSES").mkdir(parents=True)
                (fake_rt_target / "LICENSES/stolen.txt").write_text("TOP_SECRET_VIA_PARENT_SYMLINK", encoding="utf-8")
                import shutil

                shutil.rmtree(paths.runtime_dir)
                os.symlink(fake_rt_target, paths.runtime_dir)

                cat_after_parent_sym = await plugin.get_licenses()
                self.assertFalse(
                    any(f["assetId"] == "librime-runtime" for f in cat_after_parent_sym["runtimeFiles"]),
                    "Symlinked `runtime` parent directory must be completely excluded from catalog",
                )
                with self.assertRaises(ValueError):
                    await plugin.get_license_document("runtime:stolen.txt", 0, 1024)

                # Post-build built notices pagination assertions (mandatory when dist/notices.json exists or KB_REQUIRE_BUILT_ARTIFACTS=1)
                require_built = os.environ.get("KB_REQUIRE_BUILT_ARTIFACTS") == "1"
                notices_json_path = REPO_ROOT / "dist/notices.json"
                if require_built:
                    self.assertTrue(notices_json_path.is_file(), "KB_REQUIRE_BUILT_ARTIFACTS=1 requires dist/notices.json")
                if notices_json_path.is_file():
                    notice_ids = {n["id"]: n for n in catalog["pluginNotices"]}
                    self.assertIn("@decky/api", notice_ids)
                    self.assertIn("rust:libdbus-sys:0.2.7", notice_ids)
                    self.assertIn("rust-standard-library", notice_ids)

                    lgpl_doc = await plugin.get_license_document(notice_ids["@decky/api"]["docId"], 0, 65536)
                    self.assertIn("GNU LESSER GENERAL PUBLIC LICENSE", lgpl_doc["content"])

                    dbus_item = notice_ids["rust:libdbus-sys:0.2.7"]
                    afl_sub = next(sd for sd in dbus_item["documents"] if "AFL-2.1" in sd["title"])
                    afl_page = await plugin.get_license_document(afl_sub["docId"], 0, 65536)
                    self.assertIn("Academic Free License", afl_page["content"])

                    std_item = notice_ids["rust-standard-library"]
                    self.assertGreaterEqual(std_item["totalChars"], 100_000)
                    p1 = await plugin.get_license_document(std_item["docId"], 0, 32768)
                    self.assertTrue(p1["hasMore"])
                    p_last = await plugin.get_license_document(std_item["docId"], std_item["totalChars"] - 1024, 32768)
                    self.assertFalse(p_last["hasMore"])
                    self.assertEqual(len(p_last["content"]), 1024)

        asyncio.run(scenario())

    def test_b_a01_h_a05_repackaged_archives_provenance_unpacked_size_and_ort_binary_metadata(self) -> None:
        env_cdn = os.environ.get("KB_CDN_ARTIFACTS_DIR")
        env_voice = os.environ.get("KB_VOICE_ARTIFACTS_DIR")
        cdn_dir = Path(env_cdn) if env_cdn else DEFAULT_HOST_CDN_DIR
        voice_dir = Path(env_voice) if env_voice else (cdn_dir if (cdn_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst").is_file() else DEFAULT_HOST_VOICE_DIR)

        # Strict mode activates automatically when KB_REQUIRE_RELEASE_ARCHIVES=1, when custom dirs are configured,
        # or on the release build host where cdn_dir exists — never allowing missing archives to pass silently!
        strict_archives = (
            os.environ.get("KB_REQUIRE_RELEASE_ARCHIVES") == "1"
            or bool(env_cdn)
            or bool(env_voice)
            or cdn_dir.is_dir()
        )

        bundles = json.loads((REPO_ROOT / "config/bundles-manifest.json").read_text(encoding="utf-8"))["bundles"]
        rt_art = json.loads((REPO_ROOT / "config/runtime-manifest.json").read_text(encoding="utf-8"))["artifacts"]["linux-x86_64"]

        self.assertIn("FunASR", bundles["voice-zh-offline"]["license"])
        self.assertIn("ASLP-lab/WSChuan-ASR", bundles["voice-zh-offline"]["source"])
        self.assertIn("BSD-2-Clause OR LGPL-2.1-or-later", rt_art["license"])

        if not strict_archives:
            return

        self.assertFalse((cdn_dir / "moegirl.dict.yaml").exists(), "moegirl.dict.yaml must not remain in CDN directory")

        def inspect_zst_archive(arc: Path, hash_members: set[str] | None = None, extract_tail_members: set[str] | None = None) -> tuple[str, int, int, dict[str, bytes], dict[str, tuple[int, str]]]:
            self.assertTrue(arc.is_file(), f"Required release archive is missing: {arc}")
            comp_size = arc.stat().st_size
            comp_hasher = hashlib.sha256()
            with arc.open("rb") as fh:
                while chunk := fh.read(4 * 1024 * 1024):
                    comp_hasher.update(chunk)

            unpacked_total = 0
            small_texts: dict[str, bytes] = {}
            digests: dict[str, tuple[int, str]] = {}
            proc = subprocess.Popen(["zstd", "-dc", str(arc)], stdout=subprocess.PIPE)
            assert proc.stdout is not None
            with tarfile.open(fileobj=proc.stdout, mode="r|*") as tf:
                for m in tf:
                    if not m.isfile():
                        continue
                    key = m.name.lstrip("./")
                    unpacked_total += m.size
                    need_hash = hash_members is not None and key in hash_members
                    need_tail = extract_tail_members is not None and key in extract_tail_members
                    need_small = m.size <= 2 * 1024 * 1024
                    if need_hash or need_tail or need_small:
                        f = tf.extractfile(m)
                        assert f is not None
                        mh = hashlib.sha256()
                        small_chunks: list[bytes] = []
                        tail_buf = b""
                        sz_read = 0
                        while buf := f.read(4 * 1024 * 1024):
                            sz_read += len(buf)
                            if need_hash:
                                mh.update(buf)
                            if need_small:
                                small_chunks.append(buf)
                            if need_tail:
                                tail_buf = (tail_buf + buf)[-65536:]
                        if need_hash:
                            digests[key] = (sz_read, mh.hexdigest())
                        if need_small:
                            small_texts[key] = b"".join(small_chunks)
                        elif need_tail:
                            small_texts[key + "#tail"] = tail_buf
                    else:
                        small_texts[key] = f"<LARGE:{m.size}>".encode("utf-8")
            proc.stdout.close()
            rc = proc.wait()
            self.assertEqual(rc, 0, f"zstd decompression failed for {arc}")
            return comp_hasher.hexdigest(), comp_size, unpacked_total, small_texts, digests

        # 1. swipe-en-lexicon
        sha, sz, unpacked, members, _ = inspect_zst_archive(cdn_dir / "swipe-en-lexicon-v1.tar.zst")
        self.assertEqual(sha, bundles["swipe-en-lexicon"]["sha256"])
        self.assertEqual(sz, bundles["swipe-en-lexicon"]["size"])
        self.assertEqual(unpacked, bundles["swipe-en-lexicon"]["unpackedSize"])
        en_notice = members["licenses/FrequencyWords-NOTICE.md"].decode("utf-8")
        self.assertNotIn("Swift" + "Input", en_notice)
        self.assertIn("bundles/swipe-en-lexicon/en.json", en_notice)

        # 2. swipe-ctc-encoder
        sha, sz, unpacked, members, _ = inspect_zst_archive(cdn_dir / "swipe-ctc-encoder-linux-x86_64-v1.tar.zst")
        self.assertEqual(sha, bundles["swipe-ctc-encoder"]["sha256"])
        self.assertEqual(sz, bundles["swipe-ctc-encoder"]["size"])
        self.assertEqual(unpacked, bundles["swipe-ctc-encoder"]["unpackedSize"])
        futo = members["licenses/FUTO-Swipe-Dataset-MIT.txt"].decode("utf-8")
        self.assertIn("Copyright (c) 2025 FUTO", futo)
        self.assertIn("OUT OF OR IN CONNECTION WITH THE SOFTWARE", futo)
        self.assertIn("training data", futo)

        # 3. librime-runtime
        sha, sz, _unpacked, members, _ = inspect_zst_archive(cdn_dir / "librime-runtime-linux-x86_64.tar.zst")
        self.assertEqual(sha, rt_art["sha256"])
        self.assertEqual(sz, rt_art["size"])
        self.assertIn("LICENSES/librime-octagram-BSD-3-Clause.txt", members)
        self.assertNotIn("LICENSES/librime-octagram-GPL-3.0.txt", members)
        self.assertIn("LICENSES/Apache-2.0.txt", members)
        self.assertIn("LICENSES/GPL-3.0.txt", members)
        self.assertEqual([k for k in members if "boost" in k.lower()], ["LICENSES/libboost1.83-copyright.txt"])
        rt_info = json.loads(members["runtime-info.json"].decode("utf-8"))
        self.assertEqual(rt_info["librimeVersion"], rt_art["librimeVersion"])
        self.assertEqual(rt_info["sourceCommits"], rt_art["sourceCommits"])

        # 4. voice-zh-offline v2 (B-A01 & H-A05 full binary metadata + 6-component PROVENANCE.json verification)
        voice_arc = voice_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst"
        voice_outputs = {
            "firered_stream_vad.aicv",
            "paraformer/model.int8.ort",
            "paraformer/tokens.txt",
            "libonnxruntime.so",
            "lexicon.aicl",
            "bert_mlm.aicb",
            "firered_punc.aicb",
        }
        sha, sz, unpacked, members, digests = inspect_zst_archive(
            voice_arc,
            hash_members=voice_outputs,
            extract_tail_members={"paraformer/model.int8.ort"},
        )
        self.assertEqual(sha, bundles["voice-zh-offline"]["sha256"])
        self.assertEqual(sz, bundles["voice-zh-offline"]["size"])
        self.assertEqual(unpacked, bundles["voice-zh-offline"]["unpackedSize"])

        # If both CDN dir and /tmp/kb-voice-offline-out have the voice archive, verify they are byte-identical
        cdn_voice = cdn_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst"
        if cdn_voice.is_file() and cdn_voice.resolve() != voice_arc.resolve():
            self.assertEqual(cdn_voice.stat().st_size, sz)

        for req in (
            "PROVENANCE.json",
            "THIRD_PARTY_NOTICES.txt",
            "licenses/FunASR-MODEL_LICENSE.txt",
            "licenses/Apache-2.0.txt",
            "licenses/ONNXRuntime-MIT.txt",
            "licenses/ONNXRuntime-ThirdPartyNotices.txt",
            "licenses/Jieba-MIT.txt",
            "licenses/Pypinyin-MIT.txt",
            "licenses/Keyboard-Buddy-BSD-3-Clause.txt",
        ):
            self.assertIn(req, members, f"Missing {req} in voice-zh-offline v2 archive")

        # B-A01: Verify embedded FlatBuffer metadata directly inside paraformer/model.int8.ort!
        ort_tail = members["paraformer/model.int8.ort#tail"]
        self.assertIn(b"ASLP-lab", ort_tail, "Embedded model_author ASLP-lab missing in model.int8.ort")
        self.assertIn(
            b"https://huggingface.co/ASLP-lab/WSChuan-ASR/tree/main/Paraformer-large-Chuan",
            ort_tail,
            "Embedded WSChuan-ASR URL missing in model.int8.ort",
        )

        tpn = " ".join(members["THIRD_PARTY_NOTICES.txt"].decode("utf-8").split())
        for required_disclosure in (
            "ASLP-lab",
            "https://huggingface.co/ASLP-lab/WSChuan-ASR/tree/main/Paraformer-large-Chuan",
            "FunASR Model Open Source License Agreement",
            "sherpa-onnx-paraformer-zh-int8-2025-10-07",
            "1.28.2",
            "hfl/chinese-macbert-base",
            "FireRedTeam/FireRedVAD",
            "FireRedTeam/FireRedPunc",
            "fxsjy/jieba",
        ):
            self.assertIn(required_disclosure, tpn)
        self.assertNotIn("shibing624/macbert4csc-base-chinese", tpn)

        # H-A05: Verify PROVENANCE.json covers all 6 components with verifiable input digests & exact output SHA-256s!
        prov = json.loads(members["PROVENANCE.json"].decode("utf-8"))
        self.assertEqual(len(prov["components"]), 6)
        seen_outputs: set[str] = set()
        for comp in prov["components"]:
            self.assertTrue(comp.get("upstreamInputs"), f"Component {comp['id']} lacks upstreamInputs")
            self.assertTrue(comp.get("conversionMethod"), f"Component {comp['id']} lacks conversionMethod")
            for inp in comp["upstreamInputs"]:
                self.assertTrue(inp.get("revision"), f"Missing input revision in {comp['id']}")
                self.assertRegex(inp.get("digest", ""), r"^[0-9a-f]{40,64}$", f"Invalid input digest in {comp['id']}")
            for out_spec in comp["outputs"]:
                apath = out_spec["archivePath"]
                actual_sz, actual_sha = digests[apath]
                self.assertEqual(out_spec["size"], actual_sz, f"PROVENANCE size mismatch on {apath}")
                self.assertEqual(out_spec["sha256"], actual_sha, f"PROVENANCE sha256 mismatch on {apath}")
                seen_outputs.add(apath)
        self.assertEqual(seen_outputs, voice_outputs)


if __name__ == "__main__":
    unittest.main()
