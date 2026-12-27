import { Match } from "effect";

import type { EventOf, RatioEvent } from "./events.ts";
import type { Card, CardId, Job, JobId, State } from "./model.ts";
import { PhaseSchema } from "./model.ts";

const changeJob = (
  state: State,
  jobId: JobId,
  change: (job: Job) => Job
): State => ({
  ...state,
  jobs: state.jobs.map((job) => (job.id === jobId ? change(job) : job)),
});

const changeCard = (
  state: State,
  cardId: CardId,
  change: (card: Card) => Card
): State => ({
  ...state,
  cards: state.cards.map((card) => (card.id === cardId ? change(card) : card)),
});

const grant = (
  state: State,
  event: {
    readonly at: number;
    readonly card: EventOf<"CardGranted">["card"];
    readonly jobId: JobId;
  }
) =>
  changeCard(state, event.card.cardId, (card) => ({
    ...card,
    holder: { jobId: event.jobId, recalled: false, since: event.at },
    lease: event.card.lease,
  }));

const grantAll = (
  state: State,
  { at, cards, jobId }: Omit<EventOf<"JobStarted">, "_tag" | "turn">
) => {
  let next = state;

  for (const card of cards) {
    next = grant(next, { at, card, jobId });
  }

  return next;
};

const recall = (card: Card): Card =>
  card.holder === null
    ? card
    : { ...card, holder: { ...card.holder, recalled: true } };

const dropIfGone = (state: State, jobId: JobId): State => {
  const job = state.jobs.find(({ id }) => id === jobId);

  const holdsCards = state.cards.some(({ holder }) => holder?.jobId === jobId);

  if (
    job === undefined ||
    holdsCards ||
    !PhaseSchema.guards.Leaving(job.phase)
  ) {
    return state;
  }

  return {
    ...state,
    ended: [...state.ended, jobId],
    jobs: state.jobs.filter(({ id }) => id !== jobId),
  };
};

const release = (
  state: State,
  { at, card, charge, jobId }: Omit<EventOf<"CardReleased">, "_tag">
): State => {
  const tenantId = state.jobs.find(({ id }) => id === jobId)?.tenantId;

  const freed = changeCard(state, card.cardId, (held) => ({
    ...held,
    freeSince: at,
    holder: null,
  }));

  return charge === null
    ? freed
    : {
        ...freed,
        tenants: freed.tenants.map((tenant) =>
          tenant.id === tenantId
            ? {
                ...tenant,
                meter: {
                  countsFrom: tenant.meter.countsFrom,
                  periodStart: charge.periodStart,
                  spentMs: charge.spentMs,
                },
              }
            : tenant
        ),
      };
};

const setReserved = (state: State, jobId: JobId, reserved: boolean): State =>
  changeJob(state, jobId, (job) =>
    PhaseSchema.guards.Waiting(job.phase)
      ? { ...job, phase: { ...job.phase, reserved } }
      : job
  );

const setTenant = (
  state: State,
  { meter, quota, tenantId, windows }: EventOf<"TenantSet">
): State => ({
  ...state,
  tenants: [
    ...state.tenants.filter(({ id }) => id !== tenantId),
    { id: tenantId, meter, quota, windows },
  ],
});

const addOrRevive = (state: State, event: EventOf<"CardCameOnline">): State =>
  state.cards.some(({ id }) => id === event.cardId)
    ? changeCard(state, event.cardId, (card) => ({
        ...card,
        freeSince: event.at,
        online: true,
      }))
    : {
        ...state,
        cards: [
          ...state.cards,
          {
            freeSince: event.at,
            holder: null,
            id: event.cardId,
            lease: 0,
            online: true,
          },
        ],
      };

const apply = (state: State, event: RatioEvent): State =>
  Match.valueTags(event, {
    CardCameOnline: (online) => addOrRevive(state, online),
    CardGranted: (granted) => grant(state, granted),
    CardRecalled: ({ card }) => changeCard(state, card.cardId, recall),
    CardReleased: (released) =>
      dropIfGone(release(state, released), released.jobId),
    CardWentOffline: ({ cardId }) =>
      changeCard(state, cardId, (card) => ({ ...card, online: false })),
    CardsReserved: ({ jobId }) => setReserved(state, jobId, true),
    JobEnded: ({ jobId, reason }) =>
      dropIfGone(
        changeJob(state, jobId, (job) => ({
          ...job,
          phase: PhaseSchema.cases.Leaving.make({ reason }),
        })),
        jobId
      ),
    JobPaused: ({ jobId, reason, turn }) => ({
      ...changeJob(state, jobId, (job) => ({
        ...job,
        phase: PhaseSchema.cases.Waiting.make({
          pausedBy: reason,
          reserved: false,
          turn,
        }),
      })),
      turn: turn + 1,
    }),
    JobResized: ({ jobId, maximum, minimum }) =>
      changeJob(state, jobId, (job) => ({ ...job, maximum, minimum })),
    JobStarted: ({ at, cards, jobId, turn }) => ({
      ...changeJob(grantAll(state, { at, cards, jobId }), jobId, (job) => ({
        ...job,
        phase: PhaseSchema.cases.Running.make({ since: at, turn }),
      })),
      turn: turn + 1,
    }),
    JobSubmitted: ({ job, place, turn }) => ({
      ...state,
      jobs: [
        ...state.jobs,
        {
          ...job,
          phase: PhaseSchema.cases.Waiting.make({
            pausedBy: null,
            reserved: false,
            turn,
          }),
          place,
        },
      ],
      turn: turn + 1,
    }),
    ReservationLost: ({ jobId }) => setReserved(state, jobId, false),
    TenantSet: (set) => setTenant(state, set),
  });

export const evolve = (state: State, event: RatioEvent): State => ({
  ...apply(state, event),
  clock: Math.max(state.clock, event.at),
});

export const replay = (state: State, events: readonly RatioEvent[]): State => {
  let next = state;

  for (const event of events) {
    next = evolve(next, event);
  }

  return next;
};
