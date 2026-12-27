import {
  isStoredImageMedia,
  type MessagingAdChannel,
  type MessagingAdCreativeMediaInput,
  type MessagingAdOperationInput,
  type MessagingAdTargetingInput,
  type MessagingAdWelcomeMessageInput,
} from "@chatbotx.io/database/partials"
import {
  integrationMessengerRepository,
  messagingAdOperationRepository,
} from "@chatbotx.io/database/repositories"
import type { MessagingAdOperationModel } from "@chatbotx.io/database/types"
import { uploader } from "@chatbotx.io/filesystem"
import {
  buildPromotedObject,
  integration as facebookAdsIntegration,
  META_STATUS,
  type MessagingAdInsight,
  type MetaAdSet,
  messagingAdConfigByChannel,
  type SpecialAdCategory,
} from "@chatbotx.io/integration-facebook-ads"
import { createId } from "@chatbotx.io/utils"
import { reportMetaAdsCapability } from "../ads-capability/capability"
import { perChannelIntegrationIdsOrNull } from "../ads-conversion/channel-fields"
import {
  type ActivationGuard,
  guardPublish,
  releaseActivation,
} from "../ads-entity-management/activation"
import { approvalGate } from "../ads-entity-management/approval-gate"
import { recordStatusInInventory } from "../ads-entity-management/inventory-record"
import {
  ChatbotXException,
  notFoundException,
  toPublicErrorMessage,
} from "../errors"
import {
  type FacebookAdsContext,
  withTokenInvalidation,
} from "../integration-facebook-ads/graph-reads"
import {
  buildMessagingAdsContext,
  invalidateMessagingAdsCache,
  listCachedMessagingAdsEffectiveStatus,
  listCachedMessagingAdsInsights,
} from "../messaging-ads-connection"
import { messagingAdsScope } from "../messaging-ads-connection/scope"
import {
  assertAdAccountReady,
  claimForRetryOrThrow,
  ensureAd,
  ensureCampaign,
  messagingInputOf,
  readFreshAdAccountDetails,
} from "./create-steps"
import { mapCreativeMedia, mapTargeting, mapWelcomeMessage } from "./mappers"
import {
  type ResolvedStoredImage,
  resolveStoredImageBytes,
} from "./media-preflight"
import { partnershipAdService } from "./partnership-ads"
import {
  type MessagingAdChannelAssets,
  resolveMessagingAdChannelAssets,
} from "./resolve-channel-assets"

const DIGITS_ONLY = /^\d+$/

const GENERIC_ERROR = "Could not create the ad. Please try again."

/** What a publish refused by the spend guard rails says (the ad was not published). */
const SPEND_GUARD_MESSAGES: Record<string, string> = {
  aboveMaximum:
    "This ad's daily budget is above the maximum set for this workspace, so it was not published.",
  confirmSpendRequired:
    "This ad's budget is much higher than your usual daily spend. Confirm it to publish.",
  maximumUnverifiable:
    "This ad's budget cannot be checked against the workspace's spend limit, so it was not published.",
  inventoryUnavailable:
    "This ad account is not synced yet, so its spend limit cannot be checked. Try again in a few minutes.",
  providerUnavailable:
    "The spend limits could not be checked right now. Try again in a few minutes.",
}

export type CreateMessagingAdDraftInput = {
  workspaceId: string
  channel: MessagingAdChannel
  integrationId: string
  whatsappPageIntegrationId?: string
  adAccountId: string
  name: string
  campaign: {
    specialAdCategories: SpecialAdCategory[]
    specialAdCategoryCountry?: string[]
  }
  adSet: {
    dailyBudgetMinorUnits: number
    targeting: MessagingAdTargetingInput
    startTime?: string
    endTime?: string
  }
  creative: {
    media: MessagingAdCreativeMediaInput
    welcomeMessage: MessagingAdWelcomeMessageInput
  }
  createdBy?: string
}

function toOperationInput(
  input: CreateMessagingAdDraftInput,
): MessagingAdOperationInput {
  return {
    adAccountId: input.adAccountId,
    whatsappPageIntegrationId: input.whatsappPageIntegrationId,
    campaign: {
      name: input.name,
      specialAdCategories: input.campaign.specialAdCategories,
      specialAdCategoryCountry: input.campaign.specialAdCategoryCountry,
    },
    adSet: {
      dailyBudgetMinorUnits: input.adSet.dailyBudgetMinorUnits,
      targeting: input.adSet.targeting,
      startTime: input.adSet.startTime,
      endTime: input.adSet.endTime,
    },
    creative: {
      media: input.creative.media,
      welcomeMessage: input.creative.welcomeMessage,
    },
  }
}

