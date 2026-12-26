import { Effect, Schema } from "effect";

import {
  Count,
  JobIdSchema,
  PositiveCount,
  Priority,
  TenantIdSchema,
} from "../src/model.ts";

const Minutes = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

const SomeMinutes = Schema.Finite.check(Schema.isGreaterThan(0));

const JobEntry = Schema.Struct({
  arrives: Minutes.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  frame: SomeMinutes.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  hold: Minutes.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  id: JobIdSchema,
  maximum: PositiveCount,
  minimum: PositiveCount.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  pausable: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false))
  ),
  priority: Priority.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  settle: Minutes.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  tenant: TenantIdSchema,
  weight: PositiveCount.pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
  work: Schema.optionalKey(SomeMinutes),
});

export type ScenarioJob = typeof JobEntry.Type;

const ScenarioTenant = Schema.Struct({
  id: TenantIdSchema,
  quota: Schema.optionalKey(
    Schema.Struct({ cardMinutes: Count, every: SomeMinutes })
  ),
  windows: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        from: Minutes,
        priority: Schema.optionalKey(Priority),
        to: Minutes,
      })
    )
  ),
});

const CrowdEntry = Schema.Struct({
  jobs: PositiveCount,
  seed: Schema.Int,
  tenants: Schema.NonEmptyArray(
    Schema.Struct({ id: Schema.NonEmptyString, priority: Priority })
  ),
});

export type Crowd = typeof CrowdEntry.Type;

export const Scenario = Schema.Struct({
  about: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  cards: PositiveCount,
  crowd: Schema.optionalKey(CrowdEntry),
  jobs: Schema.Array(JobEntry).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  tenants: Schema.Array(ScenarioTenant).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([]))
  ),
  title: Schema.NonEmptyString,
  until: Schema.optionalKey(SomeMinutes),
});

export type ScenarioPlan = typeof Scenario.Type;

export const readScenario = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Scenario)
);
