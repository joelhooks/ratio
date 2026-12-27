import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { Command } from "../../src/commands.ts";
import type { RatioEvent } from "../../src/events.ts";
import { evolve, replay } from "../../src/evolve.ts";
import type { State } from "../../src/model.ts";
import { asCardId, asJobId, asTenantId, PhaseSchema } from "../../src/model.ts";
import { mostRounds, plan } from "../../src/plan.ts";
import type { Play } from "./history.ts";
import { begin, letGo, send } from "./history.ts";

const BusyStep = Schema.Struct({
  extra: Schema.Literals([0, 0, 0, 1, 2, 8]),
  isFinish: Schema.Literals([false, false, false, true]),
  minimum: Schema.Literals([1, 1, 1, 2, 2, 3, 4, 7]),
  pausable: Schema.Literals([true, true, true, true, false]),
  pick: Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7]),
  priority: Schema.Literals([0, 0, 1, 1, 2, 3]),
  weight: Schema.Literals([1, 1, 3]),
});

export const busySteps = Arbitrary.array(Arbitrary.schema(BusyStep), {
  maxLength: 24,
  minLength: 10,
});

export const busyCards = Schema.Literals([2, 3, 4, 8, 8]);

const isRunning = (play: Play) =>
  play.state.jobs.filter(({ phase }) => PhaseSchema.guards.Running(phase));

const commandFor = (
  play: Play,
  step: typeof BusyStep.Type,
  cards: number,
  isFilling: boolean
) => {
  const running = isRunning(play);
  const ending = running[step.pick % Math.max(1, running.length)];

  if (step.isFinish && !isFilling && ending !== undefined) {
    return Command.cases.Finish.make({ jobId: ending.id });
  }

  const minimum = Math.min(step.minimum, cards);

  return Command.cases.Submit.make({
    job: {
      holdMs: 0,
      id: asJobId(`job-${play.state.turn}`),
      maximum: minimum + step.extra,
      minimum,
      pausable: step.pausable || isFilling,
      priority: isFilling ? 0 : step.priority,
      settleMs: 0,
      tenantId: asTenantId("lab"),
      weight: step.weight,
    },
  });
};

export interface Turn {
  readonly before: State;
  readonly events: readonly RatioEvent[];
  readonly first: readonly RatioEvent[];
}

export const runBusy = (
  cards: number,
  steps: readonly (typeof BusyStep.Type)[]
) => {
  const play = begin(cards);
  const turns: Turn[] = [];
  let settled = true;

  for (const [index, step] of steps.entries()) {
    const before = play.state;
    const from = play.events.length;

    send(play, commandFor(play, step, cards, index < cards / 2));

    const first = play.events.slice(from);

    settled &&= letGo(play);
    turns.push({ before, events: play.events.slice(from), first });
  }

  return { play, settled, turns };
};

export const roundsFor = ({ before, first }: Turn) => {
  const [cause] = first;
  let state = cause === undefined ? before : evolve(before, cause);
  const limit = mostRounds(state);
  let rounds = 0;

  for (
    let next = plan(state, state.clock);
    next.length > 0 && rounds <= limit;
    next = plan(state, state.clock)
  ) {
    state = replay(state, next);
    rounds += 1;
  }

  return { limit, rounds };
};

const LayeredStep = Schema.Struct({
  extra: Schema.Literals([0, 0, 1, 1, 2]),
  holdMs: Schema.Literals([0, 0, 0, 1000]),
  kind: Schema.Literals([
    "submit",
    "submit",
    "submit",
    "submit",
    "release",
    "release",
    "release",
    "finish",
    "resize",
    "card",
  ]),
  minimum: Schema.Literals([1, 1, 1, 2, 2, 3]),
  pausable: Schema.Literals([true, true, true, true, false]),
  pick: Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7]),
  priority: Schema.Literals([0, 1, 2, 3, 4]),
});

export const layeredSteps = Arbitrary.array(Arbitrary.schema(LayeredStep), {
  maxLength: 24,
  minLength: 8,
});

export const layeredCards = Schema.Literals([4, 5, 6, 8]);

const pickFrom = <A>(from: readonly A[], pick: number) =>
  from[pick % Math.max(1, from.length)];

const releaseFor = (play: Play, pick: number) => {
  const card = pickFrom(
    play.state.cards.filter(({ holder }) => holder?.recalled === true),
    pick
  );

  return card?.holder
    ? Command.cases.ConfirmRelease.make({
        cardId: card.id,
        jobId: card.holder.jobId,
        lease: card.lease,
      })
    : Command.cases.Tick.make({});
};

const layeredCommand = (
  play: Play,
  step: typeof LayeredStep.Type,
  cards: number
) => {
  const { cases } = Command;
  const { minimum, pick } = step;
  const maximum = minimum + step.extra;
  const job = pickFrom(play.state.jobs, pick);

  if (step.kind === "release") {
    return releaseFor(play, pick);
  }

  if (step.kind === "card") {
    const { id, online } = pickFrom(play.state.cards, pick) ?? {};

    return online === true && id !== undefined
      ? cases.CardOffline.make({ cardId: id })
      : cases.CardOnline.make({ cardId: id ?? asCardId("card-0") });
  }

  if (step.kind === "finish" && job !== undefined) {
    return cases.Finish.make({ jobId: job.id });
  }

  return step.kind === "resize" && job !== undefined
    ? cases.Resize.make({ jobId: job.id, maximum, minimum })
    : cases.Submit.make({
        job: {
          holdMs: step.holdMs,
          id: asJobId(`job-${play.state.turn}`),
          maximum,
          minimum: Math.min(minimum, cards),
          pausable: step.pausable,
          priority: step.priority,
          settleMs: 0,
          tenantId: asTenantId("lab"),
          weight: 1,
        },
      });
};

export const runLayered = (
  cards: number,
  steps: readonly (typeof LayeredStep.Type)[]
) => {
  const play = begin(cards);

  for (const step of steps) {
    send(play, layeredCommand(play, step, cards));
  }

  return play;
};
