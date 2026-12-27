import { Array as Arr } from "effect";

import type { RatioCommand } from "../../src/commands.ts";
import { Command } from "../../src/commands.ts";
import { replay } from "../../src/evolve.ts";
import type { Card, Job, JobSpec, State } from "../../src/model.ts";
import {
  asCardId,
  asJobId,
  asTenantId,
  initialState,
  PhaseSchema,
} from "../../src/model.ts";
import { isRefusal } from "../../src/refusals.ts";
import { decideFully } from "./decision.ts";
import {
  cheapestPaused,
  holdsKept,
  littleTaken,
  minimumsKept,
  neverFlaps,
  offlineAsked,
  oneCollector,
  oneHolder,
  restsWell,
  sizes,
} from "./judge.ts";
import { ledgerOf, record } from "./ledger.ts";

const NOW = 0;

const MOST_WRONGS = 5;

type JobKind = Omit<JobSpec, "id">;

const smallSizes = [
  [1, 1],
  [1, 2],
  [2, 2],
] as const;

export const smallKinds: readonly JobKind[] = smallSizes.flatMap(
  ([minimum, maximum]) =>
    [0, 1, 2].flatMap((priority) =>
      [false, true].map((pausable) => ({
        holdMs: 0,
        maximum,
        minimum,
        pausable,
        priority,
        settleMs: 0,
        tenantId: asTenantId("studio"),
        weight: 1,
      }))
    )
);

const isLeaving = ({ phase }: Job) => PhaseSchema.guards.Leaving(phase);

const isRunning = ({ phase }: Job) => PhaseSchema.guards.Running(phase);

const turnOf = ({ phase }: Job) =>
  PhaseSchema.match(phase, {
    Leaving: () => -1,
    Running: ({ turn }) => turn,
    Waiting: ({ turn }) => turn,
  });

const reservedFor = ({ phase }: Job) =>
  PhaseSchema.guards.Waiting(phase) && phase.reserved ? 1 : 0;

const turnGroups = (jobs: readonly Job[]) => {
  const groups = new Map<string, number>();
  let group = 0;
  let wasRunning: boolean | null = null;

  for (const job of jobs.toSorted((a, b) => turnOf(a) - turnOf(b))) {
    if (!isLeaving(job)) {
      const running = isRunning(job);

      group += wasRunning === null || wasRunning === running ? 0 : 1;
      wasRunning = running;
      groups.set(job.id, group);
    }
  }

  return groups;
};

const cardKey = ({ holder, online }: Card) =>
  `${online ? "+" : "-"}${holder?.jobId ?? ""}${holder?.recalled === true ? "!" : ""}`;

const cardsHeld = (state: State, job: Job) =>
  state.cards.filter(({ holder }) => holder?.jobId === job.id).length;

const [leavingKind] = smallKinds;

const simplify = (state: State, allSeen: boolean): State => {
  const live = state.jobs.filter((job) => !isLeaving(job));

  const levels = [...new Set(live.map(({ priority }) => priority))].toSorted(
    (left, right) => left - right
  );

  const groups = turnGroups(live);

  const line = [
    ...live.toSorted(
      (left, right) =>
        left.priority - right.priority || left.place - right.place
    ),
    ...state.jobs
      .filter(isLeaving)
      .toSorted(
        (left, right) => cardsHeld(state, right) - cardsHeld(state, left)
      )
      .map((job) => ({ ...job, ...leavingKind })),
  ];

  const names = new Map(
    line.map(({ id }, index) => [id, asJobId(`job-${index}`)])
  );

  const rename = (id: Job["id"]) => names.get(id) ?? id;

  const jobs = line.map((job, index) => ({
    ...job,
    id: rename(job.id),
    phase: PhaseSchema.match(job.phase, {
      Leaving: (): Job["phase"] =>
        PhaseSchema.cases.Leaving.make({ reason: "finished" }),
      Running: (): Job["phase"] =>
        PhaseSchema.cases.Running.make({
          since: NOW,
          turn: groups.get(job.id) ?? 0,
        }),
      Waiting: ({ reserved }): Job["phase"] =>
        PhaseSchema.cases.Waiting.make({
          pausedBy: null,
          reserved,
          turn: groups.get(job.id) ?? 0,
        }),
    }),
    place: index,
    priority:
      allSeen && !isLeaving(job) ? levels.indexOf(job.priority) : job.priority,
  }));

  const cards = state.cards
    .map((card) => ({
      ...card,
      holder:
        card.holder === null
          ? null
          : { ...card.holder, jobId: rename(card.holder.jobId) },
      lease: 0,
    }))
    .toSorted((left, right) => (cardKey(left) < cardKey(right) ? -1 : 1))
    .map((card, index) => ({ ...card, id: asCardId(`card-${index}`) }));

  return {
    ...state,
    cards,
    ended: state.ended.map((_, index) => asJobId(`ended-${index}`)),
    jobs,
    turn: 10,
  };
};

const keyOf = (state: State) =>
  [
    state.ended.length,
    ...state.cards.map(cardKey),
    ...state.jobs.map(
      (job) =>
        `${job.phase._tag[0]}${reservedFor(job)}.${turnOf(job)}${job.minimum}${job.maximum}${job.priority}${job.pausable ? "p" : "k"}${job.weight}${job.holdMs}`
    ),
  ].join("/");

interface WalkOptions {
  readonly cards: number;
  readonly jobs: number;
  readonly mostStates: number;
  readonly kinds: readonly JobKind[];
}

