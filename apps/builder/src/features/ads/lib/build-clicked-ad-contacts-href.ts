import {
  type ClickedAdSelector,
  type ContactActivityAdProvider,
  clickedAdSelectorSchema,
} from "@chatbotx.io/database/partials"
import type { ChannelType } from "@chatbotx.io/utils/channel"

/**
 * The contacts page filtered to the contacts who clicked one ad of one
 * network in a time range (`clickedAd` with the exact `adClick` selector,
 * matched on one click). `adKey` is the row's ad key (the ad id, or
 * `adGroupId~adId` for Google); `null` = the "Ad unknown" row. `campaignId`
 * narrows to the clicks that carried that campaign (`null` = none), as an
 * "Ad unknown" row (one per campaign) needs; omit it for any. `from` is
 * inclusive, `to` exclusive. Channel and inboxes narrow it like the report.
 *
 * `null` when the selector would be invalid (e.g. a Google key without
 * `adGroupId~adId`): the contacts page could not read it, so the row gets no
 * link rather than one that lists every contact.
 */
export function buildClickedAdContactsHref(input: {
  workspaceId: string
  network: ContactActivityAdProvider
  adKey: string | null
  /** The row's `clickedAdKeys` (stored keys when they differ from `adKey`); matched instead of `adKey`. */
  clickedAdKeys?: readonly string[] | null
  campaignId?: string | null
  from: string
  to: string
  channel?: ChannelType | null
  inboxIds?: readonly string[] | null
}): string | null {
  const adClick: ClickedAdSelector = {
    network: input.network,
    adKey: input.adKey,
    ...(input.clickedAdKeys && input.clickedAdKeys.length > 0
      ? { adKeys: [...input.clickedAdKeys] }
      : {}),
    ...(input.campaignId === undefined ? {} : { campaignId: input.campaignId }),
    from: input.from,
    to: input.to,
    ...(input.channel ? { channel: input.channel } : {}),
    ...(input.inboxIds && input.inboxIds.length > 0
      ? { inboxIds: [...input.inboxIds] }
      : {}),
  }
  if (!clickedAdSelectorSchema.safeParse(adClick).success) {
    return null
  }
  const contactFilter = {
    operator: "and" as const,
    conditions: [
      { field: "clickedAd" as const, operator: "in" as const, adClick },
    ],
  }
  const params = new URLSearchParams({
    contactFilter: JSON.stringify(contactFilter),
  })
  return `/space/${input.workspaceId}/contacts?${params.toString()}`
}
