import { Effect, FileSystem, Path, Schema } from "effect";

import { readScenario } from "./scenario.ts";

export const builtIn = ["borrow", "model", "evening", "crowd"];

class NoSuchScenario extends Schema.TaggedError<
  NoSuchScenario,
  { readonly brand: unique symbol }
>()("NoSuchScenario", { cause: Schema.Defect(), scenario: Schema.String }) {
  override get message() {
    return `There is no scenario \`${this.scenario}\`. Fix: use one of ${builtIn.join(", ")}, or a path like \`./my.json\`.`;
  }
}

class BrokenScenario extends Schema.TaggedError<
  BrokenScenario,
  { readonly brand: unique symbol }
>()("BrokenScenario", { cause: Schema.Defect(), scenario: Schema.String }) {
  override get message() {
    return `The scenario \`${this.scenario}\` can't be read. ${String(this.cause)}. Fix: compare it with \`packages/rules/scenarios/borrow.json\`.`;
  }
}

export const loadScenario = Effect.fn("Try.loadScenario")(
  function* loadScenario(name: string) {
    const files = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const here = yield* path
      .fromFileUrl(new URL("../scenarios", import.meta.url))
      .pipe(Effect.orDie);

    const file = builtIn.includes(name)
      ? path.join(here, `${name}.json`)
      : name;

    const text = yield* files
      .readFileString(file)
      .pipe(
        Effect.mapError(
          (cause) => new NoSuchScenario({ cause, scenario: name })
        )
      );

    return yield* readScenario(text).pipe(
      Effect.mapError((cause) => new BrokenScenario({ cause, scenario: name }))
    );
  }
);
