import type {
  MessagingAdCampaignInput,
  MessagingAdOperationInput,
  PartnershipAdInput,
} from "@chatbotx.io/database/partials"
import { messagingAdOperationRepository } from "@chatbotx.io/database/repositories"
import type { MessagingAdOperationModel } from "@chatbotx.io/database/types"
import {
  type AdAccountDetails,
  integration as facebookAdsIntegration,
  metaMajorToMinor,
  PARTNERSHIP_ADS_SCOPES,
  type PartnershipContent,
  type PartnershipContentPage,
  type SpecialAdCategory,
} from "@chatbotx.io/integration-facebook-ads"
import { withCache } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { throwIfMetaReconnectRequired } from "../ads-capability/capability"
import { isSameJsonValue } from "../audit/diff"
import {
  adsReconnectRequiredException,
  ChatbotXException,
  toPublicErrorMessage,
} from "../errors"
import {
  type FacebookAdsContext,
  withTokenInvalidation,
} from "../integration-facebook-ads/graph-reads"
import { logger } from "../logger"
import {
  buildMessagingAdsContext,
  getCachedMessagingAdAccountDetails,
  invalidateMessagingAdsCache,
} from "../messaging-ads-connection"
import { messagingAdsScope } from "../messaging-ads-connection/scope"
import {
  assertAdAccountReady,
  claimForRetryOrThrow,
  ensureAd,
  ensureCampaign,
  persistedRecord,
  readFreshAdAccountDetails,
} from "./create-steps"
import { mapTargeting } from "./mappers"
import {
  type InstagramAdChannelAssets,
  resolveInstagramAdAssets,
} from "./resolve-channel-assets"

/** The owning business of an ad account rarely changes; a short TTL bounds a stale answer. */
const BUSINESS_CACHE_TTL_SECONDS = 300

const GENERIC_ERROR = "Could not create the ad. Please try again."

export type ListPartnershipContentRequest = {
  workspaceId: string
  /** The Instagram channel integration whose professional account is the brand. */
  integrationId: string
  adAccountId: string
  limit: number
  after?: string
  /** Direct lookup by post link (max 50); never with `after`. */
  permalinks?: string[]
  /** Direct lookup by partnership ad code (max 50); never with `after`. */
  adCodes?: string[]
}

/** The ad set a caller sends: the budget is either Meta minor units or an amount in the ad account's currency. */
export type PartnershipAdSetRequest = Omit<
  MessagingAdOperationInput["adSet"],
  "dailyBudgetMinorUnits"
> & {
  dailyBudgetMinorUnits?: number
  /** Decimal string in the ad account's currency (`"50000"` VND, `"10.5"` USD). Wins over `dailyBudgetMinorUnits` when both are sent. */
  dailyBudgetAmount?: string
}

export type CreatePartnershipAdDraftInput = {
  workspaceId: string
  /** The caller's idempotency key: a second create with the same key and request returns that operation instead of creating another ad tree. */
  idempotencyKey?: string
  integrationId: string
  adAccountId: string
  name: string
  /** `contentId` of a post returned by `listContent`. */
  contentId: string
  campaign: MessagingAdCampaignInput
  adSet: PartnershipAdSetRequest
  createdBy?: string
}

/** The request with its budget settled in Meta minor units, the form that is stored and compared. */
type ResolvedPartnershipAdDraftInput = Omit<
  CreatePartnershipAdDraftInput,
  "adSet"
> & { adSet: MessagingAdOperationInput["adSet"] }

function partnershipInputOf(
  record: MessagingAdOperationModel,
): PartnershipAdInput {
  if (!record.partnershipInput) {
    throw new Error(`MessagingAdOperation ${record.id} is not a partnership ad`)
  }
  return record.partnershipInput
}

/**
 * Asks for a reconnect when the token lacks a partnership permission, before
 * Meta's Content Discovery API answers with an error nobody can classify. A
 * failed permissions read never blocks: the content call decides then.
 */
async function assertPartnershipPermissions(
  ctx: FacebookAdsContext,
): Promise<void> {
  let granted: string[]
  try {
    granted = await facebookAdsIntegration.runAction("listGrantedPermissions", {
      ctx,
    })
  } catch {
    // The reading itself is logged where it fails.
    logger.warn(
      "Could not read the granted permissions of the ads connection; continuing",
    )
    return
  }
  if (PARTNERSHIP_ADS_SCOPES.some((scope) => !granted.includes(scope))) {
    throw adsReconnectRequiredException("meta")
  }
}

/**
 * Reads the posts the brand can promote. Meta needs the Business Manager that
 * owns the ad account (the Content Discovery API is addressed by business id).
 */
