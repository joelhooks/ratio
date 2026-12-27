import { describe, expect, it } from "@effect/vitest";
import { Option, Schema } from "effect";

import { Command } from "../src/commands.ts";
import { replay } from "../src/evolve.ts";
import { Idle } from "../src/idle.ts";
import { cardMs } from "../src/meter.ts";
import { initialState, StateSchema } from "../src/model.ts";
import { nextTick } from "../src/next-tick.ts";
import { explainIdle } from "../src/plan.ts";
import { isRefusal } from "../src/refusals.ts";
import { decideFully } from "./support/decision.ts";
import { usedIn } from "./support/facts.ts";
import type { Play, Step } from "./support/history.ts";
import {
  cardCount,
  letGo,
  run,
  send,
  steps,
  tickEveryMoment,
  tickUntil,
} from "./support/history.ts";
import type { Batch } from "./support/judge.ts";
import {
  accountForIdle,
  chargesRight,
  cheapestPaused,
  holdsKept,
  limitsKept,
  littleTaken,
  minimumsKept,
  neverFlaps,
  offlineAsked,
  oneHolder,
  quotaKept,
  restsWell,
  sizes,
  truthfulLosses,
} from "./support/judge.ts";

const tick = Command.cases.Tick.make({});

const inputs = { cards: cardCount, history: steps };

const check = { arbitrary: { runs: 600, size: 60 } };

const holdsIn = (play: Play, promise: (batch: Batch) => readonly string[]) => {
  expect(play.batches.flatMap(promise)).toStrictEqual([]);
};

const everyWay = (cards: number, history: readonly Step[]) => [
  run(cards, history, { onTime: true }),
  run(cards, history, { onTime: false }),
];

