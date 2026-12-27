import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import type { RatioCommand } from "../src/commands.ts";
import { Command } from "../src/commands.ts";
import { Event } from "../src/events.ts";
import { Idle } from "../src/idle.ts";
import type { JobSpec, Quota, Window } from "../src/model.ts";
import { asCardId, asJobId, asTenantId, PhaseSchema } from "../src/model.ts";
import { nextTick } from "../src/next-tick.ts";
import { explainIdle } from "../src/plan.ts";
import { isRefusal } from "../src/refusals.ts";
import type { Play } from "./support/history.ts";
import { begin, letGo, send } from "./support/history.ts";

const { cases } = Command;

const tick = cases.Tick.make({});

const studio = asTenantId("studio");

const submit = (
  id: string,
  [minimum, maximum]: readonly [number, number],
  spec: Partial<JobSpec> = {}
) =>
  cases.Submit.make({
    job: {
      holdMs: 0,
      id: asJobId(id),
      maximum,
      minimum,
      pausable: false,
      priority: 0,
      settleMs: 0,
      tenantId: studio,
      weight: 1,
      ...spec,
    },
  });

const finish = (id: string) => cases.Finish.make({ jobId: asJobId(id) });

const offline = (card: number) =>
  cases.CardOffline.make({ cardId: asCardId(`card-${card}`) });

const online = (card: number) =>
  cases.CardOnline.make({ cardId: asCardId(`card-${card}`) });

const resize = (id: string, minimum: number, maximum: number) =>
  cases.Resize.make({ jobId: asJobId(id), maximum, minimum });

const setTenant = (
  quota: Quota | null,
  windows: readonly Window[] | null = null
) => cases.SetTenant.make({ quota, tenantId: studio, windows });

const release = (play: Play, card: number) => {
  const held = play.state.cards[card];

  return cases.ConfirmRelease.make({
    cardId: asCardId(`card-${card}`),
    jobId: held?.holder?.jobId ?? asJobId("nobody"),
    lease: held?.lease ?? 0,
  });
};

const playAll = (cards: number, commands: readonly RatioCommand[]) => {
  const play = begin(cards);

  for (const command of commands) {
    send(play, command);
    letGo(play);
  }

  return play;
};

const cardsOf = (play: Play, id: string) =>
  play.state.cards.filter(({ holder }) => holder?.jobId === id).length;

const refusalOf = (answer: ReturnType<typeof send>) =>
  isRefusal(answer) ? answer._tag : "accepted";

const isReserved = (play: Play, id: string) => {
  const phase = play.state.jobs.find((job) => job.id === id)?.phase;

  return (
    phase !== undefined && PhaseSchema.guards.Waiting(phase) && phase.reserved
  );
};

const lossesIn = (answer: ReturnType<typeof send>) =>
  isRefusal(answer)
    ? []
    : answer
        .filter(Event.guards.ReservationLost)
        .map(({ jobId, reason }) => [jobId, reason]);

const pausable = { pausable: true };