async function readContent(
  ctx: FacebookAdsContext,
  assets: InstagramAdChannelAssets,
  identityKey: string,
  input: {
    adAccountId: string
    limit: number
    after?: string
    contentIds?: string[]
    permalinks?: string[]
    adCodes?: string[]
  },
): Promise<PartnershipContentPage> {
  await assertPartnershipPermissions(ctx)
  const businessId = await withCache(
    `fb-ads:partnership-business:${identityKey}:${input.adAccountId}`,
    () =>
      facebookAdsIntegration.runAction<"getAdAccountBusinessId">(
        "getAdAccountBusinessId",
        { ctx, props: { adAccountId: input.adAccountId } },
      ),
    { ttl: BUSINESS_CACHE_TTL_SECONDS },
  )
  if (!businessId) {
    throw new ChatbotXException(
      "This ad account is not owned by a Meta Business Manager, which creator posts need. Pick an ad account of your business.",
      "partnershipBusinessMissing",
      422,
    )
  }
  return await facebookAdsIntegration.runAction<"listPartnershipContent">(
    "listPartnershipContent",
    {
      ctx,
      props: {
        businessId,
        igUserId: assets.instagramActorId,
        pageId: assets.pageId,
        limit: input.limit,
        after: input.after,
        contentIds: input.contentIds,
        permalinks: input.permalinks,
        adCodes: input.adCodes,
      },
    },
  )
}

const identityOf = (input: { workspaceId: string; integrationId: string }) =>
  ({
    workspaceId: input.workspaceId,
    channel: "instagram",
    integrationId: input.integrationId,
  }) as const

/** `workspaceId:integrationId`: the connection whose token the cached business-id reads belong to. */
const identityKeyOf = (input: { workspaceId: string; integrationId: string }) =>
  `${input.workspaceId}:${input.integrationId}`

class PartnershipAdService {
  /** One page of the creator posts the Instagram channel's account can promote. */
  async listContent(
    input: ListPartnershipContentRequest,
  ): Promise<PartnershipContentPage> {
    const identity = identityOf(input)
    const assets = await resolveInstagramAdAssets(input)
    const ctx = await buildMessagingAdsContext(identity)
    try {
      return await withTokenInvalidation(ctx, () =>
        readContent(ctx, assets, identityKeyOf(input), input),
      )
    } catch (error) {
      throwIfMetaReconnectRequired("listPartnershipContent", error)
      throw error
    }
  }

  /**
   * Starts a creator partnership ad draft (campaign -> ad set -> creative ->
   * ad, all PAUSED). The post is looked up on Meta by id first, so the client
   * can only pick a post Meta says the brand can use. Without the creator's
   * permission Meta keeps the ad in pending delivery, which is not an error here.
   *
   * A repeated call with the same `idempotencyKey` and the same request never
   * creates a second ad tree: it returns that operation, resuming it first
   * when its creation failed. The same key with another request is refused.
   */
  async createDraft(
    input: CreatePartnershipAdDraftInput,
  ): Promise<MessagingAdOperationModel> {
    const identity = identityOf(input)
    const assets = await resolveInstagramAdAssets(input)
    const ctx = await buildMessagingAdsContext(identity)
    // The budget's currency comes from the cached details (a replay of a done
    // ad must not need Meta); readiness reads fresh, once, shared with resume.
    let freshDetails: Promise<AdAccountDetails> | undefined
    const readFreshDetails = () => {
      freshDetails ??= readFreshAdAccountDetails(identity, input.adAccountId)
      return freshDetails
    }
    const resolved = await resolveBudget(input)
    const partnershipInput = toPartnershipInput(resolved)

    // The Meta failure is turned into a reconnect request only after
    // `withTokenInvalidation` has seen it, so an invalid token still marks the
    // connection invalid.
    try {
      return await withTokenInvalidation(ctx, async () => {
        const previous = input.idempotencyKey
          ? await messagingAdOperationRepository.findByIdempotencyKey({
              workspaceId: input.workspaceId,
              idempotencyKey: input.idempotencyKey,
            })
          : null
        if (previous && isDeletedOperation(previous)) {
          // The seller deleted that ad: its Meta objects are gone, so resuming
          // it fails (#100/1487861 "Deleted ad sets may only contain deleted
          // ads"). Free the key and create a new ad for the same draft.
          await messagingAdOperationRepository.releaseDeletedIdempotencyKey(
            previous,
          )
        } else if (previous) {
          return await this.resumeExisting(
            previous,
            resolved,
            ctx,
            assets,
            readFreshDetails,
          )
        }
        const page = await readContent(ctx, assets, identityKeyOf(input), {
          adAccountId: input.adAccountId,
          limit: 1,
          contentIds: [input.contentId],
        })
        assertAdvertisable(page.items[0])
        assertAdAccountReady(await readFreshDetails())

        const { operation, isNew } =
          await messagingAdOperationRepository.createPartnership({
            id: createId(),
            workspaceId: input.workspaceId,
            integrationInstagramId: input.integrationId,
            adAccountId: input.adAccountId,
            name: input.name,
            partnershipInput,
            idempotencyKey: input.idempotencyKey,
            createdBy: input.createdBy,
          })
        if (!isNew) {
          // Lost a race on the same key.
          return await this.resumeExisting(
            operation,
            resolved,
            ctx,
            assets,
            readFreshDetails,
          )
        }
        return await this.runClaimed(
          operation,
          input.integrationId,
          ctx,
          assets,
        )
      })
    } catch (error) {
      throwIfMetaReconnectRequired("createPartnershipAd", error)
      throw error
    }
  }

