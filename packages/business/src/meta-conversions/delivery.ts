import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import {
  buildDatasetName,
  ensureDataset,
  isOutcomeUnknownError,
  type MetaCapiEventName,
  sendConversionEvent,
} from "@chatbotx.io/integration-meta-conversions"
import {
  type HashedCapiUserData,
  type MetaCapiActionSource,
  type MetaCapiContentType,
  metaCapiActionSourcePolicy,
} from "@chatbotx.io/utils/meta-capi"
import { contactService } from "../contact/service"
import { contactInboxService } from "../contact-inbox/service"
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
import {
  capiDatasetResourceType,
  capiEventRequiresCtwaClid,
  isCapiDisconnected,
} from "./channel-policy"
import { metaCapiSweepErrors } from "./failure-reason"
import { hashContactUserData, mergeHashedUserData } from "./hash-user-data"
import type {
  MetaCapiFinishStatus,
  MetaCapiLease,
  MetaConversionsChannel,
  MetaConversionsIntegrationByChannel,
} from "./schema"
import {
  metaConversionsService,
  resolveCapiAccessTokenForChannel,
} from "./service"

/** How long a manual send waits for Meta before it ends as outcome unknown. */
export const MANUAL_SEND_TIMEOUT_MS = 10_000

/**
 * How a failed delivery is settled: `retry` gives the lease back and rethrows
 * for the queue's own retry, `fail` ends the event as failed, `outcomeUnknown`
 * ends it as failed with the reason code that says Meta may have received it.
 */
const errorResolutions = ["retry", "fail", "outcomeUnknown"] as const
type ErrorResolution = (typeof errorResolutions)[number]

type ErrorFacts = {
  /** The last BullMQ attempt: nothing is left to retry into. */
  finalAttempt: boolean
  /** The request to Meta was already started when the error was thrown. */
  sendStarted: boolean
}

type DeliveryPolicy = {
  /** Bounds the Graph send; the client default (30 s) applies when omitted. */
  sendTimeoutMs?: number
  resolveError: (error: unknown, facts: ErrorFacts) => ErrorResolution
}

const isRetryable = (error: unknown): boolean =>
  error instanceof Error && "retryable" in error && error.retryable === true

/**
 * `queued`: a flow/trigger event delivered by a worker job; BullMQ retries a
 * retryable failure. `immediate`: a manual send delivered inside the user's
 * request; no retry, and a send that got no answer is never assumed lost.
 */
const capiDeliveryPolicies = {
  queued: {
    resolveError: (error, { finalAttempt }) =>
      isRetryable(error) && !finalAttempt ? "retry" : "fail",
  },
  immediate: {
    sendTimeoutMs: MANUAL_SEND_TIMEOUT_MS,
    resolveError: (error, { sendStarted }) =>
      sendStarted && isOutcomeUnknownError(error) ? "outcomeUnknown" : "fail",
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

const failureLogLevels = ["warn", "error"] as const
type FailureLogLevel = (typeof failureLogLevels)[number]

/** What is known while one delivery runs, so a failure can be attributed and classified. */
type DeliveryContext = {
  contactId?: string
  contactSourceId?: string
  sendStarted: boolean
}

/**
 * A failure of an infrastructure read the send depends on (not of Meta): retried
 * by BullMQ like a retryable Meta error, never a terminal failure of the event.
 */
class RetryableLookupError extends Error {
  readonly retryable = true

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "RetryableLookupError"
  }
}

/** Runs a dependency read; any failure of it is retried by BullMQ, never a terminal failure. */
const retryableRead = <T>(label: string, read: () => Promise<T>): Promise<T> =>
  read().catch((error: unknown) => {
    throw new RetryableLookupError(`${label} lookup failed`, { cause: error })
  })

/** Ends the lease; null means the lease was lost and nothing was written. */
const finish = (
  lease: MetaCapiLease,
  to: MetaCapiFinishStatus,
  extra: { capiSentAt?: Date; capiError?: string } = {},
) => metaConversionsService.finishSending({ ...lease, to, ...extra })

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

function buildEventPayload<TChannel extends MetaConversionsChannel>(input: {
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
  contactInboxSourceId: string
  ctwaClid?: string | null
  value?: string | null
  currency?: string | null
  contentCategory?: string | null
  contentName?: string | null
  orderId?: string | null
  contentType?: MetaCapiContentType | null
  contentIds?: string[] | null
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
          sourceId: input.contactInboxSourceId,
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
      ...(input.limitedDataUse ? { limitedDataUse: input.limitedDataUse } : {}),
    },
  }
}

