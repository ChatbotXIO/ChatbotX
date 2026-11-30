import { metaCapiEventRepository } from "@chatbotx.io/database/repositories"
import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import { createId } from "@chatbotx.io/utils"
import {
  capiTestMessagingIdSchema,
  defaultMetaCapiActionSource,
  type MetaCapiActionSource,
} from "@chatbotx.io/utils/meta-capi"
import { BaseService } from "../base.service"
import { instagramIntegrationService } from "../integration-instagram/service"
import { messengerIntegrationService } from "../integration-messenger/service"
import { integrationWhatsappService } from "../integration-whatsapp/service"
import { formatUtcDay } from "../lib/date"
import { logger } from "../logger"
import { instagramCapiReadinessAdapter } from "./adapters/instagram"
import { messengerCapiReadinessAdapter } from "./adapters/messenger"
import type { CapiReadinessAdapter, CapiSendAdapter } from "./adapters/types"
import { whatsappCapiReadinessAdapter } from "./adapters/whatsapp"
import { buildChannelIdentity } from "./channel-identity"
import { capiEventDedupsPerUtcDay, isCapiDisconnected } from "./channel-policy"
import { createDatasetWithFallback } from "./dataset-fallback"
import {
  type CapiConnectChannel,
  type ClearCapiAccessTokenInput,
  type ConnectCapiWithTokenInput,
  connectCapiWithTokenInput,
  type DatasetValidationInput,
  type EnqueueEventInput,
  type EnsureDatasetIdInput,
  enqueueEventInput,
  type FindWorkspaceEventInput,
  type FinishSendingInput,
  finishSendingInput,
  type MetaCapiLease,
  type MetaConversionsChannel,
  type MetaConversionsIntegration,
  type MetaConversionsIntegrationByChannel,
  type ParsedEnqueueEventInput,
  type ProvisionDatasetNowInput,
  type RefreshCapiScopeCacheInput,
  type SaveCapiAccessTokenInput,
  type SaveCapiTestEventCodeInput,
  type SaveDatasetIdInput,
  type SendTestEventInput,
  saveCapiAccessTokenInput,
  saveCapiTestEventCodeInput,
  saveDatasetIdInput,
} from "./schema"
import { enqueueSend } from "./send-queue"
import { resolveCapiAccessToken } from "./token"

const META_CAPI_SCOPE_CACHE_TTL_MS = 24 * 60 * 60 * 1000

/**
 * Graph error codes that say the token cannot see an object: permission denied
 * (10, 200-299), invalid or inaccessible id (100) and missing object (803).
 * Anything else — a timeout, a rate limit, a 5xx — says nothing about access.
 */
const DATASET_ACCESS_ERROR_CODES = new Set([10, 100, 803])

const isDatasetAccessError = (err: unknown): boolean => {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return false
  }
  const { code } = err
  return (
    typeof code === "number" &&
    (DATASET_ACCESS_ERROR_CODES.has(code) || (code >= 200 && code <= 299))
  )
}

export class CapiScopeRefreshError extends Error {
  retryable = true

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "CapiScopeRefreshError"
  }
}

/** A "Send test event" precondition the CAPI settings tab must surface. */
export type CapiTestEventErrorReason =
  | "testEventCodeRequired"
  | "capiDisconnected"
  | "invalidMessagingId"

export class CapiTestEventError extends Error {
  readonly reason: CapiTestEventErrorReason

  constructor(reason: CapiTestEventErrorReason, options?: ErrorOptions) {
    super(reason, options)
    this.name = "CapiTestEventError"
    this.reason = reason
  }
}

/** Fixed sample event for "Send test event": what Meta's own Test Events sample uses. */
const capiTestEventSample = {
  eventName: "Purchase",
  value: "100",
  currency: "USD",
} as const

// Send-path adapters: all 3 channels. Used by every method that runs on the
// worker send path or the lazy scope-refresh/dataset-provisioning paths.
const capiSendAdapters = {
  messenger: messengerCapiReadinessAdapter,
  instagram: instagramCapiReadinessAdapter,
  whatsapp: whatsappCapiReadinessAdapter,
} satisfies {
  [TChannel in MetaConversionsChannel]: CapiSendAdapter<TChannel>
}

export function sendAdapterFor<TChannel extends MetaConversionsChannel>(
  channel: TChannel,
): CapiSendAdapter<TChannel> {
  return capiSendAdapters[channel] as CapiSendAdapter<TChannel>
}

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

