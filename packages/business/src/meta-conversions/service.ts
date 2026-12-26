import { db } from "@chatbotx.io/database/client"
import {
  conversionIdempotencyKeyRepository,
  type MetaCapiEventCreateValues,
  metaCapiDestinationRepository,
  metaCapiEventRepository,
} from "@chatbotx.io/database/repositories"
import type {
  ConversionIdempotencyKeyModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import type { MetaCapiSendFrequency } from "@chatbotx.io/flow-config"
import { isInvalidCustomerIdentityError } from "@chatbotx.io/integration-meta-conversions"
import { createId } from "@chatbotx.io/utils"
import {
  defaultMetaCapiActionSource,
  type MetaCapiActionSource,
} from "@chatbotx.io/utils/meta-capi"
import { BaseService } from "../base.service"
import {
  type AlreadySent,
  alreadySentOf,
  metaOrderOccurrence,
} from "../conversions/order-occurrence"
import { instagramIntegrationService } from "../integration-instagram/service"
import { messengerIntegrationService } from "../integration-messenger/service"
import { integrationWhatsappService } from "../integration-whatsapp/service"
import { formatUtcDay } from "../lib/date"
import { logger } from "../logger"
import {
  connectCapiWithToken,
  disconnectCapi,
  provisionDatasetViaMeta,
  reconnectCapi,
  recordConnectFailure,
  recordSetupAudit,
  sendAdapterFor,
} from "./capi-connection"
import { buildChannelIdentity } from "./channel-identity"
import { capiEventDedupsPerUtcDay, isCapiDisconnected } from "./channel-policy"
import { isMetaConversionsError, MetaConversionsRequestError } from "./errors"
import {
  type CapiTestEventSample,
  type EnqueueEventInput,
  type EnsureDatasetIdInput,
  enqueueEventInput,
  type FindWorkspaceEventInput,
  type MetaCapiLease,
  type MetaConversionsChannel,
  type MetaConversionsIntegration,
  type MetaConversionsIntegrationByChannel,
  metaCapiTestEventCodeSchema,
  type ParsedEnqueueEventInput,
  type ProvisionDatasetNowInput,
  type RefreshCapiScopeCacheInput,
  type SaveCapiTestEventCodeInput,
  type SaveDatasetIdInput,
  type SendTestEventInput,
  saveCapiTestEventCodeInput,
  saveDatasetIdInput,
} from "./schema"
import { enqueueSend } from "./send-queue"
import { resolveTestCustomer } from "./test-customer"
import { resolveCapiAccessToken } from "./token"

const META_CAPI_SCOPE_CACHE_TTL_MS = 24 * 60 * 60 * 1000

export class CapiScopeRefreshError extends Error {
  retryable = true

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "CapiScopeRefreshError"
  }
}

export {
  CapiTestEventError,
  type CapiTestEventErrorReason,
} from "./test-event-error"

import { CapiTestEventError } from "./test-event-error"
import { withCapiTestSendLog } from "./test-send-log"

/**
 * Fixed sample event for "Send test event". Meta keeps test events in the
 * dataset's reports and ad measurement, so the sample is a ViewContent with no
 * value (valid in every event catalog), never a Purchase that would add revenue.
 */
const capiTestEventSample: CapiTestEventSample = { eventName: "ViewContent" }

export async function resolveCapiAccessTokenForChannel<
  TChannel extends MetaConversionsChannel,
>(
  channel: TChannel,
  integration: MetaConversionsIntegrationByChannel[TChannel],
) {
  return await sendAdapterFor(channel).resolveCapiAccessToken(integration)
}

export async function resolveCapiScopeStateForChannel<
  TChannel extends MetaConversionsChannel,
>(
  channel: TChannel,
  integration: MetaConversionsIntegrationByChannel[TChannel],
) {
  return await sendAdapterFor(channel).resolveCapiScopeState(integration)
}

const integrationResolvers = {
  messenger: (input) =>
    messengerIntegrationService.findByInboxIdForWorkspace(input),
  instagram: (input) =>
    instagramIntegrationService.findByInboxIdForWorkspace(input),
  whatsapp: (input) =>
    integrationWhatsappService.findByInboxIdForWorkspace(input),
} satisfies {
  [TChannel in MetaConversionsChannel]: (input: {
    inboxId: string
    workspaceId: string
  }) => Promise<MetaConversionsIntegrationByChannel[TChannel]>
}

export function resolveIntegrationForChannel<
  TChannel extends MetaConversionsChannel,
