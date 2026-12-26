import type { RatioEvent } from "../../src/events.ts";
import { Event } from "../../src/events.ts";
import {
  freeCards,
  isInHold,
  keptBy,
  lateIn,
  lineIn,
  onlineCount,
  onlineHeldBy,
  pendingCount,
  periodAt,
  priorityOf,
  runningIn,
  stopOf,
  usedIn,
  wouldHoldUp,
} from "./facts.ts";
import type { Ledger, LedgerJob } from "./ledger.ts";

export interface Batch {
  readonly after: Ledger;
  readonly before: Ledger;
  readonly events: readonly RatioEvent[];
  readonly now: number;
}

const idsOf = (
  events: readonly RatioEvent[],
  tag: "JobPaused" | "JobResized"
) =>
  new Set(
    events.flatMap((event) =>
      Event.guards[tag](event) ? [String(event.jobId)] : []
    )
  );

const sumOver = (
  jobs: readonly LedgerJob[],
  amountOf: (job: LedgerJob) => number
) => {
  let total = 0;

  for (const job of jobs) {
    total += amountOf(job);
  }

  return total;
};

const recalls = (events: readonly RatioEvent[]) =>
  events.filter(Event.guards.CardRecalled);

export const oneHolder = ({ after }: Batch) => after.wrongs;

export const sizes = ({ after, events }: Batch) => {
  const wrongs: string[] = [];

  for (const { id, spec, status } of after.jobs.values()) {
    const kept = keptBy(after, id);

    if (status === "running" && kept < spec.minimum) {
      wrongs.push(`${id} runs on ${kept}, under ${spec.minimum}`);
    }

    if (kept > spec.maximum) {
      wrongs.push(`${id} holds ${kept}, over ${spec.maximum}`);
    }

    if (status !== "running" && kept > 0) {
      wrongs.push(`${id} keeps ${kept} cards while ${status}`);
    }
  }

  for (const event of events) {
    if (Event.guards.JobStarted(event)) {
      const job = after.jobs.get(event.jobId);

      if (event.cards.length !== job?.spec.minimum) {
        wrongs.push(`${event.jobId} started on ${event.cards.length}`);
      }
    }

    if (
      Event.guards.CardGranted(event) &&
      onlineHeldBy(after, event.jobId) >
        (after.jobs.get(event.jobId)?.spec.maximum ?? 0)
    ) {
      wrongs.push(`${event.jobId} was lent a card past its maximum`);
    }
  }

  return wrongs;
};

const isFairPause = (
  { after, before, now }: Batch,
  job: LedgerJob,
  event: {
    readonly reason: string;
    readonly wantedBy: string | null;
  }
) => {
  if (event.reason === "higher-priority") {
    const other = after.jobs.get(event.wantedBy ?? "");

    return (
      job.spec.pausable &&
      other?.status === "waiting" &&
      priorityOf(after, other, now) > priorityOf(after, job, now)
    );
  }

  if (event.reason === "card-offline") {
    const lost = [...before.cards.entries()].filter(
      ([id, { holder, online }]) =>
        online && holder?.job === job.id && after.cards.get(id)?.online !== true
    ).length;

    return lost > 0 && keptBy(before, job.id) - lost < job.spec.minimum;
  }

  return stopOf(after, job, now) === event.reason;
};

export const minimumsKept = (batch: Batch) =>
  batch.events.flatMap((event) => {
    if (!Event.guards.JobPaused(event)) {
      return [];
    }

    const job = batch.after.jobs.get(event.jobId);

    return job !== undefined && isFairPause(batch, job, event)
      ? []
      : [`${event.jobId} was paused for ${event.reason} without cause`];
  });

export const holdsKept = ({ after, events, now }: Batch) => {
  const resized = idsOf(events, "JobResized");

  return recalls(events).flatMap(({ jobId, wantedBy }) => {
    const job = after.jobs.get(jobId);

    if (job?.status !== "running" || resized.has(jobId)) {
      return [];
    }

    const other = after.jobs.get(wantedBy ?? "");

    if (other === undefined) {
      return [`${jobId} was asked for a card that nobody wants`];
    }

    const lead = priorityOf(after, other, now) - priorityOf(after, job, now);

    return lead > 0 || (lead === 0 && !isInHold(job, now))
      ? []
      : [`${jobId} was shrunk by ${other.id}, which has no right to`];
  });
};

