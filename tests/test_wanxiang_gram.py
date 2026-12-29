"""Comprehensive tests for Wanxiang LTS 3-gram bundle:
- Region-aware mirror routing ('auto' | 'cn' | 'global'), timezone heuristic, fast connect timeout, and rawFallback
- Deterministic archive & license materialization parity
- Cross-schema zero-copy hardlink mounting & 3-state .custom.yaml patching (rime_ice / wanxiang / rime_frost + 4 Shuangpin)
- Real librime.so + librime-octagram FFI deploy, preview_candidates, toggle OFF/ON, .lease-guarded removal, unmanaged file protection, and cascade uninstalls
"""
from __future__ import annotations

import asyncio
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT / "py_modules") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "py_modules"))

import errno
import tarfile

from keyboard_buddy import bundles, cdn_fetch, repos, rpc_lexicon, rpc_swipe  # noqa: E402
from keyboard_buddy.bundles import (  # noqa: E402
    BundleInUseError,
    WANXIANG_GRAM_BUNDLE_ID,
    WANXIANG_GRAM_FILENAME,
    is_wanxiang_gram_bundle_ready,
    load_bundles_manifest,
    materialize_wanxiang_gram_licenses,
)
from keyboard_buddy.paths import KBPaths, MIN_POST_INSTALL_FREE_BYTES, load_state, save_state  # noqa: E402
from keyboard_buddy.plugin import Plugin  # noqa: E402

DEFAULT_HOST_CDN_DIR = REPO_ROOT.parent / "keyboard-buddy-cdn-artifacts"


def resolve_release_archives_or_skip(tc: unittest.TestCase) -> tuple[Path, Path, Path]:
    env_cdn = os.environ.get("KB_CDN_ARTIFACTS_DIR")
    cdn_dir = Path(env_cdn) if env_cdn is not None else DEFAULT_HOST_CDN_DIR
    rt_arc = cdn_dir / "librime-runtime-linux-x86_64.tar.zst"
    ice_arc = cdn_dir / "rime-ice-snapshot.tar.zst"
    raw_gram = cdn_dir / WANXIANG_GRAM_FILENAME
    legacy_gram_arc = cdn_dir / "rime-wanxiang-gram-zh-hans-v1.tar.zst"
    gram_src = raw_gram if raw_gram.is_file() else legacy_gram_arc
    if os.environ.get("KB_REQUIRE_RELEASE_ARCHIVES") == "1":
        for req in (rt_arc, ice_arc, gram_src):
            tc.assertTrue(req.is_file(), f"Missing host release archive required for E2E test: {req}")
    elif not (cdn_dir.is_dir() and rt_arc.is_file() and ice_arc.is_file() and gram_src.is_file()):
        tc.skipTest("Host release archives not staged in standard CI")
    return rt_arc, ice_arc, gram_src


def make_synthetic_valid_gram_bytes(extra_payload: bytes = b"") -> bytes:
    """Construct a minimal valid Rime::Grammar/1.0 binary passing 44-byte header & 256-unit Darts alignment."""
    magic = b"Rime::Grammar/1.0\x00"
    fmt_field = magic + b"\x00" * (32 - len(magic))
    header = fmt_field + struct.pack("<IIi", 0x12345678, 256, 4)
    assert len(header) == 44
    darts_array = b"\x00" * (256 * 4)
    return header + darts_array + extra_payload


