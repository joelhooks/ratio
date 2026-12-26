import { Effect, Option, Random } from "effect";

import { asJobId, asTenantId } from "../src/model.ts";
import type { Crowd, ScenarioJob, ScenarioPlan } from "./scenario.ts";

const MOST_GAP = 9;

const SHORTEST = 10;

const LONGEST = 90;

const dealJob = Effect.fnUntraced(function* dealJob(
  { tenants }: Crowd,
  cards: number,
  place: { readonly arrives: number; readonly index: number }
) {
  const tenant = yield* Random.choice(tenants);
  const minimum = yield* Random.nextIntBetween(1, Math.ceil(cards / 2));

  const maximum = yield* Random.nextIntBetween(minimum, cards);
  const isPicky = (yield* Random.nextIntBetween(0, 3)) === 0;

  const job: ScenarioJob = {
    arrives: place.arrives,
    frame: yield* Random.nextIntBetween(1, 4),
    hold: isPicky ? 10 : 0,
    id: asJobId(`${tenant.id}-${place.index + 1}`),
    maximum: isPicky ? minimum : maximum,
    minimum,
    pausable: yield* Random.nextBoolean,
    priority: tenant.priority,
    settle: isPicky ? 3 : 0,
    tenant: asTenantId(tenant.id),
    weight: 1,
    work: yield* Random.nextIntBetween(SHORTEST, LONGEST),
  };

  return job;
});

const deal = Effect.fnUntraced(function* deal(crowd: Crowd, cards: number) {
  const jobs: ScenarioJob[] = [];
  let arrives = 0;

  for (let index = 0; index < crowd.jobs; index += 1) {
    jobs.push(yield* dealJob(crowd, cards, { arrives, index }));
    arrives += yield* Random.nextIntBetween(0, MOST_GAP);
  }

  return jobs;
});

export const withCrowd = Effect.fn("Try.withCrowd")(function* withCrowd(
  plan: ScenarioPlan,
  seed: Option.Option<number>
) {
  const { crowd } = plan;

  if (crowd === undefined) {
    return plan;
  }

  const chosen = Option.getOrElse(seed, () => crowd.seed);

  const dealt = yield* deal(crowd, plan.cards).pipe(
    Random.withSeed(`${chosen}`)
  );

  return {
    ...plan,
    jobs: [...plan.jobs, ...dealt],
    title: `${plan.title}, seed ${chosen}`,
  };
});
