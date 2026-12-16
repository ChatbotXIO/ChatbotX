"use server"

import type { UserModel, WorkspaceModel } from "@chatbotx.io/database/types"
import {
  adsConnectReturnUrls,
  type FacebookAdsReturnTarget,
  facebookAdsReturnTargetSchema,
} from "@/features/ads-connect/lib/return-target"
import { startAdsConnectRedirect } from "@/features/ads-connect/lib/start-ads-connect"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { adsActionClient } from "@/lib/safe-action"

/** Starts the workspace-wide Facebook Ads connect (`ads_read`, `ads_management`). */
export const connectFacebookAds = adsActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .inputSchema(facebookAdsReturnTargetSchema)
  .action(
    async ({
      parsedInput: returnTo,
      ctx,
    }: {
      parsedInput: FacebookAdsReturnTarget
      ctx: {
        user: UserModel
        workspace: WorkspaceModel
      }
    }) =>
      startAdsConnectRedirect({
        workspace: ctx.workspace,
        actorUserId: ctx.user.id,
        purpose: "facebook_ads",
        requestContext: {},
        returnUrl: adsConnectReturnUrls[returnTo]({
          workspaceId: ctx.workspace.id,
        }),
      }),
  )