class TestWanxiangGramBackend(unittest.TestCase):
    def test_download_region_detection_override_and_candidate_url_sorting(self) -> None:
        """Verify zero-I/O timezone region detection, mirrorPrefix auto-CN inference, explicit overrides, and URL ordering."""
        for cn_tz in (
            "Asia/Shanghai",
            "Asia/Chongqing",
            "Asia/Chungking",
            "Asia/Harbin",
            "Asia/Urumqi",
            "Asia/Kashgar",
            "PRC",
            "/usr/share/zoneinfo/posix/Asia/Shanghai",
        ):
            with mock.patch.dict(os.environ, {"KB_HOST_TIMEZONE_OVERRIDE": cn_tz}, clear=False):
                self.assertEqual(cdn_fetch.detect_host_download_region(), "cn", cn_tz)
                self.assertEqual(cdn_fetch.resolve_effective_download_region({"downloadRegion": "auto"}), "cn", cn_tz)

        for global_tz in (
            "America/Los_Angeles",
            "Europe/London",
            "Asia/Hong_Kong",
            "Asia/Taipei",
            "Asia/Tokyo",
            "Asia/Singapore",
            "UTC",
        ):
            with mock.patch.dict(os.environ, {"KB_HOST_TIMEZONE_OVERRIDE": global_tz}, clear=False):
                self.assertEqual(cdn_fetch.detect_host_download_region(), "global", global_tz)
                self.assertEqual(
                    cdn_fetch.resolve_effective_download_region({"downloadRegion": "auto", "mirrorPrefix": ""}),
                    "global",
                    global_tz,
                )
                # Under 'auto', non-empty mirrorPrefix switches effective region to 'cn'
                self.assertEqual(
                    cdn_fetch.resolve_effective_download_region(
                        {"downloadRegion": "auto", "mirrorPrefix": "https://gh-proxy.com"}
                    ),
                    "cn",
                )
                # Explicit 'global' or 'cn' overrides both timezone and mirrorPrefix
                self.assertEqual(
                    cdn_fetch.resolve_effective_download_region(
                        {"downloadRegion": "global", "mirrorPrefix": "https://gh-proxy.com"}
                    ),
                    "global",
                )
                self.assertEqual(
                    cdn_fetch.resolve_effective_download_region({"downloadRegion": "cn"}),
                    "cn",
                )

        # RPC validation & persistence via Plugin.set_download_region
        async def _check_rpc() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=Path(tmp) / "data")
                with mock.patch.dict(os.environ, {"KB_HOST_TIMEZONE_OVERRIDE": "America/Los_Angeles"}, clear=False):
                    st0 = await plugin.get_state()
                    self.assertEqual(st0["downloadRegion"], "auto")
                    self.assertEqual(st0["effectiveDownloadRegion"], "global")
                    self.assertFalse(st0["unmanagedWanxiangGram"])

                    st_cn = await plugin.set_download_region("  CN ")
                    self.assertEqual(st_cn["downloadRegion"], "cn")
                    self.assertEqual(st_cn["effectiveDownloadRegion"], "cn")

                    st_gl = await plugin.set_download_region("GLOBAL")
                    self.assertEqual(st_gl["downloadRegion"], "global")
                    self.assertEqual(st_gl["effectiveDownloadRegion"], "global")

                    st_auto = await plugin.set_download_region(" auto ")
                    self.assertEqual(st_auto["downloadRegion"], "auto")
                    self.assertEqual(st_auto["effectiveDownloadRegion"], "global")

                    for bad in ("", "   ", "eu", "hk", "us"):
                        with self.assertRaises(ValueError):
                            await plugin.set_download_region(bad)

        asyncio.run(_check_rpc())

        # Verify voice-zh-offline archive URL ordering & rime-wanxiang-gram directRaw manifest config
        manifest = load_bundles_manifest(REPO_ROOT)["bundles"]
        voice_entry = manifest["voice-zh-offline"]
        cands_cn = cdn_fetch.build_asset_candidate_urls(
            voice_entry["filename"],
            expected_size=voice_entry["size"],
            direct_urls=voice_entry["urls"],
            skip_default_cdn=bool(voice_entry.get("skipDefaultCdn")),
            region="cn",
        )
        cands_gl = cdn_fetch.build_asset_candidate_urls(
            voice_entry["filename"],
            expected_size=voice_entry["size"],
            direct_urls=voice_entry["urls"],
            skip_default_cdn=bool(voice_entry.get("skipDefaultCdn")),
            region="global",
        )
        urls_cn = [u for _, u in cands_cn]
        urls_gl = [u for _, u in cands_gl]
        self.assertIn("hf-mirror.com", urls_cn[0], "voice-zh-offline CN first hop must be hf-mirror.com")
        self.assertIn("huggingface.co", urls_gl[0], "voice-zh-offline Global first hop must be huggingface.co")
        self.assertIn("github.com", urls_gl[1], "voice-zh-offline Global second hop must be github.com")
        self.assertEqual(set(urls_cn), set(urls_gl), "Cross-region fallback must never drop candidate URLs")

        gram_entry = manifest["rime-wanxiang-gram"]
        self.assertTrue(bool(gram_entry.get("directRaw")), "rime-wanxiang-gram must enable directRaw")
        self.assertTrue(bool(gram_entry.get("skipDefaultCdn")))
        self.assertEqual(gram_entry["urls"], [])
        self.assertEqual(gram_entry["filename"], WANXIANG_GRAM_FILENAME)

        # Verify rawFallback candidate ordering for rime-wanxiang-gram in 'cn' vs 'global'
        raw_fb = manifest["rime-wanxiang-gram"]["rawFallback"]
        raw_cn = bundles._build_raw_fallback_candidates(
            raw_fb,
            effective_region="cn",
            mirror_prefix="https://gh-proxy.com",
        )
        raw_gl = bundles._build_raw_fallback_candidates(
            raw_fb,
            effective_region="global",
            mirror_prefix="https://gh-proxy.com",
        )
        self.assertIn("cnb.cool", raw_cn[0][1], "CN rawFallback first hop must be cnb.cool")
        self.assertTrue(raw_cn[1][1].startswith("https://gh-proxy.com/https://github.com/"))
        self.assertTrue(raw_gl[0][1].startswith("https://github.com/"), "Global rawFallback first hop must be github.com")
        self.assertIn("cnb.cool", raw_gl[-1][1], "Global rawFallback last hop must keep cnb.cool as fallback")

        # Verify DEFAULT_CDN_SOURCES keeps cloudflare-r2 strictly last in both 'cn' and 'global'
        for reg, expected_first in (("cn", "jsdelivr-gcore"), ("global", "jsdelivr-fastly")):
            def_cands = cdn_fetch.build_asset_candidate_urls(
                "swipe-en-lexicon-v1.tar.zst",
                expected_size=78492,
                region=reg,
            )
            self.assertEqual(def_cands[0][0], expected_first)
            self.assertEqual(def_cands[-1][0], "cloudflare-r2")

    def test_fast_connect_timeout_and_raw_fallback_and_local_raw_gram_import(self) -> None:
        """Verify connect_timeout_sec vs socket read timeout separation, rawFallback download install, and raw .gram import."""
        gram_bytes = make_synthetic_valid_gram_bytes(b"SYNTHETIC-GRAM-PAYLOAD")
        gram_sha = hashlib.sha256(gram_bytes).hexdigest()

        # 1) Verify _download_single_with_fallback passes connect_timeout_sec to urlopen and relaxes socket read timeout to 60s
        observed_timeouts: dict[str, float] = {}

        class FakeSock:
            def settimeout(self, val: float) -> None:
                observed_timeouts["read_timeout"] = val

        class FakeRaw:
            def __init__(self) -> None:
                self._sock = FakeSock()

        class FakeFP:
            def __init__(self) -> None:
                self.raw = FakeRaw()

        class FakeResp:
            def __init__(self, payload: bytes) -> None:
                self._bio = io.BytesIO(payload)
                self.fp = FakeFP()
                self.status = 200
                self.headers = {"Content-Length": str(len(payload))}

            def read(self, n: int = -1) -> bytes:
                return self._bio.read(n)

            def __enter__(self) -> "FakeResp":
                return self

            def __exit__(self, *args: object) -> None:
                pass

        def fake_urlopen(req: object, timeout: float = 0, **_kw: object) -> FakeResp:
            observed_timeouts["connect_timeout"] = timeout
            return FakeResp(gram_bytes)

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "out.gram"
            with mock.patch("urllib.request.urlopen", side_effect=fake_urlopen):
                cdn_fetch._download_single_with_fallback(
                    [("test-src", "https://example.com/out.gram")],
                    dest,
                    expected_sha256=gram_sha,
                    expected_size=len(gram_bytes),
                    connect_timeout_sec=10.0,
                    timeout_sec=60,
                )
            self.assertEqual(observed_timeouts["connect_timeout"], 10.0)
            self.assertEqual(observed_timeouts["read_timeout"], 60.0)

        # 2) Verify directRaw=True zero-.tar.zst direct .gram install (and directRaw=False .tar.zst 404 -> rawFallback)
        for direct_raw_mode in (True, False):
            for reg, expected_first_host in (("cn", "cnb.cool"), ("global", "github.com")):
                with tempfile.TemporaryDirectory() as tmp:
                    troot = Path(tmp)
                    pdir = troot / "plugin"
                    (pdir / "config").mkdir(parents=True)
                    (pdir / "licenses").mkdir(parents=True)
                    (pdir / "licenses" / "CC-BY-4.0.txt").write_bytes((REPO_ROOT / "licenses" / "CC-BY-4.0.txt").read_bytes())
                    mf = load_bundles_manifest(REPO_ROOT)
                    mf["bundles"]["rime-wanxiang-gram"]["directRaw"] = direct_raw_mode
                    if not direct_raw_mode:
                        mf["bundles"]["rime-wanxiang-gram"]["filename"] = "rime-wanxiang-gram-zh-hans-v1.tar.zst"
                        mf["bundles"]["rime-wanxiang-gram"]["urls"] = [
                            "https://github.com/ZacharyQin/keyboard-buddy/releases/download/assets-v1/rime-wanxiang-gram-zh-hans-v1.tar.zst"
                        ]
                    else:
                        mf["bundles"]["rime-wanxiang-gram"]["sha256"] = gram_sha
                        mf["bundles"]["rime-wanxiang-gram"]["size"] = len(gram_bytes)
                    mf["bundles"]["rime-wanxiang-gram"]["rawFallback"]["sha256"] = gram_sha
                    mf["bundles"]["rime-wanxiang-gram"]["rawFallback"]["size"] = len(gram_bytes)
                    mf["bundles"]["rime-wanxiang-gram"]["unpackedSize"] = len(gram_bytes) + 21209
                    (pdir / "config" / "bundles-manifest.json").write_text(json.dumps(mf), encoding="utf-8")

                    paths = KBPaths.resolve(troot / "data")
                    save_state(paths, {"downloadRegion": reg})
                    attempted_urls: list[str] = []

                    def fake_urlopen_fallback(req: object, timeout: float = 0, **_kw: object) -> FakeResp:
                        import urllib.error

                        url = getattr(req, "full_url", str(req))
                        attempted_urls.append(url)
                        if url.endswith(".tar.zst"):
                            raise urllib.error.HTTPError(url, 404, "Not Found", {}, io.BytesIO(b""))  # type: ignore[arg-type]
                        return FakeResp(gram_bytes)

                    with (
                        mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                        mock.patch("urllib.request.urlopen", side_effect=fake_urlopen_fallback),
                    ):
                        res = bundles.download_and_install_bundle(pdir, paths, "rime-wanxiang-gram")

                    self.assertEqual(res["sha256"], gram_sha)
                    if direct_raw_mode:
                        self.assertFalse(
                            any(u.endswith(".tar.zst") for u in attempted_urls),
                            "directRaw=True must NEVER request non-existent .tar.zst URLs",
                        )
                    else:
                        self.assertTrue(any(u.endswith(".tar.zst") for u in attempted_urls))
                    raw_attempts = [u for u in attempted_urls if u.endswith(".gram")]
                    self.assertGreaterEqual(len(raw_attempts), 1)
                    self.assertIn(expected_first_host, raw_attempts[0])

                    bdir = paths.bundles_dir / "rime-wanxiang-gram"
                    self.assertTrue(is_wanxiang_gram_bundle_ready(bdir))
                    self.assertTrue((bdir / "PROVENANCE.json").is_file())
                    self.assertTrue((bdir / "licenses" / "Wanxiang-LTS-NOTICE.md").is_file())
                    st_map = {b["id"]: b for b in bundles.get_bundle_statuses(pdir, paths)}
                    self.assertTrue(st_map["rime-wanxiang-gram"]["installed"])
                    self.assertFalse(st_map["rime-wanxiang-gram"]["needsUpdate"])

                    # Also verify direct local raw .gram import_local_bundle
                    bundles.remove_bundle(paths, "rime-wanxiang-gram")
                    local_raw = troot / "wanxiang-lts-zh-hans.gram"
                    local_raw.write_bytes(gram_bytes)
                    imp_res = bundles.import_local_bundle(pdir, paths, "rime-wanxiang-gram", local_raw)
                    self.assertEqual(imp_res["sha256"], gram_sha)
                    self.assertTrue(is_wanxiang_gram_bundle_ready(bdir))

    def test_cross_schema_three_state_custom_yaml_patches(self) -> None:
        """Verify 3-state grammar patch generation across rime_ice, wanxiang, rime_frost and all 4 Shuangpin schemas."""
        # State 1: enabled
        ice_base = repos.render_base_custom_patch("rime_ice", "rime_ice", enable_wanxiang_grammar=True)
        self.assertIn("grammar/language: wanxiang-lts-zh-hans", ice_base)
        self.assertIn("grammar/collocation_penalty: -12", ice_base)
        self.assertIn("grammar/weak_collocation_penalty: -24", ice_base)
        self.assertIn("translator/contextual_suggestions: true", ice_base)
        self.assertIn("translator/max_homophones: 7", ice_base)

        frost_base = repos.render_base_custom_patch("rime_frost", "rime_frost", enable_wanxiang_grammar=True)
        self.assertIn("grammar/language: wanxiang-lts-zh-hans", frost_base)
        self.assertIn("grammar/collocation_penalty: -14", frost_base)
        self.assertIn("grammar/non_collocation_penalty: -4", frost_base)
        self.assertIn("translator/contextual_suggestions: true", frost_base)

        wx_base = repos.render_base_custom_patch("wanxiang", "wanxiang", enable_wanxiang_grammar=True)
        self.assertIn("grammar/language: wanxiang-lts-zh-hans", wx_base)
        self.assertNotIn("contextual_suggestions: true", wx_base)

        wx_sp = repos.render_shuangpin_custom_patch(
            "flypy",
            "double_pinyin_flypy",
            "wanxiang",
            enable_wanxiang_grammar=True,
            base_default_schema="wanxiang",
        )
        self.assertIn("grammar/language: wanxiang-lts-zh-hans", wx_sp)
        self.assertIn("grammar/collocation_max_length: 6", wx_sp)
        self.assertIn("grammar/weak_collocation_penalty: -100", wx_sp)
        self.assertIn("translator/max_homophones: 8", wx_sp)

        # State 2: installed but disabled -> explicit disable_grammar=True overrides native wanxiang/frost grammar!
        for base_s in ("rime_ice", "wanxiang", "rime_frost"):
            dis_b = repos.render_base_custom_patch(base_s, base_s, disable_grammar=True, enable_wanxiang_grammar=False)
            self.assertIn('grammar/language: ""', dis_b)
            self.assertIn("translator/contextual_suggestions: false", dis_b)
            self.assertIn("translator/max_homophones: 1", dis_b)

    def test_end_to_end_real_librime_octagram_hardlink_toggle_remove_unmanaged_and_cascades(self) -> None:
        """Full E2E verification with real librime.so + octagram + rime-ice + rime-wanxiang-gram-zh-hans-v1.tar.zst."""
        rt_arc, ice_arc, gram_src = resolve_release_archives_or_skip(self)

        async def _scenario() -> None:
            with tempfile.TemporaryDirectory(dir="/var/tmp") as tmp:
                troot = Path(tmp)
                sim_cdn = troot / "sim-cdn"
                sim_cdn.mkdir()
                for arc in (rt_arc, ice_arc):
                    dst_p = sim_cdn / arc.name
                    try:
                        os.link(arc, dst_p)
                    except OSError:
                        import shutil
                        shutil.copy2(arc, dst_p)
                gram_arc = sim_cdn / WANXIANG_GRAM_FILENAME
                if gram_src.name == WANXIANG_GRAM_FILENAME:
                    try:
                        os.link(gram_src, gram_arc)
                    except OSError:
                        import shutil
                        shutil.copy2(gram_src, gram_arc)
                else:
                    import subprocess
                    subprocess.run(
                        ["tar", "--zstd", "-xf", str(gram_src), "-C", str(sim_cdn), WANXIANG_GRAM_FILENAME],
                        check=True,
                    )

                data_dir = troot / "kb-data"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()

                try:
                  with mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": str(sim_cdn)}, clear=False):
                    # Pre-init gate: before core engine is initialized, all 3 grammar bundle entry points MUST reject!
                    with self.assertRaisesRegex(ValueError, "请先初始化核心词库引擎"):
                        await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID)
                    with self.assertRaisesRegex(ValueError, "请先初始化核心词库引擎"):
                        await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(gram_arc))
                    with self.assertRaisesRegex(ValueError, "请先初始化核心词库引擎"):
                        await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, True)

                    # Bootstrap real librime runtime + rime-ice
                    st_boot = await plugin.bootstrap_core_engine("rime-ice")
                    self.assertTrue(st_boot["enabled"])
                    self.assertTrue(st_boot["deployed"])

                    # (1) Install & enable rime-wanxiang-gram -> verify zero-copy hardlink, 5 .custom.yaml patches, build, & FFI preview
                    st_on = await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID)
                    gram_b_status = next(b for b in st_on["bundles"] if b["id"] == WANXIANG_GRAM_BUNDLE_ID)
                    self.assertTrue(gram_b_status["installed"])
                    self.assertTrue(gram_b_status["enabled"])
                    self.assertFalse(gram_b_status["needsUpdate"])
                    self.assertFalse(st_on["unmanagedWanxiangGram"])

                    bundle_gram = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID / WANXIANG_GRAM_FILENAME
                    mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
                    self.assertTrue(bundle_gram.is_file())
                    self.assertTrue(mounted_gram.is_file())
                    st_b = os.lstat(bundle_gram)
                    st_m = os.lstat(mounted_gram)
                    self.assertEqual(st_b.st_ino, st_m.st_ino, "Mounted rime-user .gram MUST be a zero-copy hardlink!")
                    self.assertGreaterEqual(st_m.st_nlink, 2)

                    for custom_name in (
                        "rime_ice.custom.yaml",
                        "double_pinyin_flypy.custom.yaml",
                        "double_pinyin.custom.yaml",
                        "double_pinyin_mspy.custom.yaml",
                        "double_pinyin_sogou.custom.yaml",
                    ):
                        ctxt = (paths.rime_user_dir / custom_name).read_text(encoding="utf-8")
                        self.assertIn("grammar/language: wanxiang-lts-zh-hans", ctxt, custom_name)

                    built_ice = (paths.rime_user_dir / "build" / "rime_ice.schema.yaml").read_text(encoding="utf-8")
                    self.assertIn("wanxiang-lts-zh-hans", built_ice)

                    prev_full = await plugin.preview_candidates("nihaoshijie")
                    self.assertTrue(prev_full["candidates"], f"Expected real librime+octagram candidates, got {prev_full}")

                    # If built keyboard-buddy-core binary is present, verify live RPC get_storage_usage() rimeGrammar & inode dedup!
                    if plugin._host.core_binary_path().is_file():
                        usage_on = await plugin.get_storage_usage()
                        self.assertTrue(usage_on.get("ok"), usage_on)
                        cats_on = usage_on["categories"]
                        cat_ids = [c["id"] for c in cats_on]
                        self.assertEqual(cat_ids[:4], ["offlineVoice", "rimeGrammar", "rimeData", "swipeAssets"])
                        by_cat = {c["id"]: c for c in cats_on}
                        self.assertGreaterEqual(by_cat["rimeGrammar"]["bytes"], 383_997_996)
                        self.assertLess(by_cat["rimeData"]["bytes"], 200_000_000, "rimeData must NOT double-count 384 MB hardlinked .gram")
                        self.assertEqual(
                            by_cat["swipeAssets"]["bytes"],
                            usage_on["compiledSwipeCacheBytes"],
                            "swipeAssets must contain 0 bundle bytes from rime-wanxiang-gram",
                        )

                    # Verify derived Shuangpin also works with Octagram active
                    await plugin.set_shuangpin_config({"enabled": True, "scheme": "flypy"})
                    prev_sp = await plugin.preview_candidates("nihk")
                    self.assertTrue(prev_sp["candidates"], f"Expected Shuangpin candidates with Octagram, got {prev_sp}")
                    await plugin.set_shuangpin_config({"enabled": False})

                    # (2) Toggle OFF set_bundle_enabled("rime-wanxiang-gram", False) -> unlinks managed hardlink & writes disable_grammar
                    st_off = await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, False)
                    gram_b_off = next(b for b in st_off["bundles"] if b["id"] == WANXIANG_GRAM_BUNDLE_ID)
                    self.assertTrue(gram_b_off["installed"])
                    self.assertFalse(gram_b_off["enabled"])
                    self.assertFalse(mounted_gram.exists(), "Managed hardlink in rime-user must be unlinked when disabled")
                    self.assertTrue(bundle_gram.is_file(), "Bundle payload itself must stay installed when toggled off")
                    self.assertIn(
                        'grammar/language: ""',
                        (paths.rime_user_dir / "rime_ice.custom.yaml").read_text(encoding="utf-8"),
                    )
                    built_off = (paths.rime_user_dir / "build" / "rime_ice.schema.yaml").read_text(encoding="utf-8")
                    self.assertNotIn("wanxiang-lts-zh-hans", built_off)

                    # Toggle back ON -> remounts zero-copy hardlink and recompiles with grammar enabled
                    st_reon = await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, True)
                    self.assertTrue(next(b for b in st_reon["bundles"] if b["id"] == WANXIANG_GRAM_BUNDLE_ID)["enabled"])
                    self.assertTrue(mounted_gram.is_file())
                    self.assertEqual(os.lstat(bundle_gram).st_ino, os.lstat(mounted_gram).st_ino)
                    self.assertIn(
                        "wanxiang-lts-zh-hans",
                        (paths.rime_user_dir / "build" / "rime_ice.schema.yaml").read_text(encoding="utf-8"),
                    )

                    # (3) remove_bundle("rime-wanxiang-gram"): holding .lease LOCK_SH rejects without corrupting state!
                    lease_fp = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID / ".lease"
                    lease_fd = os.open(str(lease_fp), os.O_RDONLY)
                    try:
                        fcntl.flock(lease_fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                        with self.assertRaises(BundleInUseError):
                            await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)
                        self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                        self.assertTrue(bundle_gram.is_file())
                        self.assertTrue(mounted_gram.is_file())
                    finally:
                        fcntl.flock(lease_fd, fcntl.LOCK_UN)
                        os.close(lease_fd)

                    # Release .lease -> remove_bundle succeeds cleanly end-to-end
                    st_rm = await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)
                    gram_b_rm = next(b for b in st_rm["bundles"] if b["id"] == WANXIANG_GRAM_BUNDLE_ID)
                    self.assertFalse(gram_b_rm["installed"])
                    self.assertFalse(gram_b_rm["enabled"])
                    self.assertFalse((paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID).exists())
                    self.assertFalse(mounted_gram.exists())
                    self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                    built_rm = (paths.rime_user_dir / "build" / "rime_ice.schema.yaml").read_text(encoding="utf-8")
                    self.assertNotIn("wanxiang-lts-zh-hans", built_rm)
                    prev_after_rm = await plugin.preview_candidates("nihao")
                    self.assertTrue(prev_after_rm["candidates"])

                    if plugin._host.core_binary_path().is_file():
                        usage_rm = await plugin.get_storage_usage()
                        self.assertTrue(usage_rm.get("ok"), usage_rm)
                        by_cat_rm = {c["id"]: c for c in usage_rm["categories"]}
                        self.assertEqual(by_cat_rm["rimeGrammar"]["bytes"], 0)
                        self.assertEqual(by_cat_rm["rimeGrammar"]["files"], 0)

                    lic_after_rm = await plugin.get_licenses()
                    opt_rm = next(a for a in lic_after_rm["optionalAssets"] if a["id"] == WANXIANG_GRAM_BUNDLE_ID)
                    self.assertFalse(opt_rm["installed"])
                    self.assertFalse(any(f["assetId"] == WANXIANG_GRAM_BUNDLE_ID for f in lic_after_rm["runtimeFiles"]))

                    # Prepare a slimmed rime-ice dictionary & compact valid .gram archive on a cloned plugin_dir
                    # so steps (4) & (5) still execute REAL librime.so FFI deploys in <3s instead of unpacking 334 MiB 3x!
                    fast_gram_bytes = make_synthetic_valid_gram_bytes(b"FAST-REAL-LIBRIME-CASCADE")
                    fast_gram_sha = hashlib.sha256(fast_gram_bytes).hexdigest()
                    fast_raw_fp = troot / WANXIANG_GRAM_FILENAME
                    fast_raw_fp.write_bytes(fast_gram_bytes)

                    fast_pdir = troot / "fast-plugin"
                    fast_pdir.mkdir()
                    for sub in ("config", "licenses", "py_modules", "ibus"):
                        os.symlink(REPO_ROOT / sub, fast_pdir / sub)
                    os.unlink(fast_pdir / "config")
                    (fast_pdir / "config").mkdir()
                    for cf in (REPO_ROOT / "config").iterdir():
                        if cf.name == "bundles-manifest.json":
                            mf_fast = load_bundles_manifest(REPO_ROOT)
                            mf_fast["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["sha256"] = fast_gram_sha
                            mf_fast["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["size"] = len(fast_gram_bytes)
                            mf_fast["bundles"][WANXIANG_GRAM_BUNDLE_ID]["unpackedSize"] = len(fast_gram_bytes) + 21209
                            (fast_pdir / "config" / "bundles-manifest.json").write_text(
                                json.dumps(mf_fast), encoding="utf-8"
                            )
                        else:
                            os.symlink(cf, fast_pdir / "config" / cf.name)

                    # Slim rime_ice.dict.yaml inside repos/rime-ice so real librime.so compiles all 5 schemas in ~0.3s
                    (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
                        '---\nname: rime_ice\nversion: "1.0"\nsort: by_weight\n...\n你好\tni hao\t100\n世界\tshi jie\t100\n',
                        encoding="utf-8",
                    )
                    plugin._host.plugin_dir = fast_pdir

                    # (4) Unmanaged manual rime-user/wanxiang-lts-zh-hans.gram protection
                    manual_payload = make_synthetic_valid_gram_bytes(b"USER-MANUAL-SENTINEL-KEEP")
                    mounted_gram.write_bytes(manual_payload)
                    manual_ino = os.lstat(mounted_gram).st_ino
                    st_unm = await plugin.get_state()
                    self.assertTrue(st_unm["unmanagedWanxiangGram"])

                    # Install & uninstall bundle while unmanaged .gram is present -> NEVER overwrites or deletes user file!
                    await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(fast_raw_fp))
                    self.assertEqual(os.lstat(mounted_gram).st_ino, manual_ino)
                    self.assertEqual(mounted_gram.read_bytes(), manual_payload)
                    await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)
                    self.assertTrue(mounted_gram.is_file())
                    self.assertEqual(os.lstat(mounted_gram).st_ino, manual_ino)
                    self.assertEqual(mounted_gram.read_bytes(), manual_payload)
                    self.assertTrue((await plugin.get_state())["unmanagedWanxiangGram"])
                    mounted_gram.unlink()

                    # (5) Cascade uninstalls & O(1) _snapshot_tree hardlink check
                    await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(fast_raw_fp))
                    self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                    self.assertTrue(mounted_gram.is_file())

                    # Verify _snapshot_tree hardlinks .gram without copying
                    snap_dst = troot / "snap-check"
                    rpc_lexicon._snapshot_tree(paths.rime_user_dir, snap_dst)
                    self.assertEqual(
                        os.lstat(mounted_gram).st_ino,
                        os.lstat(snap_dst / WANXIANG_GRAM_FILENAME).st_ino,
                        "_snapshot_tree must hardlink .gram files in O(1)",
                    )

                    # 5a) remove_runtime_bundle disables rime-wanxiang-gram AND flags rimeNeedsRedeploy=True
                    await plugin.remove_runtime_bundle()
                    st_after_rt_rm = load_state(paths)
                    self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, st_after_rt_rm["enabledBundles"])
                    self.assertTrue(st_after_rt_rm.get("rimeNeedsRedeploy"))

                    # Reinstalling runtime automatically triggers _redeploy_if_flagged_after_runtime_ready and unmounts .gram!
                    await plugin.install_runtime()
                    self.assertFalse(load_state(paths).get("rimeNeedsRedeploy"))
                    self.assertFalse(mounted_gram.exists())
                    self.assertNotIn(
                        "wanxiang-lts-zh-hans",
                        (paths.rime_user_dir / "build" / "rime_ice.schema.yaml").read_text(encoding="utf-8"),
                    )

                    # 5b) Re-enable grammar, then uninstall_repo("rime-ice") -> cascades rime-wanxiang-gram off & cleans rime-user
                    await plugin.set_enabled(True)
                    await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, True)
                    self.assertTrue(mounted_gram.is_file())
                    await plugin.uninstall_repo("rime-ice")
                    self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                    self.assertFalse(mounted_gram.exists())

                    # 5c) Re-bootstrap rime-ice + re-enable grammar, then remove_rime_core_assets -> cascades rime-wanxiang-gram off
                    await plugin.bootstrap_core_engine("rime-ice")
                    await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, True)
                    self.assertTrue(mounted_gram.is_file())
                    await plugin.remove_rime_core_assets()
                    self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                    self.assertFalse(mounted_gram.exists())

                finally:
                    await plugin._unload()

        asyncio.run(_scenario())


    def _setup_synthetic_plugin_env(self, troot: Path) -> tuple[Plugin, KBPaths, Path, bytes, str]:
        """Create a self-contained synthetic Rime + grammar manifest test environment requiring zero external archives."""
        gram_bytes = make_synthetic_valid_gram_bytes(b"SYNTHETIC-CI-GRAM-MODEL")
        gram_sha = hashlib.sha256(gram_bytes).hexdigest()
        raw_gram_fp = troot / WANXIANG_GRAM_FILENAME
        raw_gram_fp.write_bytes(gram_bytes)

        pdir = troot / "plugin"
        pdir.mkdir()
        for sub in ("licenses", "py_modules", "ibus"):
            os.symlink(REPO_ROOT / sub, pdir / sub)
        (pdir / "config").mkdir()
        for cf in (REPO_ROOT / "config").iterdir():
            if cf.name == "bundles-manifest.json":
                mf = load_bundles_manifest(REPO_ROOT)
                mf["bundles"][WANXIANG_GRAM_BUNDLE_ID]["sha256"] = gram_sha
                mf["bundles"][WANXIANG_GRAM_BUNDLE_ID]["size"] = len(gram_bytes)
                mf["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["sha256"] = gram_sha
                mf["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["size"] = len(gram_bytes)
                mf["bundles"][WANXIANG_GRAM_BUNDLE_ID]["unpackedSize"] = len(gram_bytes) + 21209
                (pdir / "config" / "bundles-manifest.json").write_text(json.dumps(mf), encoding="utf-8")
            else:
                os.symlink(cf, pdir / "config" / cf.name)

        plugin = Plugin(plugin_dir=pdir, data_dir=troot / "data")
        paths = plugin._host.paths()
        paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
        paths.librime_so.write_bytes(b"\x7fELFmock")
        (paths.repos_dir / "rime-ice").mkdir(parents=True, exist_ok=True)
        (paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(
            "schema:\n  schema_id: rime_ice\ntranslator:\n  dictionary: rime_ice\n",
            encoding="utf-8",
        )
        (paths.repos_dir / "rime-ice" / "rime_ice.dict.yaml").write_text(
            '---\nname: rime_ice\nversion: "1.0"\nsort: by_weight\n...\n你好\tni hao\t100\n',
            encoding="utf-8",
        )
        repos.save_installed_repos(paths, {"rime-ice": {"installedAt": 1, "versionRef": "synthetic"}})
        save_state(
            paths,
            {
                "enabled": True,
                "activeRepoId": "rime-ice",
                "activeSchema": "rime_ice",
                "rimeNeedsRedeploy": False,
            },
        )
        repos.assemble_rime_workspace(pdir, paths)
        self._fake_rime_deploy(pdir, paths)
        return plugin, paths, raw_gram_fp, gram_bytes, gram_sha

    @staticmethod
    def _fake_rime_deploy(_plugin_dir: Path, paths: KBPaths, _timeout: float = 180.0) -> None:
        from keyboard_buddy.paths import update_state_atomic

        bdir = paths.rime_user_dir / "build"
        bdir.mkdir(parents=True, exist_ok=True)
        custom_fp = paths.rime_user_dir / "rime_ice.custom.yaml"
        custom_txt = custom_fp.read_text(encoding="utf-8") if custom_fp.is_file() else ""
        (bdir / "default.yaml").write_text("schema_list: [{schema: rime_ice}]\n", encoding="utf-8")
        (bdir / "rime_ice.schema.yaml").write_text(custom_txt, encoding="utf-8")
        update_state_atomic(
            paths,
            lambda cur: {"reloadEpoch": int(cur.get("reloadEpoch") or 0) + 1, "rimeNeedsRedeploy": False},
        )

    def test_p1_04_ci_archive_dual_mode_and_synthetic_lifecycle_normalization_and_cascades(self) -> None:
        """Verify KB_CDN_ARTIFACTS_DIR / KB_REQUIRE_RELEASE_ARCHIVES dual mode and full archive-free synthetic lifecycle."""
        with tempfile.TemporaryDirectory() as empty_tmp:
            with mock.patch.dict(
                os.environ,
                {"KB_CDN_ARTIFACTS_DIR": empty_tmp, "KB_REQUIRE_RELEASE_ARCHIVES": "0"},
                clear=False,
            ):
                with self.assertRaises(unittest.SkipTest):
                    resolve_release_archives_or_skip(self)
            with mock.patch.dict(
                os.environ,
                {"KB_CDN_ARTIFACTS_DIR": empty_tmp, "KB_REQUIRE_RELEASE_ARCHIVES": "1"},
                clear=False,
            ):
                with self.assertRaises(AssertionError):
                    resolve_release_archives_or_skip(self)

        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                troot = Path(tmp)
                plugin, paths, raw_gram_fp, _gram_bytes, _gram_sha = self._setup_synthetic_plugin_env(troot)
                mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
                bundle_gram = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID / WANXIANG_GRAM_FILENAME

                try:
                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                        mock.patch.object(plugin._host, "notify_core_reload", new=mock.AsyncMock()),
                    ):
                        # P1-01 pre-check: set_bundle_enabled(..., True) before bundle is installed MUST reject without mutating enabledBundles!
                        with self.assertRaisesRegex(ValueError, "请先下载或导入万象 LTS 中文语法模型"):
                            await plugin.set_bundle_enabled(f"  {WANXIANG_GRAM_BUNDLE_ID}  ", True)
                        self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths).get("enabledBundles") or [])

                        # P2-01 whitespace bundle_id normalization on import_local_bundle, set_bundle_enabled, and remove_bundle
                        st_imp = await plugin.import_local_bundle(f"  {WANXIANG_GRAM_BUNDLE_ID}  ", str(raw_gram_fp))
                        b_info = next(b for b in st_imp["bundles"] if b["id"] == WANXIANG_GRAM_BUNDLE_ID)
                        self.assertTrue(b_info["installed"])
                        self.assertTrue(b_info["enabled"])
                        self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                        self.assertNotIn(f"  {WANXIANG_GRAM_BUNDLE_ID}  ", load_state(paths)["enabledBundles"])
                        self.assertTrue(mounted_gram.is_file())
                        self.assertEqual(os.lstat(bundle_gram).st_ino, os.lstat(mounted_gram).st_ino)

                        # Toggle OFF & ON with whitespace-padded bundle_id
                        await plugin.set_bundle_enabled(f" {WANXIANG_GRAM_BUNDLE_ID}\n", False)
                        self.assertFalse(mounted_gram.exists())
                        self.assertIn('grammar/language: ""', (paths.rime_user_dir / "rime_ice.custom.yaml").read_text("utf-8"))

                        # P2-03: remove_runtime_bundle sets rimeNeedsRedeploy=True whenever activeRepoId is present (even if gram is disabled!)
                        await plugin.remove_runtime_bundle()
                        self.assertTrue(load_state(paths)["rimeNeedsRedeploy"])

                        # Restore runtime & toggle back ON
                        paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                        paths.librime_so.write_bytes(b"\x7fELFmock")
                        await plugin.set_enabled(True)
                        await plugin.set_bundle_enabled(f"  {WANXIANG_GRAM_BUNDLE_ID}  ", True)
                        self.assertTrue(mounted_gram.is_file())

                        # .lease LOCK_SH contention rejects remove_bundle without corrupting state or unmounting
                        lease_fd = os.open(str(paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID / ".lease"), os.O_RDONLY)
                        try:
                            fcntl.flock(lease_fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                            with self.assertRaises(BundleInUseError):
                                await plugin.remove_bundle(f"  {WANXIANG_GRAM_BUNDLE_ID}  ")
                            self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                            self.assertTrue(bundle_gram.is_file())
                            self.assertTrue(mounted_gram.is_file())
                        finally:
                            fcntl.flock(lease_fd, fcntl.LOCK_UN)
                            os.close(lease_fd)

                        # Clean remove_bundle with whitespace-padded bundle_id
                        await plugin.remove_bundle(f"  {WANXIANG_GRAM_BUNDLE_ID}  ")
                        self.assertFalse(bundle_gram.exists())
                        self.assertFalse(mounted_gram.exists())
                        self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])

                        # Unmanaged manual .gram protection + uninstall_repo & remove_rime_core_assets cascades
                        manual_bytes = make_synthetic_valid_gram_bytes(b"CI-MANUAL-USER-GRAM")
                        mounted_gram.write_bytes(manual_bytes)
                        manual_ino = os.lstat(mounted_gram).st_ino
                        self.assertTrue(repos.is_unmanaged_wanxiang_gram_present(paths))
                        await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_gram_fp))
                        self.assertEqual(os.lstat(mounted_gram).st_ino, manual_ino)
                        await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)
                        self.assertEqual(os.lstat(mounted_gram).st_ino, manual_ino)
                        mounted_gram.unlink()

                        await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_gram_fp))
                        self.assertTrue(mounted_gram.is_file())
                        await plugin.uninstall_repo("rime-ice")
                        self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                        self.assertFalse(mounted_gram.exists())
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

    def test_p1_03_interrupted_first_mount_cleanup_and_same_inode_managed_identity(self) -> None:
        """Verify interrupted first-time assemble_rime_workspace cleans newly created .gram AND same-inode residual is never misclassified as unmanaged."""
        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                troot = Path(tmp)
                plugin, paths, raw_gram_fp, _gram_bytes, _gram_sha = self._setup_synthetic_plugin_env(troot)
                mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
                bundle_gram = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID / WANXIANG_GRAM_FILENAME

                try:
                    bundles.import_local_bundle(plugin._host.plugin_dir, paths, WANXIANG_GRAM_BUNDLE_ID, raw_gram_fp)
                    rpc_swipe.enable_bundle_flag(paths, WANXIANG_GRAM_BUNDLE_ID)

                    # (A) Fault injection mid-assemble_rime_workspace AFTER .gram hardlink is created but BEFORE manifest is written!
                    orig_render_base = repos.render_base_custom_patch

                    def boom_after_hardlink(*args: object, **kwargs: object) -> str:
                        # At this exact point, _link_or_copy_managed_file HAS already hardlinked rime-user/wanxiang-lts-zh-hans.gram!
                        self.assertTrue(mounted_gram.is_file())
                        raise RuntimeError("disk fault before manifest write")

                    with mock.patch("keyboard_buddy.repos.render_base_custom_patch", side_effect=boom_after_hardlink):
                        with self.assertRaisesRegex(RuntimeError, "disk fault before manifest write"):
                            repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)

                    # newly_created_rels rollback MUST have unlinked mounted_gram so zero unregistered orphan remains!
                    self.assertFalse(mounted_gram.exists())

                    # (B) Even if an external crash (SIGKILL) left mounted_gram hardlinked to bundle_gram WITHOUT being in .kb-managed-files.json:
                    os.link(bundle_gram, mounted_gram)
                    mf_data = json.loads((paths.rime_user_dir / repos.MANAGED_RIME_MANIFEST_NAME).read_text("utf-8"))
                    self.assertNotIn(WANXIANG_GRAM_FILENAME, mf_data["files"])

                    self.assertTrue(repos._is_same_inode_as_installed_gram_bundle(paths, mounted_gram))
                    self.assertFalse(
                        repos.is_unmanaged_wanxiang_gram_present(paths),
                        "Same-inode plugin hardlink must NEVER be misclassified as an unmanaged user file!",
                    )
                    self.assertTrue(repos.is_managed_rime_user_file(paths, WANXIANG_GRAM_FILENAME))

                    # Subsequent remove_bundle MUST cleanly unlink both bundle_gram AND the unrecorded same-inode mounted_gram!
                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)

                    self.assertFalse(bundle_gram.exists())
                    self.assertFalse(mounted_gram.exists(), "remove_bundle must purge unrecorded same-inode hardlink!")
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

    def test_p1_01_p1_02_transactional_rollbacks_and_recovery_error_propagation(self) -> None:
        """Verify full transactional rollback on deploy/reconcile failures across remove, toggle, import, install + recovery error propagation."""
        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                troot = Path(tmp)
                plugin, paths, raw_gram_fp, gram_bytes, gram_sha = self._setup_synthetic_plugin_env(troot)
                mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
                bundle_dir = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID
                bundle_gram = bundle_dir / WANXIANG_GRAM_FILENAME

                try:
                    # 1) Fresh import_local_bundle deploy failure -> removes newly imported bundle, rolls back enabledBundles & rime-user!
                    with (
                        mock.patch(
                            "keyboard_buddy.repos.run_rime_deploy_subprocess",
                            side_effect=RuntimeError("deploy failed on import"),
                        ),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        with self.assertRaisesRegex(RuntimeError, "deploy failed on import"):
                            await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_gram_fp))

                    self.assertFalse(bundle_dir.exists(), "Failed initial import must roll back newly installed bundle dir")
                    self.assertFalse(mounted_gram.exists(), "Failed initial import must roll back rime-user hardlink")
                    self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths).get("enabledBundles") or [])

                    # 2) Fresh install_bundle deploy failure + _recover_ibus_safely failure (P1-02 error propagation!)
                    sim_cdn = troot / "sim-cdn"
                    sim_cdn.mkdir()
                    (sim_cdn / WANXIANG_GRAM_FILENAME).write_bytes(gram_bytes)
                    # Force .tar.zst miss in sim-cdn -> rawFallback picks up sim-cdn/wanxiang-lts-zh-hans.gram!
                    with (
                        mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": str(sim_cdn)}, clear=False),
                        mock.patch("urllib.request.urlopen", side_effect=OSError("offline test")),
                        mock.patch(
                            "keyboard_buddy.repos.run_rime_deploy_subprocess",
                            side_effect=RuntimeError("deploy failed on install"),
                        ),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(
                            plugin._host,
                            "reconcile_ibus",
                            new=mock.AsyncMock(side_effect=RuntimeError("ibus restart failed")),
                        ),
                    ):
                        with self.assertRaises(RuntimeError) as ctx_inst:
                            await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID)

                    self.assertIn("deploy failed on install", str(ctx_inst.exception))
                    self.assertIn("服务恢复异常", str(ctx_inst.exception))
                    self.assertIn("ibus restart failed", str(ctx_inst.exception))
                    self.assertEqual(plugin._host.task["status"], "error")
                    self.assertIn("服务恢复异常", plugin._host.task["message"])
                    self.assertFalse(bundle_dir.exists(), "Failed initial install must roll back newly installed bundle dir")
                    self.assertFalse(mounted_gram.exists())
                    self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths).get("enabledBundles") or [])

                    # Now succeed installing grammar bundle cleanly
                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_gram_fp))

                    orig_bundle_ino = os.lstat(bundle_gram).st_ino
                    self.assertEqual(os.lstat(mounted_gram).st_ino, orig_bundle_ino)
                    user_phrase_text = "# Rime table\n自定义保留\tzdy\t999\n"
                    paths.custom_phrase_file.write_text(user_phrase_text, encoding="utf-8")

                    # 3) set_bundle_enabled(..., False) deploy failure -> rolls back enabledBundles & keeps .gram hardlink mounted!
                    with (
                        mock.patch(
                            "keyboard_buddy.repos.run_rime_deploy_subprocess",
                            side_effect=RuntimeError("toggle off deploy boom"),
                        ),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        with self.assertRaisesRegex(RuntimeError, "toggle off deploy boom"):
                            await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, False)

                    self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                    self.assertTrue(mounted_gram.is_file())
                    self.assertEqual(os.lstat(mounted_gram).st_ino, orig_bundle_ino)
                    self.assertIn(
                        "grammar/language: wanxiang-lts-zh-hans",
                        (paths.rime_user_dir / "rime_ice.custom.yaml").read_text("utf-8"),
                    )

                    # 4) remove_bundle deploy failure -> restores staged bundle, mounted hardlink, custom.yaml, state, AND preserves custom_phrase.txt!
                    with (
                        mock.patch(
                            "keyboard_buddy.repos.run_rime_deploy_subprocess",
                            side_effect=RuntimeError("remove deploy boom"),
                        ),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(
                            plugin._host,
                            "reconcile_ibus",
                            new=mock.AsyncMock(side_effect=RuntimeError("daemon respawn timeout")),
                        ),
                    ):
                        with self.assertRaises(RuntimeError) as ctx_rm:
                            await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)

                    self.assertIn("remove deploy boom", str(ctx_rm.exception))
                    self.assertIn("服务恢复异常", str(ctx_rm.exception))
                    self.assertTrue(bundle_gram.is_file(), "Staged bundle must be restored on remove_bundle failure")
                    self.assertEqual(os.lstat(bundle_gram).st_ino, orig_bundle_ino)
                    self.assertTrue(mounted_gram.is_file(), "Mounted .gram hardlink must be restored on remove_bundle failure")
                    self.assertEqual(os.lstat(mounted_gram).st_ino, orig_bundle_ino)
                    self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])
                    self.assertEqual(paths.custom_phrase_file.read_text("utf-8"), user_phrase_text)
                    self.assertFalse(
                        any(
                            p.name.startswith((".removing-", f".{WANXIANG_GRAM_BUNDLE_ID}.old-", f".{WANXIANG_GRAM_BUNDLE_ID}.stage-"))
                            for p in paths.bundles_dir.iterdir()
                        ),
                        "Zero staged removal/backup directories may remain after rollback",
                    )
                    self.assertFalse(
                        any(p.name.startswith(".rime-user-tx-") for p in paths.data_dir.iterdir()),
                        "Zero .rime-user-tx-* snapshots may remain after rollback",
                    )
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

    def test_p2_02_p2_04_exdev_floor_build_chmod_raw_cap_and_repo_mirror_fallback(self) -> None:
        """Verify EXDEV-only copy + 1 GiB floor, build script input mode preservation, rawFallback cap, and download_repo mirror fallback."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            plugin, paths, raw_gram_fp, gram_bytes, _gram_sha = self._setup_synthetic_plugin_env(troot)
            bundles.import_local_bundle(plugin._host.plugin_dir, paths, WANXIANG_GRAM_BUNDLE_ID, raw_gram_fp)
            rpc_swipe.enable_bundle_flag(paths, WANXIANG_GRAM_BUNDLE_ID)

            # (A) Non-EXDEV OSError (e.g. EPERM) from os.link MUST re-raise without silent copy!
            with mock.patch("os.link", side_effect=OSError(errno.EPERM, "hardlink forbidden")):
                with self.assertRaises(OSError) as eperm_ctx:
                    repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)
                self.assertEqual(eperm_ctx.exception.errno, errno.EPERM)

            # (B) EXDEV enforces MIN_POST_INSTALL_FREE_BYTES (1 GiB floor): fails when free space < 1 GiB + size, succeeds when >= 1 GiB + size
            with (
                mock.patch("os.link", side_effect=OSError(errno.EXDEV, "cross-device link")),
                mock.patch(
                    "keyboard_buddy.paths._statvfs_available_bytes_strict",
                    return_value=MIN_POST_INSTALL_FREE_BYTES - 1024,
                ),
            ):
                with self.assertRaises(OSError) as enospc_ctx:
                    repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)
                self.assertEqual(enospc_ctx.exception.errno, errno.ENOSPC)

            with (
                mock.patch("os.link", side_effect=OSError(errno.EXDEV, "cross-device link")),
                mock.patch(
                    "keyboard_buddy.paths._statvfs_available_bytes_strict",
                    return_value=MIN_POST_INSTALL_FREE_BYTES + len(gram_bytes) + 64 * 1024 * 1024,
                ),
            ):
                repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)
            self.assertTrue((paths.rime_user_dir / WANXIANG_GRAM_FILENAME).is_file())

            # (C) build-wanxiang-gram-bundle.py must NOT mutate input .gram permissions when hardlinking!
            os.chmod(raw_gram_fp, 0o600)
            self.assertEqual(os.stat(raw_gram_fp).st_mode & 0o777, 0o600)
            import importlib.util

            spec = importlib.util.spec_from_file_location(
                "build_wanxiang_gram_bundle",
                REPO_ROOT / "scripts" / "build-wanxiang-gram-bundle.py",
            )
            assert spec and spec.loader
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            out_zst = troot / "test-perm-out.tar.zst"
            with (
                mock.patch.object(mod, "WANXIANG_GRAM_RAW_SIZE", len(gram_bytes)),
                mock.patch.object(mod, "WANXIANG_GRAM_RAW_SHA256", hashlib.sha256(gram_bytes).hexdigest()),
            ):
                mod.build_wanxiang_gram_bundle(raw_gram_fp, out_zst, zstd_level=1, work_tmp_root=troot)
            self.assertEqual(
                os.stat(raw_gram_fp).st_mode & 0o777,
                0o600,
                "build_wanxiang_gram_bundle must preserve input file mode when hardlinking",
            )

            # (C2) rawFallback passes max_download_bytes capped strictly to raw_size (eff_raw_max_dl == len(gram_bytes))
            captured_max_dl: list[int] = []
            orig_dl_single = cdn_fetch._download_single_with_fallback

            def spy_dl_single(*args: object, **kwargs: object) -> None:
                captured_max_dl.append(int(kwargs.get("max_download_bytes") or 0))
                dest_p = args[1]
                assert isinstance(dest_p, Path)
                dest_p.write_bytes(gram_bytes)

            cap_paths = KBPaths.resolve(troot / "raw-cap-data")
            with (
                mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                mock.patch("keyboard_buddy.cdn_fetch.fetch_verified_asset", side_effect=RuntimeError("tar 404")),
                mock.patch("keyboard_buddy.cdn_fetch._download_single_with_fallback", side_effect=spy_dl_single),
            ):
                bundles.download_and_install_bundle(plugin._host.plugin_dir, cap_paths, WANXIANG_GRAM_BUNDLE_ID)
            self.assertEqual(captured_max_dl, [len(gram_bytes)], "rawFallback max_download_bytes must be capped to raw_size")

            # (D) P2-04: download_repo schema-pack rejects >1024B corrupt/HTML payload on mirror #1 and falls back to mirror #2!
            valid_repo_tar = troot / "valid-rime-ice.tar.gz"
            src_repo_tree = troot / "repo-src"
            src_repo_tree.mkdir()
            (src_repo_tree / "rime_ice.schema.yaml").write_text(
                "schema:\n  schema_id: rime_ice\n",
                encoding="utf-8",
            )
            (src_repo_tree / "rime_ice.dict.yaml").write_text(
                '---\nname: rime_ice\nversion: "1.0"\n...\n' + ("测试\tce shi\t10\n" * 120),
                encoding="utf-8",
            )
            with tarfile.open(valid_repo_tar, "w") as tf:
                tf.add(src_repo_tree, arcname="rime-ice-main")
            valid_tar_bytes = valid_repo_tar.read_bytes()
            self.assertGreater(len(valid_tar_bytes), 1024)

            dl_calls: list[str] = []

            def fake_repo_download(url: str, dest: Path, **_kw: object) -> None:
                dl_calls.append(url)
                if len(dl_calls) == 1:
                    # >1024B HTML 200 error page (not a valid tar!)
                    dest.write_bytes(b"<html><body>502 Bad Gateway Proxy Error</body></html>\n" * 60)
                else:
                    dest.write_bytes(valid_tar_bytes)

            dl_paths = KBPaths.resolve(troot / "dl-data")
            with (
                mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                mock.patch("keyboard_buddy.repos._download_file", side_effect=fake_repo_download),
            ):
                info = repos.download_repo(REPO_ROOT, dl_paths, "rime-ice")
            self.assertEqual(len(dl_calls), 2, "Must fall back from corrupt >1024B first mirror to second mirror")
            self.assertTrue((dl_paths.repos_dir / "rime-ice" / "rime_ice.schema.yaml").is_file())
            self.assertTrue(info["contentSha256"])

            # Verify ENOSPC in download_repo candidate loop aborts immediately without retrying remaining mirrors
            enospc_calls: list[str] = []

            def fake_enospc_download(url: str, dest: Path, **_kw: object) -> None:
                enospc_calls.append(url)
                raise OSError(errno.ENOSPC, "No space left on device")

            with (
                mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                mock.patch("keyboard_buddy.repos._download_file", side_effect=fake_enospc_download),
            ):
                with self.assertRaises(OSError) as repo_enospc:
                    repos.download_repo(REPO_ROOT, KBPaths.resolve(troot / "dl-enospc"), "rime-ice")
            self.assertEqual(repo_enospc.exception.errno, errno.ENOSPC)
            self.assertEqual(len(enospc_calls), 1, "ENOSPC must immediately re-raise without retrying other mirrors")



    def test_r2_01_remove_bundle_without_active_primary_repo_cleans_managed_gram_preserves_unmanaged(self) -> None:
        """P1-R2-03: remove_bundle('rime-wanxiang-gram') when activeRepoId is None must purge managed .gram hardlink while keeping unmanaged user .gram."""
        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                troot = Path(tmp)
                plugin, paths, raw_gram_fp, _gram_bytes, _gram_sha = self._setup_synthetic_plugin_env(troot)
                mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
                bundle_dir = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID
                bundle_gram = bundle_dir / WANXIANG_GRAM_FILENAME

                try:
                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        # (A) Managed .gram hardlink + manifest present, but primary repo no longer active (activeRepoId=None)
                        await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_gram_fp))
                        self.assertTrue(mounted_gram.is_file())
                        self.assertEqual(os.lstat(mounted_gram).st_ino, os.lstat(bundle_gram).st_ino)
                        user_phrases = "# user custom phrases\n掌机玩家\tzj wj\t999\n"
                        paths.custom_phrase_file.write_text(user_phrases, encoding="utf-8")

                        save_state(paths, {"activeRepoId": None, "enabled": False})
                        await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)

                        self.assertFalse(bundle_dir.exists())
                        self.assertFalse(mounted_gram.exists(), "Managed .gram hardlink must be removed even when activeRepoId is None")
                        self.assertFalse((paths.rime_user_dir / "build").exists())
                        self.assertFalse((paths.rime_user_dir / repos.MANAGED_RIME_MANIFEST_NAME).exists())
                        self.assertEqual(paths.custom_phrase_file.read_text("utf-8"), user_phrases)

                        # (B) Managed .gram hardlink left WITHOUT .kb-managed-files.json (inode-only ownership) and activeRepoId=None
                        bundles.import_local_bundle(plugin._host.plugin_dir, paths, WANXIANG_GRAM_BUNDLE_ID, raw_gram_fp)
                        os.link(bundle_gram, mounted_gram)
                        (paths.rime_user_dir / "build").mkdir(parents=True, exist_ok=True)
                        (paths.rime_user_dir / "build" / "default.yaml").write_text("test\n", encoding="utf-8")
                        self.assertFalse((paths.rime_user_dir / repos.MANAGED_RIME_MANIFEST_NAME).exists())

                        await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)
                        self.assertFalse(bundle_dir.exists())
                        self.assertFalse(
                            mounted_gram.exists(),
                            "Inode-matched .gram hardlink must be cleaned BEFORE staged bundle is purged when activeRepoId is None",
                        )
                        self.assertFalse((paths.rime_user_dir / "build").exists())
                        self.assertEqual(paths.custom_phrase_file.read_text("utf-8"), user_phrases)

                        # (C) Independent unmanaged user .gram (distinct inode, absent from manifest) with activeRepoId=None MUST be 100% preserved!
                        bundles.import_local_bundle(plugin._host.plugin_dir, paths, WANXIANG_GRAM_BUNDLE_ID, raw_gram_fp)
                        unmanaged_bytes = make_synthetic_valid_gram_bytes(b"USER-STANDALONE-GRAM-NO-PRIMARY-REPO")
                        mounted_gram.write_bytes(unmanaged_bytes)
                        unmanaged_ino = os.lstat(mounted_gram).st_ino
                        self.assertNotEqual(unmanaged_ino, os.lstat(bundle_gram).st_ino)

                        await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)
                        self.assertFalse(bundle_dir.exists())
                        self.assertTrue(mounted_gram.is_file(), "User unmanaged .gram must NEVER be deleted when activeRepoId is None")
                        self.assertEqual(os.lstat(mounted_gram).st_ino, unmanaged_ino)
                        self.assertEqual(mounted_gram.read_bytes(), unmanaged_bytes)
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

    def test_r2_02_update_rollbacks_inode_detection_unique_backup_protection_and_independent_post_commit(self) -> None:
        """P1-R2-01, P1-R2-02, P2-R2-02: update rollbacks (deploy/reconcile/post-publish), unique backup protection, unified prefixes, independent post-commit."""
        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                troot = Path(tmp)
                plugin, paths, raw_v1_fp, v1_bytes, v1_sha = self._setup_synthetic_plugin_env(troot)
                mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME
                bundle_dir = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID
                bundle_gram = bundle_dir / WANXIANG_GRAM_FILENAME

                v2_bytes = make_synthetic_valid_gram_bytes(b"SYNTHETIC-CI-GRAM-MODEL-V2-UPGRADE-PAYLOAD")
                v2_sha = hashlib.sha256(v2_bytes).hexdigest()
                raw_v2_fp = troot / "v2-wanxiang-lts-zh-hans.gram"
                raw_v2_fp.write_bytes(v2_bytes)

                def _set_manifest_raw_gram(sha: str, size: int) -> None:
                    mf_path = plugin._host.plugin_dir / "config" / "bundles-manifest.json"
                    mf_obj = json.loads(mf_path.read_text("utf-8"))
                    mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["sha256"] = sha
                    mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["size"] = size
                    mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["sha256"] = sha
                    mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["size"] = size
                    mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["unpackedSize"] = size + 21209
                    mf_path.write_text(json.dumps(mf_obj), encoding="utf-8")

                try:
                    # Install v1 cleanly first
                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_v1_fp))

                    self.assertEqual(bundle_gram.read_bytes(), v1_bytes)
                    self.assertEqual(mounted_gram.read_bytes(), v1_bytes)

                    # (1) Overwrite update v1 -> v2 fails during run_rime_deploy_subprocess -> rolls back to v1!
                    _set_manifest_raw_gram(v2_sha, len(v2_bytes))
                    with (
                        mock.patch(
                            "keyboard_buddy.repos.run_rime_deploy_subprocess",
                            side_effect=RuntimeError("v2 deploy boom"),
                        ),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        with self.assertRaisesRegex(RuntimeError, "v2 deploy boom"):
                            await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_v2_fp))

                    self.assertTrue(is_wanxiang_gram_bundle_ready(bundle_dir))
                    self.assertEqual(bundle_gram.read_bytes(), v1_bytes, "Failed v2 deploy must restore v1 bundle")
                    self.assertEqual(mounted_gram.read_bytes(), v1_bytes, "Failed v2 deploy must restore v1 mounted .gram")
                    self.assertEqual(os.lstat(bundle_gram).st_ino, os.lstat(mounted_gram).st_ino)
                    st_after_rb1 = {b["id"]: b for b in bundles.get_bundle_statuses(plugin._host.plugin_dir, paths)}
                    self.assertFalse(st_after_rb1[WANXIANG_GRAM_BUNDLE_ID]["hasResidue"])

                    # (2) Overwrite update v1 -> v2 succeeds deploy, but initial check_reconcile_ibus fails (and recovery reconcile succeeds) -> rolls back to v1!
                    reconcile_calls = 0

                    async def _fail_first_reconcile(*_a: object, **_kw: object) -> bool:
                        nonlocal reconcile_calls
                        reconcile_calls += 1
                        if reconcile_calls == 1:
                            raise RuntimeError("first reconcile failed after v2 deploy")
                        return True

                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", side_effect=_fail_first_reconcile),
                    ):
                        with self.assertRaisesRegex(RuntimeError, "first reconcile failed after v2 deploy"):
                            await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_v2_fp))

                    self.assertEqual(reconcile_calls, 2, "Must invoke recovery reconcile after initial reconcile failure")
                    self.assertEqual(bundle_gram.read_bytes(), v1_bytes, "Failed initial reconcile must restore v1 bundle")
                    self.assertEqual(mounted_gram.read_bytes(), v1_bytes)
                    self.assertIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths)["enabledBundles"])

                    # (3) P1-R2-01: install_step publishes v2 to target_bundle_dir (new dir inode) then throws BEFORE returning!
                    orig_install_raw = bundles._install_raw_wanxiang_gram_file

                    def _publish_then_throw(*args: object, **kwargs: object) -> dict[str, object]:
                        orig_install_raw(*args, **kwargs)
                        # At this point target_bundle_dir has ALREADY been replaced by v2 (new dir inode),
                        # then trailing save_state / cleanup raises before install_step returns!
                        raise RuntimeError("post-publish save_state crash")

                    with (
                        mock.patch("keyboard_buddy.bundles._install_raw_wanxiang_gram_file", side_effect=_publish_then_throw),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        with self.assertRaisesRegex(RuntimeError, "post-publish save_state crash"):
                            await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_v2_fp))

                    self.assertEqual(
                        bundle_gram.read_bytes(),
                        v1_bytes,
                        "P1-R2-01: post-publish crash inside install_step must still detect new dir inode and restore v1!",
                    )

                    # (4) P1-R2-02 & P2-R2-02: Update rollback where backup_prev_bundle.rename(target_bundle_dir) raises OSError -> MUST preserve unique .stage-backup-*!
                    orig_path_rename = Path.rename

                    def _fail_backup_restore_rename(self_p: Path, target_p: Path) -> Path:
                        if self_p.name.startswith(f".{WANXIANG_GRAM_BUNDLE_ID}.stage-backup-") and Path(target_p) == bundle_dir:
                            raise OSError(errno.EIO, "simulated rename failure restoring backup")
                        return orig_path_rename(self_p, target_p)

                    with (
                        mock.patch(
                            "keyboard_buddy.repos.run_rime_deploy_subprocess",
                            side_effect=RuntimeError("v2 deploy boom before rename fail"),
                        ),
                        mock.patch.object(Path, "rename", _fail_backup_restore_rename),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        with self.assertRaises(RuntimeError) as ctx_p1_r2_02:
                            await plugin.import_local_bundle(WANXIANG_GRAM_BUNDLE_ID, str(raw_v2_fp))

                    err_text = str(ctx_p1_r2_02.exception)
                    preserved_backups = [
                        p for p in paths.bundles_dir.iterdir()
                        if p.name.startswith(f".{WANXIANG_GRAM_BUNDLE_ID}.stage-backup-")
                    ]
                    self.assertEqual(len(preserved_backups), 1, "Must preserve the sole .stage-backup-* copy when restore rename fails!")
                    backup_dir = preserved_backups[0]
                    self.assertIn(backup_dir.name, err_text, "rb_errors must explicitly report preserved backup directory name")
                    self.assertEqual((backup_dir / WANXIANG_GRAM_FILENAME).read_bytes(), v1_bytes)

                    # Verify get_bundle_statuses automatically detects .rime-wanxiang-gram.stage-backup-* as hasResidue=True
                    st_res_map = {b["id"]: b for b in bundles.get_bundle_statuses(plugin._host.plugin_dir, paths)}
                    self.assertFalse(st_res_map[WANXIANG_GRAM_BUNDLE_ID]["installed"])
                    self.assertTrue(st_res_map[WANXIANG_GRAM_BUNDLE_ID]["hasResidue"])
                    self.assertGreater(st_res_map[WANXIANG_GRAM_BUNDLE_ID]["diskBytes"], len(v1_bytes))

                    # Manually recover from preserved backup and verify stage_bundle_for_removal prefix + independent post-commit cleanup
                    backup_dir.rename(bundle_dir)
                    _set_manifest_raw_gram(v1_sha, len(v1_bytes))
                    staged_p = bundles.stage_bundle_for_removal(paths, WANXIANG_GRAM_BUNDLE_ID, "test-tx-99")
                    assert staged_p is not None
                    self.assertEqual(staged_p.name, f".{WANXIANG_GRAM_BUNDLE_ID}.old-removing-test-tx-99")
                    self.assertTrue(repos._is_same_inode_as_installed_gram_bundle(paths, mounted_gram))
                    self.assertTrue(bundles.restore_staged_bundle_removal(paths, WANXIANG_GRAM_BUNDLE_ID, staged_p))

                    # Verify independent post-commit try/except in remove_bundle: commit_staged_bundle_removal raising still purges backup_rime_user!
                    with (
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=self._fake_rime_deploy),
                        mock.patch(
                            "keyboard_buddy.bundles.commit_staged_bundle_removal",
                            side_effect=OSError(errno.EIO, "simulated commit stage purge failure"),
                        ),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        await plugin.remove_bundle(WANXIANG_GRAM_BUNDLE_ID)

                    self.assertIn("清理警告", plugin._host.task["message"])
                    self.assertFalse(
                        any(p.name.startswith(".rime-user-tx-") for p in paths.data_dir.iterdir()),
                        "backup_rime_user MUST still be purged even when commit_staged_bundle_removal raises!",
                    )
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

    def test_r2_03_exdev_exact_boundary_manifest_isdir_abort_and_user_atomic_replace_inode_guard(self) -> None:
        """P2-02, P1-R2-04, P1-R2-05: EXDEV exact -1/+64MiB boundary, .kb-managed-files.json dir abort, and inode-verified rollback."""
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            plugin, paths, raw_gram_fp, gram_bytes, _gram_sha = self._setup_synthetic_plugin_env(troot)
            bundles.import_local_bundle(plugin._host.plugin_dir, paths, WANXIANG_GRAM_BUNDLE_ID, raw_gram_fp)
            rpc_swipe.enable_bundle_flag(paths, WANXIANG_GRAM_BUNDLE_ID)
            mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME

            # (1) EXDEV exact byte boundary: MIN_POST_INSTALL_FREE_BYTES + len(gram_bytes) - 1 rejects, + 64 MiB allows!
            with (
                mock.patch("os.link", side_effect=OSError(errno.EXDEV, "cross-device link")),
                mock.patch(
                    "keyboard_buddy.paths._statvfs_available_bytes_strict",
                    return_value=MIN_POST_INSTALL_FREE_BYTES + len(gram_bytes) - 1,
                ),
            ):
                with self.assertRaises(OSError) as ctx_minus_one:
                    repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)
                self.assertEqual(ctx_minus_one.exception.errno, errno.ENOSPC)
            self.assertFalse(mounted_gram.exists())

            with (
                mock.patch("os.link", side_effect=OSError(errno.EXDEV, "cross-device link")),
                mock.patch(
                    "keyboard_buddy.paths._statvfs_available_bytes_strict",
                    return_value=MIN_POST_INSTALL_FREE_BYTES + len(gram_bytes) + 64 * 1024 * 1024,
                ),
            ):
                repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)
            self.assertTrue(mounted_gram.is_file())

            # (2) P1-R2-04: .kb-managed-files.json occupied by a directory -> refuses commit with IsADirectoryError,
            # NEVER deletes the directory, and leaves ZERO untracked EXDEV .gram copy!
            repos.clean_managed_rime_user_entries(paths, remove_manifest=True)
            self.assertFalse(mounted_gram.exists())
            mf_dir = paths.rime_user_dir / repos.MANAGED_RIME_MANIFEST_NAME
            mf_dir.mkdir(parents=True, exist_ok=True)
            (mf_dir / "keep.txt").write_text("precious user file", encoding="utf-8")

            with (
                mock.patch("os.link", side_effect=OSError(errno.EXDEV, "cross-device link")),
                mock.patch(
                    "keyboard_buddy.paths._statvfs_available_bytes_strict",
                    return_value=MIN_POST_INSTALL_FREE_BYTES + len(gram_bytes) + 64 * 1024 * 1024,
                ),
            ):
                with self.assertRaises(IsADirectoryError):
                    repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)

            self.assertTrue(mf_dir.is_dir(), "Directory named .kb-managed-files.json must NEVER be deleted")
            self.assertEqual((mf_dir / "keep.txt").read_text("utf-8"), "precious user file")
            self.assertFalse(
                mounted_gram.exists(),
                "EXDEV copied .gram MUST be rolled back when .kb-managed-files.json cannot be persisted!",
            )
            (mf_dir / "keep.txt").unlink()
            mf_dir.rmdir()

            # Also verify _sha256_regular_file returning None raises OSError("Failed to hash staged managed Rime file") and cleans newly created .gram
            orig_sha_fn = repos._sha256_regular_file

            def _fail_gram_hash(fp: Path) -> str | None:
                if fp.name == WANXIANG_GRAM_FILENAME:
                    return None
                return orig_sha_fn(fp)

            with mock.patch("keyboard_buddy.repos._sha256_regular_file", side_effect=_fail_gram_hash):
                with self.assertRaisesRegex(OSError, "Failed to hash staged managed Rime file"):
                    repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)
            self.assertFalse(mounted_gram.exists())

            # (3) P1-R2-05: If an external user atomically replaces a newly created file with a different Inode mid-flight before rollback,
            # rollback MUST unlink unmodified plugin-created files while NEVER unlinking the user's replaced file!
            user_override_bytes = make_synthetic_valid_gram_bytes(b"USER-CONCURRENT-ATOMIC-REPLACE-PROTECTED")
            user_replacement_ino = -1

            def _replace_and_crash(*_a: object, **_kw: object) -> str:
                nonlocal user_replacement_ino
                self.assertTrue(mounted_gram.is_file())
                plugin_ino = os.lstat(mounted_gram).st_ino
                tmp_user = paths.rime_user_dir / ".user-atomic-gram.tmp"
                tmp_user.write_bytes(user_override_bytes)
                os.replace(tmp_user, mounted_gram)
                user_replacement_ino = os.lstat(mounted_gram).st_ino
                self.assertNotEqual(user_replacement_ino, plugin_ino)
                raise RuntimeError("abort after concurrent user atomic replace")

            with mock.patch("keyboard_buddy.repos._write_managed_rime_manifest", side_effect=_replace_and_crash):
                with self.assertRaisesRegex(RuntimeError, "abort after concurrent user atomic replace"):
                    repos.assemble_rime_workspace(plugin._host.plugin_dir, paths)

            self.assertTrue(mounted_gram.is_file(), "User-replaced file with new Inode MUST survive rollback!")
            self.assertEqual(os.lstat(mounted_gram).st_ino, user_replacement_ino)
            self.assertEqual(mounted_gram.read_bytes(), user_override_bytes)
            self.assertFalse(
                (paths.rime_user_dir / "rime_ice.custom.yaml").exists(),
                "Plugin-created files still carrying plugin Inode MUST be rolled back!",
            )

    def test_r2_04_download_repo_requires_default_schema_yaml_and_aborts_on_local_fatal_io(self) -> None:
        """P2-R2-01: download_repo rejects valid tar.zst missing <defaultSchema>.schema.yaml, avoids duplicate scans, and aborts on local fatal I/O."""
        import shutil
        import subprocess

        zstd_bin = shutil.which("zstd")

        def _make_zst_or_gz(src_dir: Path, arcname: str, out_base: Path) -> bytes:
            raw_tar = out_base.with_suffix(".tar")
            with tarfile.open(raw_tar, "w") as tf:
                tf.add(src_dir, arcname=arcname)
            try:
                from compression import zstd as stdlib_zstd  # type: ignore[import-not-found]
            except ImportError:
                stdlib_zstd = None  # type: ignore[assignment]
            if stdlib_zstd is not None:
                return stdlib_zstd.compress(raw_tar.read_bytes())
            if zstd_bin:
                zst_p = out_base.with_suffix(".tar.zst")
                subprocess.run([zstd_bin, "-1", "-f", "-q", str(raw_tar), "-o", str(zst_p)], check=True)
                return zst_p.read_bytes()
            gz_p = out_base.with_suffix(".tar.gz")
            with tarfile.open(gz_p, "w:gz") as tf:
                tf.add(src_dir, arcname=arcname)
            return gz_p.read_bytes()

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)

            # Build fake valid archive (>1024B) MISSING rime_ice.schema.yaml
            bad_tree = troot / "wrong-repo"
            bad_tree.mkdir()
            (bad_tree / "wrong_other.schema.yaml").write_text("schema:\n  schema_id: wrong_other\n", encoding="utf-8")
            (bad_tree / "filler.dict.yaml").write_text(" filler\tfi\t1\n" * 400, encoding="utf-8")
            bad_archive_bytes = _make_zst_or_gz(bad_tree, "wrong-repo-main", troot / "bad")
            if len(bad_archive_bytes) <= 1024:
                (bad_tree / "entropy.yaml").write_bytes(b"# " + os.urandom(2048).hex().encode("ascii") + b"\n")
                bad_archive_bytes = _make_zst_or_gz(bad_tree, "wrong-repo-main", troot / "bad2")
            self.assertGreater(len(bad_archive_bytes), 1024)

            # Build genuine archive containing nested rime_ice.schema.yaml
            good_tree = troot / "good-repo"
            good_tree.mkdir()
            (good_tree / "rime_ice.schema.yaml").write_text("schema:\n  schema_id: rime_ice\n", encoding="utf-8")
            (good_tree / "rime_ice.dict.yaml").write_text(
                "# " + os.urandom(2048).hex() + "\n你好\tni hao\t100\n",
                encoding="utf-8",
            )
            good_archive_bytes = _make_zst_or_gz(good_tree, "rime-ice-snapshot", troot / "good")
            self.assertGreater(len(good_archive_bytes), 1024)

            # (1) Mirror #1 returns valid >1024B tar.zst missing rime_ice.schema.yaml -> falls back to Mirror #2 and scans Mirror #2 only ONCE!
            dl_urls: list[str] = []
            orig_inspect = cdn_fetch.inspect_tar_archive_summary
            inspect_calls = 0

            def _spy_inspect(*args: object, **kwargs: object) -> int:
                nonlocal inspect_calls
                inspect_calls += 1
                return orig_inspect(*args, **kwargs)  # type: ignore[arg-type]

            def _fake_dl_missing_schema(url: str, dest: Path, **_kw: object) -> None:
                dl_urls.append(url)
                if len(dl_urls) == 1:
                    dest.write_bytes(bad_archive_bytes)
                else:
                    dest.write_bytes(good_archive_bytes)

            p1 = KBPaths.resolve(troot / "dl-schema-check")
            with (
                mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                mock.patch("keyboard_buddy.repos._download_file", side_effect=_fake_dl_missing_schema),
                mock.patch("keyboard_buddy.cdn_fetch.inspect_tar_archive_summary", side_effect=_spy_inspect),
            ):
                info = repos.download_repo(REPO_ROOT, p1, "rime-ice")

            self.assertEqual(len(dl_urls), 2, "Must skip valid tar.zst lacking rime_ice.schema.yaml and succeed on mirror #2")
            self.assertEqual(inspect_calls, 2, "1 scan for bad mirror #1 + 1 reused scan for good mirror #2 (zero duplicate post-loop scan!)")
            self.assertTrue((p1.repos_dir / "rime-ice" / "rime_ice.schema.yaml").is_file())
            self.assertTrue(info["contentSha256"])

            # If all mirrors return archives lacking rime_ice.schema.yaml, existing installed repo MUST remain intact!
            sentinel_schema = "schema:\n  schema_id: rime_ice # EXISTING-GOOD-KEEP\n"
            (p1.repos_dir / "rime-ice" / "rime_ice.schema.yaml").write_text(sentinel_schema, encoding="utf-8")
            with (
                mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                mock.patch(
                    "keyboard_buddy.repos._download_file",
                    side_effect=lambda _u, dest, **_k: dest.write_bytes(bad_archive_bytes),
                ),
            ):
                with self.assertRaises(RuntimeError):
                    repos.download_repo(REPO_ROOT, p1, "rime-ice")
            self.assertEqual((p1.repos_dir / "rime-ice" / "rime_ice.schema.yaml").read_text("utf-8"), sentinel_schema)

            # (2) Local fatal filesystem errors (EROFS, EACCES, EPERM, EIO) on local write path abort immediately (1 mirror attempt),
            # whereas network urlopen PermissionError(EPERM) falls back to mirror #2!
            class _FakeStreamResp:
                def __init__(self, data: bytes) -> None:
                    self._bio = io.BytesIO(data)
                    self.headers = {"Content-Length": str(len(data))}

                def read(self, n: int = -1) -> bytes:
                    return self._bio.read(n)

                def __enter__(self) -> "_FakeStreamResp":
                    return self

                def __exit__(self, *_a: object) -> None:
                    pass

            for fatal_errno in (errno.EROFS, errno.EACCES, errno.EPERM, errno.EIO):
                attempts = 0
                orig_open = Path.open

                def _fail_local_open(self_p: Path, mode: str = "r", *a: object, **kw: object):  # type: ignore[no-untyped-def]
                    if "w" in mode and self_p.name == "_archive.tar":
                        raise OSError(fatal_errno, f"local write failure {fatal_errno}", str(self_p))
                    return orig_open(self_p, mode, *a, **kw)  # type: ignore[arg-type]

                def _counting_urlopen(*_a: object, **_kw: object) -> _FakeStreamResp:
                    nonlocal attempts
                    attempts += 1
                    return _FakeStreamResp(good_archive_bytes)

                with (
                    mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                    mock.patch("urllib.request.urlopen", side_effect=_counting_urlopen),
                    mock.patch.object(Path, "open", _fail_local_open),
                ):
                    with self.assertRaises(OSError) as fatal_ctx:
                        repos.download_repo(REPO_ROOT, KBPaths.resolve(troot / f"fatal-{fatal_errno}"), "rime-ice")
                self.assertEqual(fatal_ctx.exception.errno, fatal_errno)
                self.assertEqual(attempts, 1, f"Local write errno={fatal_errno} must abort immediately without polling other mirrors")

            # Network-side EPERM (e.g. local firewall rejecting mirror #1) MUST still fall back to mirror #2!
            net_attempts = 0

            def _net_eperm_then_ok(*_a: object, **_kw: object) -> _FakeStreamResp:
                nonlocal net_attempts
                net_attempts += 1
                if net_attempts == 1:
                    raise PermissionError(errno.EPERM, "socket connect blocked by firewall")
                return _FakeStreamResp(good_archive_bytes)

            p_net = KBPaths.resolve(troot / "net-eperm-fallback")
            with (
                mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                mock.patch("urllib.request.urlopen", side_effect=_net_eperm_then_ok),
            ):
                repos.download_repo(REPO_ROOT, p_net, "rime-ice")
            self.assertEqual(net_attempts, 2, "Network socket EPERM on mirror #1 must fall back to mirror #2")
            self.assertTrue((p_net.repos_dir / "rime-ice" / "rime_ice.schema.yaml").is_file())


    def test_direct_raw_gram_check_update_zero_byte_shortcircuit_and_rolling_lts_evolution(self) -> None:
        """Verify __check_update__ 0-byte short-circuit, GitHub LTS rolling SHA evolution, CN API-offline Octagram fallback, and disabled state preservation."""
        # Use >= 16 MiB valid Rime::Grammar/1.0 payloads so real 16 MiB minimum rolling bounds are exercised without mocking constants
        v1_bytes = make_synthetic_valid_gram_bytes(b"V1-LTS-BASELINE-" + (b"\x01" * (16 * 1024 * 1024)))
        v1_sha = hashlib.sha256(v1_bytes).hexdigest()
        # Make v2 larger than v1 so pin_size cap expansion on rolling LTS release is also exercised!
        v2_bytes = make_synthetic_valid_gram_bytes(b"V2-LTS-ROLLED-LARGER-" + (b"\x02" * (16 * 1024 * 1024 + 65536)))
        v2_sha = hashlib.sha256(v2_bytes).hexdigest()
        v3_bytes = make_synthetic_valid_gram_bytes(b"V3-CNB-ROLLED-OFFLINE-API-" + (b"\x03" * (16 * 1024 * 1024 + 131072)))
        v3_sha = hashlib.sha256(v3_bytes).hexdigest()

        class _FakeStream:
            def __init__(self, payload: bytes, status: int = 200) -> None:
                self._bio = io.BytesIO(payload)
                self.status = status
                self.headers = {"Content-Length": str(len(payload))}

            def read(self, n: int = -1) -> bytes:
                return self._bio.read(n)

            def __enter__(self) -> "_FakeStream":
                return self

            def __exit__(self, *_a: object) -> None:
                pass

        async def _scenario() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                troot = Path(tmp)
                plugin, paths, _raw_fp, _gb, _gsha = self._setup_synthetic_plugin_env(troot)
                mf_path = plugin._host.plugin_dir / "config" / "bundles-manifest.json"
                mf_obj = json.loads(mf_path.read_text("utf-8"))
                mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["directRaw"] = True
                mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["sha256"] = v1_sha
                mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["size"] = len(v1_bytes)
                mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["sha256"] = v1_sha
                mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["rawFallback"]["size"] = len(v1_bytes)
                mf_obj["bundles"][WANXIANG_GRAM_BUNDLE_ID]["unpackedSize"] = len(v1_bytes) + 21209
                mf_path.write_text(json.dumps(mf_obj), encoding="utf-8")

                bundle_dir = paths.bundles_dir / WANXIANG_GRAM_BUNDLE_ID
                bundle_gram = bundle_dir / WANXIANG_GRAM_FILENAME
                mounted_gram = paths.rime_user_dir / WANXIANG_GRAM_FILENAME

                live_api_payload: dict[str, object] | None = {
                    "tag_name": "LTS",
                    "assets": [
                        {
                            "name": WANXIANG_GRAM_FILENAME,
                            "size": len(v1_bytes),
                            "digest": f"sha256:{v1_sha}",
                        }
                    ],
                }
                remote_gram_payload = v1_bytes
                requested_urls: list[str] = []
                deploy_count = 0

                def _counting_deploy(pdir: Path, p: KBPaths, timeout: float = 180.0) -> None:
                    nonlocal deploy_count
                    deploy_count += 1
                    self._fake_rime_deploy(pdir, p, timeout)

                def _fake_urlopen(req: object, timeout: float = 0, **_kw: object) -> _FakeStream:
                    url = getattr(req, "full_url", str(req))
                    requested_urls.append(url)
                    if "api.github.com/repos/amzxyz/rime-wanxiang-data/releases/tags/LTS" in url:
                        if live_api_payload is None:
                            raise OSError("api.github.com unreachable in CN")
                        return _FakeStream(json.dumps(live_api_payload).encode("utf-8"))
                    if url.endswith(".gram"):
                        return _FakeStream(remote_gram_payload)
                    raise AssertionError(f"Unexpected URL requested: {url}")

                try:
                    save_state(paths, {"downloadRegion": "cn"})
                    with (
                        mock.patch.dict(os.environ, {"KB_LOCAL_CDN_DIR": ""}, clear=False),
                        mock.patch("urllib.request.urlopen", side_effect=_fake_urlopen),
                        mock.patch("keyboard_buddy.repos.run_rime_deploy_subprocess", side_effect=_counting_deploy),
                        mock.patch.object(plugin._host, "pause_core_before_rime_deploy", new=mock.AsyncMock()),
                        mock.patch.object(plugin._host, "reconcile_ibus", new=mock.AsyncMock(return_value=True)),
                    ):
                        # (1) Direct raw .gram initial install in CN -> cnb.cool first, 0 .tar.zst requests, 0 API probes
                        await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID)
                        self.assertEqual(len(requested_urls), 1)
                        self.assertIn("cnb.cool", requested_urls[0])
                        self.assertEqual(deploy_count, 1)
                        self.assertTrue(mounted_gram.is_file())
                        self.assertEqual(os.lstat(bundle_gram).st_ino, os.lstat(mounted_gram).st_ino)
                        rec1 = json.loads((bundle_dir / ".installed.json").read_text("utf-8"))
                        self.assertEqual(rec1["sha256"], v1_sha)
                        self.assertTrue(rec1["upstreamVerifiedOctagram"])
                        self.assertEqual(rec1["manifestBaselineSha256"], v1_sha)

                        # (2) __check_update__ when GitHub LTS API digest matches v1_sha -> 0-byte .gram download, 0 deploys, phase='up_to_date'
                        requested_urls.clear()
                        deploy_count = 0
                        await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID, "__check_update__")
                        self.assertEqual(len(requested_urls), 1)
                        self.assertIn("api.github.com", requested_urls[0])
                        self.assertFalse(any(u.endswith(".gram") for u in requested_urls), "Must NOT download .gram when API SHA matches!")
                        self.assertEqual(deploy_count, 0, "up_to_date check must NOT redeploy Rime")
                        self.assertEqual(plugin._host.task["phase"], "up_to_date")
                        self.assertIn("已是最新", plugin._host.task["message"])

                        # (3) Upstream GitHub LTS rolls to larger v2_bytes -> __check_update__ downloads v2, redeploys enabled bundle, needsUpdate=False!
                        live_api_payload = {
                            "tag_name": "LTS",
                            "assets": [
                                {
                                    "name": WANXIANG_GRAM_FILENAME,
                                    "size": len(v2_bytes),
                                    "digest": f"sha256:{v2_sha}",
                                }
                            ],
                        }
                        remote_gram_payload = v2_bytes
                        requested_urls.clear()
                        deploy_count = 0
                        await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID, "__check_update__")
                        self.assertEqual(deploy_count, 1)
                        self.assertEqual(plugin._host.task["phase"], "done")
                        self.assertIn("更新完成", plugin._host.task["message"])
                        self.assertEqual(hashlib.sha256(bundle_gram.read_bytes()).hexdigest(), v2_sha)
                        self.assertEqual(os.lstat(bundle_gram).st_ino, os.lstat(mounted_gram).st_ino)
                        rec2 = json.loads((bundle_dir / ".installed.json").read_text("utf-8"))
                        self.assertEqual(rec2["sha256"], v2_sha)
                        self.assertEqual(rec2["size"], len(v2_bytes))
                        self.assertEqual(rec2["manifestBaselineSha256"], v1_sha)
                        prov2 = json.loads((bundle_dir / "PROVENANCE.json").read_text("utf-8"))
                        self.assertEqual(prov2["output"]["sha256"], v2_sha)
                        self.assertEqual(prov2["output"]["size"], len(v2_bytes))
                        st_v2 = {b["id"]: b for b in bundles.get_bundle_statuses(plugin._host.plugin_dir, paths)}
                        self.assertFalse(st_v2[WANXIANG_GRAM_BUNDLE_ID]["needsUpdate"], "Rolled upstream LTS .gram must NOT trigger false needsUpdate!")

                        # (4) Disable grammar bundle, then roll CNB to v3 while api.github.com is unreachable (None):
                        #     __check_update__ accepts valid >= 16 MiB Octagram v3 AND keeps bundle disabled (0 Rime redeploys)!
                        await plugin.set_bundle_enabled(WANXIANG_GRAM_BUNDLE_ID, False)
                        self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths).get("enabledBundles") or [])
                        self.assertFalse(mounted_gram.exists())

                        live_api_payload = None
                        remote_gram_payload = v3_bytes
                        requested_urls.clear()
                        deploy_count = 0
                        await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID, "__check_update__")
                        self.assertEqual(deploy_count, 0, "Updating a disabled grammar bundle must keep it disabled without Rime redeploy")
                        self.assertNotIn(WANXIANG_GRAM_BUNDLE_ID, load_state(paths).get("enabledBundles") or [])
                        self.assertFalse(mounted_gram.exists())
                        self.assertEqual(hashlib.sha256(bundle_gram.read_bytes()).hexdigest(), v3_sha)
                        st_v3 = {b["id"]: b for b in bundles.get_bundle_statuses(plugin._host.plugin_dir, paths)}
                        self.assertTrue(st_v3[WANXIANG_GRAM_BUNDLE_ID]["installed"])
                        self.assertFalse(st_v3[WANXIANG_GRAM_BUNDLE_ID]["enabled"])
                        self.assertFalse(st_v3[WANXIANG_GRAM_BUNDLE_ID]["needsUpdate"])

                        # (5) Negative security guard: corrupt/non-Octagram >= 16 MiB payload while api.github.com is unreachable MUST be rejected & preserve v3!
                        remote_gram_payload = b"NOT-AN-OCTAGRAM-BINARY-" + (b"\xff" * (16 * 1024 * 1024))
                        with self.assertRaisesRegex(ValueError, "Invalid rolling upstream grammar model"):
                            await plugin.install_bundle(WANXIANG_GRAM_BUNDLE_ID, "__check_update__")
                        self.assertEqual(hashlib.sha256(bundle_gram.read_bytes()).hexdigest(), v3_sha)
                        self.assertFalse(
                            any(p.name.startswith(".dl-raw-") for p in paths.data_dir.iterdir()),
                            "Rejected rolling download temp file must be unlinked immediately",
                        )
                finally:
                    await plugin._unload()

        asyncio.run(_scenario())

if __name__ == "__main__":
    unittest.main()
