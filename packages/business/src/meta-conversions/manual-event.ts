import { conversionEventRepository } from "@chatbotx.io/database/repositories"
import type { AdsConversionEventType } from "@chatbotx.io/database/schema"
import type {
  ContactInboxModel,
  InboxModel,
  WorkspaceModel,
} from "@chatbotx.io/database/types"
import { createId } from "@chatbotx.io/utils"
import { sha256Hex } from "@chatbotx.io/utils/crypto"
import {
  type HashedCapiUserData,
  type MetaCapiChannel,
  type MetaCapiManualInputKind,
  type MetaCapiManualSignal,
  metaCapiChannelSchema,
  metaCapiManualSignals,
  metaCapiOrderIdSchema,
  type PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { adsConversionEventTypeConfig } from "../ads-conversion/event-type-config"
import { contactInboxService } from "../contact-inbox/service"
import { internalEventOfMetaName } from "../conversions/history-row"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { sendAdapterFor } from "./capi-connection"
import { capiEventRequiresCtwaClid } from "./channel-policy"
import {
  type CapiConnection,
  resolveIntegrationCapiConnection,
} from "./connection-state"
import { chatDefaultCurrency } from "./default-currency"
import {
  type CapiScopeRefresher,
  deliverClaimedMetaCapiEvent,
} from "./delivery"
import type { MetaCapiManualErrorKey } from "./error-table"
import {
  isMetaConversionsError,
  MetaConversionsRequestError,
  metaConversionsErrors,
  orderEventAlreadySentError,
} from "./errors"
import { validateEventAge } from "./event-kind"
import { hashCustomerIdentifiers } from "./hash-user-data"
import { validCapiPhoneE164 } from "./identifier-validity"
import {
  type ManualEventResult,
  type ManualEventStatus,
  manualError,
  projectArchivedEvent,
  projectEvent,
  type SignalTarget,
} from "./manual-event-projection"
import {
  manualRequestHashes,
  replayHeld,
  replayStored,
} from "./manual-event-replay"
import { parsePositiveValue, parseSupportedCurrency } from "./money-fields"
import { loadOrderFields, occurrenceTimeOf } from "./order-fields"
import type { MetaCapiSupportState } from "./readiness"
import { findHeldKeys } from "./replay-keys"
import { enqueueEventInput, type MetaConversionsIntegration } from "./schema"
import { metaConversionsService, resolveIntegrationForChannel } from "./service"

export {
  type MetaCapiManualErrorKey,
  metaCapiManualErrors,
} from "./error-table"

export type {
  ManualEventResult,
  ManualEventStatus,
  SignalTarget,
} from "./manual-event-projection"
export { type MetaCapiSupportState, metaCapiSupportStates } from "./readiness"

export type SignalWorkspace = Pick<WorkspaceModel, "id" | "targetCountry">
export type SignalContactInbox = Pick<
  ContactInboxModel,
  "id" | "inboxId" | "contactId" | "referral"
>

export type ConversationSignalState = {
  support: MetaCapiSupportState
  connection: CapiConnection
  testMode: boolean
  defaultCurrency: string
  inbox: Pick<InboxModel, "id" | "channel">
  /** The channel integration (the id of its Ads tab route); null when the channel has none. */
  integrationId: string | null
  /** The contact's phone, else email, for prefilling the Lead identifier; null when it has neither. Private API only. */
  customerIdentifier: string | null
}

export type SendManualEventInput = {
  workspace: SignalWorkspace
  contactInbox: SignalContactInbox
  /** The Meta event name (legacy). Send exactly one of `eventName` and `event`. */
  eventName?: string
  /** The friendly event name the rules use (`purchase`, `lead`, …), mapped to the Meta name. */
  event?: AdsConversionEventType
  /** A ChatbotX order: fills `value`, `currency`, `orderId` and the order lines; cannot be combined with them. */
  orderNumber?: number
  /** The order's id, lines and product ids, filled from `orderNumber` (never by a caller). */
  storeOrderId?: string
  contents?: PurchaseContentItem[]
  contentIds?: string[]
  value?: string | number | null
  currency?: string | null
  /** `custom_data.order_id`; used only by `orderValue` signals. */
  orderId?: string | null
  email?: string | null
  phone?: string | null
  /**
   * When the event happened. Omitted: now, or, for an `orderNumber` event, the
   * time the order reached that status (`occurrenceTimeOf`). Never in the future
   * and inside the chat window (`validateEventAge`).
   */
  occurredAt?: Date
  idempotencyKey?: string | null
  createdById?: string
  conversationId?: string
}

/** A manual event plus the ids a caller needs for its own scope checks. */
export type ManualEventScoped = {
  event: ManualEventStatus
  contactId: string | null
}

const MAX_IDEMPOTENCY_KEY_LENGTH = 255
const idempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_IDEMPOTENCY_KEY_LENGTH)

