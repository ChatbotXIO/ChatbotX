import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { loadSharedFilters } from "@/features/analytics/lib/shared-filter-params"
import { resolveGoogleStatsChannel } from "@/features/integration-google-ads/lib/resolve-stats-channel"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

const STATS_PARAMS = ["from", "to", "tz", "channel", "action"] as const

// The Google Ads statistics moved into Ads → Conversions. The page's own
// params are kept; the Analytics dashboard's shared Channel selection
// (`channels`), which used to drive the channel filter, becomes `channel`
// when it names exactly one Google channel and the link has no `channel`.
export default async function GoogleAdsStatsRedirectPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId } = await props.params
  const searchParams = await props.searchParams
  const sharedChannel = resolveGoogleStatsChannel(
    loadSharedFilters(searchParams).channels,
  )
  const search = buildRedirectSearch(searchParams, {
    only: STATS_PARAMS,
    set:
      searchParams.channel || !sharedChannel ? {} : { channel: sharedChannel },
  })
  redirect(`/space/${workspaceId}/ads/conversions${search}`)
}
