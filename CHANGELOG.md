# Changelog

## 0.1.0 (2026-12-21)

### English

- Added a self-contained librime runtime manifest with SHA-256 verification.
- Added dual-engine user-space IBus integration (`pinyin` + `xkb:us::eng`), Rime repository management and custom phrases.
- Added touchscreen zero-trigger swipe detection and Scheme B dual-trackpad press-drag swiping (hover to aim, press pad/L2/R2 to glide across both halves while preserving native trackpad press candidate selection and single-key taps), with Route 2 unified 900ms delayed native top-bar popups across all 26 `[a-z]` keys (`[ # | D | d ]`, accents, secondary symbols) plus vertical-pull trackpad breakout (`|ΔrawY| >= 0.42`), off-bar touch glide breakout, and in-place `Row_IME` resize survival (`Unregister` subscription cleanup).
- Unified Chinese and English swipe output onto Steam's native 5-slot `Row_IME` pre-selection bar without blind `Backspace` loops, and added seamless English word swiping directly on the Chinese keyboard.
- Reinforced the C-scheme 2-cursor decoder with Rime phrase Pinyin skeleton Tries (including automatic subword-cohesion Pinyin inference for unannotated `tencent.dict.yaml` 2–4 character phrases such as 4-syllable titles), dynamic long-phrase spatial ceilings, live on-press OSK floating-Y geometry sync, homophone-neutral Rime cohesion reranking, J-hook trimming, Huber-anisotropic Gaussians, and a SHARK2 direction-cosine shape channel, and shipped the opt-in Scheme D zero-framework AVX2 C11 neural TCN-CTC acoustic encoder + full-dictionary Syllable-Factorized Phrase-Trie (`P-Trie`) & dense 413x413 Bigram beam decoder bundle (`swipe-ctc-encoder`, trained from scratch on `futo-org/swipe.futo.org`, indexing 100% of 2–6 syllable Rime dictionary entries with `KBPT` binary disk cache wide-screen multi-key corner-undershoot/shrinkage/OU-drift neural training with sharp-proximity dropout, dual-pass SHARK2 radial centroid expansion, and P-Trie-constrained collinear/nasal-coda, medial-glide elision, top-row U-I-O metathesis, and 1-key QWERTY neighbor tolerance while preserving strict `u != v` separation).
- Added an opt-in local swipe fine-tuning trace recorder (`swipe-traces-v1.jsonl`, 256 KiB long-trace IPC channel, unmatched negative-sample persistence, off by default, 5,000-record cap, automatic password/hidden-field circuit breaker, and native `Row_IME` accepted-word & post-commit backspace label backfill).
- Added an opt-in English lexicon bundle manager, Decky quick access panel, full-page manager, deterministic packaging and CI gates.

### 中文

- 新增自包含 librime 运行时清单与 SHA-256 校验。
- 新增用户态双引擎 IBus 集成（`pinyin` + `xkb:us::eng`）、Rime 词库管理和个人短语。
- 新增触屏免触发键点滑分流与双触控板 B 方案按压滑行（轻触悬停预瞄、按压微动或软扣 L2/R2 跨双板协同落笔，100% 保留双板原生按下选词与单键敲击），并实现路线 2 长按上方横条与滑行共存机制（全语种 26 键统一延迟至 900ms 弹出原生满血锁框横条如 `[ # | D | d ]`，0~899ms 内零弹窗任意方向起滑，按满 900ms 弹窗后支持双板纵向破框 `|ΔrawY| >= 0.42` 与触屏滑出横条无缝转入滑行，并修复 `Row_IME` 候选栏伸缩时的原位几何更新与 `Unregister` 句柄清理）。
- 统一中英文滑行至 Steam 原生顶部 5 格 `Row_IME` 候选栏预选模式（彻底规避无 `SurroundingText` 盲发退格误删风险），并支持中文键盘下免切语言直接并排滑出英文词。
- 大幅补强双游标 C 方案解码容错（Rime 真实词组拼音骨架前缀树 + 无拼音列常用多字词自动注音入树、长词动态空间上限与重采样扩容、起笔实时校准浮动键盘 `Y` 轴坐标、去同音词数量偏置的 Rime 构词凝聚度重排、首尾去钩裁剪、Huber 各向异性高斯与 SHARK2 方向余弦形状通道），并上线可选 D 方案零框架依赖 AVX2 C11 神经 TCN-CTC 声学编码器与全量词库音节前缀树（`P-Trie`）/稠密 413x413 二元语法束搜索扩展包（`swipe-ctc-encoder`，基于 MIT 开源 `futo-org/swipe.futo.org` 真实人类滑行轨迹从零训练，全量索引 Rime 2~6 音节词条并支持 `KBPT` 二进制缓存秒开宽屏掌机跨多键折角欠冲/尺度收缩/姿态漂移增强与锐高斯近邻通道随机失活训练、双路 SHARK2 质心径向弹性膨胀补偿，以及严格保持 `u != v` 分离的词库约束共线/前后鼻音/介音吞音/顶行 `U-I-O` 换位与单键邻键弹性编辑弧容错）。
- 新增默认关闭的本地滑行微调样本录制器（`swipe-traces-v1.jsonl`，扩容 256 KiB 长轨迹 IPC 通道并支持未命中负样本落盘、保留双板 B 方案分段 `seg`、原生 `Row_IME` 选词与退格负样本自动回填、密码/隐藏输入框双重自动熔断与 5,000 条上限保护）。
- 新增可选英文词库包管理器、Decky 快捷面板、全屏管理页、确定性双包构建与发布门禁。
