import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"

/** The channel's Ads tab lives under its own integration route. */
const adsRouteSegmentByChannel = {
  messenger: "messengers",
  instagram: "instagrams",
  whatsapp: "whatsapps",
} as const satisfies Record<MetaCapiChannel, string>

/** Client-safe, so the inbox popover and the server-side OAuth start share one route table. */
export const capiAdsTabPath = (
  channel: MetaCapiChannel,
  workspaceId: string,
  integrationId: string,
): string =>
  `/space/${workspaceId}/${adsRouteSegmentByChannel[channel]}/${integrationId}/ads`
