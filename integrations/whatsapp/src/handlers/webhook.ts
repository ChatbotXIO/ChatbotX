import { whatsappVoipSignalingService } from "@chatbotx.io/business/whatsapp-call/voip-signaling-service"
import {
  type HandleRequestProps,
  type ReceivedMessageProps,
  resolveSignaturePolicy,
  SdkException,
} from "@chatbotx.io/sdk"
import { sha256Hex, verifyHmacSha256Signature } from "@chatbotx.io/utils/crypto"
import type {
  IntegrationJobData,
  WhatsappIdentityChangePayload,
} from "@chatbotx.io/worker-config"
import type { OnMessageArgs, OnStatusArgs } from "whatsapp-api-js/emitters"
import { WhatsAppAPI as Middleware } from "whatsapp-api-js/middleware/next"
import type { GetParams } from "whatsapp-api-js/types"
import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import {
  extractAccountUpdatePayloads,
  type WhatsappAccountUpdatePayload,
} from "../lib/account-update"
import {
  type WhatsappAutomaticEventPayload,
  whatsappAutomaticEventNameSchema,
  whatsappAutomaticEventsValueSchema,
} from "../lib/automatic-events"
import {
  extractCallEventPayloads,
  type WhatsappCallEventPayload,
} from "../lib/calls"
import {
  isStandbyEchoItem,
  readHandoverPhoneNumberId,
  THREAD_CONTROL_EVENT_JOB_NAME,
  THREAD_CONTROL_JOB_ID_PREFIX,
  type ThreadControlJobPayload,
} from "../lib/conversation-routing"
import { logger } from "../lib/logger"
import {
  extractWhatsappStatusRecipientUserId,
  extractWhatsappUserIdentity,
} from "../lib/raw-identity"
import { readWhatsappReaction } from "../lib/reaction"
import {
  readSmbEchoEdit,
  readSmbEchoKind,
  readSmbEchoRevokedMessageId,
  SMB_MESSAGE_ECHO_PAYLOAD_KIND,
  SMB_MESSAGE_ECHOES_FIELD,
  type SmbEchoKind,
  type SmbMessageEchoContact,
  type SmbMessageEchoEnvelope,
  smbEchoKinds,
  smbMessageEchoContactSchema,
  smbMessageEchoEnvelopeSchema,
} from "../lib/smb-message-echo"
import {
  extractIdentityChangePayloads,
  isSystemMessage,
} from "../lib/system-messages"
import { asString, readWebhookEntries } from "../lib/value"
import type { WhatsappConfig } from "../schema"

/** One buffered Coexistence history slice keyed by its phone number. */
type CoexistPayload = { phoneNumberId: string; value: unknown }
type AutomaticEventPayload = {
  phoneNumberId: string
  wabaId: string
  payload: WhatsappAutomaticEventPayload
}
type WebhookQueue = HandleRequestProps<WhatsappConfig>["queue"]

/**
 * Per Meta docs, coexist payloads arrive under three distinct `field` values
 * — not nested inside `messages`. Each field carries a differently-named
 * array on `value`:
 *
 *   field: "history"            → value.history[]            (legacy chat history)
 *   field: "smb_app_state_sync" → value.state_sync[]         (contact backfill)
 *
 * `smb_message_echoes` (messages the business sent from the Business app) is
 * NOT a Coexistence payload: it is delivered live, see
 * `extractSmbMessageEchoPayloads`.
 *
 * Legacy `value.smb_app_state_sync` and `value.history` forms (older Meta
 * shapes) are kept as fallbacks so old samples still parse.
 */
const COEXIST_FIELD_KEY: Record<string, string> = {
  history: "history",
  smb_app_state_sync: "state_sync",
}

export const extractCoexistPayloads = (rawBody: unknown): CoexistPayload[] => {
  const payloads: CoexistPayload[] = []
  for (const entry of readWebhookEntries(rawBody)) {
    const changes = (entry as { changes?: unknown }).changes
    if (!Array.isArray(changes)) {
      continue
    }
    for (const change of changes) {
      const value = (change as { value?: unknown }).value
      if (typeof value !== "object" || value === null) {
        continue
      }
      const typed = value as {
        history?: unknown
        state_sync?: unknown
        smb_app_state_sync?: unknown
        metadata?: { phone_number_id?: unknown }
      }
      const field = (change as { field?: unknown }).field
      const fieldKey =
        typeof field === "string" ? COEXIST_FIELD_KEY[field] : undefined

      const isCoexist =
        (fieldKey !== undefined &&
          Array.isArray((typed as Record<string, unknown>)[fieldKey])) ||
        Array.isArray(typed.history) ||
        Array.isArray(typed.smb_app_state_sync)

      const phoneNumberId = typed.metadata?.phone_number_id
      if (isCoexist && typeof phoneNumberId === "string") {
        payloads.push({ phoneNumberId, value })
      }
    }
  }
  return payloads
}

/**
 * Remove a deterministic-jobId job as soon as it fails: BullMQ keeps failed
 * jobs under their id, which would swallow the redelivery meant to reprocess
 * it. Completed jobs stay and keep deduping.
 */
const REDELIVERABLE_JOB_OPTIONS = { removeOnFail: true } as const

/**
 * A message the business sent is not a reply to wait on. Meta will not
 * redeliver once the webhook answered 200, and storing it may download media
 * and create the contact, so it rides out a transient failure longer than the
 * queue default (2 attempts): 5 attempts, 5s exponential backoff.
 */
type SmbEchoJobOptions = {
  removeOnFail: true
  attempts: number
  backoff: { type: "exponential"; delay: number }
}

const SMB_MESSAGE_ECHO_JOB_OPTIONS: SmbEchoJobOptions = {
  ...REDELIVERABLE_JOB_OPTIONS,
  attempts: 5,
  backoff: { type: "exponential", delay: 5000 },
}

/**
 * An edit or revoke can arrive while the message it changes is still being
 * stored by its own job (`retryIfMissing`), so it retries for longer than that
 * job does: 6 attempts, 5s exponential backoff.
 */
const SMB_ECHO_CHANGE_JOB_OPTIONS: SmbEchoJobOptions = {
  ...REDELIVERABLE_JOB_OPTIONS,
  attempts: 6,
  backoff: { type: "exponential", delay: 5000 },
}

/** One live echo to enqueue: its number, the queue job, and how it dedupes and retries. */
type SmbMessageEchoJob = {
  phoneNumberId: string
  jobId: string
  queueJob: IntegrationJobData
  options: SmbEchoJobOptions
}

type SmbEchoJobContext = {
  phoneNumberId: string
  echo: SmbMessageEchoEnvelope
  contact: SmbMessageEchoContact | undefined
}
type SmbEchoJobBuilder = (
  context: SmbEchoJobContext,
) => SmbMessageEchoJob | null

/**
 * The job id is deterministic so a Meta redelivery re-adds nothing; the message
 * row also dedupes by sourceId.
 */
const buildSmbEchoJobId = (
  kind: SmbEchoKind,
  { phoneNumberId, echo }: SmbEchoJobContext,
): string =>
  `wa-smb-${kind}-${toBullMqSafeIdSegment(phoneNumberId)}-${toBullMqSafeIdSegment(echo.id)}`