const MANUAL_SOURCE_KEY_PREFIX = "manual:"

/** The stored fields one input kind contributes to the event. */
type ParsedSignalFields = {
  value?: string
  currency?: string
  orderId?: string
  userData?: HashedCapiUserData
}

type SignalParseContext = {
  workspace: SignalWorkspace
  input: SendManualEventInput
}

const parseValue = (raw: SendManualEventInput["value"]): string => {
  const value = parsePositiveValue(typeof raw === "number" ? String(raw) : raw)
  if (value === null) {
    throw manualError("valueInvalid")
  }
  return value
}

const parseCurrency = (
  raw: string | null | undefined,
  workspace: SignalWorkspace,
): string => {
  if (!raw) {
    return chatDefaultCurrency(workspace.targetCountry)
  }
  const currency = parseSupportedCurrency(raw)
  if (currency === null) {
    throw manualError("currencyInvalid")
  }
  return currency
}

/** Blank means not supplied; anything else must be a valid order id. */
const parseOrderId = (raw: string | null | undefined): string | undefined => {
  if (!raw?.trim()) {
    return
  }
  const parsed = metaCapiOrderIdSchema.safeParse(raw)
  if (!parsed.success) {
    throw manualError("orderIdInvalid")
  }
  return parsed.data
}

const parseOrderValue = ({
  workspace,
  input,
}: SignalParseContext): Promise<ParsedSignalFields> => {
  const orderId = parseOrderId(input.orderId)
  return Promise.resolve({
    value: parseValue(input.value),
    currency: parseCurrency(input.currency, workspace),
    ...(orderId ? { orderId } : {}),
  })
}

const parseCustomerIdentifier = async ({
  workspace,
  input,
}: SignalParseContext): Promise<ParsedSignalFields> => {
  const email = input.email?.trim() || null
  const phone = input.phone?.trim() || null
  if (!(email || phone)) {
    throw manualError("identifierRequired")
  }
  const e164 = phone ? validCapiPhoneE164(phone, workspace.targetCountry) : null
  const hashed = await hashCustomerIdentifiers({ email, phone: e164 })
  if (email && !hashed.em) {
    throw manualError("emailInvalid")
  }
  if (phone && !e164) {
    throw manualError("phoneInvalid")
  }
  return { userData: hashed }
}

const signalParsers = {
  orderValue: parseOrderValue,
  customerIdentifier: parseCustomerIdentifier,
} satisfies Record<
  MetaCapiManualInputKind,
  (context: SignalParseContext) => Promise<ParsedSignalFields>
>

const findSignal = (eventName: string): MetaCapiManualSignal => {
  const signal = metaCapiManualSignals.find((s) => s.eventName === eventName)
  if (!signal) {
    throw manualError("signalNotManual")
  }
  return signal
}

export const loadInbox = (
  workspace: SignalWorkspace,
  contactInbox: SignalContactInbox,
): Promise<InboxModel> =>
  inboxService.findByIdOrFail({
    workspaceId: workspace.id,
    id: contactInbox.inboxId,
  })

