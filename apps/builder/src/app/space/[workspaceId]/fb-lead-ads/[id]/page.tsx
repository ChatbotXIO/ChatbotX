import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

// Lead Ads moved to `/ads/leads`; old links keep their query.
export default async function EditFacebookLeadAdRedirectPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId, id } = await props.params
  redirect(
    `/space/${workspaceId}/ads/leads/${encodeURIComponent(id)}${buildRedirectSearch(await props.searchParams)}`,
  )
}