const leastReachOf = ({ after, now }: Batch, job: LedgerJob) => {
  const mine = priorityOf(after, job, now);
  const line = lineIn(after, now);

  const ahead = line
    .slice(0, line.indexOf(job))
    .reduce((total, { spec }) => total + spec.minimum, 0);

  const lost = sumOver(runningIn(after), (other) => {
    const theirs = priorityOf(after, other, now);

    if (theirs > mine) {
      return other.spec.maximum;
    }

    return theirs === mine && isInHold(other, now)
      ? keptBy(after, other.id)
      : other.spec.minimum;
  });

  return onlineCount(after) - ahead - lost;
};

export const littleTaken = (batch: Batch) => {
  const { after, events, now } = batch;
  const wrongs: string[] = [];

  for (const event of events) {
    if (
      Event.guards.JobPaused(event) &&
      event.reason === "higher-priority" &&
      event.wantedBy !== null
    ) {
      const taker = after.jobs.get(event.wantedBy);
      const victim = after.jobs.get(event.jobId);

      if (
        taker !== undefined &&
        victim !== undefined &&
        leastReachOf(batch, taker) - victim.spec.minimum >= taker.spec.minimum
      ) {
        wrongs.push(`${victim.id} was paused, and ${taker.id} didn't need it`);
      }
    }
  }

  const shrunk = recalls(events).filter(
    ({ jobId }) =>
      after.jobs.get(jobId)?.status === "running" &&
      !idsOf(events, "JobResized").has(jobId)
  );

  const lowest = Math.min(
    ...shrunk.flatMap(({ wantedBy }) => {
      const taker = after.jobs.get(wantedBy ?? "");

      return taker === undefined ? [] : [priorityOf(after, taker, now)];
    })
  );

  const wanted =
    lineIn(after, now)
      .filter((job) => priorityOf(after, job, now) >= lowest)
      .reduce((total, { spec }) => total + spec.minimum, 0) +
    runningIn(after).reduce(
      (total, { id, spec }) =>
        total +
        (shrunk.some(({ jobId }) => jobId === id)
          ? 0
          : spec.maximum - keptBy(after, id)),
      0
    );

  if (
    shrunk.length > 0 &&
    freeCards(after).length + pendingCount(after) > wanted
  ) {
    wrongs.push(`more cards were asked back than the ${wanted} wanted`);
  }

  return wrongs;
};

export const limitsKept = ({ after, events, now }: Batch) => [
  ...runningIn(after).flatMap((job) => {
    const stop = stopOf(after, job, now);

    return stop === null ? [] : [`${job.id} still runs, stopped by ${stop}`];
  }),
  ...events.flatMap((event) => {
    if (!Event.guards.JobStarted(event) && !Event.guards.CardGranted(event)) {
      return [];
    }

    const job = after.jobs.get(event.jobId);

    return job !== undefined && stopOf(after, job, now) !== null
      ? [`${event.jobId} was given cards while stopped`]
      : [];
  }),
];

export const quotaKept = ({ after, now }: Batch) =>
  [...after.tenants.entries()].flatMap(([id, tenant]) =>
    [now, now - 1].flatMap((at) => {
      const period = periodAt(tenant, at);

      if (period === null || period.from > now) {
        return [];
      }

      const usedBeforeSet = usedIn(
        after,
        id,
        { from: period.from, to: Math.min(tenant.setAt, period.to) },
        now
      );

      const over =
        usedIn(after, id, period, now) -
        lateIn(after, id, period, now) -
        after.cards.size -
        Math.max(period.limit, usedBeforeSet);

      return over > 0 ? [`${id} went ${over} ms over its quota`] : [];
    })
  );