const buildSentMessageJob: SmbEchoJobBuilder = (context) => ({
  phoneNumberId: context.phoneNumberId,
  jobId: buildSmbEchoJobId(smbEchoKinds.message, context),
  options: SMB_MESSAGE_ECHO_JOB_OPTIONS,
  queueJob: {
    type: "incomingMessageEcho",
    data: {
      integrationType: "whatsapp",
      integrationIdentifier: context.phoneNumberId,
      payload: {
        kind: SMB_MESSAGE_ECHO_PAYLOAD_KIND,
        phoneID: context.phoneNumberId,
        echo: context.echo,
        ...(context.contact ? { contact: context.contact } : {}),
      },
    },
  },
})

/**
 * The fields every edit or revoke job shares: it changes a message that may
 * still be stored by its own job, so it waits for it (`retryIfMissing`).
 */
const changeJobFields = (context: SmbEchoJobContext) =>
  ({
    integrationType: "whatsapp",
    integrationIdentifier: context.phoneNumberId,
    retryIfMissing: true,
  }) as const

const buildChangeJob = (
  kind: SmbEchoKind,
  context: SmbEchoJobContext,
  queueJob: IntegrationJobData,
): SmbMessageEchoJob => ({
  phoneNumberId: context.phoneNumberId,
  jobId: buildSmbEchoJobId(kind, context),
  options: SMB_ECHO_CHANGE_JOB_OPTIONS,
  queueJob,
})

const buildEditJob: SmbEchoJobBuilder = (context) => {
  const edit = readSmbEchoEdit(context.echo)
  if (!edit) {
    logger.info(
      { phoneNumberId: context.phoneNumberId, echoId: context.echo.id },
      "Whatsapp SMB edit echo skipped: it names no message or carries no text",
    )
    return null
  }
  return buildChangeJob(smbEchoKinds.edit, context, {
    type: "updateIncomingMessage",
    data: {
      ...changeJobFields(context),
      messageId: edit.originalMessageId,
      newText: edit.newText,
    },
  })
}

const buildRevokeJob: SmbEchoJobBuilder = (context) => {
  const messageId = readSmbEchoRevokedMessageId(context.echo)
  if (!messageId) {
    logger.warn(
      { phoneNumberId: context.phoneNumberId, echoId: context.echo.id },
      "Whatsapp SMB revoke echo dropped: it names no message",
    )
    return null
  }
  return buildChangeJob(smbEchoKinds.revoke, context, {
    type: "deleteIncomingMessage",
    data: { ...changeJobFields(context), messageId },
  })
}

const SMB_ECHO_JOB_BUILDERS: Record<SmbEchoKind, SmbEchoJobBuilder> = {
  [smbEchoKinds.message]: buildSentMessageJob,
  [smbEchoKinds.edit]: buildEditJob,
  [smbEchoKinds.revoke]: buildRevokeJob,
}

const readSmbMessageEchoJobs = (
  value: Record<string, unknown>,
): SmbMessageEchoJob[] => {
  const phoneNumberId = asString(
    (value.metadata as { phone_number_id?: unknown } | undefined)
      ?.phone_number_id,
  )
  const echoes = value.message_echoes
  if (!(phoneNumberId && Array.isArray(echoes))) {
    return []
  }
  const contacts = Array.isArray(value.contacts) ? value.contacts : undefined
  const jobs: SmbMessageEchoJob[] = []
  for (const [index, rawEcho] of echoes.entries()) {
    const echo = smbMessageEchoEnvelopeSchema.safeParse(rawEcho)
    if (!echo.success) {
      logger.warn(
        { phoneNumberId, issues: echo.error.issues },
        "Whatsapp SMB message echo dropped: it has no usable id",
      )
      continue
    }
    const contact = smbMessageEchoContactSchema.safeParse(
      pickContactsForMessage(
        contacts,
        rawEcho,
        index,
        SMB_ECHO_IDENTITY_KEYS,
      )?.[0],
    )
    const job = SMB_ECHO_JOB_BUILDERS[readSmbEchoKind(echo.data.type)]({
      phoneNumberId,
      echo: echo.data,
      contact: contact.success ? contact.data : undefined,
    })
    if (job) {
      jobs.push(job)
    }
  }
  return jobs
}

/**
 * What the business did in the WhatsApp Business app, one job per echo. A sent
 * message takes the same path as a Messenger echo (`incomingMessageEcho`); an
 * edit or a revoke changes the stored message. None of them goes through the
 * Coexistence history buffer, which would only show them after its delay and
 * without a realtime event.
 */
export const extractSmbMessageEchoPayloads = (
  rawBody: unknown,
): SmbMessageEchoJob[] => {
  const jobs: SmbMessageEchoJob[] = []
  for (const entry of readWebhookEntries(rawBody)) {
    const changes = (entry as { changes?: unknown }).changes
    if (!Array.isArray(changes)) {
      continue
    }
    for (const change of changes) {
      const { field, value } = (change ?? {}) as {
        field?: unknown
        value?: unknown
      }
      if (
        field === SMB_MESSAGE_ECHOES_FIELD &&
        typeof value === "object" &&
        value !== null
      ) {
        jobs.push(...readSmbMessageEchoJobs(value as Record<string, unknown>))
      }
    }
  }
  return jobs
}

type AutomaticEventFieldExtractor = (props: {
  value: unknown
  wabaId: string
}) => AutomaticEventPayload[]

const automaticEventsEnvelopeSchema = whatsappAutomaticEventsValueSchema.extend(
  {
    automatic_events: z.array(z.unknown()),
  },
)

const automaticEventFieldExtractors: Record<
  string,
  AutomaticEventFieldExtractor
> = {
  automatic_events: (props: {
    value: unknown
    wabaId: string
  }): AutomaticEventPayload[] => {
    const envelope = automaticEventsEnvelopeSchema.safeParse(props.value)
    if (!envelope.success) {
      logger.warn(
        { issues: envelope.error.issues },
        "Whatsapp automatic event skipped: malformed payload",
      )
      return []
    }

    const payloads: AutomaticEventPayload[] = []
    for (const event of envelope.data.automatic_events) {
      const eventName =
        typeof event === "object" && event !== null
          ? (event as { event_name?: unknown }).event_name
          : undefined
      if (
        typeof eventName === "string" &&
        !whatsappAutomaticEventNameSchema.safeParse(eventName).success
      ) {
        logger.warn(
          { eventName },
          "Whatsapp automatic event skipped: unknown event_name",
        )
        continue
      }

      const parsed = whatsappAutomaticEventsValueSchema.safeParse({
        metadata: envelope.data.metadata,
        automatic_events: [event],
      })
      if (!parsed.success) {
        logger.warn(
          { issues: parsed.error.issues },
          "Whatsapp automatic event skipped: malformed payload",
        )
        continue
      }

      const payload = parsed.data.automatic_events[0]
      if (!payload) {
        continue
      }

      payloads.push({
        phoneNumberId: parsed.data.metadata.phone_number_id,
        wabaId: props.wabaId,
        payload,
      })
    }

    return payloads
  },
}

const toBullMqSafeIdSegment = (value: string): string =>
  value.replace(/[^a-zA-Z0-9._-]/g, "_")

/**
 * The phone number id the calling route pinned, if any. The per-integration
 * manual route pins its own number because it may be unsigned — otherwise a
 * forged payload could name another workspace's number. The shared platform
 * route is always HMAC-verified and multiplexes many numbers, so it pins
 * nothing.
 */
const resolvePinnedPhoneNumberId = (
  config: WhatsappConfig,
): string | undefined => {
  const pinned = config.phoneNumberId
  return typeof pinned === "string" && pinned.length > 0 ? pinned : undefined
}

/**
 * Drops items for any other number when one is pinned, logging each so a forged
 * or misrouted webhook stays visible. No-op when nothing is pinned.
 */
