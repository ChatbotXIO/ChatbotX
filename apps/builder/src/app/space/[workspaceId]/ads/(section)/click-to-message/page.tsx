import { adsAnalyticsService } from "@chatbotx.io/business"
import { getIdFromParams } from "@chatbotx.io/utils"
import { DEFAULT_ADS_CONVERSION_CHANNEL } from "@chatbotx.io/utils/channel"
import { CONNECT_ERROR_QUERY_PARAM } from "@chatbotx.io/utils/connection"
import type { Metadata } from "next"
import { notFound, redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import type { SearchParams } from "nuqs/server"
import { AdsAttentionBanners } from "@/features/ads/components/ads-attention-banners"
import { AdsPageHeader } from "@/features/ads/components/ads-page-header"
import { adsConnectionsPath } from "@/features/ads/lib/attention-copy"
import { requireAdsPage } from "@/features/ads/lib/require-ads-page"
import { MessagingAdsDetail } from "@/features/ads-campaign/components/messaging-ads-detail"
import { MessagingAdsEmptyState } from "@/features/ads-campaign/components/messaging-ads-empty-state"
import { MessagingAdsList } from "@/features/ads-campaign/components/messaging-ads-list"
import {
  buildMessagingAdsToolPath,
  MESSAGING_ADS_TOOL_CHANNEL_PARAM,
} from "@/features/ads-campaign/lib/tool-path"
import { messagingAdsToolSearchParamsCache } from "@/features/ads-campaign/schema/tool-search-params"
import { AdsConnectErrorAlert } from "@/features/ads-connect/components/ads-connect-error-alert"
import { buildRedirectSearch } from "@/lib/build-redirect-search"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations()
  return { title: t("ads.nav.clickToMessage") }
}

/**
 * Click to Message Ads. Without `?integration=`: the list of every channel
 * account (`?channel=` and `?q=` filter it on the client). With `?channel=` and
 * `?integration=`: that account's ads box; an id that is not one of this
 * workspace's accounts for that channel goes back to the list, never to another
 * account. A manage page: only members with the `ads` permission see it, and
 * connect, reconnect and disconnect (the actions) need the same permission.
 */
export default async function ClickToMessagePage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    notFound()
  }
  const { isSuperAdmin } = await requireAdsPage(workspaceId, "click-to-message")

  const searchParams = await props.searchParams
  const { channel, integration } =
    messagingAdsToolSearchParamsCache.parse(searchParams)
  const rows = await adsAnalyticsService.listMessagingAdsIntegrations({
    workspaceId,
  })

  const detailChannel = channel ?? DEFAULT_ADS_CONVERSION_CHANNEL
  const detailRow = integration
    ? rows.find(
        (row) =>
          row.channel === detailChannel &&
          row.integrationId === integration &&
          row.status !== "unsupported",
      )
    : undefined
  if (integration && !detailRow) {
    // The list keeps the channel filter and the connect error it was opened with.
    redirect(
      buildMessagingAdsToolPath({ workspaceId }) +
        buildRedirectSearch(searchParams, {
          only: [MESSAGING_ADS_TOOL_CHANNEL_PARAM, CONNECT_ERROR_QUERY_PARAM],
        }),
    )
  }

  const t = await getTranslations()
  let body = (
    <MessagingAdsList
      isSuperAdmin={isSuperAdmin}
      rows={rows}
      workspaceId={workspaceId}
    />
  )
  if (detailRow) {
    body = <MessagingAdsDetail row={detailRow} workspaceId={workspaceId} />
  } else if (rows.length === 0) {
    body = (
      <MessagingAdsEmptyState
        isSuperAdmin={isSuperAdmin}
        workspaceId={workspaceId}
      />
    )
  }

  return (
    <>
      <AdsPageHeader title={t("ads.nav.clickToMessage")} />
      <AdsConnectErrorAlert />
      {/* A manage-only page: every member here may reconnect. */}
      <AdsAttentionBanners
        reconnectHref={adsConnectionsPath(workspaceId)}
        workspaceId={workspaceId}
      />
      {body}
    </>
  )
}
