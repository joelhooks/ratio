import type { Board, Claim, Runner, Waiter } from "./board.ts";
import {
  claimOfWaiter,
  firstInLine,
  holdsUp,
  isServed,
  readBoard,
  reservedClaims,
} from "./board.ts";
import type { RatioEvent } from "./events.ts";
import { Event } from "./events.ts";
import { replay } from "./evolve.ts";
import type { IdleCard } from "./idle.ts";
import { Idle } from "./idle.ts";
import type {
  Card,
  JobId,
  PauseReason,
  ReserveReason,
  State,
} from "./model.ts";
import type { Share } from "./sharing.ts";
import { shareOut } from "./sharing.ts";

interface RunnerShare extends Share {
  readonly runner: Runner;
}

const minimums = (runners: readonly Runner[]) =>
  runners.reduce((total, { job }) => total + job.minimum, 0);

const fewestCards = (
  newest: readonly Runner[],
  short: number
): readonly Runner[] => {
  const reachable = [new Set([0])];

  for (const { job } of newest.toReversed()) {
    const before = reachable.at(-1) ?? new Set<number>();
    const more = [...before].map((cards) => cards + job.minimum);

    reachable.push(new Set([...before, ...more]));
  }

  let left = Math.min(
    ...[...(reachable.at(-1) ?? [])].filter((cards) => cards >= short)
  );

  return newest.filter(({ job }, index) => {
    const older = reachable[newest.length - 1 - index];
    const isPicked = older?.has(left - job.minimum) === true;

    left -= isPicked ? job.minimum : 0;

    return isPicked;
  });
};

const leastToPause = (
  runners: readonly Runner[],
  short: number
): readonly Runner[] => {
  const highestFirst = [
    ...new Set(runners.map(({ priority }) => priority)),
  ].toSorted((left, right) => right - left);

  const picked: Runner[] = [];
  let left = short;

  for (const level of highestFirst) {
    const newest = runners
      .filter(({ priority }) => priority === level)
      .toSorted((one, other) => other.job.place - one.job.place);

    const lower = minimums(runners.filter(({ priority }) => priority < level));

    if (lower + minimums(newest) >= left) {
      const chosen = fewestCards(newest, Math.max(0, left - lower));

      picked.push(...chosen);
      left -= minimums(chosen);
    }
  }

  return left <= 0 ? picked : [];
};

const newestFirst = (left: Card, right: Card) =>
  (right.holder?.since ?? 0) - (left.holder?.since ?? 0) ||
  (left.id < right.id ? 1 : -1);

const recall = (
  runner: Runner,
  card: Card,
  wantedBy: JobId | null,
  at: number
) =>
  Event.cases.CardRecalled.make({
    at,
    card: { cardId: card.id, lease: card.lease },
    jobId: runner.job.id,
    wantedBy,
  });

interface Stop {
  readonly reason: PauseReason;
  readonly runner: Runner;
  readonly wantedBy: JobId | null;
}

const pauseAll = (
  stops: readonly Stop[],
  turn: number,
  at: number
): readonly RatioEvent[] =>
  stops.flatMap(({ reason, runner, wantedBy }, index) => [
    Event.cases.JobPaused.make({
      at,
      jobId: runner.job.id,
      reason,
      turn: turn + index,
      wantedBy,
    }),
    ...runner.keeps.map((card) => recall(runner, card, wantedBy, at)),
  ]);

const ownStop = (runner: Runner): PauseReason | null =>
  runner.stoppedBy ??
  (runner.keeps.length < runner.job.minimum ? "card-offline" : null);

const shareOf = (runner: Runner): RunnerShare => {
  const { maximum, minimum, place, weight } = runner.job;
  const borrowed = Math.min(runner.keeps.length, maximum) - minimum;

  return {
    borrowed,
    inHold: runner.inHold,
    place,
    room: Math.max(
      borrowed,
      maximum - minimum - (runner.held.length - runner.keeps.length)
    ),
    runner,
    weight,
  };
};

const heldFirst = (left: RunnerShare, right: RunnerShare) =>
  Number(right.inHold) - Number(left.inHold);