const dropMismatchedPhoneNumberId = <T extends { phoneNumberId: string }>(
  items: T[],
  pinnedPhoneNumberId: string | undefined,
  context: string,
): T[] => {
  if (!pinnedPhoneNumberId) {
    return items
  }
  return items.filter((item) => {
    if (item.phoneNumberId === pinnedPhoneNumberId) {
      return true
    }
    logger.warn(
      {
        context,
        pinnedPhoneNumberId,
        receivedPhoneNumberId: item.phoneNumberId,
      },
      "Whatsapp webhook change dropped: phone_number_id does not match the route-loaded integration",
    )
    return false
  })
}

/**
 * Keeps the items of numbers the route may speak for (all of them when the route does not say).
 * Asked once per number.
 */
const keepOwnedPhoneNumbers = async <T extends { phoneNumberId: string }>(
  items: T[],
  ownsPhoneNumber: WhatsappConfig["ownsPhoneNumber"],
): Promise<T[]> => {
  if (!ownsPhoneNumber) {
    return items
  }
  const owned = new Map<string, boolean>()
  for (const { phoneNumberId } of items) {
    if (!owned.has(phoneNumberId)) {
      owned.set(phoneNumberId, await ownsPhoneNumber(phoneNumberId))
    }
  }
  return items.filter((item) => owned.get(item.phoneNumberId))
}

export const extractAutomaticEventPayloads = (
  rawBody: unknown,
): AutomaticEventPayload[] => {
  const payloads: AutomaticEventPayload[] = []

  for (const entry of readWebhookEntries(rawBody)) {
    const wabaId =
      typeof entry === "object" && entry !== null
        ? (entry as { id?: unknown }).id
        : undefined
    const changes =
      typeof entry === "object" && entry !== null
        ? (entry as { changes?: unknown }).changes
        : undefined
    if (typeof wabaId !== "string" || !Array.isArray(changes)) {
      continue
    }

    for (const change of changes) {
      if (typeof change !== "object" || change === null) {
        continue
      }

      const field = (change as { field?: unknown }).field
      const extractor =
        typeof field === "string"
          ? automaticEventFieldExtractors[field]
          : undefined
      if (!extractor) {
        continue
      }

      const extractedPayloads = extractor({
        value: (change as { value?: unknown }).value,
        wabaId,
      })
      payloads.push(...extractedPayloads)
    }
  }

  return payloads
}

const handleGetHandshake = async (
  props: HandleRequestProps<WhatsappConfig>,
  middleware: Middleware,
) => {
  const url = new URL(props.req.url)
  const params = Object.fromEntries(url.searchParams.entries()) as GetParams
  return await middleware.get(params)
}

/**
 * A `messages` change value. `whatsapp-api-js@6.2.1`'s `post()` only reads
 * `entry[0].changes[0].messages[0]`, so a batched delivery must be fed to it
 * one item at a time.
 */
type MessagesChangeValue = {
  messages?: unknown[]
  statuses?: unknown[]
  contacts?: unknown[]
  metadata?: { phone_number_id?: unknown }
  [key: string]: unknown
}

/**
 * Splits a `messages` change into one value per `messages[]`/`statuses[]` item,
 * each with its own contact. Other shapes are returned unchanged.
 */
const readStringField = (value: unknown, key: string): string | undefined =>
  asString(
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)[key]
      : undefined,
  ) ?? undefined

/**
 * The fields that name the customer on a message. A customer's message carries
 * them as `from` / `from_user_id`; a message the business sent names the
 * recipient as `to` / `to_user_id`.
 */
type ContactIdentityKeys = { phone: string; userId: string }
const INBOUND_IDENTITY_KEYS: ContactIdentityKeys = {
  phone: "from",
  userId: "from_user_id",
}
const SMB_ECHO_IDENTITY_KEYS: ContactIdentityKeys = {
  phone: "to",
  userId: "to_user_id",
}

/**
 * The contact for one message of a batch, matched by identity
 * (`wa_id`/`user_id`), not position — Meta does not guarantee index alignment
 * and the SDK prefers `contact.wa_id` over `message.from`. Falls back to the
 * single contact of a single-contact change, and to position only for an equal-
 * length batch of unidentifiable messages.
 */
const pickContactsForMessage = (
  contacts: unknown[] | undefined,
  message: unknown,
  index: number,
  identityKeys: ContactIdentityKeys = INBOUND_IDENTITY_KEYS,
): unknown[] | undefined => {
  if (!Array.isArray(contacts) || contacts.length === 0) {
    return contacts
  }
  const phone = readStringField(message, identityKeys.phone)
  const userId = readStringField(message, identityKeys.userId)
  const matched = contacts.find(
    (contact) =>
      (phone !== undefined && readStringField(contact, "wa_id") === phone) ||
      (userId !== undefined && readStringField(contact, "user_id") === userId),
  )
  if (matched !== undefined) {
    return [matched]
  }
  if (phone === undefined && userId === undefined) {
    return contacts.length === 1 ? contacts : contacts.slice(index, index + 1)
  }
  return
}

/**
 * `whatsapp-api-js@6.2.1` reads `contact?.profile.name`, so a contact Meta
 * sends with only `wa_id`/`user_id` (no `profile`) crashes it and drops the
 * message. An empty `profile` lets it yield `name: undefined`; identity is
 * still read from `wa_id`/`user_id`.
 */
const withSdkSafeProfile = (
  contacts: unknown[] | undefined,
): unknown[] | undefined =>
  contacts?.map((contact) => {
    if (typeof contact !== "object" || contact === null) {
      return contact
    }
    const { profile } = contact as { profile?: unknown }
    return typeof profile === "object" && profile !== null
      ? contact
      : { ...contact, profile: {} }
  })

const splitMessagesChangeValue = (
  value: MessagesChangeValue,
): MessagesChangeValue[] => {
  const results: MessagesChangeValue[] = []

  if (Array.isArray(value.messages)) {
    for (const [index, message] of value.messages.entries()) {
      results.push({
        ...value,
        messages: [message],
        statuses: undefined,
        contacts: withSdkSafeProfile(
          pickContactsForMessage(value.contacts, message, index),
        ),
      })
    }
  }

  if (Array.isArray(value.statuses)) {
    for (const status of value.statuses) {
      results.push({ ...value, statuses: [status], messages: undefined })
    }
  }

  if (results.length > 0) {
    return results
  }
  return Array.isArray(value.messages) || Array.isArray(value.statuses)
    ? []
    : [value]
}

/**
 * One full webhook body per `messages` item, to feed the SDK once per item.
 * `calls` changes are excluded (handled by `extractCallEventPayloads`); items
 * for a non-pinned number are dropped before the SDK.
 */
