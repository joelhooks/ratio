import { Match } from "effect";

import type { Lease, RatioEvent } from "../../src/events.ts";
import type { JobSpec, Quota, State, Window } from "../../src/model.ts";
import { PhaseSchema } from "../../src/model.ts";

export interface LedgerCard {
  freeSince: number;
  holder: {
    readonly job: string;
    recalledAt: number | null;
    readonly since: number;
  } | null;
  lease: number;
  online: boolean;
}

export interface LedgerJob {
  begun: number;
  readonly id: string;
  readonly place: number;
  reserved: boolean;
  since: number;
  spec: JobSpec;
  status: "leaving" | "running" | "waiting";
}

export interface LedgerTenant {
  readonly countsFrom: number;
  readonly quota: Quota | null;
  readonly setAt: number;
  readonly windows: readonly Window[] | null;
}

export interface Use {
  readonly from: number;
  readonly recalledAt: number;
  readonly tenant: string;
  readonly to: number;
}

export interface Ledger {
  readonly cards: Map<string, LedgerCard>;
  readonly jobs: Map<string, LedgerJob>;
  lastTurn: number;
  step: number;
  readonly tenants: Map<string, LedgerTenant>;
  readonly uses: Use[];
  readonly wrongs: string[];
}

export const emptyLedger = (): Ledger => ({
  cards: new Map(),
  jobs: new Map(),
  lastTurn: -1,
  step: 0,
  tenants: new Map(),
  uses: [],
  wrongs: [],
});

export const reservedFor = ({ reserved, spec }: LedgerJob) =>
  reserved ? spec.minimum : 0;

const statusOf = PhaseSchema.match({
  Leaving: () => ({
    begun: 0,
    reserved: false,
    since: 0,
    status: "leaving" as const,
  }),
  Running: ({ since, turn }) => ({
    begun: turn,
    reserved: false,
    since,
    status: "running" as const,
  }),
  Waiting: ({ reserved, turn }) => ({
    begun: turn,
    reserved,
    since: 0,
    status: "waiting" as const,
  }),
});

export const ledgerOf = (state: State): Ledger => {
  const ledger = emptyLedger();

  ledger.step = state.turn;
  ledger.lastTurn = state.turn - 1;

  for (const { freeSince, holder, id, lease, online } of state.cards) {
    ledger.cards.set(id, {
      freeSince,
      holder:
        holder === null
          ? null
          : {
              job: holder.jobId,
              recalledAt: holder.recalled ? holder.since : null,
              since: holder.since,
            },
      lease,
      online,
    });
  }

  for (const job of state.jobs) {
    ledger.jobs.set(job.id, {
      id: job.id,
      place: job.place,
      spec: job,
      ...statusOf(job.phase),
    });
  }

  return ledger;
};

const take = (ledger: Ledger, job: string, given: Lease, at: number) => {
  const card = ledger.cards.get(given.cardId);

  if (card === undefined || !card.online || card.holder !== null) {
    ledger.wrongs.push(`${job} was given ${given.cardId}, which wasn't free`);

    return;
  }

  if (given.lease <= card.lease) {
    ledger.wrongs.push(`${given.cardId} was given out on an old lease`);
  }

  card.holder = { job, recalledAt: null, since: at };
  card.lease = given.lease;
};

const move = (
  ledger: Ledger,
  id: string,
  status: LedgerJob["status"],
  at: number
) => {
  const job = ledger.jobs.get(id);

  if (job === undefined) {
    ledger.wrongs.push(`${id} is not a job`);

    return;
  }

  job.status = status;
  job.begun = ledger.step;
  job.reserved = false;
  job.since = at;
};

const passTurn = (ledger: Ledger, turn: number) => {
  if (turn <= ledger.lastTurn) {
    ledger.wrongs.push(`turn ${turn} came after turn ${ledger.lastTurn}`);
  }

  ledger.lastTurn = turn;
};

const checkReserved = (ledger: Ledger, taker: string) => {
  const free = [...ledger.cards.values()].filter(
    ({ holder, online }) => online && holder === null
  ).length;

  let reserved = 0;

  for (const job of ledger.jobs.values()) {
    reserved += reservedFor(job);
  }

  if (free < reserved) {
    ledger.wrongs.push(`${taker} borrowed a card kept for another job`);
  }
};

const forgetIfGone = (ledger: Ledger, id: string) => {
  const holds = [...ledger.cards.values()].some(
    ({ holder }) => holder?.job === id
  );

  if (!holds && ledger.jobs.get(id)?.status === "leaving") {
    ledger.jobs.delete(id);
  }
};

