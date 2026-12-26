import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Schema } from "effect";

import { shareOut } from "../src/sharing.ts";

const Sharer = Schema.Struct({
  borrowed: Schema.Literals([0, 0, 1, 2, 5]),
  more: Schema.Literals([0, 1, 3, 8]),
  weight: Schema.Literals([1, 1, 2, 3, 5]),
});

const sharers = Arbitrary.array(Arbitrary.schema(Sharer), {
  maxLength: 5,
  minLength: 1,
});

const spares = Schema.Literals([0, 1, 2, 3, 5, 8, 12]);

describe("sharing spare cards by weight", () => {
  it.prop(
    "uses every spare card it can, and leaves nobody owed one that another borrows",
    { sharers, spare: spares },
    ({ sharers: before, spare }) => {
      const shares = before.map(({ borrowed, more, weight }, place) => ({
        borrowed,
        inHold: false,
        place,
        room: borrowed + more,
        weight,
      }));

      shareOut(shares, spare, () => true);

      let lent = 0;
      let wanted = 0;

      for (const { borrowed, room } of shares) {
        lent += borrowed;
        wanted += room;
      }

      expect(lent).toBe(Math.min(spare, wanted));

      const owed = shares.filter((share) =>
        shares.some(
          (other) =>
            share.borrowed < share.room &&
            (share.borrowed + 1) / share.weight < other.borrowed / other.weight
        )
      );

      expect(owed).toStrictEqual([]);
    },
    { arbitrary: { runs: 1000, size: 60 } }
  );
});
