"use server"

import { integrationGoogleAdsService } from "@chatbotx.io/business"
import { assertAdsConnectionAllowed } from "@chatbotx.io/business/ads-analytics/network-visibility"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { redirect } from "next/navigation"
import { withTranslatedNetworkHidden } from "@/features/ads-connect/lib/translate-network-hidden"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { startConnect } from "@/features/connections/lib/connect-flow"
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

/** Starts the Google OAuth consent for a first connect, then sends the user to Google. */
export const startGoogleAdsConnectAction = googleAdsActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx }) => {
    // A tenant that hides Google Ads refuses a new connection here, not only in the UI.
    await withTranslatedNetworkHidden(() =>
      assertAdsConnectionAllowed({
        workspaceId,
        target: { kind: "googleAds" },
      }),
    )
    if (!(await integrationGoogleAdsService.isConfigured(workspaceId))) {
      throw await googleAdsException("developerTokenMissing", 409)
    }

    // Abandoned attempts must not pile up toward the pending-session cap.
    await connectSessionService.cancelPendingByProvider({
      workspaceId,
      provider: GOOGLE_ADS_PROVIDER,
    })
    const { session, browserBindingSecret } = await startConnect({
      workspaceId,
      provider: GOOGLE_ADS_PROVIDER,
      config: undefined,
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
