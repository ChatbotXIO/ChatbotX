import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

// Lead Ads moved to `/ads/leads`; old links keep their query.
export default async function FacebookLeadAdsRedirectPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId } = await props.params
  redirect(
    `/space/${workspaceId}/ads/leads${buildRedirectSearch(await props.searchParams)}`,
  )
}
