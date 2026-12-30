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




    def test_multi_cdn_order_and_zstd_chunked_install(self):
        import asyncio
        import hashlib
        import shutil
        import subprocess
        import tarfile
        from keyboard_buddy.cdn_fetch import (
            DEFAULT_CDN_SOURCES,
            build_asset_candidate_urls,
            extract_tar_any,
            fetch_verified_asset,
            validate_mirror_prefix,
        )
        from keyboard_buddy.plugin import Plugin

        # 1. Verify jsDelivr is prioritized first and Cloudflare R2 is strictly last
        self.assertEqual(DEFAULT_CDN_SOURCES[0][0], "jsdelivr-fastly")
        self.assertEqual(DEFAULT_CDN_SOURCES[1][0], "jsdelivr-gcore")
        self.assertEqual(DEFAULT_CDN_SOURCES[-1][0], "cloudflare-r2")

        cands_small = build_asset_candidate_urls("librime-runtime-linux-x86_64.tar.zst", expected_size=4_000_000)
        self.assertEqual(cands_small[0][0], "jsdelivr-fastly")
        self.assertEqual(cands_small[-1][0], "cloudflare-r2")

        # Unchunked >20 MiB single files automatically skip jsDelivr 403 endpoints
        cands_huge = build_asset_candidate_urls("voice-huge.tar.zst", expected_size=50_000_000)
        self.assertTrue(all(not name.startswith("jsdelivr-") for name, _ in cands_huge))
        self.assertEqual(cands_huge[-1][0], "cloudflare-r2")

        # 2. Mirror prefix security validation
        self.assertEqual(validate_mirror_prefix(" https://gh-proxy.com/ "), "https://gh-proxy.com")
        self.assertEqual(validate_mirror_prefix(""), "")
        for bad in (
            "http://gh-proxy.com",
            "https://localhost",
            "https://127.0.0.1",
            "https://192.168.1.1",
            "https://10.0.0.2",
            "https://user@gh-proxy.com",
            "https://gh-proxy.com:8443",
            "https://gh-proxy.com?x=1",
        ):
            with self.assertRaises(ValueError):
                validate_mirror_prefix(bad)

        # 3. High-compression .tar.zst + multi-chunk assembly & resume + streaming extraction
        zstd_bin = shutil.which("zstd")
        if zstd_bin:
            with tempfile.TemporaryDirectory() as tmp:
                tdir = Path(tmp)
                src_dir = tdir / "src_rt"
                (src_dir / "lib").mkdir(parents=True)
                payload_bytes = (b"ELF-LIBRIME-MOCK-" * 4096)
                (src_dir / "lib" / "librime.so").write_bytes(payload_bytes)

                raw_tar = tdir / "rt.tar"
                with tarfile.open(raw_tar, "w") as tf:
                    tf.add(src_dir / "lib", arcname="lib")
                zst_path = tdir / "rt.tar.zst"
                subprocess.run([zstd_bin, "-f", "-q", "-19", str(raw_tar), "-o", str(zst_path)], check=True)

                zst_bytes = zst_path.read_bytes()
                zst_sha = hashlib.sha256(zst_bytes).hexdigest()

                # Split into 3 shards served from local file:// directory acting as user_cdn_base
                cdn_dir = tdir / "cdn"
                cdn_dir.mkdir()
                mid1 = max(1, len(zst_bytes) // 3)
                mid2 = max(mid1 + 1, (len(zst_bytes) * 2) // 3)
                slices = [zst_bytes[:mid1], zst_bytes[mid1:mid2], zst_bytes[mid2:]]
                chunks_meta = []
                for idx, sb in enumerate(slices):
                    cname = f"rt.tar.zst.part{idx:02d}"
                    (cdn_dir / cname).write_bytes(sb)
                    chunks_meta.append({
                        "filename": cname,
                        "size": len(sb),
                        "sha256": hashlib.sha256(sb).hexdigest(),
                    })

                progress_events = []
                assembled = fetch_verified_asset(
                    asset_id="test-zst-rt",
                    filename="rt.tar.zst",
                    expected_sha256=zst_sha,
                    expected_size=len(zst_bytes),
                    work_dir=tdir / "work",
                    cache_dir=tdir / "cache",
                    chunks=chunks_meta,
                    user_cdn_base=cdn_dir.as_uri(),
                    on_progress=lambda d, t: progress_events.append((d, t)),
                )
                self.assertTrue(assembled.is_file())
                self.assertGreaterEqual(len(progress_events), 3)
                self.assertEqual(progress_events[-1][0], len(zst_bytes))

                out_extract = tdir / "extracted"
                extract_tar_any(assembled, out_extract)
                self.assertEqual((out_extract / "lib" / "librime.so").read_bytes(), payload_bytes)

                # Verifyinstall_runtime_archive accepts .tar.zst directly
                paths = KBPaths.resolve(tdir / "kbdata")
                inst = install_runtime_archive(assembled, paths, expected_sha256=zst_sha, version="zst-v1")
                self.assertEqual(inst["sha256"], zst_sha)
                self.assertTrue(paths.librime_so.is_file())

                # Verify devRecordingEnabled defaults to False & set_bundle_enabled toggles cleanly
                plug = Plugin(plugin_dir=Path(__file__).resolve().parents[1], data_dir=tdir / "kbdata")
                st = asyncio.run(plug.get_state())
                self.assertFalse(st["voice"]["devRecordingEnabled"])
                st_b1 = asyncio.run(plug.set_bundle_enabled("swipe-en-lexicon", True))
                self.assertTrue(any(b["id"] == "swipe-en-lexicon" and b["enabled"] for b in st_b1["bundles"]))
                st_b0 = asyncio.run(plug.set_bundle_enabled("swipe-en-lexicon", False))
                self.assertTrue(any(b["id"] == "swipe-en-lexicon" and not b["enabled"] for b in st_b0["bundles"]))



    def test_isolated_local_sim_cdn_mirror_streaming_and_repo_install(self):
        import hashlib
        import shutil
        import subprocess
        import tarfile
        from keyboard_buddy.cdn_fetch import fetch_verified_asset, resolve_local_sim_cdn_dir
        from keyboard_buddy.repos import download_repo

        zstd_bin = shutil.which("zstd")
        if not zstd_bin:
            self.skipTest("zstd CLI unavailable")

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            kb_data = troot / "keyboard-buddy"
            local_cdn = troot / "keyboard-buddy-local-cdn"
            local_cdn.mkdir(parents=True)
            kb_data.mkdir(parents=True)
            (local_cdn / ".sim-cdn.json").write_text(
                '{"bandwidthMibPerSec": 500.0, "minDurationSec": 0.01}\n',
                encoding="utf-8",
            )

            self.assertEqual(resolve_local_sim_cdn_dir(kb_data), local_cdn)

            # 1. Stage mock runtime .tar.zst in sibling keyboard-buddy-local-cdn
            src_rt = troot / "src_rt"
            (src_rt / "lib").mkdir(parents=True)
            (src_rt / "lib" / "librime.so").write_bytes(b"ELF-MOCK-RIME" * 2048)
            raw_tar = troot / "rt.tar"
            with tarfile.open(raw_tar, "w") as tf:
                tf.add(src_rt / "lib", arcname="lib")
            rt_zst = local_cdn / "librime-runtime-linux-x86_64.tar.zst"
            subprocess.run([zstd_bin, "-f", "-q", "-3", str(raw_tar), "-o", str(rt_zst)], check=True)
            rt_sha = hashlib.sha256(rt_zst.read_bytes()).hexdigest()

            prog = []
            dl = fetch_verified_asset(
                asset_id="sim-rt",
                filename="librime-runtime-linux-x86_64.tar.zst",
                expected_sha256=rt_sha,
                expected_size=rt_zst.stat().st_size,
                work_dir=kb_data,
                cache_dir=kb_data / "cache",
                on_progress=lambda d, t: prog.append((d, t)),
            )
            self.assertTrue(dl.is_file())
            self.assertGreaterEqual(len(prog), 4)
            self.assertEqual(prog[-1][0], rt_zst.stat().st_size)

            # 2. Stage mock rime-ice-snapshot.tar.zst & moegirl.dict.yaml in local_cdn and verify download_repo uses local-sim-cdn
            src_repo = troot / "src_ice"
            src_repo.mkdir()
            (src_repo / "rime_ice.schema.yaml").write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
            repo_tar = troot / "ice.tar"
            with tarfile.open(repo_tar, "w") as tf:
                tf.add(src_repo / "rime_ice.schema.yaml", arcname="rime_ice.schema.yaml")
            subprocess.run(
                [zstd_bin, "-f", "-q", "-3", str(repo_tar), "-o", str(local_cdn / "rime-ice-snapshot.tar.zst")],
                check=True,
            )
            (local_cdn / "moegirl.dict.yaml").write_text("---\nname: moegirl\n...\n测试词\tce shi ci\t100\n", encoding="utf-8")

            paths = KBPaths.resolve(kb_data)
            plugin_root = Path(__file__).resolve().parents[1]
            ice_meta = download_repo(plugin_root, paths, "rime-ice")
            self.assertEqual(ice_meta["versionRef"], "local-sim-cdn")
            self.assertTrue((paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").is_file())

            moe_meta = download_repo(plugin_root, paths, "mw2fcitx-moegirl")
            self.assertEqual(moe_meta["versionRef"], "local-sim-cdn")
            self.assertTrue((paths.repos_dir / "mw2fcitx-moegirl" / "moegirl.dict.yaml").is_file())

    def test_local_sim_cdn_ignores_unopted_xdg_local_share_and_falls_back_on_sha_mismatch(self):
        import hashlib
        import os
        from unittest import mock
        from keyboard_buddy.cdn_fetch import fetch_verified_asset, resolve_local_sim_cdn_dir

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            xdg_share = troot / ".local" / "share"
            live_kb = xdg_share / "keyboard-buddy"
            stale_sim = xdg_share / "keyboard-buddy-local-cdn"
            live_kb.mkdir(parents=True)
            stale_sim.mkdir(parents=True)

            with mock.patch.dict(os.environ, {}, clear=False):
                os.environ.pop("KB_LOCAL_CDN_DIR", None)
                os.environ.pop("KB_ENABLE_LOCAL_SIM_CDN", None)
                self.assertIsNone(resolve_local_sim_cdn_dir(live_kb))

            with mock.patch.dict(os.environ, {"KB_ENABLE_LOCAL_SIM_CDN": "1"}, clear=False):
                self.assertEqual(resolve_local_sim_cdn_dir(live_kb), stale_sim)

            # Even when local_sim_cdn is active, a stale local file with mismatched SHA-256 falls back to network CDN
            sandbox_kb = troot / "sandbox" / "keyboard-buddy"
            sandbox_sim = troot / "sandbox" / "keyboard-buddy-local-cdn"
            sandbox_kb.mkdir(parents=True)
            sandbox_sim.mkdir(parents=True)
            (sandbox_sim / "librime-runtime-linux-x86_64.tar.zst").write_bytes(b"stale-dev-fixture")

            expected_payload = b"fresh-public-cdn-runtime-archive"
            expected_sha = hashlib.sha256(expected_payload).hexdigest()

            def _fake_network_dl(cands, dest, **kwargs):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(expected_payload)
                return cands[0][1] if cands else "https://fastly.jsdelivr.net/mock"

            with mock.patch("keyboard_buddy.cdn_fetch._download_single_with_fallback", side_effect=_fake_network_dl) as m_dl:
                dl_file = fetch_verified_asset(
                    asset_id="fallback-rt",
                    filename="librime-runtime-linux-x86_64.tar.zst",
                    expected_sha256=expected_sha,
                    expected_size=len(expected_payload),
                    work_dir=sandbox_kb,
                    cache_dir=sandbox_kb / "cache",
                )
                self.assertEqual(m_dl.call_count, 1)
                self.assertEqual(dl_file.read_bytes(), expected_payload)

    def test_download_pause_http206_resume_cancel_cleanup_and_resumability_matrix(self):
        import asyncio
        import hashlib
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import os
        import tarfile
        import threading
        from unittest import mock
        from keyboard_buddy.plugin import Plugin
        from keyboard_buddy.repos import is_repo_download_resumable, load_recommended_repos

        plugin_root = Path(__file__).resolve().parents[1]
        catalog = {r["id"]: r for r in load_recommended_repos(plugin_root)}
        self.assertTrue(is_repo_download_resumable(catalog["rime-ice"], prefer_upstream=False))
        self.assertFalse(is_repo_download_resumable(catalog["rime-ice"], prefer_upstream=True))
        self.assertFalse(is_repo_download_resumable(catalog["rime-wanxiang"], prefer_upstream=False))
        self.assertFalse(is_repo_download_resumable(catalog["rime-frost"], prefer_upstream=False))
        self.assertTrue(is_repo_download_resumable(catalog["mw2fcitx-moegirl"], prefer_upstream=False))
        self.assertFalse(is_repo_download_resumable(catalog["deck-tech-gaming"], prefer_upstream=False))

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            # Build a real multi-chunk .tar archive (~768 KiB) for swipe-en-lexicon so 64 KiB reads can pause mid-stream
            bundle_src = troot / "en_src"
            bundle_src.mkdir()
            (bundle_src / "en.json").write_bytes(b'{"entries":[{"w":"hello","f":100},{"w":"steam","f":90}]}' + b" " * (768 * 1024))
            archive_file = troot / "swipe-en-lexicon-v1.tar"
            with tarfile.open(archive_file, "w") as tf:
                tf.add(bundle_src / "en.json", arcname="en.json")
            payload = archive_file.read_bytes()
            payload_sha = hashlib.sha256(payload).hexdigest()

            range_headers_seen = []
            gate_pause_ready = threading.Event()
            allow_rest = threading.Event()

            class RangeHandler(BaseHTTPRequestHandler):
                def log_message(self, *_args):
                    pass

                def do_GET(self):
                    rng = self.headers.get("Range")
                    range_headers_seen.append(rng)
                    start = 0
                    if rng and rng.startswith("bytes="):
                        start = int(rng.split("=", 1)[1].split("-", 1)[0])
                        self.send_response(206)
                        self.send_header("Content-Range", f"bytes {start}-{len(payload)-1}/{len(payload)}")
                    else:
                        self.send_response(200)
                    rem = payload[start:]
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Length", str(len(rem)))
                    self.end_headers()
                    off = 0
                    chunk_len = 64 * 1024
                    while off < len(rem):
                        piece = rem[off : off + chunk_len]
                        try:
                            self.wfile.write(piece)
                            self.wfile.flush()
                        except OSError:
                            return
                        off += len(piece)
                        if start == 0 and off >= 192 * 1024 and not allow_rest.is_set():
                            gate_pause_ready.set()
                            allow_rest.wait(timeout=4.0)

            srv = ThreadingHTTPServer(("127.0.0.1", 0), RangeHandler)
            port = srv.server_address[1]
            srv_thread = threading.Thread(target=srv.serve_forever, daemon=True)
            srv_thread.start()

            try:
                async def run_scenario():
                    kb_data = troot / "kb-data"
                    plugin = Plugin(plugin_dir=plugin_root, data_dir=kb_data)
                    async def _noop_reconcile(*_a, **_kw):
                        return {"ok": True}
                    plugin._host.reconcile_ibus = _noop_reconcile  # type: ignore[method-assign]

                    url = f"http://127.0.0.1:{port}/swipe-en-lexicon-v1.tar"
                    with mock.patch("keyboard_buddy.cdn_fetch.build_asset_candidate_urls", return_value=[("local-range", url)]):
                        # 1) Start download and pause mid-stream
                        dl_task = asyncio.create_task(plugin.install_bundle("swipe-en-lexicon", url, payload_sha))
                        await asyncio.to_thread(gate_pause_ready.wait, 3.0)
                        st_paused = await plugin.pause_download_task()
                        st_ret = await dl_task
                        self.assertEqual(st_paused["task"]["status"], "paused")
                        self.assertEqual(st_ret["task"]["status"], "paused")
                        self.assertEqual(st_ret["task"]["targetId"], "swipe-en-lexicon")
                        self.assertTrue(st_ret["task"]["resumable"])
                        part_files = list((kb_data / "cache").glob(".resume-bundle-swipe-en-lexicon-*.part"))
                        self.assertEqual(len(part_files), 1)
                        paused_bytes = part_files[0].stat().st_size
                        self.assertGreaterEqual(paused_bytes, 128 * 1024)
                        self.assertLess(paused_bytes, len(payload))

                        # 2) Resume -> verifies HTTP Range header sent, completes install, and cleans .resume-* file!
                        allow_rest.set()
                        st_done = await plugin.install_bundle("swipe-en-lexicon", url, payload_sha)
                        self.assertEqual(st_done["task"]["status"], "idle")
                        self.assertEqual(st_done["task"]["phase"], "done")
                        self.assertTrue(any(h and h.startswith(f"bytes={paused_bytes}-") for h in range_headers_seen))
                        self.assertTrue((kb_data / "bundles" / "swipe-en-lexicon" / "en.json").is_file())
                        self.assertEqual(list((kb_data / "cache").glob(".resume-*")), [])

                        # 3) Pause then Cancel -> purges 100% of .resume-* partial files!
                        await plugin.remove_bundle("swipe-en-lexicon")
                        gate_pause_ready.clear()
                        allow_rest.clear()
                        dl_task2 = asyncio.create_task(plugin.install_bundle("swipe-en-lexicon", url, payload_sha))
                        await asyncio.to_thread(gate_pause_ready.wait, 3.0)
                        await plugin.pause_download_task()
                        await dl_task2
                        self.assertEqual(len(list((kb_data / "cache").glob(".resume-bundle-swipe-en-lexicon-*.part"))), 1)
                        st_cancelled = await plugin.cancel_download_task()
                        self.assertEqual(st_cancelled["task"]["status"], "idle")
                        self.assertEqual(list((kb_data / "cache").glob(".resume-*")), [])
                        self.assertFalse((kb_data / "bundles" / "swipe-en-lexicon").exists())

                        # 4) Cancel directly mid-stream while running -> purges 100% of partial files immediately!
                        gate_pause_ready.clear()
                        allow_rest.clear()
                        dl_task3 = asyncio.create_task(plugin.install_bundle("swipe-en-lexicon", url, payload_sha))
                        await asyncio.to_thread(gate_pause_ready.wait, 3.0)
                        st_cancel_live = await plugin.cancel_download_task()
                        await dl_task3
                        self.assertEqual(st_cancel_live["task"]["status"], "idle")
                        self.assertEqual(list((kb_data / "cache").glob(".resume-*")), [])
                        self.assertFalse((kb_data / "bundles" / "swipe-en-lexicon").exists())

                asyncio.run(run_scenario())
            finally:
                allow_rest.set()
                srv.shutdown()
                srv.server_close()



    def test_orthogonal_lexicon_bootstrap_and_swipe_bundle_decoupling(self):
        from unittest import mock
        import keyboard_buddy.repos as repos_mod

        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            plugin_dir = tdir / "plugin"
            (plugin_dir / "config").mkdir(parents=True)
            (plugin_dir / "ibus").mkdir(parents=True)
            for fn in ("component.xml.in", "launcher.py", "engine.py"):
                src_f = REPO_ROOT / "ibus" / fn
                if src_f.is_file():
                    (plugin_dir / "ibus" / fn).write_bytes(src_f.read_bytes())

            cdn_dir = tdir / "local-cdn"
            cdn_dir.mkdir()

            # Synthetic librime archive
            rt_tar = cdn_dir / "librime-test.tar.gz"
            rt_payload = b"\x7fELF-synthetic-librime"
            with tarfile.open(rt_tar, "w:gz") as tf:
                ti = tarfile.TarInfo("lib/librime.so")
                ti.size = len(rt_payload)
                tf.addfile(ti, fileobj=__import__("io").BytesIO(rt_payload))
            rt_sha = hashlib.sha256(rt_tar.read_bytes()).hexdigest()

            # Synthetic rime-ice archive
            ice_tar = cdn_dir / "rime-ice-snapshot.tar.gz"
            schema_bytes = b"schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n"
            dict_bytes = b"---\nname: rime_ice\nversion: '1'\n...\n\xe6\xb5\x8b\xe8\xaf\x95\tce shi\t100\n"
            with tarfile.open(ice_tar, "w:gz") as tf:
                for name, data in (("rime_ice.schema.yaml", schema_bytes), ("rime_ice.dict.yaml", dict_bytes)):
                    ti = tarfile.TarInfo(name)
                    ti.size = len(data)
                    tf.addfile(ti, fileobj=__import__("io").BytesIO(data))
            ice_sha = hashlib.sha256(ice_tar.read_bytes()).hexdigest()

            # Synthetic swipe-en-lexicon archive
            en_tar = cdn_dir / "swipe-en-lexicon-v1.tar.gz"
            en_bytes = json.dumps({"version": "v1", "entries": [["hello", 1000], ["steam", 900]]}).encode("utf-8")
            with tarfile.open(en_tar, "w:gz") as tf:
                ti = tarfile.TarInfo("en.json")
                ti.size = len(en_bytes)
                tf.addfile(ti, fileobj=__import__("io").BytesIO(en_bytes))
            en_sha = hashlib.sha256(en_tar.read_bytes()).hexdigest()

            (plugin_dir / "config" / "runtime-manifest.json").write_text(
                json.dumps({
                    "cdnBaseUrl": cdn_dir.as_uri(),
                    "artifacts": {
                        current_arch_key(): {
                            "version": "1.19.0-test",
                            "librimeVersion": "1.19.0",
                            "filename": rt_tar.name,
                            "sha256": rt_sha,
                            "size": rt_tar.stat().st_size,
                        }
                    },
                }),
                encoding="utf-8",
            )
            (plugin_dir / "config" / "recommended-repos.json").write_text(
                json.dumps({
                    "repositories": [
                        {
                            "id": "rime-ice",
                            "name": "雾凇拼音",
                            "repository": "iDvel/rime-ice",
                            "url": "https://github.com/iDvel/rime-ice",
                            "kind": "schema-pack",
                            "recommended": True,
                            "defaultSchema": "rime_ice",
                            "license": "GPL-3.0",
                            "description": "test",
                            "cdnFilename": ice_tar.name,
                            "cdnSha256": ice_sha,
                            "estimatedSize": ice_tar.stat().st_size,
                        }
                    ]
                }),
                encoding="utf-8",
            )
            (plugin_dir / "config" / "bundles-manifest.json").write_text(
                json.dumps({
                    "schemaVersion": 1,
                    "cdnBaseUrl": cdn_dir.as_uri(),
                    "bundles": {
                        "swipe-en-lexicon": {
                            "id": "swipe-en-lexicon",
                            "kind": "lexicon-bundle",
                            "name": "English Swipe",
                            "description": "test",
                            "license": "CC-BY-SA-4.0",
                            "source": "https://example.com",
                            "version": "v1",
                            "filename": en_tar.name,
                            "sha256": en_sha,
                            "size": en_tar.stat().st_size,
                            "wordCount": 2,
                        },
                        "swipe-ctc-encoder": {
                            "id": "swipe-ctc-encoder",
                            "kind": "ctc-encoder-bundle",
                            "name": "Neural CTC",
                            "description": "test",
                            "license": "MIT",
                            "source": "https://example.com",
                            "version": "v1",
                            "filename": "missing-ctc.tar.gz",
                            "sha256": "a" * 64,
                            "size": 1234,
                            "wordCount": 0,
                        },
                    },
                }),
                encoding="utf-8",
            )

            # A) Standalone English swipe without Rime lexicon initialized
            en_only_dir = tdir / "data-en-only"
            save_state(KBPaths.resolve(en_only_dir), {"cdnBaseUrl": cdn_dir.as_uri()})
            p_en = Plugin(plugin_dir=plugin_dir, data_dir=en_only_dir)
            st_en = asyncio.run(p_en.install_bundle("swipe-en-lexicon"))
            self.assertFalse(st_en["enabled"])
            self.assertFalse(st_en["runtime"]["installed"])
            self.assertTrue(st_en["swipe"]["enLexiconInstalled"])
            self.assertTrue(st_en["swipe"]["enLexiconEnabled"])
            self.assertTrue(st_en["swipe"]["enabled"])

            # B) Pure Lexicon bootstrap must NOT download swipe-ctc-encoder or force swipeEnabled
            lex_only_dir = tdir / "data-lex-only"
            save_state(KBPaths.resolve(lex_only_dir), {"cdnBaseUrl": cdn_dir.as_uri(), "enabledBundles": []})
            p_lex = Plugin(plugin_dir=plugin_dir, data_dir=lex_only_dir)

            def _fake_deploy(_pdir: Path, paths: KBPaths, *_a: object, **_kw: object) -> None:
                bdir = paths.rime_user_dir / "build"
                bdir.mkdir(parents=True, exist_ok=True)
                (bdir / "default.yaml").write_text("schema_list: [{schema: rime_ice}]\n", encoding="utf-8")

            # Plant an upstream demo custom_phrase.txt inside rime-ice archive or verify fresh bootstrap starts with 0 phrases
            with mock.patch.object(repos_mod, "run_rime_deploy_subprocess", side_effect=_fake_deploy):
                st_lex = asyncio.run(p_lex.bootstrap_core_engine("rime-ice"))
            self.assertEqual(list_phrases(KBPaths.resolve(lex_only_dir)), [])
            # Even if upstream repo ships demo custom_phrase.txt, fresh workspace assembly keeps 0 personal phrases
            fresh_cp_dir = tdir / "data-fresh-zero-phrases"
            fresh_paths = KBPaths.resolve(fresh_cp_dir)
            (fresh_paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
            for src_item in (KBPaths.resolve(lex_only_dir).repos_dir / "rime-ice").iterdir():
                if src_item.is_file():
                    (fresh_paths.repos_dir / "rime-ice" / src_item.name).write_bytes(src_item.read_bytes())
            (fresh_paths.repos_dir / "rime-ice" / "custom_phrase.txt").write_text(
                "# upstream demo\n噷\thm\nGolang\tgolang\n", encoding="utf-8"
            )
            save_state(fresh_paths, {"activeRepoId": "rime-ice", "enabled": True})
            repos_mod.assemble_rime_workspace(plugin_dir, fresh_paths)
            self.assertEqual(list_phrases(fresh_paths), [])

            self.assertTrue(st_lex["enabled"])
            self.assertTrue(st_lex["runtime"]["installed"])
            self.assertTrue(st_lex["deployed"])
            self.assertFalse(st_lex["swipe"]["ctcEncoderInstalled"])
            self.assertFalse(st_lex["swipe"]["enabled"])


    def test_enhancement_dict_addons_sanitization_builtin_and_steam_local_library(self):
        import os
        import struct
        from keyboard_buddy.addon_dicts import normalize_addon_dict_yaml
        from keyboard_buddy.paths import KBPaths, save_state
        from keyboard_buddy.repos import assemble_rime_workspace, download_repo

        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            paths = KBPaths.resolve(tdir / "kb-data")

            # 1. Upstream dict sanitizer fixes `use_preset_vocabulary: true`, uppercase letters, & pure-affix garbage
            raw_dict = tdir / "raw_upstream.dict.yaml"
            raw_dict.write_text(
                "---\nname: luna_pinyin.sogoupopular.current\nversion: \"2026.12.26\"\nsort: by_weight\nuse_preset_vocabulary: true\n...\n"
                "--eh\tE H\n"
                "-ability\tA B I L I T Y\n"
                "A站\tA zhan\n"
                "city不city\tC I T Y bu C I T Y\n"
                "草台班子\tcao tai ban zi\n"
                "女武神\tnü wu shen\t188\n",
                encoding="utf-8",
            )
            clean_dict = tdir / "zhwiki_web_slang.dict.yaml"
            ver, kept = normalize_addon_dict_yaml(raw_dict, clean_dict, "zhwiki_web_slang")
            self.assertEqual(ver, "2026.12.26")
            self.assertEqual(kept, 4)
            clean_txt = clean_dict.read_text(encoding="utf-8")
            self.assertIn("name: zhwiki_web_slang\n", clean_txt)
            self.assertIn("use_preset_vocabulary: false\n", clean_txt)
            self.assertNotIn("--eh", clean_txt)
            self.assertNotIn("-ability", clean_txt)
            self.assertIn("A站\ta zhan\t60\n", clean_txt)
            self.assertIn("city不city\tc i t y bu c i t y\t60\n", clean_txt)
            self.assertIn("女武神\tnv wu shen\t188\n", clean_txt)

            # 2. Built-in `deck-tech-gaming` installs offline with zero network calls
            deck_meta = download_repo(REPO_ROOT, paths, "deck-tech-gaming")
            self.assertTrue(deck_meta["versionRef"].startswith("builtin-"))
            self.assertTrue((paths.repos_dir / "deck-tech-gaming" / "deck_tech_gaming.dict.yaml").is_file())
            self.assertTrue((paths.repos_dir / "deck-tech-gaming" / "en_terms.tsv").is_file())

            # 3. `steam-local-library` extracts localized Chinese & English game titles from binary VDF v42 + acf
            fake_steam = tdir / "FakeSteam"
            (fake_steam / "steamapps").mkdir(parents=True)
            (fake_steam / "appcache" / "appinfo").mkdir(parents=True)
            (fake_steam / "steamapps" / "appmanifest_2379780.acf").write_text(
                '"AppState"\n{\n\t"appid"\t\t"2379780"\n\t"name"\t\t"Balatro"\n}\n',
                encoding="utf-8",
            )
            (fake_steam / "steamapps" / "appmanifest_1493710.acf").write_text(
                '"AppState"\n{\n\t"appid"\t\t"1493710"\n\t"name"\t\t"Proton Experimental"\n}\n',
                encoding="utf-8",
            )

            # Build minimal valid Steam binary AppInfo v42 shard (magic 0x0756442A)
            strs = ["appinfo", "common", "type", "name", "name_localized", "schinese"]
            str_blob = b"\x00".join(s.encode("utf-8") for s in strs) + b"\x00"

            def bvdf_str(kidx: int, val: str) -> bytes:
                return b"\x01" + struct.pack("<I", kidx) + val.encode("utf-8") + b"\x00"

            app1_vdf = (
                b"\x00" + struct.pack("<I", 0)  # appinfo
                + b"\x00" + struct.pack("<I", 1)  # common
                + bvdf_str(2, "Game")
                + bvdf_str(3, "Balatro")
                + b"\x00" + struct.pack("<I", 4)  # name_localized
                + bvdf_str(5, "小丑牌")
                + b"\x08\x08\x08"
            )
            app2_vdf = (
                b"\x00" + struct.pack("<I", 0)
                + b"\x00" + struct.pack("<I", 1)
                + bvdf_str(2, "game")
                + bvdf_str(3, "It Takes Two")
                + b"\x00" + struct.pack("<I", 4)
                + bvdf_str(5, "双人成行")
                + b"\x08\x08\x08"
            )
            b1 = b"\x00" * 20 + app1_vdf
            b2 = b"\x00" * 20 + app2_vdf
            dir1 = struct.pack("<III", 2379780, 0, len(b1)) + b"\x00" * 68
            dir2 = struct.pack("<III", 1426210, len(b1), len(b2)) + b"\x00" * 68
            dir_blob = dir1 + dir2
            data_blob = b1 + b2
            hdr = struct.pack(
                "<9I8s",
                0x0756442A, 1, 0, 256, 2, len(dir_blob), len(strs), len(str_blob), len(data_blob), b"\x00" * 8
            )
            (fake_steam / "appcache" / "appinfo" / "appinfo_00.vdf").write_bytes(hdr + dir_blob + str_blob + data_blob)

            home_steam = tdir / "fake-home" / ".local" / "share"
            home_steam.mkdir(parents=True)
            fake_steam.rename(home_steam / "Steam")
            old_home = os.environ.get("KB_HOME_DIR")
            os.environ["KB_HOME_DIR"] = str(tdir / "fake-home")
            try:
                paths_home = KBPaths.resolve(tdir / "kb-data")
                steam_meta = download_repo(REPO_ROOT, paths_home, "steam-local-library")
            finally:
                if old_home is None:
                    os.environ.pop("KB_HOME_DIR", None)
                else:
                    os.environ["KB_HOME_DIR"] = old_home

            self.assertIn("local-", steam_meta["versionRef"])
            steam_yaml = (paths.repos_dir / "steam-local-library" / "steam_local_library.dict.yaml").read_text(encoding="utf-8")
            self.assertIn("小丑牌\txiao chou pai\t800\n", steam_yaml)
            self.assertIn("双人成行\tshuang ren cheng xing\t320\n", steam_yaml)
            steam_en = (paths.repos_dir / "steam-local-library" / "en_terms.tsv").read_text(encoding="utf-8")
            self.assertIn("balatro\tBalatro\n", steam_en)
            self.assertNotIn("proton", steam_en.lower())

            # 4. Assemble Rime workspace flattens base import_tables + enabled addons into rime_ice.dict.yaml
            # (never wrapping rime_ice inside a 2-level kb_merged_* table that librime DictCompiler wouldn't recurse into!)
            (paths.repos_dir / "rime-ice" / "cn_dicts").mkdir(parents=True, exist_ok=True)
            (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
                "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
                encoding="utf-8",
            )
            (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                "---\nname: rime_ice\nversion: \"2026-01-26\"\nimport_tables:\n  - cn_dicts/8105 # 字表\n  # - cn_dicts/41448\n  - cn_dicts/base # 基础词库\n...\nA\tA\n3D打印\n",
                encoding="utf-8",
            )
            (paths.repos_dir / "rime-ice" / "cn_dicts" / "8105.dict.yaml").write_text(
                "---\nname: 8105\n...\n扎\tzha\t100\n啥\tsha\t100\n",
                encoding="utf-8",
            )
            (paths.repos_dir / "rime-ice" / "cn_dicts" / "base.dict.yaml").write_text(
                "---\nname: base\n...\n双拼\tshuang pin\t200\n",
                encoding="utf-8",
            )
            save_state(
                paths,
                {
                    "activeRepoId": "rime-ice",
                    "enabledAddons": ["deck-tech-gaming", "steam-local-library"],
                },
            )
            assemble_rime_workspace(REPO_ROOT, paths)
            self.assertFalse((paths.rime_user_dir / "kb_merged_rime_ice.dict.yaml").exists())
            patched_base = (paths.rime_user_dir / "rime_ice.dict.yaml").read_text(encoding="utf-8")
            self.assertIn("  - cn_dicts/8105\n", patched_base)
            self.assertIn("  - cn_dicts/base\n", patched_base)
            self.assertNotIn("41448", patched_base)
            self.assertIn("  - deck_tech_gaming\n", patched_base)
            self.assertIn("  - steam_local_library\n", patched_base)
            self.assertIn("3D打印", patched_base)
            from keyboard_buddy.shuangpin import SHUANGPIN_RIME_SCHEMA_IDS
            for custom_fn in ("rime_ice.custom.yaml", *(f"{sid}.custom.yaml" for sid in SHUANGPIN_RIME_SCHEMA_IDS.values())):
                self.assertIn(
                    "translator/dictionary: rime_ice",
                    (paths.rime_user_dir / custom_fn).read_text(encoding="utf-8"),
                )


if __name__ == "__main__":
    unittest.main()
