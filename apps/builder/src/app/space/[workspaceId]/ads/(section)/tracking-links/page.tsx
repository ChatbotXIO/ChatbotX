import { inboxService } from "@chatbotx.io/business"
import { trackingLinkChannels } from "@chatbotx.io/business/ads-tracking-link/schema"
import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsTrackingLinksView } from "@/features/ads/components/ads-tracking-links-view"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.trackingLinks") }
}

/**
 * Links for ads on networks we cannot read (Zalo, LINE, Telegram), with their
 * cost entries. Members with `ads` or `analytics` see them; creating, costs and
 * deleting need `ads` (`canManage`, re-asserted by each procedure).
 */
export default async function AdsTrackingLinksPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage } = await requireAdsPage(workspaceId, "tracking-links")
  // Only the inboxes whose channel can carry a link; the service refuses the rest again.
  const inboxOptions = (
    await inboxService.listAnalyticsFilterOptions(workspaceId)
  ).flatMap(({ channel, id, name }) => {
    const carrier = trackingLinkChannels.safeParse(channel)
    return carrier.success ? [{ id, name, channel: carrier.data }] : []
  })
  return (
    <AdsTrackingLinksView
      canManage={canManage}
      inboxOptions={inboxOptions}
      workspaceId={workspaceId}
    />
  )
}