const claimOf = ({ borrowed, runner }: RunnerShare): Claim => ({
  borrowed,
  minimum: runner.job.minimum,
  runner,
});

const owes = ({ borrowed, runner }: RunnerShare) =>
  borrowed + runner.job.minimum - runner.keeps.length;

const reserve = (
  jobId: JobId,
  count: number,
  reason: ReserveReason,
  at: number
) => Event.cases.CardsReserved.make({ at, count, jobId, reason });

const reservedIn = (waiters: readonly Waiter[]) =>
  waiters.reduce((total, { reserved }) => total + reserved, 0);

const cutFrom = (
  waiters: readonly Waiter[],
  { cards, reason }: { readonly cards: number; readonly reason: ReserveReason },
  at: number
): readonly RatioEvent[] => {
  let left = cards;

  return waiters.toReversed().flatMap(({ job, reserved }) => {
    const cut = Math.min(left, reserved);
    left -= cut;

    return cut === 0 ? [] : [reserve(job.id, reserved - cut, reason, at)];
  });
};

const lentAbove = (runners: readonly Runner[], { priority }: Waiter) =>
  runners
    .filter(
      (runner) =>
        runner.priority > priority ||
        (runner.priority === priority && runner.inHold)
    )
    .reduce(
      (total, { job, keeps }) =>
        total + Math.max(0, Math.min(keeps.length, job.maximum) - job.minimum),
      0
    );

const trimReserved = (board: Board, at: number): readonly RatioEvent[] => {
  const { lapsed, online, runners, waiters } = board;

  const loose = [
    ...lapsed.map((jobId) => reserve(jobId, 0, "not-allowed", at)),
    ...waiters
      .filter(({ job, reserved }) => reserved > job.minimum)
      .map(({ job }) => reserve(job.id, job.minimum, "resized", at)),
  ];

  const last = waiters.findLast(({ reserved }) => reserved > 0);

  if (loose.length > 0 || last === undefined) {
    return loose;
  }

  const over =
    minimums(runners) + lentAbove(runners, last) + reservedIn(waiters) - online;

  return cutFrom(
    [last],
    { cards: Math.max(0, over), reason: "card-offline" },
    at
  );
};

class Round {
  readonly #board: Board;
  readonly #events: RatioEvent[] = [];
  readonly #first: Waiter | undefined;
  readonly #idle: IdleCard[] = [];
  readonly #now: number;
  readonly #promised: readonly Claim[];
  readonly #turn: number;
  #budget: number;
  #collecting = false;
  #free: readonly Card[];
  #incoming: number;
  #keptForFirst = false;
  #notYetServed: number;
  #tookReserved = false;
  readonly #shares: readonly RunnerShare[];
  readonly #wants: JobId[] = [];

  constructor(board: Board, turn: number, now: number) {
    this.#board = board;
    this.#turn = turn;
    this.#now = now;
    this.#first = firstInLine(board);
    this.#promised = reservedClaims(board);
    this.#free = board.free;
    this.#incoming = board.incoming;
    this.#shares = board.runners.map(shareOf);

    this.#budget =
      board.online - minimums(board.runners) - reservedIn(board.waiters);

    this.#notYetServed = reservedIn(board.waiters);

    let free = this.#free.length;

    for (const { job, reserved } of board.waiters) {
      this.#ask(job.id, reserved - free);
      free = Math.max(0, free - reserved);
    }
  }

