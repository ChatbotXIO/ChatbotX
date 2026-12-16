import { getIdFromParams } from "@chatbotx.io/utils"
import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { AdsSoonCard } from "@/features/ads/components/ads-soon-card"
import {
  ADS_SOON_PAGES,
  isAdsSoonSlug,
} from "@/features/ads/lib/ads-soon-pages"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"

export async function generateMetadata(props: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await props.params
  if (!isAdsSoonSlug(slug)) {
    return {}
  }
  const t = await getTranslations()
  return { title: t(ADS_SOON_PAGES[slug].labelKey) }
}

/**
 * The one page behind every announced Ads feature (menu items with a "Soon"
 * badge). A slug that is not announced is a 404; the real pages are static
 * siblings and win over this route.
 */
export default async function AdsSoonPage(props: {
  params: Promise<{ workspaceId: string; slug: string }>
}) {
  const params = await props.params
  const workspaceId = getIdFromParams(params, "workspaceId")
  if (!(workspaceId && isAdsSoonSlug(params.slug))) {
    notFound()
  }
  await requireAdsPage(workspaceId, params.slug)
  const t = await getTranslations()

  return (
    <>
      <AdsPageHeader title={t(ADS_SOON_PAGES[params.slug].labelKey)} />
      <AdsSoonCard slug={params.slug} />
    </>
  )
}
