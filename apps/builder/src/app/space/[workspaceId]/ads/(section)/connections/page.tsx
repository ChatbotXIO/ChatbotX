import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsAccountSelection } from "@/features/ads/components/ads-account-selection"
import { AdsApprovalPolicyCard } from "@/features/ads/components/ads-approval-policy-card"
import { AdsAttentionBanners } from "@/features/ads/components/ads-attention-banners"
import { AdsConnectionsView } from "@/features/ads/components/ads-connections-view"
import { AdsSpendLimitsCard } from "@/features/ads/components/ads-spend-limits-card"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { AdsConnectErrorAlert } from "@/features/ads-connect/components/ads-connect-error-alert"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.connections") }
}

/**
 * The workspace's Meta Ads and Google Ads connections in one place. Members with
 * `ads` or `analytics` see the states; connect, reconnect and disconnect need
 * `ads` (`canManage`, re-asserted by each action).
 */
export default async function AdsConnectionsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage, isSuperAdmin } = await requireAdsPage(
    workspaceId,
    "connections",
  )
  return (
    <>
      <AdsConnectErrorAlert />
      {/* The network cards below hold the reconnect flows: no link to this page. */}
      <AdsAttentionBanners reconnectHref={null} workspaceId={workspaceId} />
      <AdsConnectionsView canManage={canManage} workspaceId={workspaceId} />
      <AdsAccountSelection canManage={canManage} workspaceId={workspaceId} />
      {isSuperAdmin ? <AdsSpendLimitsCard workspaceId={workspaceId} /> : null}
      {isSuperAdmin ? (
        <AdsApprovalPolicyCard workspaceId={workspaceId} />
      ) : null}
    </>
  )
}
