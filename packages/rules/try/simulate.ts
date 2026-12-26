import { Option } from "effect";

import type { RatioCommand } from "../src/commands.ts";
import { Command } from "../src/commands.ts";
import { decide } from "../src/decide.ts";
import type { RatioEvent } from "../src/events.ts";
import { replay } from "../src/evolve.ts";
import type { IdleCard } from "../src/idle.ts";
import type { JobId, State } from "../src/model.ts";
import { asCardId, initialState, PhaseSchema } from "../src/model.ts";
import { nextTick } from "../src/next-tick.ts";
import { explainIdle } from "../src/plan.ts";
import type { Refusal } from "../src/refusals.ts";
import { isRefusal } from "../src/refusals.ts";
import type { ScenarioJob, ScenarioPlan } from "./scenario.ts";

export const MINUTE = 60_000;

const MOST_STEPS = 10_000;

const MOST_MOMENTS = 100_000;

export interface Moment {
  readonly at: number;
  readonly events: readonly RatioEvent[];
  readonly idle: readonly IdleCard[];
  readonly refusals: readonly Refusal[];
  readonly state: State;
}

interface Progress {
  done: number;
  readonly job: ScenarioJob;
  startedAt: number;
}

const ms = (minutes: number) => Math.round(minutes * MINUTE);

const heldBy = (state: State, id: JobId) =>
  state.cards.filter(({ holder }) => holder?.jobId === id);

const leftOf = ({ done, job }: Progress) =>
  job.work === undefined ? Number.POSITIVE_INFINITY : ms(job.work) - done;

class Simulation {
  readonly #arriving: ScenarioJob[];
  readonly #moments: Moment[] = [];
  readonly #progress = new Map<JobId, Progress>();
  readonly #until: number;
  #events: RatioEvent[] = [];
  #now = 0;
  #refusals: Refusal[] = [];
  #state = initialState;

  constructor(plan: ScenarioPlan) {
    this.#arriving = plan.jobs.toSorted(
      (left, right) => left.arrives - right.arrives
    );

    this.#until =
      plan.until === undefined ? Number.POSITIVE_INFINITY : ms(plan.until);

    for (let card = 1; card <= plan.cards; card += 1) {
      this.#send(
        Command.cases.CardOnline.make({ cardId: asCardId(`${card}`) })
      );
    }

    for (const { id, quota, windows } of plan.tenants) {
      this.#send(
        Command.cases.SetTenant.make({
          quota:
            quota === undefined
              ? null
              : {
                  cardSeconds: quota.cardMinutes * 60,
                  periodMs: ms(quota.every),
                  startsAt: 0,
                },
          tenantId: id,
          windows:
            windows?.map(({ from, priority, to }) => ({
              endsAt: ms(to),
              priority: priority ?? null,
              startsAt: ms(from),
            })) ?? null,
        })
      );
    }
  }

  run(): readonly Moment[] {
    this.#settleMoment();

    for (let moment = 0; moment < MOST_MOMENTS; moment += 1) {
      const next = this.#nextMoment();

      if (next > this.#until || next === Number.POSITIVE_INFINITY) {
        return this.#moments;
      }

      this.#work(next - this.#now);
      this.#now = next;
      this.#settleMoment();
    }

    throw new Error(
      `It still isn't over after ${MOST_MOMENTS} changes, so some job may never get its cards. Set \`until\` to stop at a given minute`
    );
  }

  #send(command: RatioCommand) {
    const events = decide(this.#state, command, this.#now);

    if (isRefusal(events)) {
      this.#refusals.push(events);

      return;
    }

    this.#events.push(...events);
    this.#state = replay(this.#state, events);
  }

  #work(elapsed: number) {
    for (const [id, progress] of this.#progress) {
      progress.done += heldBy(this.#state, id).length * elapsed;
    }
  }

  #stopOf(progress: Progress) {
    const frame = ms(progress.job.frame);

    return (
      progress.startedAt +
      Math.ceil((this.#now - progress.startedAt) / frame) * frame
    );
  }

  #nextMoment() {
    const times = [this.#until, ms(this.#arriving[0]?.arrives ?? Infinity)];

    for (const [id, progress] of this.#progress) {
      const held = heldBy(this.#state, id);

      if (held.length > 0) {
        times.push(this.#now + Math.ceil(leftOf(progress) / held.length));
      }

      if (held.some(({ holder }) => holder?.recalled === true)) {
        times.push(this.#stopOf(progress));
      }
    }

    times.push(
      Option.getOrElse(
        nextTick(this.#state, this.#now),
        () => Number.POSITIVE_INFINITY
      )
    );

    const later = times.filter((time) => time > this.#now);

    return Math.min(...later);
  }

  #settleMoment() {
    this.#send(Command.cases.Tick.make({}));

    for (
      let step = 0;
      this.#finishOne() || this.#releaseOne() || this.#admitOne();
      step += 1
    ) {
      this.#noteStarts();

      if (step > MOST_STEPS) {
        throw new Error(
          `Cards keep changing hands at minute ${this.#now / MINUTE}, so the rules never settle. That is a bug in the rules`
        );
      }
    }

    this.#noteStarts();

    this.#moments.push({
      at: this.#now,
      events: this.#events,
      idle: explainIdle(this.#state, this.#now),
      refusals: this.#refusals,
      state: this.#state,
    });

    this.#events = [];
    this.#refusals = [];
  }

  #noteStarts() {
    for (const { id, phase } of this.#state.jobs) {
      const progress = this.#progress.get(id);

      if (progress !== undefined && PhaseSchema.guards.Running(phase)) {
        progress.startedAt = phase.since;
      }
    }
  }

  #finishOne() {
    for (const [id, progress] of this.#progress) {
      if (leftOf(progress) <= 0) {
        this.#progress.delete(id);
        this.#send(Command.cases.Finish.make({ jobId: id }));

        for (const { id: cardId, lease } of heldBy(this.#state, id)) {
          this.#send(
            Command.cases.ConfirmRelease.make({ cardId, jobId: id, lease })
          );
        }

        return true;
      }
    }

    return false;
  }

  #releaseOne() {
    for (const { holder, id, lease } of this.#state.cards) {
      const progress =
        holder?.recalled === true
          ? this.#progress.get(holder.jobId)
          : undefined;

      if (
        holder !== null &&
        progress !== undefined &&
        this.#stopOf(progress) <= this.#now
      ) {
        this.#send(
          Command.cases.ConfirmRelease.make({
            cardId: id,
            jobId: holder.jobId,
            lease,
          })
        );

        return true;
      }
    }

    return false;
  }

  #admitOne() {
    const [job] = this.#arriving;

    if (job === undefined || ms(job.arrives) > this.#now) {
      return false;
    }

    this.#arriving.shift();
    this.#progress.set(job.id, { done: 0, job, startedAt: this.#now });

    this.#send(
      Command.cases.Submit.make({
        job: {
          holdMs: ms(job.hold),
          id: job.id,
          maximum: job.maximum,
          minimum: job.minimum,
          pausable: job.pausable,
          priority: job.priority,
          settleMs: ms(job.settle),
          tenantId: job.tenant,
          weight: job.weight,
        },
      })
    );

    return true;
  }
}

export const simulate = (plan: ScenarioPlan) => new Simulation(plan).run();
