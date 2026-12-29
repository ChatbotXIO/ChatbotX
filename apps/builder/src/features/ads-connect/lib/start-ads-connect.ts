import "server-only"

import { platformCredentialService } from "@chatbotx.io/business"
import {
  type AdsConnectRequestContext,
  adsConnectService,
  type MetaAdsConnectPurpose,
} from "@chatbotx.io/business/ads-connect"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { generateAdsAuthUrl } from "@chatbotx.io/integration-facebook-ads"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { setConnectSessionBindingCookie } from "@/lib/connect-session-browser-binding"
import { getOriginUrlFromHeader } from "@/lib/domain"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { withTranslatedNetworkHidden } from "./translate-network-hidden"

interface StartAdsConnectRedirectInput<P extends MetaAdsConnectPurpose> {
  /** The signed-in member with `ads` starting the connect (asserted by the caller). */
  actorUserId: string
  purpose: P
  requestContext: AdsConnectRequestContext<P>
  /** Application-relative path built by `adsConnectReturnUrls`. */
  returnUrl: string
  /** Overrides the base Ads scope set. */
  scopes?: readonly string[]
  workspace: WorkspaceModel
}

/**
 * Creates the `ConnectSession` an Ads OAuth dialog is bound to and redirects
 * to Meta with `state = "<sessionId>.<nonce>"`. Facebook Ads reuses the
 * Messenger Facebook app credential and its callback — the only redirect_uri
 * registered with the app — so the session's provider is `messenger`; the
 * callback dispatches on the session's purpose.
 */
export async function startAdsConnectRedirect<P extends MetaAdsConnectPurpose>(
  input: StartAdsConnectRedirectInput<P>,
): Promise<never> {
  const { workspace } = input
  const platformOwnerId = await resolveOwnerForWorkspace(workspace)
  const messengerCredential = await platformCredentialService.resolveForOwner({
    ownerId: platformOwnerId,
    type: "messenger",
  })
  if (!messengerCredential) {
    const t = await getTranslations()
    throw new ChatbotXException(t("facebookAds.errors.invalidAppSettings"))
  }

  const redirectUrl = await buildProviderCallbackUrl(
    messengerCredential,
    "/integrations/messenger/callback",
  )
  const originHost = new URL(await getOriginUrlFromHeader()).host
  const { session, nonce, browserBindingSecret } =
    await withTranslatedNetworkHidden(() =>
      adsConnectService.startSession({
        bindToBrowser: true,
        purpose: input.purpose,
        requestContext: input.requestContext,
        workspaceId: workspace.id,
        actorUserId: input.actorUserId,
        platformOwnerId,
        originHost,
        returnUrl: input.returnUrl,
      }),
    )

  await setConnectSessionBindingCookie(session, browserBindingSecret)
  return redirect(
    generateAdsAuthUrl({
      clientId: messengerCredential.config.clientId,
      redirectUrl,
      scopes: input.scopes,
      state: `${session.id}.${nonce}`,
    }),
  )
}
