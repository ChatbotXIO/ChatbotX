import type { IntegrationType } from "@chatbotx.io/database/partials"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import type { ConnectSessionPurpose } from "@chatbotx.io/utils/connection"
import { z } from "zod"
import type { AdsConnectionTarget } from "../ads-analytics/network-visibility"

/**
 * `ConnectSession.requestContext` per Ads purpose: the target a connect is
 * bound to at start, re-parsed at the OAuth callback. `facebook_ads` binds
 * nothing beyond the workspace; `messaging_ads` binds one channel integration
 * (`ConnectSession.targetConnectionId` references `Connection`, so it cannot
 * hold a channel integration).
 */
export const adsConnectRequestContextSchemas = {
  facebook_ads: z.strictObject({}),
  messaging_ads: z.strictObject({
    channel: adsEligibleChannelTypes,
    integrationId: zodBigintAsString(),
  }),
  /** The TikTok Marketing API authorization binds nothing beyond the workspace. */
  tiktok_ads: z.strictObject({}),
} satisfies Partial<Record<ConnectSessionPurpose, z.ZodType>>

export type AdsConnectPurpose = keyof typeof adsConnectRequestContextSchemas

export type AdsConnectRequestContext<P extends AdsConnectPurpose> = z.infer<
  (typeof adsConnectRequestContextSchemas)[P]
>

/** The purposes that run on the Meta (Facebook) app: they share its exchange and strategies. */
export type MetaAdsConnectPurpose = Exclude<AdsConnectPurpose, "tiktok_ads">

/** The `ConnectSession.provider` each Ads purpose is created under (Meta's callback is the Messenger one). */
export const ADS_SESSION_PROVIDERS: Record<AdsConnectPurpose, IntegrationType> =
  {
    facebook_ads: "messenger",
    messaging_ads: "messenger",
    tiktok_ads: "tiktokAds",
  }

/**
 * The exact connection an Ads connect creates or renews (the white-label check
 * of a new connection), from its purpose and bound context.
 */
export function adsConnectionTargetOf(
  purpose: AdsConnectPurpose,
  requestContext: unknown,
): AdsConnectionTarget | null {
  switch (purpose) {
    case "facebook_ads":
      return { kind: "adsWide" }
    case "tiktok_ads":
      return { kind: "tiktokAds" }
    case "messaging_ads": {
      const context =
        adsConnectRequestContextSchemas.messaging_ads.safeParse(requestContext)
      return context.success
        ? {
            kind: "clickToMessage",
            channel: context.data.channel,
            integrationId: context.data.integrationId,
          }
        : null
    }
    default:
      return purpose satisfies never
  }
}

/** A `ConnectSession` whose purpose is one of the Ads purposes. */
export type AdsConnectSession = ConnectSessionModel & {
  purpose: AdsConnectPurpose
}

export const isAdsConnectSession = (
  session: ConnectSessionModel,
): session is AdsConnectSession =>
  session.purpose in adsConnectRequestContextSchemas
