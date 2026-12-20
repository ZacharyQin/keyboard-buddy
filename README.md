<h1 align="center">Keyboard Buddy</h1>

<p align="center">面向 Steam Deck 原生键盘的轻量级 Rime 中文输入增强插件。</p>

<p align="center"><a href="./docs/readme/README.en.md">English</a> · <a href="./docs/readme/README.zh-CN.md">简体中文</a></p>

## 功能

- 用户态 IBus 与 Steam OSK 候选分页适配。
- 可配置 CDN 的 librime 运行时下载、离线导入和 SHA-256 校验。
- 雾凇、万象、白霜与扩展词库仓库管理。
- 个人短语、简繁切换、候选预览和安全回退。
- Decky QAM 快捷面板与全屏管理页。

## 项目结构

`src/` 是前端，`py_modules/keyboard_buddy/` 是 Python 后端，`ibus/` 是 IBus
资产，`config/` 是清单，`scripts/` 是发布和测试工具，`tests/` 是回归测试。
这套结构已固定为运行时、源码、测试和 CI 分层，发布包只携带运行所需白名单。

## 安装

从 [Releases](https://github.com/ZacharyQin/keyboard-buddy/releases) 下载
`keyboard-buddy-<version>.zip`，在 Decky Loader 的开发者菜单中安装 ZIP。不要选择
`-sources.zip`。

## 开发与验证

需要 Node.js 22、pnpm 9 和 Python 3.12+。

```sh
pnpm install --frozen-lockfile
pnpm check:release
pnpm test
pnpm build
pnpm package
pnpm test:sources
```

详见 [TESTING.md](./TESTING.md)、[English guide](./docs/readme/README.en.md) 和
[中文指南](./docs/readme/README.zh-CN.md)。

## 许可证

项目使用 [BSD-3-Clause](./LICENSE)。第三方许可证位于 [`licenses/`](./licenses/)，
构建与匹配源码说明见 [`licenses/REBUILD.txt`](./licenses/REBUILD.txt)。
