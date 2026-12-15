import type {
  ContactInboxModel,
  ContactModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import {
  classifySendFailure,
  type MetaCapiEventName,
  sendConversionEvent,
} from "@chatbotx.io/integration-meta-conversions"
import {
  type HashedCapiUserData,
  type MetaCapiActionSource,
  type MetaCapiContentType,
  metaCapiActionSourcePolicy,
  type PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import { contactService } from "../contact/service"
import { contactInboxService } from "../contact-inbox/service"
import { metaCapiTerminalTransition } from "../conversions/terminal-transition"
import { logProviderError } from "../error-log"
import { instagramIntegrationService } from "../integration-instagram/service"
import { messengerIntegrationService } from "../integration-messenger/service"
import { integrationWhatsappService } from "../integration-whatsapp/service"
import { logger } from "../logger"
import { workspaceService } from "../workspace/service"
import { isCapiScopeRequired } from "./capi-scope-policy"
import {
  buildChannelIdentity,
  resolveContactMessagingId,
} from "./channel-identity"
import { capiEventRequiresCtwaClid, isCapiDisconnected } from "./channel-policy"
import { capiDatasetProvisioner } from "./dataset-provisioner"
import { metaCapiSweepErrors } from "./failure-reason"
import { hashContactUserData, mergeHashedUserData } from "./hash-user-data"
import type {
  MetaCapiFinishStatus,
  MetaCapiLease,
  MetaConversionsChannel,
  MetaConversionsIntegrationByChannel,
} from "./schema"
import {
  resolveSendError,
  retryFencedWrite,
  type SendErrorResolution,
} from "./send-error-policy"
import {
  metaConversionsService,
  resolveCapiAccessTokenForChannel,
} from "./service"
import { maxEventAgeMs, QUEUED_SEND_DEADLINE_MS } from "./timing"

/** How long a manual send waits for Meta before it ends as outcome unknown. */
export const MANUAL_SEND_TIMEOUT_MS = 10_000

type ErrorFacts = {
  /** The last BullMQ attempt: nothing is left to retry into. */
  finalAttempt: boolean
  /** The request to Meta was already started when the error was thrown. */
  sendStarted: boolean
}

type DeliveryPolicy = {
  /** Bounds the Graph send; the client default (30 s) applies when omitted. */
  sendTimeoutMs?: number
  resolveError: (error: unknown, facts: ErrorFacts) => SendErrorResolution
}

/**
 * `queued`: a flow/trigger/offline event delivered by a worker job; BullMQ retries a
 * failure that left no doubt, and the whole call has a deadline. `immediate`: a manual
 * send delivered inside the user's request; no retry. Both read errors through
 * `resolveSendError`, the one policy of every queued Meta send.
 */
const capiDeliveryPolicies = {
  queued: {
    sendTimeoutMs: QUEUED_SEND_DEADLINE_MS,
    resolveError: (error, facts) =>
      resolveSendError({
        error,
        ...facts,
        allowRetry: true,
        classify: classifySendFailure,
      }),
  },
  immediate: {
    sendTimeoutMs: MANUAL_SEND_TIMEOUT_MS,
    resolveError: (error, facts) =>
      resolveSendError({
        error,
        ...facts,
        allowRetry: false,
        classify: classifySendFailure,
      }),
  },
} as const satisfies Record<string, DeliveryPolicy>

export type CapiDeliveryMode = keyof typeof capiDeliveryPolicies

/** Re-checks the integration's CAPI scope; the worker refreshes it against Meta. */
export type CapiScopeRefresher = <TChannel extends MetaConversionsChannel>(
  channel: TChannel,
  integration: MetaConversionsIntegrationByChannel[TChannel],
) => Promise<MetaConversionsIntegrationByChannel[TChannel]>

export type CapiDeliveryInput = {
  /** The claimed row. */
  event: MetaCapiEventModel
  lease: MetaCapiLease
  mode: CapiDeliveryMode
  /** `queued` only: this is the job's last BullMQ attempt. */
  finalAttempt?: boolean
  refreshScopeCache: CapiScopeRefresher
}

type FailureLogLevel = "warn" | "error"

/** What is known while one delivery runs, so a failure can be attributed and classified. */
type DeliveryContext = {
  contactId?: string
  contactSourceId?: string
  /** The dataset the request went to, once resolved: snapshotted on the row. */
  datasetId?: string
  /** Test code sent: excluded from ChatbotX statistics; Meta may use it for ad measurement. */
  carriedTestCode?: boolean
  sendStarted: boolean
}

/** Ends the lease; null means the lease was lost and nothing was written. */
const finish = async (
  lease: MetaCapiLease,
  to: MetaCapiFinishStatus,
  extra: {
    capiSentAt?: Date
    capiError?: string
    datasetId?: string
    carriedTestCode?: boolean
  } = {},
) => {
  const finished = await metaCapiTerminalTransition({ ...lease, to, ...extra })
  // One line per event with how it ended (sent, skipped_*, failed), so a test
  // send can be followed in the logs without reading the database.
  if (finished) {
    logger.info(
      {
        metaCapiEventId: lease.id,
        workspaceId: lease.workspaceId,
        capiStatus: to,
        capiError: extra.capiError,
        datasetId: extra.datasetId,
        carriedTestCode: extra.carriedTestCode,
      },
      `Meta CAPI event ended ${to}`,
    )
  }
  return finished
}

const integrationResolvers = {
  messenger: (input) => messengerIntegrationService.findByIdForWorkspace(input),
  instagram: (input) => instagramIntegrationService.findByIdForWorkspace(input),
  whatsapp: (input) => integrationWhatsappService.findByIdForWorkspace(input),
} satisfies {
  [TChannel in MetaConversionsChannel]: (input: {
    id: string
    workspaceId: string
  }) => Promise<
    MetaConversionsIntegrationByChannel[TChannel] | null | undefined
  >
}

export async function findEventIntegration<
  TChannel extends MetaConversionsChannel,
>(
  channel: TChannel,
  input: { integrationId: string; workspaceId: string },
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
  const resolveIntegration = integrationResolvers[channel] as (input: {
    id: string
    workspaceId: string
  }) => Promise<
    MetaConversionsIntegrationByChannel[TChannel] | null | undefined
  >
  return (
    (await resolveIntegration({
      id: input.integrationId,
      workspaceId: input.workspaceId,
    })) ?? null
  )
}

function requireMessagingSourceId(sourceId: string | undefined): string {
  if (sourceId === undefined) {
    throw new Error(
      "A business-messaging Meta CAPI event needs a contact inbox",
    )
  }
  return sourceId
}

export function buildEventPayload<
  TChannel extends MetaConversionsChannel,
>(input: {
  channel: TChannel
  accessToken: string
  datasetId: string
  // Any Meta event name allowed by the row's action-source event catalog
  // (business-messaging's 14 documented events, or a Pixel standard/custom
  // name) — validated upstream by `requireEventNameAllowedForActionSource`.
  eventName: MetaCapiEventName
  actionSource: MetaCapiActionSource
  occurredAt: Date
  eventId: string
  /** Only a business-messaging event has a conversation to name; an in-store one has none. */
  contactInboxSourceId?: string
  ctwaClid?: string | null
  value?: string | null
  currency?: string | null
  contentCategory?: string | null
  contentName?: string | null
  orderId?: string | null
  contentType?: MetaCapiContentType | null
  contentIds?: string[] | null
  /** Order lines (`custom_data.contents[]`). */
  contents?: PurchaseContentItem[] | null
  // Always populated by the caller (`hashContactUserData` always emits at
  // least `external_id`) — required so a non-messaging identity can never be
  // built without hashed customer info to identify the person by.
  userData: HashedCapiUserData
  limitedDataUse?: boolean
  integration: MetaConversionsIntegrationByChannel[TChannel]
}) {
  const policy = metaCapiActionSourcePolicy[input.actionSource]

  // Only `business_messaging` identifies the person by their per-channel
  // messaging id (page-scoped id / IG sid / ctwa_clid); every other action
  // source identifies them via hashed customer info only (`userData` below)
  // — `NonMessagingIdentity` on the integration side.
  const identity = policy.usesMessagingIdentity
    ? buildChannelIdentity(
        input.channel,
        input.integration,
        resolveContactMessagingId(input.channel, {
          sourceId: requireMessagingSourceId(input.contactInboxSourceId),
          ctwaClid: input.ctwaClid,
        }),
      )
    : {
        // Structurally safe even though TS can't derive it from the boolean
        // lookup: `usesMessagingIdentity` is true only for
        // `business_messaging` (see `metaCapiActionSourcePolicy`), so this
        // branch's `actionSource` is never `business_messaging`.
        actionSource: input.actionSource as Exclude<
          MetaCapiActionSource,
          "business_messaging"
        >,
      }

  return {
    datasetId: input.datasetId,
    accessToken: input.accessToken,
    event: {
      eventName: input.eventName,
      occurredAt: input.occurredAt,
      eventId: input.eventId,
      ...identity,
      // Hashed customer info rides along for every action source; for a
      // non-messaging source it is the only identity Meta receives.
      userData: input.userData,
      ...(input.value ? { value: input.value } : {}),
      ...(input.currency ? { currency: input.currency } : {}),
      ...(input.contentCategory
        ? { contentCategory: input.contentCategory }
        : {}),
      ...(input.contentName ? { contentName: input.contentName } : {}),
      ...(input.orderId ? { orderId: input.orderId } : {}),
      ...(input.contentType ? { contentType: input.contentType } : {}),
      ...(input.contentIds && input.contentIds.length > 0
        ? { contentIds: input.contentIds }
        : {}),
      ...(input.contents && input.contents.length > 0
        ? { contents: input.contents }
        : {}),
      ...(input.limitedDataUse ? { limitedDataUse: input.limitedDataUse } : {}),
    },
  }
}

/**
 * The Events Manager `test_event_code` to send with this event, if any. For a
 * `manualTest` event the integration row is re-read right here — after all
 * other pre-send work — so a clear that raced the delivery is honoured; every
 * other event uses the row already loaded for the send. A test code does not
 * prevent Meta from using the event for targeting or ad measurement.
 */
async function resolveTestEventCode(
  event: Pick<
    MetaCapiEventModel,
    "source" | "channel" | "integrationId" | "workspaceId"
  >,
  integration: { capiTestEventCode: string | null },
): Promise<string | undefined> {
  if (event.source !== "manualTest") {
    return integration.capiTestEventCode ?? undefined
  }
  const latest = await findEventIntegration(event.channel, {
    integrationId: event.integrationId,
    workspaceId: event.workspaceId,
  })
  return latest?.capiTestEventCode ?? undefined
}

/**
 * Ends the event as failed with a fixed code (a local precondition, not a Meta
 * answer): no Error Log row, the code is what `capiError` keeps.
 */
async function failWithCode(
  event: MetaCapiEventModel,
  lease: MetaCapiLease,
  code: string,
  detail: Record<string, unknown> = {},
  level: FailureLogLevel = "warn",
): Promise<void> {
  const finished = await finish(lease, "failed", { capiError: code })
  if (!finished) {
    return
  }
  logger[level](
    { metaCapiEventId: event.id, workspaceId: event.workspaceId, ...detail },
    `Meta CAPI event ${code}; marked failed`,
  )
}

/**
 * Ends the event as failed from a thrown error, and writes the Error Log only
 * when this call is the one that ended it (one log per event, never one per
 * BullMQ attempt or per lost lease). `capiError` overrides the stored text with
 * a reserved reason code.
 */
async function failFromError(
  event: MetaCapiEventModel,
  lease: MetaCapiLease,
  error: unknown,
  context: DeliveryContext,
  capiErrorCode?: string,
): Promise<void> {
  const finished = await finish(lease, "failed", {
    capiError:
      capiErrorCode ??
      (error instanceof Error
        ? error.message
        : "Meta Conversions API terminal failure"),
    carriedTestCode: context.carriedTestCode,
  })
  if (!finished) {
    logger.warn(
      { metaCapiEventId: event.id, workspaceId: event.workspaceId },
      "Meta CAPI send lease lost before recording the failure",
    )
    return
  }
  await logProviderError({
    provider: "meta-conversions",
    workspaceId: event.workspaceId,
    contactId: context.contactId,
    sourceId: context.contactSourceId,
    error,
    httpCode: "400",
  })
  logger.warn(
    {
      metaCapiEventId: event.id,
      workspaceId: event.workspaceId,
      // Log only the message, never the raw error: a Graph HTTP error can
      // carry the request's Authorization header (the manual CAPI token).
      errorMessage: error instanceof Error ? error.message : String(error),
    },
    "Meta CAPI event marked failed",
  )
}

type ChatCustomer = {
  contactInbox: ContactInboxModel
  contact: ContactModel
}

/**
 * The contact and conversation a chat event is about, after the workspace and
 * inbox identity checks. Null once the event has been ended (the contact inbox
 * is gone, or belongs to another workspace or inbox).
 */
async function loadChatCustomer(input: {
  event: MetaCapiEventModel
  lease: MetaCapiLease
  integration: MetaConversionsIntegrationByChannel[MetaConversionsChannel]
  context: DeliveryContext
}): Promise<ChatCustomer | null> {
  const { event, lease, integration, context } = input
  const { contactInboxId } = event
  const contactInbox = contactInboxId
    ? await contactInboxService.findByUncached({
        where: { id: contactInboxId },
      })
    : null
  if (!contactInbox) {
    await failWithCode(event, lease, "contactInboxNotFound", {
      contactInboxId: event.contactInboxId,
    })
    return null
  }

  // Defense-in-depth identity check: `contactInbox` above is looked up by id
  // alone (no workspace/inbox scoping in the query itself), and it powers
  // the PSID/IGSID/wa_id (`contactInbox.sourceId`) — and hashed customer-info —
  // sent to Meta's CAPI as this contact's identity. Without this check a
  // stale/foreign `contactInboxId` on the event would leak one tenant's
  // messaging identity (and PII) into another tenant's ad dataset.
  // `ContactInboxModel` has no direct `workspaceId` column, so workspace
  // membership is verified via the workspace-scoped `contactService.findById`
  // (returns undefined for a foreign workspace); inbox membership is verified
  // directly against the resolved integration's `inboxId`.
  const contact = await contactService.findById({
    workspaceId: event.workspaceId,
    id: contactInbox.contactId,
  })
  if (!contact || contactInbox.inboxId !== integration.inboxId) {
    await failWithCode(
      event,
      lease,
      "contactInboxWorkspaceMismatch",
      {
        contactInboxId: contactInbox.id,
        contactInboxInboxId: contactInbox.inboxId,
        integrationInboxId: integration.inboxId,
      },
      "error",
    )
    return null
  }

  // Only now, past the guard: capturing the identity any earlier would let a
  // foreign `contactInboxId` whose validation throws land another tenant's
  // messaging identity in this workspace's `ErrorLog`.
  context.contactSourceId = contactInbox.sourceId
  // The id the builder's Error Log table renders.
  context.contactId = contactInbox.contactId

  return { contactInbox, contact }
}

/**
 * One claimed event up to the send. Returns true once Meta accepted it, false
 * when it ended in a skipped/failed status itself. Throws on any
 * failure; the caller owns the lease.
 */
async function sendClaimed(
  input: CapiDeliveryInput,
  policy: DeliveryPolicy,
  context: DeliveryContext,
): Promise<boolean> {
  const { event, lease } = input
  const integration = await findEventIntegration(event.channel, {
    integrationId: event.integrationId,
    workspaceId: event.workspaceId,
  })
  if (!integration) {
    await failWithCode(event, lease, "integrationNotFound", {
      channel: event.channel,
    })
    return false
  }

  // A user-intent disconnect blocks the send.
  if (isCapiDisconnected(integration)) {
    await finish(lease, "skipped_disconnected")
    return false
  }

  // Limited Data Use: read once per event. A read failure throws before the request
  // starts, so the send policy retries it: never sent with the wrong LDU state.
  const workspace = await workspaceService.findById({
    id: event.workspaceId,
  })

  // Meta rejects an event older than its action source allows; end it here
  // instead of spending a request (and a retry) on a certain rejection.
  if (
    Date.now() - event.occurredAt.getTime() >
    maxEventAgeMs(event.actionSource)
  ) {
    await failWithCode(event, lease, metaCapiSweepErrors.expired)
    return false
  }

  // An offline (in-store) event has no contact inbox: the hashed customer
  // information stored with it is its whole identity.
  const chat = event.contactInboxId
    ? await loadChatCustomer({ event, lease, integration, context })
    : null
  if (event.contactInboxId && !chat) {
    return false
  }

  // A channel whose messaging identity is keyed to an ad click cannot send
  // without the click id, so gate BEFORE any token/scope/dataset work: an
  // unsendable event is terminally skipped_no_identity (never
  // skipped_no_scope), and no debug-token round-trip is wasted.
  if (
    chat &&
    capiEventRequiresCtwaClid(event.channel, event.actionSource) &&
    !chat.contactInbox.referral?.ctwaClid
  ) {
    await finish(lease, "skipped_no_identity")
    return false
  }

  const auth = await resolveCapiAccessTokenForChannel(
    event.channel,
    integration,
  )
  // Per-channel policy: a channel exempt from the scope requirement
  // (WhatsApp) skips the scope refresh and the no-scope gate — Meta
  // answers a send that truly lacks the permission.
  const scopeRequired = isCapiScopeRequired(event.channel)
  const integrationForSend =
    auth.source === "manual" || !scopeRequired
      ? integration
      : await input.refreshScopeCache(event.channel, integration)

  if (auth.source === "manual" && !integrationForSend.datasetId) {
    await finish(lease, "skipped_no_scope")
    return false
  }

  if (
    auth.source !== "manual" &&
    scopeRequired &&
    !integrationForSend.hasCapiScope
  ) {
    await finish(lease, "skipped_no_scope")
    return false
  }

  const testEventCode = await resolveTestEventCode(event, integrationForSend)
  if (event.source === "manualTest" && !testEventCode) {
    await failWithCode(event, lease, "testEventCodeMissing")
    return false
  }

  const datasetId =
    auth.source === "manual" && integrationForSend.datasetId
      ? integrationForSend.datasetId
      : await metaConversionsService.ensureDatasetId({
          channel: event.channel,
          integration: integrationForSend,
          // The adapter's `buildDatasetProvisionInput` resolves the correct
          // per-channel dataset-creation token (e.g. WhatsApp's agency
          // System User token), so this stays channel-generic.
          provisionDataset: capiDatasetProvisioner(event.channel),
        })

  // Customer-info matching. A chat event hashes the contact (already resolved
  // and workspace/inbox-validated above) plus the hashes a member supplied with
  // it (stored hashed, never plaintext), without duplicates; an offline event
  // sends only the hashes stored with it.
  const userData = chat
    ? mergeHashedUserData(
        event.userData,
        await hashContactUserData(chat.contact),
      )
    : (event.userData ?? {})

  context.datasetId = datasetId
  context.carriedTestCode = Boolean(testEventCode)
  // Stamped under the lease right before the request, so the stale sweep can tell
  // a lease that crashed before reaching Meta (redriven) from one that may have
  // (ended as outcomeUnknown). A lease lost since the claim sends nothing.
  if (!(await metaConversionsService.markSendStarted(lease))) {
    logger.warn(
      { metaCapiEventId: event.id, workspaceId: event.workspaceId },
      "Meta CAPI send lease lost before the request started",
    )
    return false
  }
  context.sendStarted = true
  logger.info(
    {
      metaCapiEventId: event.id,
      workspaceId: event.workspaceId,
      channel: event.channel,
      source: event.source,
      eventName: event.eventName,
      eventId: event.sourceKey,
      orderId: event.orderId,
      value: event.value,
      currency: event.currency,
      datasetId,
      hasTestEventCode: Boolean(testEventCode),
    },
    "Meta CAPI sending event",
  )
  const receipt = await sendConversionEvent({
    testEventCode,
    ...(policy.sendTimeoutMs ? { timeoutMs: policy.sendTimeoutMs } : {}),
    ...buildEventPayload({
      channel: event.channel,
      accessToken: auth.accessToken,
      datasetId,
      eventName: event.eventName,
      actionSource: event.actionSource,
      occurredAt: event.occurredAt,
      eventId: event.sourceKey,
      contactInboxSourceId: chat?.contactInbox.sourceId,
      ctwaClid: chat?.contactInbox.referral?.ctwaClid,
      value: event.value,
      currency: event.currency,
      contentCategory: event.contentCategory,
      contentName: event.contentName,
      orderId: event.orderId,
      contentType: event.contentType,
      contentIds: event.contentIds,
      contents: event.contents,
      userData,
      limitedDataUse: workspace.capiLimitedDataUse,
      integration: integrationForSend,
    }),
  })
  logger.info(
    {
      metaCapiEventId: event.id,
      workspaceId: event.workspaceId,
      eventName: event.eventName,
      datasetId,
      eventsReceived: receipt?.eventsReceived,
      fbtraceId: receipt?.fbtraceId,
      messages: receipt?.messages,
    },
    "Meta CAPI accepted event",
  )

  return true
}

/** Gives the lease back to pending; a lost lease only logs. */
async function releaseLease({
  event,
  lease,
}: CapiDeliveryInput): Promise<void> {
  const released = await metaConversionsService.releaseClaim(lease)
  if (!released) {
    logger.warn(
      { metaCapiEventId: event.id, workspaceId: event.workspaceId },
      "Meta CAPI send lease lost before releasing it",
    )
  }
}

/** What to do with the lease for each way a delivery error is settled. */
const settleError = {
  retry: async (input, error) => {
    await releaseLease(input)
    throw error
  },
  release: releaseLease,
  fail: ({ event, lease }, error, context) =>
    failFromError(event, lease, error, context),
  outcomeUnknown: ({ event, lease }, error, context) =>
    failFromError(
      event,
      lease,
      error,
      context,
      metaCapiSweepErrors.outcomeUnknown,
    ),
} satisfies Record<
  SendErrorResolution,
  (
    input: CapiDeliveryInput,
    error: unknown,
    context: DeliveryContext,
  ) => Promise<void>
>

/**
 * Delivers one claimed event to Meta and settles its lease. The caller owns the
 * claim and any blocked-owner guard; exactly one holder of the lease gets here.
 * The policy of the delivery mode decides what a failure means: `queued` rethrows
 * a retryable failure for BullMQ (after giving the lease back), `immediate`
 * never retries. A lost lease writes nothing.
 */
export async function deliverClaimedMetaCapiEvent(
  input: CapiDeliveryInput,
): Promise<void> {
  const { event, lease } = input
  const policy: DeliveryPolicy = capiDeliveryPolicies[input.mode]
  const context: DeliveryContext = { sendStarted: false }
  let accepted: boolean
  try {
    accepted = await sendClaimed(input, policy, context)
  } catch (error) {
    const resolution = policy.resolveError(error, {
      finalAttempt: input.finalAttempt ?? false,
      sendStarted: context.sendStarted,
    })
    await settleError[resolution](input, error, context)
    return
  }
  if (!accepted) {
    return
  }
  // Outside the try: a database error here must not fail an event Meta
  // already accepted. It propagates to the caller; the lease stays `sending`
  // and the sweep ends it as outcomeUnknown.
  const sent = await retryFencedWrite(() =>
    finish(lease, "sent", {
      capiSentAt: new Date(),
      datasetId: context.datasetId,
      carriedTestCode: context.carriedTestCode,
    }),
  )
  if (!sent) {
    logger.warn(
      { metaCapiEventId: event.id, workspaceId: event.workspaceId },
      "Meta CAPI send lease lost before recording the send",
    )
  }
}