export const isLoginSupported = (
  channel: MetaCapiChannel,
  integration: MetaConversionsIntegration,
): boolean => {
  try {
    sendAdapterFor(channel).assertSupported(integration)
    return true
  } catch {
    return false
  }
}

const loadSignalTarget = async (
  workspace: SignalWorkspace,
  contactInbox: SignalContactInbox,
): Promise<SignalTarget | null> => {
  const inbox = await loadInbox(workspace, contactInbox)
  const channel = metaCapiChannelSchema.safeParse(inbox.channel)
  if (!channel.success) {
    return null
  }
  const integration = await resolveIntegrationForChannel(channel.data, {
    inboxId: inbox.id,
    workspaceId: workspace.id,
  })
  return { channel: channel.data, integration, inbox }
}

const connectionErrorKeys = {
  connected: null,
  notConnected: "notConnected",
  reconnect: "reconnectRequired",
} as const satisfies Record<CapiConnection, MetaCapiManualErrorKey | null>

/** Refuses (with a declared error) a target a signal cannot be sent through right now. */
export function assertSendable(
  target: SignalTarget | null,
  contactInbox: SignalContactInbox,
): SignalTarget {
  if (!(target && isLoginSupported(target.channel, target.integration))) {
    throw manualError("channelUnsupported")
  }
  const connectionError =
    connectionErrorKeys[
      resolveIntegrationCapiConnection(target.channel, target.integration)
    ]
  if (connectionError) {
    throw manualError(connectionError)
  }
  if (customerSendBlocker(target.channel, contactInbox)) {
    throw manualError("clickIdMissing")
  }
  return target
}

/**
 * Why a chat event about this customer cannot go out whatever the event is: a
 * channel keyed to an ad click needs the customer's click (today WhatsApp).
 * Known before the event is chosen, so a dialog can say so at the first step.
 */
export const customerSendBlocker = (
  channel: MetaCapiChannel,
  contactInbox: Pick<SignalContactInbox, "referral">,
): "noClickId" | null =>
  capiEventRequiresCtwaClid(channel, "business_messaging") &&
  !contactInbox.referral?.ctwaClid
    ? "noClickId"
    : null

/** A manual send is delivered in the request, so the scope cache is not refreshed against Meta. */
const keepStoredScope: CapiScopeRefresher = (_channel, integration) =>
  Promise.resolve(integration)

const buildSourceKey = async (
  idempotencyKey: string | null | undefined,
): Promise<string> => {
  if (idempotencyKey === null || idempotencyKey === undefined) {
    return `${MANUAL_SOURCE_KEY_PREFIX}${createId()}`
  }
  const key = idempotencyKeySchema.parse(idempotencyKey)
  return `${MANUAL_SOURCE_KEY_PREFIX}${await sha256Hex(key)}`
}

/** The input with the friendly fields resolved: one Meta event name, and the order's value, currency and number. */
async function resolveManualInput(
  input: SendManualEventInput,
): Promise<SendManualEventInput & { eventName: string }> {
  const { event } = input
  const eventName =
    input.eventName ??
    (event && adsConversionEventTypeConfig[event].metaEventName)
  if (
    eventName === undefined ||
    (input.eventName !== undefined && event !== undefined)
  ) {
    throw new MetaConversionsRequestError("eventSelectionInvalid")
  }
  if (input.orderNumber === undefined) {
    return { ...input, eventName }
  }
  if (input.value || input.currency || input.orderId?.trim()) {
    throw new MetaConversionsRequestError("orderFieldsConflict")
  }
  const order = await loadOrderFields({
    workspaceId: input.workspace.id,
    orderNumber: input.orderNumber,
  })
  if (!order) {
    throw new MetaConversionsRequestError("orderNotFound")
  }
  const internalEvent = internalEventOfMetaName(eventName)
  return {
    ...input,
    eventName,
    // The order's own time for this event, as the in-store route does.
    occurredAt:
      input.occurredAt ??
      (internalEvent ? occurrenceTimeOf(order, internalEvent) : undefined),
    value: order.value,
    currency: order.currency,
    orderId: order.orderId,
    storeOrderId: order.id,
    contents: order.contents ?? undefined,
    contentIds: order.contentIds ?? undefined,
  }
}

