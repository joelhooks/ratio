# Agent instructions

ratio decides which job holds which GPU card. Read `README.md` for the rules in plain words.

## Commands

- **`pnpm install`**: install, and patch TypeScript with the Effect checks
- **`pnpm check`**: types, Effect diagnostics, lint and format
- **`pnpm test`**: lint-rule tests, then every rules test, in under two minutes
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
- **`test/support/`**: the separate model that judges the rules. `history.ts` makes any history, `busy.ts` makes full cards and jobs that can be paused

All paths are under `packages/rules/`.

## Reserved cards

When a job is paused for a waiting one, the waiting job gets `reserved`: a number of cards, not particular ones. Only a `CardsReserved` event changes it, apart from the job starting, pausing or ending.

- The number is the job's whole minimum or 0. A round never leaves part of a minimum reserved.
- The planner takes reserved cards out of the budget before anyone borrows.
- A more important waiting job takes from the end of the line first.
- The event's `reason` says why the number changed: `kept`, `taken`, `resized`, `card-offline`, `out-of-reach` or `not-allowed`.
- `decide` works out every total, place and turn and writes it in the event. `evolve` only copies.

## Before anything real uses this

Step 2 adds storage and an API. It must also:

- use only the server's clock, and refuse a big jump. One command from the far future moves `clock` there for good
- decode every command, and round the time to whole milliseconds, before `decide`
- put the refusal's message in the API's answer
- make job ids on the server and never use one twice

A run number for each start of a job can come later, as a new field.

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
