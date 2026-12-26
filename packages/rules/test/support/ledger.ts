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
  step: number;
  readonly tenants: Map<string, LedgerTenant>;
  readonly uses: Use[];
  readonly wrongs: string[];
}

export const emptyLedger = (): Ledger => ({
  cards: new Map(),
  jobs: new Map(),
  step: 0,
  tenants: new Map(),
  uses: [],
  wrongs: [],
});

const statusOf = PhaseSchema.match({
  Leaving: () => ({ begun: 0, since: 0, status: "leaving" as const }),
  Running: ({ since, turn }) => ({
    begun: turn,
    since,
    status: "running" as const,
  }),
  Waiting: ({ turn }) => ({
    begun: turn,
    since: 0,
    status: "waiting" as const,
  }),
});

export const ledgerOf = (state: State): Ledger => {
  const ledger = emptyLedger();

  ledger.step = state.turn;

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
  job.since = at;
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
    CardWentOffline: ({ at, cardId }) => {
      const card = ledger.cards.get(cardId);

      if (card !== undefined) {
        card.online = false;

        if (card.holder !== null) {
          card.holder.recalledAt ??= at;
        }
      }
    },
    JobEnded: ({ at, jobId }) => {
      move(ledger, jobId, "leaving", at);
      forgetIfGone(ledger, jobId);
    },
    JobPaused: ({ at, jobId }) => {
      move(ledger, jobId, "waiting", at);
    },
    JobResized: ({ jobId, maximum, minimum }) => {
      const job = ledger.jobs.get(jobId);

      if (job !== undefined) {
        job.spec = { ...job.spec, maximum, minimum };
      }
    },
    JobStarted: ({ at, cards, jobId }) => {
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
    JobSubmitted: ({ at, job }) => {
      ledger.jobs.set(job.id, {
        begun: ledger.step,
        id: job.id,
        place: ledger.step,
        since: at,
        spec: job,
        status: "waiting",
      });
    },
    TenantSet: ({ at, quota, tenantId, windows }) => {
      const before = ledger.tenants.get(tenantId);

      const samePeriod =
        before !== undefined &&
        before.quota !== null &&
        quota !== null &&
        before.quota.periodMs === quota.periodMs &&
        before.quota.startsAt === quota.startsAt;

      ledger.tenants.set(tenantId, {
        countsFrom: samePeriod ? before.countsFrom : at,
        quota,
        setAt: at,
        windows,
      });
    },
  });
};
