import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsNetworkPerformanceView } from "@/features/ads/components/ads-network-performance-view"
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
  const inboxOptions = await loadAdsInboxOptions(workspaceId)
  return (
    <>
      <AdsConnectErrorAlert />
      <AdsNetworkPerformanceView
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
