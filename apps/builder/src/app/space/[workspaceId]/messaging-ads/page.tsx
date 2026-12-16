import { redirect } from "next/navigation"
import type { SearchParams } from "nuqs/server"
import { buildMessagingAdsToolPath } from "@/features/ads-campaign/lib/tool-path"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

// The Click to Message Ads page moved to `/ads/click-to-message`. This
// channel-less route stays for old links and bookmarks: every param (a
// `?channel=` included) is kept, so the target is the full account list
// (filtered when `channel` is given) or the account `integration` names.
export default async function MessagingAdsRedirectPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const { workspaceId } = await props.params
  redirect(
    `${buildMessagingAdsToolPath({ workspaceId })}${buildRedirectSearch(await props.searchParams)}`,
  )
}