const buildMessagesChangeBuffers = (
  rawBody: unknown,
  pinnedPhoneNumberId: string | undefined,
): ArrayBuffer[] => {
  const object =
    typeof rawBody === "object" && rawBody !== null
      ? (rawBody as { object?: unknown }).object
      : undefined
  const encoder = new TextEncoder()
  const buffers: ArrayBuffer[] = []

  for (const entry of readWebhookEntries(rawBody)) {
    const entryObj = entry as { id?: unknown; changes?: unknown }
    const changes = entryObj.changes
    if (!Array.isArray(changes)) {
      continue
    }
    for (const change of changes) {
      if (
        typeof change !== "object" ||
        change === null ||
        (change as { field?: unknown }).field !== "messages"
      ) {
        continue
      }
      const value = (change as { value?: unknown }).value
      if (typeof value !== "object" || value === null) {
        continue
      }
      const typedValue = value as MessagesChangeValue
      const phoneNumberId = typedValue.metadata?.phone_number_id
      if (
        pinnedPhoneNumberId &&
        (typeof phoneNumberId !== "string" ||
          phoneNumberId !== pinnedPhoneNumberId)
      ) {
        logger.warn(
          {
            context: "messages",
            pinnedPhoneNumberId,
            receivedPhoneNumberId: phoneNumberId,
          },
          "Whatsapp webhook change dropped: phone_number_id does not match the route-loaded integration",
        )
        continue
      }

      const nonSystemValue = {
        ...typedValue,
        messages: Array.isArray(typedValue.messages)
          ? typedValue.messages.filter((message) => !isSystemMessage(message))
          : typedValue.messages,
      }
      for (const singleValue of splitMessagesChangeValue(nonSystemValue)) {
        const body = {
          object,
          entry: [
            {
              id: entryObj.id,
              changes: [{ field: "messages", value: singleValue }],
            },
          ],
        }
        buffers.push(encoder.encode(JSON.stringify(body)).buffer as ArrayBuffer)
      }
    }
  }

  return buffers
}

/** One Conversation Routing item to enqueue as a `threadControlEvent` job. */
export type ConversationRoutingPayload = ThreadControlJobPayload & {
  phoneNumberId: string
  /** wamid / echo id used in the job id; `null` = hash the body instead. */
  dedupeKey: string | null
}

type RoutingChangeContext = {
  object: unknown
  entryId: unknown
  value: Record<string, unknown>
}

const isRoutingRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** `messaging_handovers`: one job per change value, keyed by its body hash. */
const splitHandoverChange = ({
  value,
}: RoutingChangeContext): ConversationRoutingPayload[] => {
  const phoneNumberId = readHandoverPhoneNumberId(value)
  if (!phoneNumberId) {
    logger.warn(
      "Whatsapp messaging_handovers dropped: recipient.phone_number_id missing",
    )
    return []
  }
  return [{ phoneNumberId, kind: "handover", body: value, dedupeKey: null }]
}

/**
 * Re-wraps one standby item as a single-item `raw` body that keeps
 * `field: "standby"`. Contacts also sit at `value.contacts` so the shared
 * BSUID/username reader (`lib/raw-identity.ts`) works unchanged.
 */
const buildStandbyRawBody = (
  context: RoutingChangeContext,
  standbyPart: Record<string, unknown>,
  contacts: unknown[] | undefined,
): unknown => ({
  object: context.object,
  entry: [
    {
      id: context.entryId,
      changes: [
        {
          field: "standby",
          value: {
            ...context.value,
            ...(contacts ? { contacts } : {}),
            standby: { ...standbyPart, ...(contacts ? { contacts } : {}) },
          },
        },
      ],
    },
  ],
})

const readContactProfileName = (
  contacts: unknown[] | undefined,
): string | undefined => {
  const profile = (
    contacts?.[0] as { profile?: { name?: unknown } } | undefined
  )?.profile
  return typeof profile?.name === "string" ? profile.name : undefined
}

const splitStandbyMessages = (
  context: RoutingChangeContext,
  phoneNumberId: string,
  standby: Record<string, unknown>,
): ConversationRoutingPayload[] => {
  if (!Array.isArray(standby.messages)) {
    return []
  }
  const contactList = Array.isArray(standby.contacts)
    ? standby.contacts
    : undefined
  const payloads: ConversationRoutingPayload[] = []
  for (const [index, message] of standby.messages.entries()) {
    const id = readStringField(message, "id")
    if (!id) {
      logger.warn("Whatsapp standby message dropped: message id missing")
      continue
    }
    const contacts = pickContactsForMessage(contactList, message, index)
    const from =
      readStringField(message, "from") ??
      readStringField(contacts?.[0], "wa_id") ??
      ""
    payloads.push({
      phoneNumberId,
      kind: "standbyMessage",
      dedupeKey: id,
      body: {
        phoneID: phoneNumberId,
        from,
        message,
        name: readContactProfileName(contacts),
        raw: buildStandbyRawBody(context, { messages: [message] }, contacts),
      },
    })
  }
  return payloads
}

const splitStandbyEchoes = (
  context: RoutingChangeContext,
  phoneNumberId: string,
  standby: Record<string, unknown>,
): ConversationRoutingPayload[] => {
  if (!Array.isArray(standby.message_echoes)) {
    return []
  }
  const payloads: ConversationRoutingPayload[] = []
  for (const echo of standby.message_echoes) {
    if (!isStandbyEchoItem(echo)) {
      logger.warn("Whatsapp standby echo dropped: id or message missing")
      continue
    }
    const sent = echo.message as Record<string, unknown>
    payloads.push({
      phoneNumberId,
      kind: "standbyEcho",
      dedupeKey: echo.id as string,
      body: {
        phoneID: phoneNumberId,
        from:
          readStringField(sent, "to") ??
          readStringField(sent, "recipient") ??
          "",
        message: echo,
        raw: buildStandbyRawBody(
          context,
          { message_echoes: [echo] },
          undefined,
        ),
      },
    })
  }
  return payloads
}

/**
 * `standby`: messages and echoes become one job each. `statuses[]` (receipts of
 * other partners' messages) are acknowledged and dropped (D14).
 */
const splitStandbyChange = (
  context: RoutingChangeContext,
): ConversationRoutingPayload[] => {
  const phoneNumberId = (
    context.value.metadata as { phone_number_id?: unknown }
  )?.phone_number_id
  const standby = context.value.standby
  if (typeof phoneNumberId !== "string" || !isRoutingRecord(standby)) {
    logger.warn("Whatsapp standby change dropped: malformed payload")
    return []
  }
  if (Array.isArray(standby.statuses) && standby.statuses.length > 0) {
    logger.debug(
      { count: standby.statuses.length },
      "Whatsapp standby statuses dropped",
    )
  }
  return [
    ...splitStandbyMessages(context, phoneNumberId, standby),
    ...splitStandbyEchoes(context, phoneNumberId, standby),
  ]
}

const conversationRoutingSplitters: Record<
  string,
  (context: RoutingChangeContext) => ConversationRoutingPayload[]
> = {
  messaging_handovers: splitHandoverChange,
  standby: splitStandbyChange,
}

/**
 * Every Conversation Routing item (`messaging_handovers`, `standby`) as one
 * `threadControlEvent` job payload — never as an `incomingMessage` directly.
 * Never throws on a malformed item. Needs no DB access.
 */
export const extractConversationRoutingPayloads = (
  rawBody: unknown,
  pinnedPhoneNumberId?: string,
): ConversationRoutingPayload[] => {
  const object =
    typeof rawBody === "object" && rawBody !== null
      ? (rawBody as { object?: unknown }).object
      : undefined
  const payloads: ConversationRoutingPayload[] = []

  for (const entry of readWebhookEntries(rawBody)) {
    const { id: entryId, changes } = entry as {
      id?: unknown
      changes?: unknown
    }
    if (!Array.isArray(changes)) {
      continue
    }
    for (const change of changes) {
      const { field, value } = (change ?? {}) as {
        field?: unknown
        value?: unknown
      }
      const splitter =
        typeof field === "string"
          ? conversationRoutingSplitters[field]
          : undefined
      if (splitter && isRoutingRecord(value)) {
        payloads.push(...splitter({ object, entryId, value }))
      }
    }
  }

  return dropMismatchedPhoneNumberId(
    payloads,
    pinnedPhoneNumberId,
    "conversationRouting",
  )
}

