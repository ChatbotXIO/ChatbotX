"use server"

import { integrationGoogleAdsService } from "@chatbotx.io/business"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { redirect } from "next/navigation"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { startReconnect } from "@/features/connections/lib/connect-flow"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"
import { resolvePlatformOwnerId } from "@/lib/platform-credential-owner"
import { googleAdsActionClient } from "../lib/action-clients"
import {
  buildSettingsReturnUrl,
  pointReturnUrlAtSession,
  requireConsentUrl,
} from "../lib/connect-session"
import { GOOGLE_ADS_PROVIDER } from "../lib/constants"
import { googleAdsException } from "../lib/google-ads-exception"

/** Re-authorizes the workspace's existing Google Ads connection (revoked / expired grant). */
export const startGoogleAdsReconnectAction = googleAdsActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx }) => {
    if (!(await integrationGoogleAdsService.isConfigured(workspaceId))) {
      throw await googleAdsException("developerTokenMissing", 409)
    }
    const setup = await integrationGoogleAdsService.getSetup(workspaceId)
    if (!setup?.connection) {
      throw await googleAdsException("notConnected", 404)
    }

    // Abandoned attempts must not pile up toward the pending-session cap.
    await connectSessionService.cancelPendingByProvider({
      workspaceId,
      provider: GOOGLE_ADS_PROVIDER,
    })
    const { session, browserBindingSecret } = await startReconnect({
      connection: setup.connection,
      workspaceId,
      redirectUrl: await buildSettingsReturnUrl(workspaceId),
      ownerId: await resolvePlatformOwnerId({
        userId: ctx.user.id,
        workspaceId,
      }),
      actor: { actorUserId: ctx.user.id },
      bindToBrowser: true,
    })

    const consentUrl = await requireConsentUrl(session)
    await pointReturnUrlAtSession(session)
    await setConnectSessionBindingCookie(session, browserBindingSecret)
    return redirect(consentUrl)
  })
