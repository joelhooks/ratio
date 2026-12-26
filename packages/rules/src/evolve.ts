import { Match } from "effect";

import type { EventOf, RatioEvent } from "./events.ts";
import { countedMs, periodStartAt, spentMs } from "./limits.ts";
import type { Card, CardId, Job, JobId, State, Tenant } from "./model.ts";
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
  { at, cards, jobId }: Omit<EventOf<"JobStarted">, "_tag">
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

const charge = (state: State, event: EventOf<"CardReleased">): State => {
  const card = state.cards.find(({ id }) => id === event.card.cardId);
  const job = state.jobs.find(({ id }) => id === event.jobId);

  if (card === undefined || card.holder === null || job === undefined) {
    return state;
  }

  const from = card.holder.since;

  const chargeTenant = (tenant: Tenant): Tenant => {
    if (tenant.id !== job.tenantId || tenant.quota === null) {
      return tenant;
    }

    return {
      ...tenant,
      meter: {
        countsFrom: tenant.meter.countsFrom,
        periodStart: periodStartAt(tenant.quota, event.at),
        spentMs:
          spentMs(tenant, tenant.quota, event.at) +
          countedMs(tenant, tenant.quota, { from, to: event.at }),
      },
    };
  };

  return { ...state, tenants: state.tenants.map(chargeTenant) };
};

const setTenant = (state: State, event: EventOf<"TenantSet">): State => {
  const before = state.tenants.find(({ id }) => id === event.tenantId);
  const { quota } = event;

  const samePeriod =
    before !== undefined &&
    before.quota !== null &&
    quota !== null &&
    before.quota.periodMs === quota.periodMs &&
    before.quota.startsAt === quota.startsAt;

  const tenant: Tenant = {
    id: event.tenantId,
    meter: samePeriod
      ? before.meter
      : {
          countsFrom: event.at,
          periodStart:
            quota === null ? event.at : periodStartAt(quota, event.at),
          spentMs: 0,
        },
    quota,
    windows: event.windows,
  };

  return {
    ...state,
    tenants: [
      ...state.tenants.filter(({ id }) => id !== event.tenantId),
      tenant,
    ],
  };
};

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
      dropIfGone(
        changeCard(charge(state, released), released.card.cardId, (card) => ({
          ...card,
          freeSince: released.at,
          holder: null,
        })),
        released.jobId
      ),
    CardWentOffline: ({ cardId }) =>
      changeCard(state, cardId, (card) => ({ ...recall(card), online: false })),
    JobEnded: ({ jobId, reason }) =>
      dropIfGone(
        changeJob(state, jobId, (job) => ({
          ...job,
          phase: PhaseSchema.cases.Leaving.make({ reason }),
        })),
        jobId
      ),
    JobPaused: ({ jobId, reason }) => ({
      ...changeJob(state, jobId, (job) => ({
        ...job,
        phase: PhaseSchema.cases.Waiting.make({
          pausedBy: reason,
          turn: state.turn,
        }),
      })),
      turn: state.turn + 1,
    }),
    JobResized: ({ jobId, maximum, minimum }) =>
      changeJob(state, jobId, (job) => ({ ...job, maximum, minimum })),
    JobStarted: ({ at, cards, jobId }) => ({
      ...changeJob(grantAll(state, { at, cards, jobId }), jobId, (job) => ({
        ...job,
        phase: PhaseSchema.cases.Running.make({ since: at, turn: state.turn }),
      })),
      turn: state.turn + 1,
    }),
    JobSubmitted: ({ job }) => ({
      ...state,
      jobs: [
        ...state.jobs,
        {
          ...job,
          phase: PhaseSchema.cases.Waiting.make({
            pausedBy: null,
            turn: state.turn,
          }),
          place: state.turn,
        },
      ],
      turn: state.turn + 1,
    }),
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