/**
 * Orchestrator over the durable operation record — creates a full messaging
 * ad (campaign -> ad set -> ad creative -> ad, all PAUSED), publishes
 * (activates campaign -> ad set -> ad in order with compensation on
 * failure), pauses, deletes, and lists with Meta's live `effective_status`.
 * ALL Graph access goes through `facebookAdsIntegration.runAction` — no raw
 * fetch here. See out/plan/ctm-ctid-ads-manager.md "Durable operation model".
 *
 * Auth is resolved per (channel, integrationId) via `buildMessagingAdsContext`
 * — the per-integration `MessagingAdsConnection` box auth, NOT the
 * workspace-wide `IntegrationFacebookAds` connection — per
 * out/plan/ctwa-ctm-ctid-box-merge.md "Auth = per-integration". `channel` +
 * `integrationId` are threaded through every method that mutates or lists.
 */
class MessagingAdCampaignService {
  /** Connected Messenger Pages for the WhatsApp wizard step's `page_id` selector — see `resolve-channel-assets.ts`. */
  listMessengerPages(workspaceId: string) {
    return integrationMessengerRepository.listByWorkspaceId(workspaceId)
  }

  /** Starts a brand-new draft: resolves assets, persists the operation record BEFORE the first Graph POST, then runs the create chain. */
  async createDraft(
    input: CreateMessagingAdDraftInput,
  ): Promise<MessagingAdOperationModel> {
    const assets = await resolveMessagingAdChannelAssets({
      workspaceId: input.workspaceId,
      channel: input.channel,
      integrationId: input.integrationId,
      whatsappPageIntegrationId: input.whatsappPageIntegrationId,
    })

    assertAdAccountReady(
      await readFreshAdAccountDetails(
        {
          workspaceId: input.workspaceId,
          channel: input.channel,
          integrationId: input.integrationId,
        },
        input.adAccountId,
      ),
    )

    const operationId = createId()
    const record = await messagingAdOperationRepository.create({
      id: operationId,
      workspaceId: input.workspaceId,
      channel: input.channel,
      ...perChannelIntegrationIdsOrNull(input.channel, input.integrationId),
      adAccountId: input.adAccountId,
      name: input.name,
      input: toOperationInput(input),
      createdBy: input.createdBy,
    })

    const ctx = await buildMessagingAdsContext({
      workspaceId: input.workspaceId,
      channel: input.channel,
      integrationId: input.integrationId,
    })
    // Rethrow raw: the oRPC error boundary maps SdkException/FacebookAdsException
    // to the provider's public message centrally (apps/builder/src/orpc.ts).
    return await withTokenInvalidation(ctx, async () => {
      const result = await this.runCreateSteps(record, ctx, assets)
      await invalidateMessagingAdsCache(messagingAdsScope(input))
      return result
    })
  }

  /** Resumes a partially-created draft using the SAME operationId — `ensureX` skips any step whose Meta id is already persisted on the record, so a resume never re-creates an already-created object. */
  async retryDraft(input: {
    workspaceId: string
    operationId: string
  }): Promise<MessagingAdOperationModel> {
    const record = await this.getOrFail(input)
    if (record.kind === "partnership") {
      return await partnershipAdService.retry(record)
    }
    // Resolve everything read-only (assets, Graph context) FIRST — a failure
    // here must leave the op in `failed` so it stays retryable. Only once those
    // succeed do we atomically claim the op (CAS failed -> pending) right
    // before any Graph create, so two concurrent retries of the same operation
    // can't both create a duplicate campaign/ad-set/ad tree.
    const channel = this.channelOf(record)
    const integrationId = this.integrationIdForChannel(record)
    const assets = await resolveMessagingAdChannelAssets({
      workspaceId: record.workspaceId,
      channel,
      integrationId,
      // The Page that backs the CTWA `promoted_object` is snapshotted in the
      // operation `input` at create time, so a WhatsApp retry re-resolves the
      // exact same assets without a full wizard resubmission.
      whatsappPageIntegrationId:
        messagingInputOf(record).whatsappPageIntegrationId,
    })
    const ctx = await buildMessagingAdsContext({
      workspaceId: record.workspaceId,
      channel,
      integrationId,
    })

    assertAdAccountReady(
      await readFreshAdAccountDetails(
        { workspaceId: record.workspaceId, channel, integrationId },
        record.adAccountId,
      ),
    )
    const claimed = await claimForRetryOrThrow({
      id: input.operationId,
      workspaceId: input.workspaceId,
    })
    return await withTokenInvalidation(ctx, async () => {
      const result = await this.runCreateSteps(claimed, ctx, assets)
      // A resumed create can produce a NEW metaAdId, so a previously-cached
      // effective-status batch (keyed by the OLD ad-id set) must not keep
      // serving after this operation joins the list.
      await invalidateMessagingAdsCache(
        messagingAdsScope({
          workspaceId: record.workspaceId,
          channel,
          integrationId,
        }),
      )
      return result
    })
  }

