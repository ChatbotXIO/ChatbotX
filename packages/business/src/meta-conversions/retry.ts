import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import type { OrderEventDedup } from "@chatbotx.io/database/partials"
import {
  conversionEventRepository,
  conversionOrderOccurrenceRepository,
  metaCapiDestinationRepository,
  metaCapiEventRepository,
  type OrderOccurrenceHolder,
  type OrderOccurrenceKey,
  type OrderOccurrenceTarget,
  orderOccurrenceKeyOf,
} from "@chatbotx.io/database/repositories"
import type { MetaCapiStatus } from "@chatbotx.io/database/schema"
import type {
  ConversionEventModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import { ConversionsRequestError } from "../conversions/errors"
import {
  internalEventOfMetaName,
  metaCapiEventPublicId,
  parseConversionEventId,
} from "../conversions/history-row"
import {
  type AlreadySent,
  alreadySentOf,
  metaOrderOccurrence,
} from "../conversions/order-occurrence"
import type { ConversionEventActionRefusal } from "../conversions/schema"
import { logger } from "../logger"
import { orderEventSentAgainMessage } from "./errors"
import {
  eventActionRefusalMessages,
  eventActionRefusedError,
} from "./event-action-refusal"
import { metaCapiSweepErrors } from "./failure-reason"
import { projectArchivedEvent } from "./manual-event-projection"
import { findHeldKeys } from "./replay-keys"
import { enqueueSend } from "./send-queue"
import { resendSourceKey } from "./source-key"
import { oldestAcceptedOccurredAt } from "./timing"

/** Resends of one event are numbered; two concurrent resends take consecutive numbers. */
const MAX_RESEND_NUMBER_ATTEMPTS = 5

/** What a retry / resend did: the event now waiting to be sent, and whether its job was queued. */
export type MetaCapiEventActionResult = {
  /** `mc_<id>` of the event waiting to be sent (the original for a retry, the copy for a resend). */
  id: string
  /** `pending` for a new copy; the copy's own status when a resend key repeated an earlier resend. */
  status: MetaCapiStatus
  /** False when the job could not be queued: the event stays pending and the sweeper sends it. */
  enqueued: boolean
  /** True when a resend `idempotencyKey` matched an earlier resend: no new copy was made and nothing was queued. */
  duplicate: boolean
}

type EventRequest = { workspaceId: string; id: string }

/**
 * The working row an `mc_…` or legacy numeric id names. An id of another store
 * is not retryable; a Meta event that only exists as history (its working row is
 * pruned) is past its retry window; an unknown id is not found.
 */
async function findRetryableEvent(
  input: EventRequest,
): Promise<MetaCapiEventModel> {
  const ref = parseConversionEventId(input.id)
  if (!ref) {
    throw new ConversionsRequestError("invalidEventId")
  }
  if (ref.store === "other") {
    throw eventActionRefusedError("notMetaEvent")
  }
  const event = await metaCapiEventRepository.findWorkspaceEvent({
    id: ref.id,
    workspaceId: input.workspaceId,
  })
  if (event) {
    return event
  }
  const archived = await conversionEventRepository.findByOrigin({
    workspaceId: input.workspaceId,
    originStore: "metaCapi",
    originId: ref.id,
  })
  if (!archived) {
    throw eventActionRefusedError("notFound")
  }
  const newer = await findNewerHolder(archived)
  throw newer
    ? eventActionRefusedError(
        "orderEventSentAgain",
        orderEventSentAgainMessage(newer),
      )
    : eventActionRefusedError("pastRetryWindow")
}

/** The newer event that holds this archived event's order key now, when the key was taken over from it. */
async function findNewerHolder(
  archived: ConversionEventModel,
): Promise<AlreadySent | null> {
  const eventType = internalEventOfMetaName(archived.providerEventName)
  if (!(archived.orderId && archived.integrationId && eventType)) {
    return null
  }
  const channel = metaCapiChannelSchema.safeParse(archived.channel)
  const destination = channel.success
    ? await metaCapiDestinationRepository.readState({
        channel: channel.data,
        workspaceId: archived.workspaceId,
        integrationId: archived.integrationId,
      })
    : null
  const holder = destination
    ? await conversionOrderOccurrenceRepository.findHolder({
        workspaceId: archived.workspaceId,
        channel: archived.channel,
        metaResourceId: destination.metaResourceId,
        orderId: archived.orderId,
        eventType,
      })
    : null

  return holder && holder.originId !== archived.originId
    ? alreadySentOf(holder)
    : null
}

/** The order key a retried or resent event holds under `oncePerOrder`, locked; null when it takes none. */
type LockedOrderKey = {
  key: OrderOccurrenceKey
  occurrence: OrderOccurrenceTarget
  /** Whether the event owns the key, nobody holds it, or a newer event replaced it. */
  state: "none" | "owned" | "replaced"
  /** The newer event that holds the key; set exactly when `state` is `replaced`. */
  holder?: OrderOccurrenceHolder
}

/** The refusal for a retry of an event that was already resent: it names the newest copy. */
const resentAsCopyRefusal = (copyId: string) =>
  eventActionRefusedError(
    "resentAsCopy",
    `${eventActionRefusalMessages.resentAsCopy} The copy is ${metaCapiEventPublicId(copyId)}.`,
  )

/** The newest copy a resend made of this event, or null when it was never resent. */
async function findResendCopy(
  event: EventRequest,
  tx?: DatabaseClient,
): Promise<string | null> {
  const [newest] = await metaCapiEventRepository.listResendIds(
    { id: event.id, workspaceId: event.workspaceId, limit: 1 },
    tx,
  )
  return newest ?? null
}

/**
 * Whether the holder of the key is an event this one was resent from. The origin kept the
 * key because it reached Meta or may have, so the copy is an explicit extra send that needs
 * none: its retry and resend are open and leave the ledger untouched. The direct parent is
 * checked without a read; a copy of a copy (the key stays on the first event) reads the
 * lineage once, and an event that is no copy reads nothing.
 */
async function holdsKeyOfOrigin(
  event: Pick<MetaCapiEventModel, "resendOfEventId" | "workspaceId">,
  holder: OrderOccurrenceHolder,
  tx?: DatabaseClient,
): Promise<boolean> {
  if (holder.originStore !== "metaCapi" || !event.resendOfEventId) {
    return false
  }
  if (holder.originId === event.resendOfEventId) {
    return true
  }
  const ancestors = await metaCapiEventRepository.listResendAncestorIds(
    { id: event.resendOfEventId, workspaceId: event.workspaceId },
    tx,
  )
  return ancestors.includes(holder.originId)
}

/** The refusal for an event whose order key a newer event holds. */
const orderEventSentAgainRefusal = (holder: OrderOccurrenceHolder) =>
  eventActionRefusedError(
    "orderEventSentAgain",
    orderEventSentAgainMessage(alreadySentOf(holder)),
  )

/**
 * The one step a retry and a resend take first, inside their transaction and before
 * touching the working row: lock the order key's ledger row and then the event's row
 * (the order `admit` takes), and report whether a newer event holds the key (a copy
 * that was resent, or the event that took the key over), which the caller refuses so
 * neither sends the order twice. The caller decides because a resend may first have to
 * answer an identical request that made that copy. An event with no order key
 * (`perSource`, no order, a test or custom event) is untouched.
 */
async function lockOrderKey(
  tx: DatabaseClient,
  event: MetaCapiEventModel,
  destination: { metaResourceId: string; orderEventDedup: OrderEventDedup },
): Promise<LockedOrderKey | null> {
  const target = orderKeyOf(event, destination)
  if (!target) {
    return null
  }
  const found = await conversionOrderOccurrenceRepository.lockForReissue(
    { key: target.key, originId: event.id },
    tx,
  )
  if (found.state === "gone") {
    throw eventActionRefusedError("notFound")
  }
  return { ...target, ...found }
}

/** The order key a Meta event holds under the destination's de-dup mode, or null when it takes none. */
function orderKeyOf(
  event: MetaCapiEventModel,
  destination: { metaResourceId: string; orderEventDedup: OrderEventDedup },
): Pick<LockedOrderKey, "key" | "occurrence"> | null {
  const occurrence = metaOrderOccurrence({
    dedup: destination.orderEventDedup,
    metaResourceId: destination.metaResourceId,
    source: event.source,
    eventName: event.eventName,
    storeOrderId: event.storeOrderId,
  })
  if (!(occurrence && event.storeOrderId)) {
    return null
  }
  return {
    key: {
      workspaceId: event.workspaceId,
      channel: event.channel,
      metaResourceId: occurrence.metaResourceId,
      orderId: event.storeOrderId,
      eventType: occurrence.eventType,
    },
    occurrence,
  }
}

/** Queues the job; a failure is logged and leaves the row pending for the sweeper. */
async function enqueueOrLeavePending(
  event: MetaCapiEventModel,
): Promise<boolean> {
  try {
    await enqueueSend(event, event.attempt)
    return true
  } catch (error) {
    logger.error(
      { err: error, eventId: event.id, workspaceId: event.workspaceId },
      "Meta CAPI event is pending but its send job could not be queued; the sweeper redrives it",
    )
    return false
  }
}

/** The event's history row, which says whether it was sent in test mode; null while there is none (not finished yet). */
function findHistoryOf(
  event: Pick<MetaCapiEventModel, "id" | "workspaceId">,
  tx?: DatabaseClient,
) {
  return conversionEventRepository.findByOrigin(
    {
      workspaceId: event.workspaceId,
      originStore: "metaCapi",
      originId: event.id,
    },
    tx,
  )
}

type RetryableView = Pick<
  MetaCapiEventModel,
  "capiStatus" | "capiError" | "occurredAt" | "actionSource"
>
type ResendableView = Pick<
  MetaCapiEventModel,
  "capiStatus" | "source" | "occurredAt" | "actionSource"
>

/**
 * Why a Meta event cannot be retried now, or null when it can: the one rule the
 * retry itself and the event detail's `actions` both read. Only a failed event is retried, never one whose outcome is unknown
 * (Meta may already have it), and only inside the age window.
 */
export function retryRefusalOf(
  event: RetryableView,
  now: Date,
): ConversionEventActionRefusal | null {
  if (event.capiStatus !== "failed") {
    return "notFailed"
  }
  if (event.capiError === metaCapiSweepErrors.outcomeUnknown) {
    return "outcomeUnknown"
  }
  return event.occurredAt < oldestAcceptedOccurredAt(event.actionSource, now)
    ? "tooOld"
    : null
}

/**
 * Why a Meta event cannot be resent now, or null when it can: not while in
 * flight, never a test (a test send, or a send made while the destination's
 * Page-wide test mode was on: `history.isTest`). ChatbotX excludes these from
 * its statistics, but Meta may use them for ad measurement. Resend is allowed
 * only inside the age window. A deliberate resend of `outcomeUnknown` is
 * allowed, it is the way past the retry rule.
 */
export function resendRefusalOf(
  event: ResendableView,
  now: Date,
  history: { isTest: boolean } | null,
): ConversionEventActionRefusal | null {
  if (event.capiStatus === "pending" || event.capiStatus === "sending") {
    return "stillSending"
  }
  if (event.source === "manualTest" || history?.isTest) {
    return "testEvent"
  }
  return event.occurredAt < oldestAcceptedOccurredAt(event.actionSource, now)
    ? "tooOld"
    : null
}

/**
 * Sends a failed event again. One compare-and-swap moves `failed` to `pending`
 * on the next generation, inside the age window and never for `outcomeUnknown`
 * (Meta may already have it: that needs an explicit resend), so a double click
 * or two instances move it once and queue one job. The destination's disconnect
 * marker is read under a shared lock in the same transaction.
 */
export async function retryMetaCapiEvent(
  input: EventRequest,
  now: Date = new Date(),
): Promise<MetaCapiEventActionResult> {
  const event = await findRetryableEvent(input)
  const refusal = retryRefusalOf(event, now)
  if (refusal) {
    throw eventActionRefusedError(refusal)
  }

  const moved = await db.transaction(async (tx) => {
    const lock = await metaCapiDestinationRepository.lockForCreate(
      {
        channel: event.channel,
        workspaceId: event.workspaceId,
        integrationId: event.integrationId,
      },
      tx,
    )
    if (!lock || lock.isDisconnected) {
      throw eventActionRefusedError("destinationNotConnected")
    }
    const orderKey = await lockOrderKey(tx, event, lock)
    // A resend holds this row while it makes its copy, so after taking the same lock a
    // retry either sees the copy (and is refused) or went first (and the resend then
    // refuses a pending original): the two never both send.
    const locked = await metaCapiEventRepository.lockWorkspaceEvent(event, tx)
    const copyId = locked ? await findResendCopy(event, tx) : null
    if (copyId) {
      // Before the holder check: the copy usually is the holder, and the member needs to be
      // told to open the copy, not that "a newer event" replaced this one.
      throw resentAsCopyRefusal(copyId)
    }
    if (
      orderKey?.holder &&
      !(await holdsKeyOfOrigin(event, orderKey.holder, tx))
    ) {
      throw orderEventSentAgainRefusal(orderKey.holder)
    }
    if (orderKey?.state === "none") {
      // The key was never ledgered (an event made under another de-dup mode): the retried
      // original takes it before it can be sent, so a later send of the order is refused.
      await reserveAbsentKey(tx, orderKey, event.id)
    }
    const retried = await metaCapiEventRepository.retryFailed(
      {
        id: event.id,
        workspaceId: event.workspaceId,
        occurredNotBefore: oldestAcceptedOccurredAt(event.actionSource, now),
        excludedError: metaCapiSweepErrors.outcomeUnknown,
      },
      tx,
    )
    if (!retried) {
      // Lost a race: already retried, or no longer failed. Thrown inside the
      // transaction so a key reserved above is rolled back with it.
      throw eventActionRefusedError("alreadyRetrying")
    }
    return retried
  })
  return {
    id: metaCapiEventPublicId(moved.id),
    status: "pending",
    enqueued: await enqueueOrLeavePending(moved),
    duplicate: false,
  }
}

/**
 * What an earlier resend with this key made, or null when the key is new. The key
 * belongs to one original event, so the lookup needs only the original's id and
 * channel (from its working row, else its history row).
 */
async function findEarlierResend(
  input: {
    workspaceId: string
    id: string
    operationKeyHash: string
  },
  tx?: DatabaseClient,
): Promise<MetaCapiEventActionResult | null> {
  const ref = parseConversionEventId(input.id)
  if (ref?.store !== "metaCapi") {
    return null
  }
  const original = {
    workspaceId: input.workspaceId,
    originStore: "metaCapi" as const,
    originId: ref.id,
  }
  const channel =
    (
      await metaCapiEventRepository.findWorkspaceEvent(
        {
          id: ref.id,
          workspaceId: input.workspaceId,
        },
        tx,
      )
    )?.channel ??
    (await conversionEventRepository.findByOrigin(original, tx))?.channel
  const parsedChannel = metaCapiChannelSchema.safeParse(channel)
  if (!parsedChannel.success) {
    return null
  }
  const sourceKey = resendSourceKey(ref.id, input.operationKeyHash)
  const held = (
    await findHeldKeys(
      {
        workspaceId: input.workspaceId,
        channel: parsedChannel.data,
        sourceKeys: [sourceKey],
      },
      tx,
    )
  ).get(sourceKey)
  if (!held) {
    return null
  }
  const archived = held.row
    ? null
    : await conversionEventRepository.findByOrigin(
        {
          workspaceId: input.workspaceId,
          originStore: "metaCapi",
          originId: held.originId,
        },
        tx,
      )
  const status =
    held.row?.capiStatus ?? (archived && projectArchivedEvent(archived))?.status
  if (!status) {
    // The copy was deleted with its contact or conversation: the key stays reserved but
    // names nothing. A typed refusal, never a plain error (a 500): resend with a new key.
    throw eventActionRefusedError("copyGone")
  }

  return {
    id: metaCapiEventPublicId(held.originId),
    status,
    enqueued: false,
    duplicate: true,
  }
}

/**
 * Takes an order key nobody holds for `originId`. Losing the insert to a concurrent send
 * means the key now has a holder, so the caller's transaction is rolled back by this
 * refusal (never committed and queued without the key), naming the holder.
 */
async function reserveAbsentKey(
  tx: DatabaseClient,
  orderKey: LockedOrderKey,
  originId: string,
): Promise<void> {
  const reserved = await conversionOrderOccurrenceRepository.reserve(
    [
      {
        ...orderKey.key,
        source: orderKey.occurrence.source,
        originStore: "metaCapi",
        originId,
      },
    ],
    tx,
  )
  if (reserved.has(orderOccurrenceKeyOf(orderKey.key))) {
    return
  }
  const holder = await conversionOrderOccurrenceRepository.findHolder(
    orderKey.key,
    tx,
  )
  throw holder
    ? orderEventSentAgainRefusal(holder)
    : eventActionRefusedError("resendRaced")
}

/**
 * Settles the order key for a resend copy, inside the resend's transaction. The copy is an
 * explicit extra send: when the original owns the key it moves to the copy only if the
 * original provably never reached Meta (failed, skipped), so a failed copy can never clear
 * the protection a sent or possibly sent original gave the order. When nobody holds the
 * key the copy reserves it; losing that reservation to a concurrent send means the key now
 * has a holder, so the copy is rolled back (never committed and queued without it) and the
 * resend is refused with `orderEventSentAgain` naming the holder. A resend with the same
 * `idempotencyKey` cannot be that holder: its copy shares this copy's `sourceKey`, which
 * the unique index lets only one row take, and the loser of that insert never gets here.
 * When the holder is the original this copy was made of, the ledger is left alone.
 */
async function settleLedgerForCopy(
  tx: DatabaseClient,
  input: {
    orderKey: LockedOrderKey
    original: MetaCapiEventModel
    copy: MetaCapiEventModel
  },
): Promise<void> {
  const { orderKey, original, copy } = input
  if (orderKey.state === "replaced") {
    return
  }
  if (orderKey.state === "owned") {
    await conversionOrderOccurrenceRepository.moveKeyIfReplaceable(
      {
        key: orderKey.key,
        from: { originStore: "metaCapi", originId: original.id },
        to: { originStore: "metaCapi", originId: copy.id },
      },
      tx,
    )
    return
  }
  await reserveAbsentKey(tx, orderKey, copy.id)
}

/**
 * Sends a copy of a finished event as a new one: a new `sourceKey` and
 * `resendOfEventId` pointing at the original, which keeps its own row and status.
 * Allowed for a sent, failed or skipped event inside the age window (a deliberate
 * resend of `outcomeUnknown` is the way past the retry rule); never for an event
 * still in flight or a test.
 *
 * With an `idempotencyKey` the resend itself is idempotent: the key is
 * `resend:{originalEventId}:{sha(key)}`, reserved in the replay-key ledger, so
 * repeating the request, even after the generic header replay has expired or the
 * first response was lost, returns the first copy (`duplicate: true`) and never
 * makes another. Another key is another resend. Without a key every call makes a
 * new copy (`resend:{originalEventId}:{n}`), so a retried request can send twice.
 */
export async function resendMetaCapiEvent(
  input: EventRequest & { createdById?: string; idempotencyKey?: string },
  now: Date = new Date(),
): Promise<MetaCapiEventActionResult> {
  const operationKeyHash = input.idempotencyKey
    ? await sha256Hex(input.idempotencyKey)
    : null
  if (operationKeyHash) {
    const earlier = await findEarlierResend({ ...input, operationKeyHash })
    if (earlier) {
      return earlier
    }
  }
  const found = await findRetryableEvent(input)
  const firstRefusal = resendRefusalOf(found, now, await findHistoryOf(found))
  if (firstRefusal) {
    throw eventActionRefusedError(firstRefusal)
  }

  const outcome = await db.transaction(async (tx) => {
    const lock = await metaCapiDestinationRepository.lockForCreate(
      {
        channel: found.channel,
        workspaceId: found.workspaceId,
        integrationId: found.integrationId,
      },
      tx,
    )
    if (!lock || lock.isDisconnected) {
      throw eventActionRefusedError("destinationNotConnected")
    }
    const orderKey = await lockOrderKey(tx, found, lock)
    if (
      orderKey?.holder &&
      !(await holdsKeyOfOrigin(found, orderKey.holder, tx))
    ) {
      // A concurrent request with the same key may have made the copy that now holds the
      // order key: it is answered with that copy, not refused.
      const earlier = operationKeyHash
        ? await findEarlierResend({ ...input, operationKeyHash }, tx)
        : null
      if (earlier) {
        return { earlier }
      }
      throw orderEventSentAgainRefusal(orderKey.holder)
    }
    // The state read before the transaction is stale: a retry may have moved the event
    // to pending since. Reloaded under the row lock, so a retry and a resend serialize.
    const original = await metaCapiEventRepository.lockWorkspaceEvent(found, tx)
    if (!original) {
      throw eventActionRefusedError("notFound")
    }
    const lockedRefusal = resendRefusalOf(
      original,
      now,
      await findHistoryOf(original, tx),
    )
    if (lockedRefusal) {
      throw eventActionRefusedError(lockedRefusal)
    }
    const copyOf = (sourceKey: string) => ({
      workspaceId: original.workspaceId,
      channel: original.channel,
      integrationId: original.integrationId,
      contactInboxId: original.contactInboxId,
      eventName: original.eventName,
      currency: original.currency,
      contentCategory: original.contentCategory,
      contentName: original.contentName,
      orderId: original.orderId,
      value: original.value,
      actionSource: original.actionSource,
      contentType: original.contentType,
      contentIds: original.contentIds,
      contents: original.contents,
      userData: original.userData,
      createdById: input.createdById ?? null,
      conversationId: original.conversationId,
      contactId: original.contactId,
      storeOrderId: original.storeOrderId,
      importId: original.importId,
      importRow: original.importRow,
      resendOfEventId: original.id,
      datasetId: lock.datasetId,
      requestHash: original.requestHash,
      source: original.source,
      sourceKey,
      occurredAt: original.occurredAt,
      capiStatus: "pending" as const,
    })
    const insertCopy = async () => {
      if (operationKeyHash) {
        return await metaCapiEventRepository.insertIgnoreDuplicate(
          copyOf(resendSourceKey(original.id, operationKeyHash)),
          tx,
          { reserveKey: true },
        )
      }
      const taken = await metaCapiEventRepository.countResends(original, tx)
      for (let offset = 1; offset <= MAX_RESEND_NUMBER_ATTEMPTS; offset++) {
        const inserted = await metaCapiEventRepository.insertIgnoreDuplicate(
          copyOf(`resend:${original.id}:${taken + offset}`),
          tx,
        )
        if (inserted) {
          return inserted
        }
      }
      return null
    }
    const created = await insertCopy()
    if (created && orderKey) {
      await settleLedgerForCopy(tx, {
        orderKey,
        original,
        copy: created,
      })
    }
    return { copy: created }
  })
  if (outcome.earlier) {
    return outcome.earlier
  }
  const { copy } = outcome
  if (!copy && operationKeyHash) {
    // A concurrent request with the same key won the insert: its copy is the answer.
    const earlier = await findEarlierResend({ ...input, operationKeyHash })
    if (earlier) {
      return earlier
    }
  }
  if (!copy) {
    throw eventActionRefusedError("resendRaced")
  }
  return {
    id: metaCapiEventPublicId(copy.id),
    status: "pending",
    enqueued: await enqueueOrLeavePending(copy),
    duplicate: false,
  }
}

/** Whether an action is open for an event, and the reason when it is not. */
export type EventActionAvailability =
  | { allowed: true }
  | { allowed: false; reason: ConversionEventActionRefusal }

export type EventActions = {
  retry: EventActionAvailability
  resend: EventActionAvailability
}

const availabilityOf = (reason: ConversionEventActionRefusal | null) =>
  reason ? { allowed: false as const, reason } : { allowed: true as const }

/** A Meta event of another store (Auto send, Google Ads) has neither action. */
export const NO_EVENT_ACTIONS: EventActions = {
  retry: { allowed: false, reason: "notMetaEvent" },
  resend: { allowed: false, reason: "notMetaEvent" },
}

/**
 * Whether Retry and Send as new event are open for a Meta event right now, by the
 * same predicates `retryMetaCapiEvent` and `resendMetaCapiEvent` refuse with, then
 * the two things only the stores can tell: the destination is still connected, and
 * no newer event holds the order's key. An event whose working row is pruned is
 * kept for history only (or was replaced by a newer one). Read-only: the click
 * decides again under its locks.
 */
export async function describeMetaEventActions(
  input: EventRequest,
  now: Date = new Date(),
): Promise<EventActions> {
  const event = await metaCapiEventRepository.findWorkspaceEvent(input)
  if (!event) {
    const archived = await conversionEventRepository.findByOrigin({
      workspaceId: input.workspaceId,
      originStore: "metaCapi",
      originId: input.id,
    })
    const newer = archived ? await findNewerHolder(archived) : null
    const refused = {
      allowed: false as const,
      reason: newer
        ? ("orderEventSentAgain" as const)
        : ("pastRetryWindow" as const),
    }
    return { retry: refused, resend: refused }
  }
  const retryRefusal = retryRefusalOf(event, now)
  const resendRefusal = resendRefusalOf(event, now, await findHistoryOf(event))
  if (retryRefusal && resendRefusal) {
    return {
      retry: availabilityOf(retryRefusal),
      resend: availabilityOf(resendRefusal),
    }
  }
  const retryRefusalNow =
    retryRefusal ??
    ((await findResendCopy(event)) ? ("resentAsCopy" as const) : null)
  const destination = await metaCapiDestinationRepository.readState({
    channel: event.channel,
    workspaceId: event.workspaceId,
    integrationId: event.integrationId,
  })
  let openRefusal: ConversionEventActionRefusal | null = null
  if (!destination || destination.isDisconnected) {
    openRefusal = "destinationNotConnected"
  } else if (await findReplacingHolder(event, destination)) {
    openRefusal = "orderEventSentAgain"
  }
  return {
    retry: availabilityOf(retryRefusalNow ?? openRefusal),
    resend: availabilityOf(resendRefusal ?? openRefusal),
  }
}

/** The event that holds this event's order key instead of it, read without locks; null when it holds it or none does. */
async function findReplacingHolder(
  event: MetaCapiEventModel,
  destination: { metaResourceId: string; orderEventDedup: OrderEventDedup },
): Promise<AlreadySent | null> {
  const target = orderKeyOf(event, destination)
  const holder = target
    ? await conversionOrderOccurrenceRepository.findHolder(target.key)
    : null
  return holder &&
    !(holder.originStore === "metaCapi" && holder.originId === event.id) &&
    !(await holdsKeyOfOrigin(event, holder))
    ? alreadySentOf(holder)
    : null
}