describe("any history of commands, late, repeated or out of order", () => {
  it.prop(
    "a card is never with two jobs, and a recalled card waits for its release",
    inputs,
    ({ cards, history }) => {
      for (const play of everyWay(cards, history)) {
        holdsIn(play, oneHolder);
        holdsIn(play, offlineAsked);
      }
    },
    check
  );

  it.prop(
    "no job runs under its minimum or over its maximum",
    inputs,
    ({ cards, history }) => {
      for (const play of everyWay(cards, history)) {
        holdsIn(play, sizes);
      }
    },
    check
  );

  it.prop(
    "only a higher priority's minimum, an own limit or a lost card pauses a job",
    inputs,
    ({ cards, history }) => {
      for (const play of everyWay(cards, history)) {
        holdsIn(play, minimumsKept);
      }
    },
    check
  );

  it.prop(
    "only a job with the right to a borrowed card gets it back",
    inputs,
    ({ cards, history }) => {
      for (const play of everyWay(cards, history)) {
        holdsIn(play, holdsKept);
      }
    },
    check
  );

  it.prop(
    "no more is taken than somebody needs",
    inputs,
    ({ cards, history }) => {
      for (const play of everyWay(cards, history)) {
        holdsIn(play, littleTaken);
        holdsIn(play, cheapestPaused);
        holdsIn(play, neverFlaps);
        holdsIn(play, truthfulLosses);
      }
    },
    check
  );

  it.prop(
    "a stopped tenant's jobs are all asked to stop, and get nothing new",
    inputs,
    ({ cards, history }) => {
      for (const play of everyWay(cards, history)) {
        holdsIn(play, limitsKept);
      }
    },
    check
  );

  it.prop(
    "a tenant goes over its quota only by what was waiting to be let go",
    inputs,
    ({ cards, history }) => {
      holdsIn(run(cards, history, { onTime: true }), quotaKept);
    },
    check
  );

  it.prop(
    "once recalled cards are confirmed it settles, stays put and leaves no card idle without a reason",
    inputs,
    ({ cards, history }) => {
      const play = run(cards, history, { onTime: true });

      for (let stop = 0; stop < 6; stop += 1) {
        expect(letGo(play)).toBe(true);
        expect(decideFully(play.state, tick, play.now)).toStrictEqual([]);
        expect(restsWell(play.ledger, play.now)).toStrictEqual([]);

        const { kept, settling, unused } = accountForIdle(
          play.ledger,
          play.now
        );

        const reasons = explainIdle(play.state, play.now);

        expect({
          kept: reasons.filter(Idle.guards.Kept).length,
          settling: reasons.filter(Idle.guards.Settling).length,
          unused: reasons.filter(Idle.guards.NoUse).length,
        }).toStrictEqual({ kept, settling, unused });

        const due = nextTick(play.state, play.now);

        if (Option.isNone(due)) {
          return;
        }

        send(play, tick, due.value);
      }
    },
    check
  );

  it.prop(
    "nothing changes between one tick that is due and the next",
    { ...inputs, part: Schema.Literals([0, 0.3, 0.7, 1]) },
    ({ cards, history, part }) => {
      const { now, state } = run(cards, history, { onTime: true });

      const due = Option.getOrElse(nextTick(state, now), () => now + 100_000);
      const between = now + Math.floor((due - 1 - now) * part);

      expect(decideFully(state, tick, between)).toStrictEqual([]);
    },
    check
  );

  it.prop(
    "ticking only when a tick is due gives the same events as ticking every moment",
    inputs,
    ({ cards, history }) => {
      const when = { onTime: true, second: 40 };
      const due = run(cards, history, when);

      const always = run(cards, history, {
        ...when,
        tickTo: tickEveryMoment,
      });

      expect(due.events).toStrictEqual(always.events);
    },
    { arbitrary: { runs: 150, size: 60 } }
  );

  it.prop(
    "nextTick says now exactly when a tick would change something, however late it is asked",
    { ...inputs, late: Schema.Literals([0, 1, 700, 4000, 50_000]) },
    ({ cards, history, late }) => {
      const play = run(cards, history, { onTime: false });

      for (let ask = 0; ask < 4; ask += 1) {
        const now = Math.max(play.now, play.state.clock) + late;
        const answer = decideFully(play.state, tick, now);
        const due = Option.getOrNull(nextTick(play.state, now));

        expect(due === now).toBe(!isRefusal(answer) && answer.length > 0);
        send(play, tick, now);
        expect(Option.getOrNull(nextTick(play.state, now))).not.toBe(now);
        letGo(play);
      }
    },
    check
  );

  it.prop(
    "replaying the events gives the same state, and the state survives storage",
    inputs,
    ({ cards, history }) => {
      const { events, ledger, state } = run(cards, history, { onTime: false });
      const codec = Schema.fromJsonString(StateSchema);

      expect(replay(initialState, events)).toStrictEqual(state);

      expect(
        Schema.decodeSync(codec)(Schema.encodeSync(codec)(state))
      ).toStrictEqual(state);

      expect(
        state.cards.map(({ holder, id, lease, online }) => ({
          holder: holder?.jobId ?? null,
          id,
          lease,
          online,
          recalled: holder?.recalled ?? false,
        }))
      ).toStrictEqual(
        [...ledger.cards.entries()].map(([id, { holder, lease, online }]) => ({
          holder: holder?.job ?? null,
          id,
          lease,
          online,
          recalled: holder !== null && holder.recalledAt !== null,
        }))
      );
    },
    check
  );

  it.prop(
    "the meter counts from the grant to the confirmed release",
    inputs,
    ({ cards, history }) => {
      const play = run(cards, history, { onTime: false });
      const { events, ledger, now, state } = play;

      holdsIn(play, chargesRight);

      const span = { from: Math.floor(now / 3), to: now };

      for (const tenantId of new Set(state.jobs.map((job) => job.tenantId))) {
        expect(cardMs(events, tenantId, span)).toBe(
          usedIn(ledger, tenantId, span, now)
        );
      }
    },
    check
  );

  it.prop(
    "every job gets its turn once the others end",
    inputs,
    ({ cards, history }) => {
      const play = run(cards, history, { onTime: true });

      for (const { id } of play.state.tenants) {
        send(
          play,
          Command.cases.SetTenant.make({
            quota: null,
            tenantId: id,
            windows: null,
          })
        );
      }

      for (const { id } of play.state.cards) {
        send(play, Command.cases.CardOnline.make({ cardId: id }));
      }

      const jobs = play.state.jobs.length;

      for (let ended = 0; ended < jobs; ended += 1) {
        expect(letGo(play)).toBe(true);
        tickUntil(play, play.now + 60_000);
        letGo(play);

        const running = play.state.cards.find(({ holder }) => holder !== null);

        if (running?.holder) {
          send(play, Command.cases.Finish.make(running.holder));
        }
      }

      letGo(play);
      expect(play.state.jobs).toStrictEqual([]);
    },
    check
  );
});
