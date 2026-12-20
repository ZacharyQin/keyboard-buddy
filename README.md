# Keyboard Buddy

Steam Deck 轻量原生中文键盘选词增强插件（Decky Loader）。

## 架构概览

- **用户态 IBus 接入**：通过 `~/.config/systemd/user/ibus-gamescope.service.d/` 注入 `IBUS_COMPONENT_PATH` 并清理 `registry` 缓存，在不修改 SteamOS 只读根分区的前提下定向接管 `pinyin` 引擎，原生覆盖商店、聊天、叠加层与所有游戏内 Steam OSK 输入框。
- **极薄 Python IBus × Rime 胶水**：复用 SteamOS 预装 Python 与 `IBus-1.0.typelib`，经 `ctypes` 驱动用户目录中的 `librime.so`；停用、卸载或运行时缺失时自动回退系统原生 `/usr/lib/ibus/ibus-engine-pinyin`。
- **轻量分发**：插件安装 ZIP 不捆绑 `librime.so` 与大型词库；运行时从 CDN 按架构与 SHA-256 校验按需下载 `librime` 运行时；词库直接采用配置化推荐的成熟 Rime 上游仓库（如雾凇、万象、白霜），不再自维护 SQLite 词库。
- **前端形态**：QAM 极简快捷面板 + 全屏独立管理页。

## 目录结构

```text
keyboard-buddy/
├── main.py                      # Decky 后端入口
├── plugin.json                  # Decky 插件清单
├── config/
│   ├── recommended-repos.json   # 配置化推荐 Rime 上游仓库列表
│   └── runtime-manifest.json    # CDN 运行时清单配置
├── ibus/                        # 用户态 IBus 组件模板、防瘫痪 launcher 与 Rime 胶水引擎
├── py_modules/keyboard_buddy/   # Decky Python 控制面（运行时/仓库/IBus 服务/个人短语）
├── src/                         # 前端（qam/ 快捷面板 + pages/ 全屏独立管理页）
├── scripts/build-librime/       # x86_64 自包含 librime.so 构建脚本（产物发 CDN，不进插件包）
└── tests/                       # 单元与集成测试
```

项目白皮书与决策记录维护于 Notion `项目专题 / Keyboard Buddy`。
