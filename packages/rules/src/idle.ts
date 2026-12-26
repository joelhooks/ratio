import { Schema } from "effect";

import { CardIdSchema, JobIdSchema } from "./model.ts";

export const Idle = Schema.TaggedUnion({
  Kept: { cardId: CardIdSchema, jobId: JobIdSchema },
  NoUse: { cardId: CardIdSchema },
  Settling: { cardId: CardIdSchema, jobId: JobIdSchema },
});

export type IdleCard = typeof Idle.Type;