describe("cards kept for the job somebody was paused for", () => {
  it("a more important job can't borrow them", () => {
    const small = playAll(2, [
      submit("render", [1, 1], pausable),
      submit("top", [1, 2], { priority: 2 }),
      submit("model", [1, 1], { priority: 1 }),
    ]);

    expect(cardsOf(small, "model")).toBe(1);

    const big = playAll(8, [
      submit("render", [7, 7], pausable),
      submit("top", [1, 8], { priority: 2 }),
      submit("model", [3, 3], { priority: 1 }),
    ]);

    expect(cardsOf(big, "model")).toBe(3);
    expect(cardsOf(big, "top")).toBe(5);
  });

  it("one card that was already idle is kept too", () => {
    const play = begin(3);
    send(play, submit("render", [2, 2], pausable));
    send(play, submit("model", [3, 3], { priority: 1 }));
    send(play, submit("top", [1, 1], { priority: 0 }));

    expect(isReserved(play, "model")).toBe(true);
    expect(letGo(play)).toBe(true);
    expect(cardsOf(play, "model")).toBe(3);
  });

  it("go free when a more important job makes the minimum impossible", () => {
    const play = begin(2);
    send(play, submit("render", [2, 2], pausable));
    send(play, submit("model", [2, 2], { priority: 1 }));
    expect(isReserved(play, "model")).toBe(true);

    send(play, submit("urgent", [1, 2], { priority: 2 }));
    expect(isReserved(play, "model")).toBe(false);
    expect(letGo(play)).toBe(true);
    expect(cardsOf(play, "urgent")).toBe(2);
    expect(explainIdle(play.state, play.now)).toStrictEqual([]);

    expect(
      play.events.flatMap((event) =>
        Event.guards.ReservationLost(event) ? [event.reason] : []
      )
    ).toStrictEqual(["taken"]);
  });

  it("a more important job starts on one at once, and its equal pays it back", () => {
    const play = begin(6);
    send(play, submit("top", [1, 3], { priority: 2 }));
    send(play, submit("render", [2, 3], pausable));
    send(play, submit("model", [3, 3], { priority: 1 }));
    expect(isReserved(play, "model")).toBe(true);
    send(play, release(play, 3));

    const events = send(play, submit("urgent", [1, 1], { priority: 2 }));

    expect(cardsOf(play, "urgent")).toBe(1);
    expect(isReserved(play, "model")).toBe(true);

    expect(
      isRefusal(events) ? [] : events.filter(Event.guards.CardRecalled)
    ).toMatchObject([{ jobId: "top", wantedBy: "urgent" }]);
  });

  it("borrowed cards pay for a newcomer before kept ones, at every priority below it", () => {
    for (const hasReleased of [true, false]) {
      const play = begin(6);
      send(play, submit("top", [1, 3], { priority: 2 }));
      send(play, submit("render", [2, 3], pausable));
      send(play, submit("model", [3, 3], { priority: 1 }));

      if (hasReleased) {
        send(play, release(play, 3));
      }

      const events = send(play, submit("urgent", [1, 1], { priority: 3 }));

      expect(isReserved(play, "model")).toBe(true);
      expect(
        isRefusal(events) ? [] : events.filter(Event.guards.CardRecalled)
      ).toMatchObject([{ jobId: "top", wantedBy: "urgent" }]);

      letGo(play);
      expect(cardsOf(play, "urgent")).toBe(1);
      expect(cardsOf(play, "model")).toBe(3);
    }
  });

  it("nobody is paused for nothing when a newcomer arrives", () => {
    for (const hasReleased of [true, false]) {
      const play = begin(4);
      send(play, submit("render", [1, 1], pausable));
      send(play, submit("batch", [1, 2], { ...pausable, priority: 2 }));
      send(play, submit("model", [2, 2], { ...pausable, priority: 1 }));

      if (hasReleased) {
        send(play, release(play, 0));
      }

      send(play, submit("urgent", [1, 1], { ...pausable, priority: 3 }));
      letGo(play);

      expect(cardsOf(play, "urgent")).toBe(1);
      expect(cardsOf(play, "batch")).toBe(1);
      expect(cardsOf(play, "model")).toBe(2);
    }
  });

  it("a card that breaks isn't replaced by a more important job's", () => {
    const play = begin(6);
    send(play, submit("top", [1, 3], { priority: 2 }));
    send(play, submit("render", [2, 3], pausable));
    send(play, submit("model", [3, 3], { priority: 1 }));
    expect(isReserved(play, "model")).toBe(true);

    const events = send(play, offline(3));

    expect(isReserved(play, "model")).toBe(false);
    expect(cardsOf(play, "top")).toBe(3);

    expect(
      isRefusal(events) ? [] : events.findLast(Event.guards.ReservationLost)
    ).toMatchObject({ jobId: "model", reason: "card-offline" });
  });

  it("are kept once when a more important job shrinks at the same moment", () => {
    const play = begin(8);
    send(play, submit("top", [4, 7], { priority: 2 }));
    send(play, submit("model", [2, 2], { priority: 1 }));
    send(play, submit("render", [1, 1], pausable));

    const events = send(play, resize("top", 4, 6));

    expect(
      isRefusal(events) ? [] : events.filter(Event.guards.CardsReserved)
    ).toMatchObject([{ jobId: "model" }]);

    letGo(play);
    expect(cardsOf(play, "top")).toBe(6);
    expect(cardsOf(play, "model")).toBe(2);
  });

  it("a job's cards are kept while others are already on their way back", () => {
    const play = begin(4);
    send(play, submit("done", [1, 1], pausable));
    send(play, submit("old", [1, 1], pausable));
    send(play, submit("new", [1, 1], pausable));
    send(play, submit("batch", [1, 4], { ...pausable, priority: 2 }));
    send(play, finish("done"));
    send(play, submit("model", [2, 2], { ...pausable, priority: 1 }));

    expect(isReserved(play, "model")).toBe(true);

    letGo(play);
    expect(cardsOf(play, "model")).toBe(2);
    expect(cardsOf(play, "batch")).toBe(2);
  });

  it("a job that asks for more keeps its cards if it can still get them", () => {
    const play = begin(4);
    send(play, submit("old", [1, 1], pausable));
    send(play, submit("render", [2, 2], pausable));
    send(play, submit("model", [2, 2], { priority: 1 }));
    expect(isReserved(play, "model")).toBe(true);

    const events = send(play, resize("model", 4, 4));

    expect(
      isRefusal(events) ? [] : events.map(({ _tag }) => _tag)
    ).toStrictEqual([
      "JobResized",
      "JobPaused",
      "CardRecalled",
      "CardRecalled",
    ]);

    letGo(play);
    expect(cardsOf(play, "model")).toBe(4);
  });

  it("a job that asks for more than it can get loses them, out of reach", () => {
    const play = begin(4);
    send(play, submit("fixed", [1, 1]));
    send(play, submit("render", [2, 2], pausable));
    send(play, submit("model", [2, 2], { priority: 1 }));

    const events = send(play, resize("model", 4, 4));

    expect(lossesIn(events)).toStrictEqual([["model", "out-of-reach"]]);
    letGo(play);
    expect(cardsOf(play, "render")).toBe(2);
  });

  it("a job waiting on a card that goes offline loses them for that reason", () => {
    const play = begin(5);
    const lab = { ...pausable, tenantId: asTenantId("lab") };
    send(play, submit("model", [2, 2], { priority: 1 }));
    send(play, submit("render", [3, 3], lab));
    send(play, setTenant(null, []));
    send(play, setTenant(null, null));
    send(play, resize("model", 3, 3));
    expect(isReserved(play, "model")).toBe(true);

    expect(lossesIn(send(play, offline(0)))).toStrictEqual([
      ["model", "card-offline"],
    ]);
  });

  it("nobody is paused to make up for a lost card if somebody else takes the rest", () => {
    const play = begin(5);
    send(play, submit("top", [2, 2], { priority: 3 }));
    send(play, submit("old", [1, 1], pausable));
    send(play, submit("all", [5, 5], { priority: 3 }));
    send(play, submit("new", [1, 1], pausable));
    send(play, submit("urgent", [1, 1], { priority: 3 }));
    send(play, submit("model", [2, 2], { ...pausable, priority: 1 }));
    expect(isReserved(play, "model")).toBe(true);

    const events = send(play, offline(3));

    expect(lossesIn(events)).toStrictEqual([["model", "taken"]]);

    expect(
      isRefusal(events) ? [] : events.filter(Event.guards.JobPaused)
    ).toStrictEqual([]);

    letGo(play);
    expect(cardsOf(play, "urgent")).toBe(1);
    expect(cardsOf(play, "old")).toBe(1);
  });

  it("a borrowed card is asked back for a job with a right to it", () => {
    const top = { ...pausable, priority: 4 };
    const play = begin(8);
    send(play, submit("render", [2, 3], { ...pausable, priority: 1 }));
    send(play, submit("batch", [1, 3], top));
    send(play, submit("old", [1, 2], pausable));
    send(play, offline(7));
    send(play, submit("second", [2, 3], top));
    send(play, release(play, 5));
    send(play, submit("model", [1, 2], { ...pausable, priority: 3 }));
    send(play, release(play, 2));

    const events = send(play, submit("third", [3, 4], { priority: 4 }));

    expect(
      isRefusal(events)
        ? []
        : events
            .filter(Event.guards.CardRecalled)
            .filter(({ jobId }) => jobId === "batch")
            .map(({ wantedBy }) => wantedBy)
    ).toStrictEqual(["third"]);
  });

  it("aren't written as lost if the job has them again when the decision ends", () => {
    const play = begin(4);
    send(play, submit("old", [1, 1], pausable));
    send(play, submit("new", [1, 1], pausable));
    send(play, submit("model", [3, 3], { ...pausable, priority: 1 }));
    expect(isReserved(play, "model")).toBe(true);

    const events = send(play, submit("urgent", [1, 1], { priority: 2 }));

    expect(lossesIn(events)).toStrictEqual([]);
    expect(isReserved(play, "model")).toBe(true);
    expect(cardsOf(play, "urgent")).toBe(1);
  });

  it("stay kept when one pause pays for a lost card and a newcomer too", () => {
    const play = begin(5);
    const middle = { ...pausable, priority: 1 };
    send(play, submit("top", [2, 2], { priority: 4 }));
    send(play, submit("old", [2, 2], middle));
    send(play, submit("new", [1, 1], middle));
    send(play, submit("all", [5, 5], { priority: 4 }));
    send(play, submit("model", [1, 1], { ...pausable, priority: 2 }));
    send(play, submit("urgent", [1, 1], { priority: 3 }));
    expect(isReserved(play, "model")).toBe(true);
    expect(isReserved(play, "urgent")).toBe(false);

    expect(lossesIn(send(play, offline(4)))).toStrictEqual([]);
    expect(isReserved(play, "model")).toBe(true);
    expect(isReserved(play, "urgent")).toBe(true);
  });

  it("the last in line loses them first", () => {
    const start = () => {
      const play = begin(4);
      send(play, submit("old", [2, 2], pausable));
      send(play, submit("new", [2, 2], pausable));
      send(play, submit("first", [2, 2], { priority: 2, settleMs: 10 }));
      letGo(play);
      send(play, submit("second", [2, 2], { priority: 1 }));

      return play;
    };

    const broken = start();
    const taken = start();

    expect(lossesIn(send(broken, offline(0)))).toStrictEqual([
      ["second", "card-offline"],
    ]);

    expect(
      lossesIn(send(taken, submit("urgent", [1, 1], { priority: 3 })))
    ).toStrictEqual([["second", "taken"]]);

    expect(isReserved(broken, "first")).toBe(true);
    expect(isReserved(taken, "first")).toBe(true);
  });

  it("count when a later job could hold up the first in line", () => {
    const play = begin(8);
    send(play, submit("fixed", [4, 4], { priority: 2 }));
    send(play, submit("render", [2, 2], pausable));
    send(play, submit("first", [5, 5], { priority: 1 }));
    send(play, submit("helper", [1, 2], { priority: 1 }));
    send(play, submit("model", [2, 2], { priority: 1, settleMs: 10 }));

    expect(isReserved(play, "first")).toBe(false);
    expect(isReserved(play, "model")).toBe(true);

    expect(refusalOf(send(play, resize("helper", 2, 2)))).toBe(
      "WouldHoldUpAnother"
    );

    letGo(play);
    const events = send(play, submit("late", [1, 1], { priority: 1 }));

    expect(isRefusal(events) ? [] : events).toHaveLength(1);
  });

  it("the rest go free when the job asks for less", () => {
    const play = begin(3);
    send(play, submit("render", [3, 3], pausable));
    send(play, submit("model", [3, 3], { priority: 1, settleMs: 10 }));
    letGo(play);
    send(play, submit("extra", [2, 2], { priority: 1 }));
    expect(cardsOf(play, "extra")).toBe(0);

    send(play, resize("model", 1, 1));
    expect(isReserved(play, "model")).toBe(true);
    expect(cardsOf(play, "extra")).toBe(2);
  });

  it("go free when the job isn't allowed to run", () => {
    const play = begin(1);
    send(
      play,
      submit("render", [1, 1], { ...pausable, tenantId: asTenantId("lab") })
    );
    send(play, submit("model", [1, 1], { priority: 1, settleMs: 10 }));
    letGo(play);
    send(play, setTenant(null, []));

    expect(isReserved(play, "model")).toBe(false);
    expect(cardsOf(play, "render")).toBe(1);
  });
});

