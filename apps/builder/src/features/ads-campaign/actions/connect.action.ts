"use server"

import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import type { UserModel, WorkspaceModel } from "@chatbotx.io/database/types"
import { adsConnectReturnUrls } from "@/features/ads-connect/lib/return-target"
import { startAdsConnectRedirect } from "@/features/ads-connect/lib/start-ads-connect"
import { workspaceIdAndIdRequestParams } from "@/features/common/schema"
import { adsActionClient } from "@/lib/safe-action"
import {
  messagingAdsScopesForChannel,
  partnershipAdsScopes,
} from "../lib/messaging-ads-scopes"
import { connectMessagingAdsRequest } from "./schema"

type ConnectActionContext = { user: UserModel; workspace: WorkspaceModel }

/** One binding feeds both the session's context and its return page. */
function startMessagingAdsConnect(input: {
  ctx: ConnectActionContext
  channel: MessagingAdChannel
  integrationId: string
  scopes: readonly string[]
}) {
  const binding = { channel: input.channel, integrationId: input.integrationId }
  return startAdsConnectRedirect({
    workspace: input.ctx.workspace,
    actorUserId: input.ctx.user.id,
    purpose: "messaging_ads",
    requestContext: binding,
    returnUrl: adsConnectReturnUrls.clickToMessage({
      workspaceId: input.ctx.workspace.id,
      ...binding,
    }),
    scopes: input.scopes,
  })
}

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
      ctx: ConnectActionContext
    }) =>
      startMessagingAdsConnect({
        ctx,
        channel: parsedInput.channel,
        integrationId,
        scopes: messagingAdsScopesForChannel(parsedInput.channel),
      }),
  )

/**
 * Reconnect of an Instagram channel's ads connection that requests the
 * Instagram ads scope set plus the partnership extras, as a rerequest. Meta's dialog prompts
 * only for the permissions not yet granted, so a person who hit
 * `adsReconnectRequired` is asked for the missing ones. Returns to the same
 * Click to Message Ads page.
 */
export const connectPartnershipAdsAction = adsActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    ({
      bindArgsParsedInputs: [, integrationId],
      ctx,
    }: {
      bindArgsParsedInputs: [string, string]
      ctx: ConnectActionContext
    }) =>
      startMessagingAdsConnect({
        ctx,
        channel: "instagram",
        integrationId,
        scopes: partnershipAdsScopes(),
      }),
  )
