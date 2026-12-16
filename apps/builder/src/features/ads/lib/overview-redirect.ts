import { adsAnalyticsService } from "@chatbotx.io/business"
import {
  type AdsEligibleChannelType,
  adsEligibleChannelTypes,
} from "@chatbotx.io/utils/channel"
import type { SearchParams } from "nuqs/server"
import { loadSharedFilters } from "@/features/analytics/lib/shared-filter-params"
import { buildRedirectSearch } from "@/lib/build-redirect-search"
import { resolveAdsPageOrFirst } from "./require-ads-page"

/**
 * The old Analytics → Ads dashboard carried its ad account as `adAccount`; the
 * Overview calls it `adAccountId`. The date range keeps its names. The old
 * per-inbox scope is rebuilt below: `channel` and `inboxIds` are written from
 * `account`, `channelAccount`, `inboxIds` and `channels`.
 */
const CARRIED_PARAMS = ["from", "to", "adAccount"] as const

/** `account` was always a WhatsApp integration id (the CAPI-connect redirect's param). */
const ACCOUNT_CHANNEL = "whatsapp" as const satisfies AdsEligibleChannelType

const firstValue = (
  value: string | string[] | undefined,
): string | undefined => (Array.isArray(value) ? value[0] : value)

const eligibleChannelOf = (
  value: string | undefined,
): AdsEligibleChannelType | undefined => {
  const parsed = adsEligibleChannelTypes.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/**
 * The channel an old URL pinned: the path segment, else `?channel=`, else the
 * shared Channel selection when it names exactly one. Absent or the old `all`
 * sentinel is no channel (the Overview's All channels), never a default.
 */
function pinnedChannelOf(
  searchParams: SearchParams,
  channels: string[],
  segmentChannel: AdsEligibleChannelType | undefined,
): AdsEligibleChannelType | undefined {
  return (
    segmentChannel ??
    eligibleChannelOf(firstValue(searchParams.channel)) ??
    (channels.length === 1 ? eligibleChannelOf(channels[0]) : undefined)
  )
}

/** The inbox ids of the integration ids an old URL named (unknown ones dropped). */
async function inboxIdsOf(
  workspaceId: string,
  channel: AdsEligibleChannelType | undefined,
  integrationId: string | undefined,
): Promise<string[]> {
  if (!(channel && integrationId)) {
    return []
  }
  return await adsAnalyticsService.listInboxIdsOfIntegrations({
    workspaceId,
    channel,
    integrationIds: [integrationId],
  })
}

/**
 * One legacy param is chosen before any lookup (the old rule): `inboxIds` as
 * is; else `channelAccount` on the pinned channel (unresolved means no inbox,
 * never a fallback to `account`); else `account`, a WhatsApp integration, used
 * only when WhatsApp is pinned or nothing is, which then pins WhatsApp when found.
 */
async function resolveScope(
  workspaceId: string,
  pinned: AdsEligibleChannelType | undefined,
  legacy: { inboxIds: string[]; channelAccount?: string; account?: string },
): Promise<{ channel?: AdsEligibleChannelType; inboxIds: string[] }> {
  if (legacy.inboxIds.length > 0) {
    return { channel: pinned, inboxIds: legacy.inboxIds }
  }
  if (legacy.channelAccount) {
    return {
      channel: pinned,
      inboxIds: await inboxIdsOf(workspaceId, pinned, legacy.channelAccount),
    }
  }
  if (!pinned || pinned === ACCOUNT_CHANNEL) {
    const inboxIds = await inboxIdsOf(
      workspaceId,
      ACCOUNT_CHANNEL,
      legacy.account,
    )
    return {
      channel: inboxIds.length > 0 ? ACCOUNT_CHANNEL : pinned,
      inboxIds,
    }
  }
  return { channel: pinned, inboxIds: [] }
}

/**
 * Where an old Analytics → Ads URL lands: the Overview with the channel and
 * inboxes that URL meant. The pinned channel (path segment, `?channel=`, a
 * single `channels`) always stands. Inboxes come from the first of these that
 * names one (the old precedence, never merged): `inboxIds` as is; `channelAccount`
 * (an integration of the pinned channel); `account` (a WhatsApp integration,
 * used only when WhatsApp is pinned or nothing is, and then it pins WhatsApp).
 * Anything that does not resolve in this workspace is dropped: the redirect
 * never errors and never points back at an old route.
 *
 * Access is checked as `/ads` does before any lookup: a non-member (or no
 * visible Ads page) is the same 404, and a member who cannot see the Overview
 * is sent to the first Ads page they can, with no filters and no lookup.
 */
export async function buildAdsOverviewRedirectUrl(input: {
  workspaceId: string
  /** The channel in the old path (`/dashboard/ads/<channel>`), when it had one. */
  segmentChannel?: AdsEligibleChannelType
  searchParams: SearchParams
}): Promise<string> {
  const { workspaceId, searchParams } = input
  const otherPageUrl = await resolveAdsPageOrFirst(workspaceId, "overview")
  if (otherPageUrl) {
    return otherPageUrl
  }
  const shared = loadSharedFilters(searchParams)
  const pinned = pinnedChannelOf(
    searchParams,
    shared.channels,
    input.segmentChannel,
  )
  const { channel, inboxIds } = await resolveScope(workspaceId, pinned, {
    inboxIds: [...new Set(shared.inboxIds)],
    channelAccount: firstValue(searchParams.channelAccount),
    account: firstValue(searchParams.account),
  })
  const search = buildRedirectSearch(searchParams, {
    only: CARRIED_PARAMS,
    rename: { adAccount: "adAccountId" },
    set: {
      ...(channel ? { channel } : {}),
      ...(inboxIds.length > 0 ? { inboxIds: inboxIds.join(",") } : {}),
    },
  })
  return `/space/${workspaceId}/ads/overview${search}`
}