/**
 * Parses the verified body into payloads to enqueue. Never throws, so the
 * webhook can still ACK Meta.
 */
const parsePostPayloads = (
  rawBodyBuffer: ArrayBuffer,
  pinnedPhoneNumberId: string | undefined,
): {
  coexistPayloads: CoexistPayload[]
  smbMessageEchoJobs: SmbMessageEchoJob[]
  automaticEventPayloads: AutomaticEventPayload[]
  callEventPayloads: WhatsappCallEventPayload[]
  identityChangePayloads: WhatsappIdentityChangePayload[]
  messagesChangeBuffers: ArrayBuffer[]
  conversationRoutingPayloads: ConversationRoutingPayload[]
  accountUpdatePayloads: WhatsappAccountUpdatePayload[]
} => {
  let accountUpdatePayloads: WhatsappAccountUpdatePayload[] = []
  let conversationRoutingPayloads: ConversationRoutingPayload[] = []
  let coexistPayloads: CoexistPayload[] = []
  let smbMessageEchoJobs: SmbMessageEchoJob[] = []
  let automaticEventPayloads: AutomaticEventPayload[] = []
  let callEventPayloads: WhatsappCallEventPayload[] = []
  let identityChangePayloads: WhatsappIdentityChangePayload[] = []
  let messagesChangeBuffers: ArrayBuffer[] = []
  try {
    const rawBodyText = new TextDecoder().decode(rawBodyBuffer)
    const rawBody = JSON.parse(rawBodyText) as unknown
    coexistPayloads = extractCoexistPayloads(rawBody)
    smbMessageEchoJobs = extractSmbMessageEchoPayloads(rawBody)
    try {
      accountUpdatePayloads = extractAccountUpdatePayloads(rawBody)
    } catch (err) {
      logger.error(
        { err },
        "Whatsapp account_update extraction failed; webhook will still acknowledge",
      )
    }
    try {
      automaticEventPayloads = extractAutomaticEventPayloads(rawBody)
    } catch (err) {
      logger.error(
        { err },
        "Whatsapp automatic event extraction failed; webhook will still acknowledge",
      )
    }
    try {
      callEventPayloads = extractCallEventPayloads(rawBody)
    } catch (err) {
      logger.error(
        { err },
        "Whatsapp call event extraction failed; webhook will still acknowledge",
      )
    }
    try {
      identityChangePayloads = extractIdentityChangePayloads(rawBody)
    } catch (err) {
      logger.error(
        { err },
        "Whatsapp identity change extraction failed; webhook will still acknowledge",
      )
    }
    messagesChangeBuffers = buildMessagesChangeBuffers(
      rawBody,
      pinnedPhoneNumberId,
    )
    try {
      conversationRoutingPayloads = extractConversationRoutingPayloads(
        rawBody,
        pinnedPhoneNumberId,
      )
    } catch (err) {
      logger.error(
        { err },
        "Whatsapp conversation routing extraction failed; webhook will still acknowledge",
      )
    }
  } catch {
    logger.debug("Whatsapp webhook raw body was not JSON; continuing")
  }

  return {
    coexistPayloads,
    smbMessageEchoJobs,
    automaticEventPayloads,
    callEventPayloads,
    identityChangePayloads,
    messagesChangeBuffers,
    conversationRoutingPayloads,
    accountUpdatePayloads,
  }
}

const HUB_SIGNATURE_HEADER = "x-hub-signature-256"

type SignatureVerificationOutcome =
  | { verified: true; rawBodyBuffer: ArrayBuffer }
  | {
      verified: false
      rawBodyBuffer: ArrayBuffer
      reason: "missing-secret" | "missing-signature" | "invalid-signature"
    }

/**
 * Reads the raw body once and, per `resolveSignaturePolicy`, verifies `X-Hub-
 * Signature-256` before anything else (`enforce`) or accepts it unverified with
 * a log line for a manual integration without an app secret (`legacy-
 * unverified`).
 */
const verifyPostSignature = async (
  req: Request,
  config: WhatsappConfig,
): Promise<SignatureVerificationOutcome> => {
  const rawBodyBuffer = await req.arrayBuffer()
  const policy = resolveSignaturePolicy(config)

  if (policy === "legacy-unverified") {
    logger.warn(
      {
        reason: "manual-integration-without-app-secret",
        integrationId: config.integrationId,
      },
      "Whatsapp webhook accepted unverified: manual integration has no app secret configured",
    )
    return { verified: true, rawBodyBuffer }
  }

  const clientSecret = config.clientSecret
  if (!clientSecret) {
    return { verified: false, rawBodyBuffer, reason: "missing-secret" }
  }

  const signatureHeader = req.headers.get(HUB_SIGNATURE_HEADER)
  if (!signatureHeader) {
    return { verified: false, rawBodyBuffer, reason: "missing-signature" }
  }

  const isValid = await verifyHmacSha256Signature({
    rawBody: new Uint8Array(rawBodyBuffer),
    secret: clientSecret,
    signatureHeader,
  })
  if (!isValid) {
    return { verified: false, rawBodyBuffer, reason: "invalid-signature" }
  }

  return { verified: true, rawBodyBuffer }
}

/**
 * `whatsapp-api-js@6.2.1` fires these callbacks synchronously inside
 * `handle_post`, so once it resolves every callback has already run.
 */
const capturePostResult = async (input: {
  req: Request
  rawBodyBuffer: ArrayBuffer
  middleware: Middleware
}): Promise<
  | { type: "message"; data: OnMessageArgs }
  | { type: "status"; data: OnStatusArgs }
  | null
> => {
  // `whatsapp-api-js@6.2.2` rejects a request with no `Content-Length`
  // (GHSA-647v-fx48-f595). This body is a per-item buffer we already read and
  // verified, so the header must describe that buffer, not the original
  // delivery, and it must exist even when a proxy streamed the request.
  const headers = new Headers(input.req.headers)
  headers.set("Content-Length", String(input.rawBodyBuffer.byteLength))
  const reqWithBody = new Request(input.req.url, {
    method: input.req.method,
    headers,
    body: input.rawBodyBuffer.byteLength > 0 ? input.rawBodyBuffer : undefined,
  })

  let captured:
    | { type: "message"; data: OnMessageArgs }
    | { type: "status"; data: OnStatusArgs }
    | null = null

  input.middleware.on.message = (args: OnMessageArgs) => {
    captured = { type: "message", data: args }
  }
  input.middleware.on.sent = () => {
    captured = null
  }
  input.middleware.on.status = (args: OnStatusArgs) => {
    captured = { type: "status", data: args }
  }

  const handlePostStatus = await input.middleware.handle_post(reqWithBody)
  if (handlePostStatus !== 200) {
    throw new SdkException("Failed to handle webhook")
  }

  return captured
}

/**
 * Deterministic jobId so a whole-webhook redelivery re-adds nothing. Web Crypto
 * keeps this module edge-safe. A failure propagates: coexist payloads arrive
 * only once, so Meta must redeliver.
 */
const enqueueCoexistPayloads = async (
  queue: WebhookQueue,
  coexistPayloads: CoexistPayload[],
): Promise<void> => {
  for (const { phoneNumberId, value } of coexistPayloads) {
    const payloadHash = await sha256Hex(JSON.stringify(value))
    await queue?.add(
      "coexistWhatsappBuffer",
      {
        type: "coexistWhatsappBuffer",
        data: { phoneNumberId, payload: value },
      },
      {
        jobId: `wa-coexist-${toBullMqSafeIdSegment(phoneNumberId)}-${payloadHash}`,
        ...REDELIVERABLE_JOB_OPTIONS,
      },
    )
  }
}

