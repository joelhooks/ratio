import type { Quota, State, Tenant, TenantId, Window } from "./model.ts";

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

const openWindow = (windows: readonly Window[], now: number) =>
  windows
    .filter((window) => window.startsAt <= now && now < window.endsAt)
    .toSorted(
      (left, right) =>
        (right.priority ?? Number.NEGATIVE_INFINITY) -
        (left.priority ?? Number.NEGATIVE_INFINITY)
    )
    .at(0);

export interface Standing {
  readonly priority: number | null;
  readonly stoppedBy: "quota" | "window" | null;
}

export const standingOf = (
  state: State,
  tenant: Tenant | undefined,
  now: number
): Standing => {
  if (tenant === undefined) {
    return { priority: null, stoppedBy: null };
  }

  const window =
    tenant.windows === null ? null : openWindow(tenant.windows, now);

  if (window === undefined) {
    return { priority: null, stoppedBy: "window" };
  }

  const priority = window?.priority ?? null;

  const spent =
    tenant.quota !== null &&
    usedMs(state, tenant, tenant.quota, now) >= quotaMs(tenant.quota);

  return { priority, stoppedBy: spent ? "quota" : null };
};
