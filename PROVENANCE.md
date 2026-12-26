# Provenance

Code and settings in this repo that came from somewhere else.

| Here | From | Changes |
| --- | --- | --- |
| `tools/oxlint/anti-slop/` | [rat-stack](https://github.com/joelhooks/rat-stack) at `8a9ec160`, MIT, which vendored [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop) and [K-Mistele/anti-slop](https://github.com/K-Mistele/anti-slop), both MIT, and one rule from [ESLint Stylistic](https://github.com/eslint-stylistic/eslint-stylistic), MIT | Code unchanged. `UPSTREAM.md` is rewritten. |
| `tools/oxlint/landmines/` | rat-stack at `8a9ec160`, which ported [interfere-inc/landmines](https://github.com/interfere-inc/landmines), MIT | The exception list and its checker are left out. `UPSTREAM.md` is rewritten. |
| `tools/oxlint/no-comments.ts`, `tools/oxlint/effect-tests.ts` | rat-stack `scripts/oxlint-plugin-no-comments.ts` and `scripts/oxlint-plugin-effect-tests.ts` at `8a9ec160` | Renamed. |
| `oxlint.config.ts`, `oxfmt.config.ts`, `tsconfig.base.json` | rat-stack at `8a9ec160` | Rules about its site, its layers and XState are left out. |

Nothing else is copied. The scheduling rules were written for this repo.
