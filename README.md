<h1 align="center">Keyboard Buddy</h1>

<p align="center">
  面向 Steam Deck 原生虚拟键盘的全模态中文输入增强插件（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）：用户态 Rime 全拼与四套双拼、双触控板 / 触屏神经滑行、五阶段子进程隔离离线语音与在线 ASR、悬浮 / 十列精简外观工作台及手机扫码输入与调参。
</p>

<p align="center">
  <a href="./docs/readme/README.en.md">English</a> · <a href="./docs/readme/README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="#features">核心功能</a> · <a href="#assets">按需资产与分发</a> · <a href="#install">安装与升级</a> · <a href="#build">构建与测试</a> · <a href="#license">开源许可</a> · <a href="./CHANGELOG.md">更新记录</a>
</p>

<p align="center">
  <img src="./docs/qam-zh-CN.jpg" alt="Keyboard Buddy 快捷菜单" width="412">
</p>
<p align="center">
  <img src="./docs/shuangpin-zh-CN.jpg" alt="26 键双拼助记与双层候选舞台" width="49%">
  <img src="./docs/voice-zh-CN.jpg" alt="五阶段本地离线语音与声波舞台" width="49%">
</p>

<h2 id="features">核心功能</h2>

- **用户态 Rime 输入引擎、6 类掌机增强词库与可选 3-Gram 语法模型**：零系统分区改动（`flags: []` 非 root 运行，首行 `execv` 原生引擎防坏机回退守卫），一键部署雾凇、万象或白霜拼音并可选装**万象 LTS 3-Gram 整句语言模型**；内置**日常流行热词**、**Steam Deck 掌机与游戏硬核术语**、**本机与存储卡 Steam 游戏库离线提取器（VDF v42）**、**中文网络流行语**、**萌娘百科**与**维基词典**，支持国内镜像 / 海外直连自动识别与 10 秒跨区回退，一次更新同步作用于全拼、双拼、滑行与语音纠错。
- **四套双拼毫秒级热切与 26 键交互练字舞台**：零额外下载复用已装主词库与 3-Gram 语法模型，同库预编译小鹤、自然码、微软、搜狗四套双拼（切换耗时 `~35 ms`，紧凑 26 键自动兼容 `Y → ing`），支持键帽双层声韵助记及内置追光跟打/连划试打舞台。
- **双触控板 / 软扣扳机 / 触屏神经滑行输入**：支持触屏零触发起滑、双触控板悬停预瞄 + 按压或半扣 `L2/R2` 跨板连划，搭载零框架依赖 AVX2 C11 `TCN-CTC` 轨迹编码器与 `mmap` 零私有脏内存音节词图（`pinyin-ptrie-v5.bin`），中英文同盘免切直滑并统一走原生顶部 `Row_IME` 候选栏。
- **本地五阶段子进程隔离离线语音 + 在线 ASR + 键缝声波导光**：
  - **本地离线工作流**：独立 `--voice-worker` 子进程运行 `FireRedVAD（静音谷切分支持 60s 长语音分段）→ Paraformer-zh INT8（.ort 只读零拷贝映射）→ 英文拼写与动态专名还原 → MIT 词表 + INT8 BERT 同音消歧（含动态词库覆盖层）→ FireRedPunc 标点恢复`，配合六元组窗口焦点一致性守卫防止延迟串窗上屏；平时 `0%` CPU / `0 MB` 常驻内存，识别期间峰值匿名内存仅 `~23 MB`、整机 CPU `~12.4%`，出字后子进程退出由内核完整回收内存。
  - **在线服务方案**：支持 OpenAI 兼容协议与 ElevenLabs Scribe 协议，自动附带个人短语与热词 `prompt`。
- **悬浮 / 十列精简键盘外观工作台、双层候选翻页与空格移光标**：接管原生模态分支并兼容商店/创意工坊 `BrowserView` 焦点透传，支持 `44%–100%` 流体宽度、`30–54px` 原生键高、6 锚点吸附拖拽与双下角拖拽无损缩放、双页 76 符无重叠精简符号面板（`?123` / `#+=`）、收起 5 词 `L1/R1` 步进与展开 30 词多行滚动候选抽屉（真实键盘与三大交互舞台同步）、自定义壁纸毛玻璃及长按空格全键盘光标搓动。
- **手机扫码输入与远程调参、Ed25519 验签更新、联动资产卸载与隐私诊断**：支持手机扫码实时打字/粘贴、二维光标触控盘与远程键盘实时调参；内置多源 Ed25519 签名校验更新、带 `1 GiB` 磁盘余量保护与保留 `custom_phrase.txt` 的联动式功能/资产卸载与分类缓存清理，以及**零击键、零候选、零短语、零语音、零密钥、零设备序列号**的白名单诊断包导出与手机扫码反馈微页。

