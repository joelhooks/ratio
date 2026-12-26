# Where these rules come from

- [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) at `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b`, MIT. See `LICENSE`.
- Seven rules, their tests and the Effect helper in `effect/shared/effect-modules.ts` come from [K-Mistele/anti-slop](https://github.com/K-Mistele/anti-slop) at `b7c1619b4d51b4815e89ba3700a975a6ec54b8c3`, MIT.
- `vendor/eslint-stylistic/` holds one rule from ESLint Stylistic. It has its own licence and notes.

The copy here was taken from [rat-stack](https://github.com/joelhooks/rat-stack) `tools/oxlint/anti-slop`, which rewrote the messages and adjusted some rules. Nothing was changed on the way into this repo.

To update a rule, compare it with the upstream file at the commit above, then run `pnpm test`.
