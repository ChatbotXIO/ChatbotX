import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import { z } from "zod"
import { buildMessagingAdsToolPath } from "@/features/ads-campaign/lib/tool-path"

/**
 * Where an Ads OAuth connect returns to, one path builder per return page. The
 * callback never trusts a URL from the browser: the start builds the path here
 * and stores it on the `ConnectSession`.
 */
const workspaceReturnUrls = {
  /** The Facebook Ads card in Settings > Integrations. */
  settings: ({ workspaceId }: { workspaceId: string }) =>
    `/space/${workspaceId}/settings/integrations/facebook-ads`,
  /** The Ads Overview page (its "Connect Meta" / "Reconnect" actions). */
  adsOverview: ({ workspaceId }: { workspaceId: string }) =>
    `/space/${workspaceId}/ads/overview`,
  /** The Ad Performance page (the reconnect actions of its report warnings and state panel). */
  adsPerformance: ({ workspaceId }: { workspaceId: string }) =>
    `/space/${workspaceId}/ads/ad-performance`,
  /** The Creatives page (the reconnect actions of its state panel). */
  adsCreatives: ({ workspaceId }: { workspaceId: string }) =>
    `/space/${workspaceId}/ads/creatives`,
  /** The Ads Connections page (its Ads-wide "Connect" / "Reconnect" actions). */
  adsConnections: ({ workspaceId }: { workspaceId: string }) =>
    `/space/${workspaceId}/ads/connections`,
}

export const adsConnectReturnUrls = {
  ...workspaceReturnUrls,
  /** The Click to Message Ads page of the integration the connect is bound to. */
  clickToMessage: (input: {
    workspaceId: string
    channel: MessagingAdChannel
    integrationId: string
  }) => buildMessagingAdsToolPath(input),
}

/** The return pages of the workspace-wide Facebook Ads connect (the targets that need only a workspace id). */
export const facebookAdsReturnTargetSchema = z.enum(
  Object.keys(workspaceReturnUrls) as [
    keyof typeof workspaceReturnUrls,
    ...(keyof typeof workspaceReturnUrls)[],
  ],
)
export type FacebookAdsReturnTarget = z.infer<
  typeof facebookAdsReturnTargetSchema
>