describe("who is paused", () => {
  it("one card is taken from the one-card job, not seven from the big one", () => {
    const play = playAll(8, [
      submit("small", [1, 1], pausable),
      submit("big", [7, 7], pausable),
      submit("urgent", [1, 1], { priority: 1 }),
    ]);

    expect(cardsOf(play, "big")).toBe(7);
    expect(cardsOf(play, "small")).toBe(0);
  });

  it("one job, when a more important one takes a loan inside its hold", () => {
    const play = begin(5);
    const high = { ...pausable, priority: 2 };
    send(play, submit("old", [1, 1], pausable));
    send(play, submit("new", [1, 1], pausable));
    send(play, submit("held", [1, 2], { ...high, holdMs: 100 }));
    send(play, submit("model", [1, 1], { ...high, settleMs: 7 }));
    send(play, submit("urgent", [1, 2], { ...pausable, priority: 3 }));

    expect(
      play.events.filter(Event.guards.JobPaused).map(({ jobId }) => jobId)
    ).toStrictEqual(["new"]);
  });

  it("two jobs of one card, not one of three", () => {
    const play = playAll(5, [
      submit("old", [1, 1], pausable),
      submit("new", [1, 1], pausable),
      submit("three", [3, 3], pausable),
      submit("model", [2, 2], { priority: 1 }),
    ]);

    expect(
      play.events.filter(Event.guards.JobPaused).map(({ jobId }) => jobId)
    ).toStrictEqual(["new", "old"]);
  });

  it("one job of two cards, not two of one card", () => {
    const play = playAll(4, [
      submit("old", [1, 1], pausable),
      submit("two", [2, 2], pausable),
      submit("new", [1, 1], pausable),
      submit("model", [2, 2], { priority: 1 }),
    ]);

    expect(
      play.events.filter(Event.guards.JobPaused).map(({ jobId }) => jobId)
    ).toStrictEqual(["two"]);
  });

  it("the least important first, then the newest", () => {
    const play = playAll(4, [
      submit("middle", [1, 1], { ...pausable, priority: 1 }),
      submit("old", [1, 1], pausable),
      submit("new", [1, 1], pausable),
      submit("fixed", [1, 1]),
      submit("urgent", [1, 1], { priority: 2 }),
    ]);

    expect(cardsOf(play, "middle")).toBe(1);
    expect(cardsOf(play, "old")).toBe(1);
    expect(cardsOf(play, "new")).toBe(0);

    expect(
      play.events.filter(Event.guards.JobPaused).map(({ jobId }) => jobId)
    ).toStrictEqual(["new"]);
  });

  it("a paused job keeps its place in line", () => {
    const play = playAll(1, [
      submit("render", [1, 1], pausable),
      submit("later", [1, 1]),
      submit("urgent", [1, 1], { priority: 1 }),
      finish("urgent"),
    ]);

    expect(cardsOf(play, "render")).toBe(1);
    expect(cardsOf(play, "later")).toBe(0);
  });

  it("a paused job waits for its old cards before it starts again", () => {
    const play = begin(2);
    send(play, submit("render", [1, 1], pausable));
    send(play, submit("urgent", [2, 2], { priority: 1 }));
    send(play, cases.Cancel.make({ jobId: asJobId("urgent") }));
    expect(cardsOf(play, "render")).toBe(1);

    letGo(play);
    expect(cardsOf(play, "render")).toBe(1);
    expect(play.state.cards[0]?.lease).toBe(2);
  });

  it("cards are collected for one waiting job at a time", () => {
    const play = begin(5);
    send(play, submit("guest", [1, 5]));
    send(play, submit("first", [2, 2]));

    const events = send(play, submit("second", [2, 2]));

    expect(
      isRefusal(events) ? [] : events.map(({ _tag }) => _tag)
    ).toStrictEqual(["JobSubmitted"]);

    letGo(play);
    expect(cardsOf(play, "first")).toBe(2);
    expect(cardsOf(play, "second")).toBe(2);
  });

  it("a hold doesn't stop a more important job", () => {
    const play = playAll(2, [
      submit("guest", [1, 2], { holdMs: 1000 }),
      submit("urgent", [1, 1], { priority: 1 }),
    ]);

    expect(cardsOf(play, "urgent")).toBe(1);
  });
});

