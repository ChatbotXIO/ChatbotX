import type {
  MessagingAdCampaignInput,
  MessagingAdOperationInput,
} from "@chatbotx.io/database/partials"
import { messagingAdOperationRepository } from "@chatbotx.io/database/repositories"
import type { MessagingAdOperationModel } from "@chatbotx.io/database/types"
import {
  integration as facebookAdsIntegration,
  type MetaAd,
  type MetaCampaign,
  type SpecialAdCategory,
} from "@chatbotx.io/integration-facebook-ads"
import { ChatbotXException } from "../errors"
import type { FacebookAdsContext } from "../integration-facebook-ads/graph-reads"

/** The wizard snapshot of a Click-to-Message operation; its absence means the row is not one (a partnership ad). */
export function messagingInputOf(
  record: MessagingAdOperationModel,
): MessagingAdOperationInput {
  if (!record.input) {
    throw new Error(`MessagingAdOperation ${record.id} is not a messaging ad`)
  }
  return record.input
}

/** `updateCreateProgress` answers null only when the row is gone (workspace purge): the create cannot go on, so stop instead of carrying an unsaved copy. */
export function persistedRecord(
  updated: MessagingAdOperationModel | null,
  id: string,
): MessagingAdOperationModel {
  if (!updated) {
    throw new Error(`MessagingAdOperation ${id} was deleted during its create`)
  }
  return updated
}

/** Claims a draft for a retry; a draft that is already being retried or is not retryable is a 409. */
export async function claimForRetryOrThrow(identity: {
  id: string
  workspaceId: string
}): Promise<MessagingAdOperationModel> {
  const claimed = await messagingAdOperationRepository.claimForRetry(identity)
  if (!claimed) {
    throw new ChatbotXException(
      "This ad is already being retried or is not in a retryable state.",
      "messagingAdNotRetryable",
      409,
    )
  }
  return claimed
}

/**
 * The create steps both kinds of draft share. Each skips a step whose Meta id
 * is already persisted on the record, so a resume never re-creates an object.
 */
export async function ensureCampaign(
  record: MessagingAdOperationModel,
  ctx: FacebookAdsContext,
  campaign: MessagingAdCampaignInput,
): Promise<MessagingAdOperationModel> {
  if (record.metaCampaignId) {
    return record
  }
  const created: MetaCampaign =
    await facebookAdsIntegration.runAction<"createMessagingCampaign">(
      "createMessagingCampaign",
      {
        ctx,
        props: {
          adAccountId: record.adAccountId,
          name: record.name,
          specialAdCategories:
            campaign.specialAdCategories as SpecialAdCategory[],
          specialAdCategoryCountry: campaign.specialAdCategoryCountry,
        },
      },
    )
  const updated = await messagingAdOperationRepository.updateCreateProgress({
    id: record.id,
    workspaceId: record.workspaceId,
    createState: "campaignCreated",
    metaCampaignId: created.id,
  })
  return persistedRecord(updated, record.id)
}

export async function ensureAd(
  record: MessagingAdOperationModel,
  ctx: FacebookAdsContext,
): Promise<MessagingAdOperationModel> {
  if (record.metaAdId) {
    return record
  }
  if (!(record.metaAdSetId && record.metaAdCreativeId)) {
    throw new Error("ensureAd called before the ad set/creative were created")
  }
  const ad: MetaAd =
    await facebookAdsIntegration.runAction<"createMessagingAd">(
      "createMessagingAd",
      {
        ctx,
        props: {
          adAccountId: record.adAccountId,
          name: record.name,
          adSetId: record.metaAdSetId,
          creativeId: record.metaAdCreativeId,
        },
      },
    )
  const updated = await messagingAdOperationRepository.updateCreateProgress({
    id: record.id,
    workspaceId: record.workspaceId,
    createState: "adCreated",
    metaAdId: ad.id,
  })
  return persistedRecord(updated, record.id)
}
