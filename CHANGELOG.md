# Changelog / 更新记录

> Follow SemVer (`0.x.0` for new feature modules or major UI changes; `0.x.y` for fixes, performance improvements, and polish). Changelog entries and release notes use English first, followed by Chinese, grouped under `#### ✨ Added` / `#### 🔄 Changed` / `#### 🔨 Fixed` / `#### 🗑️ Removed` (`#### ✨ 新增` / `#### 🔄 调整` / `#### 🔨 修复` / `#### 🗑️ 移除`, omitting empty groups).
>
> 遵循语义化版本规范（新功能模块或大改版升 `0.x.0`，修复、性能优化与体验打磨升 `0.x.y`）。更新记录和 Release 说明均为英文在前、中文在后，并按 `#### ✨ Added` / `#### 🔄 Changed` / `#### 🔨 Fixed` / `#### 🗑️ Removed`（对应 `#### ✨ 新增` / `#### 🔄 调整` / `#### 🔨 修复` / `#### 🗑️ 移除`，无内容分组省略）归类。

## 0.0.2 — 2026-12-31

### English

#### ✨ Added
- **Resumable Download Pause, Continue & Clean Cancel Controls**: Replaced locked single-state download buttons across **Voice Dictation**, **Input Engine**, **Swipe Input**, **Shuangpin**, and **Quick Access** with live **Pause / Resume** and **Cancel** controls—preserving verified HTTP `206` `.part` progress in download cache for Range-resumable bundles and release archives (`voice-zh-offline`, `rime-wanxiang-gram`, `swipe-ctc-encoder`, `swipe-en-lexicon`, `librime`, `rime-ice`, and release dictionary add-ons), omitting **Pause** on non-resumable dynamic git-archive streams (`rime-wanxiang`, `rime-frost`, and branch updates), and purging all partial cache, staging trees, and half-initialized bootstrap runtime files on **Cancel**.
- **Anonymous Cloud Diagnostic Device Clustering**: Added a lazily generated `0600` local random upload token header (`X-KB-Diag-Token`, excluded from exported JSON reports and resettable by clearing plugin data) so repeat cloud diagnostic uploads from the same installation can be grouped without collecting hardware serials or IP addresses.

#### 🔄 Changed
- **Lazy-on-Demand Swipe Phrase-Graph Cache & Automatic 50 MB Reclamation**: Stopped pre-building `pinyin-ptrie-v5.bin` and `rime-embedded-en-v1.json` (`~50 MB`) on daemon startup or Rime deployment while **Swipe Input** is disabled; compiled and `mmap`-loaded the phrase graph strictly on demand when **Swipe Input** is enabled, and automatically unmapped and deleted the compiled cache files whenever **Swipe Input** is turned off.
- **Streamlined Feature Card Badges**: Removed redundant SPDX license pills and repeated license clauses from **Input Engine** and **Swipe Input** feature cards so daily settings stay clean, keeping full license metadata, upstream links, and offline license texts centralized in **Settings → View Open-Source Licenses**.
- **Categorized Bilingual Release Notes**: Restructured changelog entries, GitHub Release notes, and in-app update summaries under `Added`, `Changed`, `Fixed`, and `Removed` sections with concise feature titles.

#### 🔨 Fixed
- **One-Click Lexicon Engine Initialization & Instant Task Feedback**: Blocked live user data directories under `~/.local/share` from auto-binding leftover sibling `keyboard-buddy-local-cdn` test directories without explicit opt-in, added automatic fallback to verified public CDN mirrors when a local simulated archive fails SHA-256 verification, extended post-restart `ibus-gamescope` engine-restore polling across cold registry rebuilds, and surfaced immediate download progress plus backend task error banners across Quick Access and full-page settings.
- **Atomic Rime Enable Deployment & Swipe Dependency Cascade Reclamation**: Committed `activeRepoId`, `activeSchema`, and `enabled: true` atomically only after `rime_deployer` completes (with snapshot isolation and rollback on failure) so concurrent `350ms` UI polls never flash a premature **Disabled** badge or unmount the bootstrap progress bar mid-build, aligned **Download & Enable** / **Activate** actions to always enable the engine on completion, and reset `swipeEnabled` to `false` while purging the `~50 MB` Mandarin phrase-graph cache whenever Swipe's underlying lexicon dependencies are disabled or removed so re-enabling a lexicon starts cleanly with Swipe off.
- **Zero-Traffic Remote Validator Pre-Check for Rime Repository Updates**: Recorded upstream HTTP `ETag` / `Last-Modified` validators in `repos-installed.json` across schema packs (`rime-ice`, `rime-wanxiang`, `rime-frost`) and network dictionary add-ons so clicking **Update** performs a `0 B` `HTTP HEAD` pre-check before streaming `15–38 MB` archives when local files already match, while extending **Up to date** badge visibility to `12s`.
- **Explicit Empty-State Storage Cleanup Controls & Paused Cache Sync**: Kept **Clear Download Cache** and **Clear Debug Traces** buttons visible in a disabled `(Empty)` state on **Settings → Local Storage & Feature Uninstaller** when `0 B` is present, refreshed storage metrics automatically on download pause/cancel transitions, and reset paused download state cleanly when `cache/` is cleared manually.
- **Bounded Scrollable Markdown Release Notes in Plugin Updater**: Replaced the unclipped plain-text `kb-code-reader` block in **Settings → Plugin Self-Update** with a bounded (`max-height: 188px`, `overflow-y: auto`), touch- and gamepad-scrollable Markdown release-notes viewer supporting category headings, bullet lists, bold titles, and inline code chips without overflowing adjacent cards.
- **Clean Zero-Phrase Personal Phrase Initialization**: Stopped copying upstream `rime-ice` author demo entries (`custom_phrase.txt`) into user data on initial Rime workspace assembly so fresh installations start with `0` personal phrases while continuing to preserve user-saved phrases across updates and reinstalls.
- **Adaptive Network Download Rescue Scroll Height**: Removed the static `420px` bottom scroll padding when expanding **Settings → Network Download Rescue** so the panel opens at its natural content height, reserving dynamic viewport-measured clearance only while the custom mirror URL input is focused and collapsing immediately on blur.

