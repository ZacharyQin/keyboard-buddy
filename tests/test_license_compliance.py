"""End-to-end compliance, TOCTOU/FIFO non-blocking security, bounded caching, and 4-archive substantive verification."""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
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

DEFAULT_HOST_CDN_DIR = REPO_ROOT.parent / "keyboard-buddy-cdn-artifacts"
DEFAULT_HOST_VOICE_DIR = Path("/tmp/kb-voice-offline-out")

# Audited canonical SHA-256 digests and substantive clause signatures for release archive license texts
AUDITED_ARCHIVE_LICENSE_DIGESTS: dict[str, dict[str, tuple[int, str, tuple[str, ...]]]] = {
    "swipe-en-lexicon": {
        "licenses/CC-BY-SA-4.0.txt": (
            20138,
            "28a9529c7d0bb4dc51f4bf5c116a3d16ef247a052f7591466768ddf563fd1cf5",
            ("Attribution-ShareAlike 4.0 International", "ShareAlike", "Disclaimer of Warranties"),
        ),
        "licenses/FrequencyWords-NOTICE.md": (
            1892,
            "73e43ac9af24447ce382f6d908daa76d297086859488c43c6be1ba2e8d9d62d4",
            ("10,003", "bundles/swipe-en-lexicon/en.json", "CC-BY-SA-4.0"),
        ),
    },
    "swipe-ctc-encoder": {
        "licenses/FUTO-Swipe-Dataset-MIT.txt": (
            1661,
            "2cf767e8615f320509d527628f1d680e85dabf42277a3bff3ff9b06b1663ceb3",
            ("Copyright (c) 2025 FUTO", "training data", "OUT OF OR IN CONNECTION WITH THE SOFTWARE"),
        ),
        "licenses/Keyboard-Buddy-BSD-3-Clause.txt": (
            1516,
            "eb23fda704d99edb5320c8400ed72e6c062120eaf938c6a1b34f25e969fa4e6f",
            ("Redistribution and use in source and binary forms", "endorse or promote"),
        ),
    },
    "librime-runtime": {
        "LICENSES/Apache-2.0.txt": (
            10280,
            "074e6e32c86a4c0ef8b3ed25b721ca23aca83df277cd88106ef7177c354615ff",
            ("Apache License", "Version 2.0, January 2004", "Grant of Patent License"),
        ),
        "LICENSES/GPL-3.0.txt": (
            34674,
            "fb981668c18a279e285fc4d83fba1e836cc84dd4daa73c9697d3cfd2d8aca6e0",
            ("GNU GENERAL PUBLIC LICENSE", "Version 3, 29 June 2007", "Disclaimer of Warranty"),
        ),
        "LICENSES/leveldb-BSD-3-Clause.txt": (
            1484,
            "ccc19f1da0798ed666609b65a5b44dd8b3abe6fc08b9c0592eb76e82e174db19",
            ("Redistribution and use in source and binary forms",),
        ),
        "LICENSES/libboost1.83-copyright.txt": (
            1338,
            "c9bff75738922193e67fa726fa225535870d2aa1059f91452c411736284ad566",
            ("Boost Software License - Version 1.0", "Permission is hereby granted, free of charge"),
        ),
        "LICENSES/libmarisa0-copyright.txt": (
            2275,
            "edf58dab34c3dc239ba4ba2d5d3d844d8c5b442aa4dd1149fac81b2d8c6cb8d1",
            ("BSD-2-Clause OR LGPL-2.1-or-later", "Redistribution and use in source and binary forms"),
        ),
        "LICENSES/librime-BSD-3-Clause.txt": (
            1513,
            "f67d27a6d2d586fcfed4b4c886a83747095396a39b6641e18e855086be2ec400",
            ("Redistribution and use in source and binary forms",),
        ),
        "LICENSES/librime-lua-LICENSE.txt": (
            1520,
            "c6bd4f58b13ae9d45c5e53adddeea5049114a25862797c6c6f64920431eea249",
            ("Redistribution and use in source and binary forms",),
        ),
        "LICENSES/librime-octagram-BSD-3-Clause.txt": (
            1513,
            "f67d27a6d2d586fcfed4b4c886a83747095396a39b6641e18e855086be2ec400",
            ("Redistribution and use in source and binary forms",),
        ),
        "LICENSES/lua5.4-MIT.txt": (
            1063,
            "004ceb694ea973ac2b10476726d2dfbe07f693f0e9e1f7ede0c33a07648169ca",
            ("Permission is hereby granted, free of charge", "Lua.org, PUC-Rio"),
        ),
        "LICENSES/opencc-Apache-2.0.txt": (
            9165,
            "b534e465949558eec2597b04f5092b5e161236a68dfbfd04d547592ac3964308",
            ("Apache License", "Version 2.0, January 2004"),
        ),
        "LICENSES/rime-essay-LGPL-3.0.txt": (
            7651,
            "da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768",
            ("GNU LESSER GENERAL PUBLIC LICENSE", "Version 3, 29 June 2007"),
        ),
        "LICENSES/rime-prelude-LGPL-3.0.txt": (
            7651,
            "da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768",
            ("GNU LESSER GENERAL PUBLIC LICENSE", "Version 3, 29 June 2007"),
        ),
        "LICENSES/yaml-cpp-MIT.txt": (
            1061,
            "aa6fcc27be034e41e21dd832f9175bfe694a48491d9e14ff0fa278e19ad14f1b",
            ("Permission is hereby granted, free of charge",),
        ),
    },
    "voice-zh-offline": {
        "licenses/Apache-2.0.txt": (
            10280,
            "074e6e32c86a4c0ef8b3ed25b721ca23aca83df277cd88106ef7177c354615ff",
            ("Apache License", "Version 2.0, January 2004", "Limitation of Liability"),
        ),
        "licenses/FunASR-MODEL_LICENSE.txt": (
            5431,
            "31cd43b90a6deee4effd002a4f76f5d591e5b3903992472858b97836acc9d1e5",
            ("FunASR Model Open Source License Agreement", "Copyright (C) 2023 Alibaba Group"),
        ),
        "licenses/ONNXRuntime-MIT.txt": (
            1073,
            "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c",
            ("Copyright (c) Microsoft Corporation", "Permission is hereby granted, free of charge"),
        ),
        "licenses/ONNXRuntime-ThirdPartyNotices.txt": (
            325054,
            "0e07b95f3a8d6230037707c5c4a2b554d12c4cb67369669ac255635528ffcee2",
            ("THIRD PARTY SOFTWARE NOTICES AND INFORMATION",),
        ),
        "licenses/Jieba-MIT.txt": (
            1075,
            "18ba0984839f85853b29fadaf992f7dba8fd0ca0fbeae34de2b8735222dc7a37",
            ("Permission is hereby granted, free of charge", "OUT OF OR IN CONNECTION WITH THE SOFTWARE"),
        ),
        "licenses/Pypinyin-MIT.txt": (
            1105,
            "1e6c90014b4912815c296ee64bb6f6280af47e6d4c5d80e86232dfc5defe764c",
            ("Permission is hereby granted, free of charge", "OUT OF OR IN CONNECTION WITH THE SOFTWARE"),
        ),
        "licenses/Keyboard-Buddy-BSD-3-Clause.txt": (
            1516,
            "eb23fda704d99edb5320c8400ed72e6c062120eaf938c6a1b34f25e969fa4e6f",
            ("Redistribution and use in source and binary forms",),
        ),
    },
    "rime-wanxiang-gram": {
        "licenses/CC-BY-4.0.txt": (
            18656,
            "9e5f1b3c610b9c2da5c313bf81d577a7d1acec686bdb0384edefa6df0f90cd94",
            (
                "Attribution 4.0 International",
                "Licensed Rights",
                "Disclaimer of Warranties and Limitation of Liability",
            ),
        ),
        "licenses/Wanxiang-LTS-NOTICE.md": (
            1681,
            "78856f892c5f56880a623d7ba6453c0549f8b314c1c0f946e9d4b88c9ba0400a",
            (
                "does not bundle or redistribute",
                "amzxyz/rime-wanxiang-data",
                "amzxyz/RIME-LMDG",
                "CC-BY-4.0",
                "383,997,996",
                "f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b",
            ),
        ),
    },
}

