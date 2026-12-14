import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdReferralChannel,
  adsConversionService,
  capiDatasetResourceType,
  contactInboxService,
  contactService,
  hashContactUserData,
  integrationWhatsappService,
  isAdReferralChannel,
  isCapiDisconnected,
  type MetaConversionsIntegrationByChannel,
  metaConversionsService,
  resolveCapiAccessTokenForChannel,
  resolveCapiScopeStateForChannel,
  whatsappAuthForCapiScopeSchema,
  withBlockedOwnerGuard,
  workspaceService,
} from "@chatbotx.io/business"
import { adsConversionEventTypeConfig } from "@chatbotx.io/business/ads-conversion/event-type-config"
import type { UpdateAdsCapiStatusInput } from "@chatbotx.io/business/ads-conversion/schema"
import { adsConversionTerminalTransition } from "@chatbotx.io/business/conversions/terminal-transition"
import { logProviderError } from "@chatbotx.io/business/error-log"
import { isCapiScopeRequired } from "@chatbotx.io/business/meta-conversions/capi-scope-policy"
import { findEventIntegration } from "@chatbotx.io/business/meta-conversions/delivery"
import { metaCapiSweepErrors } from "@chatbotx.io/business/meta-conversions/failure-reason"
import {
  resolveSendError,
  retryFencedWrite,
} from "@chatbotx.io/business/meta-conversions/send-error-policy"
import { QUEUED_SEND_DEADLINE_MS } from "@chatbotx.io/business/meta-conversions/timing"
import type { AdsConversionEventModel } from "@chatbotx.io/database/types"
import {
  buildDatasetName,
  classifySendFailure as classifyMetaSendFailure,
  ensureDataset as ensureMetaConversionsDataset,
  type MetaCapiEventName,
  type MetaConversionEventInput,
  sendConversionEvent as sendMetaConversionEvent,
} from "@chatbotx.io/integration-meta-conversions"
import {
  classifySendFailure as classifyWhatsappSendFailure,
  ensureDataset as ensureWhatsappConversionsDataset,
  sendConversionEvent as sendWhatsappConversionEvent,
} from "@chatbotx.io/integration-whatsapp/api/conversions"
import type { ErrorLogProvider } from "@chatbotx.io/utils/error-log"
import type {
  HashedCapiUserData,
  PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import type { TransportFailure } from "@chatbotx.io/utils/transport-error"
import type { AdsConversionJobSendConversionEvent } from "@chatbotx.io/worker-config"
import { logger } from "../../../lib/logger"
import { refreshScopeCache } from "../meta-conversions/capi-scope-checkers"
import { sanitizeCapiError } from "../meta-conversions/sanitize-capi-error"

type SendConversionEventData = AdsConversionJobSendConversionEvent["data"]

/** The send lease this job holds on the event; every write of the send is fenced by its token. */
type SendLease = { id: string; workspaceId: string; claimToken: string }

type FinishStatus = UpdateAdsCapiStatusInput["to"]

/**
 * Ends the event under the lease (`sending` -> terminal). Null when the lease was
 * lost (the stale sweep ended it): nothing was written and the caller does not
 * log or report a second outcome.
 */
const finish = async (
  lease: SendLease,
  to: FinishStatus,
  extra: { capiSentAt?: Date; capiError?: string } = {},
) => {
  const finished = await adsConversionTerminalTransition({
    from: "sending",
    ...lease,
    to,
    ...extra,
  })
  // One line per event with how it ended, so a send can be followed in the logs.
  if (finished) {
    logger.info(
      {
        adsConversionEventId: lease.id,
        workspaceId: lease.workspaceId,
        capiStatus: to,
        capiError: extra.capiError,
      },
      `Ads conversion event ended ${to}`,
    )
  }
  return finished
}

/** Ends the event as sent; a lost lease (the stale sweep got there first) is logged, never rewritten. */
async function finishSent(lease: SendLease): Promise<void> {
  // Recorded with a few quick retries: a transient database error must not leave the
  // lease to the sweep, which would call an accepted event outcomeUnknown.
  const sent = await retryFencedWrite(() =>
    finish(lease, "sent", { capiSentAt: new Date() }),
  )
  if (!sent) {
    logger.warn(
      { adsConversionEventId: lease.id, workspaceId: lease.workspaceId },
      "Ads conversion send lease lost before recording the send",
    )
  }
}

/** Reads the FK column matching `channel` off an `AdsConversionEvent` row —
 * driven by the same `ADS_INTEGRATION_FK_BY_CHANNEL` map every other
 * channel×FK lookup in the ads-conversion pipeline uses. */
function metaChannelIntegrationId(
  event: AdsConversionEventModel,
  channel: AdReferralChannel,
): string | null {
  return event[ADS_INTEGRATION_FK_BY_CHANNEL[channel]]
}

type SharedMetaConversionEventFields = {
  eventName: MetaCapiEventName
  occurredAt: Date
  eventId: string
  currency: string | null
  value: string | null
  /** Hashed customer-info (plan #1). */
  userData?: HashedCapiUserData
  /** Limited Data Use (plan #3). */
  limitedDataUse?: boolean
  /** Purchase order id (plan #4). */
  orderId?: string | null
  /** Purchase line items (plan #4). */
  contents?: PurchaseContentItem[] | null
}

/**
 * Per-channel Meta Conversions API payload builder — mirrors
 * `channelUserDataBuilders` in `integrations/meta-conversions/src/apis/
 * events.ts`. Keeps the exact fields/`as` casts of the pre-map ternary:
 * `integrationForSend`'s channel-specific shape is only known at the call
 * site, so it stays cast per builder rather than threading a generic through
 * this map.
 */
const metaChannelEventPayloadBuilders = {
  messenger: (
    shared: SharedMetaConversionEventFields,
    integrationForSend: unknown,
    contactInbox: { sourceId: string },
  ): MetaConversionEventInput => ({
    ...shared,
    messagingChannel: "messenger",
    pageId: (
      integrationForSend as MetaConversionsIntegrationByChannel["messenger"]
    ).pageId,
    pageScopedUserId: contactInbox.sourceId,
  }),
  instagram: (
    shared: SharedMetaConversionEventFields,
    integrationForSend: unknown,
    contactInbox: { sourceId: string },
  ): MetaConversionEventInput => ({
    ...shared,
    messagingChannel: "instagram",
    instagramBusinessAccountId: (
      integrationForSend as MetaConversionsIntegrationByChannel["instagram"]
    ).igId,
    igSid: contactInbox.sourceId,
  }),
} satisfies Record<
  AdReferralChannel,
  (
    shared: SharedMetaConversionEventFields,
    integrationForSend: unknown,
    contactInbox: { sourceId: string },
  ) => MetaConversionEventInput
>

async function reportTerminalCapiFailure(input: {
  lease: SendLease
  error: unknown
  /** A reserved marker for the failures the send cannot be sure of (`capi:outcomeUnknown`). */
  capiError?: string
  /**
   * Both send branches funnel through here, but they call different third
   * parties: the WhatsApp branch hits the WhatsApp Conversions API, the
   * messenger/instagram branch hits Meta CAPI. Each passes its own provider so
   * a workspace filtering the Provider column is not shown one label for two
   * destinations.
   */
  provider: ErrorLogProvider
  /**
   * The contact's channel-side id (`ContactInbox.sourceId`).
   *
   * Set on the messenger/instagram branch, which resolves and validates a
   * contact inbox before sending. Deliberately unset on the WhatsApp branch:
   * its only contact-inbox resolution happens inside `resolveWhatsappUserData`
   * for best-effort enrichment and is never returned, and `event.contactInboxId`
   * is nullable there anyway (an automatic event ingested without attribution).
   * The identity that failed on that branch is the `ctwaClid`/WABA, not a person.
   */
  sourceId?: string | null
  /**
   * The contact this failure concerned. Set alongside `sourceId` on the
   * messenger/instagram branch — that branch validates the contact inbox
   * workspace-scoped before sending, so the id is safe to persist — and unset
   * on the WhatsApp branch for the same reason `sourceId` is. This is the field
   * the builder's Error Log table renders; `sourceId` is not shown anywhere.
   */
  contactId?: string | null
}): Promise<void> {
  const { contactId, lease, error, provider, sourceId } = input

  const ended = await finish(lease, "failed", { capiError: input.capiError })
  if (!ended) {
    logger.warn(
      { adsConversionEventId: lease.id, workspaceId: lease.workspaceId },
      "Ads conversion send lease lost before recording the failure",
    )
    return
  }
  await logProviderError({
    provider,
    workspaceId: lease.workspaceId,
    contactId,
    sourceId,
    error,
    httpCode: "400",
  })
  logger.warn(
    {
      adsConversionEventId: lease.id,
      workspaceId: lease.workspaceId,
      err: sanitizeCapiError(error),
    },
    "Ads conversion event marked failed",
  )
}

type SendFailure = Omit<
  Parameters<typeof reportTerminalCapiFailure>[0],
  "capiError"
> & {
  /** The request to Meta had been started when the error was thrown. */
  sendStarted: boolean
  /** The last BullMQ attempt: nothing is left to retry into. */
  finalAttempt: boolean
  classify: (error: unknown) => TransportFailure
}

/**
 * A failure rethrown for the job's retry once its lease is already back: the
 * outer `catch` must not release it again, and rethrows the original error.
 */
class LeaseReleasedForRetry extends Error {
  readonly original: unknown

  constructor(original: unknown) {
    super("The lease was released for the job's retry")
    this.original = original
  }
}

/**
 * What a failed send means for the lease, by the one policy of every queued Meta
 * send (`resolveSendError`): no answer after connecting ends `outcomeUnknown` and is
 * never retried; a failure before any request was sent, or a retryable answered
 * error, gives the lease back and rethrows for the job's retry; with no retry left
 * a never-sent event goes back to pending (`release`) for the pending redrive; a
 * refusal ends the event as failed.
 */
async function settleFailedSend(input: SendFailure): Promise<void> {
  const { sendStarted, finalAttempt, classify, ...report } = input
  const resolution = resolveSendError({
    error: report.error,
    sendStarted,
    finalAttempt,
    allowRetry: true,
    classify,
  })
  if (resolution === "outcomeUnknown") {
    await reportTerminalCapiFailure({
      ...report,
      capiError: metaCapiSweepErrors.outcomeUnknown,
    })
    return
  }
  if (resolution === "retry" || resolution === "release") {
    const released = await adsConversionService.releaseClaim(report.lease)
    if (!released) {
      logger.warn(
        {
          adsConversionEventId: report.lease.id,
          workspaceId: report.lease.workspaceId,
        },
        "Ads conversion send lease lost before releasing for retry",
      )
    }
    if (resolution === "retry") {
      throw new LeaseReleasedForRetry(report.error)
    }
    return
  }
  await reportTerminalCapiFailure(report)
}

/**
 * Best-effort customer-info enrichment for the WhatsApp branch (plan #1).
 * Unlike the Messenger/Instagram branch, WhatsApp's core send identity
 * (ctwaClid/wabaId) already lives directly on the `AdsConversionEvent` row —
 * it does not depend on `event.contactInboxId` at all (which can be null,
 * e.g. an automatic event ingested without attribution). So a missing
 * contactInboxId, a missing contact inbox, or a workspace/inbox mismatch here
 * means only "no PII to add", never "abort the send": the core identity is
 * already valid, and a false-positive block on unrelated attribution
 * weirdness would be a needless send failure. The workspace/inbox check
 * mirrors the Phase 0 guard exactly — it's what stands between an
 * unvalidated contactInboxId and a foreign contact's PII, it just resolves
 * to "no enrichment" here instead of "no send" as it does elsewhere.
 */
async function resolveWhatsappUserData(
  event: AdsConversionEventModel,
  inboxId: string,
): Promise<HashedCapiUserData | undefined> {
  if (!event.contactInboxId) {
    return
  }

  const contactInbox = await contactInboxService.findByUncached({
    where: { id: event.contactInboxId },
  })
  if (!contactInbox) {
    return
  }

  const contact = await contactService.findById({
    workspaceId: event.workspaceId,
    id: contactInbox.contactId,
  })
  if (!contact || contactInbox.inboxId !== inboxId) {
    return
  }

  return hashContactUserData(contact)
}

async function handleSendWhatsappConversionEvent(
  event: AdsConversionEventModel,
  lease: SendLease,
  finalAttempt: boolean,
): Promise<void> {
  // AdsConversionEvent's WhatsApp attribution columns became nullable when
  // the schema widened to support Messenger/Instagram channels (Phase 1).
  // A whatsapp-channel row missing any of them is a bug upstream, not a
  // reachable state today (the CHECK constraint enforces this at the DB
  // level for channel="whatsapp" rows).
  if (!(event.integrationWhatsappId && event.ctwaClid && event.wabaId)) {
    logger.error(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        channel: event.channel,
      },
      "AdsConversionEvent missing WhatsApp attribution fields; marking failed",
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.noClickId,
    })
    return
  }

  const integration = await integrationWhatsappService.findWorkspaceIntegration(
    {
      id: event.integrationWhatsappId,
      workspaceId: event.workspaceId,
    },
  )
  if (!integration) {
    // The integration is gone and never comes back under this id: nothing can
    // send it, so it ends failed as the Messenger/Instagram branch does.
    logger.error(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        integrationWhatsappId: event.integrationWhatsappId,
      },
      "AdsConversionEvent WhatsApp integration not found; marking failed",
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.notConnected,
    })
    return
  }

  // A user-intent CAPI disconnect blocks the send, same gate as
  // `send-meta-capi-event.ts`.
  if (isCapiDisconnected(integration)) {
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.notConnected,
    })
    return
  }

  const oauth = whatsappAuthForCapiScopeSchema.parse(integration.auth)
  const auth = await resolveCapiAccessTokenForChannel("whatsapp", integration)
  // Per-channel policy: when the channel is exempt from the scope
  // requirement, skip the scope lookup and the gate.
  const scopeRequired = isCapiScopeRequired("whatsapp")
  const scopeState = scopeRequired
    ? await resolveCapiScopeStateForChannel("whatsapp", integration)
    : undefined
  if (auth.source !== "manual" && scopeState && !scopeState.hasCapiScope) {
    await finish(lease, "skipped_no_scope")
    return
  }

  // Limited Data Use (plan #3): read once per event, OUTSIDE the try/catch
  // below so a read failure throws and propagates for a BullMQ retry instead
  // of being caught and silently sent with the wrong LDU state.
  const workspace = await workspaceService.findById({
    id: event.workspaceId,
  })

  let sendStarted = false
  try {
    // Dataset provisioning shares the send's error classification: a
    // retryable Meta error rethrows for a BullMQ retry, while a terminal one
    // is caught below and marks the event `failed` instead of stranding it
    // as `pending`.
    // `ensureDatasetId` picks the create token (WhatsApp's agency System User
    // token for embedded-signup connections, with a connect-token fallback),
    // so this callback just performs the create with whatever token it is
    // handed.
    const datasetId = await integrationWhatsappService.ensureDatasetId({
      id: integration.id,
      workspaceId: integration.workspaceId,
      provision: ({ wabaId, wabaName, accessToken }) =>
        ensureWhatsappConversionsDataset({
          wabaId,
          accessToken,
          datasetName: buildDatasetName(wabaName),
          version: oauth.version,
        }),
    })

    const userData = await resolveWhatsappUserData(event, integration.inboxId)

    // Stamped under the lease right before the request: a lease lost since the
    // claim (the stale sweep ended it) sends nothing.
    if (!(await adsConversionService.markSendStarted(lease))) {
      return
    }
    sendStarted = true
    await sendWhatsappConversionEvent({
      timeoutMs: QUEUED_SEND_DEADLINE_MS,
      datasetId,
      accessToken: auth.accessToken,
      version: oauth.version,
      event: {
        eventType: event.eventType,
        occurredAt: event.occurredAt,
        sourceEventId: event.sourceEventId,
        ctwaClid: event.ctwaClid,
        wabaId: event.wabaId,
        currency: event.currency,
        value: event.value,
        messagingOutcomeType:
          event.source === "automatic" ? "automatic_events" : undefined,
        userData,
        limitedDataUse: workspace.capiLimitedDataUse,
        orderId: event.orderId,
        contents: event.contents,
      },
    })
  } catch (error) {
    await settleFailedSend({
      lease,
      error,
      provider: "whatsapp",
      sendStarted,
      finalAttempt,
      classify: classifyWhatsappSendFailure,
    })
    return
  }

  await finishSent(lease)
}