// Connect-path adapters: messenger/instagram/whatsapp — see CapiConnectAdapter.
const capiConnectAdapters = {
  messenger: messengerCapiReadinessAdapter,
  instagram: instagramCapiReadinessAdapter,
  whatsapp: whatsappCapiReadinessAdapter,
} satisfies {
  [TChannel in CapiConnectChannel]: CapiReadinessAdapter<TChannel>
}

function connectAdapterFor<TChannel extends CapiConnectChannel>(
  channel: TChannel,
): CapiReadinessAdapter<TChannel> {
  return capiConnectAdapters[channel] as CapiReadinessAdapter<TChannel>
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

/** `event` is the stored row; `duplicate` is true when the `sourceKey` already existed. */
export type EnqueueForIntegrationResult =
  | { event: MetaCapiEventModel; duplicate: false }
  | { event: MetaCapiEventModel | null; duplicate: true }

class MetaConversionsService extends BaseService {
  formatUtcDay(date: Date): string {
    return formatUtcDay(date)
  }

  /**
   * The dedup identity for a Meta CAPI event, also sent to Meta as
   * `event_id`. Channels whose messaging identity is keyed to an ad click
   * (see `channel-policy.ts`) dedup per contact per UTC day; every other
   * combination gets a unique id per fire — a distinct conversion each time
   * (BullMQ retries of the same stored event still reuse its key, so Meta
   * collapses retries).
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
  }): string {
    const dedupsPerDay = capiEventDedupsPerUtcDay(
      input.channel,
      input.actionSource ?? defaultMetaCapiActionSource,
    )
    const dedupSegment = dedupsPerDay ? formatUtcDay(new Date()) : createId()
    return `${input.scope}:${input.scopeId}:${input.contactInboxId}:${dedupSegment}`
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

    const { event, duplicate } = await this.enqueueForIntegration(
      parsed,
      integration,
    )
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
   */
  async enqueueForIntegration(
    parsed: ParsedEnqueueEventInput,
    integration: MetaConversionsIntegration,
    claim?: { claimToken: string },
  ): Promise<EnqueueForIntegrationResult> {
    const inserted = await metaCapiEventRepository.insertIgnoreDuplicate({
      workspaceId: parsed.workspaceId,
      channel: parsed.channel,
      integrationId: integration.id,
      contactInboxId: parsed.contactInboxId,
      eventName: parsed.eventName,
      actionSource: parsed.actionSource,
      contentType: parsed.contentType ?? null,
      contentIds: parsed.contentIds ?? null,
      currency: parsed.currency ?? null,
      contentCategory: parsed.contentCategory ?? null,
      contentName: parsed.contentName ?? null,
      orderId: parsed.orderId ?? null,
      value: parsed.value ?? null,
      source: parsed.source,
      sourceKey: parsed.sourceKey,
      occurredAt: parsed.occurredAt ?? new Date(),
      capiStatus: claim ? "sending" : "pending",
      claimToken: claim?.claimToken ?? null,
      claimedAt: claim ? new Date() : null,
      capiSentAt: null,
      capiError: null,
      userData: parsed.userData ?? null,
      createdById: parsed.createdById ?? null,
      conversationId: parsed.conversationId ?? null,
    })

    if (inserted) {
      if (!claim) {
        await enqueueSend(inserted, inserted.attempt)
      }
      return { event: inserted, duplicate: false }
    }

    const existing = await metaCapiEventRepository.findBySourceKey({
      workspaceId: parsed.workspaceId,
      channel: parsed.channel,
      sourceKey: parsed.sourceKey,
    })
    return { event: existing, duplicate: true }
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

  /**
   * Asks Meta to provision (or hand back the already-linked) dataset for the
   * resource, via the adapter-selected create token(s). The `dataset` edge is
   * idempotent — it returns the dataset currently linked to the page/IG
   * user/WABA, creating and linking a new one only when nothing is linked.
   * Shared by `ensureDatasetId` (lazy, stored-id-first) and
   * `provisionDatasetNow` (always asks Meta), so the Meta-side mechanics never
   * drift between the two callers.
   */
  private async provisionDatasetViaMeta<
    TChannel extends MetaConversionsChannel,
  >(
    adapter: CapiSendAdapter<TChannel>,
    integration: MetaConversionsIntegrationByChannel[TChannel],
    provisionDataset: EnsureDatasetIdInput<TChannel>["provisionDataset"],
  ): Promise<string> {
    // The adapter picks the create token(s); the retry stays channel-agnostic —
    // it fires only when the adapter supplied a distinct `fallbackAccessToken`
    // (currently WhatsApp's connect-token fallback for its System User token).
    const provisionInput = await adapter.buildDatasetProvisionInput(integration)
    return createDatasetWithFallback({
      primaryToken: provisionInput.accessToken,
      fallbackToken: provisionInput.fallbackAccessToken ?? null,
      create: (accessToken) =>
        provisionDataset({ ...provisionInput, accessToken }),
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
    const datasetId = await this.provisionDatasetViaMeta(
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

    const datasetId = await this.provisionDatasetViaMeta(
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
   * full payload under Test Events instead of counting the event in
   * production reporting.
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
   * "Send test event": one sample Purchase, identified ONLY by the messaging
   * id the admin typed in (a page-scoped / IG-scoped user id or a
   * click-to-WhatsApp click id — Meta's Test events tab hands out sample
   * values). Nothing is read from or attributed to a stored contact, no hashed
   * customer info is sent, and no `MetaCapiEvent` row is written: the event is
   * posted synchronously through `send` so Meta's own error reaches the admin.
   * Requires a saved test_event_code so it can never land in live reporting.
   */
  async sendTestEvent<TChannel extends MetaConversionsChannel>(
    input: SendTestEventInput<TChannel>,
  ): Promise<void> {
    const testEventCode = input.integration.capiTestEventCode
    if (!testEventCode) {
      throw new CapiTestEventError("testEventCodeRequired")
    }
    // Same user-intent disconnect gate the worker applies to live sends — the
    // synchronous path must not post (or provision a dataset) either.
    if (isCapiDisconnected(input.integration)) {
      throw new CapiTestEventError("capiDisconnected")
    }
    const messagingId = capiTestMessagingIdSchema.safeParse(input.messagingId)
    if (!messagingId.success) {
      throw new CapiTestEventError("invalidMessagingId", {
        cause: messagingId.error,
      })
    }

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
      messagingId.data,
    )
    await input.send({
      datasetId,
      accessToken: auth.accessToken,
      testEventCode,
      event: {
        ...identity,
        eventName: capiTestEventSample.eventName,
        occurredAt: new Date(),
        eventId: `test:${createId()}`,
        value: capiTestEventSample.value,
        currency: capiTestEventSample.currency,
      },
    })
  }

  async saveCapiAccessToken<TChannel extends CapiConnectChannel>(
    input: SaveCapiAccessTokenInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const parsed = saveCapiAccessTokenInput.parse({
      accessToken: input.accessToken,
      datasetId: input.datasetId,
    })
    const adapter = connectAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    await input.validate({
      datasetId: parsed.datasetId,
      accessToken: parsed.accessToken,
    })

    const capiAccessToken = await encryptUtils.encryptObject({
      accessToken: parsed.accessToken,
    })

    return adapter.updateCapiAccessToken({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      capiAccessToken,
    })
  }

  clearCapiAccessToken<TChannel extends CapiConnectChannel>(
    input: ClearCapiAccessTokenInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const adapter = connectAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    return adapter.clearCapiAccessToken({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
    })
  }

  /**
   * Custom connection: validates the pasted dataset id + token pair, then
   * writes dataset id, encrypted token, and the cleared disconnect flag in a
   * single atomic update — no half-connected state is ever visible.
   */
  async connectCustomCapi<TChannel extends CapiConnectChannel>(
    input: SaveCapiAccessTokenInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const parsed = saveCapiAccessTokenInput.parse({
      accessToken: input.accessToken,
      datasetId: input.datasetId,
    })
    const adapter = connectAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    await input.validate({
      datasetId: parsed.datasetId,
      accessToken: parsed.accessToken,
    })

    const capiAccessToken = await encryptUtils.encryptObject({
      accessToken: parsed.accessToken,
    })

    return adapter.connectCustomCapi({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      datasetId: parsed.datasetId,
      capiAccessToken,
    })
  }

  /**
   * Dedicated connect: the Ads tab's own OAuth minted `accessToken`, kept apart
   * from the channel token. The dataset is settled with it *before* anything is
   * stored — the worker treats a stored token without a dataset as "no scope"
   * and drops the event for good, so a half-connected row must never exist. If
   * Meta refuses the dataset this throws and the row is left untouched.
   *
   * A dataset the row already stores (picked by the user, or chosen before the
   * dedicated connect existed) is kept when the new token can read it, so events
   * keep flowing where they did. Only a row without one — or whose one the new
   * token cannot read — gets the dataset Meta has linked to the page / account /
   * WABA. The adapter still chooses who creates that dataset (WhatsApp prefers
   * the agency System User and falls back to this token).
   *
   * Only the dataset id and the encrypted token are written, atomically, with
   * the disconnect flag cleared.
   */
  async connectCapiWithToken<TChannel extends CapiConnectChannel>(
    input: ConnectCapiWithTokenInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const parsed = connectCapiWithTokenInput.parse({
      accessToken: input.accessToken,
    })
    const sendAdapter = sendAdapterFor(input.channel)
    const connectAdapter = connectAdapterFor(input.channel)
    connectAdapter.assertSupported(input.integration)

    const capiAccessToken = await encryptUtils.encryptObject({
      accessToken: parsed.accessToken,
    })
    const datasetId =
      (await this.findReadableStoredDataset({
        integration: input.integration,
        accessToken: parsed.accessToken,
        validate: input.validate,
      })) ??
      (await this.provisionDatasetViaMeta(
        sendAdapter,
        { ...input.integration, capiAccessToken },
        input.provisionDataset,
      ))

    return connectAdapter.connectCustomCapi({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      datasetId,
      capiAccessToken,
    })
  }

  /** The dataset id a row already stores, when `accessToken` can read it; `null` otherwise. */
  private async findReadableStoredDataset(input: {
    integration: { id: string; datasetId: string | null }
    accessToken: string
    validate: (input: DatasetValidationInput) => Promise<string>
  }): Promise<string | null> {
    const storedDatasetId = input.integration.datasetId
    if (!storedDatasetId) {
      return null
    }
    try {
      await input.validate({
        datasetId: storedDatasetId,
        accessToken: input.accessToken,
      })
      return storedDatasetId
    } catch (err) {
      // Only a definite "this token cannot read it" may swap the dataset events
      // flow to; a timeout or rate limit is surfaced so the admin just retries.
      if (!isDatasetAccessError(err)) {
        throw err
      }
      logger.info(
        { err, integrationId: input.integration.id },
        "Stored CAPI dataset is not readable with the dedicated token; using the dataset linked at Meta",
      )
      return null
    }
  }

  /**
   * User-intent disconnect: sets the disconnect flag and clears the manual
   * token in one write. The dataset id is kept — it still belongs to the
   * page/account and reconnecting reuses it.
   */
  disconnectCapi<TChannel extends CapiConnectChannel>(
    input: ClearCapiAccessTokenInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const adapter = connectAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    return adapter.setCapiDisconnectedAt({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
      capiDisconnectedAt: new Date(),
    })
  }

  /**
   * Re-enables CAPI after a user disconnect (called by the OAuth connect
   * callback and the custom connect path).
   */
  reconnectCapi<TChannel extends CapiConnectChannel>(
    input: ClearCapiAccessTokenInput<TChannel>,
  ): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> {
    const adapter = connectAdapterFor(input.channel)
    adapter.assertSupported(input.integration)

    return adapter.clearCapiDisconnectedAt({
      id: input.integration.id,
      workspaceId: input.integration.workspaceId,
    })
  }

  findWorkspaceEvent(input: FindWorkspaceEventInput) {
    return metaCapiEventRepository.findWorkspaceEvent(input)
  }

  /** Takes the send lease for the job's generation; null when nothing is claimable. */
  claimForSending(input: MetaCapiLease & { attempt: number }) {
    return metaCapiEventRepository.claimForSending(input)
  }

  /** Ends a lease; null when the lease was lost, in which case nothing was written. */
  finishSending(input: FinishSendingInput) {
    return metaCapiEventRepository.finishSending(
      finishSendingInput.parse(input),
    )
  }

  /** Gives the lease back on the same generation so BullMQ's retry can claim it. */
  releaseClaim(input: MetaCapiLease) {
    return metaCapiEventRepository.releaseClaim(input)
  }
}

export const metaConversionsService = new MetaConversionsService()
