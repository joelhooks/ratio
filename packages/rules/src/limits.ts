import type { Charge } from "./events.ts";
import type { Meter, Quota, State, Tenant, TenantId, Window } from "./model.ts";

const MS_PER_SECOND = 1000;

export const quotaMs = (quota: Quota) => quota.cardSeconds * MS_PER_SECOND;

export const periodStartAt = (quota: Quota, at: number) =>
  quota.startsAt +
  Math.floor((at - quota.startsAt) / quota.periodMs) * quota.periodMs;

export const countedMs = (
  tenant: Tenant,
  quota: Quota,
  held: { readonly from: number; readonly to: number }
) =>
  Math.max(
    0,
    held.to -
      Math.max(
        held.from,
        periodStartAt(quota, held.to),
        tenant.meter.countsFrom
      )
  );

export const spentMs = (tenant: Tenant, quota: Quota, now: number) =>
  tenant.meter.periodStart === periodStartAt(quota, now)
    ? tenant.meter.spentMs
    : 0;

export const holdsOf = (state: State, tenantId: TenantId) => {
  const jobIds = new Set(
    state.jobs.flatMap((job) => (job.tenantId === tenantId ? [job.id] : []))
  );

  return state.cards.flatMap(({ holder }) =>
    holder !== null && jobIds.has(holder.jobId) ? [holder] : []
  );
};

export const usedMs = (
  state: State,
  tenant: Tenant,
  quota: Quota,
  now: number
) =>
  holdsOf(state, tenant.id).reduce(
    (total, holder) =>
      total + countedMs(tenant, quota, { from: holder.since, to: now }),
    spentMs(tenant, quota, now)
  );

const priorityIn = (open: readonly Window[] | null, own: number) =>
  open === null || open.length === 0
    ? own
    : Math.max(...open.map(({ priority }) => priority ?? own));

export interface Standing {
  readonly priorityOf: (own: number) => number;
  readonly stoppedBy: "quota" | "window" | null;
}

export const standingOf = (
  state: State,
  tenant: Tenant | undefined,
  now: number
): Standing => {
  const open =
    tenant?.windows?.filter(
      ({ endsAt, startsAt }) => startsAt <= now && now < endsAt
    ) ?? null;

  const priorityOf = (own: number) => priorityIn(open, own);

  if (open?.length === 0) {
    return { priorityOf, stoppedBy: "window" };
  }

  const isSpent =
    tenant !== undefined &&
    tenant.quota !== null &&
    usedMs(state, tenant, tenant.quota, now) >= quotaMs(tenant.quota);

  return { priorityOf, stoppedBy: isSpent ? "quota" : null };
};

const isSameGrid = (before: Quota, after: Quota) =>
  before.periodMs === after.periodMs &&
  (after.startsAt - before.startsAt) % after.periodMs === 0;

export const meterFor = (
  before: Tenant | undefined,
  quota: Quota | null,
  at: number
): Meter => {
  if (
    before !== undefined &&
    before.quota !== null &&
    quota !== null &&
    isSameGrid(before.quota, quota)
  ) {
    return before.meter;
  }

  return {
    countsFrom: at,
    periodStart: quota === null ? at : periodStartAt(quota, at),
    spentMs: 0,
  };
};

export const chargeFor = (
  tenant: Tenant | undefined,
  since: number,
  at: number
): Charge | null => {
  if (tenant === undefined || tenant.quota === null) {
    return null;
  }

  const chargedMs = countedMs(tenant, tenant.quota, { from: since, to: at });

  return {
    chargedMs,
    periodStart: periodStartAt(tenant.quota, at),
    spentMs: spentMs(tenant, tenant.quota, at) + chargedMs,
  };
};
