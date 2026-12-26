import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Arbitrary from "effect/Arbitrary";

import { Command } from "../src/commands.ts";
import type { JobSpec } from "../src/model.ts";
import { asJobId, asTenantId, PhaseSchema } from "../src/model.ts";
import type { Play } from "./support/history.ts";
import { begin, letGo, send, tickUntil } from "./support/history.ts";

const SECOND = 1000;

const ROUNDS = 40;

const LONGEST = 8;

const Small = Schema.Struct({
  extra: Schema.Literals([0, 1, 3]),
  hold: Schema.Literals([0, 2, 6]),
  lasts: Schema.Literals([1, 3, 5, LONGEST]),
  pausable: Schema.Boolean,
  priority: Schema.Literals([0, 1]),
});

const crowd = Arbitrary.array(Arbitrary.schema(Small), {
  maxLength: ROUNDS,
  minLength: ROUNDS,
});

const jobOf = (
  id: string,
  small: typeof Small.Type,
  minimum: number
): JobSpec => ({
  holdMs: small.hold * SECOND,
  id: asJobId(id),
  maximum: minimum + small.extra,
  minimum,
  pausable: small.pausable,
  priority: small.priority,
  settleMs: 0,
  tenantId: asTenantId("lab"),
  weight: 1,
});

const submit = (play: Play, job: JobSpec) =>
  send(play, Command.cases.Submit.make({ job }));

const hasStarted = (play: Play, id: string) =>
  play.state.jobs.some(
    (job) => job.id === id && PhaseSchema.guards.Running(job.phase)
  );

describe("the line", () => {
  it.prop(
    "a big job starts once the jobs that were already running end, however many small ones keep coming",
    {
      big: Schema.Literals([2, 3, 4]),
      cards: Schema.Literals([2, 3, 4]),
      crowd,
      settle: Schema.Literals([0, 3]),
    },
    ({ big, cards, crowd: smalls, settle }) => {
      const play = begin(cards);
      const minimum = Math.min(big, cards);
      const startedAt = new Map<string, number>();
      let bigStarted = false;

      for (const [round, small] of smalls.entries()) {
        submit(play, jobOf(`small-${round}`, small, 1));

        if (round === cards) {
          submit(play, {
            ...jobOf("big", { ...small, priority: 1 }, minimum),
            settleMs: settle * SECOND,
          });
        }

        tickUntil(play, play.now + SECOND);
        send(play, Command.cases.Tick.make({}), play.now + SECOND);
        expect(letGo(play)).toBe(true);

        for (const [other, { lasts }] of smalls.slice(0, round + 1).entries()) {
          const id = `small-${other}`;

          if (hasStarted(play, id)) {
            const from = startedAt.get(id) ?? round;
            startedAt.set(id, from);

            if (round - from >= lasts) {
              send(play, Command.cases.Finish.make({ jobId: asJobId(id) }));
            }
          }
        }

        expect(letGo(play)).toBe(true);
        bigStarted ||= hasStarted(play, "big");
      }

      expect(bigStarted).toBe(true);
    },
    { arbitrary: { runs: 400, size: 60 } }
  );
});