/**
 * What every manual send, check and test starts with: the friendly fields
 * resolved, the signal's own input validated and the target loaded. Throws the
 * declared error of anything invalid.
 */
export async function prepareManualEvent(rawInput: SendManualEventInput) {
  const input = await resolveManualInput(rawInput)
  const signal = findSignal(input.eventName)
  const fields = await signalParsers[signal.input]({
    workspace: input.workspace,
    input,
  })
  const loaded = await loadSignalTarget(input.workspace, input.contactInbox)
  return { input, signal, fields, loaded }
}

/** The time the event happened as the chat window accepts it, or why not: never in the future, never older than Meta takes. */
export const eventTimeError = (occurredAt: Date | undefined) =>
  occurredAt
    ? validateEventAge(occurredAt, "business_messaging", new Date())
    : null

/** Refuses an event time the chat window does not accept; the time is the caller's or the order's. */
export function assertEventTimeAccepted(occurredAt: Date | undefined): void {
  const error = eventTimeError(occurredAt)
  if (error) {
    throw new MetaConversionsRequestError(
      error.code === metaConversionsErrors.eventInFuture.code
        ? "eventInFuture"
        : "eventTooOld",
      error.message,
    )
  }
}

/**
 * Sends one member- or agent-chosen signal for a contact's conversation and
 * returns its final outcome. Never capped per UTC day, not even on WhatsApp: the
 * caller asked for this event.
 *
 * Delivery is synchronous: the row is stored already claimed (`sending`), Meta is
 * called inside this request with a bounded timeout, and there is no retry and
 * no queue, so the caller learns right away whether it worked. Any error ends the
 * event `failed`; a send that got no answer ends `failed` with `outcomeUnknown`
 * and is never resent by the system. A row left `sending` by a crash is ended as
 * `outcomeUnknown` by the sweep.
 *
 * A repeated idempotency key returns the stored outcome as it is now (a sent,
 * failed or still-`sending` event) and never sends again; the same key with
 * another payload is a conflict. No blocked-owner guard here (invariant 15 is for
 * jobs that must not retry): a frozen workspace is refused by the entry point
 * with an error the caller sees, not skipped silently.
 */
