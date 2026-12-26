import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Array as Arr, Console, Effect, Option } from "effect";
import { Argument, Command, Flag, TerminalCapabilities } from "effect/cli";

import { withCrowd } from "./crowd.ts";
import { BrokenScenario, builtIn, loadScenario } from "./load.ts";
import {
  BOLD,
  DIM,
  draw,
  inColour,
  legend,
  marksFor,
  plain,
} from "./picture.ts";
import { simulate } from "./simulate.ts";
import { summarise } from "./summary.ts";
import { clock, narrate } from "./words.ts";

const TIME_WIDTH = 10;

const play = Effect.fn("Try.play")(function* play(
  name: string,
  seed: Option.Option<number>
) {
  const { canColor } = yield* TerminalCapabilities.TerminalCapabilities;
  const paint = canColor ? inColour : plain;
  const plan = yield* withCrowd(yield* loadScenario(name), seed);

  const moments = yield* Effect.try({
    catch: (cause) => new BrokenScenario({ cause, scenario: name }),
    try: () => simulate(plan),
  });

  const tenantOf = new Map<string, string>(
    plan.jobs.map(({ id, tenant }) => [id, tenant])
  );

  const isCrowd = plan.crowd !== undefined;

  const nameOf = (jobId: string) =>
    isCrowd ? (tenantOf.get(jobId) ?? jobId) : jobId;

  const marks = marksFor(Arr.dedupe(plan.jobs.map(({ id }) => nameOf(id))));

  const picture = { marks, nameOf, paint };

  const changes = narrate(moments).map(({ at, jobId, text }) => {
    const mark = jobId === null ? undefined : marks.get(nameOf(jobId));

    return `${paint(clock(at).padStart(TIME_WIDTH), DIM)}  ${paint(text, mark?.colour ?? DIM)}`;
  });

  yield* Console.log(
    [
      "",
      `  ${paint(plan.title, BOLD)}`,
      ...(plan.about === "" ? [] : [`  ${plan.about}`]),
      "",
      ...changes,
      "",
      ...draw(moments, picture),
      "",
      ...legend(picture),
      "",
      ...summarise(moments),
      "",
    ].join("\n")
  );
});

const command = Command.make(
  "try",
  {
    scenario: Argument.String("scenario").pipe(
      Argument.withDescription(`${builtIn.join(", ")}, or a path to your own`),
      Argument.optional
    ),
    seed: Flag.Int("seed").pipe(
      Flag.withDescription("Deal the crowd again from another seed"),
      Flag.optional
    ),
  },
  ({ scenario, seed }) =>
    play(
      Option.getOrElse(scenario, () =>
        Option.isSome(seed) ? "crowd" : "borrow"
      ),
      seed
    )
).pipe(Command.withDescription("Play made-up jobs through the rules"));

const program = command.pipe(
  Command.run({ version: "0.1.0" }),
  Effect.tapErrorTag(["NoSuchScenario", "BrokenScenario"], ({ message }) =>
    Console.error(`\n  ${message}\n`)
  ),
  Effect.provide(NodeServices.layer)
);

NodeRuntime.runMain(program);
