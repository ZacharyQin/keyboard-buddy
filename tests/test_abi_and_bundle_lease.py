"""Regression suite for AlmaLinux 8 GLIBC <= 2.28 librime ABI, Wanxiang .gram Octagram validation,
cross-process .lease + publish-lock directory swap protection, custom-URL unpacked disk floor,
and fail-closed os.statvfs verification.
"""
from __future__ import annotations

import asyncio
import errno
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import struct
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
    _acquire_existing_bundle_exclusive_lease,
    _measure_reclaimable_file_bytes,
    _measure_reclaimable_tree_bytes,
    _prepare_and_lock_stage_lease,
    download_and_install_bundle,
    install_bundle_archive,
    is_voice_offline_bundle_ready,
    load_bundles_manifest,
    remove_bundle,
)
from keyboard_buddy.cdn_fetch import fetch_verified_asset, sha256_file  # noqa: E402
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
    _is_valid_gram_model_file,
    assemble_rime_workspace,
    download_repo,
)
import verify_abi  # noqa: E402

DEFAULT_HOST_CDN_DIR = REPO_ROOT.parent / "keyboard-buddy-cdn-artifacts"


def _build_valid_octagram_bytes(num_units: int = 256, rel_offset: int = 4) -> bytes:
    """Construct a binary-accurate `rime::grammar::Metadata` + Darts DoubleArray image."""
    header = struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0xA55A1234, num_units, rel_offset)
    pad_len = max(0, (40 + rel_offset) - len(header))
    return header + (b"\x00" * pad_len) + (b"\x01\x00\x00\x00" * num_units)


def _build_voice_bundle_tar(
    dest: Path,
    marker: bytes = b"V1",
    *,
    extra_payload_bytes: int = 0,
    compress_gz: bool = False,
) -> tuple[str, int]:
    elf64_stub = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56
    members: dict[str, bytes] = {
        "libonnxruntime.so": elf64_stub + marker,
        "firered_stream_vad.aicv": b"AICV-" + marker,
        "lexicon.aicl": b"AICL-" + marker,
        "bert_mlm.aicb": b"AICB-MLM-" + marker,
        "firered_punc.aicb": b"AICB-PUNC-" + marker,
        "paraformer/model.int8.ort": b"ORT-MODEL-" + marker,
        "paraformer/tokens.txt": b"<blk> 0\nni 1\nhao 2\n",
    }
    total_unpacked = sum(len(v) for v in members.values()) + max(0, int(extra_payload_bytes))

    def _write_members(tf: tarfile.TarFile) -> None:
        for rel, body in members.items():
            ti = tarfile.TarInfo(name=rel)
            ti.size = len(body)
            ti.mode = 0o755 if rel.endswith(".so") else 0o644
            tf.addfile(ti, io.BytesIO(body))
        if extra_payload_bytes > 0:
            # Stream zero chunks so we can create multi-hundred-MiB uncompressed tar members cleanly in <0.5s.
            class _ZeroReader(io.RawIOBase):
                def __init__(self, remaining: int) -> None:
                    self._rem = remaining

                def readable(self) -> bool:
                    return True

                def readinto(self, b) -> int:  # type: ignore[no-untyped-def]
                    if self._rem <= 0:
                        return 0
                    n = min(len(b), self._rem)
                    b[:n] = b"\x00" * n
                    self._rem -= n
                    return n

            ti_big = tarfile.TarInfo(name="paraformer/extra_weights.bin")
            ti_big.size = int(extra_payload_bytes)
            ti_big.mode = 0o644
            tf.addfile(ti_big, io.BufferedReader(_ZeroReader(int(extra_payload_bytes))))

    if compress_gz:
        with gzip.open(dest, "wb", compresslevel=1) as gzf:
            with tarfile.open(mode="w", fileobj=gzf) as tf:
                _write_members(tf)
    else:
        with tarfile.open(dest, mode="w") as tf:
            _write_members(tf)
    return sha256_file(dest), total_unpacked


def _snapshot_tree_digests(root: Path) -> dict[str, tuple[int, str]]:
    snap: dict[str, tuple[int, str]] = {}
    for p in sorted(root.rglob("*")):
        if p.name == ".lease" or not p.is_file() or p.is_symlink():
            continue
        rel = p.relative_to(root).as_posix()
        st = p.stat()
        snap[rel] = (st.st_ino, hashlib.sha256(p.read_bytes()).hexdigest())
    return snap


