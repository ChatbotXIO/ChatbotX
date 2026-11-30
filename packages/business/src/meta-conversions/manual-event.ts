import { metaCapiEventRepository } from "@chatbotx.io/database/repositories"
import type {
  ContactInboxModel,
  InboxModel,
  MetaCapiEventModel,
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
  metaCapiCurrencySchema,
  metaCapiManualSignals,
  metaCapiOrderIdSchema,
  metaCapiValueSchema,
} from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { hasPhoneNumber } from "../contact/extract-contact"
import { contactService } from "../contact/service"
import { contactInboxService } from "../contact-inbox/service"
import { ChatbotXException } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { workspaceCurrencyDefault } from "../pipeline/currency-rules"
import { capiEventRequiresCtwaClid } from "./channel-policy"
import {
  type CapiConnection,
  resolveIntegrationCapiConnection,
} from "./connection-state"
import {
  type CapiScopeRefresher,
  deliverClaimedMetaCapiEvent,
} from "./delivery"
import {
  deriveMetaCapiFailureReason,
  type MetaCapiFailureReason,
} from "./failure-reason"
import { hashCustomerIdentifiers } from "./hash-user-data"
import {
  enqueueEventInput,
  type MetaConversionsIntegration,
  type ParsedEnqueueEventInput,
} from "./schema"
import {
  metaConversionsService,
  resolveIntegrationForChannel,
  sendAdapterFor,
} from "./service"

/**
 * Declared failures of a manual signal. Each code is a stable contract the API
 * layers map to their error sets; `status` is the HTTP status they carry.
 */
export const metaCapiManualErrors = {
  signalNotManual: {
    code: "metaCapiSignalNotManual",
    status: 422,
    message: "This event cannot be sent manually",
  },
  channelUnsupported: {
    code: "metaCapiChannelUnsupported",
    status: 422,
    message: "This channel does not support Meta Conversions API events",
  },
  notConnected: {
    code: "metaCapiNotConnected",
    status: 409,
    message: "Meta Conversions API is not connected for this channel",
  },
  reconnectRequired: {
    code: "metaCapiReconnectRequired",
    status: 409,
    message: "Meta Conversions API must be reconnected for this channel",
  },
  clickIdMissing: {
    code: "metaCapiClickIdMissing",
    status: 409,
    message:
      "WhatsApp events need a click-to-WhatsApp ad click id, which this contact does not have",
  },
  valueInvalid: {
    code: "metaCapiValueInvalid",
    status: 422,
    message: "A positive value such as 19.99 is required",
  },
  currencyInvalid: {
    code: "metaCapiCurrencyInvalid",
    status: 422,
    message: "Currency must be a valid 3-letter ISO 4217 code such as USD",
  },
  orderIdInvalid: {
    code: "metaCapiOrderIdInvalid",
    status: 422,
    message: "The order id must be 1 to 200 characters",
  },
  identifierRequired: {
    code: "metaCapiIdentifierRequired",
    status: 422,
    message: "An email or a phone number is required",
  },
  emailInvalid: {
    code: "metaCapiEmailInvalid",
    status: 422,
    message: "The email address is not valid",
  },
  phoneInvalid: {
    code: "metaCapiPhoneInvalid",
    status: 422,
    message: "The phone number is not valid for the workspace country",
  },
  idempotencyKeyConflict: {
    code: "metaCapiEventIdempotencyKeyConflict",
    status: 409,
    message: "This idempotency key was already used for a different event",
  },
} as const satisfies Record<
  string,
  { code: string; status: number; message: string }
>

export type MetaCapiManualErrorKey = keyof typeof metaCapiManualErrors

const manualError = (key: MetaCapiManualErrorKey): ChatbotXException => {
  const { code, status, message } = metaCapiManualErrors[key]
  return new ChatbotXException(message, code, status)
}

/** Whether a conversation's inbox can send a signal at all. */
export const metaCapiSupportStates = [
  "supported",
  "unsupportedChannel",
  "unsupportedLogin",
] as const
export type MetaCapiSupportState = (typeof metaCapiSupportStates)[number]

