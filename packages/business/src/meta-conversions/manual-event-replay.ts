import { conversionEventRepository } from "@chatbotx.io/database/repositories"
import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import type { HashedCapiUserData } from "@chatbotx.io/utils/meta-capi"
import { canonicalDecimal } from "../conversions/decimal"
import { metaResourceIdOf } from "./channel-identity"
import { MetaConversionsRequestError } from "./errors"
import {
  type ManualEventResult,
  manualError,
  projectArchivedEvent,
  projectEvent,
  type SignalTarget,
} from "./manual-event-projection"
import type { HeldKey } from "./replay-keys"
import {
  computeRequestHashes,
  isSameRequestHash,
  type RequestHashes,
} from "./request-hash"
import type { ParsedEnqueueEventInput } from "./schema"

// Answering a repeated idempotency key of a manual send: from the working row, or
// from the ledger and the event's history row once the working row was pruned.

const sameDecimal = (a: string | null, b: string | null): boolean =>
  a === null || b === null
    ? a === b
    : canonicalDecimal(a) === canonicalDecimal(b)

const canonicalUserData = (userData: HashedCapiUserData | null): string =>
  JSON.stringify(
    (["em", "ph"] as const).map((key) => [...(userData?.[key] ?? [])].sort()),
  )

/**
 * Whether a stored event is the one this request would have created. The time
 * counts only when the caller named it: a defaulted time is the moment of the
 * first request.
 */
const isSameRequest = (
  stored: MetaCapiEventModel,
  requested: ParsedEnqueueEventInput,
  explicitOccurredAt: Date | undefined,
): boolean =>
  (explicitOccurredAt === undefined ||
    stored.occurredAt.getTime() === explicitOccurredAt.getTime()) &&
  stored.eventName === requested.eventName &&
  stored.contactInboxId === requested.contactInboxId &&
  (stored.currency ?? null) === (requested.currency ?? null) &&
  (stored.orderId ?? null) === (requested.orderId ?? null) &&
  sameDecimal(stored.value ?? null, requested.value ?? null) &&
  canonicalUserData(stored.userData ?? null) ===
    canonicalUserData(requested.userData ?? null)

/** The versioned hash of what a manual send asks for, kept with its idempotency key. */
export const manualRequestHashes = (
  parsed: ParsedEnqueueEventInput,
  target: SignalTarget,
  explicitOccurredAt: Date | undefined,
): Promise<RequestHashes> =>
  computeRequestHashes({
    channel: target.channel,
    resourceId: metaResourceIdOf(target.integration),
    eventName: parsed.eventName,
    actionSource: parsed.actionSource,
    explicitOccurredAt: explicitOccurredAt ?? null,
    value: parsed.value ?? null,
    currency: parsed.currency ?? null,
    orderId: parsed.orderId ?? null,
    contactInboxId: parsed.contactInboxId,
    userData: parsed.userData ?? null,
    contentIds: parsed.contentIds ?? null,
    contents: parsed.contents ?? null,
  })

/**
 * Answers a repeated idempotency key from whatever holds it. A working row is
 * compared field by field; once it was pruned only the ledger remains, which
 * compares the request hash and reads the outcome from the event's history row.
 * Neither sends again.
 */
export async function replayHeld(
  held: HeldKey,
  requested: ParsedEnqueueEventInput,
  target: SignalTarget,
  explicitOccurredAt: Date | undefined,
): Promise<ManualEventResult> {
  if (held.row) {
    return replayStored(held.row, requested, explicitOccurredAt)
  }
  if (
    !isSameRequestHash(
      held.requestHash,
      await manualRequestHashes(requested, target, explicitOccurredAt),
    )
  ) {
    throw manualError("idempotencyKeyConflict")
  }
  const archived = await conversionEventRepository.findByOrigin({
    workspaceId: requested.workspaceId,
    originStore: "metaCapi",
    originId: held.originId,
  })
  const event = archived ? projectArchivedEvent(archived) : null
  if (!event) {
    // The event was deleted with its contact or conversation: the key names nothing.
    // Never fall through to a new send, and never a plain error (a 500).
    throw new MetaConversionsRequestError("notFound")
  }

  return { ...event, duplicate: true }
}

/** Returns the stored event for a repeated key, or a conflict when the payload differs. */
export function replayStored(
  event: MetaCapiEventModel,
  requested: ParsedEnqueueEventInput,
  explicitOccurredAt: Date | undefined,
): ManualEventResult {
  if (!isSameRequest(event, requested, explicitOccurredAt)) {
    throw manualError("idempotencyKeyConflict")
  }
  return { ...projectEvent(event), duplicate: true }
}