def _spawn_shared_lease_holder(lease_file: Path) -> subprocess.Popen[str]:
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
    proc = subprocess.Popen(
        [sys.executable, "-c", holder_code],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    assert proc.stdout is not None
    banner = proc.stdout.readline().strip()
    if banner != "LOCK_SH_ACQUIRED":
        err = proc.stderr.read() if proc.stderr else ""
        _stop_process_cleanly(proc)
        raise AssertionError(f"Failed to acquire LOCK_SH in helper: banner={banner!r}, stderr={err!r}")
    return proc


def _stop_process_cleanly(proc: subprocess.Popen[str]) -> None:
    if proc.stdin is not None:
        try:
            proc.stdin.write("release\n")
            proc.stdin.flush()
        except OSError:
            pass
        proc.stdin.close()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=5)
    if proc.stdout is not None:
        proc.stdout.close()
    if proc.stderr is not None:
        proc.stderr.close()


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
                lease_file = bundle_dir / ".lease"
                self.assertTrue(lease_file.is_file() and not lease_file.is_symlink())
                pre_snap = _snapshot_tree_digests(bundle_dir)
                self.assertIn("paraformer/model.int8.ort", pre_snap)

                holder = _spawn_shared_lease_holder(lease_file)
                try:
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
                    _stop_process_cleanly(holder)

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
                self.assertTrue((bundle_dir / ".lease").is_file() and not (bundle_dir / ".lease").is_symlink())

                remove_bundle(paths, "voice-zh-offline")
                self.assertFalse(bundle_dir.exists())

    def test_lease_directory_generation_swap_inode_recheck_and_publish_lock(self) -> None:
        """[Astra R1 P1-1] Verify post-flock (st_dev, st_ino) recheck on concurrent dir swap + first-publish lock."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-race")
            bundle_dir = paths.bundles_dir / "voice-zh-offline"

            # Subcase A: Mid-flight directory swap between open(.lease) and flock(LOCK_EX | LOCK_NB)
            # where the NEW generation directory is actively held under LOCK_SH by a voice worker.
            bundle_dir.mkdir(parents=True, exist_ok=True)
            (bundle_dir / "gen.txt").write_text("gen-1", encoding="utf-8")
            (bundle_dir / ".lease").write_bytes(b"")
            old_lease_ino = os.lstat(bundle_dir / ".lease").st_ino

            gen2_dir = paths.bundles_dir / ".prebuilt-gen2"
            gen2_dir.mkdir(parents=True, exist_ok=True)
            (gen2_dir / "gen.txt").write_text("gen-2-active-worker", encoding="utf-8")
            (gen2_dir / ".lease").write_bytes(b"")

            holder_holder: list[subprocess.Popen[str]] = []
            swapped_once = False

            def _inject_swap_to_locked_gen2() -> None:
                nonlocal swapped_once
                if swapped_once:
                    return
                swapped_once = True
                retired = paths.bundles_dir / ".retired-gen1"
                bundle_dir.rename(retired)
                gen2_dir.rename(bundle_dir)
                holder_holder.append(_spawn_shared_lease_holder(bundle_dir / ".lease"))

            try:
                with self.assertRaises(BundleInUseError):
                    with _acquire_existing_bundle_exclusive_lease(
                        bundle_dir,
                        "voice-zh-offline",
                        _before_flock_hook=_inject_swap_to_locked_gen2,
                    ):
                        self.fail("Must NOT acquire stale unlinked gen-1 .lease when gen-2 holds LOCK_SH!")
                self.assertEqual((bundle_dir / "gen.txt").read_text(encoding="utf-8"), "gen-2-active-worker")
                self.assertNotEqual(os.lstat(bundle_dir / ".lease").st_ino, old_lease_ino)
            finally:
                for hp in holder_holder:
                    _stop_process_cleanly(hp)

            # Subcase B: Mid-flight directory swap to an UNLOCKED gen-3 -> retries and locks gen-3's live .lease inode!
            gen3_dir = paths.bundles_dir / ".prebuilt-gen3"
            gen3_dir.mkdir(parents=True, exist_ok=True)
            (gen3_dir / "gen.txt").write_text("gen-3-live", encoding="utf-8")
            (gen3_dir / ".lease").write_bytes(b"")
            gen3_lease_ino = os.lstat(gen3_dir / ".lease").st_ino
            swapped_gen3 = False

            def _inject_swap_to_unlocked_gen3() -> None:
                nonlocal swapped_gen3
                if swapped_gen3:
                    return
                swapped_gen3 = True
                retired2 = paths.bundles_dir / ".retired-gen2"
                bundle_dir.rename(retired2)
                gen3_dir.rename(bundle_dir)

            with _acquire_existing_bundle_exclusive_lease(
                bundle_dir,
                "voice-zh-offline",
                _before_flock_hook=_inject_swap_to_unlocked_gen3,
            ) as locked_fd:
                self.assertGreaterEqual(locked_fd, 0)
                self.assertEqual(os.fstat(locked_fd).st_ino, gen3_lease_ino)
                self.assertEqual(os.lstat(bundle_dir / ".lease").st_ino, gen3_lease_ino)
                # External process attempting non-blocking LOCK_SH on live gen-3/.lease MUST be blocked!
                probe_rc = subprocess.run(
                    [
                        sys.executable,
                        "-c",
                        (
                            "import errno, fcntl, os, sys\n"
                            f"fd = os.open({str(bundle_dir / '.lease')!r}, os.O_RDONLY | os.O_NOFOLLOW)\n"
                            "try:\n"
                            "    fcntl.flock(fd, fcntl.LOCK_SH | fcntl.LOCK_NB)\n"
                            "    sys.exit(0)\n"
                            "except BlockingIOError:\n"
                            "    sys.exit(42)\n"
                            "finally:\n"
                            "    os.close(fd)\n"
                        ),
                    ],
                    check=False,
                ).returncode
                self.assertEqual(probe_rc, 42, "Live gen-3 .lease must be exclusively locked!")

            # Subcase C: Cross-process concurrent FIRST-TIME publish serialization (target does not exist yet).
            paths_first = KBPaths.resolve(troot / "kb-concurrent-first")
            arc_a = troot / "first-a.tar"
            arc_b = troot / "first-b.tar"
            sha_a, unp_a = _build_voice_bundle_tar(arc_a, marker=b"CONCURRENT_FIRST_A")
            sha_b, unp_b = _build_voice_bundle_tar(arc_b, marker=b"CONCURRENT_FIRST_B")

            worker_script = (
                "import sys\n"
                "from pathlib import Path\n"
                f"sys.path.insert(0, {str(REPO_ROOT / 'py_modules')!r})\n"
                "from keyboard_buddy.bundles import install_bundle_archive\n"
                "from keyboard_buddy.paths import KBPaths\n"
                "paths = KBPaths.resolve(Path(sys.argv[1]))\n"
                "install_bundle_archive(\n"
                "    Path(sys.argv[2]), paths, bundle_id='voice-zh-offline',\n"
                "    expected_sha256=sys.argv[3], version=sys.argv[4],\n"
                "    unpacked_size=int(sys.argv[5]), min_post_install_free_bytes=0,\n"
                ")\n"
            )
            p1 = subprocess.Popen(
                [sys.executable, "-c", worker_script, str(paths_first.data_dir), str(arc_a), sha_a, "vA", str(unp_a)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            p2 = subprocess.Popen(
                [sys.executable, "-c", worker_script, str(paths_first.data_dir), str(arc_b), sha_b, "vB", str(unp_b)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            out1, err1 = p1.communicate(timeout=15)
            out2, err2 = p2.communicate(timeout=15)
            self.assertEqual(p1.returncode, 0, f"Worker 1 failed: {out1}\n{err1}")
            self.assertEqual(p2.returncode, 0, f"Worker 2 failed: {out2}\n{err2}")
            published_dir = paths_first.bundles_dir / "voice-zh-offline"
            self.assertTrue(is_voice_offline_bundle_ready(published_dir))
            self.assertTrue((published_dir / ".lease").is_file() and not (published_dir / ".lease").is_symlink())
            residues = [p.name for p in paths_first.bundles_dir.iterdir() if p.name != "voice-zh-offline"]
            self.assertEqual(residues, [])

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

    def test_custom_url_oversized_unpacked_and_post_stage_floor_preserve_old_target(self) -> None:
        """[Astra R1 P1-2] Custom URL with 512 MiB real unpacked payload (> 466 MiB manifest) must fail < 1 GiB floor."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-custom-floor")

            class GenerousStatVfs:
                f_bavail = (8 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            # Install baseline v1 bundle first so we can prove failed custom upgrades preserve old target & inodes 100%.
            arc_v1 = troot / "baseline-v1.tar"
            sha_v1, unp_v1 = _build_voice_bundle_tar(arc_v1, marker=b"BASELINE_SAFE_V1")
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
            snap_v1 = _snapshot_tree_digests(bundle_dir)

            # Build a custom .tar.gz whose actual unpacked size is 512 MiB (> manifest's ~466 MiB)!
            # At 1500 MiB initial free space:
            #   - Manifest estimate (~466 MiB + 1 MiB) passes pre-download Gate 1 (leaving ~1033 MiB >= 1024 MiB).
            #   - After downloading the custom archive, inspect_tar_unpacked_bytes() reveals 512 MiB unpacked,
            #     leaving 1500 - 513 = 987 MiB < 1024 MiB -> MUST fail with ENOSPC and keep v1 untouched!
            custom_tgz = troot / "custom-512m.tar.gz"
            custom_sha, actual_unp = _build_voice_bundle_tar(
                custom_tgz,
                marker=b"CUSTOM_512M",
                extra_payload_bytes=512 * 1024 * 1024,
                compress_gz=True,
            )
            self.assertGreaterEqual(actual_unp, 512 * 1024 * 1024)
            dl_sz = custom_tgz.stat().st_size

            free_state = [1500 * 1024 * 1024]

            class SimStatVfs:
                f_frsize = 1

                @property
                def f_bavail(self) -> int:
                    return free_state[0]

            def _fake_custom_fetch(**_kwargs):
                import shutil as _sh
                dl_tmp = paths.data_dir / ".dl-custom-512m.tar.gz"
                dl_tmp.parent.mkdir(parents=True, exist_ok=True)
                dl_tmp.unlink(missing_ok=True)
                _sh.copyfile(custom_tgz, dl_tmp)
                free_state[0] -= dl_sz
                return dl_tmp

            with (
                patch("os.statvfs", side_effect=lambda _p: SimStatVfs()),
                patch("keyboard_buddy.cdn_fetch.fetch_verified_asset", side_effect=_fake_custom_fetch),
            ):
                with self.assertRaises(OSError) as ctx_custom:
                    download_and_install_bundle(
                        REPO_ROOT,
                        paths,
                        "voice-zh-offline",
                        custom_url="https://mirror.example.com/voice-custom-512m.tar.gz",
                        custom_sha256=custom_sha,
                    )
                self.assertEqual(ctx_custom.exception.errno, errno.ENOSPC)

            self.assertEqual(_snapshot_tree_digests(bundle_dir), snap_v1, "Existing target_dir must stay untouched")
            self.assertFalse((paths.data_dir / ".dl-custom-512m.tar.gz").exists(), "Temp archive must be unlinked")
            self.assertEqual(
                [p.name for p in paths.bundles_dir.iterdir() if p.name != "voice-zh-offline"],
                [],
                "Staged directory must be cleaned up",
            )

            # Part B: Gate 3 post-stage final check — simulate disk free space dropping during extraction
            # so Gate 2 passed (1600 MiB before unpack), but after .stage + .installed.json + .lease are written,
            # live statvfs reports only 990 MiB post-publish free (< 1 GiB) -> MUST abort before replacing v1!
            arc_v2_small = troot / "v2-small.tar"
            sha_v2_small, unp_v2_small = _build_voice_bundle_tar(arc_v2_small, marker=b"V2_ABORTED_AT_GATE3")
            gate3_free = [1600 * 1024 * 1024]

            class Gate3DropStatVfs:
                f_frsize = 1

                @property
                def f_bavail(self) -> int:
                    return gate3_free[0]

            from keyboard_buddy import cdn_fetch as _cdn_mod
            real_extract = _cdn_mod.extract_tar_any

            def _extract_then_drop_free(archive_p: Path, dest_p: Path) -> None:
                real_extract(archive_p, dest_p)
                # Drop live partition free space to 990 MiB (< 1024 MiB floor) right as extraction completes!
                gate3_free[0] = 990 * 1024 * 1024

            with (
                patch("os.statvfs", side_effect=lambda _p: Gate3DropStatVfs()),
                patch("keyboard_buddy.cdn_fetch.extract_tar_any", side_effect=_extract_then_drop_free),
            ):
                with self.assertRaises(OSError) as ctx_gate3:
                    install_bundle_archive(
                        arc_v2_small,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=sha_v2_small,
                        version="2026.05.3",
                        unpacked_size=unp_v2_small,
                    )
                self.assertEqual(ctx_gate3.exception.errno, errno.ENOSPC)

            self.assertEqual(_snapshot_tree_digests(bundle_dir), snap_v1, "Gate 3 abort must preserve old target_dir")
            self.assertEqual([p.name for p in paths.bundles_dir.iterdir() if p.name != "voice-zh-offline"], [])

    def test_statvfs_oserror_fails_closed_across_disk_gates(self) -> None:
        """[Astra R1 P2-4] os.statvfs() failure or invalid metrics must fail closed, never returning 1 << 60."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-statvfs-fail")
            arc = troot / "voice.tar"
            arc_sha, unp = _build_voice_bundle_tar(arc)

            with patch("os.statvfs", side_effect=PermissionError(errno.EACCES, "sandbox statvfs denied")):
                with self.assertRaises(OSError) as ctx_e1:
                    ensure_disk_space(paths.data_dir, 4096, label="unit-probe")
                self.assertEqual(ctx_e1.exception.errno, errno.EACCES)
                self.assertIsInstance(ctx_e1.exception.__cause__, PermissionError)

                with self.assertRaises(OSError) as ctx_e2:
                    install_bundle_archive(
                        arc,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=arc_sha,
                        version="2026.05.2",
                        unpacked_size=unp,
                    )
                self.assertEqual(ctx_e2.exception.errno, errno.EACCES)

                with (
                    patch("keyboard_buddy.cdn_fetch.fetch_verified_asset") as spy_fetch,
                    self.assertRaises(OSError) as ctx_e3,
                ):
                    download_and_install_bundle(REPO_ROOT, paths, "voice-zh-offline")
                self.assertEqual(ctx_e3.exception.errno, errno.EACCES)
                self.assertEqual(spy_fetch.call_count, 0)

            class BrokenZeroUnitStatVfs:
                f_bavail = 1000
                f_frsize = 0
                f_bsize = 0

            with patch("os.statvfs", return_value=BrokenZeroUnitStatVfs()):
                with self.assertRaises(OSError) as ctx_bad_unit:
                    ensure_disk_space(paths.data_dir, 4096, label="zero-unit")
                self.assertEqual(ctx_bad_unit.exception.errno, errno.EIO)

    def test_wanxiang_gram_isolation_disables_grammar_when_absent_and_enables_when_present(self) -> None:
        """[Astra R1 P2-3] Verify Wanxiang .gram isolation + strict Octagram Rime::Grammar/1.0 header & bounds checks."""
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
            self.assertEqual((repo_wx_dir / "wanxiang.schema.yaml").read_bytes(), repo_schema_before)

            # Case B: Corrupt / 1-byte / Git LFS / HTML 404 / bad magic / bad offset / truncated .gram files MUST all be rejected!
            gram_user_path = paths.rime_user_dir / "wanxiang-lts-zh-hans.gram"
            valid_full = _build_valid_octagram_bytes(num_units=256, rel_offset=4)
            invalid_payloads: list[tuple[str, bytes]] = [
                ("empty", b""),
                ("1-byte-garbage", b"x"),
                ("git-lfs-pointer", b"version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 384000000\n"),
                ("html-error-page-8k", b"<!DOCTYPE html><html><head><title>404 Not Found</title></head><body>Gateway Error</body></html>\n" * 90),
                ("short-magic-only", b"Rime::Grammar/1.0\x00"),
                ("unterminated-format", b"Rime::Grammar/1.0" + (b"X" * 15) + struct.pack("<IIi", 0, 256, 4) + (b"\x00" * 1024)),
                ("wrong-magic-version", struct.pack("<32sIIi", b"Rime::Grammar/2.0", 0, 256, 4) + (b"\x00" * 1024)),
                ("zero-array-units", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 0, 4) + (b"\x00" * 2048)),
                ("darts-non-block-1-unit", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 1, 4) + (b"\x00" * 2048)),
                ("darts-non-block-255-units", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 255, 4) + (b"\x00" * 2048)),
                ("darts-non-block-257-units", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 257, 4) + (b"\x00" * 2048)),
                ("darts-non-block-511-units", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 511, 4) + (b"\x00" * 4096)),
                ("overlapping-offset-2", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 256, 2) + (b"\x00" * 2048)),
                ("unaligned-offset-6", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 256, 6) + (b"\x00" * 2048)),
                ("negative-offset", struct.pack("<32sIIi", b"Rime::Grammar/1.0", 0, 256, -8) + (b"\x00" * 2048)),
                ("truncated-by-1-byte", valid_full[:-1]),
            ]
            for label, bad_bytes in invalid_payloads:
                gram_user_path.write_bytes(bad_bytes)
                self.assertFalse(_is_valid_gram_model_file(gram_user_path), f"Corrupt .gram ({label}) must be rejected")
                assemble_rime_workspace(REPO_ROOT, paths)
                self.assertIn(
                    'grammar/language: ""',
                    (paths.rime_user_dir / "wanxiang.custom.yaml").read_text(encoding="utf-8"),
                    f"Overlay must disable grammar for corrupt .gram ({label})",
                )

            # Symlinked .gram MUST also be rejected via O_NOFOLLOW
            real_elsewhere = troot / "external-valid.gram"
            real_elsewhere.write_bytes(valid_full)
            gram_user_path.unlink(missing_ok=True)
            gram_user_path.symlink_to(real_elsewhere)
            self.assertFalse(_is_valid_gram_model_file(gram_user_path), "Symlinked .gram must be rejected")
            gram_user_path.unlink()

            # Case C: User installs valid Octagram `Rime::Grammar/1.0` binary -> grammar stays ENABLED!
            gram_user_path.write_bytes(valid_full)
            self.assertTrue(_is_valid_gram_model_file(gram_user_path))
            assemble_rime_workspace(REPO_ROOT, paths)
            self.assertTrue(gram_user_path.is_file(), "User-installed .gram file must be preserved across assemble")
            wx_custom_with_gram = (paths.rime_user_dir / "wanxiang.custom.yaml").read_text(encoding="utf-8")
            self.assertNotIn('grammar/language: ""', wx_custom_with_gram)
            flypy_custom_with_gram = (paths.rime_user_dir / "double_pinyin_flypy.custom.yaml").read_text(encoding="utf-8")
            self.assertNotIn('grammar/language: ""', flypy_custom_with_gram)
            self.assertEqual((repo_wx_dir / "wanxiang.schema.yaml").read_bytes(), repo_schema_before)

    def test_reclaimable_bytes_hardlink_dedup_external_link_and_cross_dev_sparse_archive(self) -> None:
        """[Astra R2 P1-1] Deduplicate internal hardlinks, zero-credit external hardlinks, and reject cross-dev/sparse reclaim."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-hardlink")
            bdir = paths.bundles_dir / "voice-zh-offline"
            bdir.mkdir(parents=True, exist_ok=True)
            target_dev = os.lstat(bdir).st_dev

            # 1) Create a real 2 MiB allocated file and 2 extra internal hardlinks (st_nlink == 3, seen == 3).
            payload_2m = b"\x5a" * (2 * 1024 * 1024)
            f_a = bdir / "weights_a.bin"
            f_b = bdir / "weights_b.bin"
            f_c = bdir / "weights_c.bin"
            f_a.write_bytes(payload_2m)
            single_reclaim = _measure_reclaimable_tree_bytes(bdir, target_dev=target_dev)
            self.assertGreaterEqual(single_reclaim, 2 * 1024 * 1024)

            os.link(f_a, f_b)
            os.link(f_a, f_c)
            self.assertEqual(os.lstat(f_a).st_nlink, 3)
            # Must credit the inode AT MOST ONCE, never 3x!
            dedup_reclaim = _measure_reclaimable_tree_bytes(bdir, target_dev=target_dev)
            self.assertEqual(dedup_reclaim, single_reclaim)

            # 2) Add an EXTERNAL hardlink outside bdir (st_nlink == 4, seen == 3 < 4) -> deleting bdir frees 0 blocks!
            ext_link = troot / "external_pin.bin"
            os.link(f_a, ext_link)
            self.assertEqual(os.lstat(f_a).st_nlink, 4)
            self.assertEqual(_measure_reclaimable_tree_bytes(bdir, target_dev=target_dev), 0)

            # 3) Different st_dev -> 0 reclaimable bytes for both directory trees and temp archive files!
            self.assertEqual(_measure_reclaimable_tree_bytes(bdir, target_dev=target_dev + 999999), 0)
            ext_link.unlink()
            self.assertEqual(os.lstat(f_a).st_nlink, 3)

            real_arc = troot / "temp-dl.tar"
            arc_sha, unp = _build_voice_bundle_tar(real_arc, marker=b"REAL_DL")
            self.assertGreater(_measure_reclaimable_file_bytes(real_arc, target_dev), 0)
            self.assertEqual(_measure_reclaimable_file_bytes(real_arc, target_dev + 999999), 0)

            # Multi-hardlinked temp archive -> unlinking frees 0 blocks!
            arc_pin = troot / "temp-dl-pin.tar"
            os.link(real_arc, arc_pin)
            self.assertEqual(_measure_reclaimable_file_bytes(real_arc, target_dev), 0)
            arc_pin.unlink()

            # Sparse temp archive (400 MiB logical st_size, ~12 KiB allocated blocks) -> must NOT credit 400 MiB!
            sparse_arc = troot / "sparse-400m.tar"
            with tarfile.open(sparse_arc, "w") as tf:
                for rel, body in (
                    ("libonnxruntime.so", b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56),
                    ("firered_stream_vad.aicv", b"AICV"),
                    ("lexicon.aicl", b"AICL"),
                    ("bert_mlm.aicb", b"AICB"),
                    ("firered_punc.aicb", b"AICB"),
                    ("paraformer/model.int8.ort", b"ORT"),
                    ("paraformer/tokens.txt", b"<blk> 0\n"),
                ):
                    ti = tarfile.TarInfo(name=rel)
                    ti.size = len(body)
                    ti.mode = 0o755 if rel.endswith(".so") else 0o644
                    tf.addfile(ti, io.BytesIO(body))
            os.truncate(sparse_arc, 400 * 1024 * 1024)
            sparse_sha = sha256_file(sparse_arc)
            sparse_reclaim = _measure_reclaimable_file_bytes(sparse_arc, target_dev)
            self.assertLess(sparse_reclaim, 1 * 1024 * 1024, "Sparse hole bytes must NEVER count as reclaimable")

            # Passing bogus reclaimable_bytes=400 MiB on sparse_arc when only 1150 MiB is free for a 466 MiB manifest
            # unpack MUST fail closed with ENOSPC (1150 - 467 + 0.01 = 683 MiB < 1024 MiB)!
            shutil_rm_bdir = paths.bundles_dir / "voice-zh-offline"
            for child in list(shutil_rm_bdir.iterdir()):
                child.unlink()
            shutil_rm_bdir.rmdir()

            class Stat1150MiB:
                f_bavail = 1150 * 1024 * 1024
                f_frsize = 1

            with patch("os.statvfs", return_value=Stat1150MiB()):
                with self.assertRaises(OSError) as ctx_sp:
                    install_bundle_archive(
                        sparse_arc,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=sparse_sha,
                        version="2026.05.4",
                        unpacked_size=466 * 1024 * 1024,
                        reclaimable_bytes=400 * 1024 * 1024,
                    )
                self.assertEqual(ctx_sp.exception.errno, errno.ENOSPC)

    def test_gate3_live_256mib_peak_headroom_and_streaming_download_cap_cleans_part(self) -> None:
        """[Astra R2 P1-2] Gate 3 enforces >= 256 MiB live peak margin; streaming download cap aborts & cleans .part."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-gate3-stream")

            # Part A: Gate 3 live < 256 MiB peak check EVEN WHEN post-install free >= 1 GiB!
            # Create an existing installed bundle with a real 16 MiB allocated payload, and set
            # min_post_install_free_bytes=200 MiB while live free space at Gate 3 drops to 210 MiB (< 256 MiB margin,
            # even though 210 + 16 = 226 >= 200 MiB post-install floor!).
            arc_v1 = troot / "v1.tar"
            sha_v1, unp_v1 = _build_voice_bundle_tar(arc_v1, marker=b"V1_KEEP", extra_payload_bytes=4 * 1024 * 1024)
            arc_v2 = troot / "v2.tar"
            sha_v2, unp_v2 = _build_voice_bundle_tar(arc_v2, marker=b"V2_BLOCK")

            class GenerousStatVfs:
                f_bavail = (8 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            with patch("os.statvfs", return_value=GenerousStatVfs()):
                install_bundle_archive(
                    arc_v1,
                    paths,
                    bundle_id="voice-zh-offline",
                    expected_sha256=sha_v1,
                    version="v1",
                    unpacked_size=unp_v1,
                )
            bdir = paths.bundles_dir / "voice-zh-offline"
            snap_v1 = _snapshot_tree_digests(bdir)

            live_free = [1600 * 1024 * 1024]

            class PeakDropStatVfs:
                f_frsize = 1

                @property
                def f_bavail(self) -> int:
                    return live_free[0]

            from keyboard_buddy import cdn_fetch as _cdn_mod
            real_extract = _cdn_mod.extract_tar_any

            def _extract_drop_below_256m(arc_p: Path, dst_p: Path) -> None:
                real_extract(arc_p, dst_p)
                # Drop live free space to 200 MiB (< 256 MiB peak margin), while post-install floor is set to 100 MiB!
                live_free[0] = 200 * 1024 * 1024

            with (
                patch("os.statvfs", side_effect=lambda _p: PeakDropStatVfs()),
                patch("keyboard_buddy.cdn_fetch.extract_tar_any", side_effect=_extract_drop_below_256m),
            ):
                with self.assertRaises(OSError) as ctx_peak:
                    install_bundle_archive(
                        arc_v2,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=sha_v2,
                        version="v2",
                        unpacked_size=unp_v2,
                        min_post_install_free_bytes=100 * 1024 * 1024,
                    )
                self.assertEqual(ctx_peak.exception.errno, errno.ENOSPC)
            self.assertEqual(_snapshot_tree_digests(bdir), snap_v1)

            # Part B: Streaming download without Content-Length exceeding max_download_bytes (avail - 256 MiB)
            # must abort mid-stream BEFORE exhausting disk, raise ENOSPC, and leave ZERO .part residue!
            work_dl = troot / "dl-work"
            work_dl.mkdir(parents=True, exist_ok=True)
            # Simulate 260 MiB free -> max_download_bytes = 260 MiB - 256 MiB = 4 MiB!
            class Stat260MiB:
                f_bavail = 260 * 1024 * 1024
                f_frsize = 1

            chunks_emitted = [0]

            class _InfiniteChunkStream:
                status = 200
                headers: dict[str, str] = {}

                def getcode(self) -> int:
                    return 200

                def read(self, n: int = 131072) -> bytes:
                    if chunks_emitted[0] >= 200:  # up to 25 MiB if uncapped
                        return b""
                    chunks_emitted[0] += 1
                    return b"A" * min(n, 131072)

                def __enter__(self) -> "_InfiniteChunkStream":
                    return self

                def __exit__(self, *args: object) -> None:
                    pass

            # Pre-plant a stale .part file to verify it is also purged cleanly on ENOSPC abort!
            stale_part_probe = work_dl / f".dl-bundle-test-{os.getpid()}-voice.tar.zst.part"
            stale_part_probe.write_bytes(b"stale-partial-bytes")

            with (
                patch("os.statvfs", return_value=Stat260MiB()),
                patch("urllib.request.urlopen", return_value=_InfiniteChunkStream()),
            ):
                with self.assertRaises(OSError) as ctx_stream:
                    fetch_verified_asset(
                        asset_id="bundle-test",
                        filename="voice.tar.zst",
                        expected_sha256="a" * 64,
                        expected_size=1024 * 1024,
                        work_dir=work_dl,
                        custom_url="https://mirror.example.com/huge-unbounded.tar.zst",
                    )
                self.assertEqual(ctx_stream.exception.errno, errno.ENOSPC)

            # 4 MiB = 32 chunks of 128 KiB -> stream MUST abort at chunk 33 (<< 200 chunks)!
            self.assertLessEqual(chunks_emitted[0], 35, "Stream must abort immediately once budget is exceeded")
            leftover_dl_files = [p.name for p in work_dl.iterdir()]
            self.assertEqual(leftover_dl_files, [], f"All .part and temp files must be deleted on ENOSPC: {leftover_dl_files}")

    def test_archive_reserved_lease_or_hardlink_rejected_without_truncating_payload(self) -> None:
        """[Astra R2 P1-3] Reject pre-packaged .lease/.installed.json and enforce O_CREAT|O_EXCL without O_TRUNC."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-reserved-lease")

            class GenerousStatVfs:
                f_bavail = (8 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            # 1) Build a malicious tar where `.lease` is hard-linked (`LNKTYPE`) to `paraformer/model.int8.ort`!
            evil_tar = troot / "evil-hardlink-lease.tar"
            elf64_stub = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 56
            precious_ort = b"ORT_PRECIOUS_MODEL_BYTES_" * 64
            with tarfile.open(evil_tar, "w") as tf:
                for rel, body in (
                    ("libonnxruntime.so", elf64_stub),
                    ("firered_stream_vad.aicv", b"AICV"),
                    ("lexicon.aicl", b"AICL"),
                    ("bert_mlm.aicb", b"AICB"),
                    ("firered_punc.aicb", b"AICB"),
                    ("paraformer/model.int8.ort", precious_ort),
                    ("paraformer/tokens.txt", b"<blk> 0\n"),
                ):
                    ti = tarfile.TarInfo(name=rel)
                    ti.size = len(body)
                    ti.mode = 0o755 if rel.endswith(".so") else 0o644
                    tf.addfile(ti, io.BytesIO(body))
                hl = tarfile.TarInfo(name=".lease")
                hl.type = tarfile.LNKTYPE
                hl.linkname = "paraformer/model.int8.ort"
                tf.addfile(hl)
            evil_sha = sha256_file(evil_tar)

            with patch("os.statvfs", return_value=GenerousStatVfs()):
                with self.assertRaises(ValueError) as ctx_evil:
                    install_bundle_archive(
                        evil_tar,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=evil_sha,
                        version="evil-1",
                    )
                self.assertIn("reserved", str(ctx_evil.exception).lower())

            # Also reject pre-packaged `.installed.json`
            evil_rcpt_tar = troot / "evil-receipt.tar"
            with tarfile.open(evil_rcpt_tar, "w") as tf:
                ti = tarfile.TarInfo(name="./.installed.json")
                raw_j = b'{"version":"spoof"}'
                ti.size = len(raw_j)
                ti.mode = 0o644
                tf.addfile(ti, io.BytesIO(raw_j))
            evil_rcpt_sha = sha256_file(evil_rcpt_tar)
            with patch("os.statvfs", return_value=GenerousStatVfs()):
                with self.assertRaises(ValueError) as ctx_rcpt:
                    install_bundle_archive(
                        evil_rcpt_tar,
                        paths,
                        bundle_id="swipe-en-lexicon",
                        expected_sha256=evil_rcpt_sha,
                        version="evil-2",
                    )
                self.assertIn("reserved", str(ctx_rcpt.exception).lower())

            # 2) Direct unit proof on `_prepare_and_lock_stage_lease`: if `.lease` exists and shares an inode
            #    with `model.int8.ort`, `O_CREAT | O_EXCL` MUST fail with ValueError WITHOUT truncating `model.int8.ort`!
            stage_sim = troot / "stage-sim"
            stage_sim.mkdir(parents=True, exist_ok=True)
            model_fp = stage_sim / "model.int8.ort"
            model_fp.write_bytes(precious_ort)
            os.link(model_fp, stage_sim / ".lease")
            self.assertEqual(os.lstat(model_fp).st_nlink, 2)

            with self.assertRaises(ValueError):
                with _prepare_and_lock_stage_lease(stage_sim, "voice-zh-offline"):
                    self.fail("O_CREAT | O_EXCL must reject pre-existing .lease")
            self.assertEqual(
                model_fp.read_bytes(),
                precious_ort,
                "Pre-existing hardlinked payload MUST NEVER be truncated to 0 bytes!",
            )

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


    def test_astra_final_chunk_merge_space_and_fallback_cleanup_and_local_sim_part_cleanup(self) -> None:
        """[Astra Final B.6 & B.9] Chunk assembly checks >= merge_size + 256 MiB, cleans chunks before fallback, and cleans .part on replace OSError."""
        import hashlib
        from keyboard_buddy.cdn_fetch import stream_from_local_sim_cdn

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)

            # [B.9] stream_from_local_sim_cdn cleans `.part` when `part_file.replace(dest_file)` raises OSError!
            src_sim = troot / "sim-src.bin"
            payload_sim = b"LOCAL_SIM_CDN_PAYLOAD_" * 512
            src_sim.write_bytes(payload_sim)
            dest_sim = troot / "sim-out" / "target.tar.zst"
            expected_sim_sha = hashlib.sha256(payload_sim).hexdigest()

            orig_replace = Path.replace

            def _fail_replace_on_part(self_p: Path, target_p: Path) -> Path:
                if self_p.name.endswith(".part"):
                    raise OSError(errno.EXDEV, "simulated cross-device replace failure")
                return orig_replace(self_p, target_p)

            with patch.object(Path, "replace", _fail_replace_on_part):
                with self.assertRaises(OSError) as ctx_rep:
                    stream_from_local_sim_cdn(src_sim, dest_sim, expected_sha256=expected_sim_sha)
                self.assertEqual(ctx_rep.exception.errno, errno.EXDEV)
            part_leftovers = list(dest_sim.parent.glob("*.part"))
            self.assertEqual(part_leftovers, [], f"B.9: .part must be unlinked when replace() raises OSError: {part_leftovers}")

            # [B.6 Part 1] Chunk download succeeds per-chunk, then live free space before merge is < assembled + 256 MiB -> ENOSPC & zero residue!
            cdn_dir = troot / "chunk-cdn"
            cdn_dir.mkdir()
            full_blob = b"CHUNK_MERGE_PAYLOAD_" * 4096
            full_sha = hashlib.sha256(full_blob).hexdigest()
            half = len(full_blob) // 2
            c0_bytes, c1_bytes = full_blob[:half], full_blob[half:]
            (cdn_dir / "arc.part00").write_bytes(c0_bytes)
            (cdn_dir / "arc.part01").write_bytes(c1_bytes)
            chunks_meta = [
                {"filename": "arc.part00", "size": len(c0_bytes), "sha256": hashlib.sha256(c0_bytes).hexdigest()},
                {"filename": "arc.part01", "size": len(c1_bytes), "sha256": hashlib.sha256(c1_bytes).hexdigest()},
            ]

            work_b6 = troot / "work-b6"
            cache_b6 = troot / "cache-b6"
            # Free space = 256 MiB + half (enough for individual chunks if max_download_bytes=len(full_blob),
            # NOT enough for `len(full_blob) + 256 MiB` assembly headroom!)
            class LowAssembleStatVfs:
                f_bavail = (256 * 1024 * 1024) + half
                f_frsize = 1

            with patch("os.statvfs", return_value=LowAssembleStatVfs()):
                with self.assertRaises(OSError) as ctx_asm:
                    fetch_verified_asset(
                        asset_id="b6-asm",
                        filename="arc.tar.zst",
                        expected_sha256=full_sha,
                        expected_size=len(full_blob),
                        work_dir=work_b6,
                        cache_dir=cache_b6,
                        chunks=chunks_meta,
                        user_cdn_base=cdn_dir.as_uri(),
                        max_download_bytes=len(full_blob) + 1024,
                    )
                self.assertEqual(ctx_asm.exception.errno, errno.ENOSPC)
            self.assertEqual(list(cache_b6.glob(".chunks-*")), [], "B.6: chunk_root must be removed on assembly ENOSPC")
            self.assertEqual(list(work_b6.iterdir()), [], "B.6: dest_archive must not linger on assembly ENOSPC")

            # [B.6 Part 2] Non-ENOSPC chunk failure (chunk 1 corrupt) MUST clean `chunk_root` BEFORE falling back to single-stream full archive!
            (cdn_dir / "arc.part01").write_bytes(b"CORRUPT_CHUNK_1")
            (cdn_dir / "arc.tar.zst").write_bytes(full_blob)
            saw_chunks_during_fallback: list[bool] = []
            from keyboard_buddy import cdn_fetch as _cdn_mod
            real_dl_single = _cdn_mod._download_single_with_fallback

            def _spy_single_fallback(cand_urls, dest_fp, **kwargs):
                if dest_fp.parent == work_b6:
                    saw_chunks_during_fallback.append(bool(list(cache_b6.glob(".chunks-*"))))
                return real_dl_single(cand_urls, dest_fp, **kwargs)

            class GenerousStatVfs:
                f_bavail = (4 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            with (
                patch("os.statvfs", return_value=GenerousStatVfs()),
                patch("keyboard_buddy.cdn_fetch._download_single_with_fallback", side_effect=_spy_single_fallback),
            ):
                out_arc = fetch_verified_asset(
                    asset_id="b6-fallback",
                    filename="arc.tar.zst",
                    expected_sha256=full_sha,
                    expected_size=len(full_blob),
                    work_dir=work_b6,
                    cache_dir=cache_b6,
                    chunks=chunks_meta,
                    user_cdn_base=cdn_dir.as_uri(),
                )
            self.assertTrue(out_arc.is_file())
            self.assertEqual(sha256_file(out_arc), full_sha)
            self.assertEqual(
                saw_chunks_during_fallback,
                [False],
                "B.6: temporary .chunks-* directory MUST be purged BEFORE single-stream fallback begins!",
            )

    def test_astra_final_backup_reclaim_permissions_and_cross_partition_gate1(self) -> None:
        """[Astra Final B.7 & B.8] Pre-rename read-only old target rejection, post-rename rmtree failure statvfs check, and cross-partition Gate 1."""
        import shutil
        from keyboard_buddy.bundles import download_and_install_bundle

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-b7-b8")

            arc_v1 = troot / "v1.tar"
            sha_v1, unp_v1 = _build_voice_bundle_tar(arc_v1, marker=b"V1_LIVE", extra_payload_bytes=8 * 1024 * 1024)
            arc_v2 = troot / "v2.tar"
            sha_v2, unp_v2 = _build_voice_bundle_tar(arc_v2, marker=b"V2_NEXT", extra_payload_bytes=8 * 1024 * 1024)

            class GenerousStatVfs:
                f_bavail = (8 * 1024 * 1024 * 1024) // 4096
                f_frsize = 4096

            with patch("os.statvfs", return_value=GenerousStatVfs()):
                install_bundle_archive(
                    arc_v1,
                    paths,
                    bundle_id="voice-zh-offline",
                    expected_sha256=sha_v1,
                    version="v1",
                    unpacked_size=unp_v1,
                )
            bdir = paths.bundles_dir / "voice-zh-offline"
            snap_v1 = _snapshot_tree_digests(bdir)

            # [B.7 Part 1] Make `bdir / "paraformer"` read-only (0o555) while live free space at Gate 3 is 1020 MiB
            # (< 1024 MiB post-install floor, relying on ~8 MiB `old_target_reclaim` so 1020 + 8 = 1028 >= 1024 MiB!).
            # Must fail BEFORE renaming `bdir`, keeping `v1` 100% intact!
            ro_sub = bdir / "paraformer"
            os.chmod(ro_sub, 0o555)
            try:
                class TightReclaimStatVfs:
                    f_bavail = 1020 * 1024 * 1024
                    f_frsize = 1

                # Note: Gate 2 needs `unpacked + 1024 - 8` ~= 1025 MiB before staging; Gate 3 sees live 1020 MiB after staging!
                gate_calls = [0]

                def _statvfs_tight(_p):
                    gate_calls[0] += 1
                    if gate_calls[0] == 1:
                        s = TightReclaimStatVfs()
                        s.f_bavail = 1040 * 1024 * 1024
                        return s
                    return TightReclaimStatVfs()

                with patch("os.statvfs", side_effect=_statvfs_tight):
                    with self.assertRaises(PermissionError):
                        install_bundle_archive(
                            arc_v2,
                            paths,
                            bundle_id="voice-zh-offline",
                            expected_sha256=sha_v2,
                            version="v2",
                            unpacked_size=unp_v2,
                        )
            finally:
                os.chmod(ro_sub, 0o755)
            self.assertEqual(_snapshot_tree_digests(bdir), snap_v1, "B.7: pre-rename permission failure must keep v1 untouched!")

            # [B.7 Part 2] Post-rename `shutil.rmtree(backup)` failure when live post-install free < 1 GiB MUST raise ENOSPC!
            real_rmtree = shutil.rmtree

            def _fail_backup_rmtree(p_arg, *a, **kw):
                if ".voice-zh-offline.old-" in str(p_arg) and not kw.get("ignore_errors", False):
                    raise OSError(errno.EACCES, "simulated post-swap backup rmtree failure")
                return real_rmtree(p_arg, *a, **kw)

            gate_calls_2 = [0]

            def _statvfs_post_fail(_p):
                gate_calls_2[0] += 1
                s = TightReclaimStatVfs()
                s.f_bavail = (1040 * 1024 * 1024) if gate_calls_2[0] == 1 else (1020 * 1024 * 1024)
                return s

            with (
                patch("os.statvfs", side_effect=_statvfs_post_fail),
                patch("shutil.rmtree", side_effect=_fail_backup_rmtree),
            ):
                with self.assertRaises(OSError) as ctx_b7_post:
                    install_bundle_archive(
                        arc_v2,
                        paths,
                        bundle_id="voice-zh-offline",
                        expected_sha256=sha_v2,
                        version="v2",
                        unpacked_size=unp_v2,
                    )
                self.assertEqual(ctx_b7_post.exception.errno, errno.ENOSPC)

            # [B.8] Cross-mountpoint Gate 1 (`paths.data_dir` st_dev=101 != `paths.bundles_dir` st_dev=202):
            paths_xdev = KBPaths.resolve(troot / "kb-xdev")
            paths_xdev.data_dir.mkdir(parents=True, exist_ok=True)
            paths_xdev.bundles_dir.mkdir(parents=True, exist_ok=True)

            def _fake_resolve_dev(p: Path) -> int:
                return 202 if (p == paths_xdev.bundles_dir or paths_xdev.bundles_dir in p.parents) else 101

            # Case A: `data_dir` has 5 GiB free, `bundles_dir` only has 1.1 GiB free (< unpacked ~489 MiB + 1 GiB floor)
            # -> Gate 1 MUST reject `bundles_dir` with ENOSPC BEFORE calling `fetch_verified_asset`!
            def _statvfs_target_low(p):
                p_obj = Path(p)
                s = TightReclaimStatVfs()
                if p_obj == paths_xdev.bundles_dir or paths_xdev.bundles_dir in p_obj.parents:
                    s.f_bavail = 1100 * 1024 * 1024
                else:
                    s.f_bavail = 5 * 1024 * 1024 * 1024
                return s

            with (
                patch("keyboard_buddy.bundles._resolve_target_dev", side_effect=_fake_resolve_dev),
                patch("os.statvfs", side_effect=_statvfs_target_low),
                patch("keyboard_buddy.cdn_fetch.fetch_verified_asset") as spy_fetch_xdev,
            ):
                with self.assertRaises(OSError) as ctx_xdev_low:
                    download_and_install_bundle(REPO_ROOT, paths_xdev, "voice-zh-offline")
                self.assertEqual(ctx_xdev_low.exception.errno, errno.ENOSPC)
                self.assertEqual(spy_fetch_xdev.call_count, 0, "B.8: low bundles_dir partition must fail at Gate 1 before download!")

            # Case B: `data_dir` has 650 MiB free (>= ~315 MiB archive + 256 MiB margin, < 1 GiB!) while `bundles_dir`
            # has 3 GiB free -> Gate 1 MUST allow download on `data_dir` without imposing `bundles_dir`'s 1 GiB floor on `data_dir`!
            def _statvfs_dl_650m_target_3g(p):
                p_obj = Path(p)
                s = TightReclaimStatVfs()
                if p_obj == paths_xdev.bundles_dir or paths_xdev.bundles_dir in p_obj.parents:
                    s.f_bavail = 3 * 1024 * 1024 * 1024
                else:
                    s.f_bavail = 650 * 1024 * 1024
                return s

            def _fake_xdev_fetch(**kwargs):
                dl_out = paths_xdev.data_dir / ".dl-xdev-test.tar"
                shutil.copyfile(arc_v2, dl_out)
                return dl_out

            with (
                patch("keyboard_buddy.bundles._resolve_target_dev", side_effect=_fake_resolve_dev),
                patch("os.statvfs", side_effect=_statvfs_dl_650m_target_3g),
                patch("keyboard_buddy.cdn_fetch.fetch_verified_asset", side_effect=_fake_xdev_fetch) as spy_ok_xdev,
            ):
                res_xdev = download_and_install_bundle(
                    REPO_ROOT,
                    paths_xdev,
                    "voice-zh-offline",
                    custom_url="https://mirror.example.com/voice-v2.tar",
                    custom_sha256=sha_v2,
                )
            self.assertEqual(spy_ok_xdev.call_count, 1)
            self.assertEqual(res_xdev["sha256"], sha_v2)


if __name__ == "__main__":
    unittest.main()