export async function sendManualEvent(
  rawInput: SendManualEventInput,
): Promise<ManualEventResult> {
  const { input, signal, fields, loaded } = await prepareManualEvent(rawInput)
  // Only a time the caller named is part of the request's identity.
  const explicitOccurredAt = rawInput.occurredAt
  const sourceKey = await buildSourceKey(input.idempotencyKey)
  const requested = (target: SignalTarget) =>
    enqueueEventInput.parse({
      workspaceId: input.workspace.id,
      channel: target.channel,
      contactInboxId: input.contactInbox.id,
      inboxId: target.inbox.id,
      sourceKey,
      source: "manual",
      eventName: signal.eventName,
      actionSource: "business_messaging",
      createdById: input.createdById,
      conversationId: input.conversationId,
      contents: input.contents,
      contentIds: input.contentIds,
      storeOrderId: input.storeOrderId,
      occurredAt: input.occurredAt,
      ...fields,
    })

  // A replay is answered from the stored event before any refusal: the first
  // attempt was accepted, and the connection may have changed since.
  if (loaded && input.idempotencyKey) {
    const held = (
      await findHeldKeys({
        workspaceId: input.workspace.id,
        channel: loaded.channel,
        sourceKeys: [sourceKey],
      })
    ).get(sourceKey)
    if (held) {
      return await replayHeld(
        held,
        requested(loaded),
        loaded,
        explicitOccurredAt,
      )
    }
  }

  assertEventTimeAccepted(input.occurredAt)
  const target = assertSendable(loaded, input.contactInbox)
  const parsed = requested(target)
  const claimToken = crypto.randomUUID()
  const { event, duplicate, replayKey } = await metaConversionsService
    .enqueueForIntegration(
      {
        ...parsed,
        // A caller's idempotency key outlives the working row (see `replayHeld`).
        reserveKey: Boolean(input.idempotencyKey),
        requestHash: input.idempotencyKey
          ? (await manualRequestHashes(parsed, target, explicitOccurredAt))
              .current
          : undefined,
      },
      target.integration,
      { claimToken },
    )
    .then((result) => {
      if ("alreadySent" in result) {
        throw orderEventAlreadySentError(result.alreadySent)
      }
      return {
        ...result,
        replayKey: result.duplicate ? result.replayKey : null,
      }
    })
    .catch((error: unknown) => {
      // Disconnected between the check above and the insert.
      throw isMetaConversionsError(error, "destinationNotConnected")
        ? manualError("notConnected")
        : error
    })
  if (duplicate) {
    if (event) {
      return replayStored(event, parsed, explicitOccurredAt)
    }
    if (replayKey) {
      return await replayHeld(
        {
          row: null,
          originId: replayKey.originId,
          requestHash: replayKey.requestHash,
        },
        parsed,
        target,
        explicitOccurredAt,
      )
    }
    throw manualError("idempotencyKeyConflict")
  }

  try {
    await deliverClaimedMetaCapiEvent({
      event,
      lease: { id: event.id, workspaceId: event.workspaceId, claimToken },
      mode: "immediate",
      refreshScopeCache: keepStoredScope,
    })
  } catch (error) {
    // A throw after the send (ending the lease, writing the Error Log) must not
    // reject: the caller would retry and Meta does not de-duplicate. The stored
    // row below is the outcome; a row still `sending` is swept as outcomeUnknown.
    logger.error(
      { err: error, eventId: event.id, workspaceId: event.workspaceId },
      "Manual Meta CAPI delivery threw after the event was claimed",
    )
  }
  // The delivery ends the lease in one of several statuses (or loses it); the
  // stored row is the one source of the outcome. If it cannot be read, the row
  // was still inserted and the send may have gone out, so the request must not
  // fail: a header-only retry would mint a fresh source key and send again, and
  // Meta does not de-duplicate. Answer with the inserted (`sending`) snapshot; a
  // lease that is still held is swept as outcomeUnknown.
  const final = await metaConversionsService
    .findWorkspaceEvent({ id: event.id, workspaceId: event.workspaceId })
    .catch((err: unknown) => {
      logger.error(
        { err, eventId: event.id, workspaceId: event.workspaceId },
        "Manual Meta CAPI event was sent but its stored status could not be read",
      )
      return null
    })
  return { ...projectEvent(final ?? event), duplicate: false }
}

/**
 * A manual event by id, with the contact it
 * belongs to so the caller can apply its own scope rules. Null for any other
 * source: flow and trigger events are not readable through this path.
 */
export async function getManualEvent(input: {
  workspaceId: string
  id: string
}): Promise<ManualEventScoped | null> {
  const event = await metaConversionsService.findWorkspaceEvent(input)
  if (!event) {
    return await getArchivedManualEvent(input)
  }
  if (event.source !== "manual") {
    return null
  }
  // A manual event always has a contact inbox (offline events are `offline`).
  const { contactInboxId } = event
  const contactInbox = contactInboxId
    ? await contactInboxService.findByUncached({
        where: { id: contactInboxId },
      })
    : null
  return {
    event: projectEvent(event),
    contactId: contactInbox?.contactId ?? null,
  }
}

/** A manual event whose working row was pruned, from its history row (`manualTest` events stay unreadable, as before). */
async function getArchivedManualEvent(input: {
  workspaceId: string
  id: string
}): Promise<ManualEventScoped | null> {
  const archived = await conversionEventRepository.findByOrigin({
    workspaceId: input.workspaceId,
    originStore: "metaCapi",
    originId: input.id,
  })
  if (archived?.rawSource !== "manual") {
    return null
  }
  const event = projectArchivedEvent(archived)

  return event ? { event, contactId: archived.contactId } : null
}
