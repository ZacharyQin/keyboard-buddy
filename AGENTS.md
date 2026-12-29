# Keyboard Buddy Engineering Guide

## Required commands

Run these from the repository root.

```sh
pnpm check:release
pnpm test
pnpm package
pnpm test:sources
```

`pnpm build` creates `dist/index.js` and `dist/notices.json`. Python-only checks
can be run with `python3 -m unittest discover -s tests -p 'test_*.py' -v`.

## Release gates

- `package.json`, `plugin.json`, `py_modules/keyboard_buddy/version.py`, `backend-rs/Cargo.toml`, `backend-rs/Cargo.lock`, and `backend-rs/src/paths.rs` (plus built `bin/backend.json`) share one SemVer version (`pnpm check:release`).
- Runtime and source archives are deterministic and use a fixed ZIP timestamp.
- Runtime archives contain no `.so`, `.so.*`, ELF payload, Rust source, symlink,
  unsafe path, duplicate entry or `sourceMappingURL` marker.
- The shipped plugin must contain zero `SwiftInput`, `decky-capabilities-sdk` or
  `backend-rs` references.
- No `.so` files or Rust source are accepted in the runtime artifact. This is a
  hard release red line.

Keep generated archives in `dist/` and do not commit them.

## Backward-compatibility & host non-bricking gates (Mandatory for every feature)

Every new feature touching SteamUI, virtual keyboard focus/input, or controller hardware MUST pass `tests/safety_compat.test.mjs` and satisfy the 5 TLC-verified invariants in `tests/formal/OskSafetyHardened.tla`:

1. **`KeyboardAlwaysOperable`**: Never disable stock SteamOS `NavTree` unless `probePassiveFocusContract` verifies every required bridge method exists and `OskSafetyFuse` has not tripped; wrap runtime bridge calls in `safetyFuse.guard(...)` so unexpected future SteamUI errors synchronously restore stock `NavTree`.
2. **`CrossPluginChainIntact` & `SingleLayerIdempotence`**: Never assign `.Dispatch =` directly; always use `installSafeCallbackInterceptor` (`src/osk-core/safety-contract.ts`, depth `<= 1`) so out-of-order reloads never clobber third-party Decky plugins.
3. **`TriggerNeverStuck` & `CleanStockRestoreWhenClosed`**: Release held synthetic inputs and close `/dev/hidraw*` handles immediately when the keyboard closes, a feature is disabled, or the plugin unloads.
4. **Zero host mutation**: Keep `plugin.json` `flags: []` (non-root), never write to Steam client files (`basicui_neptune.vdf`, `steamui/*`) or OS paths, and never open `/dev/hidraw*` with write flags or send HID feature reports.
