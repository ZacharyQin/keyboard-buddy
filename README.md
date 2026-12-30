<h1 align="center">Keyboard Buddy</h1>

<p align="center">
  Steam Deck 原生虚拟键盘中文与多模态输入增强插件（<a href="https://github.com/SteamDeckHomebrew/decky-loader">Decky Loader</a>）：Rime 全拼与双拼、双触控板与触屏滑行、离线 / 在线语音、悬浮精简键盘与手机扫码输入。
</p>

<p align="center">
  <a href="./docs/readme/README.en.md">English</a> · <a href="./docs/readme/README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="#features">核心功能</a> · <a href="#assets">按需资产</a> · <a href="#install">安装升级</a> · <a href="#license">开源许可</a> · <a href="./CHANGELOG.md">更新记录</a>
</p>

<p align="center">
  <img src="./docs/qam-zh-CN.jpg" alt="Keyboard Buddy 快捷菜单" width="412">
</p>
<p align="center">
  <img src="./docs/appearance-zh-CN.jpg" alt="悬浮与十列精简键盘外观工作台" width="49%">
  <img src="./docs/voice-zh-CN.jpg" alt="五阶段本地离线语音与声波舞台" width="49%">
</p>

<h2 id="features">核心功能</h2>

- **Rime 词库与整句增强**：非 root 用户态运行，一键部署雾凇、万象或白霜拼音，可选万象 3-Gram 整句模型与 5 类开源增强词库（掌机术语、本机 Steam 游戏名离线提取、网络流行语、萌娘、维基词典）。
- **四套双拼与练字舞台**：复用已装词库毫秒级切换小鹤、自然码、微软、搜狗双拼，支持键帽声韵助记与 26 键交互跟打 / 滑行舞台。
- **双触控板与触屏滑行**：支持触屏直滑、双触控板悬停预瞄 + 按压或半扣 `L2/R2` 跨板连划，可选神经滑行编码器与中英免切混滑。
- **离线与在线语音输入**：按需选装本地离线中文语音包（闲时零内存常驻，支持 60 秒长语音与键缝声波导光），或接入 OpenAI 兼容 / ElevenLabs 在线转写。
- **悬浮精简键盘与空格光标**：十列窄版布局、自由拖拽与双下角缩放、商店 / 工坊焦点穿透、双页符号面板、5 / 30 词双层候选翻页、自定义壁纸及长按空格搓动光标。
- **手机扫码与设置维护**：局域网手机扫码打字 / 粘贴、触控盘与远程键盘调参；内置签名校验更新、联动式资产卸载与零输入内容隐私诊断（支持 `KB-XXXX-XXXX` 一键上传与扫码取包）。

<h2 id="assets">按需资产</h2>

主安装包仅 **`~1.8 MB`**（`1.72 MiB`，不捆绑大型动态库或模型），扩展组件均按需下载并校验 SHA-256，支持国内镜像 / 海外直连自动回退：

| 层级 | 组件 | 体积 | 获取渠道 |
| :--- | :--- | :--- | :--- |
| 插件主包 | 前端 + Python 薄宿主 + `keyboard-buddy-core` (`GLIBC_2.29`) | `~1.8 MB` | GitHub Release / 内置 Ed25519 多源验签更新 |
| 运行时与滑行包 | `librime 1.19.0`、`TCN-CTC` 编码器、英文滑行词表 | `77 KiB – 4.5 MiB` | `jsDelivr` / `gh-pages` / Release / 镜像前缀 |
| 主词库与增强词典 | 雾凇 / 万象 / 白霜，及掌机术语、本机 Steam 库、流行语、萌娘、维基词典 | `9 KB – 38 MB` | 直连上游实时源（国内走南大 `mirror.nju.edu.cn` 与 `cnb.cool`）或本机离线提取 |
| 中文 3-Gram 模型 | 万象 LTS 上下文整句语言模型（`rime-wanxiang-gram`） | `366 MiB` | 直连上游 `cnb.cool` / GitHub LTS Release 与在线更新 |
| 本地离线语音包 | 五阶段离线识别与同音消歧工作流（`voice-zh-offline-v2`） | `384 MiB`（落盘 `466 MiB`） | HuggingFace（国内优先 `hf-mirror.com`）+ GitHub Release |

<h2 id="install">安装升级</h2>

需先安装 [Decky Loader](https://github.com/SteamDeckHomebrew/decky-loader#installation)。

1. 前往 [最新 Release](https://github.com/ZacharyQin/keyboard-buddy/releases/latest) 下载 **`keyboard-buddy-<version>.zip`**（不要选 `-sources.zip` 或 `Source code`）。
2. 在 **Decky 设置 → 通用** 中开启**开发者模式**，进入 **开发者 → 从 ZIP 文件安装插件** 选中该 ZIP。
3. 后续可在 **Keyboard Buddy → 设置 → 插件版本与在线自更新** 中验签更新（支持宿主安装器直装，或受非 root 权限限制时落盘已验签 ZIP 供开发者菜单覆盖安装）。数据保存在 `~/.local/share/keyboard-buddy/`，可在设置页清理缓存或联动卸载单项资产。

<details id="build">
<summary>从源码构建与测试</summary>

需要 Node.js 22、pnpm 9.15+、Python 3.12+、Rust `1.89.0`、`ziglang`（`requirements-build.txt`）及 `zstd`。

```sh
python3 -m pip install -r requirements-build.txt
pnpm install --frozen-lockfile
pnpm check:release && pnpm test && pnpm build && pnpm test:e2e && pnpm package && pnpm test:sources
```

完整五层测试架构、覆盖率与确定性源码包重编验证见 [TESTING.md](./TESTING.md)。

</details>

<h2 id="license">开源许可</h2>

插件代码采用 [BSD 3-Clause](./LICENSE)（Copyright © 2026 ZacharyQin）。独立社区开源插件，与 Valve、SteamOS 或 Decky Loader 官方无关。

<details>
<summary>第三方署名与源码包</summary>

内置单字拼音基表 `config/dicts/hanzi_pinyin_base.tsv` 源自中文维基词典，单独适用 [CC-BY-SA-4.0](./licenses/CC-BY-SA-4.0.txt)；第三方依赖与按需扩展包（含 `@decky/api` LGPL-2.1、`libdbus` AFL-2.1 及离线语音包内 FunASR `MODEL_LICENSE` v1.1 等）各自适用其上游许可证。插件内 **设置 → 查看开源许可** 提供离线许可证全文阅读器与对应版本的完整重建源码包（`raw/sources/keyboard-buddy-<version>-sources.zip`，含 `third-party/decky-api/` 可重链接源码与[重建说明](./licenses/REBUILD.txt)）。

</details>
