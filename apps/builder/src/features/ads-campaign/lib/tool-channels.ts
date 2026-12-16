import type { MessagingAdChannel } from "@chatbotx.io/database/partials"
import { adsEligibleChannelTypes } from "@chatbotx.io/utils/channel"
import { notFound } from "next/navigation"

/**
 * Validates the `[channel]` segment of an old `/messaging-ads/[channel]` or
 * `/dashboard/ads/[channel]` URL against the ads-eligible channels: any
 * other value (typo, stale bookmark, crawler) 404s rather than silently
 * falling back to a default channel.
 */
export function parseMessagingAdsToolChannel(
  segment: string,
): MessagingAdChannel {
  const parsed = adsEligibleChannelTypes.safeParse(segment)
  if (!parsed.success) {
    notFound()
  }
  return parsed.data
}

/** Short label per channel (`fields.*.label`, e.g. "WhatsApp"). A `Record`, so a new channel fails to compile here instead of rendering a blank label. */
export const MESSAGING_ADS_TOOL_CHANNEL_LABEL_KEY: Record<
  MessagingAdChannel,
  string
> = {
  whatsapp: "fields.whatsapp.label",
  messenger: "fields.messenger.label",
  instagram: "fields.instagram.label",
}