<h2 id="assets">按需资产与五层分发边界</h2>

主插件安装包仅 **`~1.8 MB`**（`1.72 MiB`，零捆绑大型 `.so` 或模型权重），所有扩展能力均按需选装并校验 SHA-256：

| 层级 | 组件 | 体积 | 获取方式 |
| :--- | :--- | :--- | :--- |
| 插件主包 | 前端 + Python 薄宿主 + `keyboard-buddy-core` (`GLIBC_2.29`) | `~1.8 MB` | GitHub Release / 内置 Ed25519 多源验签更新 |
| 核心运行时与滑行包 | `librime 1.19.0`、`TCN-CTC` 编码器、英文滑行表 | `77 KiB – 4.5 MiB` | 多源边缘 CDN（`jsDelivr` / Cloudflare R2 / Release / 镜像救援） |
| 主词库与 6 类增强词库 | 雾凇 / 万象 / 白霜主词库，以及流行热词、掌机硬核术语、本机 Steam 库、网络流行语、萌娘、维基词典 | `9 KB – 38 MB` | 均直连上游开源实时源（雾凇国内走南大镜像 `mirror.nju.edu.cn`，万象国内走腾讯 `cnb.cool`，其余直连 GitHub 兼容镜像前缀或本机离线扫描提取） |
| 中文 3-Gram 语法模型 | 万象 LTS 上下文整句语言模型（`rime-wanxiang-gram`） | `366 MiB` | 直连上游国内 `cnb.cool` / GitHub LTS Release 按需拉取与 0 流量摘要比对在线更新 |
| 本地离线语音大包 | 五阶段 `.ort` + INT8 BERT 离线工作流（`voice-zh-offline-v2`） | 压缩 `384 MiB`（落盘 `466 MiB`） | HuggingFace（国内优先走 `hf-mirror.com`）+ GitHub Release 按需拉取 |

<h2 id="install">安装与升级</h2>

需先安装 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)。

1. 前往 [最新 Release](https://github.com/ZacharyQin/keyboard-buddy/releases/latest) 下载 **`keyboard-buddy-<version>.zip`**（**切勿**选择 `-sources.zip` 或 `Source code`）。
2. 在 **Decky 设置 → 通用** 中开启**开发者模式**，进入 **开发者 → 从 ZIP 文件安装插件** 选中该 ZIP。
3. 后续版本可在 **Keyboard Buddy → 设置 → 插件版本与在线自更新** 中通过多源 CDN 完成 Ed25519 签名校验更新（宿主支持原生安装器移交时直接热更新；受限于 `flags: []` 非 root 权限无法直接覆盖插件目录时，自动将已验签 ZIP 保存至本地供开发者菜单覆盖安装）。用户词库、个人短语与配置保存在 `~/.local/share/keyboard-buddy/`，可在设置页查看分类空间占用、清理缓存或联动卸载单项资产包。

<h2 id="build">构建与测试</h2>

需要 Node.js 22、pnpm 9.15+、Python 3.12+、Rust `1.89.0`、`ziglang`（`requirements-build.txt`）及 `zstd`。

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

五层测试架构、覆盖率报告与确定性源码包重编验证详见 [TESTING.md](./TESTING.md)。

<h2 id="license">开源许可</h2>

插件代码采用 [BSD 3-Clause](./LICENSE)（Copyright © 2026 ZacharyQin）；内置独立单字拼音基表 `config/dicts/hanzi_pinyin_base.tsv` 源自中文维基词典，仅该独立 TSV 数据文件适用 [CC-BY-SA-4.0](./licenses/CC-BY-SA-4.0.txt)；第三方依赖与按需扩展包（含 `@decky/api` LGPL-2.1、`libdbus` AFL-2.1 及离线语音包内 FunASR `MODEL_LICENSE` v1.1 等）均各自适用其上游许可证。独立社区开源插件，与 Valve、SteamOS 或 Decky Loader 官方无关；插件内 **设置 → 查看开源许可** 提供分页离线第三方许可证全文阅读器与对应版本的完整重建源码归档（`raw/sources/keyboard-buddy-<version>-sources.zip`，内附 `third-party/decky-api/` 可重链接源码）。