interface Move {
  readonly command: RatioCommand;
  readonly helps: boolean;
}

const movesFrom = (
  state: State,
  { jobs, kinds }: WalkOptions
): readonly Move[] => {
  const seen = state.jobs.length + state.ended.length;
  const { cases } = Command;

  const jobSizes = Arr.dedupeWith(
    kinds,
    (left, right) =>
      left.minimum === right.minimum && left.maximum === right.maximum
  );

  return [
    ...(seen < jobs
      ? kinds.map((spec) => ({
          command: cases.Submit.make({ job: { ...spec, id: asJobId("new") } }),
          helps: true,
        }))
      : []),
    ...state.jobs.flatMap(({ id, phase }) => [
      {
        command: cases.Finish.make({ jobId: id }),
        helps: PhaseSchema.guards.Running(phase),
      },
      { command: cases.Cancel.make({ jobId: id }), helps: false },
      ...jobSizes.map(({ maximum, minimum }) => ({
        command: cases.Resize.make({ jobId: id, maximum, minimum }),
        helps: false,
      })),
    ]),
    ...state.cards.flatMap(({ holder, id, lease, online }) => [
      ...(holder === null
        ? []
        : [
            {
              command: cases.ConfirmRelease.make({
                cardId: id,
                jobId: holder.jobId,
                lease,
              }),
              helps: true,
            },
          ]),
      online
        ? { command: cases.CardOffline.make({ cardId: id }), helps: false }
        : { command: cases.CardOnline.make({ cardId: id }), helps: true },
    ]),
  ];
};

const wrongsAt = (state: State): readonly string[] => {
  const again = decideFully(state, Command.cases.Tick.make({}), NOW);

  const isQuiet = state.cards.every(
    ({ holder, online }) => !online || holder?.recalled !== true
  );

  return [
    ...(isRefusal(again) || again.length > 0 ? ["it never settles"] : []),
    ...(isQuiet ? restsWell(ledgerOf(state), NOW) : []),
  ];
};

const wrongsAfter = (before: State, command: RatioCommand) => {
  const events = decideFully(before, command, NOW);

  if (isRefusal(events) || events.length === 0) {
    return { next: before, wrongs: Arr.empty<string>() };
  }

  const after = ledgerOf(before);

  for (const event of events) {
    record(after, event);
  }

  const next = replay(before, events);
  const batch = { after, before: ledgerOf(before), events, now: NOW };

  return {
    next,
    wrongs: [
      ...oneHolder(batch),
      ...sizes(batch),
      ...minimumsKept(batch),
      ...holdsKept(batch),
      ...littleTaken(batch),
      ...cheapestPaused(batch),
      ...oneCollector(batch),
      ...offlineAsked(batch),
      ...neverFlaps(batch),
    ],
  };
};

export interface WalkReport {
  readonly moves: number;
  readonly states: number;
  readonly stuck: number;
  readonly wrongs: readonly string[];
}

const countStuck = (
  parents: readonly (readonly number[])[],
  done: readonly number[]
) => {
  const canFinish = new Set(done);
  const queue = [...done];

  for (let index = queue.pop(); index !== undefined; index = queue.pop()) {
    for (const parent of parents[index] ?? []) {
      if (!canFinish.has(parent)) {
        canFinish.add(parent);
        queue.push(parent);
      }
    }
  }

  return parents.length - canFinish.size;
};

export const walk = (options: WalkOptions): WalkReport => {
  let start = initialState;

  for (let card = 0; card < options.cards; card += 1) {
    const online = decideFully(
      start,
      Command.cases.CardOnline.make({ cardId: asCardId(`card-${card}`) }),
      NOW
    );

    start = isRefusal(online) ? start : replay(start, online);
  }

  const first = simplify(start, false);
  const states = [first];
  const known = new Map([[keyOf(first), 0]]);
  const parents: number[][] = [[]];
  const done: number[] = [];
  const wrongs: string[] = [];
  let moves = 0;

  const note = (found: readonly string[], where: () => string) => {
    if (found.length > 0 && wrongs.length < MOST_WRONGS) {
      wrongs.push(`${found.join("; ")} after ${where()}`);
    }
  };

  const visit = (state: State) => {
    const key = keyOf(state);
    const found = known.get(key);

    if (found !== undefined) {
      return found;
    }

    if (states.length >= options.mostStates) {
      throw new Error(
        `The walk gave up after ${options.mostStates} states. States it never saw could break a promise. Fix: raise \`mostStates\`.`
      );
    }

    known.set(key, states.length);
    states.push(state);
    parents.push([]);

    return states.length - 1;
  };

  for (let index = 0; index < states.length; index += 1) {
    const state = states[index] ?? start;

    if (state.ended.length === options.jobs) {
      done.push(index);
    }

    note(wrongsAt(state), () => JSON.stringify(state));

    for (const { command, helps } of movesFrom(state, options)) {
      const { next, wrongs: found } = wrongsAfter(state, command);

      note(
        found,
        () => `${JSON.stringify(command)} in ${JSON.stringify(state)}`
      );

      const target = visit(
        simplify(next, next.jobs.length + next.ended.length === options.jobs)
      );

      if (helps) {
        parents[target]?.push(index);
      }

      moves += 1;
    }
  }

  return {
    moves,
    states: states.length,
    stuck: countStuck(parents, done),
    wrongs,
  };
};
