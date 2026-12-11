"use server"

import { updateGoogleAdsOrderPurchase } from "@chatbotx.io/business"
import { googleAdsOrderPurchaseSchema } from "@chatbotx.io/database/partials"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"
import { assertCanManageGoogleAds } from "../lib/assert-can-manage-google-ads"

/**
 * Turns reporting of confirmed, paid Inbox orders on or off and picks the
 * conversion action. The same function backs `googleAds.updateOrderSettings`.
 */
export const updateGoogleAdsOrderSettingsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(googleAdsOrderPurchaseSchema)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertCanManageGoogleAds({
      workspaceId,
      isSupportSession: ctx.isSupportSession,
    })
    return await updateGoogleAdsOrderPurchase(workspaceId, parsedInput)
  })