describe("offline cards", () => {
  it("are asked for in the events", () => {
    const play = begin(2);
    send(play, submit("render", [1, 2]));
    const events = send(play, offline(1));

    expect(
      isRefusal(events) ? [] : events.map(({ _tag }) => _tag)
    ).toStrictEqual(["CardWentOffline", "CardRecalled"]);
  });

  it("count towards the maximum until they are let go", () => {
    const play = begin(3);
    send(play, submit("render", [1, 2]));
    send(play, offline(1));
    expect(cardsOf(play, "render")).toBe(2);

    send(play, online(1));
    expect(cardsOf(play, "render")).toBe(2);

    letGo(play);
    expect(cardsOf(play, "render")).toBe(2);
  });

  it("keep a paused job from starting again, and it holds nobody up", () => {
    const play = begin(4);
    send(play, submit("render", [2, 2], { priority: 1 }));
    send(play, submit("helper", [1, 1], pausable));
    send(play, offline(0));
    send(play, release(play, 1));
    expect(cardsOf(play, "render")).toBe(1);
    expect(cardsOf(play, "helper")).toBe(1);

    send(play, submit("small", [2, 2]));
    expect(cardsOf(play, "small")).toBe(2);

    send(play, release(play, 0));
    letGo(play);
    expect(cardsOf(play, "render")).toBe(0);

    send(play, finish("small"));
    letGo(play);
    expect(cardsOf(play, "render")).toBe(2);
  });
});

