import type { Standing } from "./limits.ts";
import { standingOf } from "./limits.ts";
import type { Card, Job, JobId, State } from "./model.ts";
import { PhaseSchema } from "./model.ts";

interface Seat {
  readonly held: readonly Card[];
  readonly job: Job;
  readonly keeps: readonly Card[];
  readonly priority: number;
  readonly turn: number;
}

export interface Runner extends Seat {
  readonly inHold: boolean;
  readonly stoppedBy: Standing["stoppedBy"];
}

export interface Waiter extends Seat {
  readonly reserved: number;
}

export interface Board {
  readonly free: readonly Card[];
  readonly incoming: number;
  readonly lapsed: readonly JobId[];
  readonly online: number;
  readonly runners: readonly Runner[];
  readonly waiters: readonly Waiter[];
}

const byLine = (left: Seat, right: Seat) =>
  right.priority - left.priority || left.job.place - right.job.place;

const byName = (left: Card, right: Card) => (left.id < right.id ? -1 : 1);

export const readBoard = (state: State, now: number): Board => {
  const standings = new Map(
    state.tenants.map((tenant) => [tenant.id, standingOf(state, tenant, now)])
  );

  const online = state.cards.filter((card) => card.online).length;
  const lapsed: JobId[] = [];
  const runners: Runner[] = [];
  const waiters: Waiter[] = [];

  for (const job of state.jobs) {
    const standing =
      standings.get(job.tenantId) ?? standingOf(state, undefined, now);

    const held = state.cards.filter(({ holder }) => holder?.jobId === job.id);

    const seat = {
      held,
      job,
      keeps: held.filter(
        (card) => card.online && card.holder?.recalled === false
      ),
      priority: standing.priorityOf(job.priority),
    };

    if (PhaseSchema.guards.Running(job.phase)) {
      runners.push({
        ...seat,
        inHold: now < job.phase.since + job.holdMs,
        stoppedBy: standing.stoppedBy,
        turn: job.phase.turn,
      });
    }

    if (PhaseSchema.guards.Waiting(job.phase)) {
      const { reserved, turn } = job.phase;

      const canStart =
        standing.stoppedBy === null &&
        job.minimum <= online &&
        held.every((card) => card.online);

      if (canStart) {
        waiters.push({ ...seat, reserved, turn });
      } else if (reserved > 0) {
        lapsed.push(job.id);
      }
    }
  }

  return {
    free: state.cards
      .filter((card) => card.online && card.holder === null)
      .toSorted(
        (left, right) => left.freeSince - right.freeSince || byName(left, right)
      ),
    incoming: state.cards.filter(
      (card) => card.online && card.holder?.recalled === true
    ).length,
    lapsed,
    online,
    runners: runners.toSorted(byLine),
    waiters: waiters.toSorted(byLine),
  };
};

export interface Claim {
  readonly borrowed: number;
  readonly minimum: number;
  readonly runner: Omit<Runner, "held" | "keeps" | "stoppedBy">;
}

const outOfReachOf = (waiter: Waiter, { borrowed, minimum, runner }: Claim) => {
  if (runner.priority > waiter.priority) {
    return 0;
  }

  if (runner.priority < waiter.priority) {
    return runner.job.pausable ? 0 : minimum;
  }

  if (runner.job.place < waiter.job.place) {
    return 0;
  }

  return minimum + (runner.inHold ? borrowed : 0);
};

export const isServed = ({ job, reserved }: Waiter) => reserved >= job.minimum;

export const firstInLine = ({ waiters }: Board) =>
  waiters.find((waiter) => !isServed(waiter));

export const claimOfWaiter = ({ job, priority }: Waiter): Claim => ({
  borrowed: 0,
  minimum: job.minimum,
  runner: {
    inHold: job.holdMs > 0,
    job,
    priority,
    turn: Number.POSITIVE_INFINITY,
  },
});

export const reservedClaims = ({ waiters }: Board): readonly Claim[] =>
  waiters.filter(isServed).map(claimOfWaiter);

export const holdsUp = (
  online: number,
  first: Waiter | undefined,
  claims: readonly Claim[],
  claimant: JobId
) => {
  if (first === undefined) {
    return false;
  }

  const jumped = claims.filter(({ runner }) => runner.turn > first.turn);
  const own = jumped.find(({ runner }) => runner.job.id === claimant);

  if (own === undefined || outOfReachOf(first, own) === 0) {
    return false;
  }

  const outOfReach = jumped.reduce(
    (total, claim) => total + outOfReachOf(first, claim),
    0
  );

  return outOfReach + first.job.minimum > online;
};
