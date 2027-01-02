"use server"

import { updateGoogleAdsOrderPurchase } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { googleAdsActionClient } from "../lib/action-clients"
import { googleAdsOrderSettingsRequest } from "../schema/public"

/**
 * The Google Ads page's Inbox order setting: the same change as
 * `googleAds.updateOrderSettings`, for a signed-in member with the `ads`
 * permission (never a support session).
 */
export const updateGoogleAdsOrderPurchaseAction = googleAdsActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(googleAdsOrderSettingsRequest)
  .action(({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
    updateGoogleAdsOrderPurchase(workspaceId, parsedInput),
  )
