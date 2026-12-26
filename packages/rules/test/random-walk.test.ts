import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";

import { asTenantId } from "../src/model.ts";
import { walk } from "./support/walk.ts";

const AnyKind = Schema.Struct({
  extra: Schema.Literals([0, 1, 2]),
  holdMs: Schema.Literals([0, 1000]),
  minimum: Schema.Literals([1, 2, 3]),
  pausable: Schema.Boolean,
  priority: Schema.Literals([0, 1, 2]),
  weight: Schema.Literals([1, 2, 3]),
});

const anyKinds = Arbitrary.array(Arbitrary.schema(AnyKind), {
  maxLength: 2,
  minLength: 1,
});

describe("every state of 3 cards and 3 jobs of one or two random kinds", () => {
  it.prop(
    "keeps every promise and can always finish every job",
    { kinds: anyKinds },
    ({ kinds }) => {
      const { stuck, wrongs } = walk({
        cards: 3,
        jobs: 3,
        mostStates: 200_000,
        kinds: kinds.map(({ extra, ...kind }) => ({
          ...kind,
          maximum: kind.minimum + extra,
          settleMs: 0,
          tenantId: asTenantId("studio"),
        })),
      });

      expect({ stuck, wrongs }).toStrictEqual({ stuck: 0, wrongs: [] });
    },
    { arbitrary: { runs: 6, size: 60 } }
  );
});
