# Changelog / 更新记录

> Follow SemVer (`0.x.0` for new feature modules or major UI changes; `0.x.y` for fixes, performance improvements, and polish). Changelog entries and release notes use English first, followed by Chinese, grouped under `#### ✨ Added` / `#### 🔄 Changed` / `#### 🔨 Fixed` / `#### 🗑️ Removed` (`#### ✨ 新增` / `#### 🔄 调整` / `#### 🔨 修复` / `#### 🗑️ 移除`, omitting empty groups).
>
> 遵循语义化版本规范（新功能模块或大改版升 `0.x.0`，修复、性能优化与体验打磨升 `0.x.y`）。更新记录和 Release 说明均为英文在前、中文在后，并按 `#### ✨ Added` / `#### 🔄 Changed` / `#### 🔨 Fixed` / `#### 🗑️ Removed`（对应 `#### ✨ 新增` / `#### 🔄 调整` / `#### 🔨 修复` / `#### 🗑️ 移除`，无内容分组省略）归类。

## 0.0.2 — 2026-12-30

### English

#### 🔄 Changed
- **Categorized Bilingual Release Notes**: Restructured changelog entries, GitHub Release notes, and in-app update summaries under `Added`, `Changed`, `Fixed`, and `Removed` sections with concise feature titles.

#### 🔨 Fixed
- **One-Click Lexicon Engine Initialization & Instant Task Feedback**: Blocked live user data directories under `~/.local/share` from auto-binding leftover sibling `keyboard-buddy-local-cdn` test directories without explicit opt-in, added automatic fallback to verified public CDN mirrors when a local simulated archive fails SHA-256 verification, and surfaced immediate download progress plus backend task error banners across Quick Access and full-page settings.
- **Adaptive Network Download Rescue Scroll Height**: Removed the static `420px` bottom scroll padding when expanding **Settings → Network Download Rescue** so the panel opens at its natural content height, reserving dynamic viewport-measured clearance only while the custom mirror URL input is focused and collapsing immediately on blur.

### 中文

#### 🔄 调整
- **分类结构化双语版本说明**：统一按 `新增`、`调整`、`修复`、`移除` 四类分组编排更新日志、GitHub Release 页面与应用内更新摘要，提炼简明功能标题。

#### 🔨 修复
- **一键初始化词库引擎容错回退与即时进度反馈**：禁止 `~/.local/share` 生产数据目录自动误绑同级残留的 `keyboard-buddy-local-cdn` 本地测试源，在本地模拟包 SHA-256 校验不一致时自动回退至公共多源 CDN 下载，并在快捷面板与全屏管理页补齐点击即显的下载进度反馈及后台任务错误横幅提示。
- **网络下载救援面板自适应滚动高度**：移除展开 **设置 → 网络下载救援** 时固定撑开的 `420px` 底部空白滚动区，常规展开保持卡片自然高度，仅在聚焦自定义镜像输入框呼出虚拟键盘时按实际可视区差值动态留出抬升空间并在失焦后立即收起。

## 0.0.1 — 2026-12-30

### English

#### ✨ Added
- **Portable Rust Native IBus Core & Stock Keyboard Fail-Safe Guard**: Consolidated the user-space dual-engine IBus daemon (`pinyin` + `xkb:us::eng`), `librime` dynamic FFI, `mmap` Syllable-Factorized Phrase-Trie (`pinyin-ptrie-v5.bin`), swipe decoder, and read-only Neptune `hidraw` soft-trigger listener into a single `GLIBC_2.29` Rust native binary (`bin/keyboard-buddy-core`) paired with a thin Decky Python host and an `execv` stock-engine fallback guard.
- **Rime Lexicon Management, 4-Scheme Shuangpin & 5 Handheld Dictionary Add-Ons**: Added one-click core engine setup, direct-upstream Rime Ice / Wanxiang / Frost schema packs with optional Wanxiang LTS 3-gram language model (`rime-wanxiang-gram`), `~35 ms` in-memory hot-switching across 4 Shuangpin schemes (Flypy, Ziranma, Microsoft, Sogou) with interactive guided drills, custom user phrases, and 5 unified Steam Deck / gaming / community dictionary add-ons.
- **Touch & Dual-Trackpad Glide Typing with Neural TCN-CTC Decoder**: Added zero-trigger touchscreen swiping, Scheme B dual-trackpad press-drag swiping with 900ms delayed native long-press popups, bilingual Chinese/English pre-selection on Steam's native `Row_IME` bar, dual-tier `5 / 30` candidate paging, an opt-in AVX2 neural TCN-CTC encoder bundle (`swipe-ctc-encoder`), an English 10k swipe lexicon bundle, and an opt-in local trace recorder with password-field circuit breaking.
- **Undocked Floating Keyboard, Compact 10-Column Layout & Appearance Studio**: Added native modal floating keyboard mode with Steam Store / Workshop `BrowserView` stacking and passive-focus guards, 6-anchor snap and free drag bar, a 10-column ergonomic `phone-compact` layout with disjoint 2-page `76`-symbol panels (`?123` / `#+=`), custom `Blob` wallpapers, frosted glass and keycap geometry controls, and an interactive `16:10` Appearance Studio stage.
- **Low-Memory Offline & Online Voice Dictation with Glimm Waveform**: Added an opt-in 5-stage CPU offline Chinese/English dictation pipeline (`voice-zh-offline-v2`, `~23 MB` peak anonymous RAM with deterministic per-stage release), OpenAI-compatible and ElevenLabs online ASR providers, and an under-key `<canvas>` acoustic border waveform.
- **LAN Phone QR Companion Typing & Spacebar Caret Scrubbing**: Added local-network QR phone companion typing and clipboard pasting (`lan_input.rs`) alongside hold-and-slide Spacebar cursor movement.
- **Ed25519 Multi-CDN Self-Updater, Storage Manager & One-Click Diagnostic Upload**: Added an RFC 8032 Ed25519-verified multi-CDN OTA plugin updater with Decky native installer handoff, categorized storage breakdown and cache cleanup, and zero-input-content privacy-whitelisted diagnostics supporting one-click `KB-XXXX-XXXX` cloud upload and 10-minute LAN QR phone download.

