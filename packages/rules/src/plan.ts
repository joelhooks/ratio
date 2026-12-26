import type { Board, Claim, Runner, Waiter } from "./board.ts";
import { firstInLine, holdsUp, readBoard } from "./board.ts";
import type { RatioEvent } from "./events.ts";
import { Event } from "./events.ts";
import { replay } from "./evolve.ts";
import type { IdleCard } from "./idle.ts";
import { Idle } from "./idle.ts";
import type { Card, JobId, PauseReason, State } from "./model.ts";
import type { Share } from "./sharing.ts";
import { shareOut } from "./sharing.ts";

interface RunnerShare extends Share {
  readonly runner: Runner;
}

const minimums = (runners: readonly Runner[]) =>
  runners.reduce((total, { job }) => total + job.minimum, 0);

const leastToPause = (
  lowestFirst: readonly Runner[],
  short: number
): readonly Runner[] => {
  const enough = lowestFirst.findIndex(
    (_, index) => minimums(lowestFirst.slice(0, index + 1)) >= short
  );

  let picked = lowestFirst.slice(0, enough + 1);

  for (const runner of picked.toReversed()) {
    const others = picked.filter((other) => other !== runner);

    if (minimums(others) >= short) {
      picked = others;
    }
  }

  return picked;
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

const pause = (
  runner: Runner,
  reason: PauseReason,
  wantedBy: JobId | null,
  at: number
): readonly RatioEvent[] => [
  Event.cases.JobPaused.make({ at, jobId: runner.job.id, reason, wantedBy }),
  ...runner.keeps.map((card) => recall(runner, card, wantedBy, at)),
];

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

const asClaim = (waiter: Waiter): Claim => ({
  borrowed: 0,
  minimum: waiter.job.minimum,
  runner: {
    inHold: waiter.job.holdMs > 0,
    job: waiter.job,
    priority: waiter.priority,
    turn: Number.POSITIVE_INFINITY,
  },
});

class Round {
  readonly #board: Board;
  readonly #events: RatioEvent[] = [];
  readonly #first: Waiter | undefined;
  readonly #idle: IdleCard[] = [];
  readonly #now: number;
  #budget: number;
  #collecting = false;
  #free: readonly Card[];
  #incoming: number;
  #keptForFirst = false;
  #shares: readonly RunnerShare[];
  readonly #wants: JobId[] = [];

  constructor(board: Board, now: number) {
    this.#board = board;
    this.#now = now;
    this.#first = firstInLine(board);
    this.#free = board.free;
    this.#incoming = board.incoming;
    this.#shares = board.runners.map(shareOf);
    this.#budget = board.online - minimums(board.runners);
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
        const start =
          waiter.priority === priority ? this.#admit(waiter) : undefined;

        if (start !== undefined) {
          return [start];
        }
      }

      this.#lend(priority);
    }

    return this.#events;
  }

  #admit(waiter: Waiter): RatioEvent | undefined {
    const { minimum } = waiter.job;
    const room = this.#budget - this.#keptByHolds(waiter.priority);

    const fitsNow = minimum <= room && minimum <= this.#free.length;

    const jumps =
      waiter !== this.#first &&
      holdsUp(
        this.#board.online,
        this.#first,
        [...this.#shares.map(claimOf), asClaim(waiter)],
        waiter.job.id
      );

    if (jumps) {
      this.#keptForFirst ||= fitsNow;

      return undefined;
    }

    if (fitsNow) {
      return this.#reserve(waiter);
    }

    const victims =
      minimum <= room ? [] : this.#victims(waiter, minimum - room);

    if (!this.#collecting && (minimum <= room || victims.length > 0)) {
      this.#collect(waiter, victims);
    }

    return undefined;
  }

  #keptByHolds(priority: number) {
    return this.#shares
      .filter(({ inHold, runner }) => inHold && runner.priority === priority)
      .reduce((total, { borrowed }) => total + borrowed, 0);
  }

  #reserve(waiter: Waiter): RatioEvent | undefined {
    const { id, minimum, settleMs } = waiter.job;
    const cards = this.#free.slice(0, minimum);

    this.#free = this.#free.slice(minimum);
    this.#budget -= minimum;

    const settled = cards.every(
      ({ freeSince }) => freeSince + settleMs <= this.#now
    );

    if (!settled || waiter.held.length > 0) {
      const reason = settled ? Idle.cases.Kept : Idle.cases.Settling;

      this.#idle.push(
        ...cards.map((card) => reason.make({ cardId: card.id, jobId: id }))
      );

      return undefined;
    }

    return Event.cases.JobStarted.make({
      at: this.#now,
      cards: cards.map((card) => ({ cardId: card.id, lease: card.lease + 1 })),
      jobId: id,
    });
  }

  #victims(waiter: Waiter, short: number) {
    const lowestFirst = this.#shares
      .map(({ runner }) => runner)
      .filter(({ job, priority }) => job.pausable && priority < waiter.priority)
      .toReversed();

    return leastToPause(lowestFirst, short);
  }

  #collect(waiter: Waiter, victims: readonly Runner[]) {
    this.#collecting = true;
    this.#ask(waiter.job.id, waiter.job.minimum - this.#free.length);

    this.#idle.push(
      ...this.#free.map((card) =>
        Idle.cases.Kept.make({ cardId: card.id, jobId: waiter.job.id })
      )
    );

    this.#free = [];
    this.#budget += minimums(victims) - waiter.job.minimum;

    this.#shares = this.#shares.filter(
      ({ runner }) => !victims.includes(runner)
    );

    this.#events.push(
      ...victims.flatMap((victim) =>
        pause(victim, "higher-priority", waiter.job.id, this.#now)
      )
    );

    this.#wants.splice(
      0,
      victims.reduce((total, { keeps }) => total + keeps.length, 0)
    );
  }

  #mayGrow(share: RunnerShare) {
    if (!share.inHold || share.runner.priority !== this.#first?.priority) {
      return true;
    }

    const claims = this.#shares.map((other) =>
      claimOf(
        other === share ? { ...share, borrowed: share.borrowed + 1 } : other
      )
    );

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
    const cards = this.#free.slice(0, Math.max(0, owed));

    this.#free = this.#free.slice(cards.length);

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

const stopForOwnLimits = (board: Board, now: number) =>
  board.runners.flatMap((runner) => {
    const reason = ownStop(runner);

    return reason === null ? [] : pause(runner, reason, null, now);
  });

export const plan = (state: State, now: number): readonly RatioEvent[] => {
  const board = readBoard(state, now);
  const stops = stopForOwnLimits(board, now);

  return stops.length > 0 ? stops : new Round(board, now).run();
};

export const settle = (state: State, now: number): readonly RatioEvent[] => {
  const mostRounds = 2 * (state.jobs.length + state.cards.length) + 4;
  const events: RatioEvent[] = [];
  let current = state;

  for (let round = 0; round < mostRounds; round += 1) {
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
  const round = new Round(readBoard(state, now), now);
  round.run();

  return round.idle();
};
