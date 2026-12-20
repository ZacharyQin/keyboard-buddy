# Changelog

## 0.1.0 (2026-12-20)

- **M1 · 自包含 `librime` 运行时构建与清单**：新增 `scripts/build-librime/` 容器化可复现构建链（基于 Ubuntu 24.04 `glibc 2.39` 构建 `librime 1.19.0`，静态合入 `lua` 与 `octagram` 插件，`RPATH=$ORIGIN` 随包隔离非系统共享库并附带 `rime-prelude`、`rime-essay`、`opencc` 词典与第三方许可），登记 `config/runtime-manifest.json` SHA-256 校验清单。
- **M2 · 用户态 Python IBus × Rime 胶水与防瘫痪兜底**：实现 `py_modules/keyboard_buddy/rime_api.py`（`ctypes` 绑定）、`ibus/launcher.py`（停用/缺失运行时/崩溃循环自动 `execv` 回退系统原生 `/usr/lib/ibus/ibus-engine-pinyin`）、`ibus/engine.py`（适配 Steam OSK 5 项候选分页、整句/简拼、`mode.simp` 简繁联动与热重载）及 `ibus_service.py`（`ibus-gamescope.service` 用户态 drop-in 与 `registry` 缓存清理）。
- **M3 · CDN 按需下载、配置化 Rime 仓库与个人短语**：实现 `runtime.py`（CDN/直链按需下载 + SHA-256 强校验 + 本地离线包导入）、`repos.py`（配置化拉取/切换/挂接雾凇、万象、白霜及萌娘扩展词典，子进程异步部署不阻塞输入）、`custom_phrase.py`（`custom_phrase.txt` 个人置顶短语管理）与 `plugin.py` RPC 服务面。
- **M4 · QAM 快捷面板 + 全屏管理页重构**：基于原生 `@decky/ui` 组件实现 `QuickPanel.tsx` 与 `ManagerPage.tsx`（词库方案、运行时管理、个人短语、即时候选试打验证、开源许可 5 栏导航，零全局 CSS 类名魔改，彻底移除 `decky-capabilities-sdk` 耦合）。