### 中文

#### ✨ 新增
- **便携 Rust 原生 IBus 核心与系统键盘防坏机守卫**：将用户态双引擎 IBus 守护进程（`pinyin` + `xkb:us::eng`）、`librime` 动态 FFI、`mmap` 零私有脏内存音节前缀树（`pinyin-ptrie-v5.bin`）、滑行解码器与 Neptune `hidraw` 只读半扣扳机监听统一收拢为单一 `GLIBC_2.29` 便携 Rust 原生核心（`bin/keyboard-buddy-core`）与极薄 Python 转发宿主，并内置 `execv` 原生引擎异常熔断回退守卫。
- **Rime 词库引擎、四方案零等待双拼与五类掌机增强词库**：支持一键初始化核心词库引擎，直连上游官方源拉取雾凇、万象、白霜拼音及可选万象 LTS 3-Gram 语言模型（`rime-wanxiang-gram`），内置小鹤、自然码、微软、搜狗四套双拼 `~35 ms` 内存级秒切与 26 键追光练习舞台、个人自定义短语，以及打通全拼/双拼/滑行/语音的 5 类掌机与社区开源增强词典。
- **触屏与双触控板滑行输入及神经 TCN-CTC 解码扩展**：支持触屏起滑、双触控板按压跨板协同滑行与 900ms 原生长按选符横条共存、Steam 原生顶部候选栏中英并排预选、收起 5 词与展开 30 词双层翻页面板，并提供可选配的零框架 AVX2 神经 TCN-CTC 编码器包（`swipe-ctc-encoder`）、1 万词英文滑行词库包及带密码框自动熔断的本地微调轨迹录制器。
- **原生无边框悬浮键盘、10 列紧凑布局与外观工作台**：接管 `VirtualKeyboardManager` 原生模态分支并配备商店/创意工坊图层透传与免抢焦点守卫，支持 6 锚点吸附与胶囊条自由拖拽、窄版 10 列人体工学紧凑布局与双页 76 符无重叠符号面板（`?123` / `#+=`）、自定义背景壁纸、毛玻璃与键帽圆角键缝无损调节，以及 `16:10` 实时交互外观工作台。
- **低内存离线与在线双模语音听写及键缝声波导光**：提供按需选装的五阶段本地 CPU 离线中英混合听写包（`voice-zh-offline-v2`，峰值匿名内存仅 `~23 MB` 且逐级即时释放）与 OpenAI 兼容 / ElevenLabs 在线语音转写，并联动键缝 `<canvas>` 声波导光层。
- **局域网手机扫码协同输入与长按空格光标搓动**：支持手机局域网扫码实时协同打字与剪贴板发送，以及长按空格键左右滑动精准移动文本光标。
- **Ed25519 多源验签自更新、分类存储管理与一键脱敏诊断上传**：内置 RFC 8032 Ed25519 离线验签多源 CDN 自更新与 Decky 原生安装器本地回环移交、分类存储空间统计与安全清理，以及严格零输入内容白名单隐私诊断包（支持一键上传生成 `KB-XXXX-XXXX` 诊断短码与 10 分钟局域网手机扫码提取）。