/**
 * Lifecycle events arrive once and change connection state, so a failed
 * enqueue propagates (Meta redelivers) and the deterministic jobId makes the
 * redelivery a no-op for events that did get queued.
 */
const enqueueAccountUpdatePayloads = async (
  queue: WebhookQueue,
  accountUpdatePayloads: WhatsappAccountUpdatePayload[],
): Promise<void> => {
  for (const payload of accountUpdatePayloads) {
    const payloadHash = await sha256Hex(JSON.stringify(payload))
    await queue?.add(
      "providerAccountEvent",
      { type: "providerAccountEvent", data: payload },
      {
        jobId: `provider-account-whatsapp-${toBullMqSafeIdSegment(payload.account.id)}-${payload.event}-${payload.occurredAt}-${payloadHash}`,
        ...REDELIVERABLE_JOB_OPTIONS,
      },
    )
  }
}

const enqueueAutomaticEventPayloads = async (
  queue: WebhookQueue,
  automaticEventPayloads: AutomaticEventPayload[],
): Promise<void> => {
  // HIGH-6: the try/catch is per-event, not around the whole loop — one
  // failed enqueue is logged and skipped without aborting the rest of the
  // batch. The webhook still ACKs Meta either way, so a loop-wide catch used
  // to silently drop every event after the first failure.
  for (const { phoneNumberId, wabaId, payload } of automaticEventPayloads) {
    try {
      await queue?.add(
        "adsAutomaticEvent",
        {
          type: "adsAutomaticEvent",
          data: {
            integrationType: "whatsapp",
            integrationIdentifier: phoneNumberId,
            phoneNumberId,
            wabaId,
            payload,
          },
        },
        {
          jobId: `ads-auto-${toBullMqSafeIdSegment(phoneNumberId)}-${toBullMqSafeIdSegment(payload.id)}`,
        },
      )
    } catch (err) {
      logger.error(
        { err, phoneNumberId, eventId: payload.id },
        "Whatsapp automatic event enqueue failed; webhook will still acknowledge",
      )
    }
  }
}

const callEventJobIdSuffix = (
  event: WhatsappCallEventPayload["event"],
): string => {
  if (event.kind === "status") {
    return `${event.kind}-${event.status}`
  }
  return event.kind
}

/**
 * Terminate jobs are delayed slightly so interim status jobs commit first — the
 * terminate labels a FAILED call "declined" only if it sees REJECTED. The
 * worker also lets a late REJECTED upgrade `failed`, so this is a fast path,
 * not the only defense.
 */
const TERMINATE_JOB_DELAY_MS = 2000

/**
 * Call jobs retry longer than the default (the webhook is already ACKed, so a
 * dropped job loses the call), and failed jobs age out so their jobId does not
 * block a later redelivery.
 */
const CALL_EVENT_JOB_RETRY_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnFail: { age: 6 * 60 * 60 },
} as const

/**
 * The generic call-event job must never carry the SDP offer (it goes to Redis
 * and the signaling queue instead). The event is rebuilt explicitly so
 * `session` is truly absent at runtime.
 */
const stripVoipSession = (
  event: WhatsappCallEventPayload["event"],
): WhatsappCallEventPayload["event"] => {
  if (event.kind !== "connect" || !event.session) {
    return event
  }
  const { session: _session, ...rest } = event
  return rest
}

/**
 * Enqueue failures propagate so the route answers non-2xx and Meta redelivers;
 * deterministic jobIds make that safe.
 */
const enqueueCallEventPayloads = async (
  queue: WebhookQueue,
  callEventPayloads: WhatsappCallEventPayload[],
): Promise<void> => {
  for (const payload of callEventPayloads) {
    try {
      await queue?.add(
        "whatsappCallEvent",
        {
          type: "whatsappCallEvent",
          data: {
            integrationType: "whatsapp",
            integrationIdentifier: payload.phoneNumberId,
            payload: { ...payload, event: stripVoipSession(payload.event) },
          },
        },
        {
          // One job per call id per lifecycle step, deduping redeliveries.
          jobId: `wa-call-${toBullMqSafeIdSegment(payload.event.wacid)}-${callEventJobIdSuffix(payload.event)}`,
          ...CALL_EVENT_JOB_RETRY_OPTIONS,
          ...(payload.event.kind === "terminate"
            ? { delay: TERMINATE_JOB_DELAY_MS }
            : {}),
        },
      )
    } catch (err) {
      logger.error(
        {
          err,
          phoneNumberId: payload.phoneNumberId,
          wacid: payload.event.wacid,
        },
        "Whatsapp call event enqueue failed",
      )
      throw err
    }
  }
}

/**
 * How far a connect timestamp may be from our clock and still be trusted — a
 * day absorbs skew and backlog but rejects milliseconds or placeholders.
 */
const CONNECT_TIMESTAMP_TOLERANCE_MS = 24 * 60 * 60 * 1000

/**
 * Meta's webhook timestamp in Unix seconds, or `undefined` (use the clock) when
 * missing or implausible — otherwise call hours would be judged against the
 * wrong year.
 */
const metaTimestampToEpochMs = (timestamp?: string): number | undefined => {
  const seconds = Number(timestamp)
  if (!(timestamp && Number.isFinite(seconds)) || seconds <= 0) {
    return
  }
  const epochMs = seconds * 1000
  return Math.abs(epochMs - Date.now()) > CONNECT_TIMESTAMP_TOLERANCE_MS
    ? undefined
    : epochMs
}

/**
 * VoIP connect branch, in addition to the generic call event (which still
 * creates the row and trigger). Runs only for a validated `session` on an
 * inbound connect. Failures propagate so Meta redelivers; the service calls are
 * idempotent.
 */
