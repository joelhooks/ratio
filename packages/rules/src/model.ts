import { Schema } from "effect";

export const JobIdSchema = Schema.NonEmptyString.pipe(Schema.brand("JobId"));

export type JobId = typeof JobIdSchema.Type;

export const asJobId = (id: string) => JobIdSchema.make(id);

export const CardIdSchema = Schema.NonEmptyString.pipe(Schema.brand("CardId"));

export type CardId = typeof CardIdSchema.Type;

export const asCardId = (id: string) => CardIdSchema.make(id);

export const TenantIdSchema = Schema.NonEmptyString.pipe(
  Schema.brand("TenantId")
);

export type TenantId = typeof TenantIdSchema.Type;

export const asTenantId = (id: string) => TenantIdSchema.make(id);

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const PositiveCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const Milliseconds = Count;

export const Timestamp = Schema.Int;

export const Priority = Schema.Int;

export const JobSpecSchema = Schema.Struct({
  holdMs: Milliseconds,
  id: JobIdSchema,
  maximum: PositiveCount,
  minimum: PositiveCount,
  pausable: Schema.Boolean,
  priority: Priority,
  settleMs: Milliseconds,
  tenantId: TenantIdSchema,
  weight: PositiveCount,
});

export type JobSpec = typeof JobSpecSchema.Type;

export const PauseReasonSchema = Schema.Literals([
  "higher-priority",
  "quota",
  "window",
  "card-offline",
]);

export type PauseReason = typeof PauseReasonSchema.Type;

export const ReserveReasonSchema = Schema.Literals([
  "kept",
  "taken",
  "resized",
  "card-offline",
  "out-of-reach",
  "not-allowed",
]);

export type ReserveReason = typeof ReserveReasonSchema.Type;

export const EndReasonSchema = Schema.Literals(["finished", "cancelled"]);

export type EndReason = typeof EndReasonSchema.Type;

export const PhaseSchema = Schema.TaggedUnion({
  Leaving: { reason: EndReasonSchema },
  Running: { since: Timestamp, turn: Count },
  Waiting: {
    pausedBy: Schema.NullOr(PauseReasonSchema),
    reserved: Count,
    turn: Count,
  },
});

export type Phase = typeof PhaseSchema.Type;

export const JobSchema = Schema.Struct({
  ...JobSpecSchema.fields,
  phase: PhaseSchema,
  place: Count,
});

export type Job = typeof JobSchema.Type;

export const Holder = Schema.Struct({
  jobId: JobIdSchema,
  recalled: Schema.Boolean,
  since: Timestamp,
});

export const CardSchema = Schema.Struct({
  freeSince: Timestamp,
  holder: Schema.NullOr(Holder),
  id: CardIdSchema,
  lease: Count,
  online: Schema.Boolean,
});

export type Card = typeof CardSchema.Type;

export const QuotaSchema = Schema.Struct({
  cardSeconds: Count,
  periodMs: PositiveCount,
  startsAt: Timestamp,
});

export type Quota = typeof QuotaSchema.Type;

export const WindowSchema = Schema.Struct({
  endsAt: Timestamp,
  priority: Schema.NullOr(Priority),
  startsAt: Timestamp,
});

export type Window = typeof WindowSchema.Type;

export const MeterSchema = Schema.Struct({
  countsFrom: Timestamp,
  periodStart: Timestamp,
  spentMs: Count,
});

export type Meter = typeof MeterSchema.Type;

export const TenantSchema = Schema.Struct({
  id: TenantIdSchema,
  meter: MeterSchema,
  quota: Schema.NullOr(QuotaSchema),
  windows: Schema.NullOr(Schema.Array(WindowSchema)),
});

export type Tenant = typeof TenantSchema.Type;

export const StateSchema = Schema.Struct({
  cards: Schema.Array(CardSchema),
  clock: Timestamp,
  ended: Schema.Array(JobIdSchema),
  jobs: Schema.Array(JobSchema),
  tenants: Schema.Array(TenantSchema),
  turn: Count,
});

export type State = typeof StateSchema.Type;

export const initialState: State = {
  cards: [],
  clock: 0,
  ended: [],
  jobs: [],
  tenants: [],
  turn: 0,
};
