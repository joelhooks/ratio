import { Schema } from "effect";

import {
  CardIdSchema,
  Count,
  JobIdSchema,
  TenantIdSchema,
  Timestamp,
} from "./model.ts";

export class JobAlreadyExists extends Schema.TaggedError<
  JobAlreadyExists,
  { readonly brand: unique symbol }
>()("JobAlreadyExists", { jobId: JobIdSchema }) {
  override get message() {
    return `Job \`${this.jobId}\` was already submitted. Taking it twice would run the work twice. Fix: send \`Resize\` to change it, or submit new work under a new id.`;
  }
}

export class UnknownJob extends Schema.TaggedError<
  UnknownJob,
  { readonly brand: unique symbol }
>()("UnknownJob", {
  jobId: JobIdSchema,
}) {
  override get message() {
    return `There is no job \`${this.jobId}\`. Nothing changed. Fix: check the id, or send \`Submit\` first.`;
  }
}

export class JobAlreadyEnded extends Schema.TaggedError<
  JobAlreadyEnded,
  { readonly brand: unique symbol }
>()("JobAlreadyEnded", { jobId: JobIdSchema }) {
  override get message() {
    return `Job \`${this.jobId}\` has already ended. An ended job can't change. Fix: send \`Submit\` with a new id to run it again.`;
  }
}

export class JobNeverStarted extends Schema.TaggedError<
  JobNeverStarted,
  { readonly brand: unique symbol }
>()("JobNeverStarted", { jobId: JobIdSchema }) {
  override get message() {
    return `Job \`${this.jobId}\` has never started, so it can't have finished. Fix: send \`Cancel\` to take it out of the line.`;
  }
}

export class MinimumAboveMaximum extends Schema.TaggedError<
  MinimumAboveMaximum,
  { readonly brand: unique symbol }
>()("MinimumAboveMaximum", {
  jobId: JobIdSchema,
  maximum: Count,
  minimum: Count,
}) {
  override get message() {
    return `Job \`${this.jobId}\` asks for at least ${this.minimum} cards and at most ${this.maximum}. No number of cards fits both. Fix: send a \`minimum\` no higher than the \`maximum\`.`;
  }
}

export class NotEnoughCards extends Schema.TaggedError<
  NotEnoughCards,
  { readonly brand: unique symbol }
>()("NotEnoughCards", { jobId: JobIdSchema, known: Count, minimum: Count }) {
  override get message() {
    return `Job \`${this.jobId}\` needs ${this.minimum} cards and there are only ${this.known}. It would wait forever. Fix: send a \`minimum\` of ${this.known} or less, or add a card with \`CardOnline\`.`;
  }
}

export class MinimumNotHeld extends Schema.TaggedError<
  MinimumNotHeld,
  { readonly brand: unique symbol }
>()("MinimumNotHeld", { held: Count, jobId: JobIdSchema, minimum: Count }) {
  override get message() {
    return `Job \`${this.jobId}\` is running on ${this.held} cards and can't raise its minimum to ${this.minimum}. A job never runs under its minimum. Fix: send a \`minimum\` of ${this.held} or less, or cancel it and submit a bigger job.`;
  }
}

export class WouldHoldUpAnother extends Schema.TaggedError<
  WouldHoldUpAnother,
  { readonly brand: unique symbol }
>()("WouldHoldUpAnother", {
  jobId: JobIdSchema,
  minimum: Count,
  waitingJobId: JobIdSchema,
}) {
  override get message() {
    return `Job \`${this.jobId}\` can't raise its minimum to ${this.minimum}. Job \`${this.waitingJobId}\` was in line first and would no longer fit. Fix: keep the borrowed cards as they are, or send \`Resize\` again once \`${this.waitingJobId}\` has started.`;
  }
}

export class WindowNeverOpens extends Schema.TaggedError<
  WindowNeverOpens,
  { readonly brand: unique symbol }
>()("WindowNeverOpens", {
  endsAt: Timestamp,
  startsAt: Timestamp,
  tenantId: TenantIdSchema,
}) {
  override get message() {
    return `Tenant \`${this.tenantId}\` has a time window that starts at ${this.startsAt} and ends at ${this.endsAt}. It would never open, so the tenant's jobs could wait forever. Fix: send an \`endsAt\` later than the \`startsAt\`.`;
  }
}

export class UnknownCard extends Schema.TaggedError<
  UnknownCard,
  { readonly brand: unique symbol }
>()("UnknownCard", { cardId: CardIdSchema }) {
  override get message() {
    return `There is no card \`${this.cardId}\`. Nothing changed. Fix: check the id, or add the card with \`CardOnline\`.`;
  }
}

export class StaleRelease extends Schema.TaggedError<
  StaleRelease,
  { readonly brand: unique symbol }
>()("StaleRelease", {
  cardId: CardIdSchema,
  jobId: JobIdSchema,
  lease: Count,
}) {
  override get message() {
    return `Job \`${this.jobId}\` doesn't hold card \`${this.cardId}\` on lease ${this.lease}. This release is late or repeated, and acting on it could free a card that is in use. Fix: drop it, or confirm with the \`lease\` from the latest \`CardRecalled\`.`;
  }
}

export class CardNotRecalled extends Schema.TaggedError<
  CardNotRecalled,
  { readonly brand: unique symbol }
>()("CardNotRecalled", { cardId: CardIdSchema, jobId: JobIdSchema }) {
  override get message() {
    return `Nobody has asked job \`${this.jobId}\` for card \`${this.cardId}\` back. Freeing it could leave the job short. Fix: send \`Resize\` with a lower \`maximum\`, and confirm after \`CardRecalled\`.`;
  }
}

export const RefusalSchema = Schema.Union([
  JobAlreadyExists,
  UnknownJob,
  JobAlreadyEnded,
  JobNeverStarted,
  MinimumAboveMaximum,
  NotEnoughCards,
  MinimumNotHeld,
  WouldHoldUpAnother,
  WindowNeverOpens,
  UnknownCard,
  StaleRelease,
  CardNotRecalled,
]);

export type Refusal = typeof RefusalSchema.Type;

export const isRefusal = Schema.is(RefusalSchema);