const enqueueVoipConnectSignaling = async (
  callEventPayloads: WhatsappCallEventPayload[],
): Promise<void> => {
  for (const payload of callEventPayloads) {
    const { event } = payload
    if (event.kind !== "connect") {
      continue
    }
    if (event.direction === "businessInitiated") {
      // A business-initiated connect carries the customer's answer to our own
      // offer — never route it into the inbound path, which would reject our
      // own dial.
      if (event.session?.sdpType === "answer") {
        if (!event.bizOpaqueCallbackData) {
          logger.warn(
            { phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
            "Whatsapp outbound answer: bizOpaqueCallbackData missing; falling back to wacid lookup",
          )
        }
        try {
          await whatsappVoipSignalingService.captureOutboundAnswer({
            phoneNumberId: payload.phoneNumberId,
            attemptId: event.bizOpaqueCallbackData ?? "",
            wacid: event.wacid,
            sdp: event.session.sdp,
          })
        } catch (err) {
          logger.error(
            { err, phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
            "Whatsapp outbound answer capture failed",
          )
          throw err
        }
      }
      continue
    }
    // Meta's own timestamp, so call hours are judged at ring time and stay
    // stable across redeliveries.
    const receivedAt = metaTimestampToEpochMs(event.timestamp)
    try {
      if (event.session) {
        await whatsappVoipSignalingService.captureConnectOffer({
          wacid: event.wacid,
          sdp: event.session.sdp,
          phoneNumberId: payload.phoneNumberId,
          receivedAt,
        })
      } else if (event.sessionInvalid) {
        // An SDP we cannot honor — reject it at Meta rather than let it ring
        // out.
        await whatsappVoipSignalingService.rejectUnprocessableConnect({
          wacid: event.wacid,
          phoneNumberId: payload.phoneNumberId,
          receivedAt,
        })
      }
    } catch (err) {
      logger.error(
        { err, phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
        "Whatsapp VoIP connect signaling enqueue failed",
      )
      throw err
    }
  }
}

/**
 * Meta-native recording/transcript delivery, in addition to the generic call
 * event. Failures propagate so Meta redelivers.
 */
const enqueueNativeCallCapture = async (
  callEventPayloads: WhatsappCallEventPayload[],
): Promise<void> => {
  for (const payload of callEventPayloads) {
    const { event } = payload

    if (event.kind === "recordingAvailable") {
      logger.info(
        {
          phoneNumberId: payload.phoneNumberId,
          wacid: event.wacid,
          mimeType: event.audio.mimeType,
          hasAudioUrl: Boolean(event.audio.url),
        },
        "[wa-call-recording] webhook call_recording_available received",
      )
      if (!(event.audio.url && event.audio.mimeType)) {
        logger.warn(
          { phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
          "Whatsapp native call recording skipped: missing audio url/mimeType",
        )
        continue
      }
      try {
        await whatsappVoipSignalingService.captureNativeRecordingAvailable({
          phoneNumberId: payload.phoneNumberId,
          wacid: event.wacid,
          audioMediaId: event.audio.mediaId,
          audioUrl: event.audio.url,
          mimeType: event.audio.mimeType,
        })
      } catch (err) {
        logger.error(
          { err, phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
          "Whatsapp native call recording capture failed",
        )
        throw err
      }
      continue
    }

    if (event.kind === "transcriptionAvailable") {
      logger.info(
        {
          phoneNumberId: payload.phoneNumberId,
          wacid: event.wacid,
          hasDocumentUrl: Boolean(event.document.url),
        },
        "[wa-call-transcript] webhook call_transcription_available received",
      )
      if (!event.document.url) {
        logger.warn(
          { phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
          "Whatsapp native call transcript skipped: missing document url",
        )
        continue
      }
      try {
        await whatsappVoipSignalingService.captureNativeTranscriptAvailable({
          phoneNumberId: payload.phoneNumberId,
          wacid: event.wacid,
          documentMediaId: event.document.mediaId,
          documentUrl: event.document.url,
        })
      } catch (err) {
        logger.error(
          { err, phoneNumberId: payload.phoneNumberId, wacid: event.wacid },
          "Whatsapp native call transcript capture failed",
        )
        throw err
      }
    }
  }
}

const enqueueIdentityChangePayloads = async (
  queue: WebhookQueue,
  identityChangePayloads: WhatsappIdentityChangePayload[],
): Promise<void> => {
  for (const payload of identityChangePayloads) {
    try {
      await queue?.add(
        "whatsappIdentityChange",
        {
          type: "whatsappIdentityChange",
          data: {
            integrationType: "whatsapp",
            integrationIdentifier: payload.phoneNumberId,
            payload,
          },
        },
        {
          jobId: `wa-sys-${toBullMqSafeIdSegment(payload.phoneNumberId)}-${toBullMqSafeIdSegment(payload.messageId)}`,
          ...REDELIVERABLE_JOB_OPTIONS,
        },
      )
    } catch (err) {
      logger.error(
        {
          err,
          messageId: payload.messageId,
          phoneNumberId: payload.phoneNumberId,
        },
        "Whatsapp identity change enqueue failed",
      )
      throw err
    }
  }
}

/**
 * A routing job carries one-shot side effects (the handover resume flow) that
 * Meta will not redeliver once our webhook answered 200, so it rides out a
 * transient Redis/DB failure longer than the queue default (2 attempts):
 * 5 attempts, 10s exponential backoff (~2.5 min). Enqueued here through the
 * raw queue the builder hands in, so the per-action `jobOptionsByAction` map in
 * `@chatbotx.io/worker-config` does not apply to it.
 */
const THREAD_CONTROL_EVENT_JOB_OPTIONS = {
  ...REDELIVERABLE_JOB_OPTIONS,
  attempts: 5,
  backoff: { type: "exponential", delay: 10_000 },
} as const

const dispatchWebhookResult = async (
  queue: WebhookQueue,
  result:
    | { type: "message"; data: OnMessageArgs }
    | { type: "status"; data: OnStatusArgs }
    | null,
): Promise<void> => {
  const reaction =
    result?.type === "message"
      ? readWhatsappReaction(result.data.message)
      : null
  if (result?.type === "message" && reaction) {
    // A reaction is not a message: it rides the shared `messageReaction` flow
    // (activity row on the reacted thread, like Instagram/Messenger) instead
    // of being stored as a "Received reaction" text message.
    const contactSourceId =
      asString(result.data.from) ??
      extractWhatsappUserIdentity(result.data.raw).sourceUserId
    if (contactSourceId) {
      await queue?.add(
        "messageReaction",
        {
          type: "messageReaction",
          data: {
            integrationType: "whatsapp",
            integrationIdentifier: result.data.phoneID,
            messageId: reaction.messageId,
            action: reaction.action,
            emoji: reaction.emoji,
            contactSourceId,
          },
        },
        {
          jobId: `wa-reaction-${toBullMqSafeIdSegment(result.data.phoneID)}-${toBullMqSafeIdSegment(result.data.message.id)}`,
          ...REDELIVERABLE_JOB_OPTIONS,
        },
      )
    }
    return
  }

  if (result?.type === "message" && result.data.message) {
    await queue?.add(
      "incomingMessage",
      {
        type: "incomingMessage",
        data: {
          integrationType: "whatsapp",
          integrationIdentifier: result.data.phoneID,
          payload: result.data,
        } as ReceivedMessageProps,
      },
      {
        // Deterministic jobId so a Meta redelivery re-adds nothing; the message
        // row also dedupes by sourceId.
        jobId: `wa-msg-${toBullMqSafeIdSegment(result.data.phoneID)}-${toBullMqSafeIdSegment(result.data.message.id)}`,
        ...REDELIVERABLE_JOB_OPTIONS,
      },
    )
  }

  if (result?.type === "status") {
    const statusData = result.data

    if (
      statusData.status === "delivered" ||
      statusData.status === "failed" ||
      statusData.status === "read"
    ) {
      await queue?.add(
        "messageStatus",
        {
          type: "messageStatus",
          data: {
            integrationIdentifier: result.data.phoneID,
            integrationType: "whatsapp",
            payload: {
              phoneID: result.data.phoneID,
              phone: result.data.phone,
              recipientUserId: extractWhatsappStatusRecipientUserId(
                result.data.raw,
              ),
              messageId: statusData.id,
              status: statusData.status,
              timestamp: statusData.timestamp,
              error: result.data.error,
            },
          },
        },
        {
          // Deterministic jobId — see the `incomingMessage` comment above.
          jobId: `wa-status-${toBullMqSafeIdSegment(result.data.phoneID)}-${toBullMqSafeIdSegment(statusData.id)}-${toBullMqSafeIdSegment(statusData.status)}`,
          ...REDELIVERABLE_JOB_OPTIONS,
        },
      )
    }
  }
}

/**
 * One job per routing item with a deterministic, prefix-distinct job id, so a
 * redelivery re-adds nothing and a standby job never swallows an owner
 * delivery. Failures propagate: Meta must redeliver, which is safe.
 */
const enqueueConversationRoutingPayloads = async (
  queue: WebhookQueue,
  payloads: ConversationRoutingPayload[],
): Promise<void> => {
  for (const { phoneNumberId, kind, body, dedupeKey } of payloads) {
    const payload: ThreadControlJobPayload = { kind, body }
    const suffix = dedupeKey
      ? toBullMqSafeIdSegment(dedupeKey)
      : await sha256Hex(JSON.stringify(body))
    await queue?.add(
      THREAD_CONTROL_EVENT_JOB_NAME,
      {
        type: THREAD_CONTROL_EVENT_JOB_NAME,
        data: {
          integrationType: "whatsapp",
          integrationIdentifier: phoneNumberId,
          payload,
        },
      },
      {
        jobId: `${THREAD_CONTROL_JOB_ID_PREFIX[kind]}-${toBullMqSafeIdSegment(phoneNumberId)}-${suffix}`,
        ...THREAD_CONTROL_EVENT_JOB_OPTIONS,
      },
    )
  }
}

/**
 * An edit or a revoke rewrites or hides a message that is already stored, so it
 * is only trusted from a delivery whose signature was actually verified (like
 * `account_update`). A manual integration without an app secret is accepted
 * unsigned for backward compatibility: there a sent message is still stored, but
 * a change to a stored message is dropped.
 */
const keepTrustedSmbMessageEchoJobs = (
  jobs: SmbMessageEchoJob[],
  config: WhatsappConfig,
): SmbMessageEchoJob[] => {
  if (resolveSignaturePolicy(config) === "enforce") {
    return jobs
  }
  const trusted = jobs.filter(
    (job) => job.queueJob.type === "incomingMessageEcho",
  )
  if (trusted.length < jobs.length) {
    logger.warn(
      {
        integrationId: config.integrationId,
        dropped: jobs.length - trusted.length,
      },
      "Whatsapp SMB edit/revoke echoes ignored: the webhook is not signature-verified",
    )
  }
  return trusted
}

const enqueueSmbMessageEchoJobs = async (
  queue: NonNullable<WebhookQueue>,
  jobs: SmbMessageEchoJob[],
): Promise<void> => {
  for (const { queueJob, jobId, options } of jobs) {
    await queue.add(queueJob.type, queueJob, { ...options, jobId })
  }
}

export const webhookHandler = async (
  props: HandleRequestProps<WhatsappConfig>,
) => {
  const { version = DEFAULT_API_VERSION } = props.config
  const middleware = new Middleware({
    token: "",
    webhookVerifyToken: props.config.verifyToken as string,
    v: version as string,
    secure: false,
  })

  if (props.req.method === "GET") {
    return await handleGetHandshake(props, middleware)
  }

  if (props.req.method === "POST") {
    // Read the body once as bytes: re-encoding as text could break the HMAC on
    // non-ASCII payloads. Verify before any parsing or enqueueing.
    const signatureOutcome = await verifyPostSignature(props.req, props.config)

    if (!signatureOutcome.verified) {
      logger.warn(
        {
          reason: signatureOutcome.reason,
          isManualIntegration: Boolean(props.config.manualIntegration),
        },
        "Whatsapp webhook rejected: signature verification failed",
      )
      throw new SdkException(
        "Whatsapp webhook signature verification failed",
        undefined,
        401,
      )
    }

    logger.info(
      { contentLength: signatureOutcome.rawBodyBuffer.byteLength },
      "Whatsapp webhook request body",
    )

    try {
      const pinnedPhoneNumberId = resolvePinnedPhoneNumberId(props.config)
      const {
        coexistPayloads,
        smbMessageEchoJobs,
        automaticEventPayloads,
        callEventPayloads,
        identityChangePayloads,
        messagesChangeBuffers,
        conversationRoutingPayloads,
        accountUpdatePayloads,
      } = parsePostPayloads(signatureOutcome.rawBodyBuffer, pinnedPhoneNumberId)

      const boundSmbMessageEchoJobs = keepTrustedSmbMessageEchoJobs(
        dropMismatchedPhoneNumberId(
          smbMessageEchoJobs,
          pinnedPhoneNumberId,
          "smbMessageEcho",
        ),
        props.config,
      )

      const boundCoexistPayloads = dropMismatchedPhoneNumberId(
        coexistPayloads,
        pinnedPhoneNumberId,
        "coexist",
      )
      const boundAutomaticEventPayloads = dropMismatchedPhoneNumberId(
        automaticEventPayloads,
        pinnedPhoneNumberId,
        "automaticEvent",
      )
      const boundCallEventPayloads = await keepOwnedPhoneNumbers(
        dropMismatchedPhoneNumberId(
          callEventPayloads,
          pinnedPhoneNumberId,
          "callEvent",
        ),
        props.config.ownsPhoneNumber,
      )
      const boundIdentityChangePayloads = dropMismatchedPhoneNumberId(
        identityChangePayloads,
        pinnedPhoneNumberId,
        "identityChange",
      )

      // Feed the SDK one single-item body per `messages` item — it only reads
      // the first item. `calls` changes never reach it; `messages` contacts
      // with no `profile` are patched by `withSdkSafeProfile`.
      const results: Array<
        | { type: "message"; data: OnMessageArgs }
        | { type: "status"; data: OnStatusArgs }
        | null
      > = []
      // Per-item try/catch: parsing is deterministic, so one bad item must not
      // fail the whole delivery and trap Meta in endless redelivery.
      for (const [index, buffer] of messagesChangeBuffers.entries()) {
        try {
          results.push(
            await capturePostResult({
              req: props.req,
              rawBodyBuffer: buffer,
              middleware,
            }),
          )
        } catch (err) {
          logger.error(
            { err, itemIndex: index, pinnedPhoneNumberId },
            "Whatsapp webhook item skipped: the SDK middleware could not parse it",
          )
          results.push(null)
        }
      }

      // Enqueues that propagate (and are jobId-deduped) run first; coexist and
      // automatic events log-and-skip, so they run last.
      // These change connection state (revoke, release quota), so they are
      // only trusted from a delivery whose signature was actually verified.
      if (resolveSignaturePolicy(props.config) === "enforce") {
        await enqueueAccountUpdatePayloads(props.queue, accountUpdatePayloads)
      } else if (accountUpdatePayloads.length > 0) {
        logger.warn(
          { integrationId: props.config.integrationId },
          "Whatsapp account_update ignored: the webhook is not signature-verified",
        )
      }
      await enqueueCallEventPayloads(props.queue, boundCallEventPayloads)
      await enqueueVoipConnectSignaling(boundCallEventPayloads)
      await enqueueNativeCallCapture(boundCallEventPayloads)
      await enqueueIdentityChangePayloads(
        props.queue,
        boundIdentityChangePayloads,
      )
      for (const result of results) {
        await dispatchWebhookResult(props.queue, result)
      }
      await enqueueConversationRoutingPayloads(
        props.queue,
        conversationRoutingPayloads,
      )
      if (boundSmbMessageEchoJobs.length > 0) {
        // Unlike the helpers above this must not ACK without enqueueing: an
        // echo is never redelivered once Meta got a 200.
        if (!props.queue) {
          throw new SdkException("Whatsapp webhook has no queue for SMB echoes")
        }
        await enqueueSmbMessageEchoJobs(props.queue, boundSmbMessageEchoJobs)
      }
      await enqueueCoexistPayloads(props.queue, boundCoexistPayloads)
      await enqueueAutomaticEventPayloads(
        props.queue,
        boundAutomaticEventPayloads,
      )

      return "ok"
    } catch (err) {
      // Keep the underlying error so a failure is diagnosable.
      logger.error({ err }, "Whatsapp webhook handler failed")
      throw new SdkException("Failed to handle webhook")
    }
  }

  throw SdkException.methodNotImplemented
}