  /**
   * Drizzle's `pgEnum` column type is plain `string` in this codebase's
   * convention (the `.options as [string, ...string[]]` cast used when
   * building every `pgEnum` — see `schema/messaging-ad-operation.ts` — widens
   * away literal inference). The check constraint on `MessagingAdOperation`
   * guarantees the stored value is always one of the three channels, so this
   * narrowing cast is safe.
   */
  private channelOf(record: MessagingAdOperationModel): MessagingAdChannel {
    return record.channel as MessagingAdChannel
  }

  private integrationIdForChannel(record: MessagingAdOperationModel): string {
    const id =
      record.integrationWhatsappId ??
      record.integrationMessengerId ??
      record.integrationInstagramId
    if (!id) {
      throw new Error(
        `MessagingAdOperation ${record.id} has no integration id set for channel ${record.channel}`,
      )
    }
    return id
  }

  private async runCreateSteps(
    initial: MessagingAdOperationModel,
    ctx: FacebookAdsContext,
    assets: MessagingAdChannelAssets,
  ): Promise<MessagingAdOperationModel> {
    let record = initial
    const config = messagingAdConfigByChannel[this.channelOf(record)]

    try {
      // Bounded preflight BEFORE any Graph POST (`ensureCampaign` is the
      // first one) — for a stored-image draft, re-verify ownership + size +
      // content on EVERY call (first create AND every retry) so a
      // forged/deleted/oversized object never creates an orphan
      // campaign/ad-set, and a retry always re-derives fresh bytes (the
      // image_hash itself is never persisted).
      const { media } = messagingInputOf(record).creative
      const resolvedImage = isStoredImageMedia(media)
        ? await resolveStoredImageBytes({
            workspaceId: record.workspaceId,
            media,
          })
        : undefined
      record = await ensureCampaign(
        record,
        ctx,
        messagingInputOf(record).campaign,
      )
      record = await this.ensureAdSet(record, ctx, config, assets)
      record = await this.ensureAdCreative(
        record,
        ctx,
        config,
        assets,
        resolvedImage,
      )
      record = await ensureAd(record, ctx)
      return record
    } catch (error) {
      reportMetaAdsCapability("createMessagingAd", error)
      // Mark `failed` on a failure at ANY step (not only `pending`): the
      // resume path reconciles purely from the persisted `metaCampaignId`/
      // `metaAdSetId`/... ids, so `failed` never loses progress, and the list
      // view only offers Retry for `failed` — leaving `campaignCreated`/
      // `adSetCreated` intact would strand a partial op as "Creating…" forever.
      await messagingAdOperationRepository.updateCreateProgress({
        id: record.id,
        workspaceId: record.workspaceId,
        createState: "failed",
        lastError: toPublicErrorMessage(error, GENERIC_ERROR),
      })
      throw error
    }
  }

