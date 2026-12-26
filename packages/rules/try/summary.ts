import { Event } from "../src/events.ts";
import { cardMs } from "../src/meter.ts";
import type { JobSpec, TenantId } from "../src/model.ts";
import type { Moment } from "./simulate.ts";
import { clock } from "./words.ts";

const NAME_WIDTH = 10;

const NUMBER_WIDTH = 12;

const middleOf = (numbers: readonly number[]) =>
  numbers.toSorted((left, right) => left - right)[
    Math.floor(numbers.length / 2)
  ] ?? 0;

const percent = (part: number, whole: number) =>
  `${whole === 0 ? 0 : Math.round((part / whole) * 100)}%`;

const waitsOf = (moments: readonly Moment[]) => {
  const jobs = new Map<string, JobSpec>();
  const submitted = new Map<string, number>();
  const waits = new Map<string, number>();
  const events = moments.flatMap((moment) => moment.events);

  for (const event of events) {
    if (Event.guards.JobSubmitted(event)) {
      jobs.set(event.job.id, event.job);
      submitted.set(event.job.id, event.at);
    }

    if (Event.guards.JobStarted(event) && !waits.has(event.jobId)) {
      waits.set(event.jobId, event.at - (submitted.get(event.jobId) ?? 0));
    }
  }

  return [...jobs.values()].map((job) => ({
    job,
    wait: waits.get(job.id) ?? null,
  }));
};

const row = (cells: readonly string[]) =>
  cells
    .map((cell, index) =>
      index === 0 ? `  ${cell.padEnd(NAME_WIDTH)}` : cell.padStart(NUMBER_WIDTH)
    )
    .join("");

export const summarise = (moments: readonly Moment[]) => {
  const end = moments.at(-1)?.at ?? 0;
  const events = moments.flatMap((moment) => moment.events);
  const cards = moments.at(-1)?.state.cards.length ?? 0;
  const jobs = waitsOf(moments);
  const tenants = [...new Set(jobs.map(({ job }) => job.tenantId))].toSorted();

  const usedBy = (tenantId: TenantId) =>
    cardMs(events, tenantId, { from: 0, to: end });

  const used = tenants.reduce((total, tenant) => total + usedBy(tenant), 0);

  const started = jobs.flatMap(({ wait }) => (wait === null ? [] : [wait]));
  const pauses = events.filter(Event.guards.JobPaused).length;

  return [
    `  Cards were in use ${percent(used, end * cards)} of the time over ${clock(end)}.`,
    `  ${started.length} of ${jobs.length} jobs started. Jobs were paused ${pauses} ${pauses === 1 ? "time" : "times"}.`,
    "",
    row(["", "jobs", "usual wait", "worst wait", "card time", "share"]),
    ...tenants.map((tenant) => {
      const waits = jobs.flatMap(({ job, wait }) =>
        job.tenantId === tenant && wait !== null ? [wait] : []
      );

      return row([
        tenant,
        `${jobs.filter(({ job }) => job.tenantId === tenant).length}`,
        clock(middleOf(waits)),
        clock(Math.max(0, ...waits)),
        clock(usedBy(tenant)),
        percent(usedBy(tenant), used),
      ]);
    }),
  ];
};
