<h1 align="center">Keyboard Buddy</h1>

<p align="center">
  Full-modality Chinese &amp; bilingual input suite for Steam Deck's native virtual keyboard (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>): user-space Rime Full Pinyin &amp; 4-scheme Shuangpin, dual-trackpad / touchscreen neural swipe, 5-stage zero-dirty-RAM offline voice &amp; online ASR, floating / 10-column compact OSK studio, and LAN phone QR companion typing.
</p>

<p align="center">
  <a href="./README.en.md">English</a> · <a href="../../README.md">简体中文</a>
</p>
<p align="center">
  <a href="#features">Features</a> · <a href="#assets">Opt-in Assets</a> · <a href="#install">Install &amp; Update</a> · <a href="#build">Build &amp; Test</a> · <a href="#license">License</a> · <a href="../../CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="../qam-en.jpg" alt="Keyboard Buddy Quick Access Menu" width="412">
</p>
<p align="center">
  <img src="../shuangpin-en.jpg" alt="26-Key Shuangpin Typing &amp; Drill Stage" width="49%">
  <img src="../voice-en.jpg" alt="5-Stage Offline Voice &amp; Acoustic Waveform Studio" width="49%">
</p>

<h2 id="features">Features</h2>

- **User-Space Rime Engine &amp; 6 Steam Deck Enhancement Lexicons**: Runs unprivileged (`flags: []`, zero root/system writes) with a line-1 `execv` stock-engine crash guard. One-click Rime Ice / Wanxiang / Frost bootstrap plus 6 curated enhancement packs (**Daily Trending**, **Steam Deck &amp; Gaming Tech**, **Local Steam Library VDF v42 Extractor**, **Chinese Web Slang**, **Moegirl Wiki**, and **Wiktionary**) shared across tap typing, Shuangpin, swipe, and voice disambiguation.
- **4-Scheme Precompiled Shuangpin (~35 ms Hot-Switch) &amp; 26-Key Interactive Drill Stage**: Zero extra downloads—precompiles Xiaohe (Flypy), Ziranma, Microsoft, and Sogou prisms alongside Full Pinyin (`Y → ing` compact 26-key compatible), with adaptive keycap mnemonics and an interactive guided drill &amp; swipe stage.
- **Dual-Trackpad, Soft-Trigger &amp; Touchscreen Neural Swipe**: Hover-to-aim + pad-click or `L2/R2` soft-pull bimanual swiping and zero-trigger touchscreen gliding powered by a zero-framework AVX2 C11 `TCN-CTC` encoder and `mmap` Syllable-Factorized Phrase-Trie (`pinyin-ptrie-v5.bin`), committing via Steam's native `Row_IME` bar.
- **5-Stage Low-RAM Offline Voice + Online ASR + Glimm Border Waveform**:
  - **Local Offline Workflow**: `FireRedVAD → Paraformer-zh INT8 (read-only .ort mmap) → Dynamic English Restorer → MIT Lexicon + INT8 BERT Homophone Cleaner → FireRedPunc`, using `0%` idle CPU / `0 MB` resident model RAM and only `~23 MB` peak anonymous RAM (`~12.4%` CPU) during speech release before deterministic `munmap` / `malloc_trim` teardown.
  - **Online ASR**: OpenAI-compatible &amp; ElevenLabs Scribe endpoints with dynamic custom-phrase hotword prompts.
- **Undocked Floating / 10-Column Compact Appearance Studio, Dual-Tier Candidate Paging &amp; Spacebar Cursor**: Native modal OSK mode with Steam Store / Workshop `BrowserView` focus pass-through, `44%–100%` fluid width, `30–54px` Flexbox keycaps, 6-anchor drag/resize, 2-page 76-literal non-overlapping compact symbol panel (`?123` / `#+=`), 5-per-page `L1/R1` collapsed paging + 30-per-page expandable multi-row candidate sheet across the real OSK and all 3 interactive stages, custom wallpapers, and hold-and-slide Spacebar caret scrubbing.
- **LAN Phone QR Typing, Signed Ed25519 Self-Updater &amp; Zero-Input-Content Privacy Diagnostics**: Real-time phone QR companion input, in-app Ed25519-verified OTA plugin updates, categorized storage cleanup, and strict whitelist diagnostics (**zero** keystrokes, candidates, custom phrases, voice audio/transcripts, API keys, or device serials) with 10-minute LAN QR phone pickup.