  private async ensureAdSet(
    record: MessagingAdOperationModel,
    ctx: FacebookAdsContext,
    config: (typeof messagingAdConfigByChannel)[MessagingAdChannel],
    assets: MessagingAdChannelAssets,
  ): Promise<MessagingAdOperationModel> {
    if (record.metaAdSetId) {
      return record
    }
    if (!record.metaCampaignId) {
      throw new Error("ensureAdSet called before the campaign was created")
    }
    const input = messagingInputOf(record)
    const adSet: MetaAdSet =
      await facebookAdsIntegration.runAction<"createMessagingAdSet">(
        "createMessagingAdSet",
        {
          ctx,
          props: {
            adAccountId: record.adAccountId,
            campaignId: record.metaCampaignId,
            name: record.name,
            dailyBudgetMinorUnits: input.adSet.dailyBudgetMinorUnits,
            destinationType: config.destinationType,
            promotedObject: buildPromotedObject(this.channelOf(record), {
              pageId: assets.pageId,
              whatsappPhoneNumber: assets.whatsappPhoneNumber,
            }),
            targeting: mapTargeting(
              input.adSet.targeting,
              input.campaign.specialAdCategories as SpecialAdCategory[],
            ),
            startTime: input.adSet.startTime,
            endTime: input.adSet.endTime,
          },
        },
      )
    const updated = await messagingAdOperationRepository.updateCreateProgress({
      id: record.id,
      workspaceId: record.workspaceId,
      createState: "adSetCreated",
      metaAdSetId: adSet.id,
    })
    return (
      updated ?? {
        ...record,
        metaAdSetId: adSet.id,
        createState: "adSetCreated",
      }
    )
  }

  private async ensureAdCreative(
    record: MessagingAdOperationModel,
    ctx: FacebookAdsContext,
    config: (typeof messagingAdConfigByChannel)[MessagingAdChannel],
    assets: MessagingAdChannelAssets,
    resolvedImage: ResolvedStoredImage | undefined,
  ): Promise<MessagingAdOperationModel> {
    if (record.metaAdCreativeId) {
      return record
    }
    const { media, welcomeMessage } = messagingInputOf(record).creative
    const resolvedImageHash = await this.resolveImageHash(
      record,
      ctx,
      media,
      resolvedImage,
    )
    const creative =
      await facebookAdsIntegration.runAction<"createMessagingAdCreative">(
        "createMessagingAdCreative",
        {
          ctx,
          props: {
            adAccountId: record.adAccountId,
            name: record.name,
            pageId: assets.pageId,
            instagramActorId: config.needsInstagramActor
              ? assets.instagramActorId
              : undefined,
            media: mapCreativeMedia(media, resolvedImageHash),
            pageWelcomeMessage: mapWelcomeMessage(welcomeMessage),
            callToAction: {
              type: config.ctaType,
              value: { app_destination: config.ctaAppDestination },
            },
          },
        },
      )
    const updated = await messagingAdOperationRepository.updateCreateProgress({
      id: record.id,
      workspaceId: record.workspaceId,
      createState: "creativeCreated",
      metaAdCreativeId: creative.id,
    })
    return (
      updated ?? {
        ...record,
        metaAdCreativeId: creative.id,
        createState: "creativeCreated",
      }
    )
  }

  /**
   * Stored-image creatives never persist an `image_hash` — it is derived
   * fresh at create time via the integration action (never the low-level
   * `apis/adimages.ts` directly, so the Graph auth boundary stays with
   * `runAction`). Legacy `imageHash` drafts and the video branch need no
   * Meta upload here.
   */
  private async resolveImageHash(
    record: MessagingAdOperationModel,
    ctx: FacebookAdsContext,
    media: MessagingAdCreativeMediaInput,
    resolvedImage: ResolvedStoredImage | undefined,
  ): Promise<string | undefined> {
    if (media.kind !== "image" || !isStoredImageMedia(media)) {
      return
    }
    if (!resolvedImage) {
      // `runCreateSteps` always preflights a stored-image draft before
      // calling `ensureAdCreative` — unreachable in practice.
      throw new Error(
        "ensureAdCreative: stored-image media missing preflight bytes",
      )
    }
    const { imageHash } =
      await facebookAdsIntegration.runAction<"uploadMessagingAdImage">(
        "uploadMessagingAdImage",
        {
          ctx,
          props: {
            adAccountId: record.adAccountId,
            fileName: resolvedImage.fileName,
            mimeType: resolvedImage.mimeType,
            bytes: resolvedImage.bytes,
          },
        },
      )
    return imageHash
  }

  private async getOrFail(input: {
    workspaceId: string
    operationId: string
  }): Promise<MessagingAdOperationModel> {
    const record = await messagingAdOperationRepository.findByIdForWorkspace({
      id: input.operationId,
      workspaceId: input.workspaceId,
    })
    if (!record) {
      throw notFoundException("Messaging ad operation not found")
    }
    return record
  }