>(
  channel: TChannel,
  input: { inboxId: string; workspaceId: string },
): Promise<MetaConversionsIntegrationByChannel[TChannel]> {
  return integrationResolvers[channel](input) as Promise<
    MetaConversionsIntegrationByChannel[TChannel]
  >
}

/**
 * `event` is the stored row; `duplicate` is true when the `sourceKey` already
 * existed. A duplicate whose working row was pruned has no `event`: `replayKey`
 * is its entry in the replay-key ledger (null when the row merely vanished).
 */
export type EnqueueForIntegrationResult =
  | { event: MetaCapiEventModel; duplicate: false }
  | {
      /** `oncePerOrder`: this order's event was already sent to the destination; nothing was stored. */
      alreadySent: AlreadySent
    }
  | {
      event: MetaCapiEventModel | null
      duplicate: true
      replayKey: ConversionIdempotencyKeyModel | null
    }

class MetaConversionsService extends BaseService {
  recordConnectFailure = recordConnectFailure

  connectCapiWithToken = connectCapiWithToken

  disconnectCapi = disconnectCapi

  reconnectCapi = reconnectCapi

  formatUtcDay(date: Date): string {
    return formatUtcDay(date)
  }

  /**
   * The dedup identity for a Meta CAPI event, also sent to Meta as
   * `event_id`. `oncePerDay` keys the contact chat per UTC day. `everyRun`
   * keys the real occurrence (`occurrenceKey`: the flow execution key or the
   * trigger action's occurrence key, identical on every retry of the same
   * job, different per run and per action), so a replayed job collapses into
   * the event it already stored; with no durable occurrence the key is unique
   * per fire (BullMQ retries of the same stored event still reuse its key, so
   * Meta collapses retries).
   *
   * `frequency` absent keeps the channel default: channels whose messaging
   * identity is keyed to an ad click (see `channel-policy.ts`) send once per
   * day, every other combination on every run.
   *
   * `actionSource` is optional only for stored steps that predate the field;
   * they read as the default, exactly as `enqueueEvent` treats them.
   */
  buildSourceKey(input: {
    scope: "flow" | "trigger"
    scopeId: string
    contactInboxId: string
    channel: MetaConversionsChannel
    actionSource?: MetaCapiActionSource
    frequency?: MetaCapiSendFrequency
    occurrenceKey?: string
    /**
     * When the occurrence was due (the job's scheduled time, identical on every
     * retry); the clock when absent. The day a `oncePerDay` key is made of.
     */
    scheduledAt?: Date
  }): string {
    const frequency =
      input.frequency ??
      (capiEventDedupsPerUtcDay(
        input.channel,
        input.actionSource ?? defaultMetaCapiActionSource,
      )
        ? "oncePerDay"
        : "everyRun")
    const everyRunSegment = input.occurrenceKey
      ? `run-${input.occurrenceKey}`
      : createId()
    const segment =
      frequency === "oncePerDay"
        ? formatUtcDay(input.scheduledAt ?? new Date())
        : everyRunSegment
    return `${input.scope}:${input.scopeId}:${input.contactInboxId}:${segment}`
  }

  async enqueueEvent(
    input: EnqueueEventInput,
  ): Promise<MetaCapiEventModel | null> {
    const parsed = enqueueEventInput.parse(input)
    const integration = await resolveIntegrationForChannel(parsed.channel, {
      inboxId: parsed.inboxId,
      workspaceId: parsed.workspaceId,
    })
    sendAdapterFor(parsed.channel).assertSupported(integration)

    const stored = await this.enqueueForIntegration(parsed, integration).catch(
      (error: unknown) => {
        // A flow step or trigger action never fails because its destination was
        // disconnected: nothing is stored, as for any other refused create.
        if (isMetaConversionsError(error, "destinationNotConnected")) {
          return null
        }
        throw error
      },
    )
    if (!stored || "alreadySent" in stored) {
      if (stored) {
        logger.info(
          { workspaceId: parsed.workspaceId, ...stored.alreadySent },
          "meta-conversions: the order's event was already sent; nothing stored",
        )
      }
      return null
    }
    const { event, duplicate } = stored
    if (!duplicate) {
      return event
    }
    // Only an unsent event is re-enqueued; the same generation reuses its job.
    if (event?.capiStatus === "pending") {
      await enqueueSend(event, event.attempt)
    }
    return null
  }

