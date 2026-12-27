import { Match } from "effect";

import { firstInLine, holdsUp, readBoard, reservedClaims } from "./board.ts";
import type { CommandOf, RatioCommand } from "./commands.ts";
import type { RatioEvent } from "./events.ts";
import { Event } from "./events.ts";
import { replay } from "./evolve.ts";
import { chargeFor, meterFor } from "./limits.ts";
import type { Card, EndReason, Job, JobId, State } from "./model.ts";
import { PhaseSchema } from "./model.ts";
import { settle } from "./plan.ts";
import type { Refusal } from "./refusals.ts";
import {
  CardNotRecalled,
  isRefusal,
  JobAlreadyEnded,
  JobAlreadyExists,
  JobNeverStarted,
  MinimumAboveMaximum,
  MinimumNotHeld,
  NotEnoughCards,
  StaleRelease,
  UnknownCard,
  UnknownJob,
  WindowNeverOpens,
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
      Event.cases.JobSubmitted.make({
        at,
        job,
        place: state.turn,
        turn: state.turn,
      }),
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
    [
      ...board.runners.map((runner) => {
        const least = runner.job.id === job.id ? minimum : runner.job.minimum;

        return {
          borrowed: runner.keeps.length - least,
          minimum: least,
          runner,
        };
      }),
      ...reservedClaims(board),
    ],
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

  return PhaseSchema.guards.Waiting(job.phase) && job.phase.pausedBy === null
    ? new JobNeverStarted({ jobId })
    : end(state, jobId, "finished", at);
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

  if (card.holder === null || isKeptBy(card, jobId)) {
    return new CardNotRecalled({ cardId, jobId });
  }

  const tenantId = state.jobs.find(({ id }) => id === jobId)?.tenantId;
  const tenant = state.tenants.find(({ id }) => id === tenantId);

  return [
    Event.cases.CardReleased.make({
      at,
      card: { cardId, lease },
      charge: chargeFor(tenant, card.holder.since, at),
      jobId,
    }),
  ];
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

  if (!card.online) {
    return [];
  }

  return [
    Event.cases.CardWentOffline.make({ at, cardId }),
    ...(card.holder === null || card.holder.recalled
      ? []
      : [
          Event.cases.CardRecalled.make({
            at,
            card: { cardId, lease: card.lease },
            jobId: card.holder.jobId,
            wantedBy: null,
          }),
        ]),
  ];
};

const cardOnline = (
  state: State,
  { cardId }: CommandOf<"CardOnline">,
  at: number
) =>
  state.cards.some(({ id, online }) => id === cardId && online)
    ? []
    : [Event.cases.CardCameOnline.make({ at, cardId })];

const setTenant = (
  state: State,
  { quota, tenantId, windows }: CommandOf<"SetTenant">,
  at: number
) => {
  const closed = windows?.find(({ endsAt, startsAt }) => endsAt <= startsAt);

  if (closed !== undefined) {
    return new WindowNeverOpens({
      endsAt: closed.endsAt,
      startsAt: closed.startsAt,
      tenantId,
    });
  }

  const before = state.tenants.find(({ id }) => id === tenantId);

  return [
    Event.cases.TenantSet.make({
      at,
      meter: meterFor(before, quota, at),
      quota,
      tenantId,
      windows,
    }),
  ];
};

const answer = (state: State, command: RatioCommand, at: number): Decision =>
  Match.valueTags(command, {
    Cancel: (sent): Decision => cancel(state, sent, at),
    CardOffline: (sent): Decision => cardOffline(state, sent, at),
    CardOnline: (sent): Decision => cardOnline(state, sent, at),
    ConfirmRelease: (sent): Decision => confirmRelease(state, sent, at),
    Finish: (sent): Decision => finish(state, sent, at),
    Resize: (sent): Decision => resize(state, sent, at),
    SetTenant: (sent): Decision => setTenant(state, sent, at),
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

  const shortReason = direct.some(Event.guards.CardWentOffline)
    ? "card-offline"
    : "out-of-reach";

  return [...direct, ...settle(replay(state, direct), at, shortReason)];
};