  /**
   * Publish turns ads on, so a workspace whose approval policy covers money
   * changes refuses it before anything is judged or sent: the turn-on goes
   * through `ads.updateEntityStatus`, which can be staged for a second person.
   * A policy that cannot be read refuses too (fail closed).
   */
  private async assertPublishNeedsNoApproval(
    record: MessagingAdOperationModel,
  ): Promise<void> {
    const refusal = await approvalGate({
      workspaceId: record.workspaceId,
      category: "money",
    })
    if (refusal === null) {
      return
    }
    throw new ChatbotXException(
      refusal === "approvalRequired"
        ? "Turning ads on needs a second person's approval in this workspace, so the ad was not published. Turn its campaign, ad set and ad on from the Campaigns tab (ads.updateEntityStatus) to send it for approval."
        : SPEND_GUARD_MESSAGES.providerUnavailable,
      refusal,
      409,
    )
  }

  /**
   * Publish is a spend path: the ad set's daily budget is judged by the same
   * guard as every other turn-on, before anything is activated. Nothing is
   * sent when it refuses.
   */
  private async assertPublishWithinSpendGuard(
    record: MessagingAdOperationModel,
    confirmSpend: boolean,
  ): Promise<Extract<ActivationGuard, { kind: "proceed" }>> {
    const dailyBudget = (record.input ?? record.partnershipInput)?.adSet
      .dailyBudgetMinorUnits
    if (
      dailyBudget === undefined ||
      !record.metaAdSetId ||
      !record.metaCampaignId
    ) {
      throw new ChatbotXException(
        "The ad's budget is unknown, so it cannot be checked against the spend limits",
        "messagingAdNotPublishable",
        409,
      )
    }
    const guard = await guardPublish({
      workspaceId: record.workspaceId,
      adAccountKey: record.adAccountId,
      campaignId: record.metaCampaignId,
      adSetId: record.metaAdSetId,
      dailyMinor: BigInt(dailyBudget),
      confirmSpend,
    })
    if (guard.kind === "proceed") {
      return guard
    }
    throw new ChatbotXException(
      SPEND_GUARD_MESSAGES[guard.code] ??
        SPEND_GUARD_MESSAGES.providerUnavailable,
      guard.code,
      409,
    )
  }