  /** The operation a repeated create names: the same ad, resumed when its creation failed, never a second tree. */
  private async resumeExisting(
    existing: MessagingAdOperationModel,
    input: ResolvedPartnershipAdDraftInput,
    ctx: FacebookAdsContext,
    assets: InstagramAdChannelAssets,
    readFreshDetails: () => Promise<AdAccountDetails>,
  ): Promise<MessagingAdOperationModel> {
    if (
      existing.integrationInstagramId !== input.integrationId ||
      existing.name !== input.name ||
      !isSameJsonValue(existing.partnershipInput, toPartnershipInput(input))
    ) {
      throw new ChatbotXException(
        "This idempotency key was used for a different request.",
        "partnershipIdempotencyKeyReused",
        409,
      )
    }
    if (existing.createState === "adCreated") {
      return existing
    }
    // Claims a `failed` row, or an unfinished one whose process died (no write for the lease); a create still progressing is not claimable.
    await assertPartnershipPermissions(ctx)
    assertAdAccountReady(await readFreshDetails())
    const identity = { id: existing.id, workspaceId: existing.workspaceId }
    const claimed = await messagingAdOperationRepository.claimForRetry(identity)
    if (!claimed) {
      // Another call holds the create (or took the retry first): answer the row as it is now, not as the stale snapshot.
      return (
        (await messagingAdOperationRepository.findByIdForWorkspace(identity)) ??
        existing
      )
    }
    return await this.runClaimed(claimed, input.integrationId, ctx, assets)
  }

  /**
   * Resumes a stored partnership draft with the SAME operation id: the Meta
   * objects already persisted are not created again. The assets and the Graph
   * context are resolved read-only first, so a failure there leaves the draft
   * `failed` and retryable; only then is the draft claimed (`failed` -> pending),
   * so two concurrent retries cannot both create an ad tree.
   */
  async retry(
    record: MessagingAdOperationModel,
  ): Promise<MessagingAdOperationModel> {
    const integrationId = record.integrationInstagramId
    if (!integrationId) {
      throw new Error(
        `MessagingAdOperation ${record.id} has no Instagram integration`,
      )
    }
    const identity = identityOf({
      workspaceId: record.workspaceId,
      integrationId,
    })
    const assets = await resolveInstagramAdAssets(identity)
    const ctx = await buildMessagingAdsContext(identity)
    await assertPartnershipPermissions(ctx)
    assertAdAccountReady(
      await readFreshAdAccountDetails(identity, record.adAccountId),
    )
    const claimed = await claimForRetryOrThrow({
      id: record.id,
      workspaceId: record.workspaceId,
    })
    try {
      return await withTokenInvalidation(ctx, () =>
        this.runClaimed(claimed, integrationId, ctx, assets),
      )
    } catch (error) {
      // Outside `withTokenInvalidation`: an invalid token is recorded first.
      throwIfMetaReconnectRequired("createPartnershipAd", error)
      throw error
    }
  }

  /** Runs the create steps of a claimed draft; a resumed create can yield a new Meta ad id, so the cached ad statuses are dropped. */
  private async runClaimed(
    claimed: MessagingAdOperationModel,
    integrationId: string,
    ctx: FacebookAdsContext,
    assets: InstagramAdChannelAssets,
  ): Promise<MessagingAdOperationModel> {
    const result = await runPartnershipCreateSteps(claimed, ctx, assets)
    await invalidateMessagingAdsCache(
      messagingAdsScope(
        identityOf({ workspaceId: claimed.workspaceId, integrationId }),
      ),
    )
    return result
  }
}

/** The stored snapshot of a request, as JSON (no `undefined`), so it compares with what Postgres returns. */
const toPartnershipInput = (
  input: ResolvedPartnershipAdDraftInput,
): PartnershipAdInput =>
  JSON.parse(
    JSON.stringify({
      adAccountId: input.adAccountId,
      contentId: input.contentId,
      campaign: input.campaign,
      adSet: input.adSet,
    }),
  )

