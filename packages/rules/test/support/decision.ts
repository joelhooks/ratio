import type { RatioCommand } from "../../src/commands.ts";
import { decide } from "../../src/decide.ts";
import { replay } from "../../src/evolve.ts";
import type { State } from "../../src/model.ts";
import { plan } from "../../src/plan.ts";
import { isRefusal } from "../../src/refusals.ts";

export const decideFully = (
  state: State,
  command: RatioCommand,
  now: number
) => {
  const answer = decide(state, command, now);

  if (isRefusal(answer)) {
    return answer;
  }

  const after = replay(state, answer);
  const [left] = plan(after, Math.max(now, state.clock));

  if (left !== undefined) {
    throw new Error(`${command._tag} stopped before its ${left._tag}`);
  }

  return answer;
};
