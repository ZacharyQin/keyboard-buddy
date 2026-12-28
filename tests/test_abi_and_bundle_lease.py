"""Regression suite for AlmaLinux 8 GLIBC <= 2.28 librime ABI, Wanxiang .gram isolation,
cross-process .lease flock bundle protection, and 1 GiB post-install free disk floor.
"""
from __future__ import annotations

import asyncio
import errno
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))
if str(REPO_ROOT / "scripts" / "build-librime") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "scripts" / "build-librime"))

from keyboard_buddy.bundles import (  # noqa: E402
    BundleInUseError,
    download_and_install_bundle,
    install_bundle_archive,
    is_voice_offline_bundle_ready,
    load_bundles_manifest,
    remove_bundle,
)
from keyboard_buddy.cdn_fetch import sha256_file  # noqa: E402
from keyboard_buddy.paths import (  # noqa: E402
    INSTALL_DISK_MARGIN_BYTES,
    KBPaths,
    MIN_POST_INSTALL_FREE_BYTES,
    compute_install_space_needed,
    ensure_disk_space,
    save_state,
)
from keyboard_buddy.plugin import Plugin  # noqa: E402
from keyboard_buddy.repos import (  # noqa: E402
    assemble_rime_workspace,
    download_repo,
)
import verify_abi  # noqa: E402

DEFAULT_HOST_CDN_DIR = Path("/tmp/keyboard-buddy-cdn-artifacts")


def _build_voice_bundle_tar(dest: Path, marker: bytes = b"V1") -> tuple[str, int]:
    elf64_stub = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56
    members = {
        "libonnxruntime.so": elf64_stub + marker,
        "firered_stream_vad.aicv": b"AICV-" + marker,
        "lexicon.aicl": b"AICL-" + marker,
        "bert_mlm.aicb": b"AICB-MLM-" + marker,
        "firered_punc.aicb": b"AICB-PUNC-" + marker,
        "paraformer/model.int8.ort": b"ORT-MODEL-" + marker,
        "paraformer/tokens.txt": b"<blk> 0\nni 1\nhao 2\n",
    }
    with tarfile.open(dest, mode="w") as tf:
        for rel, body in members.items():
            ti = tarfile.TarInfo(name=rel)
            ti.size = len(body)
            ti.mode = 0o755 if rel.endswith(".so") else 0o644
            tf.addfile(ti, io.BytesIO(body))
    return sha256_file(dest), sum(len(v) for v in members.values())


def _snapshot_tree_digests(root: Path) -> dict[str, tuple[int, str]]:
    snap: dict[str, tuple[int, str]] = {}
    for p in sorted(root.rglob("*")):
        if p.name == ".lease" or not p.is_file() or p.is_symlink():
            continue
        rel = p.relative_to(root).as_posix()
        st = p.stat()
        snap[rel] = (st.st_ino, hashlib.sha256(p.read_bytes()).hexdigest())
    return snap


