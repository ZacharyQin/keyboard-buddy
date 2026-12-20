# Keyboard Buddy

Keyboard Buddy adds a lightweight Rime-powered Chinese Pinyin workflow to the
Steam Deck native keyboard through a user-space IBus component.

## Mature project structure

- `src/` contains the Decky frontend.
- `py_modules/keyboard_buddy/` contains runtime, Rime, IBus and plugin logic.
- `ibus/` contains the user-space launcher and component template.
- `config/` contains runtime and repository manifests.
- `scripts/` contains release checks, deterministic packaging and test runners.
- `tests/` contains Python regression and packaging tests.

See the root [README](../../README.md), [testing guide](../../TESTING.md), and
[Chinese guide](README.zh-CN.md) for build and release details.
