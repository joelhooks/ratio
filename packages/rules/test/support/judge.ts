import type { EventOf, RatioEvent } from "../../src/events.ts";
import { Event } from "../../src/events.ts";
import {
  cardsOf,
  freeCards,
  isInHold,
  keptBy,
  lateIn,
  lineIn,
  onlineCount,
  pendingCount,
  periodAt,
  priorityOf,
  runningIn,
  stopOf,
  usedIn,
  wouldHoldUp,
} from "./facts.ts";
import type { Ledger, LedgerJob } from "./ledger.ts";
import { reservedFor } from "./ledger.ts";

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
      cardsOf(after, event.jobId).length >
        (after.jobs.get(event.jobId)?.spec.maximum ?? 0)
    ) {
      wrongs.push(`${event.jobId} was lent a card past its maximum`);
    }
  }

  return wrongs;
};

const isFairPause = (
  { after, before, events, now }: Batch,
  job: LedgerJob,
  event: {
    readonly reason: string;
    readonly wantedBy: string | null;
  }
) => {
  if (event.reason === "higher-priority") {
    const other = after.jobs.get(event.wantedBy ?? "");

    const hasStarted = events.some(
      (later) =>
        Event.guards.JobStarted(later) && later.jobId === event.wantedBy
    );

    return (
      job.spec.pausable &&
      other !== undefined &&
      (other.status === "waiting" || hasStarted) &&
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

  return recalls(events).flatMap(({ card, jobId, wantedBy }) => {
    const job = after.jobs.get(jobId);
    const isOnline = after.cards.get(card.cardId)?.online === true;

    if (job?.status !== "running" || resized.has(jobId) || !isOnline) {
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

const freeFor = (
  { after, now }: Batch,
  taker: LedgerJob,
  {
    others,
    paused,
  }: { readonly others: number; readonly paused: readonly LedgerJob[] }
) => {
  const mine = priorityOf(after, taker, now);
  const running = runningIn(after);

  const free =
    onlineCount(after) -
    others -
    sumOver([...running, ...paused], ({ spec }) => spec.minimum);

  const claimed = sumOver(running, (job) => {
    const theirs = priorityOf(after, job, now);
    const lent = keptBy(after, job.id) - job.spec.minimum;
    const onTheirWay = cardsOf(after, job.id).length - keptBy(after, job.id);

    if (theirs > mine) {
      return Math.max(lent, job.spec.maximum - job.spec.minimum - onTheirWay);
    }

    return theirs === mine && isInHold(job, now) ? lent : 0;
  });

  return Math.min(free, Math.max(0, free - claimed));
};

const setAsideFrom = ({ after, now }: Batch, taker: LedgerJob) => {
  const line = lineIn(after, now);

  return sumOver(line, (job) => {
    if (job === taker) {
      return 0;
    }

    return line.indexOf(job) < line.indexOf(taker)
      ? job.spec.minimum
      : reservedFor(job);
  });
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

      const paused = events.flatMap((other) => {
        const job =
          Event.guards.JobPaused(other) && other.wantedBy === event.wantedBy
            ? after.jobs.get(other.jobId)
            : undefined;

        return job === undefined ? [] : [job];
      });

      if (
        taker !== undefined &&
        victim !== undefined &&
        freeFor(batch, taker, {
          others: setAsideFrom(batch, taker),
          paused,
        }) +
          sumOver(paused, ({ spec }) => spec.minimum) -
          victim.spec.minimum >=
          taker.spec.minimum
      ) {
        wrongs.push(`${victim.id} was paused, and ${taker.id} didn't need it`);
      }
    }
  }

  const shrunk = recalls(events).filter(
    ({ card, jobId }) =>
      after.cards.get(card.cardId)?.online === true &&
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
    sumOver(lineIn(after, now), (job) =>
      priorityOf(after, job, now) >= lowest
        ? job.spec.minimum
        : reservedFor(job)
    ) +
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

const setsOf = (jobs: readonly LedgerJob[]) =>
  Array.from({ length: 2 ** jobs.length }, (_, mask) =>
    jobs.filter((_job, index) => Math.floor(mask / 2 ** index) % 2 === 1)
  );

const costOf = (
  { after, now }: Batch,
  set: readonly LedgerJob[],
  priorities: readonly number[]
) => [
  ...priorities.map((priority) =>
    sumOver(set, (job) =>
      priorityOf(after, job, now) === priority ? job.spec.minimum : 0
    )
  ),
  ...priorities.map(
    (priority) =>
      set.filter((job) => priorityOf(after, job, now) === priority).length
  ),
  ...priorities.flatMap((priority) => {
    const places = set
      .flatMap((job) =>
        priorityOf(after, job, now) === priority ? [-job.place] : []
      )
      .toSorted((left, right) => left - right);

    return [...places, ...Array.from({ length: 8 - places.length }, () => 0)];
  }),
];

const isCheaper = (left: readonly number[], right: readonly number[]) => {
  const index = left.findIndex((cost, at) => cost !== right[at]);

  return index !== -1 && (left[index] ?? 0) < (right[index] ?? 0);
};

export const cheapestPaused = (batch: Batch) => {
  const { after, before, events, now } = batch;

  const paused = events.filter(
    (event) =>
      Event.guards.JobPaused(event) && event.reason === "higher-priority"
  );

  const arrived = events.some(Event.guards.JobSubmitted);

  if (!arrived || pendingCount(before) > 0) {
    return [];
  }

  const takers = new Set(
    paused.flatMap((event) =>
      Event.guards.JobPaused(event) ? [String(event.wantedBy)] : []
    )
  );

  return [...takers].flatMap((id) => {
    const taker = after.jobs.get(id);

    if (taker === undefined) {
      return [`a job was paused for ${id}, which isn't there`];
    }

    const mine = priorityOf(after, taker, now);
    const line = lineIn(after, now);

    const isSettlingAhead = line
      .slice(0, line.indexOf(taker))
      .some(({ reserved, spec }) => !reserved && spec.settleMs > 0);

    if (isSettlingAhead) {
      return [];
    }

    const stopped = events.flatMap((event) =>
      Event.guards.JobPaused(event) && event.reason !== "higher-priority"
        ? [event.jobId]
        : []
    );

    const could = [...after.jobs.values()].filter(
      (job) =>
        before.jobs.get(job.id)?.status === "running" &&
        !stopped.some((jobId) => jobId === job.id) &&
        job.spec.pausable &&
        priorityOf(after, job, now) < mine
    );

    const picked = could.filter(({ status }) => status === "waiting");

    const free = freeFor(batch, taker, {
      others: sumOver(line, (job) =>
        job === taker || priorityOf(after, job, now) < mine
          ? 0
          : reservedFor(job)
      ),
      paused: picked,
    });

    const reach = free + sumOver(picked, ({ spec }) => spec.minimum);
    const needed = taker.spec.minimum - free;

    const priorities = [
      ...new Set(could.map((job) => priorityOf(after, job, now))),
    ].toSorted((left, right) => right - left);

    const cost = costOf(batch, picked, priorities);

    const better = setsOf(could).find(
      (set) =>
        sumOver(set, ({ spec }) => spec.minimum) >= needed &&
        isCheaper(costOf(batch, set, priorities), cost)
    );

    return [
      ...(reach < taker.spec.minimum
        ? [`${id} is still out of reach after a pause`]
        : []),
      ...(better === undefined
        ? []
        : [
            `${picked.map((job) => job.id).join(", ")} paused for ${id}, and ${better.map((job) => job.id).join(", ")} would do`,
          ]),
    ];
  });
};

export const pausedForSomebody = ({ after, events }: Batch) =>
  events.filter(Event.guards.JobPaused).flatMap(({ jobId, wantedBy }) => {
    const taker = after.jobs.get(wantedBy ?? "");
    const isPaid = taker?.reserved === true || taker?.status === "running";

    return wantedBy === null || isPaid
      ? []
      : [`${jobId} was paused for ${wantedBy}, which got nothing`];
  });

export const oneCollector = ({ after, before, events }: Batch) => {
  const isStillCollecting = (id: string) => {
    const job = after.jobs.get(id);

    return (
      job?.status === "waiting" &&
      job.spec.minimum > freeCards(after).length &&
      before.jobs.get(id)?.reserved !== true
    );
  };

  const named = new Set(
    [...recalls(events), ...events.filter(Event.guards.JobPaused)].flatMap(
      ({ wantedBy }) =>
        wantedBy !== null && isStillCollecting(wantedBy) ? [wantedBy] : []
    )
  );

  return named.size > 1
    ? [`cards were collected for ${[...named].join(" and ")} at once`]
    : [];
};

export const offlineAsked = ({ after }: Batch) =>
  [...after.cards.entries()].flatMap(([id, { holder, online }]) =>
    !online && holder !== null && holder.recalledAt === null
      ? [`${id} went offline and ${holder.job} was never asked for it`]
      : []
  );

export const neverFlaps = ({ events }: Batch) => {
  const seen = new Set<string>();

  return events.flatMap((event) => {
    if (
      !Event.guards.CardsReserved(event) &&
      !Event.guards.ReservationLost(event)
    ) {
      return [];
    }

    const isRepeat = seen.has(event.jobId);
    seen.add(event.jobId);

    return isRepeat
      ? [`cards came and went for ${event.jobId} in one decision`]
      : [];
  });
};

const roomFor = (
  { after, now }: Batch,
  job: LedgerJob,
  others: readonly LedgerJob[]
) => {
  const mine = priorityOf(after, job, now);

  const lent = sumOver(runningIn(after), (other) => {
    const theirs = priorityOf(after, other, now);

    if (other === job) {
      return 0;
    }

    if (theirs > mine) {
      return other.spec.maximum;
    }

    return theirs === mine && isInHold(other, now)
      ? keptBy(after, other.id)
      : other.spec.minimum;
  });

  return (
    onlineCount(after) - lent - sumOver(others, ({ spec }) => spec.minimum)
  );
};

const isOutOfReach = ({ after, now }: Batch, loser: LedgerJob) => {
  const mine = priorityOf(after, loser, now);

  const taken = sumOver(runningIn(after), (job) => {
    const theirs = priorityOf(after, job, now);

    if (theirs > mine) {
      return job.spec.maximum;
    }

    return theirs < mine && job.spec.pausable ? 0 : job.spec.minimum;
  });

  const ahead = lineIn(after, now).filter(
    (job) => job !== loser && priorityOf(after, job, now) > mine
  );

  return (
    onlineCount(after) - taken - sumOver(ahead, reservedFor) <
    loser.spec.minimum
  );
};

const wasNeeded = (batch: Batch, loser: LedgerJob) => {
  const { after, events, now } = batch;
  const line = lineIn(after, now).filter((job) => job !== loser);

  return events.some((event) => {
    const taker =
      Event.guards.CardsReserved(event) && event.jobId !== loser.id
        ? after.jobs.get(event.jobId)
        : undefined;

    if (
      taker === undefined ||
      priorityOf(after, taker, now) <= priorityOf(after, loser, now)
    ) {
      return false;
    }

    const others = line.filter((job) => {
      const ahead =
        priorityOf(after, job, now) - priorityOf(after, taker, now) ||
        taker.place - job.place;

      return job !== taker && (job.reserved || ahead > 0);
    });

    return roomFor(batch, taker, [...others, loser]) < taker.spec.minimum;
  });
};

const isTrueLoss = (
  batch: Batch,
  loser: LedgerJob,
  reason: EventOf<"ReservationLost">["reason"]
) => {
  const { after, events, now } = batch;
  const stop = stopOf(after, loser, now);
  const lostCard = events.some(Event.guards.CardWentOffline);

  if (reason === "not-allowed" || stop !== null) {
    return reason === "not-allowed" && stop !== null;
  }

  if (reason === "taken") {
    return wasNeeded(batch, loser) || isOutOfReach(batch, loser);
  }

  const canShrink =
    events.some(Event.guards.JobResized) ||
    [...after.tenants.values()].some(({ windows }) => windows !== null);

  return reason === "card-offline" ? lostCard : !lostCard && canShrink;
};

export const truthfulLosses = (batch: Batch) =>
  batch.events.filter(Event.guards.ReservationLost).flatMap((event) => {
    const loser = batch.after.jobs.get(event.jobId);

    return loser !== undefined && isTrueLoss(batch, loser, event.reason)
      ? []
      : [`${event.jobId} lost its kept cards, and ${event.reason} isn't why`];
  });

export const chargesRight = ({ after, events }: Batch) =>
  events.filter(Event.guards.CardReleased).flatMap(({ at, charge, jobId }) => {
    const use = after.uses.at(-1);
    const id = use?.tenant ?? "";
    const tenant = after.tenants.get(id);
    const period = tenant === undefined ? null : periodAt(tenant, at);

    if (use === undefined || period === null) {
      return charge === null ? [] : [`${jobId} was charged without a quota`];
    }

    const closed = after.uses.filter(
      ({ tenant: owner, to }) => owner === id && to >= period.from
    );

    let spentMs = 0;

    for (const { from, to } of closed) {
      spentMs += Math.max(0, to - Math.max(from, period.from));
    }

    const chargedMs = Math.max(0, use.to - Math.max(use.from, period.from));

    return charge?.chargedMs === chargedMs && charge.spentMs === spentMs
      ? []
      : [
          `${jobId} was charged ${charge?.chargedMs} of ${charge?.spentMs}, not ${chargedMs} of ${spentMs}`,
        ];
  });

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

const couldStart = (
  ledger: Ledger,
  {
    job,
    line,
    settling,
  }: {
    readonly job: LedgerJob;
    readonly line: readonly LedgerJob[];
    readonly settling: number;
  },
  now: number
) => {
  const free = freeCards(ledger).length;

  const ahead = sumOver(line.slice(0, line.indexOf(job)), (other) =>
    other.reserved || other.spec.minimum > free ? 0 : other.spec.minimum
  );

  const taken = settling + ahead;
  const fits = ahead === 0 || taken + job.spec.minimum <= free;

  return fits && isRipe(ledger, job, taken, now);
};

export const accountForIdle = (ledger: Ledger, now: number) => {
  const free = freeCards(ledger).length;
  const line = lineIn(ledger, now);
  const running = runningIn(ledger);
  const wrongs: string[] = [];
  let kept = false;
  let settling = 0;

  for (const job of line) {
    if (job.reserved) {
      if (couldStart(ledger, { job, line, settling }, now)) {
        wrongs.push(`${job.id} has cards kept for nothing`);
      }

      settling += reservedFor(job);
    }
  }

  const priorities = [
    ...new Set(
      [...line, ...running].map((job) => priorityOf(ledger, job, now))
    ),
  ].toSorted((left, right) => right - left);

  for (const priority of priorities) {
    for (const job of line) {
      const left = free - settling;

      if (
        job.reserved ||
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
      const cards = cardsOf(ledger, job.id).length + 1;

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
  const line = lineIn(ledger, now);
  const running = runningIn(ledger);
  const wrongs: string[] = [];
  let settling = sumOver(line, reservedFor);

  for (const job of line.filter(({ reserved }) => !reserved)) {
    const mine = priorityOf(ledger, job, now);

    const lower = sumOver(line, (other) =>
      priorityOf(ledger, other, now) < mine ? reservedFor(other) : 0
    );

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

    const reach = freeCards(ledger).length - settling + lower + lent;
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
      const cards = cardsOf(ledger, job.id).length + 1;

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
