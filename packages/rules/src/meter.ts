import type { RatioEvent } from "./events.ts";
import { Event } from "./events.ts";
import type { JobId, TenantId } from "./model.ts";

interface Span {
  readonly from: number;
  readonly to: number;
}

export const cardMs = (
  events: readonly RatioEvent[],
  tenantId: TenantId,
  span: Span
) => {
  const jobIds = new Set<JobId>();
  const grantedAt = new Map<string, number>();
  let total = 0;

  const add = (from: number, to: number) => {
    total += Math.max(0, Math.min(to, span.to) - Math.max(from, span.from));
  };

  for (const event of events) {
    if (Event.guards.JobSubmitted(event) && event.job.tenantId === tenantId) {
      jobIds.add(event.job.id);
    }

    if (Event.guards.JobStarted(event) && jobIds.has(event.jobId)) {
      for (const { cardId } of event.cards) {
        grantedAt.set(cardId, event.at);
      }
    }

    if (Event.guards.CardGranted(event) && jobIds.has(event.jobId)) {
      grantedAt.set(event.card.cardId, event.at);
    }

    if (Event.guards.CardReleased(event) && jobIds.has(event.jobId)) {
      const from = grantedAt.get(event.card.cardId);

      if (from !== undefined) {
        add(from, event.at);
        grantedAt.delete(event.card.cardId);
      }
    }
  }

  for (const from of grantedAt.values()) {
    add(from, span.to);
  }

  return total;
};
