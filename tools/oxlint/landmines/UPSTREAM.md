# Where these rules come from

[interfere-inc/landmines](https://github.com/interfere-inc/landmines) at `2536897dfd8cd57fb33b1eeadbb42b58a7f9de13`, MIT. See `LICENSE`.

The copy here was taken from [rat-stack](https://github.com/joelhooks/rat-stack) `tools/oxlint/landmines`, which ported four rules (`no-fixed-sleep`, `no-unsignaled-poll`, `no-flake-masking` and `no-test-doubles`) and added cases for Effect tests.

Left out of this repo: `baseline.ts` and `baseline.json`, which list rat-stack's own exceptions. Nothing else was changed.

To update a rule, compare it with the upstream file at the commit above, then run `pnpm test`.