  /**
   * Publish (CORRECTED per plan): activates campaign -> ad set -> ad IN
   * ORDER — a paused campaign or ad set blocks delivery even if the ad
   * itself is ACTIVE. Compensates (reverts already-activated levels back to
   * PAUSED) if a later activation fails, so nothing is left half-live.
   */
  async publish(input: {
    workspaceId: string
    operationId: string
    /** Set only after a person confirmed the spend warning (see `guardPublish`). */
    confirmSpend?: boolean
  }): Promise<MessagingAdOperationModel> {
    const record = await this.getOrFail(input)
    if (!(record.metaCampaignId && record.metaAdSetId && record.metaAdId)) {
      throw new ChatbotXException(
        "Cannot publish before campaign/ad set/ad have all been created",
        "messagingAdNotPublishable",
        409,
      )
    }
    await this.assertPublishNeedsNoApproval(record)
    const spendGuard = await this.assertPublishWithinSpendGuard(
      record,
      input.confirmSpend === true,
    )
    const channel = this.channelOf(record)
    const integrationId = this.integrationIdForChannel(record)
    const identity = { workspaceId: record.workspaceId, channel, integrationId }
    let ctx: Awaited<ReturnType<typeof buildMessagingAdsContext>>
    try {
      ctx = await buildMessagingAdsContext(identity)
      await messagingAdOperationRepository.updatePublishState({
        id: record.id,
        workspaceId: record.workspaceId,
        publishState: "publishing",
      })
    } catch (error) {
      // Nothing was sent: the money the guard counted for this publish goes back.
      await releaseActivation({
        workspaceId: record.workspaceId,
        guard: spendGuard,
      })
      throw error
    }

    // Taken before the first switch: the fence of the inventory write below.
    const switchedAt = new Date()
    // Any compensation (revert-to-PAUSED) failure means an upper level may
    // still be ACTIVE and spending — record it in `cleanupError` so it is
    // observable, never silently swallowed.
    const compensationErrors: string[] = []
    try {
      await this.setStatus(ctx, "campaign", record.metaCampaignId, "active")
      try {
        await this.setStatus(ctx, "adSet", record.metaAdSetId, "active")
      } catch (error) {
        await this.safeSetStatus(
          ctx,
          "campaign",
          record.metaCampaignId,
          "paused",
          compensationErrors,
        )
        throw error
      }
      try {
        await this.setStatus(ctx, "ad", record.metaAdId, "active")
      } catch (error) {
        await this.safeSetStatus(
          ctx,
          "adSet",
          record.metaAdSetId,
          "paused",
          compensationErrors,
        )
        await this.safeSetStatus(
          ctx,
          "campaign",
          record.metaCampaignId,
          "paused",
          compensationErrors,
        )
        throw error
      }
    } catch (error) {
      if (compensationErrors.length) {
        await messagingAdOperationRepository.setCleanupError({
          id: record.id,
          workspaceId: record.workspaceId,
          cleanupError: compensationErrors.join("; "),
        })
      }
      const updated = await messagingAdOperationRepository.updatePublishState({
        id: record.id,
        workspaceId: record.workspaceId,
        publishState: "publishFailed",
        lastError: toPublicErrorMessage(error, GENERIC_ERROR),
      })
      await invalidateMessagingAdsCache(messagingAdsScope(identity))
      return updated ?? record
    }

    // Later raises of these objects see that they are on (the network said so: every level answered).
    const adAccountKey = DIGITS_ONLY.test(record.adAccountId)
      ? `act_${record.adAccountId}`
      : record.adAccountId
    for (const [level, objectKey] of [
      ["campaign", record.metaCampaignId],
      ["adSet", record.metaAdSetId],
      ["ad", record.metaAdId],
    ] as const) {
      await recordStatusInInventory({
        workspaceId: record.workspaceId,
        network: "meta",
        level,
        objects: [
          {
            adAccountKey,
            objectKey,
            configuredStatus: "ACTIVE",
            effectiveStatus: null,
            observedAt: switchedAt,
          },
        ],
      })
    }
    // Publish fully succeeded: clear any stale compensation warning left by an
    // earlier failed attempt so consumers don't keep seeing an obsolete
    // "a level may still be active" cleanupError.
    if (record.cleanupError) {
      await messagingAdOperationRepository.setCleanupError({
        id: record.id,
        workspaceId: record.workspaceId,
        cleanupError: null,
      })
    }
    const updated = await messagingAdOperationRepository.updatePublishState({
      id: record.id,
      workspaceId: record.workspaceId,
      publishState: "published",
    })
    await invalidateMessagingAdsCache(messagingAdsScope(identity))
    return updated ?? record
  }

  /** One-click stop-all delivery — best-effort pauses ad, ad set, and campaign. */
  async pause(input: {
    workspaceId: string
    operationId: string
  }): Promise<MessagingAdOperationModel> {
    const record = await this.getOrFail(input)
    const channel = this.channelOf(record)
    const integrationId = this.integrationIdForChannel(record)
    const identity = { workspaceId: record.workspaceId, channel, integrationId }
    const ctx = await buildMessagingAdsContext(identity)

    await messagingAdOperationRepository.updatePublishState({
      id: record.id,
      workspaceId: record.workspaceId,
      publishState: "pausing",
    })

    const errors: string[] = []
    if (record.metaAdId) {
      await this.safeSetStatus(ctx, "ad", record.metaAdId, "paused", errors)
    }
    if (record.metaAdSetId) {
      await this.safeSetStatus(
        ctx,
        "adSet",
        record.metaAdSetId,
        "paused",
        errors,
      )
    }
    if (record.metaCampaignId) {
      await this.safeSetStatus(
        ctx,
        "campaign",
        record.metaCampaignId,
        "paused",
        errors,
      )
    }

    // A failed pause can leave a level still delivering — record it in
    // cleanupError (observable) the same way delete/publish compensation does,
    // and clear it when every level paused cleanly. Best-effort: a failed
    // cleanupError write must never block the terminal "paused" transition.
    try {
      await messagingAdOperationRepository.setCleanupError({
        id: record.id,
        workspaceId: record.workspaceId,
        cleanupError: errors.length ? errors.join("; ") : null,
      })
    } catch {
      // swallow — the publishState write below is the source of truth
    }
    const updated = await messagingAdOperationRepository.updatePublishState({
      id: record.id,
      workspaceId: record.workspaceId,
      publishState: "paused",
      lastError: errors.length ? errors.join("; ") : null,
    })
    await invalidateMessagingAdsCache(messagingAdsScope(identity))
    return updated ?? record
  }