const isRipe = (ledger: Ledger, job: LedgerJob, taken: number, now: number) =>
  freeCards(ledger)
    .map(({ freeSince }) => freeSince)
    .toSorted((left, right) => left - right)
    .slice(taken, taken + job.spec.minimum)
    .every((freeSince) => freeSince + job.spec.settleMs <= now);

export const accountForIdle = (ledger: Ledger, now: number) => {
  const free = freeCards(ledger).length;
  const line = lineIn(ledger, now);
  const running = runningIn(ledger);
  const wrongs: string[] = [];
  let kept = false;
  let settling = 0;

  const priorities = [
    ...new Set(
      [...line, ...running].map((job) => priorityOf(ledger, job, now))
    ),
  ].toSorted((left, right) => right - left);

  for (const priority of priorities) {
    for (const job of line) {
      const left = free - settling;

      if (
        priorityOf(ledger, job, now) !== priority ||
        job.spec.minimum > left
      ) {
        continue;
      }

      if (wouldHoldUp(ledger, { cards: job.spec.minimum, job }, now)) {
        kept = true;
      } else if (isRipe(ledger, job, settling, now)) {
        wrongs.push(`${job.id} could start on idle cards`);
      } else {
        settling += job.spec.minimum;
      }
    }

    for (const job of running) {
      const cards = keptBy(ledger, job.id) + 1;

      if (
        priorityOf(ledger, job, now) !== priority ||
        cards > job.spec.maximum ||
        free === settling
      ) {
        continue;
      }

      if (isInHold(job, now) && wouldHoldUp(ledger, { cards, job }, now)) {
        kept = true;
      } else {
        wrongs.push(`${job.id} could borrow an idle card`);
      }
    }
  }

  const left = free - settling;

  return {
    kept: kept ? left : 0,
    settling,
    unused: kept ? 0 : left,
    wrongs,
  };
};

const lineMoves = (ledger: Ledger, now: number) => {
  const running = runningIn(ledger);
  const wrongs: string[] = [];
  let settling = 0;

  for (const job of lineIn(ledger, now)) {
    const mine = priorityOf(ledger, job, now);

    const lent = sumOver(running, (other) => {
      const theirs = priorityOf(ledger, other, now);
      const borrowed = keptBy(ledger, other.id) - other.spec.minimum;

      if (theirs > mine || (theirs === mine && isInHold(other, now))) {
        return 0;
      }

      return theirs < mine && other.spec.pausable
        ? borrowed + other.spec.minimum
        : borrowed;
    });

    const reach = freeCards(ledger).length - settling + lent;
    const { minimum } = job.spec;

    if (reach < minimum || wouldHoldUp(ledger, { cards: minimum, job }, now)) {
      continue;
    }

    if (freeCards(ledger).length - settling >= minimum) {
      settling += minimum;
    } else {
      wrongs.push(`${job.id} waits, and ${reach} cards are in its reach`);
    }
  }

  return wrongs;
};

const sharesFair = (ledger: Ledger, now: number) => {
  const running = runningIn(ledger).map((job) => ({
    borrowed: keptBy(ledger, job.id) - job.spec.minimum,
    job,
    priority: priorityOf(ledger, job, now),
  }));

  return running.flatMap((owed) =>
    running.flatMap((over) => {
      const { job } = owed;
      const cards = keptBy(ledger, job.id) + 1;

      if (
        owed === over ||
        over.borrowed === 0 ||
        owed.priority < over.priority ||
        cards > job.spec.maximum ||
        (isInHold(job, now) && wouldHoldUp(ledger, { cards, job }, now))
      ) {
        return [];
      }

      if (owed.priority > over.priority) {
        return [`${job.id} could use a card that ${over.job.id} borrows`];
      }

      const isOwed =
        (owed.borrowed + 1) / job.spec.weight <
        over.borrowed / over.job.spec.weight;

      return isOwed && !isInHold(over.job, now)
        ? [`${job.id} is owed a card that ${over.job.id} borrows`]
        : [];
    })
  );
};

export const restsWell = (ledger: Ledger, now: number) => [
  ...accountForIdle(ledger, now).wrongs,
  ...lineMoves(ledger, now),
  ...sharesFair(ledger, now),
];
