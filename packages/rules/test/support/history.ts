import { Option, Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import type { RatioCommand } from "../../src/commands.ts";
import { Command } from "../../src/commands.ts";
import type { RatioEvent } from "../../src/events.ts";
import { Event } from "../../src/events.ts";
import { replay } from "../../src/evolve.ts";
import type { State } from "../../src/model.ts";
import {
  asCardId,
  asJobId,
  asTenantId,
  initialState,
} from "../../src/model.ts";
import { nextTick } from "../../src/next-tick.ts";
import { isRefusal } from "../../src/refusals.ts";
import { decideFully } from "./decision.ts";
import type { Batch } from "./judge.ts";
import type { Ledger } from "./ledger.ts";
import { emptyLedger, record } from "./ledger.ts";

const SECOND = 1000;

const StepSchema = Schema.Struct({
  card: Schema.Literals([0, 1, 2, 3]),
  extra: Schema.Literals([0, 0, 1, 2, 3]),
  hold: Schema.Literals([0, 0, 5, 20]),
  job: Schema.Literals([0, 1, 2, 3, 4, 5]),
  kind: Schema.Literals([
    "submit",
    "submit",
    "submit",
    "confirm",
    "confirm",
    "confirm",
    "confirm",
    "finish",
    "finish",
    "resize",
    "cancel",
    "tick",
    "offline",
    "online",
    "online",
    "tenant",
    "repeat",
    "stale",
  ]),
  minimum: Schema.Literals([1, 1, 2, 3, 4]),
  pausable: Schema.Boolean,
  priority: Schema.Literals([0, 1, 1, 2]),
  quota: Schema.NullOr(Schema.Literals([3, 10, 40])),
  settle: Schema.Literals([0, 0, 3]),
  wait: Schema.Literals([0, 0, 1, 2, 6, 15, -4]),
  weight: Schema.Literals([1, 1, 2, 3]),
  window: Schema.NullOr(Schema.Literals([5, 20])),
});

export type Step = typeof StepSchema.Type;

export const steps = Arbitrary.array(Arbitrary.schema(StepSchema), {
  maxLength: 60,
  minLength: 8,
});

export const cardCount = Schema.Literals([1, 2, 3, 4, 8]);

const tenantOf = (job: number) => asTenantId(`tenant-${job % 3}`);

const cardOf = (card: number) => asCardId(`card-${card}`);

export interface Play {
  readonly batches: Batch[];
  readonly events: RatioEvent[];
  ledger: Ledger;
  now: number;
  state: State;
}

export const send = (play: Play, command: RatioCommand, now = play.now) => {
  const events = decideFully(play.state, command, now);
  const at = Math.max(now, play.state.clock);

  play.now = Math.max(play.now, now);

  if (isRefusal(events)) {
    return events;
  }

  const before = structuredClone(play.ledger);

  for (const event of events) {
    record(play.ledger, event);
  }

  play.state = replay(play.state, events);
  play.events.push(...events);

  play.batches.push({
    after: structuredClone(play.ledger),
    before,
    events,
    now: at,
  });

  return events;
};

export const begin = (cards: number): Play => {
  const play: Play = {
    batches: [],
    events: [],
    ledger: emptyLedger(),
    now: 0,
    state: initialState,
  };

  for (let card = 0; card < cards; card += 1) {
    send(play, Command.cases.CardOnline.make({ cardId: cardOf(card) }));
  }

  return play;
};

const confirmFor = (play: Play, step: Step): RatioCommand => {
  const recalled = play.state.cards.filter(
    ({ holder }) => holder?.recalled === true
  );

  const picked = recalled[step.card % Math.max(1, recalled.length)];

  return Command.cases.ConfirmRelease.make({
    cardId: picked?.id ?? cardOf(step.card),
    jobId: picked?.holder?.jobId ?? asJobId(`job-${step.job}`),
    lease: picked?.lease ?? 1,
  });
};

const lateConfirmFor = (play: Play, step: Step): RatioCommand => {
  const released = play.events.filter(Event.guards.CardReleased);
  const old = released.at(-1 - step.card);

  return Command.cases.ConfirmRelease.make({
    cardId: old?.card.cardId ?? cardOf(step.card),
    jobId: old?.jobId ?? asJobId(`job-${step.job}`),
    lease: old?.card.lease ?? step.minimum,
  });
};

const commandFor = (
  play: Play,
  step: Step,
  {
    last,
    now,
    second,
  }: {
    readonly last: RatioCommand;
    readonly now: number;
    readonly second: number;
  }
): RatioCommand => {
  const { cases } = Command;
  const { jobs } = play.state;
  const jobId = jobs[step.job % Math.max(1, jobs.length)]?.id ?? asJobId("?");
  const cardId = cardOf(step.card);
  const maximum = step.minimum + step.extra;

  const byKind: Record<Step["kind"], () => RatioCommand> = {
    cancel: () => cases.Cancel.make({ jobId }),
    confirm: () => confirmFor(play, step),
    finish: () => cases.Finish.make({ jobId }),
    offline: () => cases.CardOffline.make({ cardId }),
    online: () => cases.CardOnline.make({ cardId }),
    repeat: () => last,
    resize: () => cases.Resize.make({ jobId, maximum, minimum: step.minimum }),
    stale: () => lateConfirmFor(play, step),
    submit: () =>
      cases.Submit.make({
        job: {
          holdMs: step.hold * second,
          id: asJobId(`job-${play.state.turn}`),
          maximum,
          minimum: step.minimum,
          pausable: step.pausable,
          priority: step.priority,
          settleMs: step.settle * second,
          tenantId: tenantOf(step.job),
          weight: step.weight,
        },
      }),
    tenant: () =>
      cases.SetTenant.make({
        quota:
          step.quota === null
            ? null
            : {
                cardSeconds: Math.ceil((step.quota * second) / SECOND),
                periodMs: 30 * second,
                startsAt: -7 * second,
              },
        tenantId: tenantOf(step.job),
        windows:
          step.window === null
            ? null
            : [
                {
                  endsAt: now + step.window * second,
                  priority: step.priority === 0 ? null : step.priority + 1,
                  startsAt: now + step.settle * second,
                },
                {
                  endsAt: now + 60 * second,
                  priority: null,
                  startsAt: now + 40 * second,
                },
                ...(step.card % 2 === 0
                  ? []
                  : [
                      {
                        endsAt: now + 12 * second,
                        priority: step.extra === 0 ? null : step.extra - 1,
                        startsAt: now + step.extra * second,
                      },
                    ]),
              ],
      }),
    tick: () => cases.Tick.make({}),
  };

  return byKind[step.kind]();
};

const tick = Command.cases.Tick.make({});

export const tickUntil = (play: Play, until: number) => {
  let last = Number.NEGATIVE_INFINITY;

  for (;;) {
    const due = Option.getOrElse(
      nextTick(play.state, play.now),
      () => Number.POSITIVE_INFINITY
    );

    if (due > until) {
      return;
    }

    if (due <= last) {
      throw new Error(`nextTick said ${due} again after a tick at ${last}`);
    }

    send(play, tick, due);
    last = due;
  }
};

export const tickEveryMoment = (play: Play, until: number) => {
  for (let { now } = play; now <= until; now += 1) {
    send(play, tick, now);
  }
};

export const run = (
  cards: number,
  history: readonly Step[],
  options: {
    readonly onTime: boolean;
    readonly second?: number;
    readonly tickTo?: typeof tickUntil;
  }
) => {
  const { onTime, second = SECOND, tickTo = tickUntil } = options;
  const play = begin(cards);
  let last: RatioCommand = tick;

  for (const step of history) {
    const wait = onTime ? Math.max(0, step.wait) : step.wait;
    const now = Math.max(0, play.now + wait * second);

    if (onTime) {
      tickTo(play, now);
    }

    last = commandFor(play, step, { last, now, second });
    send(play, last, now);
  }

  return play;
};

export const letGo = (play: Play) => {
  const mostRounds = 2 * play.state.jobs.length + play.state.cards.length + 2;
  let rounds = 0;

  for (;;) {
    const recalled = play.state.cards.filter(
      ({ holder }) => holder?.recalled === true
    );

    if (recalled.length === 0) {
      return rounds <= mostRounds;
    }

    if (rounds > mostRounds) {
      return false;
    }

    for (const { holder, id, lease } of recalled) {
      if (holder !== null) {
        send(
          play,
          Command.cases.ConfirmRelease.make({
            cardId: id,
            jobId: holder.jobId,
            lease,
          })
        );
      }
    }

    rounds += 1;
  }
};