describe("asking when to tick", () => {
  const quota = { cardSeconds: 10, periodMs: 1_000_000, startsAt: 0 };

  it("answers now when it is asked too late", () => {
    const play = begin(1);
    send(play, setTenant(quota));
    send(play, submit("render", [1, 1]));

    expect(nextTick(play.state, 9999)).toStrictEqual(Option.some(10_000));
    expect(nextTick(play.state, 10_001)).toStrictEqual(Option.some(10_001));

    send(play, tick, 10_001);
    expect(nextTick(play.state, 10_001)).toStrictEqual(Option.some(1_000_000));
  });

  it("doesn't say now for a job that is blocked", () => {
    const play = begin(1);
    send(play, submit("render", [1, 1]));
    send(play, submit("model", [1, 1], { settleMs: 10 }));

    expect(nextTick(play.state, 5000)).toStrictEqual(Option.none());
  });

  it("names the moment a hold ends", () => {
    const play = begin(2);
    send(play, submit("guest", [1, 2], { holdMs: 1000 }));
    send(play, submit("render", [1, 1]));
    expect(nextTick(play.state, 0)).toStrictEqual(Option.some(1000));

    send(play, tick, 1000);
    letGo(play);
    expect(cardsOf(play, "render")).toBe(1);
  });

  it("names the moments a window opens and closes", () => {
    const play = begin(1);
    const windows = [{ endsAt: 500, priority: null, startsAt: 100 }];
    send(play, setTenant(null, windows));
    send(play, submit("render", [1, 1]));
    expect(nextTick(play.state, 0)).toStrictEqual(Option.some(100));

    send(play, tick, 100);
    expect(cardsOf(play, "render")).toBe(1);
    expect(nextTick(play.state, 100)).toStrictEqual(Option.some(500));

    send(play, tick, 500);
    letGo(play);
    expect(cardsOf(play, "render")).toBe(0);
  });

  it("counts cards on their way back towards the quota", () => {
    const play = begin(2);
    send(play, setTenant(quota));
    send(play, submit("render", [1, 1], pausable));
    send(play, submit("film", [1, 1], pausable));

    send(
      play,
      submit("urgent", [1, 1], { priority: 1, tenantId: asTenantId("lab") })
    );

    expect(nextTick(play.state, 0)).toStrictEqual(Option.some(5000));
  });
});

