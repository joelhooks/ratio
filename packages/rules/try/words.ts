import { Match } from "effect";

import type { EventOf, RatioEvent } from "../src/events.ts";
import { Event } from "../src/events.ts";
import type { IdleCard } from "../src/idle.ts";
import type { JobId } from "../src/model.ts";
import type { Moment } from "./simulate.ts";
import { MINUTE } from "./simulate.ts";

const MINUTES_PER_HOUR = 60;

export const clock = (at: number) => {
  const minutes = Math.floor(at / MINUTE);
  const seconds = Math.round((at - minutes * MINUTE) / 1000);
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;

  const base =
    hours === 0 ? `${rest}m` : `${hours}h ${String(rest).padStart(2, "0")}m`;

  return seconds === 0 ? base : `${base} ${seconds}s`;
};

const listed = (items: readonly string[]) =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const cards = (ids: readonly string[]) =>
  `${ids.length === 1 ? "card" : "cards"} ${listed(ids.toSorted())}`;

const howMany = (minimum: number, maximum: number) => {
  if (minimum === maximum) {
    return maximum === 1 ? "1 card" : `${maximum} cards or nothing`;
  }

  return `${minimum} to ${maximum} cards`;
};

const group = <A>(items: readonly A[], keyOf: (item: A) => string) => {
  const groups = new Map<string, A[]>();

  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }

  return [...groups.values()];
};

const pauseLine = ({ jobId, reason, wantedBy }: EventOf<"JobPaused">) =>
  Match.value(reason).pipe(
    Match.when(
      "higher-priority",
      () => `${jobId} is asked to stop: ${wantedBy} is more important`
    ),
    Match.when(
      "quota",
      () => `${jobId} is asked to stop: its tenant's quota is used up`
    ),
    Match.when(
      "window",
      () => `${jobId} is asked to stop: its tenant's time window has closed`
    ),
    Match.when(
      "card-offline",
      () => `${jobId} is asked to stop: a card went offline and it has too few`
    ),
    Match.exhaustive
  );

const lettingGo = {
  "card-offline": "a card went offline",
  "not-allowed": "it isn't allowed to run now",
  "out-of-reach": "it can't get enough of them",
  taken: "something more important took them",
};

const idleKey = Match.type<IdleCard>().pipe(
  Match.tag("Kept", ({ jobId }) => `kept for ${jobId}, the next to start`),
  Match.tag("Settling", ({ jobId }) => `settling before ${jobId} starts`),
  Match.tag("NoUse", () => "no job can use more"),
  Match.exhaustive
);

const idleLines = (idle: readonly IdleCard[]) =>
  group(idle, idleKey).map(
    (same) =>
      `${cards(same.map(({ cardId }) => cardId))} ${
        same.length === 1 ? "sits" : "sit"
      } idle: ${same.slice(0, 1).map(idleKey).join("")}`
  );

const stepOf = (event: RatioEvent) => {
  const wantedBy = Event.guards.CardRecalled(event) ? event.wantedBy : "";

  return "jobId" in event
    ? `${event._tag} ${event.jobId} ${wantedBy}`
    : event._tag;
};

const inSteps = (events: readonly RatioEvent[]) => {
  const steps: RatioEvent[][] = [];
  const open = new Map<string, RatioEvent[]>();

  for (const event of events) {
    const key = stepOf(event);
    const step = open.get(key);

    if (step === undefined) {
      const fresh = [event];
      steps.push(fresh);

      if ("card" in event || Event.guards.CardCameOnline(event)) {
        open.set(key, fresh);
      }
    } else {
      step.push(event);
    }
  }

  return steps;
};

export interface Line {
  readonly at: number;
  readonly jobId: string | null;
  readonly text: string;
}

class Narrator {
  readonly #paused = new Set<JobId>();
  readonly #wantedBy = new Map<string, string>();
  #idle = "";

  tell({ at, events, idle, refusals }: Moment): readonly Line[] {
    const lines: Line[] = [];

    const say = (jobId: string | null, text: string) => {
      lines.push({ at, jobId, text });
    };

    const ended = new Set(
      events.flatMap((event) =>
        Event.guards.JobEnded(event) ? [event.jobId] : []
      )
    );

    for (const refusal of refusals) {
      say(null, refusal.message);
    }

    for (const same of inSteps(events)) {
      const [event] = same;

      if (event !== undefined) {
        this.#tellEvents(event, same, ended, say);
      }
    }

    const idleNow = idleLines(idle);

    if (idleNow.join(" ") !== this.#idle) {
      this.#idle = idleNow.join(" ");

      for (const text of idleNow) {
        say(null, text);
      }
    }

    return lines;
  }

  #tellEvents(
    event: RatioEvent,
    same: readonly RatioEvent[],
    ended: ReadonlySet<JobId>,
    say: (jobId: string | null, text: string) => void
  ) {
    const ids = same.flatMap((other) =>
      "card" in other ? [String(other.card.cardId)] : []
    );

    Match.valueTags(event, {
      CardCameOnline: () => {
        const online = same.flatMap((other) =>
          Event.guards.CardCameOnline(other) ? [other.cardId] : []
        );

        say(null, `${cards(online)} ready`);
      },
      CardGranted: ({ jobId }) => {
        say(jobId, `${jobId} borrows ${cards(ids)}`);
      },
      CardRecalled: ({ jobId, wantedBy }) => {
        for (const id of ids) {
          this.#wantedBy.set(id, wantedBy ?? "");
        }

        if (wantedBy !== null && !this.#paused.has(jobId)) {
          say(jobId, `${jobId} is asked for ${cards(ids)}, for ${wantedBy}`);
        }
      },
      CardReleased: ({ jobId }) => {
        if (ended.has(jobId)) {
          return;
        }

        for (const given of group(ids, (id) => this.#wantedBy.get(id) ?? "")) {
          const taker = this.#wantedBy.get(given.join("").slice(0, 1)) ?? "";

          say(
            jobId,
            `${jobId} gives back ${cards(given)}${taker === "" ? "" : ` to ${taker}`}`
          );
        }
      },
      CardsReserved: () => 0,
      CardWentOffline: ({ cardId }) => {
        say(null, `card ${cardId} goes offline`);
      },
      JobEnded: ({ jobId, reason }) => {
        say(
          jobId,
          `${jobId} ${reason === "finished" ? "is done" : "is cancelled"}`
        );
      },
      JobPaused: (paused) => {
        this.#paused.add(paused.jobId);
        say(paused.jobId, pauseLine(paused));
      },
      JobResized: ({ jobId, maximum, minimum }) => {
        say(jobId, `${jobId} now wants ${howMany(minimum, maximum)}`);
      },
      JobStarted: ({ cards: given, jobId }) => {
        const again = this.#paused.delete(jobId);

        say(
          jobId,
          `${jobId} ${again ? "comes back" : "starts"} on ${cards(given.map(({ cardId }) => cardId))}`
        );
      },
      JobSubmitted: ({ job }) => {
        say(
          job.id,
          `${job.id} gets in line for ${howMany(job.minimum, job.maximum)}`
        );
      },
      ReservationLost: ({ jobId, reason }) => {
        say(
          jobId,
          `no cards are kept for ${jobId} any more: ${lettingGo[reason]}`
        );
      },
      TenantSet: () => 0,
    });
  }
}

export const narrate = (moments: readonly Moment[]) => {
  const narrator = new Narrator();

  return moments.flatMap((moment) => narrator.tell(moment));
};