  idle(): readonly IdleCard[] {
    const kept = this.#keptForFirst ? this.#first : undefined;

    return [
      ...this.#idle,
      ...this.#free.map((card) =>
        kept === undefined
          ? Idle.cases.NoUse.make({ cardId: card.id })
          : Idle.cases.Kept.make({ cardId: card.id, jobId: kept.job.id })
      ),
    ];
  }

  run(): readonly RatioEvent[] {
    const priorities = new Set(
      [...this.#board.runners, ...this.#board.waiters].map(
        ({ priority }) => priority
      )
    );

    for (const priority of [...priorities].toSorted((a, b) => b - a)) {
      for (const waiter of this.#board.waiters) {
        const change = waiter.priority === priority ? this.#admit(waiter) : [];

        if (change.length > 0) {
          return [...change, ...this.#repay(waiter)];
        }
      }

      this.#lend(priority);
    }

    return this.#events;
  }

  #repay({ priority }: Waiter): readonly RatioEvent[] {
    if (!this.#tookReserved) {
      return [];
    }

    this.#lend(priority);

    return this.#events.filter(Event.guards.CardRecalled);
  }

  #spareFree() {
    return Math.max(0, this.#free.length - this.#notYetServed);
  }

  #takeFree(count: number) {
    const cards = this.#free.slice(0, count);

    this.#free = this.#free.slice(count);

    return cards;
  }

  #admit(waiter: Waiter): readonly RatioEvent[] {
    this.#notYetServed -= waiter.reserved;
    this.#tookReserved = false;

    if (isServed(waiter)) {
      return this.#take(waiter);
    }

    const { id, minimum } = waiter.job;

    const lower = this.#board.waiters.filter(
      ({ priority }) => priority < waiter.priority
    );

    const own =
      waiter.reserved + this.#budget - this.#keptByHolds(waiter.priority);

    const room = own + reservedIn(lower);

    const fitsNow = minimum <= room && minimum <= this.#free.length;
    const jumps = this.#jumps(waiter);

    const victims =
      jumps || minimum <= room ? [] : this.#victims(waiter, minimum - room);

    if (jumps || (minimum > room && victims.length === 0)) {
      this.#keptForFirst ||= jumps && fitsNow;

      return waiter.reserved > 0
        ? [reserve(id, 0, "out-of-reach", this.#now)]
        : [];
    }

    if (this.#collecting && !fitsNow) {
      return [];
    }

    const fromLower = Math.min(minimum - own, reservedIn(lower));

    if (fromLower > 0) {
      return [
        ...cutFrom(lower, { cards: fromLower, reason: "taken" }, this.#now),
        reserve(id, waiter.reserved + fromLower, "kept", this.#now),
      ];
    }

    if (victims.length > 0) {
      return [
        ...pauseAll(
          victims.map((runner) => ({
            reason: "higher-priority",
            runner,
            wantedBy: id,
          })),
          this.#turn,
          this.#now
        ),
        reserve(id, minimum, "kept", this.#now),
      ];
    }

    if (waiter.reserved > 0) {
      return [reserve(id, minimum, "kept", this.#now)];
    }

    this.#budget -= minimum;
    this.#ask(id, minimum - this.#spareFree());
    this.#tookReserved = fitsNow && minimum > this.#spareFree();

    return fitsNow ? this.#take(waiter) : this.#collect(waiter);
  }

  #jumps(waiter: Waiter) {
    return (
      waiter !== this.#first &&
      holdsUp(
        this.#board.online,
        this.#first,
        [
          ...this.#shares.map(claimOf),
          ...this.#promised,
          claimOfWaiter(waiter),
        ],
        waiter.job.id
      )
    );
  }

  #keptByHolds(priority: number) {
    return this.#shares
      .filter(({ inHold, runner }) => inHold && runner.priority === priority)
      .reduce((total, { borrowed }) => total + borrowed, 0);
  }

  #isSettled(waiter: Waiter, cards: readonly Card[]) {
    return cards.every(
      ({ freeSince }) => freeSince + waiter.job.settleMs <= this.#now
    );
  }

  #explain(waiter: Waiter, cards: readonly Card[]) {
    const reason =
      cards.length >= waiter.job.minimum && !this.#isSettled(waiter, cards)
        ? Idle.cases.Settling
        : Idle.cases.Kept;

    return cards.map((card) =>
      reason.make({ cardId: card.id, jobId: waiter.job.id })
    );
  }

  #start(waiter: Waiter, cards: readonly Card[]): readonly RatioEvent[] {
    const canStart =
      cards.length >= waiter.job.minimum &&
      waiter.held.length === 0 &&
      this.#isSettled(waiter, cards);

    return canStart
      ? [
          Event.cases.JobStarted.make({
            at: this.#now,
            cards: cards.map((card) => ({
              cardId: card.id,
              lease: card.lease + 1,
            })),
            jobId: waiter.job.id,
            turn: this.#turn,
          }),
        ]
      : [];
  }

  #take(waiter: Waiter): readonly RatioEvent[] {
    const cards = this.#takeFree(waiter.job.minimum);

    this.#collecting ||= cards.length < waiter.job.minimum;
    this.#idle.push(...this.#explain(waiter, cards));

    return this.#start(waiter, cards);
  }

  #victims(waiter: Waiter, short: number) {
    return leastToPause(
      this.#board.runners.filter(
        ({ job, priority }) => job.pausable && priority < waiter.priority
      ),
      short
    );
  }

  #collect(waiter: Waiter): readonly RatioEvent[] {
    this.#collecting = true;
    this.#idle.push(...this.#explain(waiter, this.#free));
    this.#free = [];

    return [];
  }

  #mayGrow(share: RunnerShare) {
    if (!share.inHold || share.runner.priority !== this.#first?.priority) {
      return true;
    }

    const claims = [
      ...this.#shares.map((other) =>
        claimOf(
          other === share ? { ...share, borrowed: share.borrowed + 1 } : other
        )
      ),
      ...this.#promised,
    ];

    const blocked = holdsUp(
      this.#board.online,
      this.#first,
      claims,
      share.runner.job.id
    );

    this.#keptForFirst ||= blocked;

    return !blocked;
  }

  #ask(jobId: JobId, short: number) {
    const wanted = Math.max(0, short);
    const coming = Math.min(wanted, this.#incoming);

    this.#incoming -= coming;

    this.#wants.push(...Array.from({ length: wanted - coming }, () => jobId));
  }

  #lend(priority: number) {
    const shares = this.#shares.filter(
      ({ runner }) => runner.priority === priority
    );

    shareOut(shares, this.#budget, (share) => this.#mayGrow(share));

    this.#budget -= shares.reduce((total, share) => total + share.borrowed, 0);

    for (const share of shares) {
      this.#give(share.runner, owes(share));
    }

    for (const share of shares.toSorted(heldFirst)) {
      this.#takeBack(share.runner, -owes(share));
    }
  }

  #takeBack(runner: Runner, extra: number) {
    const newest = runner.keeps
      .toSorted(newestFirst)
      .slice(0, Math.max(0, extra));

    this.#events.push(
      ...newest.map((card) =>
        recall(runner, card, this.#wants.shift() ?? null, this.#now)
      )
    );
  }

  #give(runner: Runner, owed: number) {
    const cards = this.#takeFree(
      Math.min(this.#spareFree(), Math.max(0, owed))
    );

    this.#ask(runner.job.id, owed - cards.length);

    this.#events.push(
      ...cards.map((card) =>
        Event.cases.CardGranted.make({
          at: this.#now,
          card: { cardId: card.id, lease: card.lease + 1 },
          jobId: runner.job.id,
        })
      )
    );
  }
}

const ownStops = (board: Board): readonly Stop[] =>
  board.runners.flatMap((runner) => {
    const reason = ownStop(runner);

    return reason === null ? [] : [{ reason, runner, wantedBy: null }];
  });

export const plan = (state: State, now: number): readonly RatioEvent[] => {
  const board = readBoard(state, now);
  const stops = ownStops(board);

  if (stops.length > 0) {
    return pauseAll(stops, state.turn, now);
  }

  const trims = trimReserved(board, now);

  return trims.length > 0 ? trims : new Round(board, state.turn, now).run();
};

export const mostRounds = ({ cards, jobs }: State) =>
  4 * (jobs.length + cards.length) + 8;

export const settle = (state: State, now: number): readonly RatioEvent[] => {
  const limit = mostRounds(state);
  const events: RatioEvent[] = [];
  let current = state;

  for (let round = 0; round < limit; round += 1) {
    const next = plan(current, now);

    if (next.length === 0) {
      break;
    }

    events.push(...next);
    current = replay(current, next);
  }

  return events;
};

export const explainIdle = (state: State, now: number) => {
  const round = new Round(readBoard(state, now), state.turn, now);
  round.run();

  return round.idle();
};
