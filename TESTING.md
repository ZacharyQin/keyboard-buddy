# Testing & Release Verification

Keyboard Buddy enforces five automated verification layers plus deterministic runtime/source archive gates.

## 1. Native Rust & C11 Core Tests (`backend-rs`)

```sh
pnpm test:native
```

Runs `cargo test --manifest-path backend-rs/Cargo.toml --locked`, covering:
- User-space IBus D-Bus variant marshaling, Unix domain socket IPC, and line-1 `execv` stock-engine fail-safe fallback.
- `mmap` zero-dirty-RAM `pinyin-ptrie-v5.bin` graph, 4-scheme Shuangpin codec/L-Trie hot-switching, and dual-trackpad kinematic/CTC decoding.
- 5-stage `.ort` zero-copy `mmap` offline voice pipeline, Stage 3 dynamic English restorer, Stage 4 `VoiceLexiconOverlay` (Pass 0/1/2), and online ASR hotword `prompt` generation.
- RFC 8032 strict Ed25519 signature verification (`ed25519.rs`), SemVer 2.0.0 anti-downgrade & loopback Decky handoff (`updater.rs`), strict zero-user-input privacy diagnostics & LAN QR share (`diagnostics.rs`), and categorized storage cleanup (`storage.rs`).

## 2. Thin Python Host & Lexicon Pipeline Tests

```sh
pnpm test:python
```

Covers SHA-256 `.tar.*` / `.zip` / raw `.gram` verification, multi-CDN & direct upstream URL resolution (`mirror.nju.edu.cn`, `cnb.cool`, HuggingFace, GitHub Releases, and Cloudflare R2 in `cdn_fetch.py`), recursive single-level `librime` `import_tables` flattening, local Steam VDF v42 game library lexicon extraction, Ed25519 `build-release-manifest.py` signing, maintenance RPCs, and the `test_thin_host.py` single-thread (`Threads: 1`) zero-heavy-import startup invariant.

## 3. Frontend, Effect Runtime & Formal Invariant Tests

```sh
pnpm typecheck
pnpm check:release
pnpm test:frontend
```

Validates TypeScript strict types, SemVer/manifest/license/CHANGELOG sync, `en.ts` ↔ `zh-cn.ts` key & placeholder parity, hardcoded CJK & `.slice()` i18n guards, `52,162`-byte core stylesheet lock, `plugin.py < 260` line budget across 7 orthogonal `rpc_*` domain modules (`+ rpc_host`), exhaustive `2^13` feature-gate truth-table alignment (`tests/formal/*.tla` and `.agents/skills/verify-kb-feature-gates/FeatureDependencyGates.tla`), and all 6 non-bricking safety gates.

## 4. Built-Bundle E2E & Multi-Layer Coverage

```sh
pnpm build
pnpm test:e2e
pnpm test:coverage
```

- `pnpm test:e2e` (`scripts/test-e2e.mjs`) executes the compiled production `dist/index.js` bundle against a simulated Decky Loader v2 host, verifying `dist/notices.json`, QAM & Full-Screen Settings component mounting, initial RPC sync, and clean `onDismount()` teardown (`test-results/e2e-bundle-smoke.json`).
- `pnpm test:coverage` (`scripts/report-coverage.py`) runs Node 22 V8 coverage across `src/` and Python `trace` line coverage across `py_modules/keyboard_buddy/`, writing `test-results/coverage-summary.json`.

## 5. Deterministic Packaging & Matching-Source Reproducibility

```sh
pnpm package
pnpm test:sources
```

Builds `dist/keyboard-buddy-<version>.zip` (`GLIBC_max <= 2.29`, strict runtime whitelist, zero bundled `.so` libraries) and `dist/keyboard-buddy-<version>-sources.zip`, verifying reproducible SHA-256 digests and clean rebuild completeness.
