# Keyboard Buddy

Keyboard Buddy 通过用户态 IBus 组件，把基于 Rime 的中文拼音输入接入
Steam Deck 原生键盘。

## 成熟结构

- `src/` 是 Decky 前端。
- `py_modules/keyboard_buddy/` 是运行时、Rime、IBus 和插件逻辑。
- `ibus/` 是用户态启动器和组件模板。
- `config/` 是运行时与词库仓库清单。
- `scripts/` 是发布检查、确定性打包和测试入口。
- `tests/` 是 Python 回归测试与打包测试。

详见根目录 [README](../../README.md)、[测试说明](../../TESTING.md) 和
[English guide](README.en.md)。
