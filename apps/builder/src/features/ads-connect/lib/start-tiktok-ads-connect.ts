import "server-only"

import { platformCredentialService } from "@chatbotx.io/business"
import { adsConnectService } from "@chatbotx.io/business/ads-connect"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { buildAuthorizationUrl } from "@chatbotx.io/integration-tiktok-ads"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { adsConnectReturnUrls } from "./return-target"
import { withTranslatedNetworkHidden } from "./translate-network-hidden"

/**
 * Creates the `ConnectSession` a TikTok Ads authorization is bound to and
 * redirects to the advertiser authorization URL configured on the `tiktokAds`
 * platform credential (TikTok documents no way to build it), with `state =
 * "<sessionId>.<nonce>"`. The redirect URL registered on the TikTok app must be
 * `/integrations/tiktok-ads/callback`. Without a credential nothing is called
 * or created: it returns the "not supported yet" message for an informational notice.
 */
export async function startTiktokAdsConnectRedirect(input: {
  /** The signed-in member with `ads` starting the connect (asserted by the caller). */
  actorUserId: string
  workspace: WorkspaceModel
}): Promise<{ notYetAvailableMessage: string }> {
  const { workspace } = input
  const platformOwnerId = await resolveOwnerForWorkspace(workspace)
  const credential = await platformCredentialService.resolveForOwner({
    ownerId: platformOwnerId,
    type: "tiktokAds",
  })
  if (!credential) {
    const t = await getTranslations()
    // Not a failure: the person is told, in a neutral notice, and nothing changes.
    return { notYetAvailableMessage: t("ads.errors.notYetAvailable") }
  }

  const originHost = new URL(await getOriginUrlFromHeader()).host
  const { session, nonce, browserBindingSecret } =
    await withTranslatedNetworkHidden(() =>
      adsConnectService.startSession({
        bindToBrowser: true,
        purpose: "tiktok_ads",
        requestContext: {},
        workspaceId: workspace.id,
        actorUserId: input.actorUserId,
        platformOwnerId,
        originHost,
        returnUrl: adsConnectReturnUrls.adsConnections({
          workspaceId: workspace.id,
        }),
      }),
    )

  await setConnectSessionBindingCookie(session, browserBindingSecret)
  return redirect(
    buildAuthorizationUrl(
      credential.config.authorizationUrl,
      `${session.id}.${nonce}`,
    ),
  )
}
