"use server"

import { updateOrderAdSignals } from "@chatbotx.io/business"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { assertNotGoogleAdsSupportSession } from "@/features/integration-google-ads/lib/google-ads-exception"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { permissionRequiredException } from "@/lib/auth/permission-required-exception"
import { hasWorkspacePermission } from "@/lib/auth/permission-routes"
import { workspaceActionClient } from "@/lib/safe-action"
import { updateOrderAdSignalsRequest } from "../schema/ad-signals"

/**
 * The "Report orders to ads" page: the same change as
 * `ecommerceSettings.updateAdSignals`. Google Ads and TikTok keep the
 * permission their own settings pages ask for, and the order milestones
 * (Auto send rules) the `conversions` permission.
 */
export const updateOrderAdSignalsAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(updateOrderAdSignalsRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    if (parsedInput.googleAds) {
      if (!hasWorkspacePermission(ctx.workspaceMemberPermissions, "ads")) {
        throw await permissionRequiredException()
      }
      await assertNotGoogleAdsSupportSession(ctx.isSupportSession)
    }
    if (parsedInput.tiktok) {
      await assertWorkspaceSuperAdmin(workspaceId)
    }
    // The order milestones are Auto send rules: the permission Conversions asks for them.
    if (
      parsedInput.meta?.orderEvents &&
      !hasWorkspacePermission(ctx.workspaceMemberPermissions, "conversions")
    ) {
      throw await permissionRequiredException()
    }
    return await updateOrderAdSignals(workspaceId, parsedInput, {
      kind: "member",
      userId: ctx.user.id,
    })
  })