  /** Best-effort delete/archive, scoped to this ChatbotX-created campaign — async on Meta's side, observable via `cleanupError`. */
  async deleteOperation(input: {
    workspaceId: string
    operationId: string
  }): Promise<MessagingAdOperationModel> {
    const record = await this.getOrFail(input)
    const channel = this.channelOf(record)
    const integrationId = this.integrationIdForChannel(record)
    const identity = { workspaceId: record.workspaceId, channel, integrationId }
    const ctx = await buildMessagingAdsContext(identity)

    await messagingAdOperationRepository.updatePublishState({
      id: record.id,
      workspaceId: record.workspaceId,
      publishState: "deleting",
      // Keeps why the create or publish failed; delete errors go to cleanupError.
      lastError: record.lastError,
    })

    const errors: string[] = []
    if (record.metaAdId) {
      await this.safeSetStatus(ctx, "ad", record.metaAdId, "deleted", errors)
    }
    if (record.metaAdSetId) {
      await this.safeSetStatus(
        ctx,
        "adSet",
        record.metaAdSetId,
        "deleted",
        errors,
      )
    }
    if (record.metaCampaignId) {
      await this.safeSetStatus(
        ctx,
        "campaign",
        record.metaCampaignId,
        "deleted",
        errors,
      )
    }

    // Best-effort release of the stored creative image (mirrors the
    // Meta-archive best-effort pattern above, surfaced via the same
    // `cleanupError`) — retained until now so a retry could still re-derive
    // the image_hash from it.
    const media = record.input?.creative.media
    if (media && isStoredImageMedia(media)) {
      try {
        await uploader.deleteObject(media.imageKey)
      } catch (error) {
        errors.push(
          `image(${media.imageKey}): ${toPublicErrorMessage(error, "Could not delete the stored creative image.")}`,
        )
      }
    }

    await messagingAdOperationRepository.setCleanupError({
      id: record.id,
      workspaceId: record.workspaceId,
      cleanupError: errors.length ? errors.join("; ") : null,
    })
    const updated = await messagingAdOperationRepository.updatePublishState({
      id: record.id,
      workspaceId: record.workspaceId,
      publishState: errors.length ? "deleting" : "deleted",
      lastError: record.lastError,
    })
    await invalidateMessagingAdsCache(messagingAdsScope(identity))
    return updated ?? record
  }

  /**
   * List with Meta's live `effective_status` — never the DB's configured
   * status (out/plan "list shows Meta's effective_status"). Reports the AD's
   * effective_status (which already rolls up parent campaign/ad-set pausing AND
   * surfaces ad-level rejection/pending-review) rather than the campaign's, so
   * a rejected ad is never shown as ACTIVE. `channel` + `integrationId` are
   * REQUIRED (v3 correction #5) — every integration's Ads box shows only its
   * own ads, never another integration's in the same workspace.
   */
  async list(input: {
    workspaceId: string
    channel: MessagingAdChannel
    integrationId: string
    /** Box "Refresh" → bypass the SWR cache and re-read Meta's live effective_status now. */
    forceRefresh?: boolean
  }): Promise<
    (MessagingAdOperationModel & { effectiveStatus: string | null })[]
  > {
    const rows = await messagingAdOperationRepository.listByWorkspaceId({
      workspaceId: input.workspaceId,
      channel: input.channel,
      ...perChannelIntegrationIdsOrNull(input.channel, input.integrationId),
    })
    // Meta's id-list read is scoped to one ad account, so group the ad ids by
    // the account each operation was created in (one read per account).
    const operationsByAccount = Map.groupBy(
      rows.filter((row) => row.metaAdId),
      (row) => row.adAccountId,
    )
    if (operationsByAccount.size === 0) {
      return rows.map((row) => ({ ...row, effectiveStatus: null }))
    }

    try {
      const adLists = await Promise.all(
        [...operationsByAccount].map(([adAccountId, operations]) =>
          listCachedMessagingAdsEffectiveStatus({
            workspaceId: input.workspaceId,
            channel: input.channel,
            integrationId: input.integrationId,
            adAccountId,
            adIds: operations.flatMap((operation) => operation.metaAdId ?? []),
            forceRefresh: input.forceRefresh,
          }),
        ),
      )
      const byId = new Map(adLists.flat().map((ad) => [ad.id, ad]))
      return rows.map((row) => ({
        ...row,
        effectiveStatus: row.metaAdId
          ? (byId.get(row.metaAdId)?.effective_status ?? null)
          : null,
      }))
    } catch {
      // The cached read (`listCachedMessagingAdsEffectiveStatus`) already flags
      // the connection invalid on a Graph 190 via its own `withTokenInvalidation`
      // wrapper, so this catch must NOT re-mark it (that double-wrote the row) —
      // it just degrades the list to "status unknown".
      return rows.map((row) => ({ ...row, effectiveStatus: null }))
    }
  }

