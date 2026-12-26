import { Schema } from "effect";

import {
  CardIdSchema,
  Count,
  EndReasonSchema,
  JobIdSchema,
  JobSpecSchema,
  PauseReasonSchema,
  PositiveCount,
  QuotaSchema,
  TenantIdSchema,
  Timestamp,
  WindowSchema,
} from "./model.ts";

export const LeaseSchema = Schema.Struct({
  cardId: CardIdSchema,
  lease: Count,
});

export type Lease = typeof LeaseSchema.Type;

export const Event = Schema.TaggedUnion({
  CardCameOnline: { at: Timestamp, cardId: CardIdSchema },
  CardGranted: { at: Timestamp, card: LeaseSchema, jobId: JobIdSchema },
  CardRecalled: {
    at: Timestamp,
    card: LeaseSchema,
    jobId: JobIdSchema,
    wantedBy: Schema.NullOr(JobIdSchema),
  },
  CardReleased: { at: Timestamp, card: LeaseSchema, jobId: JobIdSchema },
  CardWentOffline: { at: Timestamp, cardId: CardIdSchema },
  JobEnded: { at: Timestamp, jobId: JobIdSchema, reason: EndReasonSchema },
  JobPaused: {
    at: Timestamp,
    jobId: JobIdSchema,
    reason: PauseReasonSchema,
    wantedBy: Schema.NullOr(JobIdSchema),
  },
  JobResized: {
    at: Timestamp,
    jobId: JobIdSchema,
    maximum: PositiveCount,
    minimum: PositiveCount,
  },
  JobStarted: {
    at: Timestamp,
    cards: Schema.Array(LeaseSchema),
    jobId: JobIdSchema,
  },
  JobSubmitted: { at: Timestamp, job: JobSpecSchema },
  TenantSet: {
    at: Timestamp,
    quota: Schema.NullOr(QuotaSchema),
    tenantId: TenantIdSchema,
    windows: Schema.NullOr(Schema.Array(WindowSchema)),
  },
});

export type RatioEvent = typeof Event.Type;

export type EventOf<Tag extends keyof typeof Event.cases> =
  (typeof Event.cases)[Tag]["Type"];
