"use server"

import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import type { UserModel, WorkspaceModel } from "@chatbotx.io/database/types"
import { adsConnectReturnUrls } from "@/features/ads-connect/lib/return-target"
import { startAdsConnectRedirect } from "@/features/ads-connect/lib/start-ads-connect"
import { workspaceIdAndIdRequestParams } from "@/features/common/schema"
import { adsActionClient } from "@/lib/safe-action"
import { messagingAdsScopesForChannel } from "../lib/messaging-ads-scopes"
import { connectMessagingAdsRequest } from "./schema"

/**
 * Per-integration Connect button target for a messaging-ads box (CTWA/CTM/
 * CTID): the token is stored on `MessagingAdsConnection` (the per-integration
 * table) instead of the workspace-wide `IntegrationFacebookAds` row. The
 * session binds `channel` + `integrationId`, and the user returns to that
 * channel's Click to Message Ads page.
 *
 * `bindArgsParsedInputs`: `[workspaceId, integrationId]` — `channel` stays a
 * regular action input because the bound args are fixed to
 * `[workspaceId, integrationId]` and can't grow a third positional value. The
 * session's return URL targets that same tool page + channel + integration,
 * so Meta's OAuth round-trip lands the user back on the exact tab and
 * integration they clicked Connect from.
 */
export const connectMessagingAdsAction = adsActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .inputSchema(connectMessagingAdsRequest)
  .action(
    ({
      bindArgsParsedInputs: [, integrationId],
      parsedInput,
      ctx,
    }: {
      bindArgsParsedInputs: [string, string]
      parsedInput: { channel: MessagingAdChannel }
      ctx: {
        user: UserModel
        workspace: WorkspaceModel
      }
    }) => {
      // One binding feeds both the session's context and its return page.
      const binding = { channel: parsedInput.channel, integrationId }
      return startAdsConnectRedirect({
        workspace: ctx.workspace,
        actorUserId: ctx.user.id,
        purpose: "messaging_ads",
        requestContext: binding,
        returnUrl: adsConnectReturnUrls.clickToMessage({
          workspaceId: ctx.workspace.id,
          ...binding,
        }),
        scopes: messagingAdsScopesForChannel(parsedInput.channel),
      })
    },
  )
