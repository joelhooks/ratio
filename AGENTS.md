# Agent instructions

ratio decides which job holds which GPU card. Read `README.md` for the rules in plain words.

## Commands

- **`pnpm install`**: install, and patch TypeScript with the Effect checks
- **`pnpm check`**: types, Effect diagnostics, lint and format
- **`pnpm test`**: lint-rule tests, then every rules test, in about 30 seconds
- **`pnpm build`**: compile `packages/rules` to `dist`
- **`pnpm fix`**: apply safe lint fixes and the formatter
- **`pnpm try <scenario>`**: play made-up jobs through the rules

Run `pnpm check`, `pnpm test` and `pnpm build` before you call a change done.

## This repo is public

Never write a hostname, a machine name, an account, a secret name, a real person's or tenant's name, or anything about a network. That covers code, tests, docs and commit messages. Use made-up tenants such as `studio`, `guest`, `model` and `lab`.

## Where things are

- **`src/model.ts`**, **`commands.ts`**, **`events.ts`**, **`refusals.ts`**, **`idle.ts`**: the schemas
- **`src/decide.ts`**: checks one command, then lets the planner settle the cards
- **`src/evolve.ts`**: applies one event. It covers every state and never fails
- **`src/board.ts`**: reads the state into runners and a line of waiting jobs, and answers "would this hold up the first job in line?"
- **`src/plan.ts`**: one round of the plan, from the highest priority down. `settle` repeats rounds until nothing changes
- **`src/sharing.ts`**: splits spare cards by weight within one priority
- **`src/limits.ts`**, **`meter.ts`**: quotas, time windows and card-seconds
- **`src/next-tick.ts`**: when to send the next `Tick`
- **`try/`**: the simulator behind `pnpm try`. It may use Node. `src/` may not
- **`test/support/`**: the separate model that judges the rules

All paths are under `packages/rules/`.

## Rules for changes

- `decide` and `evolve` stay pure. No clock, randomness or I/O in `src/`. Time arrives as `now`, in milliseconds.
- `test/support/facts.ts` and `judge.ts` never import the planner, the limits or the board. A judge that shares code with the rules can't catch their mistakes.
- After changing a rule, plant a bug in it and see a test fail. Then put the rule back.
- Generated histories need `size: 60`. The default size makes histories of about 3 commands, and they pass without testing much.
- The walk must visit every state. If it gives up, raise `mostStates`; don't shrink the setup.
- State is stored one day, so keep it plain data that `StateSchema` can write and read back.
- No comments in code. Say it in a name, a type, a test or the commit. Tool directives keep a reason after `--`.
- Every refusal says what failed, why, and what to send next.
- Dependencies use exact versions.