type SignalWorkspace = Pick<WorkspaceModel, "id" | "targetCountry">
type SignalContactInbox = Pick<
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
  eventName: string
  value?: string | number | null
  currency?: string | null
  /** `custom_data.order_id`; used only by `orderValue` signals. */
  orderId?: string | null
  email?: string | null
  phone?: string | null
  idempotencyKey?: string | null
  createdById?: string
  conversationId?: string
}

/** The only fields of a stored event a caller may see. */
export type ManualEventStatus = {
  id: string
  eventName: string
  status: MetaCapiEventModel["capiStatus"]
  orderId: string | null
  failureReason: MetaCapiFailureReason | null
  createdAt: Date
  sentAt: Date | null
}

/** A manual send's outcome: the final status, or the stored one for a replayed key. */
export type ManualEventResult = ManualEventStatus & { duplicate: boolean }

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

const supportedCurrencies: ReadonlySet<string> = new Set(
  Intl.supportedValuesOf("currency"),
)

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
  const parsed = metaCapiValueSchema.safeParse(
    typeof raw === "number" ? String(raw) : raw,
  )
  if (!parsed.success || Number(parsed.data) <= 0) {
    throw manualError("valueInvalid")
  }
  return parsed.data
}

const parseCurrency = (
  raw: string | null | undefined,
  workspace: SignalWorkspace,
): string => {
  if (!raw) {
    return workspaceCurrencyDefault(workspace.targetCountry).currency
  }
  const parsed = metaCapiCurrencySchema.safeParse(raw)
  if (!(parsed.success && supportedCurrencies.has(parsed.data))) {
    throw manualError("currencyInvalid")
  }
  return parsed.data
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
  const e164 = phone
    ? hasPhoneNumber(phone, workspace.targetCountry, "E.164")
    : null
  const hashed = await hashCustomerIdentifiers({ email, phone: e164 })
  if (email && !hashed.em) {
    throw manualError("emailInvalid")
  }
  if (phone && !hashed.ph) {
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

type SignalTarget = {
  channel: MetaCapiChannel
  integration: MetaConversionsIntegration
  inbox: InboxModel
}

const loadInbox = (
  workspace: SignalWorkspace,
  contactInbox: SignalContactInbox,
): Promise<InboxModel> =>
  inboxService.findByIdOrFail({
    workspaceId: workspace.id,
    id: contactInbox.inboxId,
  })

const isLoginSupported = (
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
function assertSendable(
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
  if (
    capiEventRequiresCtwaClid(target.channel, "business_messaging") &&
    !contactInbox.referral?.ctwaClid
  ) {
    throw manualError("clickIdMissing")
  }
  return target
}

const projectEvent = (event: MetaCapiEventModel): ManualEventStatus => ({
  id: event.id,
  eventName: event.eventName,
  status: event.capiStatus,
  orderId: event.orderId ?? null,
  failureReason: deriveMetaCapiFailureReason(event),
  createdAt: event.createdAt,
  sentAt: event.capiSentAt,
})

/** A manual send is delivered in the request, so the scope cache is not refreshed against Meta. */
const keepStoredScope: CapiScopeRefresher = (_channel, integration) =>
  Promise.resolve(integration)

const LEADING_ZEROS = /^0+(?=\d)/
const TRAILING_ZEROS = /0+$/

/** `19.90` and `19.9` are one amount; no float, so long decimals stay distinct. */
const canonicalDecimal = (value: string): string => {
  const [integer = "", fraction = ""] = value.trim().split(".")
  const whole = integer.replace(LEADING_ZEROS, "")
  const decimals = fraction.replace(TRAILING_ZEROS, "")
  return decimals ? `${whole}.${decimals}` : whole
}

const sameDecimal = (a: string | null, b: string | null): boolean =>
  a === null || b === null
    ? a === b
    : canonicalDecimal(a) === canonicalDecimal(b)

const canonicalUserData = (userData: HashedCapiUserData | null): string =>
  JSON.stringify(
    (["em", "ph"] as const).map((key) => [...(userData?.[key] ?? [])].sort()),
  )

/** Whether a stored event is the one this request would have created. */
const isSameRequest = (
  stored: MetaCapiEventModel,
  requested: ParsedEnqueueEventInput,
): boolean =>
  stored.eventName === requested.eventName &&
  stored.contactInboxId === requested.contactInboxId &&
  (stored.currency ?? null) === (requested.currency ?? null) &&
  (stored.orderId ?? null) === (requested.orderId ?? null) &&
  sameDecimal(stored.value ?? null, requested.value ?? null) &&
  canonicalUserData(stored.userData ?? null) ===
    canonicalUserData(requested.userData ?? null)

const buildSourceKey = async (
  idempotencyKey: string | null | undefined,
): Promise<string> => {
  if (idempotencyKey === null || idempotencyKey === undefined) {
    return `${MANUAL_SOURCE_KEY_PREFIX}${createId()}`
  }
  const key = idempotencyKeySchema.parse(idempotencyKey)
  return `${MANUAL_SOURCE_KEY_PREFIX}${await sha256Hex(key)}`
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
  input: SendManualEventInput,
): Promise<ManualEventResult> {
  const signal = findSignal(input.eventName)
  const fields = await signalParsers[signal.input]({
    workspace: input.workspace,
    input,
  })
  const loaded = await loadSignalTarget(input.workspace, input.contactInbox)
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
      ...fields,
    })

  // A replay is answered from the stored event before any refusal: the first
  // attempt was accepted, and the connection may have changed since.
  if (loaded && input.idempotencyKey) {
    const stored = await metaCapiEventRepository.findBySourceKey({
      workspaceId: input.workspace.id,
      channel: loaded.channel,
      sourceKey,
    })
    if (stored) {
      return replayStored(stored, requested(loaded))
    }
  }

  const target = assertSendable(loaded, input.contactInbox)
  const parsed = requested(target)
  const claimToken = crypto.randomUUID()
  const { event, duplicate } =
    await metaConversionsService.enqueueForIntegration(
      parsed,
      target.integration,
      { claimToken },
    )
  if (duplicate) {
    if (!event) {
      throw manualError("idempotencyKeyConflict")
    }
    return replayStored(event, parsed)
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

/** Returns the stored event for a repeated key, or a conflict when the payload differs. */
function replayStored(
  event: MetaCapiEventModel,
  requested: ParsedEnqueueEventInput,
): ManualEventResult {
  if (!isSameRequest(event, requested)) {
    throw manualError("idempotencyKeyConflict")
  }
  return { ...projectEvent(event), duplicate: true }
}

/**
 * What the signal popover needs to open: support, connection and test mode,
 * from one integration read and no Meta call.
 */
export async function getConversationSignalState(input: {
  workspace: SignalWorkspace
  contactInbox: SignalContactInbox
  /** Whether the caller may see the contact's email and phone; false skips the contact read. */
  includeCustomerIdentifier: boolean
}): Promise<ConversationSignalState> {
  const { workspace, contactInbox, includeCustomerIdentifier } = input
  const inbox = await loadInbox(workspace, contactInbox)
  const base = {
    defaultCurrency: workspaceCurrencyDefault(workspace.targetCountry).currency,
    inbox: { id: inbox.id, channel: inbox.channel },
  }
  const channel = metaCapiChannelSchema.safeParse(inbox.channel)
  if (!channel.success) {
    return {
      ...base,
      support: "unsupportedChannel",
      connection: "notConnected",
      testMode: false,
      integrationId: null,
      customerIdentifier: null,
    }
  }
  const integration = await resolveIntegrationForChannel(channel.data, {
    inboxId: inbox.id,
    workspaceId: workspace.id,
  })
  const contact = includeCustomerIdentifier
    ? await contactService.findById({
        workspaceId: workspace.id,
        id: contactInbox.contactId,
      })
    : null
  return {
    ...base,
    customerIdentifier: contact?.phoneNumber || contact?.email || null,
    support: isLoginSupported(channel.data, integration)
      ? "supported"
      : "unsupportedLogin",
    connection: resolveIntegrationCapiConnection(channel.data, integration),
    testMode: Boolean(integration.capiTestEventCode),
    integrationId: integration.id,
  }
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
  if (event?.source !== "manual") {
    return null
  }
  const contactInbox = await contactInboxService.findByUncached({
    where: { id: event.contactInboxId },
  })
  return {
    event: projectEvent(event),
    contactId: contactInbox?.contactId ?? null,
  }
}