describe("finishing", () => {
  it("counts after the last card was let go", () => {
    const play = playAll(1, [
      submit("render", [1, 1], pausable),
      submit("urgent", [1, 1], { priority: 1 }),
    ]);

    expect(refusalOf(send(play, finish("render")))).toBe("accepted");
    expect(play.state.ended).toContain("render");
  });

  it("is refused for a job that never started", () => {
    const play = playAll(1, [submit("a", [1, 1]), submit("b", [1, 1])]);

    expect(refusalOf(send(play, finish("b")))).toBe("JobNeverStarted");
  });
});

describe("a tenant's limits", () => {
  const quota = { cardSeconds: 10, periodMs: 1_000_000, startsAt: 0 };

  const spend = () => {
    const play = begin(1);
    send(play, setTenant(quota));
    send(play, submit("render", [1, 1]));
    send(play, tick, 10_000);
    letGo(play);
    expect(cardsOf(play, "render")).toBe(0);

    return play;
  };

  it("moving the start by whole periods keeps the count", () => {
    const play = spend();
    send(play, setTenant({ ...quota, startsAt: -3_000_000 }));
    expect(cardsOf(play, "render")).toBe(0);
  });

  it("changing the period starts a new count", () => {
    const shifted = spend();
    send(shifted, setTenant({ ...quota, startsAt: 5 }));
    expect(cardsOf(shifted, "render")).toBe(1);

    const longer = spend();
    send(longer, setTenant({ ...quota, periodMs: 2_000_000 }));
    expect(cardsOf(longer, "render")).toBe(1);
  });

  it("the highest priority of overlapping windows wins", () => {
    const open = { endsAt: 100, startsAt: 0 };
    const plain = { ...open, priority: null };
    const numbered = (priority: number) => ({ ...open, priority });

    const winnerOf = (windows: readonly Window[]) => {
      const play = begin(1);
      send(
        play,
        submit("other", [1, 1], {
          ...pausable,
          priority: 3,
          tenantId: asTenantId("lab"),
        })
      );
      send(play, setTenant(null, windows));
      send(play, submit("render", [1, 1], { priority: 2 }));
      letGo(play);

      return play.state.cards[0]?.holder?.jobId;
    };

    expect(winnerOf([numbered(1), numbered(5)])).toBe("render");
    expect(winnerOf([numbered(5), numbered(1)])).toBe("render");
    expect(winnerOf([plain, numbered(1)])).toBe("other");
    expect(winnerOf([numbered(1)])).toBe("other");

    const own = begin(1);
    send(
      own,
      submit("other", [1, 1], {
        ...pausable,
        priority: 3,
        tenantId: asTenantId("lab"),
      })
    );
    send(own, setTenant(null, [plain, numbered(1)]));
    send(own, submit("render", [1, 1], { priority: 4 }));
    letGo(own);
    expect(cardsOf(own, "render")).toBe(1);
  });

  it("a window that never opens is refused", () => {
    const play = begin(1);

    for (const endsAt of [50, 100]) {
      const windows = [{ endsAt, priority: null, startsAt: 100 }];

      expect(refusalOf(send(play, setTenant(null, windows)))).toBe(
        "WindowNeverOpens"
      );
    }
  });

  it("a new period starts from nothing", () => {
    const play = spend();
    send(play, tick, 1_000_000);
    expect(cardsOf(play, "render")).toBe(1);
  });

  it("a job with no quota left keeps no card idle", () => {
    const play = spend();
    send(play, submit("other", [1, 1], { tenantId: asTenantId("lab") }));
    expect(cardsOf(play, "other")).toBe(1);
  });

  it("only the time inside the period is charged", () => {
    const play = begin(1);

    send(play, setTenant({ cardSeconds: 100, periodMs: 10_000, startsAt: 0 }));

    send(play, submit("render", [1, 1]));
    send(play, finish("render"), 12_000);
    send(play, release(play, 0));

    expect(play.events.at(-1)).toMatchObject({
      charge: { chargedMs: 2000, periodStart: 10_000, spentMs: 2000 },
    });
  });
});

