# Testing

Keyboard Buddy uses three test layers.

## Python unit tests

```sh
python3 -m unittest discover -s tests -p 'test_*.py' -v
```

These cover runtime SHA-256 verification, archive safety, IBus fallback,
repository assembly, phrases and the plugin facade. Tests that require a local
librime or Rime archive skip when those optional fixtures are absent.

## Frontend and release checks

```sh
pnpm typecheck
pnpm check:release
pnpm test:frontend
```

The frontend command is safe when no `tests/*.test.mjs` files exist. The release
check validates metadata, manifests, licenses, forbidden integrations and
locale key/placeholder parity.

## Packaging and source reproducibility

```sh
pnpm build
pnpm package
pnpm test:sources
```

Packaging creates a runtime ZIP and a matching-source ZIP. `test:sources`
checks complete member manifests, unsafe entries and reproducible content
hashes. CI runs these layers on Node 22, pnpm and Python 3.12.
