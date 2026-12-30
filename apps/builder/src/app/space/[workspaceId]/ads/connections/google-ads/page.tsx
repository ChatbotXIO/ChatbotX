import { getIdFromParams } from "@chatbotx.io/utils"
import { CONNECT_ERROR_QUERY_PARAM } from "@chatbotx.io/utils/connection"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { isAdsFeatureHidden } from "@/features/ads/lib/ads-menu"
import { GoogleAdsSettings } from "@/features/integration-google-ads/components/google-ads-settings"
import { loadGoogleAdsSettingsPage } from "@/features/integration-google-ads/lib/load-settings-page"
import { requireWorkspacePermission } from "@/lib/auth/require-workspace-permission"
import { getCurrentUserAndTargetWorkspace } from "@/lib/auth/utils"
import { parseConnectErrorParam } from "@/lib/connect-error-param"
import { resolveHiddenFeatures } from "@/lib/workspace/resolve-hidden-features"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("googleAds.title") }
}

/**
 * Connect, reconnect, pick the account and manage the Google Ads connection.
 * A manage page: membership plus the `ads` permission (a view-only member gets
 * a 404, and the actions re-assert it). Hiding Ads or Google Ads for a tenant
 * is a UI gate, not authorization, so the page lives outside the `(section)`
 * group (whose layout 404s when no Ads menu page is visible): a hidden feature
 * must not make the connection unmanageable, it only drops the statistics link.
 */
export default async function AdsGoogleAdsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  await requireWorkspacePermission(workspaceId, "ads")

  const t = await getTranslations()
  const searchParams = await props.searchParams
  const [
    { setup, isConfigured, session, consent, orderPurchase },
    hiddenFeatures,
    member,
  ] = await Promise.all([
    loadGoogleAdsSettingsPage({ workspaceId, searchParams }),
    resolveHiddenFeatures(workspaceId),
    getCurrentUserAndTargetWorkspace(workspaceId),
  ])

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <AdsPageHeader title={t("googleAds.title")} />
      <GoogleAdsSettings
        canManageOrders={!member?.isSupportSession}
        connectError={parseConnectErrorParam(
          searchParams[CONNECT_ERROR_QUERY_PARAM],
        )}
        consent={consent}
        initialSession={session}
        isConfigured={isConfigured}
        orderPurchase={orderPurchase}
        setup={setup}
        showStatisticsLink={!isAdsFeatureHidden(hiddenFeatures, "ads.google")}
        workspaceId={workspaceId}
      />
    </div>
  )
}