const cardsOfLater = (holdMs: number) => {
  const play = begin(4);
  send(play, submit("base", [2, 2]));
  send(play, submit("first", [3, 3]));
  send(play, submit("later", [1, 2], { holdMs }));

  const held = cardsOf(play, "later");

  send(play, finish("base"));
  letGo(play);
  expect(cardsOf(play, "first")).toBe(3);

  return held;
};

describe("the first job in line", () => {
  it("isn't held up by a job that raises its minimum", () => {
    const play = begin(4);
    send(play, submit("base", [2, 2], { priority: 1 }));
    send(play, submit("first", [3, 3], { priority: 2 }));
    send(play, submit("later", [1, 2], { priority: 2 }));
    expect(cardsOf(play, "later")).toBe(2);

    expect(refusalOf(send(play, resize("later", 2, 2)))).toBe(
      "WouldHoldUpAnother"
    );
  });

  it("isn't held up by what a later job borrows inside its hold", () => {
    expect(cardsOfLater(0)).toBe(2);
    expect(cardsOfLater(1000)).toBe(1);
  });

  it("is named beside a card that is kept for it", () => {
    const play = begin(4);
    send(play, submit("base", [2, 2]));
    send(play, submit("first", [3, 3]));
    send(play, submit("later", [1, 2], { holdMs: 1000 }));

    expect(explainIdle(play.state, play.now)).toStrictEqual([
      Idle.cases.Kept.make({
        cardId: asCardId("card-3"),
        jobId: asJobId("first"),
      }),
    ]);
  });
});