/**
 * The Events Manager `test_event_code` to send with this event, if any. A
 * "Send test event" must never reach production reporting, so for a
 * `manualTest` event the integration row is re-read right here — after all
 * other pre-send work — so a clear that raced the delivery is honoured; every
 * other event uses the row already loaded for the send.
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
  const integration = await retryableRead("Integration", () =>
    findEventIntegration(event.channel, {
      integrationId: event.integrationId,
      workspaceId: event.workspaceId,
    }),
  )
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

  // Limited Data Use: read once per event. A read failure must retry, never
  // send with the wrong LDU state and never fail the event for good.
  const workspace = await retryableRead("Workspace", () =>
    workspaceService.findById({ id: event.workspaceId }),
  )

  const contactInbox = await retryableRead("Contact inbox", () =>
    contactInboxService.findByUncached({
      where: { id: event.contactInboxId },
    }),
  )
  if (!contactInbox) {
    await failWithCode(event, lease, "contactInboxNotFound", {
      contactInboxId: event.contactInboxId,
    })
    return false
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
  const contactInboxContact = await retryableRead("Contact", () =>
    contactService.findById({
      workspaceId: event.workspaceId,
      id: contactInbox.contactId,
    }),
  )
  if (!contactInboxContact || contactInbox.inboxId !== integration.inboxId) {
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
    return false
  }

  // Only now, past the guard: capturing the identity any earlier would let a
  // foreign `contactInboxId` whose validation throws land another tenant's
  // messaging identity in this workspace's `ErrorLog`.
  context.contactSourceId = contactInbox.sourceId
  // The id the builder's Error Log table renders.
  context.contactId = contactInbox.contactId

  // A channel whose messaging identity is keyed to an ad click cannot send
  // without the click id, so gate BEFORE any token/scope/dataset work: an
  // unsendable event is terminally skipped_no_identity (never
  // skipped_no_scope), and no debug-token round-trip is wasted.
  if (
    capiEventRequiresCtwaClid(event.channel, event.actionSource) &&
    !contactInbox.referral?.ctwaClid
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
          provisionDataset: ({ accessToken, resourceId, resourceName }) =>
            ensureDataset({
              resourceType: capiDatasetResourceType(event.channel),
              resourceId,
              accessToken,
              datasetName: buildDatasetName(resourceName),
            }),
        })

  // Customer-info matching — `contactInboxContact` was already resolved and
  // workspace/inbox-validated by the guard above, so it is safe to hash and send.
  // Plus the hashes a member supplied with a manual event (stored hashed, never
  // plaintext), without duplicates.
  const userData = mergeHashedUserData(
    event.userData,
    await hashContactUserData(contactInboxContact),
  )

  context.sendStarted = true
  await sendConversionEvent({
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
      contactInboxSourceId: contactInbox.sourceId,
      ctwaClid: contactInbox.referral?.ctwaClid,
      value: event.value,
      currency: event.currency,
      contentCategory: event.contentCategory,
      contentName: event.contentName,
      orderId: event.orderId,
      contentType: event.contentType,
      contentIds: event.contentIds,
      userData,
      limitedDataUse: workspace.capiLimitedDataUse,
      integration: integrationForSend,
    }),
  })

  return true
}

/** What to do with the lease for each way a delivery error is settled. */
const settleError = {
  retry: async ({ event, lease }, error) => {
    const released = await metaConversionsService.releaseClaim(lease)
    if (!released) {
      logger.warn(
        { metaCapiEventId: event.id, workspaceId: event.workspaceId },
        "Meta CAPI send lease lost before releasing for retry",
      )
    }
    throw error
  },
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
  ErrorResolution,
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
  const sent = await finish(lease, "sent", { capiSentAt: new Date() })
  if (!sent) {
    logger.warn(
      { metaCapiEventId: event.id, workspaceId: event.workspaceId },
      "Meta CAPI send lease lost before recording the send",
    )
  }
}
