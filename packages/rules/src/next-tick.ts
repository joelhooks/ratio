import { Option } from "effect";

import { holdsOf, periodStartAt, quotaMs, usedMs } from "./limits.ts";
import type { Job, State, Tenant } from "./model.ts";
import { PhaseSchema } from "./model.ts";
import { plan } from "./plan.ts";

const quotaTimes = (state: State, tenant: Tenant, now: number) => {
  if (tenant.quota === null) {
    return [];
  }

  const { quota } = tenant;
  const left = quotaMs(quota) - usedMs(state, tenant, quota, now);
  const running = holdsOf(state, tenant.id).length;
  const renews = periodStartAt(quota, now) + quota.periodMs;

  return left > 0 && running > 0
    ? [renews, now + Math.ceil(left / running)]
    : [renews];
};

const windowTimes = ({ windows }: Tenant) =>
  (windows ?? []).flatMap(({ endsAt, startsAt }) => [startsAt, endsAt]);

const jobTimes = (state: State, job: Job) => {
  if (PhaseSchema.guards.Running(job.phase)) {
    return [job.phase.since + job.holdMs];
  }

  return PhaseSchema.guards.Waiting(job.phase)
    ? state.cards.map(({ freeSince }) => freeSince + job.settleMs)
    : [];
};

export const nextTick = (state: State, now: number): Option.Option<number> => {
  const at = Math.max(now, state.clock);

  if (plan(state, at).length > 0) {
    return Option.some(at);
  }

  const busy = new Set(state.jobs.map(({ tenantId }) => tenantId));

  const times = [
    ...state.jobs.flatMap((job) => jobTimes(state, job)),
    ...state.tenants
      .filter(({ id }) => busy.has(id))
      .flatMap((tenant) => [
        ...quotaTimes(state, tenant, at),
        ...windowTimes(tenant),
      ]),
  ].filter((time) => time > at);

  return times.length === 0 ? Option.none() : Option.some(Math.min(...times));
};