  /**
   * Stores the event and queues its send job, for a caller that already loaded
   * and checked the integration. A duplicate `sourceKey` stores nothing, queues
   * nothing and returns the row already there (null when it vanished), so each
   * caller decides whether to re-queue it.
   *
   * With `claimToken` the row is stored already claimed (`sending`) and no job
   * is queued: the caller delivers it itself, and the sweep never redrives it.
   *
   * The insert holds the destination's shared advisory lock and refuses a
   * destination disconnected by the user (`destinationNotConnected`): the
   * disconnect UPDATE waits for an insert in flight, so no insert survives it.
   */
  async enqueueForIntegration(
    parsed: ParsedEnqueueEventInput,
    integration: MetaConversionsIntegration,
    claim?: { claimToken: string },
  ): Promise<EnqueueForIntegrationResult> {
    const stored = await db.transaction(async (tx) => {
      const lock = await metaCapiDestinationRepository.lockForCreate(
        {
          channel: parsed.channel,
          workspaceId: parsed.workspaceId,
          integrationId: integration.id,
        },
        tx,
      )
      if (!lock || lock.isDisconnected) {
        throw new MetaConversionsRequestError("destinationNotConnected")
      }
      const occurrence = metaOrderOccurrence({
        dedup: lock.orderEventDedup,
        metaResourceId: lock.metaResourceId,
        source: parsed.source,
        eventName: parsed.eventName,
        storeOrderId: parsed.storeOrderId,
      })
      const values: MetaCapiEventCreateValues = {
        workspaceId: parsed.workspaceId,
        channel: parsed.channel,
        integrationId: integration.id,
        contactInboxId: parsed.contactInboxId,
        eventName: parsed.eventName,
        actionSource: parsed.actionSource,
        contentType: parsed.contentType ?? null,
        contentIds: parsed.contentIds ?? null,
        contents: parsed.contents ?? null,
        currency: parsed.currency ?? null,
        contentCategory: parsed.contentCategory ?? null,
        contentName: parsed.contentName ?? null,
        orderId: parsed.orderId ?? null,
        storeOrderId: parsed.storeOrderId ?? null,
        value: parsed.value ?? null,
        source: parsed.source,
        sourceKey: parsed.sourceKey,
        occurredAt: parsed.occurredAt ?? new Date(),
        capiStatus: claim ? "sending" : "pending",
        claimToken: claim?.claimToken ?? null,
        claimedAt: claim ? new Date() : null,
        // A caller that delivers in its own request sends right away: a crash
        // after the insert is ambiguous, so the lease starts stamped and the
        // stale sweep ends it as outcomeUnknown instead of redriving it.
        sendStartedAt: claim ? new Date() : null,
        capiSentAt: null,
        capiError: null,
        userData: parsed.userData ?? null,
        createdById: parsed.createdById ?? null,
        conversationId: parsed.conversationId ?? null,
        requestHash: parsed.requestHash ?? null,
      }
      // An event that takes no ledger (perSource, no order, a custom or test event) is
      // the plain insert it always was.
      if (!occurrence) {
        const row = await metaCapiEventRepository.insertIgnoreDuplicate(
          values,
          tx,
          { reserveKey: parsed.reserveKey },
        )
        return { inserted: row ? [row] : [], alreadySent: new Map() }
      }
      return await metaCapiEventRepository.insertManyIgnoreDuplicateOrAlreadySent(
        [values],
        tx,
        {
          reservedSourceKeys: parsed.reserveKey
            ? new Set([parsed.sourceKey])
            : undefined,
          orderOccurrences: new Map([[parsed.sourceKey, occurrence]]),
        },
      )
    })

    const alreadySent = stored.alreadySent.get(parsed.sourceKey)
    if (alreadySent) {
      return { alreadySent: alreadySentOf(alreadySent) }
    }
    const [inserted] = stored.inserted
    if (inserted) {
      if (!claim) {
        await enqueueSend(inserted, inserted.attempt)
      }
      return { event: inserted, duplicate: false }
    }

    const key = {
      workspaceId: parsed.workspaceId,
      channel: parsed.channel,
      sourceKey: parsed.sourceKey,
    }
    const existing = await metaCapiEventRepository.findBySourceKey(key)
    if (existing || !parsed.reserveKey) {
      return { event: existing, duplicate: true, replayKey: null }
    }
    const [replayKey] = await conversionIdempotencyKeyRepository.findMany({
      workspaceId: key.workspaceId,
      channel: key.channel,
      sourceKeys: [key.sourceKey],
    })

    return { event: null, duplicate: true, replayKey: replayKey ?? null }
  }

