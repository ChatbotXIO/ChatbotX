import { inboxService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsAttentionBanners } from "@/features/ads/components/ads-attention-banners"
import { AdsCreativesView } from "@/features/ads/components/ads-creatives-view"
import { reconnectHrefFor } from "@/features/ads/lib/attention-copy"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { AdsConnectErrorAlert } from "@/features/ads-connect/components/ads-connect-error-alert"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.creatives") }
}

export default async function AdsCreativesPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage, workspaceCreatedAt, workspaceTimezone } =
    await requireAdsPage(workspaceId, "creatives")
  // Every inbox of the workspace, not only the ad-eligible ones: the numbers count any conversation.
  const inboxOptions =
    await inboxService.listAnalyticsFilterOptions(workspaceId)
  return (
    <>
      <AdsConnectErrorAlert />
      <AdsAttentionBanners
        reconnectHref={reconnectHrefFor(workspaceId, canManage)}
        workspaceId={workspaceId}
      />
      <AdsCreativesView
        canManage={canManage}
        inboxOptions={inboxOptions}
        workspaceCreatedAt={workspaceCreatedAt}
        workspaceId={workspaceId}
        workspaceTimezone={workspaceTimezone}
      />
    </>
  )
}
