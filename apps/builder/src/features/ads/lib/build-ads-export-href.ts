import { perChannelIntegrationIds } from "@chatbotx.io/business/ads-conversion/channel-fields"
import type { AdsEligibleChannelType } from "@chatbotx.io/utils/channel"

/**
 * The conversations CSV export URL of the Ad performance page. `integrationId`
 * (the one inbox being exported) goes through the channel's own
 * `integration<Channel>Id` param, the same field the route and the export
 * service already take; without it the export is channel-wide, and without a
 * channel it is the all-channels export.
 */
export function buildAdsExportHref(input: {
  workspaceId: string
  range: { from: string; to: string }
  timezone: string
  channel?: AdsEligibleChannelType
  integrationId?: string
}): string {
  const params = new URLSearchParams({
    segment: "conversations",
    ...input.range,
    channel: input.channel ?? "all",
    tz: input.timezone,
  })
  if (input.channel && input.integrationId) {
    for (const [name, id] of Object.entries(
      perChannelIntegrationIds(input.channel, input.integrationId),
    )) {
      if (id) {
        params.set(name, id)
      }
    }
  }
  return `/space/${input.workspaceId}/dashboard/ads/export?${params.toString()}`
}