class AbiStorageAndLeaseTests(unittest.TestCase):
    def test_cross_process_shared_flock_blocks_uninstall_and_overwrite_until_released(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-data")
            arc_v1 = troot / "voice-v1.tar"
            arc_v2 = troot / "voice-v2.tar"
            sha_v1, unp_v1 = _build_voice_bundle_tar(arc_v1, marker=b"ORIGINAL_MMAP_MODEL")
            sha_v2, unp_v2 = _build_voice_bundle_tar(arc_v2, marker=b"UPDATED_MMAP_MODEL")

            class GenerousStatVfs:
                f_bavail = (8 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            with patch("os.statvfs", return_value=GenerousStatVfs()):
                install_bundle_archive(
                    arc_v1,
                    paths,
                    bundle_id="voice-zh-offline",
                    expected_sha256=sha_v1,
                    version="2026.05.1",
                    unpacked_size=unp_v1,
                )
                bundle_dir = paths.bundles_dir / "voice-zh-offline"
                self.assertTrue(is_voice_offline_bundle_ready(bundle_dir))
                pre_snap = _snapshot_tree_digests(bundle_dir)
                self.assertIn("paraformer/model.int8.ort", pre_snap)

                lease_file = bundle_dir / ".lease"
                holder_code = (
                    "import fcntl, os, sys\n"
                    f"fd = os.open({str(lease_file)!r}, os.O_RDONLY | os.O_CREAT | os.O_NOFOLLOW, 0o644)\n"
                    "fcntl.flock(fd, fcntl.LOCK_SH)\n"
                    "sys.stdout.write('LOCK_SH_ACQUIRED\\n')\n"
                    "sys.stdout.flush()\n"
                    "sys.stdin.readline()\n"
                    "fcntl.flock(fd, fcntl.LOCK_UN)\n"
                    "os.close(fd)\n"
                )
                holder = subprocess.Popen(
                    [sys.executable, "-c", holder_code],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                try:
                    assert holder.stdout is not None
                    banner = holder.stdout.readline().strip()
                    self.assertEqual(banner, "LOCK_SH_ACQUIRED")

                    # 1) Direct remove_bundle MUST abort with BundleInUseError and preserve all files & inodes
                    with self.assertRaises(BundleInUseError) as ctx_rm:
                        remove_bundle(paths, "voice-zh-offline")
                    self.assertIn("voice-zh-offline is currently in use", str(ctx_rm.exception))
                    self.assertEqual(_snapshot_tree_digests(bundle_dir), pre_snap)

                    # 2) Plugin.remove_bundle RPC MUST also abort without disabling state or deleting files
                    plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=paths.data_dir)
                    save_state(paths, {"enabledBundles": ["swipe-en-lexicon", "voice-zh-offline"]})
                    with self.assertRaises(BundleInUseError):
                        asyncio.run(plugin.remove_bundle("voice-zh-offline"))
                    self.assertEqual(_snapshot_tree_digests(bundle_dir), pre_snap)

                    # 3) Overwrite reinstall via install_bundle_archive MUST abort, clean .stage, and preserve inodes
                    with self.assertRaises(BundleInUseError) as ctx_ov:
                        install_bundle_archive(
                            arc_v2,
                            paths,
                            bundle_id="voice-zh-offline",
                            expected_sha256=sha_v2,
                            version="2026.05.2",
                            unpacked_size=unp_v2,
                        )
                    self.assertIn("currently in use", str(ctx_ov.exception))
                    self.assertEqual(_snapshot_tree_digests(bundle_dir), pre_snap)
                    leftover_stages = [
                        p.name for p in paths.bundles_dir.iterdir()
                        if ".stage-" in p.name or ".old-" in p.name
                    ]
                    self.assertEqual(leftover_stages, [], "Failed overwrite must clean up temporary .stage dir")
                finally:
                    if holder.stdin is not None:
                        try:
                            holder.stdin.write("release\n")
                            holder.stdin.flush()
                        except OSError:
                            pass
                        holder.stdin.close()
                    holder.wait(timeout=5)
                    if holder.stdout is not None:
                        holder.stdout.close()
                    if holder.stderr is not None:
                        holder.stderr.close()

                # 4) Once external LOCK_SH is released, overwrite reinstall and uninstall succeed immediately!
                res_v2 = install_bundle_archive(
                    arc_v2,
                    paths,
                    bundle_id="voice-zh-offline",
                    expected_sha256=sha_v2,
                    version="2026.05.2",
                    unpacked_size=unp_v2,
                )
                self.assertEqual(res_v2["sha256"], sha_v2)
                self.assertIn(
                    b"UPDATED_MMAP_MODEL",
                    (bundle_dir / "paraformer" / "model.int8.ort").read_bytes(),
                )

                remove_bundle(paths, "voice-zh-offline")
                self.assertFalse(bundle_dir.exists())

    def test_post_install_1gib_free_disk_floor_and_256mib_peak_margin(self) -> None:
        self.assertEqual(MIN_POST_INSTALL_FREE_BYTES, 1024 * 1024 * 1024)
        self.assertEqual(INSTALL_DISK_MARGIN_BYTES, 256 * 1024 * 1024)

        voice_entry = load_bundles_manifest(REPO_ROOT)["bundles"]["voice-zh-offline"]
        arch_sz = int(voice_entry["size"])
        unpacked_sz = int(voice_entry["unpackedSize"])

        needed_pre_dl = compute_install_space_needed(arch_sz, unpacked_sz, archive_already_on_disk=False)
        self.assertEqual(
            needed_pre_dl,
            max(
                arch_sz + unpacked_sz + 256 * 1024 * 1024,
                unpacked_sz + 1024 * 1024 * 1024,
            ),
        )

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-disk")

            # 1) Direct ensure_disk_space check when post-install free space would be only 700 MiB (< 1 GiB)
            avail_leaving_700m = unpacked_sz + 700 * 1024 * 1024
            with self.assertRaises(OSError) as ctx_direct:
                ensure_disk_space(
                    paths.data_dir,
                    unpacked_sz + 32 * 1024 * 1024,
                    label="bundle voice-zh-offline",
                    available_override=avail_leaving_700m,
                    net_install_bytes=unpacked_sz,
                )
            self.assertEqual(ctx_direct.exception.errno, errno.ENOSPC)

            # 2) download_and_install_bundle MUST fail before fetch_verified_asset when post-install free is 700 MiB
            class StatLeaving700MiB:
                f_bavail = avail_leaving_700m // 4096
                f_frsize = 4096

            with (
                patch("os.statvfs", return_value=StatLeaving700MiB()),
                patch("keyboard_buddy.cdn_fetch.fetch_verified_asset") as spy_fetch,
            ):
                with self.assertRaises(OSError) as ctx_dl:
                    download_and_install_bundle(REPO_ROOT, paths, "voice-zh-offline")
                self.assertEqual(ctx_dl.exception.errno, errno.ENOSPC)
                self.assertEqual(spy_fetch.call_count, 0)

            # 3) install_bundle_archive MUST also reject local archive unpack when post-install free is 700 MiB
            arc_local = troot / "local-voice.tar"
            arc_sha, _ = _build_voice_bundle_tar(arc_local)
            with patch("os.statvfs", return_value=StatLeaving700MiB()):
                with self.assertRaises(OSError) as ctx_local:
                    install_bundle_archive(
                        arc_local,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=arc_sha,
                        version="2026.05.2",
                        unpacked_size=unpacked_sz,
                    )
                self.assertEqual(ctx_local.exception.errno, errno.ENOSPC)

    def test_wanxiang_gram_isolation_disables_grammar_when_absent_and_enables_when_present(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-wanxiang")

            wx_tar = troot / "rime-wanxiang-snapshot.tar"
            orig_wx_schema = "\n".join([
                "schema:",
                "  schema_id: wanxiang",
                "  name: 万象拼音",
                "grammar:",
                "  language: wanxiang-lts-zh-hans",
                "  collocation_max_length: 6",
                "  collocation_min_length: 2",
                "translator:",
                "  dictionary: wanxiang",
                "  prism: wanxiang",
                "  contextual_suggestions: false",
                "  max_homophones: 8",
                "",
            ])
            orig_wx_dict = '---\nname: wanxiang\nversion: "1.0"\n...\n万象\twan xiang\t1000\n'
            with tarfile.open(wx_tar, mode="w") as tf:
                for name, text in (
                    ("rime-wanxiang/wanxiang.schema.yaml", orig_wx_schema),
                    ("rime-wanxiang/wanxiang.dict.yaml", orig_wx_dict),
                ):
                    raw = text.encode("utf-8")
                    ti = tarfile.TarInfo(name=name)
                    ti.size = len(raw)
                    ti.mode = 0o644
                    tf.addfile(ti, io.BytesIO(raw))

            class GenerousStatVfs:
                f_bavail = (8 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            with (
                patch("os.statvfs", return_value=GenerousStatVfs()),
                patch("urllib.request.urlopen", side_effect=AssertionError("Must NOT download .gram from network!")),
            ):
                download_repo(REPO_ROOT, paths, "rime-wanxiang", local_archive=wx_tar)

            repo_wx_dir = paths.repos_dir / "rime-wanxiang"
            self.assertFalse(any(repo_wx_dir.rglob("*.gram")))
            repo_schema_before = (repo_wx_dir / "wanxiang.schema.yaml").read_bytes()

            # Case A: .gram is NOT installed -> rime-user overlay MUST disable grammar without mutating repos/rime-wanxiang
            save_state(paths, {"enabled": True, "activeRepoId": "rime-wanxiang", "activeSchema": "wanxiang"})
            eff_schema = assemble_rime_workspace(REPO_ROOT, paths)
            self.assertEqual(eff_schema, "wanxiang")

            wx_custom = (paths.rime_user_dir / "wanxiang.custom.yaml").read_text(encoding="utf-8")
            self.assertIn('grammar/language: ""', wx_custom)
            self.assertIn("translator/contextual_suggestions: false", wx_custom)
            flypy_custom = (paths.rime_user_dir / "double_pinyin_flypy.custom.yaml").read_text(encoding="utf-8")
            self.assertIn('grammar/language: ""', flypy_custom)
            self.assertEqual(
                (repo_wx_dir / "wanxiang.schema.yaml").read_bytes(),
                repo_schema_before,
                "repos/rime-wanxiang/wanxiang.schema.yaml must NEVER be mutated",
            )

            # Case B: Git LFS pointer file is NOT a real .gram model -> must still disable grammar
            gram_user_path = paths.rime_user_dir / "wanxiang-lts-zh-hans.gram"
            gram_user_path.write_text(
                "version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 384000000\n",
                encoding="utf-8",
            )
            assemble_rime_workspace(REPO_ROOT, paths)
            self.assertIn(
                'grammar/language: ""',
                (paths.rime_user_dir / "wanxiang.custom.yaml").read_text(encoding="utf-8"),
            )

            # Case C: User installs valid wanxiang-lts-zh-hans.gram -> grammar stays ENABLED!
            gram_user_path.write_bytes(b"Rime::Grammar/1.0\x00" + b"\x01\x02\x03\x04" * 64)
            assemble_rime_workspace(REPO_ROOT, paths)
            self.assertTrue(gram_user_path.is_file(), "User-installed .gram file must be preserved across assemble")
            wx_custom_with_gram = (paths.rime_user_dir / "wanxiang.custom.yaml").read_text(encoding="utf-8")
            self.assertNotIn('grammar/language: ""', wx_custom_with_gram)
            flypy_custom_with_gram = (paths.rime_user_dir / "double_pinyin_flypy.custom.yaml").read_text(encoding="utf-8")
            self.assertNotIn('grammar/language: ""', flypy_custom_with_gram)
            self.assertEqual((repo_wx_dir / "wanxiang.schema.yaml").read_bytes(), repo_schema_before)

    def test_librime_runtime_archive_glibc_le_228_and_manifest_consistency(self) -> None:
        manifest = json.loads((REPO_ROOT / "config" / "runtime-manifest.json").read_text(encoding="utf-8"))
        rt_art = manifest["artifacts"]["linux-x86_64"]

        self.assertIn("glibcBaseline", rt_art)
        self.assertIn("glibcMaxRequired", rt_art)
        self.assertTrue(
            verify_abi.compare_glibc_le_228(str(rt_art["glibcBaseline"])),
            f"glibcBaseline {rt_art['glibcBaseline']!r} exceeds 2.28",
        )
        self.assertTrue(
            verify_abi.compare_glibc_le_228(str(rt_art["glibcMaxRequired"])),
            f"glibcMaxRequired {rt_art['glibcMaxRequired']!r} exceeds 2.28",
        )
        self.assertLessEqual(
            verify_abi.parse_ver_tuple(str(rt_art["glibcMaxRequired"])),
            verify_abi.parse_ver_tuple(str(rt_art["glibcBaseline"])),
        )

        env_cdn = os.environ.get("KB_CDN_ARTIFACTS_DIR")
        cdn_dir = Path(env_cdn) if env_cdn else DEFAULT_HOST_CDN_DIR
        arc_path = cdn_dir / str(rt_art["filename"])
        if not arc_path.is_file():
            if os.environ.get("KB_REQUIRE_RELEASE_ARCHIVES") == "1":
                self.fail(f"Missing required runtime archive: {arc_path}")
            return

        self.assertEqual(arc_path.stat().st_size, int(rt_art["size"]))
        self.assertEqual(sha256_file(arc_path), str(rt_art["sha256"]))

        with tempfile.TemporaryDirectory() as tmp:
            ext_dir = Path(tmp) / "extracted-runtime"
            ext_dir.mkdir(parents=True, exist_ok=True)
            subprocess.run(
                ["tar", "--zstd", "-xf", str(arc_path), "-C", str(ext_dir)],
                check=True,
            )
            audit = verify_abi.audit_runtime_tree(ext_dir)
            self.assertTrue(audit["ok"])
            self.assertEqual(audit["glibcMaxRequired"], rt_art["glibcMaxRequired"])
            self.assertTrue(verify_abi.compare_glibc_le_228(str(audit["glibcMaxRequired"])))

            rt_info = json.loads((ext_dir / "runtime-info.json").read_text(encoding="utf-8"))
            self.assertEqual(rt_info["glibcBaseline"], rt_art["glibcBaseline"])
            self.assertEqual(rt_info["glibcMaxRequired"], rt_art["glibcMaxRequired"])
            self.assertEqual(rt_info["sourceCommits"], rt_art["sourceCommits"])

            prov = json.loads((ext_dir / "PROVENANCE.json").read_text(encoding="utf-8"))
            self.assertEqual(prov["glibcMaxRequired"], rt_art["glibcMaxRequired"])
            self.assertIn("almalinux:8@sha256:", prov["buildContainer"]["image"])


if __name__ == "__main__":
    unittest.main()
