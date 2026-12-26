import { Schema } from "effect";

import {
  CardIdSchema,
  Count,
  JobIdSchema,
  JobSpecSchema,
  PositiveCount,
  QuotaSchema,
  TenantIdSchema,
  WindowSchema,
} from "./model.ts";

export const Command = Schema.TaggedUnion({
  Cancel: { jobId: JobIdSchema },
  CardOffline: { cardId: CardIdSchema },
  CardOnline: { cardId: CardIdSchema },
  ConfirmRelease: { cardId: CardIdSchema, jobId: JobIdSchema, lease: Count },
  Finish: { jobId: JobIdSchema },
  Resize: {
    jobId: JobIdSchema,
    maximum: PositiveCount,
    minimum: PositiveCount,
  },
  SetTenant: {
    quota: Schema.NullOr(QuotaSchema),
    tenantId: TenantIdSchema,
    windows: Schema.NullOr(Schema.Array(WindowSchema)),
  },
  Submit: { job: JobSpecSchema },
  Tick: {},
});

export type RatioCommand = typeof Command.Type;

export type CommandOf<Tag extends keyof typeof Command.cases> =
  (typeof Command.cases)[Tag]["Type"];
