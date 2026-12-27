import type { Board, Claim, Runner, Seat, Waiter } from "./board.ts";
import {
  claimOfWaiter,
  firstInLine,
  holdsUp,
  readBoard,
  reservedClaims,
  reservedIn,
} from "./board.ts";
import type { RatioEvent } from "./events.ts";
import { Event } from "./events.ts";
import { replay } from "./evolve.ts";
import type { IdleCard } from "./idle.ts";
import { Idle } from "./idle.ts";
import type { Card, JobId, LostReason, PauseReason, State } from "./model.ts";
import type { Share } from "./sharing.ts";
import { shareOut } from "./sharing.ts";

interface RunnerShare extends Share {
  readonly runner: Runner;
}

const minimums = (seats: readonly Seat[]) =>
  seats.reduce((total, { job }) => total + job.minimum, 0);

const fewestCards = <S extends Seat>(
  newest: readonly S[],
  short: number
): readonly S[] => {
  const fewestJobs = [new Map([[0, 0]])];

  for (const { job } of newest.toReversed()) {
    const before = fewestJobs.at(-1) ?? new Map<number, number>();
    const after = new Map(before);

    for (const [cards, jobs] of before) {
      const more = cards + job.minimum;

      after.set(
        more,
        Math.min(after.get(more) ?? Number.POSITIVE_INFINITY, jobs + 1)
      );
    }

    fewestJobs.push(after);
  }

  const reachable = fewestJobs.at(-1) ?? new Map<number, number>();

  let cards = Math.min(
    ...[...reachable.keys()].filter((total) => total >= short)
  );

  let jobs = reachable.get(cards) ?? 0;

  return newest.filter(({ job }, index) => {
    const older = fewestJobs[newest.length - 1 - index];
    const isPicked = older?.get(cards - job.minimum) === jobs - 1;

    cards -= isPicked ? job.minimum : 0;
    jobs -= isPicked ? 1 : 0;

    return isPicked;
  });
};

