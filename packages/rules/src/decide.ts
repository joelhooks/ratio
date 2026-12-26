import { Match } from "effect";

import { firstInLine, holdsUp, readBoard } from "./board.ts";
import type { CommandOf, RatioCommand } from "./commands.ts";
import type { RatioEvent } from "./events.ts";
import { Event } from "./events.ts";
import { replay } from "./evolve.ts";
import type { Card, EndReason, Job, JobId, State } from "./model.ts";
import { PhaseSchema } from "./model.ts";
import { settle } from "./plan.ts";
import type { Refusal } from "./refusals.ts";
import {
  CardNotRecalled,
  isRefusal,
  JobAlreadyEnded,
  JobAlreadyExists,
  JobNotRunning,
  MinimumAboveMaximum,
  MinimumNotHeld,
  NotEnoughCards,
  StaleRelease,
  UnknownCard,
  UnknownJob,
  WouldHoldUpAnother,
} from "./refusals.ts";

export type Decision = Refusal | readonly RatioEvent[];

const findJob = (
  state: State,
  jobId: JobId
): Job | JobAlreadyEnded | UnknownJob => {
  const job = state.jobs.find(({ id }) => id === jobId);

  if (state.ended.includes(jobId)) {
    return new JobAlreadyEnded({ jobId });
  }

  if (job === undefined) {
    return new UnknownJob({ jobId });
  }

  return PhaseSchema.guards.Leaving(job.phase)
    ? new JobAlreadyEnded({ jobId })
    : job;
};

const checkSize = (
  state: State,
  size: {
    readonly jobId: JobId;
    readonly maximum: number;
    readonly minimum: number;
  }
) => {
  if (size.minimum > size.maximum) {
    return new MinimumAboveMaximum(size);
  }

  if (size.minimum > state.cards.length) {
    return new NotEnoughCards({
      jobId: size.jobId,
      known: state.cards.length,
      minimum: size.minimum,
    });
  }

  return null;
};

const isHeldBy = (card: Card, jobId: JobId) => card.holder?.jobId === jobId;

const isKeptBy = (card: Card, jobId: JobId) =>
  isHeldBy(card, jobId) && card.holder?.recalled === false;

const submit = (state: State, { job }: CommandOf<"Submit">, at: number) => {
  if (
    state.ended.includes(job.id) ||
    state.jobs.some(({ id }) => id === job.id)
  ) {
    return new JobAlreadyExists({ jobId: job.id });
  }

  return (
    checkSize(state, { ...job, jobId: job.id }) ?? [
      Event.cases.JobSubmitted.make({ at, job }),
    ]
  );
};

const checkRaise = (state: State, job: Job, minimum: number, at: number) => {
  if (!PhaseSchema.guards.Running(job.phase) || minimum <= job.minimum) {
    return null;
  }

  const held = state.cards.filter((card) => isKeptBy(card, job.id)).length;

  if (minimum > held) {
    return new MinimumNotHeld({ held, jobId: job.id, minimum });
  }

  const board = readBoard(state, at);
  const first = firstInLine(board);

  const inTheWay = holdsUp(
    board.online,
    first,
    board.runners.map((runner) => ({
      borrowed:
        runner.keeps.length -
        (runner.job.id === job.id ? minimum : runner.job.minimum),
      minimum: runner.job.id === job.id ? minimum : runner.job.minimum,
      runner,
    })),
    job.id
  );

  return first !== undefined && inTheWay
    ? new WouldHoldUpAnother({
        jobId: job.id,
        minimum,
        waitingJobId: first.job.id,
      })
    : null;
};

const resize = (
  state: State,
  { jobId, maximum, minimum }: CommandOf<"Resize">,
  at: number
) => {
  const job = findJob(state, jobId);

  if (isRefusal(job)) {
    return job;
  }

  return (
    checkSize(state, { jobId, maximum, minimum }) ??
    checkRaise(state, job, minimum, at) ?? [
      Event.cases.JobResized.make({ at, jobId, maximum, minimum }),
    ]
  );
};

const end = (
  state: State,
  jobId: JobId,
  reason: EndReason,
  at: number
): readonly RatioEvent[] => [
  Event.cases.JobEnded.make({ at, jobId, reason }),
  ...state.cards
    .filter((card) => isKeptBy(card, jobId))
    .map((card) =>
      Event.cases.CardRecalled.make({
        at,
        card: { cardId: card.id, lease: card.lease },
        jobId,
        wantedBy: null,
      })
    ),
];

const cancel = (state: State, { jobId }: CommandOf<"Cancel">, at: number) => {
  const job = findJob(state, jobId);

  return isRefusal(job) ? job : end(state, jobId, "cancelled", at);
};

const finish = (state: State, { jobId }: CommandOf<"Finish">, at: number) => {
  const job = findJob(state, jobId);

  if (isRefusal(job)) {
    return job;
  }

  return state.cards.some((card) => isHeldBy(card, jobId))
    ? end(state, jobId, "finished", at)
    : new JobNotRunning({ jobId });
};

const confirmRelease = (
  state: State,
  { cardId, jobId, lease }: CommandOf<"ConfirmRelease">,
  at: number
) => {
  const card = state.cards.find(({ id }) => id === cardId);

  if (card === undefined) {
    return new UnknownCard({ cardId });
  }

  if (!isHeldBy(card, jobId) || card.lease !== lease) {
    return new StaleRelease({ cardId, jobId, lease });
  }

  return isKeptBy(card, jobId)
    ? new CardNotRecalled({ cardId, jobId })
    : [Event.cases.CardReleased.make({ at, card: { cardId, lease }, jobId })];
};

const cardOffline = (
  state: State,
  { cardId }: CommandOf<"CardOffline">,
  at: number
) => {
  const card = state.cards.find(({ id }) => id === cardId);

  if (card === undefined) {
    return new UnknownCard({ cardId });
  }

  return card.online ? [Event.cases.CardWentOffline.make({ at, cardId })] : [];
};

const cardOnline = (
  state: State,
  { cardId }: CommandOf<"CardOnline">,
  at: number
) =>
  state.cards.some(({ id, online }) => id === cardId && online)
    ? []
    : [Event.cases.CardCameOnline.make({ at, cardId })];

const answer = (state: State, command: RatioCommand, at: number): Decision =>
  Match.valueTags(command, {
    Cancel: (sent): Decision => cancel(state, sent, at),
    CardOffline: (sent): Decision => cardOffline(state, sent, at),
    CardOnline: (sent): Decision => cardOnline(state, sent, at),
    ConfirmRelease: (sent): Decision => confirmRelease(state, sent, at),
    Finish: (sent): Decision => finish(state, sent, at),
    Resize: (sent): Decision => resize(state, sent, at),
    SetTenant: ({ quota, tenantId, windows }): Decision => [
      Event.cases.TenantSet.make({ at, quota, tenantId, windows }),
    ],
    Submit: (sent): Decision => submit(state, sent, at),
    Tick: (): Decision => [],
  });

export const decide = (
  state: State,
  command: RatioCommand,
  now: number
): Decision => {
  const at = Math.max(now, state.clock);
  const direct = answer(state, command, at);

  if (isRefusal(direct)) {
    return direct;
  }

  return [...direct, ...settle(replay(state, direct), at)];
};