/**
 * The one place a budget becomes Meta minor units. An amount typed in the ad
 * account's currency is scaled by that currency's Meta offset (VND 1, USD 100);
 * with only `dailyBudgetMinorUnits` the request is as before.
 */
async function resolveBudget(
  input: CreatePartnershipAdDraftInput,
): Promise<ResolvedPartnershipAdDraftInput> {
  const { dailyBudgetAmount, dailyBudgetMinorUnits, ...adSet } = input.adSet
  if (dailyBudgetAmount === undefined) {
    if (dailyBudgetMinorUnits === undefined) {
      // The request schemas require one of the two.
      throw new Error("A partnership ad needs a daily budget")
    }
    return { ...input, adSet: { ...adSet, dailyBudgetMinorUnits } }
  }
  const { currency } = await getCachedMessagingAdAccountDetails({
    ...identityOf(input),
    adAccountId: input.adAccountId,
  })
  const minor = metaMajorToMinor(dailyBudgetAmount, currency)
  if (!minor) {
    throw new ChatbotXException(
      `${dailyBudgetAmount} is not a valid daily budget in ${currency}.`,
      "partnershipBudgetInvalid",
      422,
    )
  }
  return { ...input, adSet: { ...adSet, dailyBudgetMinorUnits: minor } }
}

function assertAdvertisable(content: PartnershipContent | undefined): void {
  if (content?.isAdReady) {
    return
  }
  throw new ChatbotXException(
    content?.eligibilityErrors.find((error) => error.message)?.message ??
      "This post cannot be used in an ad right now.",
    "partnershipContentNotAdvertisable",
    422,
  )
}

const isDeletedOperation = (operation: MessagingAdOperationModel): boolean =>
  operation.publishState === "deleting" || operation.publishState === "deleted"

/** Resumes a partnership draft from its persisted Meta ids; marks it `failed` (retryable) on any error. */
async function runPartnershipCreateSteps(
  initial: MessagingAdOperationModel,
  ctx: FacebookAdsContext,
  assets: InstagramAdChannelAssets,
): Promise<MessagingAdOperationModel> {
  const input = partnershipInputOf(initial)
  try {
    let record = await ensureCampaign(initial, ctx, input.campaign)
    record = await ensurePartnershipAdSet(record, ctx, input)
    record = await ensurePartnershipCreative(record, ctx, assets, input)
    return await ensureAd(record, ctx)
  } catch (error) {
    await messagingAdOperationRepository.updateCreateProgress({
      id: initial.id,
      workspaceId: initial.workspaceId,
      createState: "failed",
      lastError: toPublicErrorMessage(error, GENERIC_ERROR),
    })
    // The caller turns a Meta permission failure into a reconnect request,
    // outside `withTokenInvalidation` (an invalid token must still be recorded).
    throw error
  }
}

async function ensurePartnershipAdSet(
  record: MessagingAdOperationModel,
  ctx: FacebookAdsContext,
  input: PartnershipAdInput,
): Promise<MessagingAdOperationModel> {
  if (record.metaAdSetId) {
    return record
  }
  if (!record.metaCampaignId) {
    throw new Error("ensurePartnershipAdSet called before the campaign existed")
  }
  const adSet =
    await facebookAdsIntegration.runAction<"createPartnershipAdSet">(
      "createPartnershipAdSet",
      {
        ctx,
        props: {
          adAccountId: record.adAccountId,
          campaignId: record.metaCampaignId,
          name: record.name,
          dailyBudgetMinorUnits: input.adSet.dailyBudgetMinorUnits,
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
  return persistedRecord(updated, record.id)
}

async function ensurePartnershipCreative(
  record: MessagingAdOperationModel,
  ctx: FacebookAdsContext,
  assets: InstagramAdChannelAssets,
  input: PartnershipAdInput,
): Promise<MessagingAdOperationModel> {
  if (record.metaAdCreativeId) {
    return record
  }
  const creative =
    await facebookAdsIntegration.runAction<"createPartnershipAdCreative">(
      "createPartnershipAdCreative",
      {
        ctx,
        props: {
          adAccountId: record.adAccountId,
          name: record.name,
          pageId: assets.pageId,
          instagramId: assets.instagramActorId,
          contentId: input.contentId,
        },
      },
    )
  const updated = await messagingAdOperationRepository.updateCreateProgress({
    id: record.id,
    workspaceId: record.workspaceId,
    createState: "creativeCreated",
    metaAdCreativeId: creative.id,
  })
  return persistedRecord(updated, record.id)
}

export const partnershipAdService = new PartnershipAdService()
