import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsCampaignsView } from "@/features/ads/components/ads-campaigns-view"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.campaigns") }
}

/** The Campaigns tab of Ads: a tab, not a sidebar item, so its guard is the page rule of `ads-menu.ts`. */
export default async function AdsCampaignsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage, isSuperAdmin, userId } = await requireAdsPage(
    workspaceId,
    "campaigns",
  )
  return (
    <AdsCampaignsView
      canManage={canManage}
      canSeeActors={isSuperAdmin}
      userId={userId}
      workspaceId={workspaceId}
    />
  )
}
