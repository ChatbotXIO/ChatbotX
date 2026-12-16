import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import type { SearchParams } from "nuqs/server"
import { Suspense } from "react"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { FacebookLeadAdsTable } from "@/features/facebook-lead-ad-automation/components/facebook-lead-ads-table"
import { listFacebookLeadAdsAutomations } from "@/features/facebook-lead-ad-automation/queries"
import { listFacebookLeadAdsSearchParamsCache } from "@/features/facebook-lead-ad-automation/schema/query"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.leads") }
}

export default async function AdsLeadsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  await requireAdsPage(workspaceId, "leads")

  const t = await getTranslations()
  const search = listFacebookLeadAdsSearchParamsCache.parse(
    await props.searchParams,
  )
  const promises = Promise.all([
    listFacebookLeadAdsAutomations({ ...search, workspaceId }),
  ])

  return (
    <>
      <AdsPageHeader title={t("ads.nav.leads")} />
      <Suspense>
        <FacebookLeadAdsTable promises={promises} workspaceId={workspaceId} />
      </Suspense>
    </>
  )
}
