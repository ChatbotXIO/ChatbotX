import { inboxService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsAttentionBanners } from "@/features/ads/components/ads-attention-banners"
import { AdsAttributedView } from "@/features/ads/components/ads-attributed-view"
import { reconnectHrefFor } from "@/features/ads/lib/attention-copy"
import { loadAdsInboxOptions } from "@/features/ads/lib/load-ads-inbox-options"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { AdsConnectErrorAlert } from "@/features/ads-connect/components/ads-connect-error-alert"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.adPerformance") }
}

export default async function AdsPerformancePage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const {
    canBroadcast,
    canExport,
    canManage,
    workspaceCreatedAt,
    workspaceTimezone,
  } = await requireAdsPage(workspaceId, "ad-performance")
  const [inboxOptions, adsInboxOptions] = await Promise.all([
    // Every inbox of the workspace, not only the ad-eligible ones: the report counts any conversation.
    inboxService.listAnalyticsFilterOptions(workspaceId),
    // The ad-eligible ones with their integration: what Retarget, the WhatsApp broadcast and the export act on.
    loadAdsInboxOptions(workspaceId),
  ])
  return (
    <>
      <AdsConnectErrorAlert />
      <AdsAttentionBanners
        reconnectHref={reconnectHrefFor(workspaceId, canManage)}
        workspaceId={workspaceId}
      />
      <AdsAttributedView
        adsInboxOptions={adsInboxOptions}
        canBroadcast={canBroadcast}
        canExport={canExport}
        canManage={canManage}
        inboxOptions={inboxOptions}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceId={workspaceId}
        workspaceTimezone={workspaceTimezone}
      />
    </>
  )
}
