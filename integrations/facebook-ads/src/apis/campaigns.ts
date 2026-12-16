import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { facebookAdsGraphClient } from "../lib/http-client"
import {
  CAMPAIGN_BUYING_TYPE_AUCTION,
  MESSAGING_CAMPAIGN_OBJECTIVE,
  META_STATUS,
} from "../messaging-ads/constants"
import type { CreateCampaignInput, MetaCampaign } from "../messaging-ads/types"

/** Meta CREATE endpoints return ONLY `{ id }` — never require name/status here. */
const createResponseSchema = z.object({ id: z.string().trim().min(1) })

/**
 * The value for Meta's REQUIRED `special_ad_categories`. Meta rejects an empty
 * array `[]` on this required field ("(#100) ... is required"), so "no category"
 * is expressed as Meta's documented sentinel `["NONE"]`. When real categories
 * are present the internal "NONE" marker is stripped and only the real ones sent.
 */
function buildSpecialAdCategoriesParam(
  specialAdCategories: string[],
): string[] {
  const real = specialAdCategories.filter((category) => category !== "NONE")
  return real.length > 0 ? real : ["NONE"]
}

/** `POST /act_{adAccount}/campaigns` — always created PAUSED, ABO (no campaign budget). */
export function createCampaign({
  accessToken,
  adAccountId,
  name,
  specialAdCategories,
  specialAdCategoryCountry,
}: CreateCampaignInput): Promise<MetaCampaign> {
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/campaigns`
  const specialAdCategoriesParam =
    buildSpecialAdCategoriesParam(specialAdCategories)

  return rescue(endpoint, async () => {
    // Graph v23 parses special-ad-category arrays from a JSON body for this
    // endpoint. Multipart/form-data makes Meta report the field as missing.
    const response = await facebookAdsGraphClient.postJsonFields<unknown>(
      endpoint,
      {
        access_token: accessToken,
        name,
        objective: MESSAGING_CAMPAIGN_OBJECTIVE,
        buying_type: CAMPAIGN_BUYING_TYPE_AUCTION,
        special_ad_categories: specialAdCategoriesParam,
        ...(specialAdCategoryCountry?.length
          ? { special_ad_category_country: specialAdCategoryCountry }
          : {}),
        // Messaging campaigns use ABO, so Meta v23 requires this explicitly.
        is_adset_budget_sharing_enabled: false,
        status: META_STATUS.paused,
      },
    )
    return createResponseSchema.parse(response)
  })
}

export function updateCampaignStatus(input: {
  accessToken: string
  campaignId: string
  status: (typeof META_STATUS)[keyof typeof META_STATUS]
}): Promise<void> {
  const { accessToken, campaignId, status } = input
  const endpoint = `${DEFAULT_API_VERSION}/${campaignId}`

  return rescue(endpoint, async () => {
    await facebookAdsGraphClient.postJsonFields<unknown>(endpoint, {
      access_token: accessToken,
      status,
    })
  })
}
