import {
  googleAdsConversionService,
  integrationGoogleAdsService,
  workspaceService,
} from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { googleAdsStatsSearchParamsCache } from "../../schema/stats-search-params"
import { GoogleAdsStatsView } from "./google-ads-stats-view"

/**
 * The Google Ads conversion statistics, loaded for the request's URL filters
 * (`from`, `to`, `tz`, `channel`, `action`). An unknown channel or a
 * non-numeric action parses to "all", so a bad link resets the filter. A
 * failing query surfaces to the page's error boundary.
 */
export async function GoogleAdsStatsSection({
  canManage,
  searchParams,
  workspaceId,
}: {
  canManage: boolean
  searchParams: SearchParams
  workspaceId: string
}) {
  // One instant per request: the view classifies the date preset against it on the
  // server and again on hydration, so a midnight in between cannot change the label.
  const referenceNow = new Date().toISOString()
  const search = googleAdsStatsSearchParamsCache.parse(searchParams)

  // One round trip: the stats, the connection (for the empty / not-connected
  // states and the action filter) and the workspace birth (Lifetime preset).
  const [stats, setup, workspace] = await Promise.all([
    googleAdsConversionService.getStats({
      workspaceId,
      from: search.from,
      to: search.to,
      tz: search.tz,
      channel: search.channel ?? undefined,
      conversionActionId: search.action ?? undefined,
    }),
    integrationGoogleAdsService.getSetup(workspaceId),
    workspaceService.findById({ id: workspaceId }),
  ])
  if (!workspace) {
    notFound()
  }
  // Google's own numbers for the same days; best effort, `unavailable` on any failure.
  const googleReport = setup
    ? await integrationGoogleAdsService.getConversionReport(workspaceId, {
        from: stats.range.from,
        to: stats.range.to,
      })
    : undefined

  return (
    <div className="min-w-0">
      <GoogleAdsStatsView
        action={search.action}
        canManage={canManage}
        channel={search.channel}
        connected={setup !== null}
        googleReport={googleReport}
        referenceNow={referenceNow}
        stats={stats}
        syncedActions={(setup?.integration.conversionActions ?? []).map(
          (action) => ({ id: action.id, name: action.name }),
        )}
        workspaceCreatedAt={workspace.createdAt}
      />
    </div>
  )
}