# Exact required component-by-component input & output provenance specifications for H2-A01
EXPECTED_VOICE_PROVENANCE_SPECS: dict[str, dict[str, object]] = {
    "firered-stream-vad": {
        "license": "Apache-2.0",
        "licenseFiles": ["licenses/Apache-2.0.txt"],
        "inputs": [
            ("FireRedTeam/FireRedVAD", "Stream-VAD/model.pth.tar", "adopted-checkpoint", "sha256", 2283513, "ec88a8ae8ac5f004cdbd20c1eac4a9e9d12067c3d51ac5b141afa1f921fb59c9"),
            ("FireRedTeam/FireRedVAD", "Stream-VAD/cmvn.ark", "cmvn-stats", "git-blob-sha1", 1311, "5b21592ae056b8b11ae23074542a175cdf8160a4"),
        ],
        "outputs": {"firered_stream_vad.aicv": (2272396, "c45405127be9d11bc2f2971c89c27dbe0906f6a15b0fda467f787980010c2e64")},
    },
    "paraformer-large-chuan-int8-ort": {
        "license": "LicenseRef-FunASR-Model-1.1 AND Apache-2.0",
        "licenseFiles": ["licenses/FunASR-MODEL_LICENSE.txt", "licenses/Apache-2.0.txt"],
        "inputs": [
            ("csukuangfj/sherpa-onnx-paraformer-zh-2023-03-28", "model.onnx", "base-foundation-model", "sha256", 863821140, "3883fdb54abe1ab077997c8e14cf0532fc2498f8fb5eb118cd53d4ba05e4d169"),
            ("ASLP-lab/WSChuan-ASR", "Paraformer-large-Chuan/model.pt", "adopted-finetuned-checkpoint", "sha256", 2642208221, "3cb8f6c514ada6029c3504f6629a4756a583fe801e56a383a095636dc4c3ee77"),
            ("csukuangfj/sherpa-onnx-paraformer-zh-int8-2025-10-07", "model.int8.onnx", "intermediate-int8-onnx", "sha256", 238429929, "53813ee1d41722cc6370a571c887e6d0b391d25b8312cf714a31af85ea603812"),
            ("csukuangfj/sherpa-onnx-paraformer-zh-int8-2025-10-07", "tokens.txt", "tokenizer-vocabulary", "sha256", 75756, "59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6"),
        ],
        "outputs": {
            "paraformer/model.int8.ort": (238162640, "2e09233b30968361000df8c8d0a18fbc0285c73efe8f0549e58895bc64468716"),
            "paraformer/tokens.txt": (75756, "59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6"),
        },
    },
    "onnxruntime-cpu": {
        "license": "MIT",
        "licenseFiles": ["licenses/ONNXRuntime-MIT.txt", "licenses/ONNXRuntime-ThirdPartyNotices.txt"],
        "inputs": [
            ("microsoft/onnxruntime", "onnxruntime-linux-x64-1.28.2.tgz", "release-tarball", "sha256", 9128991, "d7209b8751b27b862b0c76332c2e20e203396edb5dab700ecf4bb485cf147415"),
            ("microsoft/onnxruntime", "onnxruntime-linux-x64-1.28.2/lib/libonnxruntime.so.1.28.2", "unstripped-shared-library", "sha256", 24277040, "088f24b1fc56714d3efaaeb3ac2ee486a5d7b50ccfbb3dd26fd1a612534a05fb"),
        ],
        "outputs": {"libonnxruntime.so": (21007808, "6307e009e28ba7903fcaf9e536ee13a66ee48ebf4a63363da3f24798a2f59d78")},
    },
    "mandarin-homophone-lexicon": {
        "license": "MIT AND BSD-3-Clause AND Apache-2.0",
        "licenseFiles": [
            "licenses/Jieba-MIT.txt",
            "licenses/Pypinyin-MIT.txt",
            "licenses/Keyboard-Buddy-BSD-3-Clause.txt",
            "licenses/Apache-2.0.txt",
        ],
        "inputs": [
            ("fxsjy/jieba", "jieba/dict.txt", "word-frequency-lexicon", "sha256", 5071852, "7197c3211ddd98962b036cdf40324d1ea2bfaa12bd028e68faa70111a88e12a8"),
            ("mozillazg/python-pinyin", "pypinyin-0.56.0.tar.gz", "build-time-pinyin-table", "sha256", 859221, "777702eddb51da64b32872c21690df48cbfbdacc1f0bb574881f589628e79a67"),
            ("hfl/chinese-macbert-base", "vocab.txt", "bert-wordpiece-vocabulary", "git-blob-sha1", 109540, "ca4f9781030019ab9b253c6dcb8c7878b6dc87a5"),
        ],
        "outputs": {"lexicon.aicl": (5359420, "736239daa4a60a37cacdac48c978a3e1730347509a349a2578b825f06733973b")},
    },
    "macbert4csc-homophone-mlm": {
        "license": "Apache-2.0",
        "licenseFiles": ["licenses/Apache-2.0.txt"],
        "inputs": [
            ("hfl/chinese-macbert-base", "pytorch_model.bin", "base-foundation-model", "sha256", 411582858, "db0506d985574b80c33eec1cf13bd4c130585568753175871095ca13dbad9e23"),
            ("shibing624/macbert4csc-base-chinese", "model.safetensors", "adopted-finetuned-checkpoint", "sha256", 409189104, "73df11fd36fb7595aa29fb04182bebe108793357cb577c0bbe35f9ab0a8635e4"),
            ("shibing624/macbert4csc-base-chinese", "vocab.txt", "tokenizer-vocabulary", "git-blob-sha1", 109540, "ca4f9781030019ab9b253c6dcb8c7878b6dc87a5"),
        ],
        "outputs": {"bert_mlm.aicb": (119370400, "e50f0c4ee5842f3b17317a396817b1fa5f1c217aff68c9358163327febc7bfd9")},
    },
    "firered-punc-lert": {
        "license": "Apache-2.0",
        "licenseFiles": ["licenses/Apache-2.0.txt"],
        "inputs": [
            ("FireRedTeam/FireRedPunc", "chinese-lert-base/pytorch_model.bin", "base-foundation-model", "sha256", 411618486, "b4ef03ee5a6ea58f973a2fe8fce42ba5d1cb006e5646c5cb32d421e9934c242d"),
            ("FireRedTeam/FireRedPunc", "model.pth.tar", "adopted-finetuned-checkpoint", "sha256", 406788602, "9a69e465132c79f639ba5a057cf06c90b2d7e36e4bbea56225ece260dcd0b0d4"),
        ],
        "outputs": {"firered_punc.aicb": (102376852, "99fc16869109e315c4dd528cf588e97ed8532ec9f12620aff93b30ce937c32a7")},
    },
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while chunk := fh.read(4 * 1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def extract_lp_strings_from_ort_tail(buf: bytes) -> list[tuple[int, str]]:
    """Extract 4-byte little-endian length-prefixed NUL-terminated ASCII strings from an ORT FlatBuffer tail."""
    found: list[tuple[int, str]] = []
    n = len(buf)
    for off in range(0, n - 5, 4):
        slen = struct.unpack_from("<I", buf, off)[0]
        if 1 <= slen <= 256 and off + 4 + slen < n and buf[off + 4 + slen] == 0:
            raw_s = buf[off + 4 : off + 4 + slen]
            if all(32 <= b < 127 for b in raw_s):
                found.append((off, raw_s.decode("ascii")))
    return found


def verify_all_four_release_archives(
    tc: unittest.TestCase,
    *,
    cdn_dir: Path,
    voice_dir: Path,
    bundles: dict[str, dict[str, object]],
    rt_art: dict[str, object],
) -> None:
    """Strictly verify all 4 on-demand release archives, dual-directory full SHA-256 identity,
    required runtime/model payloads, substantive license text digests/clauses, and 6-component voice provenance.
    """
    tc.assertTrue(cdn_dir.is_dir(), f"Missing CDN release archive directory: {cdn_dir}")
    tc.assertTrue(voice_dir.is_dir(), f"Missing Voice release archive directory: {voice_dir}")
    tc.assertFalse((cdn_dir / "moegirl.dict.yaml").exists(), "moegirl.dict.yaml must not remain in CDN directory")

    def inspect_zst_archive(
        arc: Path,
        hash_members: set[str] | None = None,
        extract_tail_members: set[str] | None = None,
    ) -> tuple[str, int, int, dict[str, bytes], dict[str, tuple[int, str]]]:
        tc.assertTrue(arc.is_file(), f"Required release archive is missing: {arc}")
        comp_size = arc.stat().st_size
        comp_sha = sha256_file(arc)

        unpacked_total = 0
        member_bytes: dict[str, bytes] = {}
        digests: dict[str, tuple[int, str]] = {}
        proc = subprocess.Popen(["zstd", "-dc", str(arc.resolve())], stdout=subprocess.PIPE)
        assert proc.stdout is not None
        with tarfile.open(fileobj=proc.stdout, mode="r|*") as tf:
            for m in tf:
                if not m.isfile():
                    continue
                key = m.name.lstrip("./")
                unpacked_total += m.size
                need_hash = hash_members is not None and key in hash_members
                need_tail = extract_tail_members is not None and key in extract_tail_members
                need_full = m.size <= 3 * 1024 * 1024
                if need_hash or need_tail or need_full:
                    f = tf.extractfile(m)
                    assert f is not None
                    mh = hashlib.sha256()
                    chunks: list[bytes] = []
                    tail_buf = b""
                    sz_read = 0
                    head_buf = b""
                    while buf := f.read(4 * 1024 * 1024):
                        if len(head_buf) < 64:
                            head_buf = (head_buf + buf)[:64]
                        sz_read += len(buf)
                        if need_hash:
                            mh.update(buf)
                        if need_full:
                            chunks.append(buf)
                        if need_tail:
                            tail_buf = (tail_buf + buf)[-65536:]
                    if not need_full and head_buf:
                        member_bytes[key + "#head"] = head_buf
                    if need_hash:
                        digests[key] = (sz_read, mh.hexdigest())
                    if need_full:
                        raw_full = b"".join(chunks)
                        member_bytes[key] = raw_full
                        if key not in digests:
                            digests[key] = (len(raw_full), hashlib.sha256(raw_full).hexdigest())
                    elif need_tail:
                        member_bytes[key + "#tail"] = tail_buf
                else:
                    member_bytes[key] = f"<LARGE:{m.size}>".encode("utf-8")
        proc.stdout.close()
        rc = proc.wait()
        tc.assertEqual(rc, 0, f"zstd decompression failed for {arc}")
        return comp_sha, comp_size, unpacked_total, member_bytes, digests

    def assert_audited_license_texts(bundle_key: str, members: dict[str, bytes]) -> None:
        for rel_path, (min_exact_bytes, expected_sha, required_clauses) in AUDITED_ARCHIVE_LICENSE_DIGESTS[bundle_key].items():
            tc.assertIn(rel_path, members, f"[{bundle_key}] Missing license file {rel_path}")
            raw = members[rel_path]
            tc.assertEqual(len(raw), min_exact_bytes, f"[{bundle_key}] Byte-length mismatch on {rel_path}")
            tc.assertEqual(
                hashlib.sha256(raw).hexdigest(),
                expected_sha,
                f"[{bundle_key}] Audited license digest mismatch on {rel_path}",
            )
            txt = " ".join(raw.decode("utf-8").split())
            for clause in required_clauses:
                tc.assertIn(clause, txt, f"[{bundle_key}] Missing substantive clause {clause!r} in {rel_path}")

    # 1. swipe-en-lexicon
    sha, sz, unpacked, members, _ = inspect_zst_archive(cdn_dir / "swipe-en-lexicon-v1.tar.zst")
    tc.assertEqual(sha, bundles["swipe-en-lexicon"]["sha256"])
    tc.assertEqual(sz, bundles["swipe-en-lexicon"]["size"])
    tc.assertEqual(unpacked, bundles["swipe-en-lexicon"]["unpackedSize"])
    tc.assertIn("en.json", members)
    en_words = json.loads(members["en.json"].decode("utf-8"))
    word_list = en_words.get("entries") or en_words.get("words") or (en_words if isinstance(en_words, list) else [])
    tc.assertEqual(int(en_words.get("wordCount") or len(word_list)), 10003)
    assert_audited_license_texts("swipe-en-lexicon", members)
    en_notice = members["licenses/FrequencyWords-NOTICE.md"].decode("utf-8")
    tc.assertNotIn("Swift" + "Input", en_notice)

    # 2. swipe-ctc-encoder
    sha, sz, unpacked, members, _ = inspect_zst_archive(
        cdn_dir / "swipe-ctc-encoder-linux-x86_64-v1.tar.zst",
        hash_members={"libkb_swipe_ctc.so", "swipe_ctc_weights.bin"},
    )
    tc.assertEqual(sha, bundles["swipe-ctc-encoder"]["sha256"])
    tc.assertEqual(sz, bundles["swipe-ctc-encoder"]["size"])
    tc.assertEqual(unpacked, bundles["swipe-ctc-encoder"]["unpackedSize"])
    tc.assertTrue(any(k.endswith(".so") or "ctc" in k for k in members), f"Missing CTC payload in {list(members)}")
    assert_audited_license_texts("swipe-ctc-encoder", members)

    # 3. librime-runtime
    sha, sz, _unpacked, members, _ = inspect_zst_archive(cdn_dir / "librime-runtime-linux-x86_64.tar.zst")
    tc.assertEqual(sha, rt_art["sha256"])
    tc.assertEqual(sz, rt_art["size"])
    tc.assertIn("lib/librime.so.1.19.0", members)
    tc.assertNotIn("LICENSES/librime-octagram-GPL-3.0.txt", members)
    tc.assertEqual([k for k in members if "boost" in k.lower()], ["LICENSES/libboost1.83-copyright.txt"])
    assert_audited_license_texts("librime-runtime", members)
    rt_info = json.loads(members["runtime-info.json"].decode("utf-8"))
    tc.assertEqual(rt_info["librimeVersion"], rt_art["librimeVersion"])
    tc.assertEqual(rt_info.get("license"), rt_art["license"])
    tc.assertEqual(rt_info["sourceCommits"], rt_art["sourceCommits"])

    # 4. voice-zh-offline v2: Explicit dual-directory FULL SHA-256 verification!
    cdn_voice_arc = cdn_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst"
    out_voice_arc = voice_dir / "voice-zh-offline-linux-x86_64-v2.tar.zst"
    tc.assertTrue(cdn_voice_arc.is_file(), f"Missing CDN voice archive: {cdn_voice_arc}")
    tc.assertTrue(out_voice_arc.is_file(), f"Missing Voice output archive: {out_voice_arc}")
    cdn_voice_sha = sha256_file(cdn_voice_arc)
    out_voice_sha = sha256_file(out_voice_arc)
    tc.assertEqual(
        cdn_voice_sha,
        out_voice_sha,
        f"Dual-directory voice archive SHA-256 mismatch: CDN={cdn_voice_sha} vs VOICE={out_voice_sha}",
    )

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
        cdn_voice_arc,
        hash_members=voice_outputs | {"bert_mlm.aicb"},
        extract_tail_members={"paraformer/model.int8.ort"},
    )
    tc.assertEqual(sha, bundles["voice-zh-offline"]["sha256"])
    tc.assertEqual(sz, bundles["voice-zh-offline"]["size"])
    tc.assertEqual(unpacked, bundles["voice-zh-offline"]["unpackedSize"])
    tc.assertFalse(any(k.endswith(".onnx") or "libsherpa-onnx" in k for k in members))
    assert_audited_license_texts("voice-zh-offline", members)

    # B-A01 / H2-A01: Verify embedded FlatBuffer key-value `model_author == ASLP-lab` independently of URL!
    ort_tail = members["paraformer/model.int8.ort#tail"]
    lp_strings = [s for _off, s in extract_lp_strings_from_ort_tail(ort_tail)]
    # In ORT FlatBuffer KeyValue tables, value string immediately precedes key string ("ASLP-lab", "model_author")
    kv_pairs: dict[str, str] = {}
    for idx in range(1, len(lp_strings)):
        if lp_strings[idx] in ("model_type", "model_author", "vocab_size", "comment"):
            kv_pairs[lp_strings[idx]] = lp_strings[idx - 1]
    tc.assertEqual(
        kv_pairs.get("model_author"),
        "ASLP-lab",
        f"ORT FlatBuffer key-value table missing standalone model_author='ASLP-lab', parsed={kv_pairs}",
    )
    tc.assertEqual(
        kv_pairs.get("comment"),
        "https://huggingface.co/ASLP-lab/WSChuan-ASR/tree/main/Paraformer-large-Chuan",
    )

    tpn = " ".join(members["THIRD_PARTY_NOTICES.txt"].decode("utf-8").split())
    for required_disclosure in (
        "ASLP-lab",
        "https://huggingface.co/ASLP-lab/WSChuan-ASR/tree/main/Paraformer-large-Chuan",
        "FunASR Model Open Source License Agreement",
        "sherpa-onnx-paraformer-zh-int8-2025-10-07",
        "1.28.2",
        "hfl/chinese-macbert-base",
        "shibing624/macbert4csc-base-chinese",
        "73df11fd36fb7595aa29fb04182bebe108793357cb577c0bbe35f9ab0a8635e4",
        "e50f0c4ee5842f3b17317a396817b1fa5f1c217aff68c9358163327febc7bfd9",
        "export_bert_mlm_aicb.py",
        "FireRedTeam/FireRedVAD",
        "FireRedTeam/FireRedPunc",
        "fxsjy/jieba",
    ):
        tc.assertIn(required_disclosure, tpn)

    # H2-A01: Component-ID-specific strict PROVENANCE.json verification (exact 40-hex git-blob-sha1 vs 64-hex sha256!)
    prov = json.loads(members["PROVENANCE.json"].decode("utf-8"))
    comps_by_id = {c["id"]: c for c in prov["components"]}
    tc.assertEqual(set(comps_by_id.keys()), set(EXPECTED_VOICE_PROVENANCE_SPECS.keys()))

    seen_outputs: set[str] = set()
    for cid, spec in EXPECTED_VOICE_PROVENANCE_SPECS.items():
        comp = comps_by_id[cid]
        tc.assertEqual(comp["license"], spec["license"], f"License mismatch on {cid}")
        tc.assertEqual(comp["licenseFiles"], spec["licenseFiles"], f"licenseFiles mismatch on {cid}")
        for lf in comp["licenseFiles"]:
            tc.assertIn(lf, members, f"Referenced licenseFile {lf} missing from archive on {cid}")
        tc.assertTrue(str(comp.get("conversionMethod") or "").strip())

        actual_inputs = comp["upstreamInputs"]
        expected_inputs = spec["inputs"]  # type: ignore[assignment]
        tc.assertEqual(len(actual_inputs), len(expected_inputs), f"Input count mismatch on {cid}")
        for act_in, (exp_repo, exp_path, exp_role, exp_kind, exp_sz, exp_digest) in zip(actual_inputs, expected_inputs):  # type: ignore[arg-type]
            tc.assertEqual(act_in["repo"], exp_repo)
            tc.assertEqual(act_in["path"], exp_path)
            tc.assertEqual(act_in["role"], exp_role)
            tc.assertEqual(act_in["digestKind"], exp_kind)
            tc.assertEqual(act_in["size"], exp_sz)
            rev = str(act_in.get("revision") or "")
            if exp_repo != "microsoft/onnxruntime":
                tc.assertRegex(rev, r"^[0-9a-f]{40}$", f"Expected immutable 40-hex commit revision on {cid}/{exp_path}, got {rev!r}")
            else:
                tc.assertEqual(rev, "v1.28.2")
            if exp_kind == "sha256":
                tc.assertRegex(act_in["digest"], r"^[0-9a-f]{64}$")
            elif exp_kind == "git-blob-sha1":
                tc.assertRegex(act_in["digest"], r"^[0-9a-f]{40}$")
            else:
                tc.fail(f"Unknown digestKind {exp_kind!r}")
            tc.assertEqual(act_in["digest"], exp_digest)

        if cid == "macbert4csc-homophone-mlm":
            adopted = comp["adoptedCheckpoint"]
            tc.assertEqual(adopted["revision"], "615e6e09ef9a69ec487bc7c641ec3a311e2c11b9")
            tc.assertEqual(adopted["size"], 409189104)
            tc.assertEqual(adopted["sha256"], "73df11fd36fb7595aa29fb04182bebe108793357cb577c0bbe35f9ab0a8635e4")
            exp_script = comp["exporterScript"]
            script_on_disk = REPO_ROOT / exp_script["path"]
            tc.assertTrue(script_on_disk.is_file(), f"Missing committed exporter script: {script_on_disk}")
            tc.assertEqual(sha256_file(script_on_disk), exp_script["sha256"])

        exp_outs: dict[str, tuple[int, str]] = spec["outputs"]  # type: ignore[assignment]
        tc.assertEqual(len(comp["outputs"]), len(exp_outs))
        for out_spec in comp["outputs"]:
            apath = out_spec["archivePath"]
            exp_out_sz, exp_out_sha = exp_outs[apath]
            actual_sz, actual_sha = digests[apath]
            tc.assertEqual(out_spec["size"], exp_out_sz)
            tc.assertEqual(out_spec["sha256"], exp_out_sha)
            tc.assertEqual(actual_sz, exp_out_sz)
            tc.assertEqual(actual_sha, exp_out_sha)
            seen_outputs.add(apath)

    tc.assertEqual(seen_outputs, voice_outputs)

    # 5. rime-wanxiang-gram: directRaw materialized CC-BY-4.0 / NOTICE / PROVENANCE verification (or archive fallback)
    if bundles["rime-wanxiang-gram"].get("directRaw"):
        from keyboard_buddy.bundles import materialize_wanxiang_gram_licenses

        gram_entry = bundles["rime-wanxiang-gram"]
        tc.assertEqual(gram_entry["filename"], "wanxiang-lts-zh-hans.gram")
        tc.assertEqual(gram_entry["size"], 383997996)
        tc.assertEqual(
            gram_entry["sha256"],
            "f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b",
        )
        tc.assertEqual(gram_entry["urls"], [])
        tc.assertTrue(bool(gram_entry.get("skipDefaultCdn")))

        with tempfile.TemporaryDirectory() as gram_lic_tmp:
            lic_stage = Path(gram_lic_tmp)
            materialize_wanxiang_gram_licenses(lic_stage, plugin_dir=REPO_ROOT)
            members = {
                "licenses/CC-BY-4.0.txt": (lic_stage / "licenses" / "CC-BY-4.0.txt").read_bytes(),
                "licenses/Wanxiang-LTS-NOTICE.md": (lic_stage / "licenses" / "Wanxiang-LTS-NOTICE.md").read_bytes(),
                "PROVENANCE.json": (lic_stage / "PROVENANCE.json").read_bytes(),
            }
        assert_audited_license_texts("rime-wanxiang-gram", members)

        gram_prov = json.loads(members["PROVENANCE.json"].decode("utf-8"))
        tc.assertEqual(gram_prov["bundleId"], "rime-wanxiang-gram")
        tc.assertEqual(gram_prov["version"], gram_entry["version"])
        tc.assertEqual(gram_prov["license"], gram_entry["license"])
        tc.assertEqual(gram_prov["input"]["filename"], gram_entry["filename"])
        tc.assertEqual(gram_prov["input"]["size"], gram_entry["size"])
        tc.assertEqual(gram_prov["input"]["sha256"], gram_entry["sha256"])
        tc.assertEqual(gram_prov["output"]["archivePath"], gram_entry["filename"])
        tc.assertEqual(gram_prov["output"]["size"], gram_entry["size"])
        tc.assertEqual(gram_prov["output"]["sha256"], gram_entry["sha256"])
    else:
        gram_arc = cdn_dir / "rime-wanxiang-gram-zh-hans-v1.tar.zst"
        sha, sz, unpacked, members, digests = inspect_zst_archive(
            gram_arc,
            hash_members={"wanxiang-lts-zh-hans.gram", "PROVENANCE.json"},
        )
        tc.assertEqual(sha, bundles["rime-wanxiang-gram"]["sha256"])
        tc.assertEqual(sz, bundles["rime-wanxiang-gram"]["size"])
        tc.assertEqual(unpacked, bundles["rime-wanxiang-gram"]["unpackedSize"])
        tc.assertEqual(
            digests["wanxiang-lts-zh-hans.gram"],
            (383997996, "f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b"),
        )
        gram_head = members["wanxiang-lts-zh-hans.gram#head"][:44]
        tc.assertEqual(len(gram_head), 44)
        tc.assertTrue(gram_head.startswith(b"Rime::Grammar/1.0\x00"), f"Unexpected .gram magic: {gram_head[:20]!r}")
        _ck, da_size, da_rel_off = struct.unpack("<IIi", gram_head[32:44])
        tc.assertGreaterEqual(da_size, 256)
        tc.assertEqual(da_size % 256, 0)
        tc.assertGreater(da_rel_off, 0)
        tc.assertLessEqual(40 + da_rel_off + da_size * 4, 383997996)
        assert_audited_license_texts("rime-wanxiang-gram", members)

        gram_prov = json.loads(members["PROVENANCE.json"].decode("utf-8"))
        tc.assertEqual(gram_prov["bundleId"], "rime-wanxiang-gram")
        tc.assertEqual(gram_prov["version"], bundles["rime-wanxiang-gram"]["version"])
        tc.assertEqual(gram_prov["license"], "CC-BY-4.0")
        tc.assertEqual(gram_prov["input"]["size"], 383997996)
        tc.assertEqual(
            gram_prov["input"]["sha256"],
            "f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b",
        )
        tc.assertEqual(gram_prov["output"]["archivePath"], "wanxiang-lts-zh-hans.gram")
        tc.assertEqual(gram_prov["output"]["size"], 383997996)
        tc.assertEqual(
            gram_prov["output"]["sha256"],
            "f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b",
        )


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
            "scripts/build-voice-offline/export_bert_mlm_aicb.py",
        ):
            head = (REPO_ROOT / rel).read_text(encoding="utf-8")[:500]
            self.assertIn("SPDX-License-Identifier: BSD-3-Clause", head, rel)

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

        # Verify release.yml enforces KB_REQUIRE_RELEASE_ARCHIVES=1 and independent dual directories!
        rel_yml = (REPO_ROOT / ".github/workflows/release.yml").read_text(encoding="utf-8")
        self.assertIn('KB_REQUIRE_RELEASE_ARCHIVES: "1"', rel_yml)
        self.assertIn("KB_CDN_ARTIFACTS_DIR:", rel_yml)
        self.assertIn("KB_VOICE_ARTIFACTS_DIR:", rel_yml)
        self.assertIn("tests/test_license_compliance.py", rel_yml)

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

    def test_backend_build_offline_probe_and_rust_notices_completeness(self) -> None:
        bb_src = (REPO_ROOT / "scripts/backend_build.py").read_text(encoding="utf-8")
        self.assertNotIn("/home/", bb_src)
        self.assertNotIn("(2, 38)", bb_src)

        # M2-A02: Partial `~/.cargo/registry/cache` directory where `cargo metadata --offline` fails MUST NOT force `--offline`!
        with tempfile.TemporaryDirectory() as tmp:
            fake_cargo_home = Path(tmp) / "partial-cargo"
            (fake_cargo_home / "registry/cache").mkdir(parents=True)
            fake_cargo = Path(tmp) / "fake-cargo"
            fake_cargo.write_text("#!/usr/bin/env bash\nexit 101\n", encoding="utf-8")
            fake_cargo.chmod(0o755)
            flags = backend_build._resolve_cargo_offline_flags(
                str(fake_cargo),
                {"CARGO_HOME": str(fake_cargo_home)},
            )
            self.assertEqual(flags, [], "Partial Cargo cache failing offline metadata check must fall back to online mode")
            forced = backend_build._resolve_cargo_offline_flags(
                str(fake_cargo),
                {"CARGO_HOME": str(fake_cargo_home), "KB_CARGO_OFFLINE": "1"},
            )
            self.assertEqual(forced, ["--offline"])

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
            std_titles = {d["title"]: d["text"] for d in stdlib["documents"]}
            self.assertGreaterEqual(len(std_titles["COPYRIGHT-library"]), 100_000)
            self.assertIn("UNICODE LICENSE V3", std_titles["Unicode-3.0.txt"])
            self.assertIn("Redistribution and use in source and binary forms", std_titles["BSD-2-Clause.txt"])

    def test_m2_a04_multi_source_dict_attribution_remote_vs_config_license_and_idempotence(self) -> None:
        hanzi_head = "\n".join((REPO_ROOT / "config/dicts/hanzi_pinyin_base.tsv").read_text(encoding="utf-8").splitlines()[:8])
        self.assertIn("https://zh.wiktionary.org/", hanzi_head)
        self.assertIn("CC-BY-SA-4.0", hanzi_head)
        self.assertIn("BSD-3-Clause", hanzi_head)

        for rel in ("config/dicts/deck_tech_gaming.dict.yaml", "config/dicts/deck_tech_gaming_en.tsv"):
            self.assertIn("BSD-3-Clause", (REPO_ROOT / rel).read_text(encoding="utf-8")[:300])

        with tempfile.TemporaryDirectory() as tmp:
            tpath = Path(tmp)
            paths = KBPaths.resolve(tpath / "kb-data")

            # 1. Local multi-source dictionary with 3 distinct `# Source: ... | License: ...` pairs -> ALL 3 MUST survive!
            multi_src = tpath / "multi_source.dict.yaml"
            multi_src.write_text(
                "# Source: https://github.com/thunlp/THUOCL | License: MIT\n"
                "# Source: https://zh.wikipedia.org/ | License: CC-BY-SA-4.0\n"
                "# Source: https://ai.tencent.com/ailab/nlp/zh/embedding.html | License: CC-BY-3.0\n"
                "# Copyright (c) 2025 Multi-Corpus Maintainers\n"
                "---\nname: multi\nversion: 2.4\n...\n清华大学\tqing hua da xue\t120\n人工智能\tren gong zhi neng\t150\n",
                encoding="utf-8",
            )
            r_local1 = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang", local_archive=multi_src)
            yml_path = paths.repos_dir / "zhwiki-web-slang/zhwiki_web_slang.dict.yaml"
            yml_multi = yml_path.read_text(encoding="utf-8")
            self.assertIn("# Source: https://github.com/thunlp/THUOCL | License: MIT", yml_multi)
            self.assertIn("# Source: https://zh.wikipedia.org/ | License: CC-BY-SA-4.0", yml_multi)
            self.assertIn("# Source: https://ai.tencent.com/ailab/nlp/zh/embedding.html | License: CC-BY-3.0", yml_multi)
            self.assertIn("# Copyright (c) 2025 Multi-Corpus Maintainers", yml_multi)

            # M2-A01: Verify same-second reinstall with different content produces distinct contentSha256 & installSeq!
            multi_src_v2 = tpath / "multi_source_v2.dict.yaml"
            multi_src_v2.write_text(
                "# Source: https://github.com/thunlp/THUOCL | License: MIT\n"
                "---\nname: multi\nversion: 2.4\n...\n全新词条\tquan xin ci tiao\t200\n",
                encoding="utf-8",
            )
            r_local2 = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang", local_archive=multi_src_v2)
            self.assertNotEqual(r_local1["contentSha256"], r_local2["contentSha256"])
            self.assertEqual(r_local2["installSeq"], r_local1["installSeq"] + 1)

            # 2. Remote download where upstream file declares explicit `# Source: ... | License: ODbL-1.0` differing from config
            #    `Unlicense (builder) / CC-BY-SA-4.0 (Wikimedia data)` -> upstream ODbL-1.0 MUST be preserved alongside
            #    `# Download-URL:`, `# Data-License:`, and `# Converter-License:`!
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
                        "assets": [{"name": "web-slang-20261228.dict.yaml", "browser_download_url": latest_dl_url}],
                    }
                    return FakeResp(json.dumps(payload).encode("utf-8"))
                raise AssertionError(f"Unexpected urlopen: {url}")

            def fake_download_remote_multi(url: str, dest: Path, **kwargs: object) -> None:
                dest.write_text(
                    "# Source: https://upstream-corpus-a.example/dict-a | License: ODbL-1.0\n"
                    "# Source: https://upstream-corpus-b.example/dict-b | License: CC-BY-4.0\n"
                    "---\nname: zhwiki\nversion: 0.5.0\n...\n维基词条\twei ji ci tiao\t50\n",
                    encoding="utf-8",
                )

            with (
                mock.patch("urllib.request.urlopen", side_effect=fake_urlopen_api_ok),
                mock.patch.object(repos, "_download_file", side_effect=fake_download_remote_multi),
                mock.patch("keyboard_buddy.cdn_fetch.resolve_local_sim_cdn_dir", return_value=None),
            ):
                rec = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang")
            self.assertEqual(rec["versionRef"], "0.5.0")
            yml_api = yml_path.read_text(encoding="utf-8")
            self.assertIn("# Source: https://upstream-corpus-a.example/dict-a | License: ODbL-1.0", yml_api)
            self.assertIn("# Source: https://upstream-corpus-b.example/dict-b | License: CC-BY-4.0", yml_api)
            self.assertIn(f"# Download-URL: {latest_dl_url}", yml_api)
            self.assertIn("# Data-License: CC-BY-SA-4.0 (Wikimedia data)", yml_api)
            self.assertIn("# Converter-License: Unlicense (builder)", yml_api)

            # 3. Re-normalization idempotence test: running normalize_addon_dict_yaml repeatedly produces byte-identical output!
            idem_1 = tpath / "idem1.dict.yaml"
            idem_2 = tpath / "idem2.dict.yaml"
            normalize_addon_dict_yaml(
                yml_path,
                idem_1,
                "zhwiki_web_slang",
                source_url=latest_dl_url,
                license_id="Unlicense (builder) / CC-BY-SA-4.0 (Wikimedia data)",
                prefer_existing_attribution=False,
            )
            normalize_addon_dict_yaml(
                idem_1,
                idem_2,
                "zhwiki_web_slang",
                source_url=latest_dl_url,
                license_id="Unlicense (builder) / CC-BY-SA-4.0 (Wikimedia data)",
                prefer_existing_attribution=False,
            )
            self.assertEqual(idem_1.read_text(encoding="utf-8"), yml_api)
            self.assertEqual(idem_2.read_text(encoding="utf-8"), idem_1.read_text(encoding="utf-8"))

            # 4. API failure -> fallbackAssetUrl (`0.3.1`) records exact 0.3.1 download URL
            def fake_urlopen_fail(*args: object, **kwargs: object) -> FakeResp:
                raise OSError("GitHub API rate limit")

            def fake_download_plain(url: str, dest: Path, **kwargs: object) -> None:
                dest.write_text("---\nname: zhwiki\nversion: 0.3.1\n...\n维基词条\twei ji ci tiao\t50\n", encoding="utf-8")

            with (
                mock.patch("urllib.request.urlopen", side_effect=fake_urlopen_fail),
                mock.patch.object(repos, "_download_file", side_effect=fake_download_plain),
                mock.patch("keyboard_buddy.cdn_fetch.resolve_local_sim_cdn_dir", return_value=None),
            ):
                rec_fb = repos.download_repo(REPO_ROOT, paths, "zhwiki-web-slang")
            self.assertEqual(rec_fb["versionRef"], "0.3.1")
            yml_fb = yml_path.read_text(encoding="utf-8")
            self.assertIn("releases/download/0.3.1/web-slang-20261018.dict.yaml", yml_fb.splitlines()[0])

    def test_h2_a04_m2_a05_nonblocking_fifo_boundary_rejections_runtime_receipt_identity_and_cache(self) -> None:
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

                rt_manifest = json.loads((REPO_ROOT / "config/runtime-manifest.json").read_text(encoding="utf-8"))
                rt_art = rt_manifest["artifacts"]["linux-x86_64"]
                expected_rt_sha = rt_art["sha256"]
                expected_commits = rt_art["sourceCommits"]

                # Stage valid current runtime with matching .installed.json receipt SHA-256 + all 5 sourceCommits
                paths.librime_so.parent.mkdir(parents=True, exist_ok=True)
                paths.librime_so.write_bytes(b"\x7fELF\x02mock")
                (paths.runtime_dir / ".installed.json").write_text(
                    json.dumps({"version": "librime-1.19.0-r1", "sha256": expected_rt_sha, "installedAt": 1700000000}),
                    encoding="utf-8",
                )
                paths.runtime_info_file.write_text(
                    json.dumps(
                        {
                            "librimeVersion": "1.19.0",
                            "license": rt_art["license"],
                            "sourceCommits": expected_commits,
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

                # Create a real writerless FIFO inside runtime/LICENSES/ AND inside repos/rime-ice/
                fifo_runtime = paths.licenses_dir / "writerless-pipe.txt"
                os.mkfifo(fifo_runtime)

                rime_ice_dir = paths.repos_dir / "rime-ice"
                (rime_ice_dir / "others/docs").mkdir(parents=True, exist_ok=True)
                (rime_ice_dir / "LICENSE").write_text("GNU GENERAL PUBLIC LICENSE Version 3\n" * 50, encoding="utf-8")
                (rime_ice_dir / "others/docs/Credits.md").write_text(
                    "# Credits\n- THUOCL (MIT)\n- Tencent AI Lab (CC-BY-3.0)\n",
                    encoding="utf-8",
                )
                fifo_repo = rime_ice_dir / "NOTICE-pipe.txt"
                os.mkfifo(fifo_repo)

                vdir = paths.bundles_dir / "voice-zh-offline"
                (vdir / "licenses").mkdir(parents=True, exist_ok=True)
                (vdir / "THIRD_PARTY_NOTICES.txt").write_text("ASLP-lab WSChuan-ASR + FunASR MODEL_LICENSE v1.1\n", encoding="utf-8")
                (vdir / "PROVENANCE.json").write_text('{"bundleId":"voice-zh-offline"}\n', encoding="utf-8")
                (vdir / "licenses/FunASR-MODEL_LICENSE.txt").write_text("Copyright (C) 2023 Alibaba Group.\n", encoding="utf-8")
                fifo_bundle = vdir / "licenses/fifo-license.txt"
                os.mkfifo(fifo_bundle)

                os.symlink(secret_file, paths.licenses_dir / "evil-symlink.txt")

                # 1. Catalog generation MUST skip FIFOs and symlinks cleanly within < 0.5s
                t0 = time.monotonic()
                catalog = await asyncio.wait_for(plugin.get_licenses(), timeout=1.0)
                self.assertLess(time.monotonic() - t0, 0.5)
                serialized = json.dumps(catalog, ensure_ascii=False)
                self.assertLess(len(serialized), 250_000)
                self.assertNotIn("BOOST_FINAL_TAIL_MARKER", serialized)
                self.assertNotIn("TOP_SECRET_API_TOKEN_999", serialized)
                self.assertNotIn("writerless-pipe.txt", serialized)
                self.assertNotIn("NOTICE-pipe.txt", serialized)
                self.assertNotIn("fifo-license.txt", serialized)

                # Verify ALL mandatory static optional assets and repo documents exist and are readable (restored R0 coverage!)
                opt_by_id = {a["id"]: a for a in catalog["optionalAssets"]}
                for req_opt in ("librime-runtime", "swipe-en-lexicon", "swipe-ctc-encoder", "voice-zh-offline", "rime-wanxiang-gram"):
                    self.assertIn(req_opt, opt_by_id, f"Missing optionalAsset {req_opt}")
                    self.assertTrue(opt_by_id[req_opt]["license"].strip())
                    self.assertTrue(opt_by_id[req_opt]["source"].strip())
                self.assertEqual(len(catalog["repositories"]), 9)

                rime_ice_entry = next(r for r in catalog["repositories"] if r["id"] == "rime-ice")
                self.assertTrue(rime_ice_entry["installed"])
                rime_doc_ids = {d["docId"] for d in rime_ice_entry["documents"]}
                self.assertIn("repo:rime-ice:LICENSE", rime_doc_ids)
                self.assertIn("repo:rime-ice:others/docs/Credits.md", rime_doc_ids)
                lic_page = await plugin.get_license_document("repo:rime-ice:LICENSE", 0, 4096)
                self.assertIn("GNU GENERAL PUBLIC LICENSE", lic_page["content"])
                cred_page = await plugin.get_license_document("repo:rime-ice:others/docs/Credits.md", 0, 4096)
                self.assertIn("THUOCL (MIT)", cred_page["content"])

                for b_doc_id in (
                    "bundle:voice-zh-offline:THIRD_PARTY_NOTICES.txt",
                    "bundle:voice-zh-offline:PROVENANCE.json",
                    "bundle:voice-zh-offline:licenses/FunASR-MODEL_LICENSE.txt",
                ):
                    b_page = await plugin.get_license_document(b_doc_id, 0, 4096)
                    self.assertTrue(b_page["content"].strip())

                # 2. H2-A04: Direct single-document RPC against writerless FIFOs MUST fail immediately (< 0.5s) without blocking!
                for fifo_doc_id in (
                    "runtime:writerless-pipe.txt",
                    "repo:rime-ice:NOTICE-pipe.txt",
                    "bundle:voice-zh-offline:licenses/fifo-license.txt",
                ):
                    tf0 = time.monotonic()
                    with self.assertRaises(ValueError):
                        await asyncio.wait_for(plugin.get_license_document(fifo_doc_id, 0, 1024), timeout=0.5)
                    self.assertLess(time.monotonic() - tf0, 0.5, f"FIFO open blocked on {fifo_doc_id}")

                # Regular file replaced with FIFO after catalog generation (file-type change TOCTOU) -> rejected in < 0.5s!
                swappable_path.unlink()
                os.mkfifo(swappable_path)
                tf1 = time.monotonic()
                with self.assertRaises(ValueError):
                    await asyncio.wait_for(plugin.get_license_document("runtime:swappable-notice.txt", 0, 1024), timeout=0.5)
                self.assertLess(time.monotonic() - tf1, 0.5)

                # Regular file replaced with symlink after catalog generation -> rejected!
                swappable_path.unlink()
                os.symlink(secret_file, swappable_path)
                with self.assertRaises(ValueError):
                    await plugin.get_license_document("runtime:swappable-notice.txt", 0, 1024)

                # 3. H2-A04 Restored R0 boundary & input validation negative tests!
                for bad_doc_id in (
                    "",
                    "   ",
                    "/etc/passwd",
                    "runtime:../secret.txt",
                    "runtime:../../etc/passwd",
                    "runtime:sub/nested.txt",
                    "runtime:evil-symlink.txt",
                    "repo:rime-ice:../secret.txt",
                    "repo:rime-ice:rime.lua",
                    "repo:rime-ice:arbitrary.yaml",
                    "repo:unknown-repo:LICENSE",
                    "bundle:unknown-bundle:THIRD_PARTY_NOTICES.txt",
                    "bundle:voice-zh-offline:../secret.txt",
                    "bundle:voice-zh-offline:libonnxruntime.so",
                    "bundle:voice-zh-offline:licenses/../../secret.txt",
                    "notice:non-existent-package-xyz",
                    "unknown_scheme:foo",
                    "runtime:null\x00byte.txt",
                    "runtime:back\\slash.txt",
                ):
                    with self.assertRaises(ValueError, msg=f"Failed to reject {bad_doc_id!r}"):
                        await plugin.get_license_document(bad_doc_id, 0, 1024)

                for bad_offset, bad_limit in (
                    (-1, 1024),
                    (-999, 1024),
                    (True, 1024),  # type: ignore[list-item]
                    (0, 0),
                    (0, -10),
                    (0, False),  # type: ignore[list-item]
                ):
                    with self.assertRaises(ValueError, msg=f"Failed to reject offset={bad_offset!r}, limit={bad_limit!r}"):
                        await plugin.get_license_document("repo:rime-ice:LICENSE", bad_offset, bad_limit)  # type: ignore[arg-type]

                # 4. M2-A05: Runtime release identity matrix (receipt SHA-256 + all 5 sourceCommits)
                self.assertEqual(opt_by_id["librime-runtime"]["version"], "librime-1.19.0-r1")

                # (a) Baseline 0ddcb03 runtime: librimeVersion=="1.19.0", NO sourceCommits, baseline SHA 4d9d5422...
                baseline_sha = "4d9d5422174ef121ed1610a058952c6e4f38865a03853789342ded51e707ba14"
                (paths.runtime_dir / ".installed.json").write_text(
                    json.dumps({"version": "librime-1.19.0-r1", "sha256": baseline_sha, "installedAt": 1700000001}),
                    encoding="utf-8",
                )
                paths.runtime_info_file.write_text(json.dumps({"librimeVersion": "1.19.0"}), encoding="utf-8")
                cat_base = await plugin.get_licenses()
                v_base = next(a["version"] for a in cat_base["optionalAssets"] if a["id"] == "librime-runtime")
                self.assertNotEqual(v_base, "librime-1.19.0-r1")
                self.assertIn("sha256:4d9d5422", v_base)

                # (b) Missing .installed.json receipt even when runtime-info.json has all 5 sourceCommits
                (paths.runtime_dir / ".installed.json").unlink()
                paths.runtime_info_file.write_text(
                    json.dumps({"librimeVersion": "1.19.0", "sourceCommits": expected_commits}),
                    encoding="utf-8",
                )
                cat_norec = await plugin.get_licenses()
                v_norec = next(a["version"] for a in cat_norec["optionalAssets"] if a["id"] == "librime-runtime")
                self.assertEqual(v_norec, "installed:librime-1.19.0@unverified (expected:librime-1.19.0-r1)")

                # (c) Matching receipt SHA-256, but missing sourceCommits in runtime-info.json
                (paths.runtime_dir / ".installed.json").write_text(
                    json.dumps({"version": "librime-1.19.0-r1", "sha256": expected_rt_sha}),
                    encoding="utf-8",
                )
                paths.runtime_info_file.write_text(json.dumps({"librimeVersion": "1.19.0"}), encoding="utf-8")
                cat_nocommits = await plugin.get_licenses()
                v_nocommits = next(a["version"] for a in cat_nocommits["optionalAssets"] if a["id"] == "librime-runtime")
                self.assertEqual(v_nocommits, "installed:librime-1.19.0@no-commits (expected:librime-1.19.0-r1)")

                # (d) Matching rime/librime commit, but mismatched plugin commit (`hchunhui/librime-lua`)
                tampered_commits = dict(expected_commits)
                tampered_commits["hchunhui/librime-lua"] = "1111111122222222333333334444444455555555"
                paths.runtime_info_file.write_text(
                    json.dumps({"librimeVersion": "1.19.0", "sourceCommits": tampered_commits}),
                    encoding="utf-8",
                )
                cat_badplug = await plugin.get_licenses()
                v_badplug = next(a["version"] for a in cat_badplug["optionalAssets"] if a["id"] == "librime-runtime")
                self.assertEqual(v_badplug, "installed:librime-1.19.0@librime-lua:11111111 (expected:librime-1.19.0-r1)")

                # Restore clean runtime-info.json
                paths.runtime_info_file.write_text(
                    json.dumps({"librimeVersion": "1.19.0", "sourceCommits": expected_commits}),
                    encoding="utf-8",
                )

                # 5. M-A03: Paginate through all 67+ pages of 2.2 MB Boost with 1 disk read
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
                self.assertEqual(disk_reads["count"], 1)
                self.assertLess(disk_reads["bytes"], 3_000_000)

                # Oversized file (> MAX_DOC_BYTES) -> rejected!
                oversized_path = paths.licenses_dir / "oversized.txt"
                with oversized_path.open("wb") as fh:
                    fh.truncate(licenses_catalog.MAX_DOC_BYTES + 1024)
                with self.assertRaises(ValueError):
                    await plugin.get_license_document("runtime:oversized.txt", 0, 1024)
                oversized_path.unlink()

                # Parent directory `runtime` replaced with symlink -> excluded & rejected!
                fake_rt_target = outside_dir / "fake-runtime"
                (fake_rt_target / "LICENSES").mkdir(parents=True)
                (fake_rt_target / "LICENSES/stolen.txt").write_text("TOP_SECRET_VIA_PARENT_SYMLINK", encoding="utf-8")
                shutil.rmtree(paths.runtime_dir)
                os.symlink(fake_rt_target, paths.runtime_dir)

                cat_after_parent_sym = await plugin.get_licenses()
                self.assertFalse(any(f["assetId"] == "librime-runtime" for f in cat_after_parent_sym["runtimeFiles"]))
                with self.assertRaises(ValueError):
                    await plugin.get_license_document("runtime:stolen.txt", 0, 1024)

                # Built notices pagination check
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

        asyncio.run(scenario())

    def test_h2_a02_strict_archive_verifier_negative_failures(self) -> None:
        """Prove strict 4-archive verification deterministically FAILS on:
        (1) missing archive directory / missing archive file,
        (2) dual-directory voice archive with identical byte size (`st_size`) but different content/SHA-256,
        (3) archive with empty/truncated license text even when manifest SHA-256 and size are updated to match!
        """
        bundles = json.loads((REPO_ROOT / "config/bundles-manifest.json").read_text(encoding="utf-8"))["bundles"]
        rt_art = json.loads((REPO_ROOT / "config/runtime-manifest.json").read_text(encoding="utf-8"))["artifacts"]["linux-x86_64"]

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            empty_cdn = troot / "empty-cdn"
            empty_voice = troot / "empty-voice"
            empty_cdn.mkdir()
            empty_voice.mkdir()

            # (1) Missing required release archive MUST fail AssertionError
            with self.assertRaises(AssertionError):
                verify_all_four_release_archives(
                    self,
                    cdn_dir=empty_cdn,
                    voice_dir=empty_voice,
                    bundles=bundles,
                    rt_art=rt_art,
                )

            # Build small synthetic valid-zstd archives to test (2) same-size different-content dual dirs
            # and (3) empty license text with updated manifest SHA-256
            def make_zst(dest: Path, files: dict[str, bytes]) -> tuple[str, int, int]:
                raw_tar = dest.with_suffix(".tar")
                with tarfile.open(raw_tar, "w") as tf:
                    for name, data in sorted(files.items()):
                        ti = tarfile.TarInfo(name=name)
                        ti.size = len(data)
                        ti.mtime = 0
                        tf.addfile(ti, io.BytesIO(data))
                subprocess.run(["zstd", "-q", "-f", str(raw_tar), "-o", str(dest)], check=True)
                raw_tar.unlink()
                return sha256_file(dest), dest.stat().st_size, sum(len(v) for v in files.values())

            fake_cdn = troot / "fake-cdn"
            fake_voice = troot / "fake-voice"
            fake_cdn.mkdir()
            fake_voice.mkdir()

            # (3) Empty license file inside swipe-en-lexicon EVEN WHEN manifest sha256/size/unpackedSize match -> MUST FAIL!
            bad_en_sha, bad_en_sz, bad_en_unp = make_zst(
                fake_cdn / "swipe-en-lexicon-v1.tar.zst",
                {
                    "en.json": json.dumps({"words": [f"w{i}" for i in range(10003)]}).encode("utf-8"),
                    "licenses/CC-BY-SA-4.0.txt": b"",  # EMPTY license text!
                    "licenses/FrequencyWords-NOTICE.md": b"",
                },
            )
            tampered_bundles = json.loads(json.dumps(bundles))
            tampered_bundles["swipe-en-lexicon"]["sha256"] = bad_en_sha
            tampered_bundles["swipe-en-lexicon"]["size"] = bad_en_sz
            tampered_bundles["swipe-en-lexicon"]["unpackedSize"] = bad_en_unp
            with self.assertRaisesRegex(AssertionError, "Byte-length mismatch|Audited license digest mismatch"):
                verify_all_four_release_archives(
                    self,
                    cdn_dir=fake_cdn,
                    voice_dir=fake_voice,
                    bundles=tampered_bundles,
                    rt_art=rt_art,
                )

            # (2) Same byte size (`st_size`) in CDN vs VOICE dirs, but different bytes/SHA-256 -> MUST FAIL!
            if DEFAULT_HOST_CDN_DIR.is_dir():
                (fake_cdn / "swipe-en-lexicon-v1.tar.zst").unlink(missing_ok=True)
                for fn in (
                    "swipe-en-lexicon-v1.tar.zst",
                    "swipe-ctc-encoder-linux-x86_64-v1.tar.zst",
                    "librime-runtime-linux-x86_64.tar.zst",
                ):
                    os.symlink(DEFAULT_HOST_CDN_DIR / fn, fake_cdn / fn)
                v_a = fake_cdn / "voice-zh-offline-linux-x86_64-v2.tar.zst"
                v_b = fake_voice / "voice-zh-offline-linux-x86_64-v2.tar.zst"
                v_a.write_bytes(b"A" * 4096)
                v_b.write_bytes(b"B" * 4096)  # identical st_size == 4096, different SHA-256!
                with self.assertRaisesRegex(AssertionError, "Dual-directory voice archive SHA-256 mismatch"):
                    verify_all_four_release_archives(
                        self,
                        cdn_dir=fake_cdn,
                        voice_dir=fake_voice,
                        bundles=bundles,
                        rt_art=rt_art,
                    )

    def test_b_a01_h2_a01_h2_a02_repackaged_archives_provenance_dual_sha256_and_ort_kv_metadata(self) -> None:
        env_cdn = os.environ.get("KB_CDN_ARTIFACTS_DIR")
        env_voice = os.environ.get("KB_VOICE_ARTIFACTS_DIR")
        cdn_dir = Path(env_cdn) if env_cdn else DEFAULT_HOST_CDN_DIR
        voice_dir = Path(env_voice) if env_voice else DEFAULT_HOST_VOICE_DIR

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
        self.assertIn("shibing624/macbert4csc-base-chinese", bundles["voice-zh-offline"]["source"])
        self.assertIn("BSD-2-Clause OR LGPL-2.1-or-later", rt_art["license"])

        if not strict_archives:
            return

        verify_all_four_release_archives(
            self,
            cdn_dir=cdn_dir,
            voice_dir=voice_dir,
            bundles=bundles,
            rt_art=rt_art,
        )



    def test_wanxiang_gram_bundle_licenses_catalog_install_and_remove_closure(self) -> None:
        """Verify get_licenses() optionalAssets & runtimeFiles transition cleanly on rime-wanxiang-gram install & removal."""
        from keyboard_buddy.bundles import materialize_wanxiang_gram_licenses, remove_bundle

        async def _run() -> None:
            with tempfile.TemporaryDirectory() as tmp:
                data_dir = Path(tmp) / "data"
                plugin = Plugin(plugin_dir=REPO_ROOT, data_dir=data_dir)
                paths = plugin._host.paths()

                # 1) Before install: optionalAssets includes rime-wanxiang-gram with installed=False & zero runtimeFiles
                cat0 = await plugin.get_licenses()
                opt0 = {a["id"]: a for a in cat0["optionalAssets"]}
                self.assertIn("rime-wanxiang-gram", opt0)
                self.assertEqual(opt0["rime-wanxiang-gram"]["license"], "CC-BY-4.0")
                self.assertFalse(opt0["rime-wanxiang-gram"]["installed"])
                self.assertFalse(any(f["assetId"] == "rime-wanxiang-gram" for f in cat0["runtimeFiles"]))

                # 2) Materialize valid Octagram header + canonical CC-BY-4.0 licenses + receipt
                bdir = paths.bundles_dir / "rime-wanxiang-gram"
                bdir.mkdir(parents=True, exist_ok=True)
                valid_header = b"Rime::Grammar/1.0\x00" + b"\x00" * 14 + struct.pack("<IIi", 1, 256, 4)
                (bdir / "wanxiang-lts-zh-hans.gram").write_bytes(valid_header + b"\x00" * (256 * 4))
                materialize_wanxiang_gram_licenses(bdir, plugin_dir=REPO_ROOT)
                (bdir / ".installed.json").write_text(
                    json.dumps(
                        {
                            "version": "wanxiang-lts-20251207-r1",
                            "sha256": "f524299e34277883f36068ec2cd036bac91d16656c39f66279c91408aa0a742b",
                            "installedAt": 1700000000,
                        }
                    ),
                    encoding="utf-8",
                )

                cat1 = await plugin.get_licenses()
                opt1 = {a["id"]: a for a in cat1["optionalAssets"]}
                self.assertTrue(opt1["rime-wanxiang-gram"]["installed"])
                self.assertEqual(opt1["rime-wanxiang-gram"]["version"], "wanxiang-lts-20251207-r1")
                gram_doc_ids = {f["docId"] for f in cat1["runtimeFiles"] if f["assetId"] == "rime-wanxiang-gram"}
                self.assertEqual(
                    gram_doc_ids,
                    {
                        "bundle:rime-wanxiang-gram:PROVENANCE.json",
                        "bundle:rime-wanxiang-gram:licenses/CC-BY-4.0.txt",
                        "bundle:rime-wanxiang-gram:licenses/Wanxiang-LTS-NOTICE.md",
                    },
                )
                cc_doc = await plugin.get_license_document("bundle:rime-wanxiang-gram:licenses/CC-BY-4.0.txt", 0, 32768)
                self.assertIn("Attribution 4.0 International", cc_doc["content"])
                self.assertIn("Disclaimer of Warranties and Limitation of Liability", cc_doc["content"])
                notice_doc = await plugin.get_license_document("bundle:rime-wanxiang-gram:licenses/Wanxiang-LTS-NOTICE.md", 0, 8192)
                self.assertIn("amzxyz/rime-wanxiang-data", notice_doc["content"])
                self.assertIn("does not bundle or redistribute", notice_doc["content"])

                # 3) After remove_bundle: installed reverts to False and runtimeFiles entries disappear
                remove_bundle(paths, "rime-wanxiang-gram")
                cat2 = await plugin.get_licenses()
                opt2 = {a["id"]: a for a in cat2["optionalAssets"]}
                self.assertFalse(opt2["rime-wanxiang-gram"]["installed"])
                self.assertFalse(any(f["assetId"] == "rime-wanxiang-gram" for f in cat2["runtimeFiles"]))

        asyncio.run(_run())


    def test_rime_ice_trimmed_zip_materializes_multi_source_credits(self) -> None:
        import zipfile
        from keyboard_buddy.licenses_catalog import build_licenses_catalog
        from keyboard_buddy.paths import KBPaths
        from keyboard_buddy.repos import download_repo

        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            paths = KBPaths.resolve(troot / "kb-data")
            zpath = troot / "full.zip"
            with zipfile.ZipFile(zpath, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("LICENSE", "GNU GENERAL PUBLIC LICENSE Version 3\n" + ("G" * 1200))
                zf.writestr("rime_ice.schema.yaml", "schema:\n  schema_id: rime_ice\n")
                zf.writestr("rime_ice.dict.yaml", "---\nname: rime_ice\nversion: '1'\n...\n你好\tni hao\t100\n")
            res1 = download_repo(REPO_ROOT, paths, "rime-ice", local_archive=zpath)
            self.assertFalse(res1.get("unchanged", False))
            credits_fp = paths.repos_dir / "rime-ice" / "others" / "docs" / "Credits.md"
            self.assertTrue(credits_fp.is_file())
            self.assertIn("rime-essay-simp", credits_fp.read_text(encoding="utf-8"))
            res2 = download_repo(REPO_ROOT, paths, "rime-ice", local_archive=zpath)
            self.assertTrue(res2.get("unchanged", False))
            cat = build_licenses_catalog(REPO_ROOT, paths)
            rime_repo = next(r for r in cat["repositories"] if r["id"] == "rime-ice")
            doc_ids = {d["docId"] for d in rime_repo["documents"]}
            self.assertIn("repo:rime-ice:LICENSE", doc_ids)
            self.assertIn("repo:rime-ice:others/docs/Credits.md", doc_ids)


if __name__ == "__main__":
    unittest.main()
