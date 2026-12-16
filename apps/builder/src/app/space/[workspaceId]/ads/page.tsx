import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound, redirect } from "next/navigation"
import { loadAdsMenu } from "@/features/ads/lib/require-ads-page"

// `/ads` has no page of its own: it opens the first Ads page this member may
// see (hidden Ads or no visible page is a 404).
export default async function AdsIndexPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  redirect((await loadAdsMenu(workspaceId)).firstUrl)
}
