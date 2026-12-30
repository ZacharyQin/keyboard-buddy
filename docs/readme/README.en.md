<h1 align="center">Keyboard Buddy</h1>

<p align="center">
  Chinese &amp; bilingual input suite for Steam Deck's native virtual keyboard (<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>): Rime Pinyin &amp; Shuangpin, dual-trackpad &amp; touch swipe, offline / online voice, floating compact OSK, and phone QR input.
</p>

<p align="center">
  <a href="./README.en.md">English</a> · <a href="../../README.md">简体中文</a>
</p>
<p align="center">
  <a href="#features">Features</a> · <a href="#assets">Opt-in Assets</a> · <a href="#install">Install &amp; Update</a> · <a href="#license">License</a> · <a href="../../CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img src="../qam-en.jpg" alt="Keyboard Buddy Quick Access Menu" width="412">
</p>
<p align="center">
  <img src="../appearance-en.jpg" alt="Floating &amp; 10-Column Compact Appearance Studio" width="49%">
  <img src="../voice-en.jpg" alt="5-Stage Offline Voice &amp; Acoustic Waveform Studio" width="49%">
</p>

<h2 id="features">Features</h2>

- **Rime Engine &amp; 5 Deck Lexicons**: Unprivileged user-space Rime with one-click Rime Ice, Wanxiang, or Frost deployment, an optional Wanxiang 3-Gram sentence model, and 5 open-source enhancement packs (Deck gaming tech, local Steam library title extractor, web slang, Moegirl, and Wiktionary).
- **4-Scheme Shuangpin &amp; Drill Stage**: Instant `~35 ms` hot-switching across Xiaohe (Flypy), Ziranma, Microsoft, and Sogou using your active dictionary, with adaptive keycap mnemonics and a 26-key interactive drill &amp; swipe stage.
- **Dual-Trackpad &amp; Touch Swipe**: Touchscreen gliding plus dual-trackpad hover-to-aim and press or `L2/R2` soft-pull bimanual swiping, with an optional neural CTC encoder and mixed Chinese / English swiping.
- **Offline &amp; Online Voice Input**: Opt-in local offline Mandarin voice pack (`0 MB` idle RAM, up to 60s continuous speech, under-key acoustic waveform) alongside OpenAI-compatible and ElevenLabs online ASR.
- **Floating Compact OSK &amp; Spacebar Cursor**: 10-column compact layout, 6-anchor drag and corner resize, Steam Store / Workshop focus pass-through, 2-page symbol panel, 5 / 30 dual-tier candidate paging, custom wallpapers, and hold-Space caret scrubbing.
- **Phone QR Companion &amp; Maintenance**: LAN phone QR typing / paste, 2D scrub pad, and live remote keyboard tuner, plus signed plugin updates, cascading asset uninstallers, and zero-input-content privacy diagnostics (`KB-XXXX-XXXX` one-click upload & phone QR pickup).

<h2 id="assets">Opt-in Assets</h2>

The core plugin ZIP stays at **`~1.8 MB`** (`1.72 MiB`, zero bundled `.so` libraries or model weights); optional assets verify SHA-256 on demand with automatic China Mainland / Global fallback:

| Tier | Assets | Size | Delivery |
| :--- | :--- | :--- | :--- |
| Core Plugin ZIP | Frontend + thin Python host + `keyboard-buddy-core` (`GLIBC_2.29`) | `~1.8 MB` | GitHub Releases &amp; in-app Ed25519 verified updater |
| Runtime &amp; Swipe Bundles | `librime 1.19.0`, `TCN-CTC` encoder, EN lexicon | `77 KiB – 4.5 MiB` | `jsDelivr` / `gh-pages` / Releases / mirror prefix |
| Primary Schemas &amp; Add-on Dicts | Rime Ice, Wanxiang &amp; Frost, plus Deck tech, local Steam library, web slang, Moegirl, Wiktionary | `9 KB – 38 MB` | Direct upstream sources (NJU `mirror.nju.edu.cn` &amp; `cnb.cool` in CN, GitHub, or local offline extraction) |
| Chinese 3-Gram Model | Wanxiang LTS contextual language model (`rime-wanxiang-gram`) | `366 MiB` | Direct upstream `cnb.cool` / GitHub LTS Release with update check |
| Offline Voice Pack | 5-stage offline speech &amp; homophone workflow (`voice-zh-offline-v2`) | `384 MiB` (`466 MiB` unpacked) | HuggingFace (`hf-mirror.com` / `huggingface.co`) + GitHub Release |

<h2 id="install">Install &amp; Update</h2>

Requires [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation).

1. Download **`keyboard-buddy-<version>.zip`** from the [latest release](https://github.com/ZacharyQin/keyboard-buddy/releases/latest) *(not `-sources.zip` or `Source code`)*.
2. Enable **Developer Mode** in **Decky Settings → General**, then open **Developer → Install Plugin from ZIP File** and select the ZIP.
3. Verify updates under **Keyboard Buddy → Settings → Plugin Self-Update** (hands off to Decky's native installer when supported, or saves the verified ZIP locally under non-root permissions for Developer ZIP install). Data lives in `~/.local/share/keyboard-buddy/`, with cache cleanup and per-asset uninstallers in Settings.

<details id="build">
<summary>Build &amp; test from source</summary>

Requires Node.js 22, pnpm 9.15+, Python 3.12+, Rust `1.89.0`, `ziglang` (`requirements-build.txt`), and `zstd`.

```sh
python3 -m pip install -r requirements-build.txt
pnpm install --frozen-lockfile
pnpm check:release && pnpm test && pnpm build && pnpm test:e2e && pnpm package && pnpm test:sources
```

See [TESTING.md](../../TESTING.md) for all 5 verification layers, coverage reporting, and source reproducibility gates.

</details>

<h2 id="license">License</h2>

Plugin code is licensed under [BSD 3-Clause](../../LICENSE) (Copyright © 2026 ZacharyQin). Independent community plugin, not affiliated with Valve, SteamOS, or Decky Loader.

<details>
<summary>Third-party attribution &amp; sources</summary>

The standalone single-character Pinyin table `config/dicts/hanzi_pinyin_base.tsv` is derived from Chinese Wiktionary under [CC-BY-SA-4.0](../../licenses/CC-BY-SA-4.0.txt); third-party dependencies and opt-in bundles (including `@decky/api` LGPL-2.1, `libdbus` AFL-2.1, and FunASR `MODEL_LICENSE` v1.1 inside the offline voice pack) remain under their upstream licenses. **Settings → View Open-Source Licenses** provides a paginated offline notice reader and the matching rebuild source archive (`raw/sources/keyboard-buddy-<version>-sources.zip`, including relinkable `third-party/decky-api/` sources and [rebuild instructions](../../licenses/REBUILD.txt)).

</details>