/**
 * Messenger/Instagram CAPI send branch (Phase 3): uses the generic
 * `@chatbotx.io/integration-meta-conversions` client (the same one
 * `send-meta-capi-event.ts`'s LeadSubmitted pipeline uses) instead of the
 * WhatsApp-native client — identity comes from the integration row
 * (`pageId`/`igId`) plus `ContactInbox.sourceId` (PSID/IGSID). Scope-check
 * and dataset-provisioning plumbing is shared with `send-meta-capi-event.ts`
 * via `capi-scope-checkers.ts` / `metaConversionsService`.
 */
async function handleSendMetaChannelConversionEvent(
  event: AdsConversionEventModel,
  channel: AdReferralChannel,
  lease: SendLease,
  finalAttempt: boolean,
): Promise<void> {
  const integrationId = metaChannelIntegrationId(event, channel)
  if (!integrationId) {
    logger.error(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        channel,
      },
      `AdsConversionEvent missing ${channel} integration id; marking failed`,
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.notConnected,
    })
    return
  }

  const integration = await findEventIntegration(channel, {
    integrationId,
    workspaceId: event.workspaceId,
  })
  if (!integration) {
    logger.warn(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        channel,
        integrationId,
      },
      "AdsConversionEvent integration not found; marking failed",
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.notConnected,
    })
    return
  }

  // A user-intent CAPI disconnect blocks the send, same gate as
  // `send-meta-capi-event.ts`.
  if (isCapiDisconnected(integration)) {
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.notConnected,
    })
    return
  }

  if (!event.contactInboxId) {
    logger.error(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        channel,
      },
      "AdsConversionEvent missing contactInboxId; marking failed",
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.noClickId,
    })
    return
  }

  const contactInbox = await contactInboxService.findByUncached({
    where: { id: event.contactInboxId },
  })
  if (!contactInbox) {
    logger.warn(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        contactInboxId: event.contactInboxId,
      },
      "AdsConversionEvent contact inbox not found; marking failed",
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.noClickId,
    })
    return
  }

  // Defense-in-depth identity check: `contactInbox` above is looked up by id
  // alone (no workspace/inbox scoping in the query itself), and it powers the
  // PSID/IGSID (`contactInbox.sourceId`) sent to Meta's CAPI as this
  // contact's identity. Without this check a stale/foreign `contactInboxId`
  // on the event would leak one tenant's messaging identity into another
  // tenant's ad dataset. `ContactInboxModel` has no direct `workspaceId`
  // column, so workspace membership is verified via the workspace-scoped
  // `contactService.findById` (returns undefined for a foreign workspace);
  // inbox membership is verified directly against the resolved integration's
  // `inboxId` (an integration owns exactly one inbox).
  const contactInboxContact = await contactService.findById({
    workspaceId: event.workspaceId,
    id: contactInbox.contactId,
  })
  if (!contactInboxContact || contactInbox.inboxId !== integration.inboxId) {
    logger.error(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        contactInboxId: contactInbox.id,
        contactInboxInboxId: contactInbox.inboxId,
        integrationInboxId: integration.inboxId,
      },
      "AdsConversionEvent contact inbox workspace/inbox mismatch; marking failed",
    )
    await finish(lease, "failed", {
      capiError: metaCapiSweepErrors.noClickId,
    })
    return
  }

  // Limited Data Use (plan #3): read once per event, OUTSIDE the try/catch
  // below so a read failure throws and propagates for a BullMQ retry instead
  // of being caught and silently sent with the wrong LDU state.
  const workspace = await workspaceService.findById({
    id: event.workspaceId,
  })

  let sendStarted = false
  try {
    const auth = await resolveCapiAccessTokenForChannel(channel, integration)
    const scopeRequired = isCapiScopeRequired(channel)
    const integrationForSend =
      auth.source === "manual" || !scopeRequired
        ? integration
        : await refreshScopeCache(channel, integration)

    if (auth.source === "manual" && !integrationForSend.datasetId) {
      await finish(lease, "skipped_no_scope")
      return
    }

    if (
      auth.source !== "manual" &&
      scopeRequired &&
      !integrationForSend.hasCapiScope
    ) {
      await finish(lease, "skipped_no_scope")
      return
    }

    const datasetId =
      auth.source === "manual" && integrationForSend.datasetId
        ? integrationForSend.datasetId
        : await metaConversionsService.ensureDatasetId({
            channel,
            integration: integrationForSend,
            provisionDataset: ({ accessToken, resourceId, resourceName }) =>
              ensureMetaConversionsDataset({
                resourceType: capiDatasetResourceType(channel),
                resourceId,
                accessToken,
                datasetName: buildDatasetName(resourceName),
              }),
          })

    // Customer-info matching (plan #1) — `contactInboxContact` was already
    // resolved and workspace/inbox-validated by the guard above, so it is
    // safe to hash and send.
    const userData = await hashContactUserData(contactInboxContact)

    const eventName =
      adsConversionEventTypeConfig[event.eventType].metaEventName
    const sharedEventFields = {
      eventName,
      occurredAt: event.occurredAt,
      eventId: event.sourceEventId,
      currency: event.currency,
      value: event.value,
      userData,
      limitedDataUse: workspace.capiLimitedDataUse,
      orderId: event.orderId,
      contents: event.contents,
    }

    // Stamped under the lease right before the request: a lease lost since the
    // claim (the stale sweep ended it) sends nothing.
    if (!(await adsConversionService.markSendStarted(lease))) {
      return
    }
    sendStarted = true
    logger.info(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        channel,
        eventName,
        eventId: event.sourceEventId,
        orderId: event.orderId,
        value: event.value,
        currency: event.currency,
        datasetId,
      },
      "Ads conversion sending event to Meta",
    )
    const receipt = await sendMetaConversionEvent({
      timeoutMs: QUEUED_SEND_DEADLINE_MS,
      datasetId,
      accessToken: auth.accessToken,
      event: metaChannelEventPayloadBuilders[channel](
        sharedEventFields,
        integrationForSend,
        contactInbox,
      ),
    })
    logger.info(
      {
        adsConversionEventId: event.id,
        workspaceId: event.workspaceId,
        eventName,
        datasetId,
        eventsReceived: receipt?.eventsReceived,
        fbtraceId: receipt?.fbtraceId,
        messages: receipt?.messages,
      },
      "Ads conversion event accepted by Meta",
    )
  } catch (error) {
    await settleFailedSend({
      lease,
      error,
      provider: "meta-conversions",
      // Both already validated by the workspace/inbox guard above.
      contactId: contactInbox.contactId,
      sourceId: contactInbox.sourceId,
      sendStarted,
      finalAttempt,
      classify: classifyMetaSendFailure,
    })
    return
  }

  await finishSent(lease)
}

