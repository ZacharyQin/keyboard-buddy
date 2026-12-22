# Steam Deck Real-Human TPS-Warped & Ergonomic-Calibrated Swipe Benchmark (`sd_swipe_bench_v1`)

Reproducible 4-track swipe trajectory benchmark suite mapping real-human mobile swipe logs onto the native SteamOS Gamepad Mode On-Screen Keyboard (`1280x800`, `key_unit = 60.5729 px`) via an exact 26-key 2D Thin-Plate Spline (TPS) diffeomorphism, Fitts's Law cross-screen temporal scaling, wide-screen ergonomic biomechanical calibration, and $C^1$ raised-cosine real-human substroke splicing.

All raw datasets and generated `.jsonl` files live under `.gitignore`- and `.packageignore`-excluded `dist-runtime/benchmarks/` so both git history and the Decky runtime archive stay clean and zero-binary.

## 1. Four Benchmark Tracks

| Track | File | Samples | Source & Independence | Purpose |
| :--- | :--- | :---: | :--- | :--- |
| **Track 1** | `en_hws_real_500.jsonl` | `500` words (`1,500` traces across 3 regimes) | **How We Swipe** (Leiva et al., ACM MobileHCI 2021, `osf.io/sj67f`) — **100% unseen** in `SwipeCtcTcnNet` training | Cross-dataset generalization across `short` (`3-4`), `medium` (`5-7`), and `long` (`8-14`) words |
| **Track 2** | `en_futo_heldout_300.jsonl` | `300` words (`600` traces across 2 regimes) | **futo-org/swipe.futo.org** held-out `test.jsonl` (MIT License) | Standardized open-community held-out English regression baseline |
| **Track 3** | `zh_hws_spliced_200.jsonl` | `200` phrases (`600` traces across 3 regimes) | $C^1$-spliced from `13,202` real-human `How We Swipe` 2..4-letter substrokes (**`99.28%` real-human transition coverage**) | Non-saturated multi-syllable Mandarin Pinyin + `librime` `rime_ice` (`games_acg`, `steam_chat`, `daily_dialogue`, `phonetic_tech` including strict `nu != nv` and `lu != lv` pairs) |
| **Track 4** | `zh_sd_hardware_golden_24.jsonl` | `24` real device traces (`14` clean + `10` sloppy) | Recorded directly on physical Steam Deck native OSK touchscreen (local-only, git-ignored) | Ground-truth physical hardware regression gate |

## 2. Mathematical Pipeline (`tps_warp.py`)

1. **Exact 26-Key 2D Thin-Plate Spline (TPS) Diffeomorphism**:
   - Solves the $29 \times 29$ radial basis system $\Phi(x, y) = a_0 + a_1 x + a_2 y + \sum_{i=1}^{26} w_i r_i^2 \ln(r_i^2)$ in pure Python stdlib so every source key center $k_i^{\text{src}}$ maps onto its exact Steam Deck OSK pixel center $k_i^{\text{SD}}$ (`< 1e-9 px` anchor residual, $\det J_\Phi > 0$ everywhere).
   - Explicitly corrects the non-affine **Row-2 (`Z..M`) stagger shift**: standard mobile QWERTY offsets `Z` by `+1.50` key-widths right of `Q`, whereas Steam Deck's native OSK offsets `Z` by only `+0.983` key-widths (`0.517` keys further left).
2. **Fitts's Law Cross-Screen Temporal Scaling**:
   - Scales inter-frame intervals by $\Delta t' = \Delta t \cdot \left[1 + \alpha \ln\left(1 + 2.5 \frac{\Delta d}{u_{\text{SD}}}\right)\right]$ ($\alpha = 0.14$) to reflect wider thumb/finger sweeps across a 7-inch handheld keyboard (`~154 mm` vs `~60 mm` phone width).
3. **Three Wide-Screen Ergonomic Regimes**:
   - `clean_tps`: Pure 26-key TPS + Fitts's Law temporal scaling.
   - `deck_natural`: Handheld wide-screen natural reach (`0.86..0.93x` outer-column reach attenuation + `±0.11`-key posture drift + `10..16%` Gaussian-bell inward corner relaxation).
   - `deck_extreme`: Fast wide-screen multi-key error stress regime (`0.72..0.80x` span compression around stroke centroid + `±0.20`-key shift + `24..36%` inward corner shortcutting across turning peaks).
4. **Real-Human Substroke $C^1$ Kinematic Splicer**:
   - Aligns `16,022` real-human `How We Swipe` strokes to Steam Deck key centers via monotone dynamic programming (`<= 0.92` key-widths anchor tolerance), extracts `4-gram -> 3-gram -> 2-gram` human sub-trajectories, and stitches Mandarin Pinyin sequences using raised-cosine endpoint offset decay $w(k) = \frac{1}{2}\left(1 + \cos\frac{\pi k}{L}\right)$ so position and velocity remain continuous without artificial spline synthetic smoothness.

## 3. Usage

```bash
# 1. Build all 4 benchmark tracks into dist-runtime/benchmarks/sd_swipe_bench_v1/
python3 scripts/bench-swipe/build_benchmark.py

# 2. Run Scheme D (tcn-ctc-d-v3) + librime rime_ice evaluation (add --compare-kinematic for Scheme C baseline)
python3 scripts/bench-swipe/run_benchmark.py --compare-kinematic
```

## 4. Baseline Leaderboard (`tcn-ctc-d-v3` vs `kinematic`)

| Track & Regime | `ctc_v3` Top-1 / Slot-1 | `ctc_v3` Page-0 (Top-5) | `ctc_v3` Avg Latency | `kinematic` Top-1 / Slot-1 | `kinematic` Page-0 (Top-5) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Track 1: EN How-We-Swipe 500 (`clean_tps`)** | **90.2%** | **97.8%** | `3.9 ms` | 79.2% | 84.4% |
| **Track 1: EN How-We-Swipe 500 (`deck_natural`)** | **88.0%** | **97.0%** | `3.3 ms` | 71.6% | 81.0% |
| **Track 1: EN How-We-Swipe 500 (`deck_extreme`)** | **78.2%** | **92.8%** | `2.8 ms` | 32.8% | 45.4% |
| **Track 2: EN FUTO Held-out 300 (`clean_tps`)** | **96.3%** | **99.7%** | `2.8 ms` | 87.7% | 93.0% |
| **Track 2: EN FUTO Held-out 300 (`deck_natural`)** | **94.3%** | **98.7%** | `2.4 ms` | 74.3% | 83.7% |
| **Track 3: ZH Human-Spliced 200 (`clean_tps`)** | **50.0%** | **55.5%** | `18.2 ms` | 19.5% | 22.5% |
| **Track 3: ZH Human-Spliced 200 (`deck_natural`)** | **47.0%** | **51.0%** | `21.2 ms` | 9.5% | 11.0% |
| **Track 3: ZH Human-Spliced 200 (`deck_extreme`)** | **32.0%** | **36.0%** | `27.9 ms` | 1.0% | 1.0% |
| **Track 4: ZH SD Hardware Golden 24 (`real_device`)** | **83.3%** | **100.0%** | `13.9 ms` | 33.3% | 50.0% |
