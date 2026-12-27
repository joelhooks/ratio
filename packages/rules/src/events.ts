import { Schema } from "effect";

import {
  CardIdSchema,
  Count,
  EndReasonSchema,
  JobIdSchema,
  JobSpecSchema,
  MeterSchema,
  PauseReasonSchema,
  PositiveCount,
  QuotaSchema,
  LostReasonSchema,
  TenantIdSchema,
  Timestamp,
  WindowSchema,
} from "./model.ts";

export const LeaseSchema = Schema.Struct({
  cardId: CardIdSchema,
  lease: Count,
});

export type Lease = typeof LeaseSchema.Type;

export const ChargeSchema = Schema.Struct({
  chargedMs: Count,
  periodStart: Timestamp,
  spentMs: Count,
});

export type Charge = typeof ChargeSchema.Type;

export const Event = Schema.TaggedUnion({
  CardCameOnline: { at: Timestamp, cardId: CardIdSchema },
  CardGranted: { at: Timestamp, card: LeaseSchema, jobId: JobIdSchema },
  CardRecalled: {
    at: Timestamp,
    card: LeaseSchema,
    jobId: JobIdSchema,
    wantedBy: Schema.NullOr(JobIdSchema),
  },
  CardReleased: {
    at: Timestamp,
    card: LeaseSchema,
    charge: Schema.NullOr(ChargeSchema),
    jobId: JobIdSchema,
  },
  CardWentOffline: { at: Timestamp, cardId: CardIdSchema },
  CardsReserved: { at: Timestamp, jobId: JobIdSchema },
  JobEnded: { at: Timestamp, jobId: JobIdSchema, reason: EndReasonSchema },
  JobPaused: {
    at: Timestamp,
    jobId: JobIdSchema,
    reason: PauseReasonSchema,
    turn: Count,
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
    turn: Count,
  },
  JobSubmitted: {
    at: Timestamp,
    job: JobSpecSchema,
    place: Count,
    turn: Count,
  },
  ReservationLost: {
    at: Timestamp,
    jobId: JobIdSchema,
    reason: LostReasonSchema,
  },
  TenantSet: {
    at: Timestamp,
    meter: MeterSchema,
    quota: Schema.NullOr(QuotaSchema),
    tenantId: TenantIdSchema,
    windows: Schema.NullOr(Schema.Array(WindowSchema)),
  },
});

export type RatioEvent = typeof Event.Type;

export type EventOf<Tag extends keyof typeof Event.cases> =
  (typeof Event.cases)[Tag]["Type"];
