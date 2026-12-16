import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import type { ReactNode } from "react"
import { loadAdsMenu } from "@/features/ads/lib/require-ads-page"

// Section visibility: every page under `/ads/*` 404s when no Ads page is
// visible to the member. Each page still checks its own rule
// (`requireAdsPage`): the layout cannot know which page it wraps.
export default async function AdsSectionLayout({
  children,
  params,
}: {
  children: ReactNode
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  await loadAdsMenu(workspaceId)
  return <div className="flex min-w-0 flex-col gap-4">{children}</div>
}
