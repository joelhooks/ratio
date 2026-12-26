import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { smallKinds, walk } from "./support/walk.ts";

const MOST_STATES = 1_000_000;

const FEWEST_STATES = 50_000;

describe("every state of 2 cards and 3 jobs", () => {
  it.effect(
    "keeps every promise and can always finish every job",
    ({ annotate }) =>
      Effect.gen(function* everyState() {
        const { moves, states, stuck, wrongs } = walk({
          cards: 2,
          jobs: 3,
          mostStates: MOST_STATES,
          kinds: smallKinds,
        });

        yield* Effect.promise(() =>
          annotate(`${states} states, ${moves} moves`)
        );
        expect(wrongs).toStrictEqual([]);
        expect(stuck).toBe(0);
        expect(states).toBeGreaterThan(FEWEST_STATES);
      })
  );

  it("fails when it can't visit every state", () => {
    expect(() =>
      walk({ cards: 2, jobs: 3, mostStates: 100, kinds: smallKinds })
    ).toThrow("gave up");
  });
});
