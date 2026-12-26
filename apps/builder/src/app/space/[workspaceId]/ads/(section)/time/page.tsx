import { inboxService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsAttentionBanners } from "@/features/ads/components/ads-attention-banners"
import { AdsTimeView } from "@/features/ads/components/ads-time-view"
import { reconnectHrefFor } from "@/features/ads/lib/attention-copy"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.time") }
}

export default async function AdsTimePage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage, workspaceCreatedAt, workspaceTimezone } =
    await requireAdsPage(workspaceId, "time")
  // Every inbox of the workspace, not only the ad-eligible ones: the Time report counts any conversation.
  const inboxOptions =
    await inboxService.listAnalyticsFilterOptions(workspaceId)
  return (
    <>
      <AdsAttentionBanners
        reconnectHref={reconnectHrefFor(workspaceId, canManage)}
        workspaceId={workspaceId}
      />
      <AdsTimeView
        inboxOptions={inboxOptions}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceId={workspaceId}
        workspaceTimezone={workspaceTimezone}
      />
    </>
  )
}
