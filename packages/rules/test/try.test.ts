import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Option, Schema } from "effect";

import { Event } from "../src/events.ts";
import { cardMs } from "../src/meter.ts";
import { asTenantId } from "../src/model.ts";
import { plan } from "../src/plan.ts";
import { withCrowd } from "../try/crowd.ts";
import { loadScenario } from "../try/load.ts";
import type { Moment } from "../try/simulate.ts";
import { MINUTE, simulate } from "../try/simulate.ts";
import { narrate } from "../try/words.ts";

const holdings = (moments: readonly Moment[], jobId: string) => {
  const counts = moments.map(
    ({ state }) =>
      state.cards.filter(({ holder }) => holder?.jobId === jobId).length
  );

  return counts.filter((count, index) => count !== counts[index - 1]);
};

const startsOf = (moments: readonly Moment[], jobId: string) =>
  moments.flatMap(({ at, events }) =>
    events.some(
      (event) => Event.guards.JobStarted(event) && event.jobId === jobId
    )
      ? [at / MINUTE]
      : []
  );

const unfinished = (moments: readonly Moment[]) =>
  moments.filter(({ at, state }) => plan(state, at).length > 0);

const playOf = Effect.fnUntraced(function* playOf(name: string) {
  const moments = simulate(yield* loadScenario(name));

  expect(unfinished(moments)).toStrictEqual([]);

  return moments;
}, Effect.provide(NodeServices.layer));

describe("the scenarios to try", () => {
  it.effect("borrow: the guest has 4 cards, then 1, then 4 again", () =>
    Effect.gen(function* borrow() {
      const moments = yield* playOf("borrow");

      expect(holdings(moments, "guest")).toStrictEqual([4, 1, 4, 0]);
      expect(holdings(moments, "studio")).toStrictEqual([0, 3, 0]);

      expect(narrate(moments).map(({ text }) => text)).toContain(
        "guest gives back cards 2, 3 and 4 to studio"
      );
    })
  );

  it.effect("model: it takes all 4 or nothing, and starts only twice", () =>
    Effect.gen(function* model() {
      const moments = yield* playOf("model");

      expect(holdings(moments, "model")).toStrictEqual([0, 4, 0, 4]);
      expect(startsOf(moments, "model")).toStrictEqual([41, 111]);
    })
  );

  it.effect(
    "evening: the guest runs once its window opens, up to its quota",
    () =>
      Effect.gen(function* evening() {
        const moments = yield* playOf("evening");
        const events = moments.flatMap((moment) => moment.events);

        const used = cardMs(events, asTenantId("guest"), {
          from: 0,
          to: 200 * MINUTE,
        });

        expect(startsOf(moments, "guest")).toStrictEqual([60]);
        expect(used / MINUTE).toBeGreaterThanOrEqual(200);
        expect(used / MINUTE).toBeLessThan(200 + 4 * 3);
        expect(holdings(moments, "model")).toStrictEqual([0, 4, 0, 4]);
      })
  );

  it.effect.prop(
    "crowd: every job of any seed is served",
    { seed: Arbitrary.schema(Schema.Int) },
    ({ seed }) =>
      Effect.gen(function* crowd() {
        const empty = yield* loadScenario("crowd");
        const dealt = yield* withCrowd(empty, Option.some(seed));
        const moments = simulate(dealt);
        const last = moments.at(-1);

        expect(unfinished(moments)).toStrictEqual([]);
        expect(last?.state.ended).toHaveLength(40);
        expect(last?.state.jobs).toStrictEqual([]);
      }).pipe(Effect.provide(NodeServices.layer)),
    { arbitrary: { runs: 25 } }
  );
});