  async refreshCapiScopeCache<TChannel extends MetaConversionsChannel>(
    input: RefreshCapiScopeCacheInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const now = input.now ?? new Date()
    const maxAgeMs = input.maxAgeMs ?? META_CAPI_SCOPE_CACHE_TTL_MS
    const adapter = sendAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    const scopeState = await adapter.resolveCapiScopeState(input.integration)
    if (
      scopeState.capiScopeCheckedAt &&
      now.getTime() - scopeState.capiScopeCheckedAt.getTime() < maxAgeMs
    ) {
      return { ...input.integration, ...scopeState }
    }

    const expectedCapiScopeCheckedAt = scopeState.capiScopeCheckedAt ?? null
    const ref = {
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
    }
    const claimed = await adapter.claimCapiScopeCacheRefresh({
      ...ref,
      integration: input.integration,
      capiScopeCheckedAt: now,
      expectedCapiScopeCheckedAt,
    })
    if (!claimed) {
      return adapter.findWorkspaceIntegration(ref)
    }

    let hasCapiScope: boolean
    try {
      hasCapiScope = await input.checkScope(
        await adapter.buildScopeCheckInput(input.integration),
      )
    } catch (err) {
      logger.warn(
        {
          err,
          channel: input.channel,
          id: input.integration.id,
          workspaceId: input.integration.workspaceId,
        },
        "meta-conversions: CAPI scope refresh failed",
      )
      await adapter
        .restoreCapiScopeCache(claimed.restore)
        .catch((restoreError) => {
          logger.warn(
            {
              err: restoreError,
              channel: input.channel,
              id: input.integration.id,
              workspaceId: input.integration.workspaceId,
            },
            "meta-conversions: failed to restore CAPI scope refresh claim",
          )
        })
      throw new CapiScopeRefreshError(
        "Meta CAPI scope refresh failed",
        err instanceof Error ? { cause: err } : undefined,
      )
    }

    return adapter.updateCapiScopeCache({
      ...ref,
      hasCapiScope,
      capiScopeCheckedAt: now,
      expectedCapiScopeCheckedAt: now,
    })
  }

  async ensureDatasetId<TChannel extends MetaConversionsChannel>(
    input: EnsureDatasetIdInput<TChannel>,
  ): Promise<string> {
    const adapter = sendAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    if (input.integration.datasetId) {
      return input.integration.datasetId
    }

    const ref = {
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
    }
    const datasetId = await provisionDatasetViaMeta(
      adapter,
      input.integration,
      input.provisionDataset,
    )
    const updated = await adapter.updateDatasetIdIfNull({
      ...ref,
      datasetId,
    })
    if (updated?.datasetId) {
      return updated.datasetId
    }

    const reread = await adapter.findWorkspaceIntegration(ref)
    if (reread?.datasetId) {
      return reread.datasetId
    }

    throw new Error("Meta CAPI dataset id was not stored")
  }

  async saveDatasetId<TChannel extends MetaConversionsChannel>(
    input: SaveDatasetIdInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const parsed = saveDatasetIdInput.parse({ datasetId: input.datasetId })
    const adapter = sendAdapterFor(input.channel)
    adapter.assertSupported(input.integration)
    const resolved = await resolveCapiAccessToken(input.integration)

    await input.validate({
      datasetId: parsed.datasetId,
      accessToken: resolved.accessToken,
    })

    return adapter.updateDatasetId({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      datasetId: parsed.datasetId,
    })
  }

  /**
   * User-initiated "Create Dataset": always re-asks Meta, unlike the lazy
   * `ensureDatasetId` send-path helper. A dataset unlinked in Meta Events
   * Manager leaves a stale id in the DB that `ensureDatasetId`'s
   * stored-id-first check would keep returning forever — the send path can
   * tolerate that (it only needs *a* dataset for the next event), but a user
   * clicking "Create Dataset" needs the DB to reflect what Meta actually has
   * linked right now, so this path never trusts the stored id and only writes
   * when Meta's answer actually changed it.
   */
  async provisionDatasetNow<TChannel extends MetaConversionsChannel>(
    input: ProvisionDatasetNowInput<TChannel>,
  ): Promise<string> {
    const adapter = sendAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    const datasetId = await provisionDatasetViaMeta(
      adapter,
      input.integration,
      input.provisionDataset,
    )

    if (datasetId === input.integration.datasetId) {
      return datasetId
    }

    await adapter.updateDatasetId({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      datasetId,
    })

    return datasetId
  }

