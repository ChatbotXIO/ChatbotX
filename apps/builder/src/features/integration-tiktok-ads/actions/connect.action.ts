"use server"

import type { UserModel, WorkspaceModel } from "@chatbotx.io/database/types"
import { startTiktokAdsConnectRedirect } from "@/features/ads-connect/lib/start-tiktok-ads-connect"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { adsActionClient } from "@/lib/safe-action"

/** Starts the workspace's TikTok Ads authorization (returns to Ads > Connections). */
export const connectTiktokAds = adsActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(
    async ({
      ctx,
    }: {
      ctx: {
        user: UserModel
        workspace: WorkspaceModel
      }
    }) =>
      startTiktokAdsConnectRedirect({
        workspace: ctx.workspace,
        actorUserId: ctx.user.id,
      }),
  )
