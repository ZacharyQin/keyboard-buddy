# Changelog

## 0.1.0 (2026-12-20)

### English

- Added a self-contained librime runtime manifest with SHA-256 verification.
- Added dual-engine user-space IBus integration (`pinyin` + `xkb:us::eng`), Rime repository management and custom phrases.
- Added zero-trigger tap-vs-swipe auto-recognition across touchscreen and dual trackpads, backed by a 2-cursor Prefix-Trie / Mandarin Syllable Loop-Trie decoder with `librime` Top-6 reranking over `ibus.sock`.
- Added an opt-in English lexicon bundle manager, Decky quick access panel and full-page manager.
- Added deterministic runtime/source packaging, release checks and CI gates.

### 中文

- 新增自包含 librime 运行时清单与 SHA-256 校验。
- 新增用户态双引擎 IBus 集成（`pinyin` + `xkb:us::eng`）、Rime 词库管理和个人短语。
- 新增触屏与双触控板免触发键点滑自动识别，配合 `ibus.sock` 后端双游标前缀树 / 普通话音节图束搜索解码与 `librime` Top-6 整句重排。
- 新增可选英文词库包管理器、Decky 快捷面板与全屏管理页。
- 新增确定性运行时/源码打包、发布门禁和 CI 流程。
