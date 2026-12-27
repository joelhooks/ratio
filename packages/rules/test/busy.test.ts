import { describe, expect, it } from "@effect/vitest";

import { Event } from "../src/events.ts";
import type { Turn } from "./support/busy.ts";
import {
  busyCards,
  busySteps,
  layeredCards,
  layeredSteps,
  roundsFor,
  runBusy,
  runLayered,
} from "./support/busy.ts";
import { letGo } from "./support/history.ts";
import {
  cheapestPaused,
  holdsKept,
  littleTaken,
  minimumsKept,
  neverFlaps,
  oneCollector,
  oneHolder,
  pausedForSomebody,
  restsWell,
  sizes,
  truthfulLosses,
} from "./support/judge.ts";

const inputs = { cards: busyCards, history: busySteps };

const check = { arbitrary: { runs: 600, size: 60 } };

const pausedForNothing = ({ events }: Turn) =>
  events.flatMap((event, index) => {
    if (!Event.guards.JobPaused(event) || event.wantedBy === null) {
      return [];
    }

    const started = events
      .slice(index)
      .some(
        (later) =>
          Event.guards.JobStarted(later) && later.jobId === event.wantedBy
      );

    return started
      ? []
      : [
          `${event.jobId} was paused for ${event.wantedBy}, which never started`,
        ];
  });

describe("full cards and jobs that can be paused", () => {
  it.prop(
    "a paused job's cards go to the job it was paused for",
    inputs,
    ({ cards, history }) => {
      const { play, settled, turns } = runBusy(cards, history);

      expect(settled).toBe(true);
      expect(turns.flatMap(pausedForNothing)).toStrictEqual([]);
      expect(play.batches.flatMap(oneHolder)).toStrictEqual([]);
    },
    check
  );

  it.prop(
    "no cheaper set of jobs could have been paused",
    inputs,
    ({ cards, history }) => {
      const { play } = runBusy(cards, history);

      expect(play.batches.flatMap(cheapestPaused)).toStrictEqual([]);
    },
    check
  );

  it.prop(
    "cards are collected for one job at a time, and nobody gives up and starts again",
    inputs,
    ({ cards, history }) => {
      const { play, turns } = runBusy(cards, history);

      expect(play.batches.flatMap(oneCollector)).toStrictEqual([]);
      expect(play.batches.flatMap(neverFlaps)).toStrictEqual([]);

      for (const turn of turns) {
        const { limit, rounds } = roundsFor(turn);

        expect(rounds).toBeLessThanOrEqual(limit / 2);
      }
    },
    check
  );

  it.prop(
    "it rests with every job that can run running",
    inputs,
    ({ cards, history }) => {
      const { play } = runBusy(cards, history);

      expect(restsWell(play.ledger, play.now)).toStrictEqual([]);
    },
    check
  );
});

describe("five priorities, with cards on their way back", () => {
  it.prop(
    "nobody is paused for nothing, and kept cards are lost only for the reason given",
    { cards: layeredCards, history: layeredSteps },
    ({ cards, history }) => {
      const play = runLayered(cards, history);

      for (const promise of [
        oneHolder,
        sizes,
        minimumsKept,
        holdsKept,
        littleTaken,
        cheapestPaused,
        oneCollector,
        pausedForSomebody,
        neverFlaps,
        truthfulLosses,
      ]) {
        expect(play.batches.flatMap(promise)).toStrictEqual([]);
      }

      expect(letGo(play)).toBe(true);
      expect(restsWell(play.ledger, play.now)).toStrictEqual([]);
    },
    { arbitrary: { runs: 3000, size: 60 } }
  );
});