<h2 id="assets">Opt-in Assets &amp; 5-Tier Distribution</h2>

The core plugin ZIP stays lightweight at **`~1.8 MB`** (`1.71 MiB`, zero bundled `.so` libraries or model weights); opt-in assets are verified with SHA-256 on demand:

| Tier | Assets | Size | Delivery |
| :--- | :--- | :--- | :--- |
| Core Plugin ZIP | Frontend + thin Python host + `keyboard-buddy-core` (`GLIBC_2.29`) | `~1.8 MB` | GitHub Releases &amp; in-app Ed25519 multi-CDN OTA updater |
| Runtime &amp; Swipe Bundles | `librime 1.19.0`, `TCN-CTC` encoder, EN lexicon | `77 KiB – 4.5 MiB` | Multi-source edge CDNs (`jsDelivr` / Cloudflare R2 / Releases / mirror prefix) |
| Primary Schemas &amp; 6 Enhancement Dicts | Rime Ice, Wanxiang &amp; Frost schemas, plus daily trending, Deck tech, local Steam VDF, web slang, Moegirl, Wiktionary | `9 KB – 38 MB` | Direct upstream real-time sources (Rime Ice via NJU `mirror.nju.edu.cn` in CN, Wanxiang via Tencent `cnb.cool` in CN, GitHub Releases &amp; Raw with mirror-prefix support, or local offline extraction) |
| Chinese 3-Gram Model | Wanxiang LTS Octagram Darts language model (`rime-wanxiang-gram`) | `366 MiB` | Direct upstream `cnb.cool` (CN) / GitHub LTS Release with in-app update check |
| Offline Voice Bundle | 5-stage `.ort` + INT8 BERT workflow (`voice-zh-offline-v2`) | `384 MiB` (`466 MiB` unpacked) | HuggingFace (`hf-mirror.com` / `huggingface.co`) + GitHub Release |

<h2 id="install">Install &amp; Update</h2>

Requires [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Download **`keyboard-buddy-<version>.zip`** from the [latest release](https://github.com/ZacharyQin/keyboard-buddy/releases/latest) *(do **not** select `-sources.zip` or `Source code`)*.
2. Enable **Developer Mode** in **Decky Settings → General**, then open **Developer → Install Plugin from ZIP File** and select the ZIP.
3. Future releases can be verified and installed in one click under **Keyboard Buddy → Settings → Plugin Self-Update**. User data lives in `~/.local/share/keyboard-buddy/` with per-category storage cleanup in Settings.

<h2 id="build">Build &amp; Test</h2>

Requires Node.js 22, pnpm 9.15+, Python 3.12+, Rust `1.89.0`, `ziglang` (`requirements-build.txt`), and `zstd`.

```sh
python3 -m pip install -r requirements-build.txt
pnpm install --frozen-lockfile
pnpm check:release
pnpm test
pnpm build
pnpm test:e2e
pnpm package
pnpm test:sources
```

See [TESTING.md](../../TESTING.md) for all 5 verification layers, coverage reporting, and matching-source reproducibility gates.

<h2 id="license">License</h2>

Plugin code is licensed under [BSD 3-Clause](../../LICENSE) (Copyright © 2026 ZacharyQin). The standalone single-character Pinyin table `config/dicts/hanzi_pinyin_base.tsv` is derived from Chinese Wiktionary and licensed separately under [CC-BY-SA-4.0](../../licenses/CC-BY-SA-4.0.txt). Third-party dependencies and opt-in extension bundles (including `@decky/api` under LGPL-2.1, `libdbus` under AFL-2.1, and FunASR `MODEL_LICENSE` v1.1 inside the offline voice pack) remain under their respective upstream licenses. Independent community open-source plugin, not affiliated with Valve, SteamOS, or Decky Loader; **Settings → View Open-Source Licenses** provides a paginated offline third-party notice reader and the matching rebuild source archive (`raw/sources/keyboard-buddy-<version>-sources.zip`, including relinkable `third-party/decky-api/` sources).
