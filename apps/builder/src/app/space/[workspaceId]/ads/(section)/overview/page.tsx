import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import {
  AdsOverviewView,
  AdsOwnNumbersOverview,
} from "@/features/ads/components/ads-overview-view"
import { loadAdsInboxOptions } from "@/features/ads/lib/load-ads-inbox-options"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { AdsConnectErrorAlert } from "@/features/ads-connect/components/ads-connect-error-alert"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.overview") }
}

export default async function AdsOverviewPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage, isMetaHidden, workspaceCreatedAt, workspaceTimezone } =
    await requireAdsPage(workspaceId, "overview")
  const inboxOptions = await loadAdsInboxOptions(workspaceId)
  return (
    <>
      <AdsConnectErrorAlert />
      {isMetaHidden ? (
        <AdsOwnNumbersOverview
          canManage={canManage}
          inboxOptions={inboxOptions}
          workspaceCreatedAt={workspaceCreatedAt}
          workspaceId={workspaceId}
          workspaceTimezone={workspaceTimezone}
        />
      ) : (
        <AdsOverviewView
          canManage={canManage}
          inboxOptions={inboxOptions}
          workspaceCreatedAt={workspaceCreatedAt}
          workspaceId={workspaceId}
          workspaceTimezone={workspaceTimezone}
        />
      )}
    </>
  )
}