export const record = (ledger: Ledger, event: RatioEvent) => {
  ledger.step += 1;

  Match.valueTags(event, {
    CardCameOnline: ({ at, cardId }) => {
      const card = ledger.cards.get(cardId);

      ledger.cards.set(cardId, {
        freeSince: at,
        holder: card?.holder ?? null,
        lease: card?.lease ?? 0,
        online: true,
      });
    },
    CardGranted: ({ at, card, jobId }) => {
      if (ledger.jobs.get(jobId)?.status !== "running") {
        ledger.wrongs.push(`${jobId} was lent a card while not running`);
      }

      take(ledger, jobId, card, at);
      checkReserved(ledger, jobId);
    },
    CardRecalled: ({ at, card, jobId }) => {
      const held = ledger.cards.get(card.cardId);
      const holder = held?.holder;

      if (
        holder?.job !== jobId ||
        holder.recalledAt !== null ||
        held?.lease !== card.lease
      ) {
        ledger.wrongs.push(`${card.cardId} was recalled from ${jobId} wrongly`);

        return;
      }

      holder.recalledAt = at;
    },
    CardReleased: ({ at, card, jobId }) => {
      const held = ledger.cards.get(card.cardId);

      if (
        !held?.holder ||
        held.holder.job !== jobId ||
        held.holder.recalledAt === null ||
        held.lease !== card.lease
      ) {
        ledger.wrongs.push(`${card.cardId} was released by ${jobId} wrongly`);

        return;
      }

      ledger.uses.push({
        from: held.holder.since,
        recalledAt: held.holder.recalledAt,
        tenant: ledger.jobs.get(jobId)?.spec.tenantId ?? "",
        to: at,
      });

      held.holder = null;
      held.freeSince = at;
      forgetIfGone(ledger, jobId);
    },
    CardWentOffline: ({ cardId }) => {
      const card = ledger.cards.get(cardId);

      if (card !== undefined) {
        card.online = false;
      }
    },
    CardsReserved: ({ jobId }) => {
      const job = ledger.jobs.get(jobId);

      if (job?.status !== "waiting" || job.reserved) {
        ledger.wrongs.push(`cards were wrongly kept for ${jobId}`);

        return;
      }

      job.reserved = true;
    },
    JobEnded: ({ at, jobId }) => {
      move(ledger, jobId, "leaving", at);
      forgetIfGone(ledger, jobId);
    },
    JobPaused: ({ at, jobId, turn }) => {
      passTurn(ledger, turn);
      move(ledger, jobId, "waiting", at);
    },
    JobResized: ({ jobId, maximum, minimum }) => {
      const job = ledger.jobs.get(jobId);

      if (job !== undefined) {
        job.spec = { ...job.spec, maximum, minimum };
      }
    },
    JobStarted: ({ at, cards, jobId, turn }) => {
      passTurn(ledger, turn);

      if (
        [...ledger.cards.values()].some(({ holder }) => holder?.job === jobId)
      ) {
        ledger.wrongs.push(`${jobId} started before its last run let go`);
      }

      const settleMs = ledger.jobs.get(jobId)?.spec.settleMs ?? 0;

      move(ledger, jobId, "running", at);

      for (const card of cards) {
        if ((ledger.cards.get(card.cardId)?.freeSince ?? 0) + settleMs > at) {
          ledger.wrongs.push(
            `${jobId} started before its settle time was over`
          );
        }

        take(ledger, jobId, card, at);
      }
    },
    JobSubmitted: ({ at, job, place, turn }) => {
      passTurn(ledger, turn);

      if (place !== turn) {
        ledger.wrongs.push(
          `${job.id} joined the line at ${place}, not ${turn}`
        );
      }

      ledger.jobs.set(job.id, {
        begun: ledger.step,
        id: job.id,
        place: ledger.step,
        reserved: false,
        since: at,
        spec: job,
        status: "waiting",
      });
    },
    ReservationLost: ({ jobId }) => {
      const job = ledger.jobs.get(jobId);

      if (job?.reserved !== true) {
        ledger.wrongs.push(`${jobId} lost cards that weren't kept for it`);

        return;
      }

      job.reserved = false;
    },
    TenantSet: ({ at, quota, tenantId, windows }) => {
      const before = ledger.tenants.get(tenantId);

      const samePeriod =
        before !== undefined &&
        before.quota !== null &&
        quota !== null &&
        before.quota.periodMs === quota.periodMs &&
        Number.isInteger(
          (before.quota.startsAt - quota.startsAt) / quota.periodMs
        );

      ledger.tenants.set(tenantId, {
        countsFrom: samePeriod ? before.countsFrom : at,
        quota,
        setAt: at,
        windows,
      });
    },
  });
};
