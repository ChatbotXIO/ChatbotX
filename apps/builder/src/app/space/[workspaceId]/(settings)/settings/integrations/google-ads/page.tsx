import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound, redirect } from "next/navigation"
import { googleAdsSettingsPath } from "@/features/integration-google-ads/lib/constants"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

/**
 * Google Ads moved to Ads → Connections. The old URL stays alive for bookmarks
 * and for OAuth returns that started before the move: the query string
 * (`?session=`, `?connect_error=`) travels with the redirect.
 */
export default async function SettingIntegrationGoogleAdsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const search = buildRedirectSearch(await props.searchParams)
  return redirect(`${googleAdsSettingsPath(workspaceId)}${search}`)
}
