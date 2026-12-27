# ratio

Fair shares of a few GPUs. Jobs borrow idle cards and give them back when something more important needs them.

**Status:** rules only. They're written and tested with made-up jobs. Nothing here controls a real card yet.

Still missing:

- somewhere to store the state and the events
- an API, sign-in and roles
- the helper that starts and stops real jobs on real cards

## What it does

You have a few cards and many jobs. Each job says how many cards it needs at least, how many it can use at most, how important it is and who it's for. The rules decide who holds which card, and when a card has to come back.

```ts
const events = decide(state, command, now);
```

`decide` answers with a list of events, or with a refusal that says what went wrong and what to do next. `evolve(state, event)` gives the next state. Both are pure: no clock, no randomness and no network, so the same history always ends the same way.

## Try it

You need Node 24.22.3 and pnpm 11.29.0.

```sh
pnpm install
pnpm try borrow     # a guest borrows idle cards and gives them back
pnpm try model      # a job that needs all 4 cards or none
pnpm try evening    # a guest with a time window and a quota
pnpm try crowd      # 40 jobs, with waiting times and shares
pnpm try --seed 12  # the crowd again, dealt from another seed
```

Each one prints every change as a plain line, then a picture of the cards over time:

```text
          0m        10m       20m       30m       40m       50m       1h 00m
  card 1  GGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGG
  card 2  GGGGGGGGGGGgSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSGGGGGGGGGGGGGGGGGGGGGGGGG
```

A capital letter is a job using the card. A small letter means the card was asked for and isn't back yet. An idle card always shows why: `~` settling, `=` kept for the next job, `.` no job can use it.

### Your own scenario

A scenario is a JSON file, and all times are in minutes. Run it with `pnpm try ./my.json`.

```json
{
  "title": "My afternoon",
  "cards": 4,
  "jobs": [
    { "id": "guest", "tenant": "guest", "maximum": 4, "work": 200 },
    {
      "id": "film",
      "tenant": "studio",
      "minimum": 2,
      "maximum": 3,
      "priority": 5,
      "arrives": 20,
      "work": 60
    }
  ]
}
```

- **`work`** is in card-minutes. Leave it out and the job runs until `until`, a time you set beside `cards`. Set `until` if any job has no `work`.
- **`frame`** is how often the job can stop. A card that is asked for comes back at the end of the frame.
- **`minimum`**, **`priority`**, **`weight`**, **`pausable`**, **`settle`**, **`hold`** and **`arrives`** are optional.
- **`tenants`** can set a quota and time windows. `packages/rules/scenarios/evening.json` shows both.

## The rules

1. **Minimum.** A job starts only when it can have its whole minimum at once, and never runs on less. Cards are collected for one waiting job at a time.
2. **Borrowing.** A running job may use idle cards up to its maximum. Anything above its minimum is borrowed.
3. **Giving back.** Borrowed cards are asked for when a more important job needs them or can use them, or when a job of the same priority is owed a fairer share. The job lets go at its own next stopping point. Nobody else gets the card until the release is confirmed.
4. **A minimum is a promise.** Another job can take it only if that job has a higher priority, needs the cards for its own minimum, and the job losing them is marked `pausable`. A paused job keeps its place in line and comes back by itself.
   - **The cards are kept for the job that needed them.** Nobody can borrow them before it starts. Only a more important waiting job can take them, for its own minimum.
   - **Borrowed cards pay first.** When a more important job arrives, it gets the cards that less important jobs only borrowed. It takes kept cards when those aren't enough.
   - **They go free** if that job ends, isn't allowed to run, or can't get its whole minimum any more. It keeps its place in line, and the event says why it lost them.
   - **Nobody is paused for a job that can't start.** Its whole minimum must be in reach first.
5. **Take as little as possible.** Idle cards first, then borrowed ones, then the least important pausable jobs. Among jobs of the same priority, the choice is the one that takes the fewest cards, then the fewest jobs, then the newest.
6. **All or nothing.** A job whose minimum equals its maximum follows the same rules.
7. **No flapping.** A job can ask for a settle time, so cards must be free that long before it starts. It can also ask for a hold time, so jobs of the same priority can't shrink it for that long after it starts. A higher priority always wins.
   - **Keep settle times short on cards that drop out.** Every time a card goes offline and comes back, its wait starts again. Until the job starts, the free cards are held for it, so everyone behind it waits too, not only that job.
8. **Fair sharing.** Jobs of the same priority share spare cards by weight. Cards never move just to break a tie.
9. **Quota.** A tenant can have a limit in card-seconds for each period. When it's used up, its jobs are asked to stop and nothing new starts. The count runs from the grant to the confirmed release. Changing the limit, or moving the start by whole periods, keeps the count. Any other change to the periods starts a new count.
10. **Time windows.** A tenant can be allowed only between given times, with a different priority in each window. Where windows overlap, the highest priority wins. A window without a priority counts as the job's own.
11. **Offline cards.** A card that goes offline isn't given to anyone. The job that holds it is asked to let go, and the card counts towards its maximum until it does. A job left under its minimum is paused. A paused job doesn't start again until all its old cards are released, and while one of them is offline it holds nobody up.
12. **Waiting.** Low priority may wait forever while more important work keeps coming. Within one priority, everyone gets a turn once the others end or shrink.

### Not pausable doesn't mean never stopped

`pausable` protects a job from other jobs. It doesn't protect it from its own tenant's limits. When a quota runs out or a time window closes, every job of that tenant is asked to stop, pausable or not. A job that can't save its progress may lose work.

### When a card sits idle

The first job in line is the one with the highest priority that has waited longest. A job that can't start anyway doesn't count: its quota is used up, its window is closed, it needs more cards than are online, or it still has to let go of an offline card.

A later job may start ahead of the first one only if it can't hold it up. So every idle card has one of three reasons:

- it's kept for a job that is next to start
- it's settling before a job starts
- no allowed job can use it

## How it's tested

- **Any history.** Generated commands, including late, repeated and out-of-order ones, are checked against a separate simple model that shares no scheduling code with the rules.
- **Busy cards.** Another generator fills up to 8 cards with jobs that can mostly be paused. It checks that a paused job's cards go to the job they were taken for, and that no cheaper choice would have done. A third one uses five priorities, with cards on their way back while more jobs arrive.
- **Every state of a small setup.** A walk visits every state that 2 cards and 3 jobs can reach, checks the promises in each one, and proves that every job can still finish from there. The jobs come from 18 fixed kinds: 3 sizes, 3 priorities, pausable or not. It doesn't cover every possible job, or time passing. It fails if it can't visit every state.
- **Random kinds.** A smaller walk does the same for 3 cards and 3 jobs, with one or two job kinds picked at random on each run.
- **Ticks.** Sending a `Tick` only when `nextTick` says so gives the same events as sending one every moment. Asking late is safe: `nextTick` says "now" exactly when a `Tick` would change something.

```sh
pnpm check
pnpm test
pnpm build
```

## Licence

MIT. `PROVENANCE.md` credits the code that came from elsewhere.