describe("one decision", () => {
  it("starts every job it can, however many", () => {
    const opensAt = 1000;
    const play = begin(24);
    send(
      play,
      setTenant(null, [{ endsAt: 5000, priority: null, startsAt: opensAt }])
    );

    for (let index = 0; index < 24; index += 1) {
      send(play, submit(`job-${index}`, [1, 1]));
    }

    const events = send(play, tick, opensAt);

    expect(
      isRefusal(events) ? [] : events.filter(Event.guards.JobStarted)
    ).toHaveLength(24);
  });
});

describe("late and repeated commands", () => {
  it("a late command doesn't turn the clock back", () => {
    const play = begin(1);
    send(play, tick, 5000);
    send(play, submit("render", [1, 1]), 5000);
    send(play, finish("render"), 1000);

    expect(play.events.at(-1)?.at).toBe(5000);
  });

  it("a release from an old lease changes nothing", () => {
    const play = begin(1);
    send(play, submit("render", [1, 1], pausable));
    send(play, submit("urgent", [1, 1], { priority: 1 }));

    const old = release(play, 0);
    letGo(play);
    send(play, finish("urgent"));
    letGo(play);
    expect(cardsOf(play, "render")).toBe(1);

    expect(refusalOf(send(play, old))).toBe("StaleRelease");
  });

  it("every turn is given out once, in order", () => {
    const play = playAll(2, [
      submit("one", [1, 1], pausable),
      submit("two", [1, 1], pausable),
      submit("urgent", [2, 2], { priority: 1 }),
    ]);

    const turns = play.events.flatMap((event) =>
      "turn" in event ? [event.turn] : []
    );

    expect(turns).toStrictEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
});