  /**
   * Ads Insights for the box's separate performance panel — the ONLY path the
   * insights endpoint may take. Ownership is enforced HERE, not trusted from
   * the caller: the requested `adIds`/`adAccountId` are intersected with THIS
   * workspace's own `MessagingAdOperation` rows for `(channel, integrationId,
   * adAccountId)` before any Graph read, so a workspace member can never read
   * insights for an arbitrary ad merely reachable by the stored Meta token
   * (the feature's "only ads it created" scope). Returns `[]` — never a Graph
   * call — when nothing in the request belongs to the workspace.
   */
  async listInsights(input: {
    workspaceId: string
    channel: MessagingAdChannel
    integrationId: string
    adAccountId: string
    adIds: string[]
    datePreset?: string
    forceRefresh?: boolean
  }): Promise<MessagingAdInsight[]> {
    const rows = await messagingAdOperationRepository.listByWorkspaceId({
      workspaceId: input.workspaceId,
      channel: input.channel,
      ...perChannelIntegrationIdsOrNull(input.channel, input.integrationId),
    })
    const ownedAdIds = new Set(
      rows
        .filter(
          (row): row is MessagingAdOperationModel & { metaAdId: string } =>
            row.adAccountId === input.adAccountId && Boolean(row.metaAdId),
        )
        .map((row) => row.metaAdId),
    )
    const scopedAdIds = input.adIds.filter((id) => ownedAdIds.has(id))
    if (scopedAdIds.length === 0) {
      return []
    }
    return listCachedMessagingAdsInsights({
      workspaceId: input.workspaceId,
      channel: input.channel,
      integrationId: input.integrationId,
      adAccountId: input.adAccountId,
      adIds: scopedAdIds,
      datePreset: input.datePreset,
      forceRefresh: input.forceRefresh,
    })
  }

  /**
   * Single Graph-mutation chokepoint for campaign/ad-set/ad status changes —
   * `publish`/`pause`/`deleteOperation` (directly or via `safeSetStatus`) all
   * funnel through here, so the Graph-190 (expired/invalidated token) check
   * (v3 correction #9) only needs to live in ONE place to cover every
   * mutation path.
   */
  private async setStatus(
    ctx: FacebookAdsContext,
    level: "campaign" | "adSet" | "ad",
    id: string,
    state: "active" | "paused" | "deleted",
  ): Promise<void> {
    const status = META_STATUS[state]
    try {
      await withTokenInvalidation(ctx, async () => {
        if (level === "campaign") {
          await facebookAdsIntegration.runAction<"updateMessagingCampaignStatus">(
            "updateMessagingCampaignStatus",
            { ctx, props: { campaignId: id, status } },
          )
          return
        }
        if (level === "adSet") {
          await facebookAdsIntegration.runAction<"updateMessagingAdSetStatus">(
            "updateMessagingAdSetStatus",
            { ctx, props: { adSetId: id, status } },
          )
          return
        }
        await facebookAdsIntegration.runAction<"updateMessagingAdStatus">(
          "updateMessagingAdStatus",
          { ctx, props: { adId: id, status } },
        )
      })
    } catch (error) {
      reportMetaAdsCapability("setMessagingAdStatus", error)
      throw error
    }
  }

  private async safeSetStatus(
    ctx: FacebookAdsContext,
    level: "campaign" | "adSet" | "ad",
    id: string,
    state: "active" | "paused" | "deleted",
    errors?: string[],
  ): Promise<void> {
    try {
      await this.setStatus(ctx, level, id, state)
    } catch (error) {
      errors?.push(
        `${level}(${id}): ${toPublicErrorMessage(error, GENERIC_ERROR)}`,
      )
    }
  }
}

export const messagingAdCampaignService = new MessagingAdCampaignService()
