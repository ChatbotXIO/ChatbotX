import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { buildAdsOverviewRedirectUrl } from "@/features/ads/lib/overview-redirect"
import { parseMessagingAdsToolChannel } from "@/features/ads-campaign/lib/tool-channels"

// Analytics → Ads → one channel moved into the Ads section: the segment
// becomes the Overview's channel filter. A segment that is not an ads-eligible
// channel stays a 404.
export default async function AdsDashboardChannelRedirectPage(props: {
  params: Promise<{ workspaceId: string; channel: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId, channel } = await props.params
  redirect(
    await buildAdsOverviewRedirectUrl({
      workspaceId,
      searchParams: await props.searchParams,
      segmentChannel: parseMessagingAdsToolChannel(channel),
    }),
  )
}