const leastToTake = <S extends Seat>(
  seats: readonly S[],
  short: number
): readonly S[] => {
  const highestFirst = [
    ...new Set(seats.map(({ priority }) => priority)),
  ].toSorted((left, right) => right - left);

  const picked: S[] = [];
  let left = short;

  for (const level of highestFirst) {
    const newest = seats
      .filter(({ priority }) => priority === level)
      .toSorted((one, other) => other.job.place - one.job.place);

    const lower = minimums(seats.filter(({ priority }) => priority < level));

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

const pausableBelow = ({ runners }: Board, { priority }: Waiter) =>
  runners.filter((runner) => runner.job.pausable && runner.priority < priority);

const pauseFor = (
  { job }: Waiter,
  victims: readonly Runner[],
  { at, turn }: { readonly at: number; readonly turn: number }
) =>
  pauseAll(
    victims.map((runner) => ({
      reason: "higher-priority",
      runner,
      wantedBy: job.id,
    })),
    turn,
    at
  );

const lose = (jobId: JobId, reason: LostReason, at: number) =>
  Event.cases.ReservationLost.make({ at, jobId, reason });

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

const shortBy = (board: Board, reserved: readonly Waiter[]) => {
  const room = board.online - minimums(board.runners);

  return Math.max(
    0,
    ...reserved.map(
      (waiter, index) =>
        lentAbove(board.runners, waiter) +
        minimums(reserved.slice(index)) -
        room
    )
  );
};

export type ShortReason = Extract<LostReason, "card-offline" | "out-of-reach">;

const checkReserved = (
  board: Board,
  {
    at,
    shortReason,
    turn,
  }: {
    readonly at: number;
    readonly shortReason: ShortReason;
    readonly turn: number;
  }
): readonly RatioEvent[] => {
  if (board.lapsed.length > 0) {
    return board.lapsed.map(({ isAllowed, jobId }) =>
      lose(jobId, isAllowed ? shortReason : "not-allowed", at)
    );
  }

  const reserved = reservedIn(board);
  const last = reserved.at(-1);
  const short = shortBy(board, reserved);

  if (last === undefined || short === 0) {
    return [];
  }

  const victims = leastToTake(pausableBelow(board, last), short);

  return victims.length > 0
    ? pauseFor(last, victims, { at, turn })
    : [lose(last.job.id, shortReason, at)];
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
  #swaps = false;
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

    const reserved = reservedIn(board);

    this.#notYetServed = minimums(reserved);
    this.#budget = board.online - minimums(board.runners) - this.#notYetServed;

    let free = this.#free.length;

    for (const { job } of reserved) {
      this.#ask(job.id, job.minimum - free);
      free = Math.max(0, free - job.minimum);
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
    const change = this.admitAbove(Number.NEGATIVE_INFINITY);

    return change.length > 0 ? change : this.#events;
  }

  admitAbove(limit: number): readonly RatioEvent[] {
    const priorities = new Set(
      [...this.#board.runners, ...this.#board.waiters].flatMap(({ priority }) =>
        priority > limit ? [priority] : []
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

    return [];
  }

  #repay({ priority }: Waiter): readonly RatioEvent[] {
    if (!this.#swaps) {
      return [];
    }

    const levels = new Set(
      this.#board.runners.map((runner) => runner.priority)
    );

    for (const level of [...levels].toSorted((a, b) => b - a)) {
      if (level <= priority) {
        this.#lend(level);
      }
    }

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
    this.#swaps = false;

    if (waiter.reserved) {
      this.#notYetServed -= waiter.job.minimum;

      return this.#take(waiter);
    }

    const { id, minimum } = waiter.job;

    const lower = reservedIn(this.#board).filter(
      ({ priority }) => priority < waiter.priority
    );

    const own = this.#spareFor(waiter.priority);
    const room = own + minimums(lower);
    const fitsNow = minimum <= room && minimum <= this.#free.length;
    const jumps = this.#jumps(waiter);

    const victims =
      jumps || minimum <= room
        ? []
        : leastToTake(pausableBelow(this.#board, waiter), minimum - room);

    if (jumps || (minimum > room && victims.length === 0)) {
      this.#keptForFirst ||= jumps && fitsNow;

      return [];
    }

    if (this.#collecting && !fitsNow) {
      return [];
    }

    if (minimum > own) {
      const at = this.#now;
      const short = Math.max(0, minimum - own - minimums(victims));

      return [
        ...leastToTake(lower, short).map(({ job }) =>
          lose(job.id, "taken", at)
        ),
        ...pauseFor(waiter, victims, { at, turn: this.#turn }),
        Event.cases.CardsReserved.make({ at, jobId: id }),
      ];
    }

    this.#budget -= minimum;
    this.#ask(id, minimum - this.#spareFree());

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

  #spareFor(priority: number) {
    const spare = this.#budget;

    return Math.min(spare, Math.max(0, spare - this.#keptByHolds(priority)));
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
    this.#swaps = waiter.job.minimum > this.#spareFree();

    const cards = this.#takeFree(waiter.job.minimum);

    this.#collecting ||= cards.length < waiter.job.minimum;
    this.#idle.push(...this.#explain(waiter, cards));

    return this.#start(waiter, cards);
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

  #takerFrom(runner: Runner) {
    const { runners, waiters } = this.#board;

    const outranks = ({ priority }: Seat) =>
      priority > runner.priority ||
      (priority === runner.priority && !runner.inHold);

    const claimants = [...waiters, ...runners].filter(outranks);
    const inLine = waiters.filter(outranks);
    const first = inLine.find(({ reserved }) => reserved) ?? inLine.at(0);
    const mayTake = (id: JobId) => claimants.some(({ job }) => job.id === id);
    const index = this.#wants.findIndex(mayTake);
    const [wanted] = this.#wants.splice(Math.max(0, index), 1);

    return index === -1 && wanted !== undefined
      ? (first?.job.id ?? wanted)
      : (wanted ?? null);
  }

  #takeBack(runner: Runner, extra: number) {
    const newest = runner.keeps
      .toSorted(newestFirst)
      .slice(0, Math.max(0, extra));

    const surplus = runner.keeps.length - runner.job.maximum;

    this.#events.push(
      ...newest.map((card, index) =>
        recall(
          runner,
          card,
          index < surplus
            ? (this.#wants.shift() ?? null)
            : this.#takerFrom(runner),
          this.#now
        )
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

export const plan = (
  state: State,
  now: number,
  shortReason: ShortReason = "out-of-reach"
): readonly RatioEvent[] => {
  const board = readBoard(state, now);
  const stops = ownStops(board);

  if (stops.length > 0) {
    return pauseAll(stops, state.turn, now);
  }

  const { turn } = state;
  const changes = checkReserved(board, { at: now, shortReason, turn });
  const round = new Round(board, turn, now);

  if (changes.length === 0) {
    return round.run();
  }

  const last = reservedIn(board).at(-1);

  const moreImportant =
    last !== undefined && changes.some(Event.guards.JobPaused)
      ? round.admitAbove(last.priority)
      : [];

  return moreImportant.length > 0 ? moreImportant : changes;
};

export const mostRounds = ({ cards, jobs }: State) =>
  4 * (jobs.length + cards.length) + 8;

const isAboutKept = Event.isAnyOf(["CardsReserved", "ReservationLost"]);

const withNetChanges = (events: readonly RatioEvent[]) => {
  const started = new Set(
    events.flatMap((event) =>
      Event.guards.JobStarted(event) ? [event.jobId] : []
    )
  );

  const changes = events.filter(isAboutKept);

  const net = new Set(
    changes.filter((change) => {
      const own = changes.filter(({ jobId }) => jobId === change.jobId);
      const isUndone = own.length % 2 === 0;

      const isMadeGood =
        Event.guards.ReservationLost(change) && started.has(change.jobId);

      return change === own.at(-1) && !isUndone && !isMadeGood;
    })
  );

  return events.filter((event) => !isAboutKept(event) || net.has(event));
};

export const settle = (
  state: State,
  now: number,
  shortReason: ShortReason
): readonly RatioEvent[] => {
  const limit = mostRounds(state);
  const events: RatioEvent[] = [];
  let current = state;

  for (let round = 0; round < limit; round += 1) {
    const next = plan(current, now, shortReason);

    if (next.length === 0) {
      break;
    }

    events.push(...next);
    current = replay(current, next);
  }

  return withNetChanges(events);
};

export const explainIdle = (state: State, now: number) => {
  const round = new Round(readBoard(state, now), state.turn, now);
  round.run();

  return round.idle();
};