  /**
   * Set or clear the Events Manager `test_event_code`. While set, the worker
   * sends it with every CAPI event of this integration, so Meta shows the
   * full payload under Test Events. Meta may still use the event for targeting
   * and ad measurement. Remove the code when testing is done.
   */
  async saveCapiTestEventCode<TChannel extends MetaConversionsChannel>(
    input: SaveCapiTestEventCodeInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const parsed = saveCapiTestEventCodeInput.parse({
      testEventCode: input.testEventCode,
    })
    const adapter = sendAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    return await adapter.updateCapiTestEventCode({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      capiTestEventCode: parsed.testEventCode,
    })
  }

  /**
   * "Send test event": one sample ViewContent (no value) posted synchronously through `send`
   * so Meta's own error reaches the caller. No `MetaCapiEvent` row is written and
   * no hashed customer info is sent.
   *
   * The code is the per-request `testEventCode` and is never stored; only a
   * legacy caller that omits it falls back to the code saved on the integration
   * (deprecated). Without a code nothing is sent. A test code does not prevent
   * Meta from using the event for targeting or ad measurement.
   *
   * The test customer is the explicit `messagingId` (a page-scoped / IG-scoped
   * user id or a click-to-WhatsApp click id), else the conversation of `contact`
   * on this destination (a WhatsApp one needs its ad click). The seller always
   * chooses: with neither, nothing is sent (`sampleCustomerRequired`); there is
   * no automatic pick. The chosen contact id is returned, never the messaging id. The result is recorded on the integration (`capiLastTested*`).
   */
  async sendTestEvent<TChannel extends MetaConversionsChannel>(
    input: SendTestEventInput<TChannel>,
  ): Promise<{ contactId: string | null }> {
    const testEventCode =
      input.testEventCode ?? input.integration.capiTestEventCode
    if (!testEventCode) {
      throw new CapiTestEventError("testEventCodeRequired")
    }
    if (!metaCapiTestEventCodeSchema.safeParse(testEventCode).success) {
      throw new CapiTestEventError("testEventCodeInvalid")
    }
    // Same user-intent disconnect gate the worker applies to live sends — the
    // synchronous path must not post (or provision a dataset) either.
    if (isCapiDisconnected(input.integration)) {
      throw new CapiTestEventError("capiDisconnected")
    }
    const target = await resolveTestCustomer(input)

    const auth = await resolveCapiAccessTokenForChannel(
      input.channel,
      input.integration,
    )
    const datasetId = await this.ensureDatasetId({
      channel: input.channel,
      integration: input.integration,
      provisionDataset: input.provisionDataset,
    })

    // Spread the (generic) identity first so TypeScript keeps the concrete
    // sample fields visible on the resulting intersection type.
    const identity = buildChannelIdentity(
      input.channel,
      input.integration,
      target.messagingId,
    )
    const ref = {
      channel: input.channel,
      workspaceId: input.integration.workspaceId,
      integrationId: input.integration.id,
    }
    const sample = input.sample ?? capiTestEventSample
    const eventId = `test:${createId()}`
    try {
      await withCapiTestSendLog({ ...ref, datasetId, eventId, ...sample }, () =>
        input.send({
          datasetId,
          accessToken: auth.accessToken,
          testEventCode,
          event: {
            ...identity,
            occurredAt: new Date(),
            eventId,
            ...sample,
          },
        }),
      )
    } catch (error) {
      // Meta refused the customer's id, not the code: the destination setup is
      // fine, so record nothing (like a pre-request refusal) and say so (no raw text).
      if (isInvalidCustomerIdentityError(error)) {
        throw new CapiTestEventError("contactNoConversation", { cause: error })
      }
      await recordSetupAudit(ref, {
        capiLastTestedAt: new Date(),
        capiLastTestFailureCode: "testFailed",
      })
      throw error
    }
    const now = new Date()
    await recordSetupAudit(ref, {
      capiLastTestedAt: now,
      capiLastTestSucceededAt: now,
      capiLastTestFailureCode: null,
    })
    return { contactId: target.contactId }
  }

  findWorkspaceEvent(input: FindWorkspaceEventInput) {
    return metaCapiEventRepository.findWorkspaceEvent(input)
  }

  /** Takes the send lease for the job's generation; null when nothing is claimable. */
  claimForSending(input: MetaCapiLease & { attempt: number }) {
    return metaCapiEventRepository.claimForSending(input)
  }

  /** Gives the lease back on the same generation so BullMQ's retry can claim it. */
  releaseClaim(input: MetaCapiLease) {
    return metaCapiEventRepository.releaseClaim(input)
  }

  /** Stamps the instant before the request to Meta starts; false when the lease is lost (nothing is sent then). */
  markSendStarted(input: MetaCapiLease) {
    return metaCapiEventRepository.markSendStarted(input)
  }
}

export const metaConversionsService = new MetaConversionsService()
