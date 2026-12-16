import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import type { SearchParams } from "nuqs/server"
import { Suspense } from "react"
import { SectionErrorBoundary } from "@/components/section-error-boundary"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { GoogleAdsStatsSection } from "@/features/integration-google-ads/components/stats/google-ads-stats-section"
import { StatsSkeleton } from "@/features/integration-google-ads/components/stats/stats-skeleton"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.conversions") }
}

/** Conversions sent back from conversations: the Google Ads statistics, for members who can read Ads (the menu rule is the guard, so a hidden `ads.google` is a 404). */
export default async function AdsConversionsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { canManage } = await requireAdsPage(workspaceId, "conversions")
  const t = await getTranslations()

  return (
    <>
      <AdsPageHeader
        title={`${t("ads.nav.conversions")} · ${t("googleAds.title")}`}
      />
      {/* A failing statistics query says so here and leaves the rest of the page. */}
      <SectionErrorBoundary
        fallback={
          <div className="rounded-lg border p-6 font-medium" role="alert">
            {t("googleAds.stats.error.title")}
          </div>
        }
        retryLabel={t("actions.retry")}
      >
        <Suspense fallback={<StatsSkeleton />}>
          <GoogleAdsStatsSection
            canManage={canManage}
            searchParams={await props.searchParams}
            workspaceId={workspaceId}
          />
        </Suspense>
      </SectionErrorBoundary>
    </>
  )
}