### 中文

#### ✨ 新增
- **大体积资源断点续传暂停、继续与无残留取消控制**：将 **语音转写**、**输入引擎**、**滑动输入**、**双拼输入** 与 **快捷面板** 中下载期间锁死的单按钮替换为 **暂停 / 继续** 与 **取消** 操作——对支持 HTTP `206` 范围续传的资源包与静态发行归档（本地离线语音包、万象 LTS 语言模型、神经滑行编码器、英文滑行词库、`librime` 运行时、雾凇拼音及发行版扩展词典）自动保留已落盘分片并支持断点续传，对不支持断点续传的动态分支归档流（万象拼音、白霜拼音及在线分支更新）仅提供 **取消** 按钮，并在取消时彻底清理半成品分片、暂存目录及未完成引导的半态运行时。
- **云端诊断包匿名实例聚类**：在主动执行一键上传诊断包时惰性生成 `0600` 权限的本地纯随机请求头令牌（`X-KB-Diag-Token`，不写入诊断 JSON 正文、不采集任何硬件序列号或 IP，清空插件数据即重置），支持服务端通过单向密钥哈希将同一设备的多次诊断上传自动归并排障。

#### 🔄 调整
- **滑行词图缓存按需生成与关闭自动回收（~50 MB）**：取消在未开启 **滑动输入** 时随守护进程启动或 Rime 部署提前预编译 `pinyin-ptrie-v5.bin` 与 `rime-embedded-en-v1.json` 的预热行为，改为仅在开启 **滑动输入** 时按需构建并映射词图，关闭 **滑动输入** 时自动解除内存映射并清理约 `50 MB` 编译缓存文件。
- **精简功能卡片协议标签展示**：移除 **输入引擎** 与 **滑动输入** 业务卡片上的冗余开源协议胶囊与简介内的重复协议字眼，将完整许可证标识、上游链接与离线协议全文统一收拢于 **设置 → 查看开源许可** 专页。
- **分类结构化双语版本说明**：统一按 `新增`、`调整`、`修复`、`移除` 四类分组编排更新日志、GitHub Release 页面与应用内更新摘要，提炼简明功能标题。

#### 🔨 修复
- **一键初始化词库引擎容错回退与即时进度反馈**：禁止 `~/.local/share` 生产数据目录自动误绑同级残留的 `keyboard-buddy-local-cdn` 本地测试源，在本地模拟包 SHA-256 校验不一致时自动回退至公共多源 CDN 下载，放宽 `ibus-gamescope` 冷重建组件注册表后的引擎恢复等待窗口，并在快捷面板与全屏管理页补齐点击即显的下载进度反馈及后台任务错误横幅提示。
- **Rime 编译部署事务快照隔离与滑行依赖卸载联动重置**：将主方案引导、**下载并启用** 与 **切换启用** 改为在 `rime_deployer` 编译通过后单次原子提交 `activeRepoId` 与 `enabled: true`（失败自动回滚），消除 `11–13` 秒编译窗口内并发轮询提前卸载进度卡片并闪现 **已停用** 的撕裂状态；当滑行依赖的 Rime 词库或英文滑行包被停用或删除时，同步清理约 `50 MB` 中文词图缓存并将 `swipeEnabled` 落回关闭态，避免后续重装词库时滑行功能幽灵自启。
- **Rime 词库与扩展词典零流量远端版本预检**：在 `repos-installed.json` 中持久化上游 HTTP `ETag` / `Last-Modified` 校验指纹，点击雾凇、万象、白霜拼音或在线扩展词典 **更新** 时先发起 `0 B` 流量 `HTTP HEAD` 版本预检，远端未变更且本地目录哈希一致时直接秒级短路跳过 `15–38 MB` 整包拉取与重部署，并将 **已是最新** 状态驻留提示延长至 `12` 秒。
- **存储管理空态清理按钮常驻展示与暂停分片联动清理**：在 **设置 → 本地存储与功能卸载管理** 中将 `0 B` 空态下的 **清安装包缓存（无需清理）** 与 **清调试轨迹（无需清理）** 保持禁用态常驻显示，下载任务暂停或取消时自动刷新存储面板分片占用，并在手动清理安装包缓存时联动重置已暂停下载任务状态。
- **插件更新面板 Markdown 渲染与独立滚动容器修复**：将 **设置 → 插件版本更新** 中未设置纵向裁剪的纯文本区块替换为带 `max-height: 188px`、`overflow-y: auto` 及触屏与手柄方向键滚动支持的 Markdown 版本说明视图，完整渲染分类小标题、列表项、加粗标题与行内代码标签，消除长更新说明穿透下方卡片与按钮的布局溢出问题。
- **新装默认初始化零条个人短语**：首次组装 Rime 工作区时不再将上游方案仓库自带的个人偏好示例 `custom_phrase.txt` 拷入用户目录，改为直接生成仅含表头的空白个人短语文件，确保新装初始状态为 `0` 条短语，同时继续在更新与重装时完整保留用户自建短语。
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
