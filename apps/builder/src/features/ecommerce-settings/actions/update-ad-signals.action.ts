"use server"

import { updateOrderAdSignals } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { assertCanManageGoogleAds } from "@/features/integration-google-ads/lib/assert-can-manage-google-ads"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { workspaceActionClient } from "@/lib/safe-action"
import { updateOrderAdSignalsRequest } from "../schema/ad-signals"

/**
 * The "Report orders to ads" page: the same change as
 * `ecommerceSettings.updateAdSignals`. Google Ads and TikTok keep the
 * permission their own settings pages ask for.
 */
export const updateOrderAdSignalsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(updateOrderAdSignalsRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    if (parsedInput.googleAds) {
      await assertCanManageGoogleAds({
        workspaceId,
        isSupportSession: ctx.isSupportSession,
      })
    }
    if (parsedInput.tiktok) {
      await assertWorkspaceSuperAdmin(workspaceId)
    }
    return await updateOrderAdSignals(workspaceId, parsedInput)
  })
