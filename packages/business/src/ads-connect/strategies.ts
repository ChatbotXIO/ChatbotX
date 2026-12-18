import type { FacebookAdsAuthValue } from "@chatbotx.io/integration-facebook-ads"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"
import { integrationFacebookAdsService } from "../integration-facebook-ads"
import { instagramIntegrationService } from "../integration-instagram"
import { messengerIntegrationService } from "../integration-messenger"
import { integrationWhatsappService } from "../integration-whatsapp"
import { messagingAdsConnectionService } from "../messaging-ads-connection"
import { userService } from "../user"
import {
  type AdsConnectPurpose,
  adsConnectRequestContextSchemas,
} from "./request-context"

/** The long-lived token a completed Meta OAuth grant produced. */
type AdsTokenGrant = {
  workspaceId: string
  userId: string
  auth: FacebookAdsAuthValue
  tokenExpiresAt: Date | null
  facebookUserId: string | null
}

export type StoreAdsGrant = (grant: AdsTokenGrant) => Promise<void>

/**
 * Validates a session's `requestContext` and the target it binds, then returns
 * how to store the grant. Returns `undefined` when the context is malformed or
 * its target no longer belongs to the workspace.
 */
type AdsConnectStrategy = (
  requestContext: unknown,
  workspaceId: string,
) => Promise<StoreAdsGrant | undefined>

const INTEGRATION_FINDERS: Record<
  AdsEligibleChannelType,
  (ref: { id: string; workspaceId: string }) => Promise<unknown>
> = {
  whatsapp: (ref) => integrationWhatsappService.findByIdForWorkspace(ref),
  messenger: (ref) => messengerIntegrationService.findByIdForWorkspace(ref),
  instagram: (ref) => instagramIntegrationService.findByIdForWorkspace(ref),
}

const storeWorkspaceAds: StoreAdsGrant = async (grant) => {
  await userService.recordConnectionAuthorization({
    userId: grant.userId,
    provider: "facebookAds",
    auth: grant.auth,
    phase: "authorizationObtained",
    workspaceId: grant.workspaceId,
  })
  await integrationFacebookAdsService.upsert({
    workspaceId: grant.workspaceId,
    auth: grant.auth,
    tokenExpiresAt: grant.tokenExpiresAt,
    facebookUserId: grant.facebookUserId,
  })
}

const workspaceAdsStrategy: AdsConnectStrategy = (requestContext) =>
  Promise.resolve(
    adsConnectRequestContextSchemas.facebook_ads.safeParse(requestContext)
      .success
      ? storeWorkspaceAds
      : undefined,
  )

const messagingAdsStrategy: AdsConnectStrategy = async (
  requestContext,
  workspaceId,
) => {
  const parsed =
    adsConnectRequestContextSchemas.messaging_ads.safeParse(requestContext)
  if (!parsed.success) {
    return
  }
  const { channel, integrationId } = parsed.data
  const target = await INTEGRATION_FINDERS[channel]({
    id: integrationId,
    workspaceId,
  })
  if (!target) {
    return
  }
  return async (grant) => {
    await messagingAdsConnectionService.upsertFromOAuth({
      workspaceId: grant.workspaceId,
      channel,
      integrationId,
      auth: grant.auth,
      facebookUserId: grant.facebookUserId,
    })
  }
}

/** TikTok Ads has no Meta strategy: it binds nothing beyond the workspace. */
export const ADS_CONNECT_STRATEGIES: Partial<
  Record<AdsConnectPurpose, AdsConnectStrategy>
> = {
  facebook_ads: workspaceAdsStrategy,
  messaging_ads: messagingAdsStrategy,
}
