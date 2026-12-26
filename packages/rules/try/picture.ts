import { Idle } from "../src/idle.ts";
import type { IdleCard } from "../src/idle.ts";
import type { Card } from "../src/model.ts";
import type { Moment } from "./simulate.ts";
import { MINUTE } from "./simulate.ts";
import { clock } from "./words.ts";

const WIDTH = 88;

const TICK_EVERY = 10;

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

const COLOURS = [36, 33, 35, 32, 34, 31, 96, 93, 95, 92, 94, 91];

const NICE_MINUTES = [0.25, 0.5, 1, 2, 3, 5, 10, 15, 20, 30, 60, 120, 240, 480];

export type Paint = (text: string, colour: number) => string;

export const plain: Paint = (text) => text;

const ESCAPE = "\u001B[";

export const inColour: Paint = (text, colour) =>
  `${ESCAPE}${colour}m${text}${ESCAPE}0m`;

export const DIM = 2;

export const BOLD = 1;

export interface Mark {
  readonly colour: number;
  readonly letter: string;
}

export const marksFor = (names: readonly string[]) => {
  const marks = new Map<string, Mark>();

  for (const [index, name] of names.entries()) {
    const taken = new Set([...marks.values()].map(({ letter }) => letter));

    const letter = `${name.toUpperCase()}${LETTERS}`
      .split("")
      .find(
        (candidate) => LETTERS.includes(candidate) && !taken.has(candidate)
      );

    marks.set(name, {
      colour: COLOURS[index % COLOURS.length] ?? DIM,
      letter: letter ?? "#",
    });
  }

  return marks;
};

const idleMark = (reason: IdleCard | undefined) => {
  if (reason === undefined) {
    return " ";
  }

  return Idle.match(reason, {
    Kept: () => "=",
    NoUse: () => ".",
    Settling: () => "~",
  });
};

export interface Picture {
  readonly marks: ReadonlyMap<string, Mark>;
  readonly nameOf: (jobId: string) => string;
  readonly paint: Paint;
}

const cellFor = (
  moment: Moment,
  card: Card,
  { marks, nameOf, paint }: Picture
) => {
  if (!card.online) {
    return paint("x", DIM);
  }

  if (card.holder === null) {
    const reason = moment.idle.find(({ cardId }) => cardId === card.id);

    return paint(idleMark(reason), DIM);
  }

  const mark = marks.get(nameOf(card.holder.jobId));
  const letter = mark?.letter ?? "#";

  return paint(
    card.holder.recalled ? letter.toLowerCase() : letter,
    mark?.colour ?? DIM
  );
};

export const draw = (moments: readonly Moment[], picture: Picture) => {
  const end = moments.at(-1)?.at ?? 0;

  const step =
    NICE_MINUTES.find((minutes) => minutes * MINUTE * WIDTH >= end) ??
    Math.ceil(end / MINUTE / WIDTH);

  const cells = Math.max(1, Math.ceil(end / MINUTE / step));

  const seen = Array.from({ length: cells }, (_, cell) => {
    const middle = (cell + 0.5) * step * MINUTE;

    return moments.findLast(({ at }) => at <= middle);
  });

  const ruler = Array.from(
    { length: Math.ceil(cells / TICK_EVERY) },
    (_, tick) => clock(tick * TICK_EVERY * step * MINUTE).padEnd(TICK_EVERY)
  ).join("");

  const rows = (moments.at(-1)?.state.cards ?? []).map(({ id }) => {
    const row = seen.map((moment) => {
      const card = moment?.state.cards.find((other) => other.id === id);

      return moment === undefined || card === undefined
        ? " "
        : cellFor(moment, card, picture);
    });

    return `  card ${id.padEnd(2)} ${row.join("")}`;
  });

  return [picture.paint(`          ${ruler}`.trimEnd(), DIM), ...rows];
};

export const legend = ({ marks, paint }: Picture) => {
  const names = [...marks].map(([name, { colour, letter }]) =>
    paint(`${letter} ${name}`, colour)
  );

  return [
    `          ${names.join("   ")}`,
    paint(
      "          small letter: asked for, not back yet   ~ settling   = kept for the next job   . no use",
      DIM
    ),
  ];
};
