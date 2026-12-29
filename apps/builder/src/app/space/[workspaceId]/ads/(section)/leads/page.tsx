import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import type { SearchParams } from "nuqs/server"
import { Suspense } from "react"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { AdsLeadForms } from "@/features/ads/components/leads/ads-lead-forms"
import { AdsLeadsGoogleSetup } from "@/features/ads/components/leads/ads-leads-google-setup"
import { AdsLeadsTabs } from "@/features/ads/components/leads/ads-leads-tabs"
import { AdsLeadsView } from "@/features/ads/components/leads/ads-leads-view"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import {
  ADS_LEADS_TABS,
  type AdsLeadsTab,
  adsLeadsTabCache,
} from "@/features/ads/schema/ads-leads-search-params"
import { FacebookLeadAdsTable } from "@/features/facebook-lead-ad-automation/components/facebook-lead-ads-table"
import { listFacebookLeadAdsAutomations } from "@/features/facebook-lead-ad-automation/queries"
import { listFacebookLeadAdsSearchParamsCache } from "@/features/facebook-lead-ad-automation/schema/query"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.leads") }
}

/**
 * Ads > Leads: the leads themselves (members who may read lead data, see `hasLeadDataAccess`) and,
 * as before, the form automations. A member who cannot read lead data gets the automations only.
 */
export default async function AdsLeadsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage, canUseLeadData, isSuperAdmin } = await requireAdsPage(
    workspaceId,
    "leads",
  )

  const t = await getTranslations()
  const searchParams = await props.searchParams
  // Lead data opens the leads; the forms and the Google address are managed with `ads`, as their APIs are.
  const tabs: AdsLeadsTab[] = ADS_LEADS_TABS.filter((tab) => {
    if (tab === "leads") {
      return canUseLeadData
    }
    return tab === "automations" || canManage
  })
  const requestedTab = adsLeadsTabCache.parse(searchParams).tab ?? "leads"
  const activeTab: AdsLeadsTab = tabs.includes(requestedTab)
    ? requestedTab
    : "automations"

  return (
    <>
      <AdsPageHeader title={t("ads.nav.leads")} />
      {tabs.length > 1 ? (
        <AdsLeadsTabs
          active={activeTab}
          tabs={tabs}
          workspaceId={workspaceId}
        />
      ) : null}
      {activeTab === "leads" ? (
        <AdsLeadsView canErase={isSuperAdmin} workspaceId={workspaceId} />
      ) : null}
      {activeTab === "forms" ? (
        <AdsLeadForms workspaceId={workspaceId} />
      ) : null}
      {activeTab === "google" ? (
        <AdsLeadsGoogleSetup workspaceId={workspaceId} />
      ) : null}
      {activeTab === "automations" ? (
        <Suspense>
          <FacebookLeadAdsTable
            promises={Promise.all([
              listFacebookLeadAdsAutomations({
                ...listFacebookLeadAdsSearchParamsCache.parse(searchParams),
                workspaceId,
              }),
            ])}
            workspaceId={workspaceId}
          />
        </Suspense>
      ) : null}
    </>
  )
}
