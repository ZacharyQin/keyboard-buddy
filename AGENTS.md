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

- `package.json`, `plugin.json`, and `py_modules/keyboard_buddy/version.py` share one version.
- Runtime and source archives are deterministic and use a fixed ZIP timestamp.
- Runtime archives contain no `.so`, `.so.*`, ELF payload, Rust source, symlink,
  unsafe path, duplicate entry or `sourceMappingURL` marker.
- The shipped plugin must contain zero `SwiftInput`, `decky-capabilities-sdk` or
  `backend-rs` references.
- No `.so` files or Rust source are accepted in the runtime artifact. This is a
  hard release red line.

Keep generated archives in `dist/` and do not commit them.
