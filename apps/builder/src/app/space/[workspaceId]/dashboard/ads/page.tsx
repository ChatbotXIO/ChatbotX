import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { buildAdsOverviewRedirectUrl } from "@/features/ads/lib/overview-redirect"

// Analytics → Ads moved into the Ads section: this channel-less route only
// exists for old bookmarks and links. The Overview gets the channel and
// inboxes the URL meant (see `buildAdsOverviewRedirectUrl`); no channel, or
// the old `all` sentinel, is All channels.
export default async function AdsDashboardRedirectPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId } = await props.params
  const searchParams = await props.searchParams
  redirect(await buildAdsOverviewRedirectUrl({ workspaceId, searchParams }))
}