export async function handleSendConversionEvent(
  data: SendConversionEventData,
  finalAttempt = false,
): Promise<void> {
  await withBlockedOwnerGuard(data.workspaceId, async () => {
    const found = await adsConversionService.findWorkspaceEvent({
      id: data.adsConversionEventId,
      workspaceId: data.workspaceId,
    })
    if (found?.capiStatus !== "pending") {
      return
    }

    // Exactly one job sends an event: a duplicate delivery, a redriven copy or a
    // stalled job that wakes up finds the event claimed (or ended) and returns.
    const lease: SendLease = {
      id: found.id,
      workspaceId: found.workspaceId,
      claimToken: crypto.randomUUID(),
    }
    const event = await adsConversionService.claimForSending(lease)
    if (!event) {
      return
    }

    try {
      if (isAdReferralChannel(event.channel)) {
        await handleSendMetaChannelConversionEvent(
          event,
          event.channel,
          lease,
          finalAttempt,
        )
        return
      }

      // whatsapp (the only remaining channel a real AdsConversionEvent row can
      // carry — the DB CHECK constraint rejects any other channel/integration
      // combination) — the native WhatsApp path.
      await handleSendWhatsappConversionEvent(event, lease, finalAttempt)
    } catch (error) {
      if (error instanceof LeaseReleasedForRetry) {
        throw error.original
      }
      // A throw before the request started (a failed read, a refused token)
      // means Meta cannot have the event: give the lease back so the job's retry
      // can run it. Once the request started the lease stays, and the stale
      // sweep ends it as outcomeUnknown.
      await adsConversionService
        .releaseClaim({ ...lease, onlyUnstarted: true })
        .catch((releaseError: unknown) =>
          logger.warn(
            { err: releaseError, adsConversionEventId: lease.id },
            "Ads conversion send lease could not be released after a failure",
          ),
        )
      throw error
    }
  })
}
