import type { Ledger, LedgerJob, LedgerTenant } from "./ledger.ts";

export interface Span {
  readonly from: number;
  readonly to: number;
}

export const cardsOf = (ledger: Ledger, job: string) =>
  [...ledger.cards.values()].filter(({ holder }) => holder?.job === job);

export const keptBy = (ledger: Ledger, job: string) =>
  cardsOf(ledger, job).filter(
    ({ holder, online }) => online && holder?.recalledAt === null
  ).length;

export const onlineCount = (ledger: Ledger) =>
  [...ledger.cards.values()].filter(({ online }) => online).length;

export const freeCards = (ledger: Ledger) =>
  [...ledger.cards.entries()].flatMap(([id, card]) =>
    card.online && card.holder === null
      ? [{ freeSince: card.freeSince, id }]
      : []
  );

export const pendingCount = (ledger: Ledger) =>
  [...ledger.cards.values()].filter(
    ({ holder, online }) =>
      online && holder !== null && holder.recalledAt !== null
  ).length;

const overlap = (use: Span, span: Span) =>
  Math.max(0, Math.min(use.to, span.to) - Math.max(use.from, span.from));

export const usesOf = (ledger: Ledger, tenant: string, now: number) => [
  ...ledger.uses.filter((use) => use.tenant === tenant),
  ...[...ledger.cards.values()].flatMap(({ holder }) =>
    holder !== null && ledger.jobs.get(holder.job)?.spec.tenantId === tenant
      ? [
          {
            from: holder.since,
            recalledAt: holder.recalledAt ?? now,
            tenant,
            to: now,
          },
        ]
      : []
  ),
];

export const usedIn = (
  ledger: Ledger,
  tenant: string,
  span: Span,
  now: number
) =>
  usesOf(ledger, tenant, now).reduce(
    (total, use) => total + overlap(use, span),
    0
  );

export const lateIn = (
  ledger: Ledger,
  tenant: string,
  span: Span,
  now: number
) =>
  usesOf(ledger, tenant, now).reduce(
    (total, { recalledAt, to }) =>
      total + overlap({ from: recalledAt, to }, span),
    0
  );

export const periodAt = ({ countsFrom, quota }: LedgerTenant, now: number) => {
  if (quota === null) {
    return null;
  }

  let from = quota.startsAt;

  while (from > now) {
    from -= quota.periodMs;
  }

  while (from + quota.periodMs <= now) {
    from += quota.periodMs;
  }

  return {
    from: Math.max(from, countsFrom),
    limit: quota.cardSeconds * 1000,
    to: from + quota.periodMs,
  };
};

export const stopOf = (ledger: Ledger, job: LedgerJob, now: number) => {
  const tenant = ledger.tenants.get(job.spec.tenantId);

  if (tenant === undefined) {
    return null;
  }

  if (
    tenant.windows !== null &&
    !tenant.windows.some(
      ({ endsAt, startsAt }) => startsAt <= now && now < endsAt
    )
  ) {
    return "window";
  }

  const period = periodAt(tenant, now);

  return period !== null &&
    usedIn(ledger, job.spec.tenantId, period, now) >= period.limit
    ? "quota"
    : null;
};

export const priorityOf = (ledger: Ledger, job: LedgerJob, now: number) => {
  const open = (ledger.tenants.get(job.spec.tenantId)?.windows ?? []).flatMap(
    ({ endsAt, priority, startsAt }) =>
      startsAt <= now && now < endsAt ? [priority ?? job.spec.priority] : []
  );

  return open.length === 0 ? job.spec.priority : Math.max(...open);
};

export const isInHold = (job: LedgerJob, now: number) =>
  job.status === "running" && now < job.since + job.spec.holdMs;

export const runningIn = (ledger: Ledger) =>
  [...ledger.jobs.values()].filter(({ status }) => status === "running");

export const lineIn = (ledger: Ledger, now: number) =>
  [...ledger.jobs.values()]
    .filter(
      (job) =>
        job.status === "waiting" &&
        stopOf(ledger, job, now) === null &&
        job.spec.minimum <= onlineCount(ledger) &&
        cardsOf(ledger, job.id).every(({ online }) => online)
    )
    .toSorted(
      (left, right) =>
        priorityOf(ledger, right, now) - priorityOf(ledger, left, now) ||
        left.place - right.place
    );

const lostToJob = (
  ledger: Ledger,
  first: LedgerJob,
  taker: { readonly cards: number; readonly job: LedgerJob },
  now: number
) => {
  const { cards, job } = taker;
  const mine = priorityOf(ledger, first, now);
  const theirs = priorityOf(ledger, job, now);

  if (theirs > mine || (theirs === mine && job.place < first.place)) {
    return 0;
  }

  if (theirs < mine) {
    return job.spec.pausable ? 0 : job.spec.minimum;
  }

  return isInHold(job, now) ? cards : job.spec.minimum;
};

export const wouldHoldUp = (
  ledger: Ledger,
  taker: { readonly cards: number; readonly job: LedgerJob },
  now: number
) => {
  const line = lineIn(ledger, now);
  const { job } = taker;

  const first = line.find(({ reserved, spec }) => reserved < spec.minimum);

  if (first === undefined || first === job) {
    return false;
  }

  if (job.status === "running" && job.begun < first.begun) {
    return false;
  }

  const lost = lostToJob(ledger, first, taker, now);

  const promised = line.filter(
    ({ reserved, spec }) => reserved >= spec.minimum
  );

  const lostToOthers = [
    ...runningIn(ledger).filter((other) => other.begun > first.begun),
    ...promised,
  ]
    .filter((other) => other !== job)
    .reduce(
      (total, other) =>
        total +
        lostToJob(
          ledger,
          first,
          {
            cards: Math.max(other.spec.minimum, keptBy(ledger, other.id)),
            job: other,
          },
          now
        ),
      0
    );

  return (
    lost > 0 && onlineCount(ledger) - lost - lostToOthers < first.spec.minimum
  );
};
