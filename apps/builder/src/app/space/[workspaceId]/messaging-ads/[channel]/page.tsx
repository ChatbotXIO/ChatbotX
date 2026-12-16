import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { parseMessagingAdsToolChannel } from "@/features/ads-campaign/lib/tool-channels"
import {
  buildMessagingAdsToolPath,
  MESSAGING_ADS_TOOL_CHANNEL_PARAM,
} from "@/features/ads-campaign/lib/tool-path"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

// The Click to Message Ads page moved to `/ads/click-to-message`; the channel
// segment becomes the `channel` query and every other param (`integration`,
// `connect_error`, …) is kept. A segment that is not an ads-eligible channel
// stays a 404.
export default async function MessagingAdsChannelRedirectPage(props: {
  params: Promise<{ workspaceId: string; channel: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId, channel } = await props.params
  const search = buildRedirectSearch(await props.searchParams, {
    set: {
      [MESSAGING_ADS_TOOL_CHANNEL_PARAM]: parseMessagingAdsToolChannel(channel),
    },
  })
  redirect(`${buildMessagingAdsToolPath({ workspaceId })}${search}`)
}
